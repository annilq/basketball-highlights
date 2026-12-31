import type { EngineOptions, EngineProgress, FailureCode } from "./types";
import { EngineError } from "./types";
import type {
  DebugPayload,
  WorkerRequestInput,
  WorkerResponse,
} from "./protocol";

type Pending = {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  onProgress?: (progress: EngineProgress) => void;
  signal?: AbortSignal;
  abortListener?: () => void;
};

function errorFromPayload(payload: {
  code: FailureCode;
  message: string;
}): EngineError {
  return new EngineError(payload.code, payload.message);
}

export class EngineClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private busy = false;

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const sourceElement = document.getElementById("worker-source");
    const source = sourceElement?.textContent;
    if (!source) {
      throw new EngineError(
        "UNKNOWN",
        "The embedded worker source is missing.",
      );
    }
    const blob = new Blob([source], { type: "text/javascript" });
    const url = URL.createObjectURL(blob);
    const worker = new Worker(url);
    URL.revokeObjectURL(url);
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const message = event.data;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      if (message.type === "progress") {
        pending.onProgress?.(message.progress);
        return;
      }
      this.settle(message.id);
      if (message.type === "result") {
        pending.resolve({
          result: message.result,
          fps: message.fps,
          debug: message.debug,
        });
      } else if (message.type === "clip") {
        pending.resolve(message.blob);
      } else if (message.type === "frame") {
        pending.resolve(message.frame);
      } else {
        pending.reject(errorFromPayload(message.error));
      }
    };
    worker.onerror = (event) => {
      const error = new EngineError(
        "UNKNOWN",
        event.message || "The engine worker failed.",
      );
      this.rejectAll(error);
      worker.terminate();
      if (this.worker === worker) this.worker = null;
    };
    this.worker = worker;
    return worker;
  }

  private settle(id: number): Pending | undefined {
    const pending = this.pending.get(id);
    if (!pending) return undefined;
    this.pending.delete(id);
    pending.signal?.removeEventListener("abort", pending.abortListener!);
    this.busy = false;
    return pending;
  }

  private rejectAll(error: EngineError): void {
    for (const pending of this.pending.values()) {
      pending.signal?.removeEventListener("abort", pending.abortListener!);
      pending.reject(error);
    }
    this.pending.clear();
    this.busy = false;
  }

  private request<T>(
    message: WorkerRequestInput,
    options: EngineOptions = {},
  ): Promise<T> {
    if (this.busy) {
      return Promise.reject(
        new EngineError("UNKNOWN", "The engine is already busy."),
      );
    }
    let worker: Worker;
    try {
      worker = this.ensureWorker();
    } catch (error) {
      return Promise.reject(error);
    }
    const id = this.nextId;
    this.nextId += 1;
    this.busy = true;
    return new Promise<T>((resolve, reject) => {
      const pending: Pending = {
        resolve,
        reject,
        onProgress: options.onProgress,
        signal: options.signal,
      };
      if (options.signal) {
        if (options.signal.aborted) {
          this.busy = false;
          reject(new EngineError("CANCELLED", "The job was cancelled."));
          return;
        }
        pending.abortListener = () => {
          const pendingEntry = this.pending.get(id);
          if (pendingEntry) {
            this.pending.delete(id);
            pendingEntry.signal?.removeEventListener(
              "abort",
              pendingEntry.abortListener!,
            );
            pendingEntry.reject(
              new EngineError("CANCELLED", "The job was cancelled."),
            );
          }
          this.busy = false;
          worker.terminate();
          if (this.worker === worker) this.worker = null;
        };
        options.signal.addEventListener("abort", pending.abortListener, {
          once: true,
        });
      }
      this.pending.set(id, pending);
      worker.postMessage({ ...message, id });
    });
  }

  detect(
    file: File,
    options: EngineOptions = {},
  ): Promise<{
    result: import("./types").DetectionResult;
    fps?: number;
    debug?: DebugPayload;
  }> {
    return this.request({ type: "detect", file }, options);
  }

  detectDebug(
    file: File,
    options: EngineOptions = {},
  ): Promise<{
    result: import("./types").DetectionResult;
    fps?: number;
    debug?: DebugPayload;
  }> {
    return this.request({ type: "detect", file, debug: true }, options);
  }

  probeFrame(
    file: File,
    frame: number,
    options: EngineOptions = {},
  ): Promise<{ width: number; height: number; bytes: Uint8Array }> {
    return this.request({ type: "probe-frame", file, frame }, options);
  }

  exportShotClip(
    file: File,
    frame: number,
    options: EngineOptions = {},
  ): Promise<Blob> {
    return this.request({ type: "export-shot-clip", file, frame }, options);
  }

  exportHighlights(
    file: File,
    frames: number[],
    options: EngineOptions = {},
  ): Promise<Blob> {
    return this.request({ type: "export-highlights", file, frames }, options);
  }

  cancel(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.rejectAll(new EngineError("CANCELLED", "The job was cancelled."));
  }
}
