"""Choose the hoop that is actually in play, even when the frame shows several.

A frame may hold two rims, or one rim that the camera pans across. Cropping to
the frame centre to avoid the second hoop also discards every hoop that is not
centred, so this module replaces geometric guessing with evidence: hoops are
detected across the whole frame, linked into per-hoop tracklets that follow the
camera, and scored by the signs that a game is being played at that hoop.
"""

from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

Hoop = tuple[int, int, int]

SAMPLE_INTERVAL_SEC = 1.0
HOOP_IMGSZ = 1280
RAW_CONF = 0.08
CONF_LADDER = (0.25, 0.15, 0.10)
ASPECT_MIN, ASPECT_MAX = 0.45, 1.8
MIN_SPAN = 8.0
MAX_SPAN_FRACTION = 0.15
RIM_DROP = 0.12
PLAYER_CONF = 0.35
MIN_TRACKLET_DETECTIONS = 3
MAX_GAP_SAMPLES = 20
MERGE_RADIUS_SPANS = 0.8
LINK_RADIUS_SPANS = 4.0
# Linking compares two detections to each other, so it can be lenient. Extending
# compares a detection to the rim already chosen, where a different-sized box is
# a different object (a wall poster, not the rim).
SPAN_TOLERANCE = 0.6
EXTEND_SPAN_TOLERANCE = 0.3

# Rims and nets look alike; a game does not. Occupancy and ball traffic lead.
WEIGHT_OCCUPANCY = 0.32
WEIGHT_BALL = 0.30
WEIGHT_PERSISTENCE = 0.22
WEIGHT_CONFIDENCE = 0.10
WEIGHT_STABILITY = 0.06

_PLAYER_MODELS: dict[str, object] = {}


class HoopSelectionError(Exception):
    """No hoop carried enough evidence to be treated as the one in play."""


@dataclass(frozen=True)
class HoopDetection:
    frame: int
    x: float
    y: float
    span: float
    confidence: float


@dataclass(frozen=True)
class HoopAnchor:
    frame: int
    hoop: Hoop
    confidence: float


@dataclass(frozen=True)
class HoopSelection:
    """What the scan found, including why it found nothing."""

    track: HoopTrack | None
    decoded: int
    samples: int
    ranked: tuple[dict, ...]


class HoopTrack:
    """Piecewise hoop position, so a panning camera cannot desynchronise it."""

    def __init__(self, anchors):
        ordered = tuple(sorted(anchors, key=lambda anchor: anchor.frame))
        if not ordered:
            raise HoopSelectionError("Hoop track needs at least one anchor")
        self.anchors = ordered

    def at(self, frame: int) -> Hoop:
        """Interpolate the rim between anchors instead of snapping to the nearest.

        Snapping steps the rim by a whole detection error at every midpoint,
        which is larger than the tracking window tolerates on a slow pan.
        """
        first, last = self.anchors[0], self.anchors[-1]
        if frame <= first.frame:
            return first.hoop
        if frame >= last.frame:
            return last.hoop
        for before, after in zip(self.anchors, self.anchors[1:]):
            if before.frame <= frame <= after.frame:
                span_gap = after.frame - before.frame
                ratio = 0.0 if span_gap <= 0 else (frame - before.frame) / span_gap
                return tuple(
                    int(round(before.hoop[i] + ratio * (after.hoop[i] - before.hoop[i])))
                    for i in range(3)
                )
        return last.hoop

    def median(self) -> Hoop:
        values = np.median(np.array([a.hoop for a in self.anchors], dtype=float), axis=0)
        return int(round(values[0])), int(round(values[1])), int(round(values[2]))

    def seed(self) -> Hoop:
        """Hoop to anchor the reference tile on, which is built at frame zero.

        A rim that barely moves is best described by the mean of its track: the
        detections jitter by a pixel or two, and an even count of them makes the
        median round to one edge of that jitter. A panning rim has no single
        position, so only the anchor nearest frame zero agrees with the
        reference frame.
        """
        values = np.array([anchor.hoop for anchor in self.anchors], dtype=float)
        centre = np.median(values[:, :2], axis=0)
        if (np.abs(values[:, :2] - centre) <= values[:, 2:3]).all():
            mean = values.mean(axis=0)
            return int(round(mean[0])), int(round(mean[1])), int(round(mean[2]))
        return self.at(0)


