import os
import shutil
import tempfile
from contextlib import contextmanager
from pathlib import Path
from threading import Lock
from urllib.request import urlopen

import cv2
from ultralytics import YOLO

from fixed_hoop import (
    DetectionResult,
    VideoDecodeError,
    detect_fixed_with_context,
)
from hoop_selection import HoopTrack
from player_tracking import (
    BallObservation,
    PlayerObservation,
    PlayerTrack,
    infer_scorer,
    make_player_labels,
)
from utils import get_device

COURT_RADIUS_SPANS = 7
MIN_PLAYER_OBSERVATIONS = 30


@contextmanager
def _local_video(path):
    """Materialise a remote video once, because HTTP streams cannot be seeked.

    Hoop localisation rewinds and jumps across the timeline, and FFmpeg gives up
    on an HTTP source after its first read (the stream is not ranged), so a URL
    is downloaded to a temporary file before any decoding starts. Each stage
    also gets the same file instead of fetching the video again.
    """
    if not (isinstance(path, str) and path.startswith(("http://", "https://"))):
        yield path
        return
    suffix = os.path.splitext(path.split("?", 1)[0])[1] or ".mp4"
    handle, local = tempfile.mkstemp(suffix=suffix)
    os.close(handle)
    try:
        with urlopen(path) as source, open(local, "wb") as target:
            shutil.copyfileobj(source, target)
        yield local
    finally:
        os.unlink(local)


