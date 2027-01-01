import { describe, expect, it, vi } from "vitest";
import type { TRPCContext } from "../lib/context.js";
import { detectionResultSchema, shotDetectionRouter } from "./shotDetection.js";

function createCaller() {
  const context = {
    req: new Request("http://localhost"),
    info: {},
    session: {},
    user: { id: "user-1" },
    cache: new Map(),
    env: {},
  } as unknown as TRPCContext;

  return shotDetectionRouter.createCaller(context);
}

function stubDetectorResponse(body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status: 200 })),
  );
}

describe("detectionResultSchema", () => {
  it("accepts generated player IDs and scorer labels", () => {
    const result = detectionResultSchema.parse({
      total_attempts: 1,
      total_makes: 1,
      shooting_percentage: 100,
      shot_events: [
        {
          frame: 82,
          is_make: true,
          attempts: 1,
          makes: 1,
          player_label: "P3",
        },
      ],
      player_tracks: [
        {
          label: "P3",
          first_frame: 30,
          last_frame: 82,
          observation_count: 18,
        },
      ],
    });

    expect(result.shot_events[0]?.player_label).toBe("P3");
    expect(result.player_tracks[0]?.label).toBe("P3");
  });

  it("keeps older detector responses compatible", () => {
    const result = detectionResultSchema.parse({
      total_attempts: 0,
      total_makes: 0,
      shooting_percentage: 0,
      shot_events: [],
    });

    expect(result.player_tracks).toEqual([]);
  });
});

describe("detectShots", () => {
  it("returns the detector response without persistence", async () => {
    const payload = {
      total_attempts: 2,
      total_makes: 1,
      shooting_percentage: 50,
      player_tracks: [
        { label: "P1", first_frame: 5, last_frame: 80, observation_count: 20 },
      ],
      shot_events: [
        {
          frame: 80,
          is_make: true,
          attempts: 1,
          makes: 1,
          player_label: "P1",
        },
        { frame: 90, is_make: false, attempts: 2, makes: 1 },
      ],
    };
    stubDetectorResponse(payload);

    try {
      const caller = createCaller();
      const result = await caller.detectShots({
        videoUrl: "https://example.com/game.mp4",
      });

      expect(result).toEqual(payload);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("rejects a detector response missing required fields", async () => {
    stubDetectorResponse({ total_attempts: 1 });

    try {
      const caller = createCaller();

      await expect(
        caller.detectShots({ videoUrl: "https://example.com/game.mp4" }),
      ).rejects.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
