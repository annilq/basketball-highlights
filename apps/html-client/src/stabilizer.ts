import { roundHalfEven } from "./numbers";
import type { Hoop } from "./types";

type Cv = any;
type Mat = any;

export const TILE_W = 144;
export const TILE_H = 140;
export const HOOP_WIDTH = 28;
export const TRACK_QUALITY = 0.45;
export const UNSTABLE_LIMIT_SEC = 0.5;
export const SEARCH_PAD_MIN = 24;
export const SAMPLE_FRACTIONS = [0.02, 0.1, 0.25, 0.5, 0.75, 0.95];
export const SAMPLE_FRAMES = 10;
export const OPENING_FRAMES = 40;
export const CALIBRATION_FRAMES = 30;
export const MAX_BUFFER_BYTES = 160 * 1024 ** 2;

export type CropResult = {
  image: Mat | null;
  quality: number;
};

export function tileBounds(span: number): {
  half: number;
  tileTop: number;
  tileBottom: number;
} {
  return {
    half: roundHalfEven((span * Math.floor(TILE_W / 2)) / HOOP_WIDTH),
    tileTop: -3 * span,
    tileBottom: 2 * span,
  };
}

function grayRegion(
  cv: Cv,
  frame: Mat,
  left: number,
  top: number,
  width: number,
  height: number,
): Mat {
  const roi = frame.roi(new cv.Rect(left, top, width, height));
  const gray = new cv.Mat();
  try {
    cv.cvtColor(roi, gray, cv.COLOR_BGR2GRAY);
    return gray;
  } finally {
    roi.delete();
  }
}

export class Stabilizer {
  x: number;
  y: number;
  span: number;
  pad: number;
  template: Mat;

  constructor(cv: Cv, frame: Mat, hoop: Hoop, pad?: number) {
    this.x = hoop.x;
    this.y = hoop.y;
    this.span = hoop.span;
    this.pad =
      pad === undefined ? Math.max(SEARCH_PAD_MIN, 2 * hoop.span) : pad;
    const { span } = this;
    const left = hoop.x - 2 * span;
    const top = hoop.y - 2 * span;
    const right = hoop.x + span * 2;
    const bottom = hoop.y - Math.floor(span / 3);
    if (top < 0 || left < 0 || bottom > frame.rows || right > frame.cols) {
      throw new Error("Stabilizer template is outside the frame");
    }
    this.template = grayRegion(
      cv,
      frame,
      left,
      top,
      right - left,
      bottom - top,
    );
  }

  crop(cv: Cv, frame: Mat): CropResult {
    const originalX = this.x;
    const originalY = this.y;
    const s = this.span;
    const pad = this.pad;
    const top = originalY - 2 * s - pad;
    const left = originalX - 2 * s - pad;
    const bottom = originalY - Math.floor(s / 3) + pad;
    const right = originalX + 2 * s + pad;
    if (top < 0 || left < 0 || bottom > frame.rows || right > frame.cols) {
      return { image: null, quality: 0 };
    }

    const search = frame.roi(
      new cv.Rect(left, top, right - left, bottom - top),
    );
    const gray = new cv.Mat();
    const result = new cv.Mat();
    let quality = 0;
    let matchX = 0;
    let matchY = 0;
    try {
      cv.cvtColor(search, gray, cv.COLOR_BGR2GRAY);
      cv.matchTemplate(gray, this.template, result, cv.TM_CCOEFF_NORMED);
      const location = cv.minMaxLoc(result);
      quality = location.maxVal;
      matchX = location.maxLoc.x;
      matchY = location.maxLoc.y;
    } finally {
      search.delete();
      gray.delete();
      result.delete();
    }

    let x = originalX + matchX - pad;
    let y = originalY + matchY - pad;
    if (quality >= TRACK_QUALITY) {
      this.x = x;
      this.y = y;
    }
    x = this.x;
    y = this.y;

    const { half, tileTop, tileBottom } = tileBounds(s);
    if (
      y + tileTop < 0 ||
      x - half < 0 ||
      y + tileBottom > frame.rows ||
      x + half > frame.cols
    ) {
      return { image: null, quality };
    }

    const tile = frame.roi(
      new cv.Rect(x - half, y + tileTop, half * 2, tileBottom - tileTop),
    );
    const resized = new cv.Mat();
    try {
      cv.resize(tile, resized, new cv.Size(TILE_W, TILE_H));
      return { image: resized, quality };
    } catch (error) {
      resized.delete();
      throw error;
    } finally {
      tile.delete();
    }
  }

  refresh(cv: Cv, frame: Mat): void {
    const s = this.span;
    const top = this.y - 2 * s;
    const left = this.x - 2 * s;
    const bottom = this.y - Math.floor(s / 3);
    const right = this.x + 2 * s;
    if (top < 0 || left < 0 || bottom > frame.rows || right > frame.cols) {
      return;
    }
    const next = grayRegion(cv, frame, left, top, right - left, bottom - top);
    this.template.delete();
    this.template = next;
  }

  dispose(): void {
    this.template.delete();
  }
}

export function medianTiles(cv: Cv, tiles: readonly Mat[]): Mat {
  if (tiles.length === 0) {
    throw new Error("medianTiles requires at least one tile");
  }
  const count = tiles.length;
  const result = new cv.Mat(TILE_H, TILE_W, cv.CV_8UC3);
  const output = result.data as Uint8Array;
  const inputs = tiles.map((tile) => tile.data as Uint8Array);
  const length = TILE_W * TILE_H * 3;
  const histogram = new Uint32Array(256);

  for (let offset = 0; offset < length; offset += 1) {
    histogram.fill(0);
    for (let index = 0; index < count; index += 1) {
      histogram[inputs[index][offset]] += 1;
    }
    const lowerRank = (count - 1) >> 1;
    const upperRank = count >> 1;
    let lower = 0;
    let upper = 0;
    let seen = 0;
    let foundLower = false;
    for (let value = 0; value < 256; value += 1) {
      seen += histogram[value];
      if (!foundLower && seen > lowerRank) {
        lower = value;
        foundLower = true;
      }
      if (seen > upperRank) {
        upper = value;
        break;
      }
    }
    output[offset] = count % 2 === 1 ? lower : Math.trunc((lower + upper) / 2);
  }
  return result;
}
