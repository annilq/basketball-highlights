import os
from threading import Lock

import cv2
from ultralytics import YOLO

from fixed_hoop import DetectionResult, VideoDecodeError, detect_fixed
from utils import get_device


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


class ShotDetectorAPI:
    def __init__(self, model_path):
        self.model = YOLO(model_path)
        self.device = get_device()
        self._lock = Lock()

    def detect_shots(self, video_path) -> DetectionResult:
        cap = _open_video(video_path)
        try:
            if not cap.isOpened():
                raise VideoDecodeError("Could not open video file")
            with self._lock:
                return detect_fixed(cap, self.model, self.device)
        finally:
            cap.release()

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
