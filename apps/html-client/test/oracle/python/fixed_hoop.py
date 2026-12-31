"""Distant, stationary hoops: localize once, then inspect every frame at native resolution."""

from __future__ import annotations

import math
from collections import deque
from dataclasses import dataclass
from typing import TypedDict

import cv2
import numpy as np

# Normalised tile contract: features() and classify() thresholds depend on these.
TILE_W, TILE_H, HOOP_WIDTH = 144, 140, 28
TRACK_QUALITY = 0.45
UNSTABLE_LIMIT_SEC = 0.5
SEARCH_PAD_MIN = 24
SAMPLE_FRACTIONS = (0.02, 0.10, 0.25, 0.50, 0.75, 0.95)
SAMPLE_FRAMES = 10
OPENING_FRAMES = 40
CALIBRATION_FRAMES = 30
MAX_BUFFER_BYTES = 160 * 1024**2

Hoop = tuple[int, int, int]


class ShotEvent(TypedDict):
    frame: int
    is_make: bool
    attempts: int
    makes: int


class DetectionResult(TypedDict):
    total_attempts: int
    total_makes: int
    shooting_percentage: float
    shot_events: list[ShotEvent]


class ShotDetectionError(Exception):
    """Base class for detection failures that must not become a silent 0/0."""


class HoopNotFoundError(ShotDetectionError):
    """No repeatable small hoop could be localized in this video."""


class VideoDecodeError(ShotDetectionError):
    """Video could not be decoded through, or its geometry changed mid-stream."""


@dataclass(frozen=True)
class HoopInit:
    hoop: Hoop
    seed_frame: np.ndarray
    reference: np.ndarray
    seed_index: int


