"""Run from apps/shot-detector with python -m unittest test_fixed_hoop."""

import json
import unittest
from unittest.mock import patch
from pathlib import Path

import cv2
import numpy as np

from fixed_hoop import (
    HoopNotFoundError,
    VideoDecodeError,
    _locate_hoop,
    classify,
    detect_fixed,
    extract,
    tile_bounds,
    Stabilizer,
)
from hoop_selection import select_hoop_track
from shot_detector_api import ShotDetectorAPI
from utils import score


class ContactTests(unittest.TestCase):
    def setUp(self):
        self.rows = np.zeros((45, 9))
        self.rows[10:13, :3] = [[8, -29, 40], [5, -17, 42], [1, -6, 50]]
        self.rows[12, 7] = 18
        self.rows[13:23, 6] = 17

    def test_vertical_crossing(self):
        ball = [((90, 60), 0, 12, 12, 0.9), ((90, 120), 1, 12, 12, 0.9)]
        self.assertTrue(score(ball, [((90, 100), 1, 30, 25, 0.9)]))

    def test_single_make(self):
        self.assertEqual(classify(self.rows, [0, 45], 30), [(12, True)])

    def test_cut_breaks_trajectory(self):
        self.assertEqual(classify(self.rows, [0, 13, 45], 30), [])

    def test_net_alone_is_not_a_shot(self):
        self.rows[:, :3] = 0
        self.assertEqual(classify(self.rows, [0, 45], 30), [])

    def test_bounce_out(self):
        self.rows[13:20, :3] = [[25 + i, -12 - i, 60] for i in range(7)]
        self.assertEqual(classify(self.rows, [0, 45], 30), [(12, False)])

    def test_lateral_pass(self):
        self.rows[10:13, :3] = [[-46, -18, 40], [-17, -12, 44], [6, -7, 44]]
        self.rows[13:23, 6] = 0
        self.rows[13:18, 3:6] = [32, 12, 40]
        self.assertEqual(classify(self.rows, [0, 45], 30), [])


class VideoRegression(unittest.TestCase):
    def test_shot_video(self):
        # Independently reviewed passages at the rim. Frame zero is the first frame.
        made = [
            83,
            234,
            382,
            512,
            616,
            734,
            867,
            954,
            1052,
            1176,
            1300,
            1374,
            1480,
            1576,
            1705,
            1799,
            1902,
            1989,
            2099,
            2180,
            2251,
            2306,
            2403,
            2475,
            2601,
            2707,
            2796,
            2866,
            2978,
            3074,
            3152,
            3251,
            3334,
            3394,
            3489,
            3592,
            3726,
            3801,
            3912,
            4030,
            4155,
            4218,
            4322,
            4417,
            4498,
            4602,
            4686,
            4778,
            4840,
            4997,
            5100,
            5189,
            5277,
            5396,
            5534,
            5625,
            5706,
            5830,
            5914,
            5993,
            6071,
            6174,
            6277,
            6365,
            6482,
            6601,
            6675,
            6740,
            6810,
            6895,
            6989,
            7077,
            7183,
            7261,
            7331,
            7486,
            7594,
            7675,
            7831,
            7933,
            8029,
            8135,
            8276,
            8410,
            8497,
            8579,
            8697,
            8810,
            8904,
            8996,
            9098,
            9176,
            9328,
            9441,
            9550,
            9618,
            9716,
            9811,
            9921,
            10082,
        ]
        missed = [1004, 9368, 9847]
        expected = sorted([(f, True) for f in made] + [(f, False) for f in missed])
        here = Path(__file__).resolve().parent
        detector = ShotDetectorAPI(str(here / "best.pt"), player_model_path=None)
        result = detector.detect_shots(str(here / "shot.mp4"))
        self.assertEqual(result["total_attempts"], len(expected))
        self.assertEqual(result["total_makes"], len(made))
        self.assertEqual(result["shooting_percentage"], 97.09)
        self.assertEqual(len(result["shot_events"]), len(expected))
        for event, (ref, hit) in zip(result["shot_events"], expected):
            with self.subTest(frame=ref):
                self.assertIs(event["is_make"], hit)
                self.assertLessEqual(abs(event["frame"] - ref), 9)


class TileBoundsTests(unittest.TestCase):
    def test_tile_bounds_matches_normalised_tile(self):
        self.assertEqual(tile_bounds(28), (72, -84, 56))
        half, top, bottom = tile_bounds(19)
        self.assertEqual((half, top, bottom), (49, -57, 38))
        self.assertEqual(bottom - top, 5 * 19)
        self.assertEqual(2 * half, round(19 * 144 / 28))


