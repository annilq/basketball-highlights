import unittest

from player_tracking import (
    BallObservation,
    PlayerObservation,
    infer_scorer,
    make_player_labels,
)


class ScorerInferenceTests(unittest.TestCase):
    def test_reuses_stable_labels_for_the_same_video_track_ids(self):
        first_seen = {42: 30, 7: 12, 19: 30}

        labels = make_player_labels(first_seen)

        self.assertEqual(labels, {7: "P1", 19: "P2", 42: "P3"})

    def test_attributes_a_made_shot_to_the_player_near_ball_release(self):
        balls = [
            BallObservation(frame=30, x=125, y=135, confidence=0.9),
            BallObservation(frame=45, x=205, y=110, confidence=0.8),
            BallObservation(frame=60, x=300, y=80, confidence=0.9),
        ]
        players = [
            PlayerObservation(frame=30, label="P1", box=(100, 100, 150, 220)),
            PlayerObservation(frame=30, label="P2", box=(500, 100, 550, 220)),
        ]

        scorer = infer_scorer(
            event_frame=60,
            hoop=(300, 80),
            hoop_span=30,
            fps=30,
            balls=balls,
            players=players,
        )

        self.assertEqual(scorer, "P1")

    def test_leaves_scorer_unknown_when_two_players_share_the_release_area(self):
        balls = [
            BallObservation(frame=30, x=140, y=135, confidence=0.9),
            BallObservation(frame=60, x=300, y=80, confidence=0.9),
        ]
        players = [
            PlayerObservation(frame=30, label="P1", box=(100, 100, 155, 220)),
            PlayerObservation(frame=30, label="P2", box=(125, 100, 180, 220)),
        ]

        scorer = infer_scorer(
            event_frame=60,
            hoop=(300, 80),
            hoop_span=30,
            fps=30,
            balls=balls,
            players=players,
        )

        self.assertIsNone(scorer)

    def test_uses_a_nearby_player_observation_when_the_exact_frame_is_missing(self):
        scorer = infer_scorer(
            event_frame=60,
            hoop=(300, 80),
            hoop_span=30,
            fps=30,
            balls=[
                BallObservation(30, 125, 135, 0.9),
                BallObservation(60, 300, 80, 0.9),
            ],
            players=[PlayerObservation(27, "P1", (100, 100, 150, 220))],
        )

        self.assertEqual(scorer, "P1")

    def test_attributes_a_ball_just_above_the_player_as_a_release_candidate(self):
        scorer = infer_scorer(
            event_frame=60,
            hoop=(300, 80),
            hoop_span=30,
            fps=30,
            balls=[
                BallObservation(30, 165, 90, 0.9),
                BallObservation(60, 300, 80, 0.9),
            ],
            players=[
                PlayerObservation(30, "P1", (100, 150, 150, 320)),
                PlayerObservation(30, "P2", (450, 150, 500, 320)),
            ],
        )

        self.assertEqual(scorer, "P1")

    def test_leaves_scorer_unknown_when_no_ball_reaches_the_detected_hoop(self):
        scorer = infer_scorer(
            event_frame=60,
            hoop=(300, 80),
            hoop_span=30,
            fps=30,
            balls=[BallObservation(30, 120, 135, 0.9)],
            players=[
                PlayerObservation(30, "P1", (100, 100, 150, 220)),
            ],
        )

        self.assertIsNone(scorer)

    def test_does_not_extend_release_path_through_older_shot_windows(self):
        balls = [
            BallObservation(
                frame,
                100 + frame * 200 / 112,
                200 - frame * 120 / 112,
                0.9,
            )
            for frame in range(0, 113, 14)
        ]
        balls.append(BallObservation(112, 300, 80, 0.9))

        scorer = infer_scorer(
            event_frame=120,
            hoop=(300, 80),
            hoop_span=30,
            fps=30,
            balls=balls,
            players=[PlayerObservation(0, "P1", (80, 180, 130, 300))],
        )

        self.assertIsNone(scorer)

    def test_uses_only_the_highest_confidence_ball_per_frame(self):
        scorer = infer_scorer(
            event_frame=60,
            hoop=(300, 80),
            hoop_span=30,
            fps=30,
            balls=[
                BallObservation(30, 125, 135, 0.4),
                BallObservation(30, 180, 135, 0.9),
                BallObservation(60, 300, 80, 0.9),
            ],
            players=[
                PlayerObservation(30, "P1", (100, 100, 150, 220)),
                PlayerObservation(30, "P2", (160, 100, 210, 220)),
            ],
        )

        self.assertEqual(scorer, "P2")


if __name__ == "__main__":
    unittest.main()
