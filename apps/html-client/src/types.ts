export type Hoop = {
  x: number;
  y: number;
  span: number;
};

export type ShotEvent = {
  frame: number;
  is_make: boolean;
  attempts: number;
  makes: number;
};

export type DetectionResult = {
  total_attempts: number;
  total_makes: number;
  shooting_percentage: number;
  shot_events: ShotEvent[];
};

export type FailureCode =
  | "HOOP_NOT_FOUND"
  | "VIDEO_DECODE"
  | "UNSUPPORTED_MEDIA"
  | "MODEL_LOAD"
  | "CLIP_ENCODE"
  | "CANCELLED"
  | "UNSUPPORTED_BROWSER"
  | "UNKNOWN";

export class EngineError extends Error {
  readonly code: FailureCode;

  constructor(code: FailureCode, message: string) {
    super(message);
    this.name = "EngineError";
    this.code = code;
  }
}

export type ProgressPhase =
  | "locating"
  | "tracking"
  | "classifying"
  | "exporting";

export type EngineProgress = {
  phase: ProgressPhase;
  completed: number;
  total?: number;
  message?: string;
};

export type EngineOptions = {
  onProgress?: (progress: EngineProgress) => void;
  signal?: AbortSignal;
};

export type FeatureTable = {
  rows: number;
  values: Float64Array;
};

export type RawShotEvent = {
  frame: number;
  isMake: boolean;
};

export type ModelBox = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  confidence: number;
  kind: number;
};
