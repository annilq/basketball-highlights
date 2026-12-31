import * as ort from "onnxruntime-web/wasm";
import { runDetection } from "./detect";
import { OnnxHoopDetector } from "./model";
import type { WorkerRequest, WorkerResponse } from "./protocol";
import { EngineError, type FailureCode } from "./types";
import { WebCodecsVideo } from "./video";
import { exportHighlights, exportShotClip } from "./clip";

type Assets = {
  modelBase64: string;
  ortWasmBase64: string;
};

const assets = (globalThis as any).__HTML_CLIENT_ASSETS__ as Assets;
const sleep = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function post(message: WorkerResponse): void {
  self.postMessage(message);
}

let cvPromise: Promise<any> | null = null;
let detectorPromise: Promise<OnnxHoopDetector> | null = null;
let ortConfigured = false;

async function loadOpenCv(): Promise<any> {
  if (cvPromise) return cvPromise;
  cvPromise = (async () => {
    const candidate = (globalThis as any).cv;
    if (!candidate) {
      throw new EngineError("UNKNOWN", "OpenCV.js did not load in the worker.");
    }
    let loaded: any;
    if (typeof candidate.then === "function" && !candidate.Mat) {
      loaded = await Promise.race([
        Promise.resolve(candidate),
        sleep(60000).then(() => {
          throw new EngineError(
            "UNKNOWN",
            "OpenCV.js did not finish initializing.",
          );
        }),
      ]);
    } else {
      loaded = candidate;
    }
    if (!loaded?.Mat && typeof candidate.Mat !== "function") {
      const deadline = performance.now() + 60000;
      while (performance.now() < deadline) {
        if (typeof candidate.Mat === "function") {
          loaded = candidate;
          break;
        }
        await sleep(25);
      }
    }
    if (typeof loaded?.Mat !== "function") {
      throw new EngineError(
        "UNKNOWN",
        "OpenCV.js did not expose the expected API.",
      );
    }
    return loaded;
  })();
  return cvPromise;
}

function configureOrt(): void {
  if (ortConfigured) return;
  ort.env.logLevel = "error";
  ort.env.wasm.proxy = false;
  ort.env.wasm.simd = true;
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmBinary = base64ToBytes(assets.ortWasmBase64);
  ortConfigured = true;
}

async function getDetector(): Promise<OnnxHoopDetector> {
  if (detectorPromise) return detectorPromise;
  detectorPromise = (async () => {
    const cv = await loadOpenCv();
    configureOrt();
    const modelBytes = base64ToBytes(assets.modelBase64);
    try {
      return await OnnxHoopDetector.create(ort, cv, modelBytes);
    } catch (error) {
      throw new EngineError(
        "MODEL_LOAD",
        error instanceof Error ? error.message : String(error),
      );
    }
  })();
  return detectorPromise;
}

async function handle(request: WorkerRequest): Promise<void> {
  const { id } = request;
  try {
    if (request.type === "detect") {
      const cv = await loadOpenCv();
      const detector = await getDetector();
      const video = await WebCodecsVideo.open(request.file, cv);
      const outcome = await runDetection(video, cv, detector, {
        onProgress: (progress) => post({ id, type: "progress", progress }),
      });
      post({
        id,
        type: "result",
        result: outcome.result,
        fps: outcome.fps,
        ...(request.debug
          ? {
              debug: {
                hoop: outcome.hoop,
                fps: outcome.fps,
                cuts: outcome.cuts,
                features: outcome.features,
              },
            }
          : {}),
      });
      return;
    }

    const cv = await loadOpenCv();
    const onProgress = (
      progress: Parameters<
        NonNullable<import("./types").EngineOptions["onProgress"]>
      >[0],
    ) => post({ id, type: "progress", progress });

    if (request.type === "export-shot-clip") {
      const blob = await exportShotClip(request.file, request.frame, {
        cv,
        onProgress,
      });
      post({ id, type: "clip", blob });
      return;
    }

    if (request.type === "probe-frame") {
      const video = await WebCodecsVideo.open(request.file, cv);
      let captured: any = null;
      let rawInfo: { format?: string; colorSpace?: any } = {};
      await video.readRange(
        request.frame,
        1,
        (frame) => {
          captured = {
            width: frame.cols,
            height: frame.rows,
            bytes: new Uint8Array(frame.data),
          };
          frame.delete();
        },
        async (rawFrame) => {
          rawInfo = {
            format: rawFrame.format ?? undefined,
            colorSpace: {
              primaries: rawFrame.colorSpace?.primaries,
              transfer: rawFrame.colorSpace?.transfer,
              matrix: rawFrame.colorSpace?.matrix,
              fullRange: rawFrame.colorSpace?.fullRange,
            },
          };
          const size = rawFrame.allocationSize();
          const native = new Uint8Array(size);
          await rawFrame.copyTo(native);
          (rawInfo as any).native = native;
          (rawInfo as any).nativeSize = size;
        },
      );
      if (!captured) {
        throw new EngineError("VIDEO_DECODE", "Could not decode that frame.");
      }
      post({ id, type: "frame", frame: { ...captured, ...rawInfo } });
      return;
    }

    const blob = await exportHighlights(request.file, request.frames, {
      cv,
      onProgress,
    });
    post({ id, type: "clip", blob });
  } catch (error) {
    const engineError =
      error instanceof EngineError
        ? error
        : new EngineError(
            "UNKNOWN",
            error instanceof Error ? error.message : String(error),
          );
    post({
      id,
      type: "error",
      error: {
        code: engineError.code as FailureCode,
        message: engineError.message,
      },
    });
  }
}

let busy = false;
self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;
  if (busy) {
    post({
      id: request.id,
      type: "error",
      error: {
        code: "UNKNOWN",
        message: "The engine is already processing another job.",
      },
    });
    return;
  }
  busy = true;
  void handle(request).finally(() => {
    busy = false;
  });
};