@dataclass
class _Sample:
    ordinal: int
    frame: int
    hoops: tuple[HoopDetection, ...]
    shift: tuple[float, float]


@dataclass
class _Tracklet:
    detections: list[HoopDetection]
    shift: tuple[float, float]
    ordinal: int

    def add(self, detection: HoopDetection, sample: _Sample) -> None:
        self.detections.append(detection)
        self.shift = sample.shift
        self.ordinal = sample.ordinal

    def predict(self, sample: _Sample) -> tuple[float, float, float]:
        """Carry the last detection forward by the camera motion since then."""
        last = self.detections[-1]
        return (
            last.x + sample.shift[0] - self.shift[0],
            last.y + sample.shift[1] - self.shift[1],
            last.span,
        )


def _player_model(path):
    if path is None:
        return None
    cached = _PLAYER_MODELS.get(path)
    if cached is None:
        from ultralytics import YOLO

        cached = YOLO(path)
        _PLAYER_MODELS[path] = cached
    return cached


def _shift(previous, current) -> tuple[float, float]:
    """Measure camera motion as the displacement of scene content."""
    height, width = current.shape[:2]
    small = 240
    scale_w = small / max(1, width)
    scale_h = max(1, round(height * scale_w))
    size = (small, scale_h)
    a = np.float32(cv2.resize(previous, size, interpolation=cv2.INTER_AREA))
    b = np.float32(cv2.resize(current, size, interpolation=cv2.INTER_AREA))
    window = cv2.createHanningWindow(size, cv2.CV_32F)
    try:
        (dx, dy), response = cv2.phaseCorrelate(a, b, window)
    except cv2.error:
        return 0.0, 0.0
    if not np.isfinite(response):
        return 0.0, 0.0
    return dx / scale_w, dy / scale_w


def _detect(model, frame, index, device, width):
    result = model(
        frame,
        device=device,
        conf=RAW_CONF,
        imgsz=HOOP_IMGSZ,
        # Ultralytics keeps the last call's filters on its predictor, so a
        # classes=[0] call elsewhere in the service would silently leave every
        # later call here without rims. Pin it back to "all classes".
        classes=None,
        verbose=False,
    )[0]
    hoops = []
    balls = []
    for x1, y1, x2, y2, confidence, kind in result.boxes.data.tolist():
        span = x2 - x1
        height = y2 - y1
        if int(kind) == 1:
            if not ASPECT_MIN * span < height < ASPECT_MAX * span:
                continue
            if not MIN_SPAN <= span <= MAX_SPAN_FRACTION * width:
                continue
            hoops.append(
                HoopDetection(
                    frame=index,
                    x=(x1 + x2) / 2,
                    y=y1 + RIM_DROP * height,
                    span=span,
                    confidence=confidence,
                )
            )
        elif int(kind) == 0:
            balls.append(((x1 + x2) / 2, (y1 + y2) / 2, span))
    return tuple(_merge(hoops)), tuple(balls)


def _merge(hoops):
    """Drop duplicate boxes the model emits for the same rim."""
    kept = []
    for hoop in sorted(hoops, key=lambda item: -item.confidence):
        if any(
            abs(hoop.x - other.x) <= MERGE_RADIUS_SPANS * min(hoop.span, other.span)
            and abs(hoop.y - other.y)
            <= MERGE_RADIUS_SPANS * min(hoop.span, other.span)
            for other in kept
        ):
            continue
        kept.append(hoop)
    return kept


