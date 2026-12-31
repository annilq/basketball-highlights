import { describe, expect, test } from "bun:test";
import { i420ToBgr } from "../../src/yuv";

function neutralFrame(y: number): Uint8Array {
  const bytes = new Uint8Array(6);
  bytes.fill(y, 0, 4);
  bytes.fill(128, 4, 6);
  return bytes;
}

describe("i420ToBgr", () => {
  test("matches the OpenCV/FFmpeg limited-range conversion for neutral chroma", () => {
    const expected: Record<number, number> = {
      100: 96,
      128: 129,
      200: 212,
    };
    for (const [input, value] of Object.entries(expected)) {
      const output = new Uint8Array(12);
      i420ToBgr(neutralFrame(Number(input)), 2, 2, output);
      expect(Array.from(output)).toEqual([
        value,
        value,
        value,
        value,
        value,
        value,
        value,
        value,
        value,
        value,
        value,
        value,
      ]);
    }
  });
});
