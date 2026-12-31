import { buildDetectionResult, classifyShots } from "./classify";
import { extractFeatures } from "./features";
import { median, roundHalfEven } from "./numbers";
import {
  CALIBRATION_FRAMES,
  MAX_BUFFER_BYTES,
  OPENING_FRAMES,
  SAMPLE_FRACTIONS,
  SAMPLE_FRAMES,
  Stabilizer,
  TRACK_QUALITY,
  UNSTABLE_LIMIT_SEC,
  medianTiles,
} from "./stabilizer";
import type { OnnxHoopDetector } from "./model";
import {
  EngineError,
  type DetectionResult,
  type EngineOptions,
  type FeatureTable,
  type Hoop,
} from "./types";
import type { WebCodecsVideo } from "./video";

type Cv = any;
type Mat = any;

type Vote = {
  x: number;
  y: number;
  span: number;
  confidence: number;
};

export type HoopInit = {
  hoop: Hoop;
  seedFrame: Mat;
  reference: Mat;
  seedIndex: number;
};

export type DetectionDebug = {
  result: DetectionResult;
  hoop: Hoop;
  fps: number;
  cuts: number[];
  features: FeatureTable;
};

function frameBytes(frame: Mat): number {
  return frame.rows * frame.cols * frame.channels();
}

function disposeAll(frames: readonly Mat[]): void {
  for (const frame of frames) {
    try {
      frame.delete();
    } catch {
      // Mat may already be deleted.
    }
  }
}

async function readFrames(
  video: WebCodecsVideo,
  start: number,
  limit: number,
): Promise<Mat[]> {
  const frames: Mat[] = [];
  await video.readRange(start, limit, (frame) => {
    frames.push(frame);
    if (frameBytes(frame) * frames.length >= MAX_BUFFER_BYTES) {
      return false;
    }
    return true;
  });
  return frames;
}

export async function locate(
  detector: OnnxHoopDetector,
  cv: Cv,
  frames: Mat[],
): Promise<Hoop | null> {
  if (frames.length === 0) return null;
  const height = frames[0].rows;
  const width = frames[0].cols;
  const votes: Vote[] = [];
  const step = Math.max(1, Math.floor(frames.length / 8));

  for (let index = 0; index < frames.length; index += step) {
    const frame = frames[index];
    const size = Math.min(Math.floor(width / 3), height);
    const left = Math.floor((width - size) / 2);
    const top = Math.max(0, Math.floor((height - size) / 10));
    const tile = frame.roi(new cv.Rect(left, top, size, size));
    let boxes;
    try {
      boxes = await detector.detect(tile);
    } finally {
      tile.delete();
    }
    for (const box of boxes) {
      const span = box.x2 - box.x1;
      if (
        box.kind === 1 &&
        0.5 * span < box.y2 - box.y1 &&
        box.y2 - box.y1 < 1.6 * span &&
        Math.max(10, width * 0.018) <= span &&
        span <= width * 0.038
      ) {
        votes.push({
          x: left + (box.x1 + box.x2) / 2,
          y: top + box.y1 + 0.12 * (box.y2 - box.y1),
          span,
          confidence: box.confidence,
        });
      }
    }
  }

  if (votes.length === 0) return null;

  let bestIndex = 0;
  let bestWeight = -Infinity;
  const same: boolean[][] = votes.map(() => new Array(votes.length));
  for (let i = 0; i < votes.length; i += 1) {
    let weight = 0;
    for (let j = 0; j < votes.length; j += 1) {
      const distance = Math.hypot(
        votes[i].x - votes[j].x,
        votes[i].y - votes[j].y,
      );
      const matches = distance < votes[i].span * 0.38;
      same[i][j] = matches;
    }
    for (let j = 0; j < votes.length; j += 1) {
      if (same[i][j]) weight += votes[j].confidence;
    }
    if (weight > bestWeight) {
      bestWeight = weight;
      bestIndex = i;
    }
  }

  const group = votes.filter((_, index) => same[bestIndex][index]);
  if (group.length < 3) return null;
  const confidenceSum = group.reduce((sum, vote) => sum + vote.confidence, 0);
  if (confidenceSum < 1.2) return null;

  const x = Math.trunc(roundHalfEven(median(group.map((vote) => vote.x))));
  const y = Math.trunc(roundHalfEven(median(group.map((vote) => vote.y))));
  const span = Math.trunc(
    roundHalfEven(median(group.map((vote) => vote.span))),
  );
  if (Math.min(x, width - x, y, height - y) < 3.4 * span) {
    return null;
  }
  return { x, y, span };
}