def _feet(player, frame, device):
    if player is None:
        return ()
    result = player(
        frame, device=device, conf=PLAYER_CONF, classes=[0], verbose=False
    )[0]
    return tuple(
        ((x1 + x2) / 2, y2)
        for x1, _y1, x2, y2, _confidence, _kind in result.boxes.data.tolist()
    )


def _scan(cap, model, device, player_model_path):
    """Sample the timeline once, keeping balls and players at the same frames."""
    fps = cap.get(cv2.CAP_PROP_FPS)
    if not 8 <= fps <= 120:
        fps = 30.0
    stride = max(1, round(fps * SAMPLE_INTERVAL_SEC))
    player = _player_model(player_model_path)

    samples = []
    feet_by_frame = {}
    balls_by_frame = {}
    previous = None
    shift = (0.0, 0.0)
    index = 0
    decoded = 0

    if not cap.set(cv2.CAP_PROP_POS_FRAMES, 0):
        return samples, feet_by_frame, balls_by_frame, 0, 0
    width = 0
    while True:
        if not cap.grab():
            break
        decoded += 1
        if index % stride:
            index += 1
            continue
        ok, frame = cap.retrieve()
        if not ok:
            break
        width = frame.shape[1]
        hoops, balls = _detect(model, frame, index, device, width)
        current = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        if previous is not None:
            dx, dy = _shift(previous, current)
            shift = (shift[0] + dx, shift[1] + dy)
        previous = current
        samples.append(
            _Sample(
                ordinal=len(samples), frame=index, hoops=hoops, shift=shift
            )
        )
        feet_by_frame[index] = _feet(player, frame, device)
        balls_by_frame[index] = balls
        index += 1
    return samples, feet_by_frame, balls_by_frame, decoded, width


def _link(samples, threshold):
    """Follow each physical hoop through the camera motion, one sample at a time."""
    tracklets: list[_Tracklet] = []
    for sample in samples:
        detections = [
            hoop for hoop in sample.hoops if hoop.confidence >= threshold
        ]
        recent = [
            tracklet
            for tracklet in tracklets
            if sample.ordinal - tracklet.ordinal <= MAX_GAP_SAMPLES
        ]
        for detection in sorted(detections, key=lambda item: -item.confidence):
            match = None
            closest = None
            for tracklet in recent:
                px, py, span = tracklet.predict(sample)
                radius = LINK_RADIUS_SPANS * span
                distance = float(np.hypot(detection.x - px, detection.y - py))
                if (
                    distance <= radius
                    and abs(detection.span - span) <= SPAN_TOLERANCE * span
                    and (closest is None or distance < closest)
                ):
                    closest = distance
                    match = tracklet
            if match is None:
                tracklets.append(
                    _Tracklet([detection], sample.shift, sample.ordinal)
                )
            else:
                match.add(detection, sample)
    return tracklets


def _rank(tracklets, feet_by_frame, balls_by_frame, sample_count):
    rows = []
    for tracklet in tracklets:
        occupancy = 0
        ball = 0
        for detection in tracklet.detections:
            feet = feet_by_frame.get(detection.frame, ())
            if any(
                abs(fx - detection.x) <= 5 * detection.span
                and detection.y - 2 * detection.span
                <= fy
                <= detection.y + 12 * detection.span
                for fx, fy in feet
            ):
                occupancy += 1
            balls = balls_by_frame.get(detection.frame, ())
            if any(
                abs(bx - detection.x) <= 3 * detection.span
                and detection.y - 14 * detection.span
                <= by
                <= detection.y + 2 * detection.span
                for bx, by, _span in balls
            ):
                ball += 1
        spans = np.array([d.span for d in tracklet.detections], dtype=float)
        rows.append(
            {
                "tracklet": tracklet,
                "occupancy": occupancy,
                "ball": ball,
                "persistence": len(tracklet.detections) / max(1, sample_count),
                "confidence": float(
                    np.mean([d.confidence for d in tracklet.detections])
                ),
                "stability": float(spans.mean() / (spans.std() + 1e-3)),
            }
        )
    for key in ("occupancy", "ball", "persistence", "confidence", "stability"):
        top = max(row[key] for row in rows) if rows else 0.0
        for row in rows:
            row[key + "_norm"] = row[key] / top if top else 0.0
    for row in rows:
        row["score"] = (
            WEIGHT_OCCUPANCY * row["occupancy_norm"]
            + WEIGHT_BALL * row["ball_norm"]
            + WEIGHT_PERSISTENCE * row["persistence_norm"]
            + WEIGHT_CONFIDENCE * row["confidence_norm"]
            + WEIGHT_STABILITY * row["stability_norm"]
        )
    return sorted(rows, key=lambda row: (-row["score"], -row["confidence"]))


