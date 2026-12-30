import math
import os

import cv2

from fixed_hoop import detect_fixed
from shot_detector import ShotDetector
from utils import in_hoop_region


def _open_video(path):
    # On Windows, OpenCV/FFmpeg may only try IPv4 for localhost, while
    # the dev server listens on IPv6. Avoid an unintended MSMF fallback
    # with different edit-list handling for losslessly trimmed MP4 files.
    if isinstance(path, str) and path.startswith("http://localhost:"):
        for host in ("[::1]", "127.0.0.1"):
            cap = cv2.VideoCapture(path.replace("localhost", host, 1), cv2.CAP_FFMPEG)
            if cap.isOpened():
                return cap
            cap.release()
    return cv2.VideoCapture(path)


class ShotDetectorAPI(ShotDetector):
    def __init__(self, model_path):
        # 调用父类的 __init__ 方法，传入 model_path
        # video_path 传入空字符串，因为我们会在 detect_shots 方法中动态设置
        super().__init__(model_path=model_path, video_path="")

    def detect_shots(self, video_path):
        cap = _open_video(video_path)
        try:
            if not cap.isOpened():
                raise ValueError("Could not open video file")
            result = detect_fixed(cap, self.model, self.device)
            if result is not None:
                return result
        finally:
            cap.release()
        # Reopen from the beginning, including the calibration frames.
        return self._detect_with_yolo(video_path)

    def _detect_with_yolo(self, video_path):
        cap = _open_video(video_path)

        if not cap.isOpened():
            raise ValueError("Could not open video file")

        try:
            return self._track_yolo(cap)
        finally:
            cap.release()

    def _track_yolo(self, cap):
        # 重置父类的状态
        self.ball_pos = []
        self.hoop_pos = []
        self.frame_count = 0
        self.makes = 0
        self.attempts = 0
        self.up = False
        self.down = False
        self.up_frame = 0
        self.down_frame = 0

        shot_events = []
        fps = cap.get(cv2.CAP_PROP_FPS) or 30
        max_gap = max(2, round(.3 * fps))
        prev = None

        while True:
            ret, frame = cap.read()

            if not ret:
                # End of the video or an error occurred
                break

            thumb = cv2.resize(frame, (96, 54), interpolation=cv2.INTER_AREA)
            if prev is not None and cv2.absdiff(thumb, prev).mean() > 18:
                self.hoop_pos.clear()
                self.ball_pos.clear()
                self.up = self.down = False
            prev = thumb
            if self.hoop_pos and self.frame_count - self.hoop_pos[-1][1] > max_gap:
                self.hoop_pos.clear()
                self.up = self.down = False
            if self.ball_pos and self.frame_count - self.ball_pos[-1][1] > max_gap:
                self.ball_pos.clear()
                self.up = self.down = False
            if self.up and self.frame_count - self.up_frame > fps:
                self.up = self.down = False
            results = self.model(frame, stream=True, device=self.device, conf=0.15, verbose=False)

            for r in results:
                boxes = r.boxes
                for box in boxes:
                    # Bounding box
                    x1, y1, x2, y2 = box.xyxy[0]
                    x1, y1, x2, y2 = int(x1), int(y1), int(x2), int(y2)
                    w, h = x2 - x1, y2 - y1

                    # Confidence
                    conf = math.ceil(box.conf[0] * 100) / 100

                    # Class Name
                    cls = int(box.cls[0])
                    current_class = self.class_names[cls]

                    center = (int(x1 + w / 2), int(y1 + h / 2))

                    # Only create ball points if high confidence or near hoop
                    if (conf > .3 or (in_hoop_region(center, self.hoop_pos) and conf > 0.15)) and current_class == "Basketball":
                        self.ball_pos.append(
                            (center, self.frame_count, w, h, conf))

                    # Create hoop points if high confidence
                    if conf > .5 and current_class == "Basketball Hoop":
                        self.hoop_pos.append(
                            (center, self.frame_count, w, h, conf))

            # Clean motion data (使用父类的逻辑，但不显示)
            if len(self.ball_pos) > 0:
                from utils import clean_ball_pos
                self.ball_pos = clean_ball_pos(self.ball_pos, self.frame_count)

            if len(self.hoop_pos) > 1:
                from utils import clean_hoop_pos
                self.hoop_pos = clean_hoop_pos(self.hoop_pos)

            # Shot detection logic
            if self.hoop_pos and self.ball_pos and self.ball_pos[-1][1] == self.frame_count:
                from utils import detect_down, detect_up, score

                # Detecting when ball is in 'up' and 'down' area
                if not self.up:
                    self.up = detect_up(self.ball_pos, self.hoop_pos)
                    if self.up:
                        self.up_frame = self.frame_count

                if self.up and not self.down:
                    self.down = detect_down(self.ball_pos, self.hoop_pos)
                    if self.down:
                        self.down_frame = self.frame_count

                # Resolve against this trajectory, never a later 10-frame tick.
                if self.up and self.down and self.up_frame < self.down_frame:
                    self.up = self.down = False
                    self.attempts += 1
                    is_make = bool(score(self.ball_pos, self.hoop_pos))
                    self.makes += int(is_make)
                    shot_events.append({
                        "frame": self.frame_count,
                        "is_make": is_make,
                        "attempts": self.attempts,
                        "makes": self.makes
                    })

            self.frame_count += 1

        # Calculate shooting percentage
        shooting_percentage = (
            self.makes / self.attempts * 100) if self.attempts > 0 else 0

        return {
            "total_attempts": self.attempts,
            "total_makes": self.makes,
            "shooting_percentage": round(shooting_percentage, 2),
            "shot_events": shot_events
        }

    def generate_shot_clip(self, video_path, shot_frame, duration=3, output_path=None):
        """
        Generate a video clip around a shot frame

        Args:
            video_path (str): Path to the original video
            shot_frame (int): Frame number where the shot occurred
            duration (int): Duration of the clip in seconds (default: 3)
            output_path (str): Path to save the output clip (default: None)

        Returns:
            str: Path to the generated clip
        """
        # Open the video file
        cap = _open_video(video_path)

        if not cap.isOpened():
            raise ValueError("Could not open video file")

        # Get video properties
        fps = cap.get(cv2.CAP_PROP_FPS)
        width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))

        # Calculate start and end frames - capture duration seconds before shot_frame
        frames_per_clip = int(fps * duration)
        start_frame = max(0, shot_frame - frames_per_clip)
        end_frame = shot_frame

        # Generate output path if not provided
        if output_path is None:
            base_name = os.path.splitext(os.path.basename(video_path))[0]
            output_path = f"{base_name}_shot_{shot_frame}.mp4"

        # Define codec and create VideoWriter object
        fourcc = cv2.VideoWriter_fourcc(*'mp4v')
        out = cv2.VideoWriter(output_path, fourcc, fps, (width, height))

        # Set video to start frame
        cap.set(cv2.CAP_PROP_POS_FRAMES, start_frame)

        current_frame = start_frame
        while current_frame < end_frame:
            ret, frame = cap.read()
            if not ret:
                break
            out.write(frame)
            current_frame += 1

        # Release resources
        cap.release()
        out.release()

        return output_path

    def generate_highlights(self, video_path, output_path="highlights.mp4"):
        """
        Generate a highlights video by detecting shots and merging made shot clips

        Args:
            video_path (str): Path to the original video
            output_path (str): Path to save the output highlights video

        Returns:
            str: Path to the generated highlights video
        """
        # Detect shots first
        detection_results = self.detect_shots(video_path)
        shot_events = detection_results["shot_events"]

        # Filter only made shots
        made_shots = [event for event in shot_events if event["is_make"]]

        if not made_shots:
            raise ValueError("No made shots detected in the video")

        # Generate clips for each made shot
        clip_paths = []
        for i, shot_event in enumerate(made_shots):
            # Generate temporary clip path
            base_name = os.path.splitext(os.path.basename(video_path))[0]
            temp_clip_path = f"{base_name}_shot_{shot_event['frame']}_{i}.mp4"

            # Generate clip around the shot frame
            clip_path = self.generate_shot_clip(
                video_path, shot_event['frame'], output_path=temp_clip_path)
            clip_paths.append(clip_path)

        # Read first clip to get properties
        first_cap = cv2.VideoCapture(clip_paths[0])
        if not first_cap.isOpened():
            raise ValueError(f"Could not open clip: {clip_paths[0]}")

        fps = first_cap.get(cv2.CAP_PROP_FPS)
        width = int(first_cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        height = int(first_cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        first_cap.release()

        # Define codec and create VideoWriter object
        fourcc = cv2.VideoWriter_fourcc(*'mp4v')
        out = cv2.VideoWriter(output_path, fourcc, fps, (width, height))

        # Process each clip
        for clip_path in clip_paths:
            cap = cv2.VideoCapture(clip_path)
            if not cap.isOpened():
                print(f"Warning: Could not open clip: {clip_path}")
                continue

            while True:
                ret, frame = cap.read()
                if not ret:
                    break
                out.write(frame)

            cap.release()

        # Release resources
        out.release()

        # Clean up temporary clip files
        for clip_path in clip_paths:
            try:
                os.remove(clip_path)
            except OSError:
                print(f"Warning: Could not delete temporary clip: {clip_path}")

        return output_path