async function locateHoop(
  video: WebCodecsVideo,
  cv: Cv,
  detector: OnnxHoopDetector,
  onProgress?: EngineOptions["onProgress"],
): Promise<HoopInit> {
  onProgress?.({
    phase: "locating",
    completed: 0,
    message: "Locating the hoop",
  });

  const opening = await readFrames(video, 0, OPENING_FRAMES);
  if (opening.length < 12) {
    disposeAll(opening);
    throw new EngineError(
      "VIDEO_DECODE",
      "Could not read enough opening frames",
    );
  }

  let first: Hoop | null = null;
  const timeline: Array<{ index: number; hoop: Hoop }> = [];
  let seedFrame: Mat | null = null;
  try {
    first = await locate(detector, cv, opening);
    onProgress?.({
      phase: "locating",
      completed: 1,
      total: 7,
      message: "Locating the hoop",
    });

    const count = video.frameCount;
    if (count > SAMPLE_FRAMES) {
      for (
        let fractionIndex = 0;
        fractionIndex < SAMPLE_FRACTIONS.length;
        fractionIndex += 1
      ) {
        const fraction = SAMPLE_FRACTIONS[fractionIndex];
        const index = Math.min(
          count - SAMPLE_FRAMES,
          Math.max(0, Math.trunc(count * fraction)),
        );
        const buffer = await readFrames(video, index, SAMPLE_FRAMES);
        let hoop: Hoop | null = null;
        try {
          if (buffer.length === SAMPLE_FRAMES) {
            hoop = await locate(detector, cv, buffer);
          }
        } finally {
          disposeAll(buffer);
        }
        if (hoop) timeline.push({ index, hoop });
        onProgress?.({
          phase: "locating",
          completed: fractionIndex + 2,
          total: 7,
          message: "Locating the hoop",
        });
      }
    }

    const candidates: Hoop[] = [
      ...timeline.map((sample) => sample.hoop),
      ...(first ? [first] : []),
    ];
    if (candidates.length === 0) {
      throw new EngineError("HOOP_NOT_FOUND", "No repeatable small hoop found");
    }

    const medianHoop: Hoop = {
      x: Math.trunc(roundHalfEven(median(candidates.map((hoop) => hoop.x)))),
      y: Math.trunc(roundHalfEven(median(candidates.map((hoop) => hoop.y)))),
      span: Math.trunc(
        roundHalfEven(median(candidates.map((hoop) => hoop.span))),
      ),
    };
    const tolerance = Math.max(2, Math.floor(medianHoop.span / 4));
    const corroborated =
      first !== null &&
      Math.hypot(first.x - medianHoop.x, first.y - medianHoop.y) <= tolerance &&
      Math.abs(first.span - medianHoop.span) <= tolerance;

    let hoop: Hoop;
    let seedIndex: number;
    if (corroborated && first) {
      hoop = first;
      seedIndex = 0;
      seedFrame = opening[0];
    } else {
      hoop = medianHoop;
      seedIndex =
        timeline.length > 0
          ? timeline[Math.floor(timeline.length / 2)].index
          : 0;
      const seedFrames = await readFrames(video, seedIndex, 1);
      if (seedFrames.length === 0) {
        throw new EngineError(
          "VIDEO_DECODE",
          "Could not decode hoop seed frame",
        );
      }
      seedFrame = seedFrames[0];
    }

    const calibrationAlign = new Stabilizer(cv, seedFrame, hoop);
    const calibrationStart = Math.max(0, seedIndex - CALIBRATION_FRAMES);
    const calibrationFrames = await readFrames(
      video,
      calibrationStart,
      CALIBRATION_FRAMES,
    );
    const calibrationTiles: Mat[] = [];
    try {
      for (const frame of calibrationFrames) {
        const crop = calibrationAlign.crop(cv, frame);
        if (crop.image && crop.quality >= TRACK_QUALITY) {
          calibrationTiles.push(crop.image);
        } else if (crop.image) {
          crop.image.delete();
        }
      }
    } finally {
      disposeAll(calibrationFrames);
    }

    let reference: Mat;
    if (calibrationTiles.length > 0) {
      reference = medianTiles(cv, calibrationTiles);
      disposeAll(calibrationTiles);
    } else {
      const fallback = calibrationAlign.crop(cv, seedFrame);
      if (!fallback.image) {
        calibrationAlign.dispose();
        throw new EngineError(
          "VIDEO_DECODE",
          "Could not build hoop reference tile",
        );
      }
      reference = fallback.image;
    }
    calibrationAlign.dispose();

    if (corroborated) {
      disposeAll(opening.slice(1));
    } else {
      disposeAll(opening);
    }
    return { hoop, seedFrame, reference, seedIndex };
  } catch (error) {
    if (seedFrame && !opening.includes(seedFrame)) {
      seedFrame.delete();
    }
    disposeAll(opening);
    throw error;
  }
}