def _extend(samples, winner, threshold):
    """Carry the chosen hoop across the timeline, re-acquiring it after gaps.

    The winning tracklet only proves which rim is in play. A pan can take that
    rim out of frame and back, so its identity is re-acquired: a detection near
    the motion-compensated prediction wins, and a lone plausible detection is
    accepted where the prediction finds nothing at all.
    """
    spans = np.array([d.span for d in winner.detections], dtype=float)
    span = float(np.median(spans))
    anchors = []
    # Seed from the proof the rim exists, otherwise the first sample (which may
    # hold two rims) can never be resolved and no anchor is ever accepted.
    last = winner.detections[0]
    last_shift = (0.0, 0.0)
    for sample in samples:
        detections = [
            hoop for hoop in sample.hoops if hoop.confidence >= threshold
        ]
        if not detections:
            continue
        chosen = None
        px = last.x + sample.shift[0] - last_shift[0]
        py = last.y + sample.shift[1] - last_shift[1]
        near = [
            hoop
            for hoop in detections
            if abs(hoop.span - span) <= EXTEND_SPAN_TOLERANCE * span
            and float(np.hypot(hoop.x - px, hoop.y - py))
            <= LINK_RADIUS_SPANS * last.span
        ]
        if near:
            chosen = min(
                near, key=lambda hoop: float(np.hypot(hoop.x - px, hoop.y - py))
            )
        if chosen is None and len(detections) == 1:
            # A large pan defeats the motion estimate outright (phase correlation
            # gives up), so distance cannot be the gate here. Identity is: a lone
            # box of the rim's own size is the rim.
            other = detections[0]
            if abs(other.span - span) <= EXTEND_SPAN_TOLERANCE * span:
                chosen = other
        if chosen is None:
            continue
        anchors.append(chosen)
        last, last_shift = chosen, sample.shift
    return anchors


def select_hoop_track(cap, model, device, player_model_path=None):
    """Return the hoop that carries the most evidence of live play."""
    samples, feet_by_frame, balls_by_frame, decoded, width = _scan(
        cap, model, device, player_model_path
    )
    if not width:
        return HoopSelection(track=None, decoded=decoded, samples=len(samples), ranked=())

    for threshold in CONF_LADDER:
        tracklets = [
            tracklet
            for tracklet in _link(samples, threshold)
            if len(tracklet.detections) >= MIN_TRACKLET_DETECTIONS
        ]
        if not tracklets:
            continue
        ranked = _rank(tracklets, feet_by_frame, balls_by_frame, len(samples))
        if not ranked:
            continue
        best = ranked[0]
        anchors = [
            HoopAnchor(
                frame=detection.frame,
                hoop=(
                    int(round(detection.x)),
                    int(round(detection.y)),
                    int(round(detection.span)),
                ),
                confidence=detection.confidence,
            )
            for detection in _extend(samples, best["tracklet"], threshold)
        ]
        if len(anchors) < MIN_TRACKLET_DETECTIONS:
            continue
        return HoopSelection(
            track=HoopTrack(anchors),
            decoded=decoded,
            samples=len(samples),
            ranked=tuple(ranked),
        )
    return HoopSelection(track=None, decoded=decoded, samples=len(samples), ranked=())