def _patch_frame(hoop, dx=0, dy=0, invert=False, seed=0):
    rng = np.random.default_rng(seed)
    frame = rng.integers(20, 60, (320, 480, 3), dtype=np.uint8)
    x, y, s = hoop
    patch = rng.integers(160, 250, (2 * s - s // 3, 4 * s, 3), dtype=np.uint8)
    if invert:
        patch = 255 - patch
    frame[y + dy - 2 * s : y + dy - s // 3, x + dx - 2 * s : x + dx + 2 * s] = patch
    return frame


class StabilizerTests(unittest.TestCase):
    def test_tracks_drift_beyond_old_pad(self):
        hoop = (240, 160, 28)
        first = _patch_frame(hoop, seed=1)
        moved = _patch_frame(hoop, dx=20, dy=10, seed=1)
        align = Stabilizer(first, hoop)
        self.assertEqual(align.pad, 56)
        tile, quality = align.crop(moved)
        self.assertGreaterEqual(quality, 0.45)
        self.assertEqual((align.x, align.y), (260, 170))
        self.assertEqual(tile.shape, (140, 144, 3))

    def test_refresh_recovers_after_large_drift(self):
        hoop = (240, 160, 28)
        first = _patch_frame(hoop, seed=2)
        changed = _patch_frame(hoop, invert=True, seed=2)
        align = Stabilizer(first, hoop)
        _, quality = align.crop(changed)
        self.assertLess(quality, 0.45)
        old_template = align.template.copy()
        align.refresh(changed)
        self.assertFalse(np.array_equal(align.template, old_template))
        shifted = _patch_frame(hoop, dx=12, invert=True, seed=2)
        _, recovered = align.crop(shifted)
        self.assertGreaterEqual(recovered, 0.45)
        self.assertEqual((align.x, align.y), (252, 160))

    def test_edge_hoop_still_yields_a_tile(self):
        hoop = (100, 60, 28)
        frame = _patch_frame(hoop, seed=3)
        align = Stabilizer(frame, hoop)
        tile, _ = align.crop(frame)
        self.assertEqual(tile.shape, (140, 144, 3))


class _Boxes:
    def __init__(self, boxes):
        self.data = np.array(boxes, dtype=float)


class _Result:
    def __init__(self, boxes):
        self.boxes = _Boxes(boxes)


def _box(hoop, confidence, kind=1):
    """Build a model box whose rim line sits at the hoop's y."""
    x, y, span = hoop
    height = span * 0.8
    y1 = y - 0.12 * height
    return [x - span / 2, y1, x + span / 2, y1 + height, confidence, kind]


class StubModel:
    """Emit one hoop at fixed absolute coordinates, whatever the frame."""

    def __init__(self, hoop=None):
        self.hoop = hoop

    def __call__(self, frame, device=None, conf=None, imgsz=None, classes=None, verbose=None):
        if self.hoop is None:
            return [_Result([])]
        return [_Result([_box(self.hoop, 0.5)] * 4)]


class TwoHoopModel:
    """An empty rim on the left and a rim the ball keeps reaching on the right."""

    def __init__(self, left, right, ball):
        self.left = left
        self.right = right
        self.ball = ball

    def __call__(self, frame, device=None, conf=None, imgsz=None, classes=None, verbose=None):
        boxes = [
            _box(self.left, 0.5),
            _box(self.right, 0.5),
            [
                self.ball[0] - 8,
                self.ball[1] - 8,
                self.ball[0] + 8,
                self.ball[1] + 8,
                0.4,
                0,
            ],
        ]
        return [_Result(boxes)]


class FakeCapture:
    def __init__(self, frames, fps=30.0, frame_count=None):
        self.frames = frames
        self.fps = fps
        self.frame_count = len(frames) if frame_count is None else frame_count
        self.pos = 0
        self.grabbed = None

    def isOpened(self):
        return True

    def get(self, prop):
        if prop == cv2.CAP_PROP_FPS:
            return self.fps
        if prop == cv2.CAP_PROP_FRAME_COUNT:
            return self.frame_count
        if prop == cv2.CAP_PROP_POS_FRAMES:
            return self.pos
        return 0.0

    def set(self, prop, value):
        if prop != cv2.CAP_PROP_POS_FRAMES:
            return False
        self.pos = max(0, min(int(value), len(self.frames)))
        return True

    def read(self):
        if self.pos >= len(self.frames):
            return False, None
        frame = self.frames[self.pos]
        self.pos += 1
        return True, frame

    def grab(self):
        if self.pos >= len(self.frames):
            return False
        self.grabbed = self.frames[self.pos]
        self.pos += 1
        return True

    def retrieve(self):
        return self.grabbed is not None, self.grabbed

    def release(self):
        pass


def _noise_frames(n, seed=0):
    # Flat frames keep the camera-motion estimate at zero for contract tests.
    return [np.full((360, 480, 3), 50, dtype=np.uint8) for _ in range(n)]


class HoopSelectionTests(unittest.TestCase):
    def test_picks_the_rim_receiving_the_ball(self):
        cap = FakeCapture(_noise_frames(120))
        model = TwoHoopModel((120, 200, 16), (360, 200, 16), (360, 120))
        selection = select_hoop_track(cap, model, "cpu")
        self.assertIsNotNone(selection.track)
        self.assertEqual(selection.track.at(0), (360, 200, 16))

    def test_reports_no_hoop_when_nothing_is_detected(self):
        cap = FakeCapture(_noise_frames(120))
        selection = select_hoop_track(cap, StubModel(None), "cpu")
        self.assertIsNone(selection.track)


class TypedErrorTests(unittest.TestCase):
    def test_locate_hoop_returns_init_and_rewinds(self):
        cap = FakeCapture(_noise_frames(120))
        init = _locate_hoop(cap, StubModel((240, 180, 16)), "cpu")
        self.assertEqual(init.hoop, (240, 180, 16))
        self.assertEqual(init.reference.shape, (140, 144, 3))
        self.assertEqual(init.seed_index, 0)
        self.assertEqual(cap.get(cv2.CAP_PROP_POS_FRAMES), 0)

    def test_extract_raises_hoop_not_found(self):
        cap = FakeCapture(_noise_frames(40))
        with self.assertRaises(HoopNotFoundError):
            extract(cap, StubModel(None), "cpu")

    def test_detect_fixed_raises_hoop_not_found(self):
        cap = FakeCapture(_noise_frames(40))
        with self.assertRaises(HoopNotFoundError):
            detect_fixed(cap, StubModel(None), "cpu")

    def test_extract_raises_video_decode_error_on_short_stream(self):
        cap = FakeCapture(_noise_frames(5))
        with self.assertRaises(VideoDecodeError):
            extract(cap, StubModel((240, 180, 16)), "cpu")

    def test_extract_raises_video_decode_error_on_truncated_decode(self):
        cap = FakeCapture(_noise_frames(25), frame_count=100)
        with self.assertRaises(VideoDecodeError):
            extract(cap, StubModel((240, 180, 16)), "cpu")


class ApiContractTests(unittest.TestCase):
    def test_detect_shots_endpoint_wire_keys_and_error(self):
        from fastapi import HTTPException

        import app as app_module

        class FakeDetector:
            def __init__(self, fail=False):
                self.fail = fail

            def detect_shots(self, video_url):
                if self.fail:
                    raise HoopNotFoundError("No repeatable small hoop found")
                return {
                    "total_attempts": 1,
                    "total_makes": 1,
                    "shooting_percentage": 100.0,
                    "shot_events": [
                        {"frame": 10, "is_make": True, "attempts": 1, "makes": 1}
                    ],
                }

        app_module.get_detector.cache_clear()
        with patch.object(app_module, "ShotDetectorAPI", return_value=FakeDetector()):
            svc = app_module.get_detector()
            self.assertIs(svc, app_module.get_detector())
        request = app_module.DetectShotsRequest(video_url="http://localhost/1.mp4")
        try:
            response = app_module.detect_shots(request, svc=svc)
            self.assertEqual(
                json.loads(response.body),
                {
                    "total_attempts": 1,
                    "total_makes": 1,
                    "shooting_percentage": 100.0,
                    "shot_events": [
                        {"frame": 10, "is_make": True, "attempts": 1, "makes": 1}
                    ],
                },
            )
            with self.assertRaises(HTTPException) as ctx:
                app_module.detect_shots(request, svc=FakeDetector(fail=True))
            self.assertEqual(ctx.exception.status_code, 500)
            self.assertTrue(ctx.exception.detail.startswith("Error processing video: "))
        finally:
            app_module.get_detector.cache_clear()


if __name__ == "__main__":
    unittest.main()