function clearLag(lag: Mat[]): void {
  for (const frame of lag) {
    frame.delete();
  }
  lag.length = 0;
}

export async function runDetection(
  video: WebCodecsVideo,
  cv: Cv,
  detector: OnnxHoopDetector,
  options: EngineOptions = {},
): Promise<DetectionDebug> {
  const onProgress = options.onProgress;
  let fps = video.fps;
  if (!(fps >= 8 && fps <= 120)) fps = 30;

  const init = await locateHoop(video, cv, detector, onProgress);
  const shapeRows = init.seedFrame.rows;
  const shapeCols = init.seedFrame.cols;
  const align = new Stabilizer(cv, init.seedFrame, init.hoop);
  init.seedFrame.delete();
  const reference = init.reference;
  const hoop = init.hoop;

  const lagMax = Math.max(1, roundHalfEven(fps * 0.13));
  const lag: Mat[] = [];
  const cuts: number[] = [0];
  const rows: number[] = [];
  let previousThumb: Uint8Array | null = null;
  let unstable = 0;
  let frameIndex = 0;

  try {
    await video.readRange(0, video.frameCount, (frame) => {
      try {
        if (frame.rows !== shapeRows || frame.cols !== shapeCols) {
          throw new EngineError(
            "VIDEO_DECODE",
            "Video frame geometry changed mid-stream",
          );
        }

        const { image, quality } = align.crop(cv, frame);
        unstable = image === null || quality < TRACK_QUALITY ? unstable + 1 : 0;
        if (unstable >= fps * UNSTABLE_LIMIT_SEC) {
          align.refresh(cv, frame);
          unstable = 0;
        }

        const thumbResized = new cv.Mat();
        let thumb: Uint8Array;
        try {
          cv.resize(
            frame,
            thumbResized,
            new cv.Size(160, 90),
            0,
            0,
            cv.INTER_AREA,
          );
          const data = thumbResized.data as Uint8Array;
          thumb = new Uint8Array(120 * 34 * 3);
          let offset = 0;
          for (let row = 30; row < 64; row += 1) {
            for (let column = 20; column < 140; column += 1) {
              const source = (row * 160 + column) * 3;
              for (let channel = 0; channel < 3; channel += 1) {
                thumb[offset] = data[source + channel];
                offset += 1;
              }
            }
          }
        } finally {
          thumbResized.delete();
        }

        if (previousThumb !== null) {
          let difference = 0;
          for (let index = 0; index < thumb.length; index += 1) {
            difference += Math.abs(thumb[index] - previousThumb[index]);
          }
          if (difference / thumb.length > 10) {
            clearLag(lag);
            cuts.push(frameIndex);
          }
        }
        previousThumb = thumb;

        const img = image ?? reference.clone();
        const before = lag.length > 0 ? lag[0] : img;
        rows.push(...extractFeatures(cv, img, reference, before));
        lag.push(img);
        if (lag.length > lagMax) {
          lag.shift()!.delete();
        }

        frameIndex += 1;
        if (
          frameIndex === 1 ||
          frameIndex % 50 === 0 ||
          frameIndex === video.frameCount
        ) {
          onProgress?.({
            phase: "tracking",
            completed: frameIndex,
            total: video.frameCount,
            message: "Tracking the hoop",
          });
        }
      } finally {
        frame.delete();
      }
    });

    if (frameIndex === 0) {
      throw new EngineError("VIDEO_DECODE", "No frames decoded");
    }

    const expected = video.frameCount;
    if (
      expected > 0 &&
      expected < 1e8 &&
      frameIndex + 2 * fps < expected * 0.95
    ) {
      throw new EngineError("VIDEO_DECODE", "Video decoding ended early");
    }
    cuts.push(frameIndex);

    const features: FeatureTable = {
      rows: frameIndex,
      values: Float64Array.from(rows),
    };

    onProgress?.({
      phase: "classifying",
      completed: 0,
      total: frameIndex,
      message: "Classifying shots",
    });
    const result = buildDetectionResult(classifyShots(features, cuts, fps));
    return { result, hoop, fps, cuts, features };
  } finally {
    clearLag(lag);
    align.dispose();
    reference.delete();
  }
}
