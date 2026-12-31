import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from shot_detector_api import ShotDetectorAPI
import cv2


def frame_count(path):
    cap = cv2.VideoCapture(path)
    n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    fps = cap.get(cv2.CAP_PROP_FPS)
    cap.release()
    return n, fps


def main():
    root = os.path.dirname(os.path.abspath(__file__))
    detector = ShotDetectorAPI(os.path.join(root, "best.pt"))
    out_path = os.path.join(root, "detection_results.json")
    results = []
    for name in ["1.mp4", "2.mp4", "3.mp4"]:
        path = os.path.join(root, name)
        total, fps = frame_count(path)
        t0 = time.time()
        print(f"START {name}: {total} frames, {fps} fps", flush=True)
        try:
            res = detector.detect_shots(path)
            error = None
        except Exception as e:
            res = None
            error = f"{type(e).__name__}: {e}"
        elapsed = round(time.time() - t0, 2)
        entry = {
            "video": name,
            "total_frames": total,
            "fps": fps,
            "elapsed_seconds": elapsed,
            "error": error,
            "result": res,
        }
        results.append(entry)
        print(f"DONE {name}: {json.dumps(entry, ensure_ascii=False)}", flush=True)
        with open(out_path, "w", encoding="utf-8") as f:
            json.dump(results, f, ensure_ascii=False, indent=2)
    print("ALL DONE", flush=True)


if __name__ == "__main__":
    main()
