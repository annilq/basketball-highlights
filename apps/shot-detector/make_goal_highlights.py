"""Compose made-shot clips from adaptive_results.json into one highlights video per source."""

import json
import os
import subprocess

import cv2


def main():
    root = os.path.dirname(os.path.abspath(__file__))
    out_dir = os.path.join(root, "highlights")
    os.makedirs(out_dir, exist_ok=True)
    results = json.load(open(os.path.join(root, "adaptive_results.json"), encoding="utf-8"))
    manifest = {}

    for name in ["1.mp4", "2.mp4", "3.mp4"]:
        info = results[name]
        cap = cv2.VideoCapture(os.path.join(root, name))
        fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
        width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        events = [e for e in info["shot_events"] if e["is_make"]]

        before = round(2.0 * fps)
        after = round(1.0 * fps)
        out_path = os.path.join(out_dir, f"{os.path.splitext(name)[0]}_goals.mp4")
        cmd = [
            "ffmpeg", "-y", "-loglevel", "error",
            "-f", "rawvideo", "-pix_fmt", "bgr24",
            "-s", f"{width}x{height}", "-r", f"{fps:.6f}", "-i", "-",
            "-c:v", "libx264", "-crf", "18", "-preset", "medium",
            "-pix_fmt", "yuv420p", "-movflags", "+faststart", out_path,
        ]
        proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
        goals = []
        out_frame = 0
        try:
            for goal_no, event in enumerate(events, 1):
                frame = event["frame"]
                start = max(0, frame - before)
                end = min(total, frame + after)
                cap.set(cv2.CAP_PROP_POS_FRAMES, start)
                written = 0
                for idx in range(start, end):
                    ok, img = cap.read()
                    if not ok:
                        break
                    proc.stdin.write(img.tobytes())
                    written += 1
                goals.append({
                    "goal_no": goal_no,
                    "source_frame": frame,
                    "source_time_sec": round(frame / fps, 2),
                    "clip_start_frame": start,
                    "clip_frames": written,
                    "output_start_frame": out_frame,
                })
                out_frame += written
        finally:
            proc.stdin.close()
            ret = proc.wait()
            cap.release()
        if ret != 0:
            raise RuntimeError(f"ffmpeg failed for {name} with code {ret}")
        manifest[name] = {
            "output": os.path.relpath(out_path, root),
            "width": width,
            "height": height,
            "fps": fps,
            "goals": len(goals),
            "frames": out_frame,
            "duration_sec": round(out_frame / fps, 2),
            "clip_window": {"before_sec": 2.0, "after_sec": 1.0},
            "events": goals,
        }
        print(f"{name} -> {out_path}: {len(goals)} goals, {out_frame} frames, "
              f"{round(out_frame / fps, 2)}s", flush=True)

    with open(os.path.join(out_dir, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)


if __name__ == "__main__":
    main()
