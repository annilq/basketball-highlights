import { ArrayBufferTarget, Muxer } from "mp4-muxer";
import { roundHalfEven } from "./numbers";
import { EngineError, type EngineProgress } from "./types";
import { WebCodecsVideo } from "./video";

type Cv = any;
type Mat = any;

type ClipOptions = {
  cv: Cv;
  onProgress?: (progress: EngineProgress) => void;
};

type Range = {
  start: number;
  end: number;
};

const CODECS = [
  "avc1.640028",
  "avc1.64001f",
  "avc1.4D401F",
  "avc1.42001F",
  "avc1.42E01E",
];

function clipWindow(
  frameCount: number,
  fps: number,
  eventFrame: number,
): Range | null {
  const before = roundHalfEven(fps * 2);
  const after = roundHalfEven(fps * 1);
  const start = Math.max(0, eventFrame - before);
  const end = Math.min(frameCount, eventFrame + after + 1);
  return end > start ? { start, end } : null;
}

async function chooseEncoderConfig(
  width: number,
  height: number,
  fps: number,
): Promise<any> {
  const bitrate = Math.max(1_000_000, Math.round(width * height * fps * 0.15));
  const base = {
    width,
    height,
    bitrate,
    framerate: fps,
    avc: { format: "avc" },
  };
  for (const codec of CODECS) {
    for (const hardwareAcceleration of ["prefer-software", "no-preference"]) {
      const config = { ...base, codec, hardwareAcceleration };
      try {
        const support = await VideoEncoder.isConfigSupported(config as any);
        if (support.supported) return config;
      } catch {
        // Try the next codec or acceleration preference.
      }
    }
  }
  throw new EngineError(
    "CLIP_ENCODE",
    "This browser does not provide a supported H.264 video encoder.",
  );
}

function bgrToRgba(bgr: Mat, width: number, height: number): Uint8ClampedArray {
  const source = bgr.data as Uint8Array;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const sourceOffset = pixel * 3;
    const targetOffset = pixel * 4;
    rgba[targetOffset] = source[sourceOffset + 2];
    rgba[targetOffset + 1] = source[sourceOffset + 1];
    rgba[targetOffset + 2] = source[sourceOffset];
    rgba[targetOffset + 3] = 255;
  }
  return rgba;
}

async function exportRanges(
  file: File,
  eventFrames: readonly number[],
  options: ClipOptions,
): Promise<Blob> {
  const { cv } = options;
  const video = await WebCodecsVideo.open(file, cv);
  const fps = video.fps >= 8 && video.fps <= 120 ? video.fps : 30;
  const ranges: Range[] = [];
  for (const frame of eventFrames) {
    const range = clipWindow(video.frameCount, fps, frame);
    if (range) ranges.push(range);
  }
  if (ranges.length === 0) {
    throw new EngineError("CLIP_ENCODE", "There is no video range to export.");
  }

  const totalFrames = ranges.reduce(
    (sum, range) => sum + range.end - range.start,
    0,
  );
  options.onProgress?.({
    phase: "exporting",
    completed: 0,
    total: totalFrames,
    message: "Encoding MP4",
  });

  const width = video.width;
  const height = video.height;
  const encoderConfig = await chooseEncoderConfig(width, height, fps);
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: {
      codec: "avc",
      width,
      height,
      ...(Number.isInteger(fps) ? { frameRate: fps } : {}),
    },
    fastStart: "in-memory",
  });

  let encoderError: Error | null = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      muxer.addVideoChunk(chunk, meta);
    },
    error: (error) => {
      encoderError = error;
    },
  });
  encoder.configure(encoderConfig as any);

  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  if (!context) {
    encoder.close();
    throw new EngineError(
      "CLIP_ENCODE",
      "Could not create a canvas for clip export.",
    );
  }

  const frameDuration = Math.round(1_000_000 / fps);
  let outputIndex = 0;
  try {
    for (const range of ranges) {
      let localIndex = 0;
      await video.readRange(
        range.start,
        range.end - range.start,
        async (bgr) => {
          try {
            if (encoderError) throw encoderError;
            if (bgr.rows !== height || bgr.cols !== width) {
              throw new EngineError(
                "CLIP_ENCODE",
                "Decoded frame geometry does not match the encoder.",
              );
            }
            const rgba = bgrToRgba(bgr, width, height);
            context.putImageData(
              new ImageData(rgba as any, width, height),
              0,
              0,
            );
            const frame = new VideoFrame(canvas, {
              timestamp: outputIndex * frameDuration,
              duration: frameDuration,
            });
            try {
              while (encoder.encodeQueueSize > 8) {
                await new Promise<void>((resolve) => {
                  encoder.addEventListener("dequeue", () => resolve(), {
                    once: true,
                  });
                });
              }
              if (encoderError) throw encoderError;
              encoder.encode(frame, {
                keyFrame: outputIndex === 0 || localIndex === 0,
              });
            } finally {
              frame.close();
            }
            outputIndex += 1;
            localIndex += 1;
            options.onProgress?.({
              phase: "exporting",
              completed: outputIndex,
              total: totalFrames,
              message: "Encoding MP4",
            });
          } finally {
            bgr.delete();
          }
        },
      );
    }

    await encoder.flush();
    if (encoderError) throw encoderError;
    muxer.finalize();
    return new Blob([target.buffer], { type: "video/mp4" });
  } catch (error) {
    if (error instanceof EngineError) throw error;
    throw new EngineError(
      "CLIP_ENCODE",
      `Could not encode the MP4: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  } finally {
    try {
      encoder.close();
    } catch {
      // Encoder may already be closed after an error.
    }
  }
}

export async function exportShotClip(
  file: File,
  frame: number,
  options: ClipOptions,
): Promise<Blob> {
  return exportRanges(file, [frame], options);
}

export async function exportHighlights(
  file: File,
  eventFrames: readonly number[],
  options: ClipOptions,
): Promise<Blob> {
  if (eventFrames.length === 0) {
    throw new EngineError(
      "CLIP_ENCODE",
      "No made shots are available for highlights.",
    );
  }
  const sorted = [...new Set(eventFrames)].sort((a, b) => a - b);
  return exportRanges(file, sorted, options);
}
