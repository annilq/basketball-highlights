"""Choose the hoop in play, follow it through camera motion, inspect every frame."""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from typing import TypedDict

import cv2
import numpy as np
from hoop_selection import HoopTrack, select_hoop_track

# Normalised tile contract: features() and classify() thresholds depend on these.
TILE_W, TILE_H, HOOP_WIDTH = 144, 140, 28
TRACK_QUALITY = 0.45
UNSTABLE_LIMIT_SEC = 0.5
SEARCH_PAD_MIN = 24
RESEED_SPANS = 0.5
MAX_DRIFT_SPANS = 3
CUT_RESPONSE = 0.6
# Background model for features(): tiles sampled across this many seconds.
BG_INTERVAL_SEC = 0.1
BG_SAMPLES = 9
CALIBRATION_FRAMES = 30
MIN_DECODED_FRAMES = 12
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
    track: HoopTrack


def tile_bounds(span: int) -> tuple[int, int, int]:
    """Return (half_width, top, bottom) offsets for a hoop of width span."""
    half = round(span * (TILE_W // 2) / HOOP_WIDTH)
    return half, -3 * span, 2 * span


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


def _locate_hoop(cap, model, device: str, player_model_path=None) -> HoopInit:
    """Select the hoop in play across the timeline, then build a reference tile."""
    if not _seek(cap, 0):
        raise VideoDecodeError("Could not rewind video to frame 0")
    selection = select_hoop_track(cap, model, device, player_model_path)
    fps = cap.get(cv2.CAP_PROP_FPS)
    if not 8 <= fps <= 120:
        fps = 30.0
    if selection.decoded < MIN_DECODED_FRAMES:
        raise VideoDecodeError("Could not read enough opening frames")
    # A copied MP4 may report a GOP of non-displayed lead-in frames.
    count = cap.get(cv2.CAP_PROP_FRAME_COUNT)
    if 0 < count < 10**8 and selection.decoded + 2 * fps < count * 0.95:
        raise VideoDecodeError("Video decoding ended early")
    track = selection.track
    if track is None:
        raise HoopNotFoundError("No hoop in play found")

    # Calibrate on the opening frames: the reference tile must show an empty rim.
    if not _seek(cap, 0):
        raise VideoDecodeError("Could not rewind video to frame 0")
    ok, seed_frame = cap.read()
    if not ok:
        raise VideoDecodeError("Could not decode hoop seed frame")
    hoop = track.seed()
    align = Stabilizer(seed_frame, hoop)
    cal_start = 0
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
    return HoopInit(
        hoop=hoop,
        seed_frame=seed_frame,
        reference=ref,
        seed_index=0,
        track=track,
    )


def _patch(frame, left: int, top: int, right: int, bottom: int):
    """Slice a rectangle, replicating only this patch when it reaches past the frame.

    Padding the whole frame instead would copy hundreds of megapixels per frame
    once a hoop near an edge drags the tracked window outside the picture.
    """
    height, width = frame.shape[:2]
    patch = frame[max(0, top) : min(height, bottom), max(0, left) : min(width, right)]
    pad_top, pad_left = max(0, -top), max(0, -left)
    pad_bottom, pad_right = max(0, bottom - height), max(0, right - width)
    if not (pad_top or pad_left or pad_bottom or pad_right):
        return patch
    if patch.size == 0:
        channels = frame.shape[2]
        return np.zeros(
            (max(1, bottom - top), max(1, right - left), channels), np.uint8
        )
    return cv2.copyMakeBorder(
        patch, pad_top, pad_bottom, pad_left, pad_right, cv2.BORDER_REPLICATE
    )


class Stabilizer:
    """Track a patch of backboard just above the rim; normalize hoop width to 28."""

    def __init__(self, frame, hoop: Hoop, pad: int | None = None):
        x, y, span = hoop
        self.x, self.y, self.span = x, y, span
        self.pad = max(SEARCH_PAD_MIN, 2 * span) if pad is None else pad
        self.template = cv2.cvtColor(
            _patch(frame, x - 2 * span, y - 2 * span, x + 2 * span, y - span // 3),
            cv2.COLOR_BGR2GRAY,
        )

    def crop(self, frame):
        x, y, s = self.x, self.y, self.span
        pad = self.pad
        left, top = x - 2 * s - pad, y - 2 * s - pad
        right, bottom = x + 2 * s + pad, y - s // 3 + pad
        search = cv2.cvtColor(
            _patch(frame, left, top, right, bottom), cv2.COLOR_BGR2GRAY
        )
        quality = 0.0
        if (
            self.template.std() >= 1.0
            and search.shape[0] >= self.template.shape[0]
            and search.shape[1] >= self.template.shape[1]
        ):
            _, quality, _, (u, v) = cv2.minMaxLoc(
                cv2.matchTemplate(search, self.template, cv2.TM_CCOEFF_NORMED)
            )
            quality = float(quality) if np.isfinite(quality) else 0.0
            if quality >= TRACK_QUALITY:
                self.x, self.y = x + u - pad, y + v - pad
        return self._tile(frame), quality

    def _tile(self, frame):
        x, y, s = self.x, self.y, self.span
        half, tile_top, tile_bottom = tile_bounds(s)
        tile = _patch(frame, x - half, y + tile_top, x + half, y + tile_bottom)
        return cv2.resize(tile, (TILE_W, TILE_H))

    def refresh(self, frame):
        x, y, s = self.x, self.y, self.span
        self.template = cv2.cvtColor(
            _patch(frame, x - 2 * s, y - 2 * s, x + 2 * s, y - s // 3),
            cv2.COLOR_BGR2GRAY,
        )


def _extract_with_hoop(cap, model, device, player_model_path=None):
    def cut_response(previous, current) -> float:
        """Phase-correlation peak of two thumbnails; a pan still correlates."""
        window = cv2.createHanningWindow(
            (current.shape[1], current.shape[0]), cv2.CV_32F
        )
        _, response = cv2.phaseCorrelate(
            np.float32(previous), np.float32(current), window
        )
        return float(response) if np.isfinite(response) else 1.0

    fps = cap.get(cv2.CAP_PROP_FPS)
    if not 8 <= fps <= 120:
        fps = 30
    init = _locate_hoop(cap, model, device, player_model_path)
    track = init.track
    seed = init.hoop
    align = Stabilizer(init.seed_frame, seed)
    ref = init.reference
    shape = init.seed_frame.shape
    lag = deque(maxlen=max(1, round(fps * 0.13)))
    bg_samples = deque(maxlen=BG_SAMPLES)
    bg = ref
    bg_stride = max(1, round(fps * BG_INTERVAL_SEC))
    cuts = [0]
    rows = []
    prev = None
    prev_gray = None
    unstable = 0
    i = 0
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        if frame.shape != shape:
            raise VideoDecodeError("Video frame geometry changed mid-stream")
        # A pan can carry the rim far from where it was seeded, so follow the
        # detected track; reseed only once the drift exceeds the search window.
        base = track.at(i)
        if (
            abs(base[0] - seed[0]) > RESEED_SPANS * base[2]
            or abs(base[1] - seed[1]) > RESEED_SPANS * base[2]
        ):
            align = Stabilizer(frame, base)
            seed = base
        img, quality = align.crop(frame)
        # Template matching can lock onto a similar-looking patch and then walk
        # away frame by frame. Keep the window within reach of the chosen hoop.
        limit = MAX_DRIFT_SPANS * base[2]
        align.x = min(max(align.x, base[0] - limit), base[0] + limit)
        align.y = min(max(align.y, base[1] - limit), base[1] + limit)
        unstable = unstable + 1 if (img is None or quality < TRACK_QUALITY) else 0
        if unstable >= fps * UNSTABLE_LIMIT_SEC:
            align.refresh(frame)
            unstable = 0
        small = cv2.resize(frame, (160, 90), interpolation=cv2.INTER_AREA)
        thumb = small[30:64, 20:140]
        gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
        # A pan rewrites the thumbnail too, so a frame difference alone declares
        # a cut on nearly every frame of hand-held footage, and classify() then
        # never sees one continuous approach. A cut must also fail to correlate.
        if (
            prev is not None
            and cv2.absdiff(thumb, prev).mean() > 10
            and cut_response(prev_gray, gray) < CUT_RESPONSE
        ):
            lag.clear()
            cuts.append(i)
        prev, prev_gray = thumb, gray
        if img is None:
            img = ref
        # The single opening tile is only a correct "empty rim" baseline while
        # the camera holds still. A pan slides different wall, banners and floor
        # behind the rim, so every one of those pixels reads as foreground and
        # a lateral warm region then looks like the ball leaving the rim. Keep a
        # local background instead: sampled across a second, the median drops
        # the ball (it never rests at the rim) but keeps the scenery.
        if i % bg_stride == 0:
            bg_samples.append(img)
            if len(bg_samples) >= 3:
                bg = np.median(np.stack(bg_samples), axis=0).astype("uint8")
        rows.append(features(img, bg, lag[0] if lag else img))
        lag.append(img)
        i += 1
    if not rows:
        raise VideoDecodeError("No frames decoded")
    # A copied MP4 may report a GOP of non-displayed lead-in frames.
    expected = cap.get(cv2.CAP_PROP_FRAME_COUNT)
    if 0 < expected < 10**8 and len(rows) + 2 * fps < expected * 0.95:
        raise VideoDecodeError("Video decoding ended early")
    cuts.append(len(rows))
    return np.array(rows), cuts, fps, track


def extract(cap, model, device):
    """Return normalized hoop-region features for the video."""
    rows, cuts, fps, _ = _extract_with_hoop(cap, model, device)
    return rows, cuts, fps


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
    result, _ = detect_fixed_with_context(cap, model, device)
    return result


def detect_fixed_with_context(cap, model, device, player_model_path=None):
    """Return detected shots and the hoop track that anchors them."""
    rows, cuts, fps, track = _extract_with_hoop(
        cap, model, device, player_model_path
    )
    events = classify(rows, cuts, fps)
    shots = []
    makes = 0
    for attempts, (frame, made) in enumerate(events, 1):
        makes += int(made)
        shots.append(
            {"frame": frame, "is_make": made, "attempts": attempts, "makes": makes}
        )
    result = {
        "total_attempts": len(events),
        "total_makes": makes,
        "shooting_percentage": round(100 * makes / len(events), 2) if events else 0.0,
        "shot_events": shots,
    }
    return result, track
