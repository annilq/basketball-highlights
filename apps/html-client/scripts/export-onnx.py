"""Export the existing YOLO checkpoint to apps/html-client/assets/best.onnx."""

from pathlib import Path
import shutil
import tempfile

from ultralytics import YOLO


ROOT = Path(__file__).resolve().parents[3]
SOURCE = ROOT / "apps/shot-detector/best.pt"
OUTPUT = ROOT / "apps/html-client/assets/best.onnx"


def main() -> None:
    if not SOURCE.exists():
        raise SystemExit(f"Checkpoint not found: {SOURCE}")
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="html-client-onnx-") as directory:
        checkpoint = Path(directory) / "best.pt"
        shutil.copy2(SOURCE, checkpoint)
        model = YOLO(str(checkpoint))
        exported = model.export(
            format="onnx",
            imgsz=640,
            simplify=False,
            dynamic=False,
            opset=17,
            nms=False,
            half=False,
            batch=1,
            device="cpu",
        )
        shutil.copy2(exported, OUTPUT)
    print(OUTPUT)


if __name__ == "__main__":
    main()
