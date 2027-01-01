"""Player IDs and conservative made-shot scorer attribution."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import TypedDict


@dataclass(frozen=True)
class BallObservation:
    frame: int
    x: float
    y: float
    confidence: float


@dataclass(frozen=True)
class PlayerObservation:
    frame: int
    label: str
    box: tuple[float, float, float, float]


class PlayerTrack(TypedDict):
    label: str
    first_frame: int
    last_frame: int
    observation_count: int


def make_player_labels(first_seen: dict[int, int]) -> dict[int, str]:
    """Assign deterministic video-local labels by each track's first frame."""
    ordered = sorted(first_seen.items(), key=lambda item: (item[1], item[0]))
    return {
        track_id: f"P{index}"
        for index, (track_id, _) in enumerate(ordered, start=1)
    }


def _distance_to_box(
    x: float, y: float, box: tuple[float, float, float, float]
) -> float:
    left, top, right, bottom = box
    dx = max(left - x, 0, x - right)
    dy = max(top - y, 0, y - bottom)
    return math.hypot(dx, dy)


def infer_scorer(
    *,
    event_frame: int,
    hoop: tuple[float, float],
    hoop_span: float,
    fps: float,
    balls: list[BallObservation],
    players: list[PlayerObservation],
) -> str | None:
    """Return a scorer only when the ball path connects the player to the rim."""
    if not balls or not players or fps <= 0 or hoop_span <= 0:
        return None

    hx, hy = hoop
    window_start = event_frame - round(fps * 2.0)
    window_end = event_frame + round(fps * 0.2)
    best_ball_by_frame: dict[int, BallObservation] = {}
    for ball in balls:
        if not window_start <= ball.frame <= window_end:
            continue
        previous = best_ball_by_frame.get(ball.frame)
        if previous is None or ball.confidence > previous.confidence:
            best_ball_by_frame[ball.frame] = ball
    event_balls = list(best_ball_by_frame.values())
    near_rim = [
        ball
        for ball in event_balls
        if event_frame - round(fps * 0.75)
        <= ball.frame
        <= event_frame + round(fps * 0.15)
        and math.hypot(ball.x - hx, ball.y - hy) <= hoop_span * 3.5
    ]
    if not near_rim:
        return None

    rim_ball = min(
        near_rim,
        key=lambda ball: abs(event_frame - ball.frame)
        + math.hypot(ball.x - hx, ball.y - hy) / hoop_span,
    )
    path = [rim_ball]
    previous = rim_ball
    for ball in sorted(
        (item for item in event_balls if item.frame < rim_ball.frame),
        key=lambda item: item.frame,
        reverse=True,
    ):
        elapsed = (previous.frame - ball.frame) / fps
        if elapsed > 1.1:
            break
        travel = math.hypot(previous.x - ball.x, previous.y - ball.y)
        if travel > max(80, elapsed * 600):
            break
        path.append(ball)
        previous = ball

    frame_tolerance = max(2, round(fps * 0.12))
    for ball in reversed(path):
        distances: dict[
            str, tuple[float, tuple[float, float, float, float]]
        ] = {}
        for player in players:
            if abs(player.frame - ball.frame) > frame_tolerance:
                continue
            distance = _distance_to_box(ball.x, ball.y, player.box)
            previous = distances.get(player.label)
            if previous is None or distance < previous[0]:
                distances[player.label] = (distance, player.box)

        ranked = sorted(
            (
                (label, distance, box)
                for label, (distance, box) in distances.items()
            ),
            key=lambda item: item[1],
        )
        if not ranked:
            continue
        best_label, best_distance, box = ranked[0]
        left, top, right, bottom = box
        contact_limit = max(60, (bottom - top) * 0.45)
        if best_distance > contact_limit:
            continue
        if len(ranked) > 1 and ranked[1][1] - best_distance < 16:
            return None
        return best_label

    return None