def tile_bounds(span: int) -> tuple[int, int, int]:
    """Return (half_width, top, bottom) offsets for a hoop of width span."""
    half = round(span * (TILE_W // 2) / HOOP_WIDTH)
    return half, -3 * span, 2 * span


def locate(model, frames, device):
    """Vote across zoomed views. Do not commit to a single-frame detection."""
    height, width = frames[0].shape[:2]
    # A small target on a wide shot often disappears in a full-frame resize.
    votes = []
    for frame in frames[:: max(1, len(frames) // 8)]:
        size = min(width // 3, height)
        left, top = (width - size) // 2, max(0, (height - size) // 10)
        tile = frame[top : top + size, left : left + size]
        result = model(tile, device=device, conf=0.10, verbose=False)[0]
        for x1, y1, x2, y2, conf, kind in result.boxes.data.tolist():
            span = x2 - x1
            if (
                int(kind) == 1
                and 0.5 * span < y2 - y1 < 1.6 * span
                and max(10, width * 0.018) <= span <= width * 0.038
            ):
                votes.append(
                    (left + (x1 + x2) / 2, top + y1 + 0.12 * (y2 - y1), span, conf)
                )
    if not votes:
        return None
    a = np.array(votes)
    same = np.linalg.norm(a[:, None, :2] - a[None, :, :2], axis=2) < a[:, 2:3] * 0.38
    group = a[same[(same @ a[:, 3]).argmax()]]
    if len(group) < 3 or group[:, 3].sum() < 1.2:
        return None
    x, y, span = np.rint(np.median(group[:, :3], axis=0)).astype(int)
    if min(x, width - x, y, height - y) < 3.4 * span:
        return None
    return int(x), int(y), int(span)


def _read_frames(cap, limit: int, max_bytes: int = MAX_BUFFER_BYTES) -> list[np.ndarray]:
    frames = []
    for _ in range(limit):
        ok, frame = cap.read()
        if not ok:
            break
        frames.append(frame)
        if frame.nbytes * len(frames) >= max_bytes:
            break
    return frames


def _seek(cap, index: int) -> bool:
    if not cap.set(cv2.CAP_PROP_POS_FRAMES, index):
        return False
    pos = cap.get(cv2.CAP_PROP_POS_FRAMES)
    return pos < 0 or abs(pos - index) <= 1


def _locate_hoop(cap, model, device: str) -> HoopInit:
    """Vote locate() across the timeline, build a reference tile, rewind to frame 0."""
    opening = _read_frames(cap, OPENING_FRAMES)
    if len(opening) < 12:
        raise VideoDecodeError("Could not read enough opening frames")
    first = locate(model, opening, device)

    timeline = []
    count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    if count > SAMPLE_FRAMES and _seek(cap, 0):
        for frac in SAMPLE_FRACTIONS:
            index = min(count - SAMPLE_FRAMES, max(0, int(count * frac)))
            if not _seek(cap, index):
                continue
            buf = _read_frames(cap, SAMPLE_FRAMES)
            if len(buf) < SAMPLE_FRAMES:
                continue
            hoop = locate(model, buf, device)
            if hoop:
                timeline.append((index, hoop))

    samples = timeline + ([(0, first)] if first else [])
    if not samples:
        raise HoopNotFoundError("No repeatable small hoop found")
    median = tuple(int(round(v)) for v in np.median([h for _, h in samples], axis=0))
    tol = max(2, median[2] // 4)
    # Opening corroboration keeps the exact calibrated hoop on stationary footage.
    if (
        first
        and math.hypot(first[0] - median[0], first[1] - median[1]) <= tol
        and abs(first[2] - median[2]) <= tol
    ):
        hoop = first
        seed_index = 0
        seed_frame = opening[0]
    else:
        hoop = median
        seed_index = timeline[len(timeline) // 2][0] if timeline else 0
        if not _seek(cap, seed_index):
            raise VideoDecodeError("Could not seek to hoop seed frame")
        ok, seed_frame = cap.read()
        if not ok:
            raise VideoDecodeError("Could not decode hoop seed frame")

    align = Stabilizer(seed_frame, hoop)
    cal_start = max(0, seed_index - CALIBRATION_FRAMES)
    if not _seek(cap, cal_start):
        raise VideoDecodeError("Could not seek to calibration window")
    cal = []
    for frame in _read_frames(cap, CALIBRATION_FRAMES):
        img, quality = align.crop(frame)
        if img is not None and quality >= TRACK_QUALITY:
            cal.append(img)
    if cal:
        ref = np.median(cal, axis=0).astype("uint8")
    else:
        fallback, _ = align.crop(seed_frame)
        if fallback is None:
            raise VideoDecodeError("Could not build hoop reference tile")
        ref = fallback

    if not _seek(cap, 0):
        raise VideoDecodeError("Could not rewind video to frame 0")
    if not cap.grab():
        raise VideoDecodeError("Could not decode frame 0")
    if not _seek(cap, 0):
        raise VideoDecodeError("Could not rewind video to frame 0")
    return HoopInit(hoop=hoop, seed_frame=seed_frame, reference=ref, seed_index=seed_index)


class Stabilizer:
    """Track a patch of backboard just above the rim; normalize hoop width to 28."""

    def __init__(self, frame, hoop: Hoop, pad: int | None = None):
        x, y, span = hoop
        self.x, self.y, self.span = x, y, span
        self.pad = max(SEARCH_PAD_MIN, 2 * span) if pad is None else pad
        self.template = cv2.cvtColor(
            frame[y - 2 * span : y - span // 3, x - 2 * span : x + span * 2],
            cv2.COLOR_BGR2GRAY,
        )

    def crop(self, frame):
        x, y, s = self.x, self.y, self.span
        pad = self.pad
        top, left = y - 2 * s - pad, x - 2 * s - pad
        bottom, right = y - s // 3 + pad, x + 2 * s + pad
        if top < 0 or left < 0 or bottom > frame.shape[0] or right > frame.shape[1]:
            return None, 0.0
        search = frame[top:bottom, left:right]
        gray = cv2.cvtColor(search, cv2.COLOR_BGR2GRAY)
        _, quality, _, (u, v) = cv2.minMaxLoc(
            cv2.matchTemplate(gray, self.template, cv2.TM_CCOEFF_NORMED)
        )
        x += u - pad
        y += v - pad
        if quality >= TRACK_QUALITY:
            self.x, self.y = x, y
        x, y = self.x, self.y
        half, tile_top, tile_bottom = tile_bounds(s)
        if (
            y + tile_top < 0
            or x - half < 0
            or y + tile_bottom > frame.shape[0]
            or x + half > frame.shape[1]
        ):
            return None, quality
        tile = frame[y + tile_top : y + tile_bottom, x - half : x + half]
        return cv2.resize(tile, (TILE_W, TILE_H)), quality

    def refresh(self, frame):
        x, y, s = self.x, self.y, self.span
        top, bottom = y - 2 * s, y - s // 3
        left, right = x - 2 * s, x + 2 * s
        if top < 0 or left < 0 or bottom > frame.shape[0] or right > frame.shape[1]:
            return
        self.template = cv2.cvtColor(
            frame[top:bottom, left:right], cv2.COLOR_BGR2GRAY
        )


def extract(cap, model, device):
    fps = cap.get(cv2.CAP_PROP_FPS)
    if not 8 <= fps <= 120:
        fps = 30
    init = _locate_hoop(cap, model, device)
    align = Stabilizer(init.seed_frame, init.hoop)
    ref = init.reference
    shape = init.seed_frame.shape
    lag = deque(maxlen=max(1, round(fps * 0.13)))
    cuts = [0]
    rows = []
    prev = None
    unstable = 0
    i = 0
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        if frame.shape != shape:
            raise VideoDecodeError("Video frame geometry changed mid-stream")
        img, quality = align.crop(frame)
        unstable = unstable + 1 if (img is None or quality < TRACK_QUALITY) else 0
        if unstable >= fps * UNSTABLE_LIMIT_SEC:
            align.refresh(frame)
            unstable = 0
        thumb = cv2.resize(frame, (160, 90), interpolation=cv2.INTER_AREA)[
            30:64, 20:140
        ]
        if prev is not None and cv2.absdiff(thumb, prev).mean() > 10:
            lag.clear()
            cuts.append(i)
        prev = thumb
        if img is None:
            img = ref
        rows.append(features(img, ref, lag[0] if lag else img))
        lag.append(img)
        i += 1
    if not rows:
        raise VideoDecodeError("No frames decoded")
    # A copied MP4 may report a GOP of non-displayed lead-in frames.
    expected = cap.get(cv2.CAP_PROP_FRAME_COUNT)
    if 0 < expected < 10**8 and len(rows) + 2 * fps < expected * 0.95:
        raise VideoDecodeError("Video decoding ended early")
    cuts.append(len(rows))
    return np.array(rows), cuts, fps


def features(img, ref, before):
    """Return upper and lower ball peaks (x,y,support), net and rim motion, and inner ball support."""
    # Normalised ROI 144x140, centre at (72,84), hoop width 28.
    b, g, r = cv2.split(img.astype(np.int16))
    moved = cv2.cvtColor(cv2.absdiff(img, ref), cv2.COLOR_BGR2GRAY)
    # Orange/brown foreground occupancy in an approximate ball core.
    warm = (r > g + 10) & (r > b + 14) & (g > b - 16) & (g > 22)
    ball = cv2.boxFilter(
        (warm & (moved > 18)).astype("uint8"), cv2.CV_16U, (9, 9), normalize=False
    )

    def peak(x, y, dx, dy):
        roi = ball[y + 84 : y + dy + 84, x + 72 : x + dx + 72]
        _, s, _, (u, v) = cv2.minMaxLoc(roi)
        return x + u, y + v, int(s)

    motion = cv2.absdiff(img, before)
    return (
        *peak(-58, -67, 116, 63),
        *peak(-60, 5, 120, 43),
        motion[88:107, 61:83].mean(),
        motion[75:87, 60:84].mean(),
        peak(-13, 6, 26, 20)[2],
    )


def classify(z, cuts, fps):
    """Recover one contact per continuous approach, never across a cut."""
    events = []

    def frames(seconds):
        return max(1, round(seconds * fps))

    for lo, hi in zip(cuts, cuts[1:]):
        x, y, n = z[lo:hi, :3].T
        near = np.flatnonzero((abs(x) <= 21) & (y >= -25) & (n >= 13)) + lo
        # Split separate shots but keep a rattle around the rim together.
        for group in np.split(near, np.flatnonzero(np.diff(near) > frames(0.42)) + 1):
            if not len(group):
                continue
            end = group[-1]
            start = max(lo, group[0] - frames(0.34))
            post = z[end + 1 : min(hi, end + frames(0.65) + 1)]
            if len(post) < frames(0.18):
                continue
            track = z[start : end + 1]
            track = track[(track[:, 2] >= 13) & (abs(track[:, 0]) <= 54)]
            if len(track) < 2:
                continue
            net = post[:, 6]
            sustained = (net > 9).sum() >= frames(0.23) and net.max() > 13
            # For faint or short net motion also require a ball in the net.
            in_net = post[: frames(0.35), 8]
            supported = (
                (in_net >= 24).sum() >= frames(0.09)
                and (net > 8).sum() >= frames(0.16)
                and net.max() >= 11
            )
            rim = z[max(lo, end - 3) : min(hi, end + frames(0.30)), 7]
            bottom = np.argmax(track[:, 1])
            fall = track[bottom, 1] - track[: bottom + 1, 1].min()
            # A clip that starts with a ball already bouncing out lacks an approach.
            if group[0] - lo <= 1 and fall < 6:
                continue
            away = post[
                (abs(post[:, 0]) >= 24) & (post[:, 2] >= 32) & (post[:, 1] > -36)
            ]
            low = post[(abs(post[:, 3]) >= 19) & (post[:, 4] >= 8) & (post[:, 5] >= 23)]
            rebound = len(away) >= frames(0.16)
            made = (sustained or supported) and rim.max() >= 9 and not rebound
            # For misses require a descent and an exit, not just a lateral pass.
            miss = (
                fall >= 8
                and track[bottom, 1] >= -15
                and (
                    rebound
                    or (len(low) >= frames(0.09) and np.ptp(track[:, 0]) <= 2 * fall)
                )
            )
            if not (made or miss):
                continue
            if made:
                at = end
            else:
                # A miss can roll or bounce to the side before dropping away.
                at = group[np.argmin(np.hypot(z[group, 0], z[group, 1]))]
            events.append((int(at), bool(made)))
    return events


def detect_fixed(cap, model, device) -> DetectionResult:
    """Return the exact /detect-shots result or raise a typed ShotDetectionError."""
    events = classify(*extract(cap, model, device))
    shots = []
    makes = 0
    for attempts, (frame, made) in enumerate(events, 1):
        makes += int(made)
        shots.append(
            {"frame": frame, "is_make": made, "attempts": attempts, "makes": makes}
        )
    return {
        "total_attempts": len(events),
        "total_makes": makes,
        "shooting_percentage": round(100 * makes / len(events), 2) if events else 0.0,
        "shot_events": shots,
    }
