"""Run from apps/shot-detector with python -m unittest test_fixed_hoop."""

import unittest
from pathlib import Path

import numpy as np

from fixed_hoop import classify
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
        detector = ShotDetectorAPI(str(here / "best.pt"))
        result = detector.detect_shots(str(here / "shot.mp4"))
        self.assertEqual(result["total_attempts"], len(expected))
        self.assertEqual(result["total_makes"], len(made))
        self.assertEqual(result["shooting_percentage"], 97.09)
        self.assertEqual(len(result["shot_events"]), len(expected))
        for event, (ref, hit) in zip(result["shot_events"], expected):
            with self.subTest(frame=ref):
                self.assertIs(event["is_make"], hit)
                self.assertLessEqual(abs(event["frame"] - ref), 9)


if __name__ == "__main__":
    unittest.main()
