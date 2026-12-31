"""Generate browser golden fixtures from the frozen Python detector snapshot."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import cv2
from ultralytics import YOLO


APP_ROOT = Path(__file__).resolve().parents[1]
ORACLE = APP_ROOT / "test/oracle/python"
REPO_ROOT = APP_ROOT.parents[1]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--fixture-dir",
        type=Path,
        default=REPO_ROOT / "apps/shot-detector",
    )
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=APP_ROOT / "test/fixtures",
    )
    parser.add_argument(
        "--videos",
        default="shot,1,2,3",
        help="Comma-separated video names without extension",
    )
    args = parser.parse_args()
    sys.path.insert(0, str(ORACLE))

    import fixed_hoop  # type: ignore[import-not-found]
    from utils import get_device  # type: ignore[import-not-found]

    model_path = REPO_ROOT / "apps/shot-detector/best.pt"
    model = YOLO(str(model_path))
    device = get_device()
    args.out_dir.mkdir(parents=True, exist_ok=True)

    for name in [item.strip() for item in args.videos.split(",") if item.strip()]:
        video = args.fixture_dir / f"{name}.mp4"
        if not video.exists():
            raise SystemExit(f"Video fixture not found: {video}")
        captured: dict[str, object] = {}
        original_classify = fixed_hoop.classify
        original_locate_hoop = fixed_hoop._locate_hoop

        def wrapped_classify(z, cuts, fps):
            captured["z"] = z.tolist()
            captured["cuts"] = [int(value) for value in cuts]
            captured["fps"] = float(fps)
            return original_classify(z, cuts, fps)

        def wrapped_locate_hoop(cap, detector, selected_device):
            init = original_locate_hoop(cap, detector, selected_device)
            captured["hoop"] = [int(value) for value in init.hoop]
            captured["seed_index"] = int(init.seed_index)
            return init

        fixed_hoop.classify = wrapped_classify
        fixed_hoop._locate_hoop = wrapped_locate_hoop
        try:
            cap = cv2.VideoCapture(str(video))
            if not cap.isOpened():
                raise SystemExit(f"Could not open: {video}")
            try:
                result = fixed_hoop.detect_fixed(cap, model, device)
            finally:
                cap.release()
        finally:
            fixed_hoop.classify = original_classify
            fixed_hoop._locate_hoop = original_locate_hoop

        (args.out_dir / f"golden-{name}.json").write_text(
            json.dumps(result, indent=2) + "\n"
        )
        (args.out_dir / f"hoop-{name}.json").write_text(
            json.dumps(
                {
                    "hoop": captured.get("hoop"),
                    "seed_index": captured.get("seed_index"),
                },
                indent=2,
            )
            + "\n"
        )
        if name == "shot":
            (args.out_dir / "shot-features.json").write_text(
                json.dumps(
                    {
                        "video": name,
                        "fps": captured["fps"],
                        "z_dtype": "float64",
                        "z_shape": [len(captured["z"]), 9],
                        "cuts": captured["cuts"],
                        "z": captured["z"],
                    },
                    separators=(",", ":"),
                )
            )
        print(
            f"{name}: {result['total_attempts']} attempts, "
            f"{result['total_makes']} makes, "
            f"{result['shooting_percentage']:.2f}%"
        )


if __name__ == "__main__":
    main()