class ShotDetectorAPI:
    def __init__(self, model_path, player_model_path="yolov8n.pt"):
        self.model = YOLO(model_path)
        self.player_model_path = player_model_path
        self.device = get_device()
        self._lock = Lock()

    def detect_shots(
        self, video_path, include_player_tracking: bool = True
    ) -> DetectionResult:
        with _local_video(video_path) as local:
            return self._detect(local, include_player_tracking)

    def _detect(self, video_path, include_player_tracking) -> DetectionResult:
        cap = cv2.VideoCapture(video_path)
        try:
            if not cap.isOpened():
                raise VideoDecodeError("Could not open video file")
            with self._lock:
                result, track = detect_fixed_with_context(
                    cap, self.model, self.device, self.player_model_path
                )
                if include_player_tracking and self.player_model_path is not None:
                    made_frames = [
                        event["frame"]
                        for event in result["shot_events"]
                        if event["is_make"]
                    ]
                    tracks, players, balls, fps = self._track_video(
                        video_path, track, made_frames
                    )
                    result["player_tracks"] = tracks
                    for event in result["shot_events"]:
                        label = None
                        if event["is_make"]:
                            hoop = track.at(event["frame"])
                            label = infer_scorer(
                                event_frame=event["frame"],
                                hoop=(hoop[0], hoop[1]),
                                hoop_span=hoop[2],
                                fps=fps,
                                balls=balls,
                                players=players,
                            )
                        event["player_label"] = label
                return result
        finally:
            cap.release()

    def _track_video(
        self, video_path, track: HoopTrack, made_frames: list[int]
    ):
        cap = cv2.VideoCapture(video_path)
        if not cap.isOpened():
            cap.release()
            return [], [], [], 30.0

        fps = cap.get(cv2.CAP_PROP_FPS)
        if not 8 <= fps <= 120:
            fps = 30.0

        opening = []
        for _ in range(40):
            ok, frame = cap.read()
            if not ok:
                break
            opening.append(frame)
        person_model = YOLO(self.player_model_path)
        all_players: dict[int, list[PlayerObservation]] = {}
        ball_observations: list[BallObservation] = []
        stride = 3
        ball_windows = [
            (
                max(0, frame - round(fps * 2.0)),
                frame + round(fps * 0.2),
            )
            for frame in made_frames
        ]
        window_index = 0
        frame_index = 0

        def process_frame(frame):
            nonlocal frame_index, window_index
            if frame_index % stride == 0:
                people_result = person_model.track(
                    frame,
                    persist=True,
                    tracker=str(Path(__file__).with_name("player_botsort.yaml")),
                    classes=[0],
                    conf=0.2,
                    imgsz=640,
                    device=self.device,
                    verbose=False,
                )[0]
                if people_result.boxes.id is not None:
                    ids = people_result.boxes.id.int().cpu().tolist()
                    boxes = people_result.boxes.xyxy.cpu().tolist()
                    for track_id, box in zip(ids, boxes):
                        all_players.setdefault(track_id, []).append(
                            PlayerObservation(
                                frame=frame_index,
                                label="",
                                box=tuple(float(value) for value in box),
                            )
                        )

            while (
                window_index < len(ball_windows)
                and frame_index > ball_windows[window_index][1]
            ):
                window_index += 1
            in_shot_window = (
                window_index < len(ball_windows)
                and ball_windows[window_index][0]
                <= frame_index
                <= ball_windows[window_index][1]
            )
            if in_shot_window:
                hoop = track.at(frame_index)
                ball_result = self.model(
                    frame,
                    conf=0.1,
                    device=self.device,
                    imgsz=1280,
                    # Filter the class here instead of passing classes=[0]: that
                    # filter sticks to the shared predictor and later hoop
                    # lookups then return no rim at all.
                    classes=None,
                    verbose=False,
                )[0]
                for x1, y1, x2, y2, confidence, kind in ball_result.boxes.data.tolist():
                    if int(kind) != 0:
                        continue
                    x = (x1 + x2) / 2
                    y = (y1 + y2) / 2
                    if (
                        abs(x - hoop[0]) > 9 * hoop[2]
                        or y < hoop[1] - 15 * hoop[2]
                        or y > hoop[1] + 10 * hoop[2]
                    ):
                        continue
                    ball_observations.append(
                        BallObservation(
                            frame=frame_index,
                            x=x,
                            y=y,
                            confidence=confidence,
                        )
                    )
            frame_index += 1

        for frame in opening:
            process_frame(frame)
        while True:
            ok, frame = cap.read()
            if not ok:
                break
            process_frame(frame)
        cap.release()

        court_players: list[tuple[int, PlayerObservation]] = []
        hx, hy, span = track.median()
        for track_id, observations in all_players.items():
            selected = [
                person
                for person in observations
                if (
                    abs((person.box[0] + person.box[2]) / 2 - hx)
                    <= COURT_RADIUS_SPANS * span
                )
                and hy - 2 * span
                <= (person.box[1] + person.box[3]) / 2
                <= hy + 10 * span
            ]
            if len(selected) >= MIN_PLAYER_OBSERVATIONS:
                court_players.extend((track_id, person) for person in selected)

        first_seen = {
            track_id: min(
                person.frame
                for owner, person in court_players
                if owner == track_id
            )
            for track_id, _ in court_players
        }
        labels = make_player_labels(first_seen)
        players = [
            PlayerObservation(person.frame, labels[track_id], person.box)
            for track_id, person in court_players
        ]
        tracks: list[PlayerTrack] = []
        for track_id, first_frame in sorted(
            first_seen.items(), key=lambda item: (item[1], item[0])
        ):
            observations = [
                person for owner, person in court_players if owner == track_id
            ]
            tracks.append(
                {
                    "label": labels[track_id],
                    "first_frame": first_frame,
                    "last_frame": max(person.frame for person in observations),
                    "observation_count": len(observations),
                }
            )
        return tracks, players, ball_observations, fps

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
        # Name the clip after the source, not after the temporary download.
        if output_path is None:
            base_name = os.path.splitext(os.path.basename(video_path))[0]
            output_path = f"{base_name}_shot_{shot_frame}.mp4"

        # Open the video file
        with _local_video(video_path) as local:
            cap = cv2.VideoCapture(local)

            if not cap.isOpened():
                raise ValueError("Could not open video file")

            # Get video properties
            fps = cap.get(cv2.CAP_PROP_FPS)
            width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
            height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))

            # Capture duration seconds before shot_frame
            frames_per_clip = int(fps * duration)
            start_frame = max(0, shot_frame - frames_per_clip)
            end_frame = shot_frame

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
        detection_results = self.detect_shots(
            video_path, include_player_tracking=False
        )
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
