import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { buildDetectionResult, classifyShots } from "../../src/classify";
import type { DetectionResult, FeatureTable } from "../../src/types";

const fixtures = new URL("../fixtures/", import.meta.url);

describe("classifyShots", () => {
  test("reproduces the Python oracle events from the captured feature rows", () => {
    const captured = JSON.parse(
      readFileSync(new URL("shot-features.json", fixtures), "utf8"),
    ) as {
      fps: number;
      cuts: number[];
      z: number[][];
    };
    const table: FeatureTable = {
      rows: captured.z.length,
      values: Float64Array.from(captured.z.flat()),
    };
    const result = buildDetectionResult(
      classifyShots(table, captured.cuts, captured.fps),
    );
    const golden = JSON.parse(
      readFileSync(new URL("golden-shot.json", fixtures), "utf8"),
    ) as DetectionResult;

    expect(result).toEqual(golden);
  });
});
