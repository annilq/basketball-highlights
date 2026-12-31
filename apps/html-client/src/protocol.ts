import type {
  DetectionResult,
  EngineProgress,
  FailureCode,
  FeatureTable,
  Hoop,
} from "./types";

export type WorkerRequestInput =
  | { type: "detect"; file: File; debug?: boolean }
  | { type: "export-shot-clip"; file: File; frame: number }
  | { type: "export-highlights"; file: File; frames: number[] }
  | { type: "probe-frame"; file: File; frame: number };

export type WorkerRequest = WorkerRequestInput & { id: number };

export type DebugPayload = {
  hoop: Hoop;
  fps: number;
  cuts: number[];
  features: FeatureTable;
};

export type WorkerResponse =
  | { id: number; type: "progress"; progress: EngineProgress }
  | {
      id: number;
      type: "result";
      result: DetectionResult;
      fps?: number;
      debug?: DebugPayload;
    }
  | { id: number; type: "clip"; blob: Blob }
  | {
      id: number;
      type: "frame";
      frame: {
        width: number;
        height: number;
        bytes: Uint8Array;
        format?: string;
        colorSpace?: {
          primaries?: string;
          transfer?: string;
          matrix?: string;
          fullRange?: boolean;
        };
        i420?: Uint8Array;
        native?: Uint8Array;
        nativeSize?: number;
      };
    }
  | {
      id: number;
      type: "error";
      error: { code: FailureCode; message: string };
    };
