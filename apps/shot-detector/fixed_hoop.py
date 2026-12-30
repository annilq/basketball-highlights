"""Distant, stationary hoops: localize once, then inspect every frame at native resolution."""

from collections import deque
from itertools import chain

import cv2
import numpy as np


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


class Stabilizer:
    """Track a patch of backboard just above the rim; normalize hoop width to 28."""

    def __init__(self, frame, hoop):
        x, y, span = hoop
        self.x, self.y, self.span = x, y, span
        self.template = cv2.cvtColor(
            frame[y - 2 * span : y - span // 3, x - span * 2 : x + span * 2],
            cv2.COLOR_BGR2GRAY,
        )

    def crop(self, frame):
        x, y, s = self.x, self.y, self.span
        pad = max(3, s // 4)
        search = frame[
            y - 2 * s - pad : y - s // 3 + pad, x - 2 * s - pad : x + 2 * s + pad
        ]
        gray = cv2.cvtColor(search, cv2.COLOR_BGR2GRAY)
        _, quality, _, (u, v) = cv2.minMaxLoc(
            cv2.matchTemplate(gray, self.template, cv2.TM_CCOEFF_NORMED)
        )
        x += u - pad
        y += v - pad
        half = round(s * 72 / 28)
        tile = frame[y - 3 * s : y + 2 * s, x - half : x + half]
        return cv2.resize(tile, (144, 140)), quality


def extract(cap, model, device):
    fps = cap.get(cv2.CAP_PROP_FPS)
    if not 8 <= fps <= 120:
        fps = 30
    frames = []
    # Bound the buffered calibration sample even for high-resolution input.
    for _ in range(40):
        ok, frame = cap.read()
        if not ok:
            break
        frames.append(frame)
        if frame.nbytes * len(frames) >= 160 * 1024**2:
            break
    if len(frames) < 12:
        return None
    hoop = locate(model, frames, device)
    if not hoop:
        return None
    align = Stabilizer(frames[0], hoop)
    ref = np.median([align.crop(f)[0] for f in frames[::2]], axis=0).astype("uint8")
    lag = deque(maxlen=max(1, round(fps * 0.13)))
    cuts = [0]
    rows = []
    prev = None
    unstable = 0

    def remaining():
        while True:
            ok, frame = cap.read()
            if not ok:
                break
            yield frame

    for i, frame in enumerate(chain(frames, remaining())):
        if frame.shape != frames[0].shape:
            return None
        img, quality = align.crop(frame)
        unstable = unstable + 1 if quality < 0.70 else 0
        if unstable >= fps * 0.5:
            return None
        thumb = cv2.resize(frame, (160, 90), interpolation=cv2.INTER_AREA)[
            30:64, 20:140
        ]
        if prev is not None and cv2.absdiff(thumb, prev).mean() > 10:
            lag.clear()
            cuts.append(i)
        prev = thumb
        rows.append(features(img, ref, lag[0] if lag else img))
        lag.append(img)
    # A copied MP4 may report a GOP of non-displayed lead-in frames.
    expected = cap.get(cv2.CAP_PROP_FRAME_COUNT)
    if 0 < expected < 10**8 and len(rows) + 2 * fps < expected * 0.95:
        raise ValueError("Video decoding ended early")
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


def detect_fixed(cap, model, device):
    """Return None for a moving camera or no repeatable small hoop."""
    data = extract(cap, model, device)
    if data is None:
        return None
    events = classify(*data)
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
