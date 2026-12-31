import { roundHalfEven } from "./numbers";
import type { ModelBox } from "./types";

type Cv = any;
type Mat = any;
type Ort = any;

const INPUT_SIZE = 640;
const CONFIDENCE = 0.1;
const IOU = 0.7;
const MAX_DETECTIONS = 300;
const MAX_NMS_CANDIDATES = 30000;
const MAX_WH = 7680;
const ANCHORS = 8400;

type Candidate = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  confidence: number;
  kind: number;
  anchor: number;
};

function iou(a: Candidate, b: Candidate): number {
  const ax1 = a.x1 + a.kind * MAX_WH;
  const ay1 = a.y1 + a.kind * MAX_WH;
  const ax2 = a.x2 + a.kind * MAX_WH;
  const ay2 = a.y2 + a.kind * MAX_WH;
  const bx1 = b.x1 + b.kind * MAX_WH;
  const by1 = b.y1 + b.kind * MAX_WH;
  const bx2 = b.x2 + b.kind * MAX_WH;
  const by2 = b.y2 + b.kind * MAX_WH;
  const interWidth = Math.max(0, Math.min(ax2, bx2) - Math.max(ax1, bx1));
  const interHeight = Math.max(0, Math.min(ay2, by2) - Math.max(ay1, by1));
  const intersection = interWidth * interHeight;
  const areaA = Math.max(0, ax2 - ax1) * Math.max(0, ay2 - ay1);
  const areaB = Math.max(0, bx2 - bx1) * Math.max(0, by2 - by1);
  const union = areaA + areaB - intersection;
  return union <= 0 ? 0 : intersection / union;
}

export class OnnxHoopDetector {
  private readonly ort: Ort;
  private readonly session: any;
  private readonly cv: Cv;

  private constructor(ort: Ort, cv: Cv, session: any) {
    this.ort = ort;
    this.cv = cv;
    this.session = session;
  }

  static async create(
    ort: Ort,
    cv: Cv,
    modelBytes: Uint8Array,
  ): Promise<OnnxHoopDetector> {
    const session = await ort.InferenceSession.create(modelBytes, {
      executionProviders: ["wasm"],
      graphOptimizationLevel: "all",
      executionMode: "sequential",
    });
    return new OnnxHoopDetector(ort, cv, session);
  }

  private preprocess(tile: Mat): Float32Array {
    const { cv } = this;
    const resized = new cv.Mat();
    try {
      cv.resize(
        tile,
        resized,
        new cv.Size(INPUT_SIZE, INPUT_SIZE),
        0,
        0,
        cv.INTER_LINEAR,
      );
      const data = resized.data as Uint8Array;
      const plane = INPUT_SIZE * INPUT_SIZE;
      const input = new Float32Array(plane * 3);
      for (let pixel = 0; pixel < plane; pixel += 1) {
        const offset = pixel * 3;
        input[pixel] = data[offset + 2] / 255;
        input[plane + pixel] = data[offset + 1] / 255;
        input[2 * plane + pixel] = data[offset] / 255;
      }
      return input;
    } finally {
      resized.delete();
    }
  }

  private decode(
    raw: Float32Array,
    tileWidth: number,
    tileHeight: number,
  ): ModelBox[] {
    const candidates: Candidate[] = [];
    for (let anchor = 0; anchor < ANCHORS; anchor += 1) {
      const p0 = raw[4 * ANCHORS + anchor];
      const p1 = raw[5 * ANCHORS + anchor];
      const kind = p0 >= p1 ? 0 : 1;
      const confidence = kind === 0 ? p0 : p1;
      if (!(confidence > CONFIDENCE)) continue;

      const cx = raw[anchor];
      const cy = raw[ANCHORS + anchor];
      const width = raw[2 * ANCHORS + anchor];
      const height = raw[3 * ANCHORS + anchor];
      candidates.push({
        x1: cx - width / 2,
        y1: cy - height / 2,
        x2: cx + width / 2,
        y2: cy + height / 2,
        confidence,
        kind,
        anchor,
      });
    }

    let ordered = candidates;
    if (ordered.length > MAX_NMS_CANDIDATES) {
      ordered = [...ordered]
        .sort((a, b) => b.confidence - a.confidence)
        .slice(0, MAX_NMS_CANDIDATES);
    } else {
      ordered = [...ordered].sort(
        (a, b) => b.confidence - a.confidence || a.anchor - b.anchor,
      );
    }

    const kept: Candidate[] = [];
    let remaining = ordered;
    while (remaining.length > 0 && kept.length < MAX_DETECTIONS) {
      const current = remaining[0];
      kept.push(current);
      remaining = remaining
        .slice(1)
        .filter((candidate) => iou(current, candidate) <= IOU);
    }

    const gain = Math.min(INPUT_SIZE / tileHeight, INPUT_SIZE / tileWidth);
    const padX = roundHalfEven((INPUT_SIZE - tileWidth * gain) / 2 - 0.1);
    const padY = roundHalfEven((INPUT_SIZE - tileHeight * gain) / 2 - 0.1);

    return kept.map((box) => ({
      x1: Math.min(tileWidth, Math.max(0, (box.x1 - padX) / gain)),
      y1: Math.min(tileHeight, Math.max(0, (box.y1 - padY) / gain)),
      x2: Math.min(tileWidth, Math.max(0, (box.x2 - padX) / gain)),
      y2: Math.min(tileHeight, Math.max(0, (box.y2 - padY) / gain)),
      confidence: box.confidence,
      kind: box.kind,
    }));
  }

  async detect(tile: Mat): Promise<ModelBox[]> {
    const input = this.preprocess(tile);
    const tensor = new this.ort.Tensor("float32", input, [
      1,
      3,
      INPUT_SIZE,
      INPUT_SIZE,
    ]);
    const outputs = await this.session.run({ images: tensor });
    const raw = outputs.output0.data as Float32Array;
    return this.decode(raw, tile.cols, tile.rows);
  }

  async dispose(): Promise<void> {
    await this.session.release();
  }
}
