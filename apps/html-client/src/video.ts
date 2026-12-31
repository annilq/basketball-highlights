import * as MP4Box from "mp4box";
import { EngineError } from "./types";
import { i420ToBgr } from "./yuv";

type Cv = any;
type Mat = any;

export type FrameCallback = (
  frame: Mat,
) => boolean | void | Promise<boolean | void>;

type MutableVideoSample = {
  cts: number;
  dts: number;
  duration: number;
  timescale: number;
  is_sync?: boolean;
  is_rap?: boolean;
  data: Uint8Array;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class WebCodecsVideo {
  private readonly cv: Cv;
  private readonly samples: MutableVideoSample[];
  private readonly codecConfig: VideoDecoderConfig;
  private readonly editMediaTime: number;
  readonly frameCount: number;
  readonly fps: number;
  readonly width: number;
  readonly height: number;

  private constructor(
    cv: Cv,
    samples: MutableVideoSample[],
    codecConfig: VideoDecoderConfig,
    editMediaTime: number,
    fps: number,
    width: number,
    height: number,
  ) {
    this.cv = cv;
    this.samples = samples;
    this.codecConfig = codecConfig;
    this.editMediaTime = editMediaTime;
    this.fps = fps;
    this.width = width;
    this.height = height;
    this.frameCount = samples.length;
  }

  static async open(file: File, cv: Cv): Promise<WebCodecsVideo> {
    if (
      typeof VideoDecoder !== "function" ||
      typeof VideoFrame !== "function" ||
      typeof EncodedVideoChunk !== "function"
    ) {
      throw new EngineError(
        "UNSUPPORTED_BROWSER",
        "This browser does not provide WebCodecs video decoding.",
      );
    }

    let buffer: ArrayBuffer;
    try {
      buffer = await file.arrayBuffer();
    } catch (error) {
      throw new EngineError(
        "VIDEO_DECODE",
        `Could not read video file: ${errorMessage(error)}`,
      );
    }

    const mp4 = (MP4Box as any).createFile(true);
    const ready = new Promise<any>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
        reject(
          new EngineError(
            "UNSUPPORTED_MEDIA",
            "Timed out while reading video metadata.",
          ),
        );
      }, 15000);
      mp4.onReady = (info: any) => {
        if (timer !== null) clearTimeout(timer);
        timer = null;
        resolve(info);
      };
      mp4.onError = (moduleOrError: any, maybeMessage?: string) => {
        if (timer !== null) clearTimeout(timer);
        timer = null;
        const message =
          typeof moduleOrError === "string"
            ? `${moduleOrError}: ${maybeMessage ?? ""}`
            : errorMessage(moduleOrError);
        reject(new EngineError("VIDEO_DECODE", `MP4: ${message}`));
      };
    });

    try {
      mp4.appendBuffer((MP4Box as any).MP4BoxBuffer.fromArrayBuffer(buffer, 0));
      mp4.flush();
    } catch (error) {
      throw new EngineError(
        "VIDEO_DECODE",
        `Could not parse video file: ${errorMessage(error)}`,
      );
    }

    let info: any;
    try {
      info = await ready;
    } catch (error) {
      if (error instanceof EngineError) throw error;
      throw new EngineError(
        "UNSUPPORTED_MEDIA",
        `Unsupported or damaged video file: ${errorMessage(error)}`,
      );
    }

    const track =
      info.videoTracks?.[0] ??
      (info.tracks ?? []).find((candidate: any) => candidate.video);
    if (!track) {
      throw new EngineError(
        "UNSUPPORTED_MEDIA",
        "The file does not contain a video track.",
      );
    }

    const trak = mp4.getTrackById(track.id);
    const entry = trak?.mdia?.minf?.stbl?.stsd?.entries?.[0];
    if (!entry?.avcC) {
      throw new EngineError(
        "UNSUPPORTED_MEDIA",
        "Only MP4/MOV files with an H.264 (avc1) video track are supported.",
      );
    }

    let avcC: Uint8Array;
    try {
      const stream = new (MP4Box as any).DataStream(
        undefined,
        0,
        (MP4Box as any).Endianness.BIG_ENDIAN,
      );
      entry.avcC.write(stream);
      const box = new Uint8Array(stream.buffer, 0, stream.byteLength).slice();
      if (
        box.length < 8 ||
        String.fromCharCode(...box.subarray(4, 8)) !== "avcC"
      ) {
        throw new Error("Unexpected avcC box layout.");
      }
      avcC = box.slice(8);
    } catch (error) {
      throw new EngineError(
        "VIDEO_DECODE",
        `Could not read the H.264 decoder configuration: ${errorMessage(error)}`,
      );
    }

    const codecConfig: VideoDecoderConfig = {
      codec: track.codec,
      codedWidth: track.video.width,
      codedHeight: track.video.height,
      description: avcC,
      hardwareAcceleration: "prefer-software",
    };

    try {
      const support = await VideoDecoder.isConfigSupported(codecConfig);
      if (!support.supported) {
        throw new EngineError(
          "UNSUPPORTED_MEDIA",
          `This browser cannot decode ${track.codec}.`,
        );
      }
    } catch (error) {
      if (error instanceof EngineError) throw error;
      throw new EngineError(
        "UNSUPPORTED_MEDIA",
        `Could not check decoder support: ${errorMessage(error)}`,
      );
    }

    const expectedSamples = Number(track.nb_samples) || 0;
    const samples: MutableVideoSample[] = [];
    try {
      await new Promise<void>((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | null = null;
        const finish = () => {
          if (timer !== null) clearTimeout(timer);
          mp4.stop();
          resolve();
        };
        const fail = (error: unknown) => {
          if (timer !== null) clearTimeout(timer);
          mp4.stop();
          reject(error);
        };
        timer = setTimeout(
          () =>
            fail(
              new EngineError(
                "VIDEO_DECODE",
                "Timed out while reading video samples.",
              ),
            ),
          60000,
        );
        mp4.onSamples = (trackId: number, _user: unknown, next: any[]) => {
          if (trackId !== track.id) return;
          samples.push(...next);
          if (
            (expectedSamples > 0 && samples.length >= expectedSamples) ||
            (expectedSamples === 0 && next.length === 0)
          ) {
            finish();
          }
        };
        try {
          mp4.setExtractionOptions(track.id, null, {
            nbSamples: expectedSamples || 1000,
          });
          mp4.start();
        } catch (error) {
          fail(error);
        }
      });
    } catch (error) {
      if (error instanceof EngineError) throw error;
      throw new EngineError(
        "VIDEO_DECODE",
        `Could not extract video samples: ${errorMessage(error)}`,
      );
    }

    if (samples.length === 0) {
      throw new EngineError("VIDEO_DECODE", "No video samples were found.");
    }

    let fps = 30;
    if (
      track.movie_duration > 0 &&
      track.movie_timescale > 0 &&
      track.nb_samples > 0
    ) {
      fps = (track.nb_samples * track.movie_timescale) / track.movie_duration;
    } else if (
      track.duration > 0 &&
      track.timescale > 0 &&
      track.nb_samples > 0
    ) {
      fps = (track.nb_samples * track.timescale) / track.duration;
    }

    const edits = Array.isArray(track.edits) ? track.edits : [];
    const editMediaTime =
      edits[0] &&
      Number.isFinite(edits[0].media_time) &&
      edits[0].media_time >= 0
        ? edits[0].media_time
        : 0;

    return new WebCodecsVideo(
      cv,
      samples,
      codecConfig,
      editMediaTime,
      fps,
      track.video.width,
      track.video.height,
    );
  }

  private async frameToBgr(frame: VideoFrame): Promise<Mat> {
    const { cv } = this;
    const rect = frame.visibleRect ?? {
      x: 0,
      y: 0,
      width: frame.codedWidth,
      height: frame.codedHeight,
    };
    const width = rect.width;
    const height = rect.height;
    if (
      frame.format === "I420" &&
      width % 2 === 0 &&
      height % 2 === 0 &&
      frame.codedWidth === width &&
      frame.codedHeight === height
    ) {
      const native = new Uint8Array(frame.allocationSize());
      await frame.copyTo(native);
      const bgr = new cv.Mat(height, width, cv.CV_8UC3);
      try {
        i420ToBgr(native, width, height, bgr.data as Uint8Array);
        return bgr;
      } catch (error) {
        bgr.delete();
        throw error;
      }
    }
    const rgba = new Uint8Array(width * height * 4);
    await frame.copyTo(rgba, {
      format: "RGBA",
      rect: { x: rect.x, y: rect.y, width, height },
    });
    const rgbaMat = new cv.Mat(height, width, cv.CV_8UC4);
    const bgr = new cv.Mat();
    try {
      rgbaMat.data.set(rgba);
      cv.cvtColor(rgbaMat, bgr, cv.COLOR_RGBA2BGR);
      return bgr;
    } catch (error) {
      bgr.delete();
      throw error;
    } finally {
      rgbaMat.delete();
    }
  }

  private chunkFor(index: number): EncodedVideoChunk {
    const sample = this.samples[index];
    const sync = Boolean(sample.is_sync ?? sample.is_rap ?? false);
    const timestamp = Math.max(
      0,
      Math.round(((sample.cts - this.editMediaTime) * 1e6) / sample.timescale),
    );
    const duration = Math.max(
      0,
      Math.round((sample.duration * 1e6) / sample.timescale),
    );
    return new EncodedVideoChunk({
      type: sync ? "key" : "delta",
      timestamp,
      duration,
      data: sample.data,
    });
  }

  private precedingKeyframe(index: number): number {
    for (let candidate = index; candidate >= 0; candidate -= 1) {
      const sample = this.samples[candidate];
      if (sample.is_sync ?? sample.is_rap ?? false) return candidate;
    }
    return 0;
  }

  async readRange(
    start: number,
    limit: number,
    onFrame: FrameCallback,
    onRawFrame?: (frame: VideoFrame) => void | Promise<void>,
  ): Promise<number> {
    const end = Math.min(this.frameCount, start + limit);
    if (start < 0 || limit <= 0 || start >= this.frameCount) return 0;

    const keyIndex = this.precedingKeyframe(start);
    let decoderError: Error | null = null;
    const pending: VideoFrame[] = [];
    let wake: (() => void) | null = null;
    const notify = () => {
      if (wake !== null) {
        const resolve = wake;
        wake = null;
        resolve();
      }
    };

    let outputOrdinal = 0;
    const decoder = new VideoDecoder({
      output: (frame) => {
        const frameIndex = keyIndex + outputOrdinal;
        outputOrdinal += 1;
        if (frameIndex >= start && frameIndex < end) {
          pending.push(frame);
        } else {
          frame.close();
        }
        notify();
      },
      error: (error) => {
        decoderError = error;
        notify();
      },
    });
    decoder.addEventListener("dequeue", notify);
    decoder.configure(this.codecConfig);

    let nextFeed = keyIndex;
    let flushStarted = false;
    let flushFinished = false;
    let delivered = 0;

    const waitForWork = () =>
      new Promise<void>((resolve) => {
        wake = resolve;
        setTimeout(() => {
          if (wake === resolve) {
            wake = null;
            resolve();
          }
        }, 25);
      });

    try {
      while (true) {
        if (decoderError) throw decoderError;

        while (
          nextFeed < end &&
          decoder.decodeQueueSize < 8 &&
          pending.length < 8
        ) {
          decoder.decode(this.chunkFor(nextFeed));
          nextFeed += 1;
        }

        if (!flushStarted && nextFeed >= end) {
          flushStarted = true;
          decoder.flush().then(
            () => {
              flushFinished = true;
              notify();
            },
            (error) => {
              decoderError = error;
              notify();
            },
          );
        }

        if (pending.length > 0) {
          const frame = pending.shift()!;
          let bgr: Mat;
          try {
            if (onRawFrame) await onRawFrame(frame);
            bgr = await this.frameToBgr(frame);
          } finally {
            frame.close();
          }
          delivered += 1;
          const keepGoing = await onFrame(bgr);
          if (keepGoing === false) break;
          continue;
        }

        if (flushStarted && flushFinished) break;
        await waitForWork();
      }
    } catch (error) {
      if (error instanceof EngineError) throw error;
      throw new EngineError(
        "VIDEO_DECODE",
        `Video decoding failed: ${errorMessage(error)}`,
      );
    } finally {
      decoder.removeEventListener("dequeue", notify);
      try {
        decoder.close();
      } catch {
        // Decoder may already be closed after a fatal error.
      }
      for (const frame of pending) {
        try {
          frame.close();
        } catch {
          // Frame may already be closed.
        }
      }
    }
    return delivered;
  }
}
