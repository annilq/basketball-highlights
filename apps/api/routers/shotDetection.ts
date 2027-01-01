import { z } from "zod";
import { protectedProcedure, router } from "../lib/trpc.js";

// Define the schema for shot event based on Python service response
export const shotEventSchema = z.object({
  frame: z.number(),
  is_make: z.boolean(),
  attempts: z.number(),
  makes: z.number(),
  player_label: z.string().nullable().optional(),
});

export const shotPlayerTrackSchema = z.object({
  label: z.string(),
  first_frame: z.number(),
  last_frame: z.number(),
  observation_count: z.number(),
});

// Define the schema for detection result based on Python service response
export const detectionResultSchema = z.object({
  total_attempts: z.number(),
  total_makes: z.number(),
  shooting_percentage: z.number(),
  shot_events: z.array(shotEventSchema),
  player_tracks: z.array(shotPlayerTrackSchema).optional().default([]),
});

// Define TypeScript type from schema
export type DetectionResult = z.infer<typeof detectionResultSchema>;
export type ShotEvent = z.infer<typeof shotEventSchema>;

const PYTHON_SERVICE_URL = "http://localhost:8000";

export const shotDetectionRouter = router({
  detectShots: protectedProcedure
    .input(
      z.object({
        videoUrl: z.url({ message: "videoUrl 必须是有效的 URL" }),
      }),
    )
    .mutation(async ({ input }) => {
      const detectionResponse = await fetch(
        `${PYTHON_SERVICE_URL}/detect-shots`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ video_url: input.videoUrl }),
        },
      );

      if (!detectionResponse.ok) {
        throw new Error(
          `Failed to detect shots: ${detectionResponse.statusText}`,
        );
      }

      return detectionResultSchema.parse(await detectionResponse.json());
    }),

  generateShotClip: protectedProcedure
    .input(
      z.object({
        videoUrl: z.url({ message: "videoUrl 必须是有效的 URL" }),
        shot_frame: z.number({ message: "shot_frame 必须是有效的数字" }),
        duration: z
          .number({ message: "duration 必须是有效的数字" })
          .optional()
          .default(3),
      }),
    )
    .mutation(async ({ input }) => {
      const clipResponse = await fetch(
        `${PYTHON_SERVICE_URL}/generate-shot-clip`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            video_url: input.videoUrl,
            shot_frame: input.shot_frame,
            duration: input.duration,
          }),
        },
      );

      if (!clipResponse.ok) {
        throw new Error(
          `Failed to generate shot clip: ${clipResponse.statusText}`,
        );
      }

      return clipResponse.json();
    }),

  generateHighlights: protectedProcedure
    .input(
      z.object({
        videoUrl: z.url({ message: "videoUrl 必须是有效的 URL" }),
        output_path: z.string().optional().default("highlights.mp4"),
      }),
    )
    .mutation(async ({ input }) => {
      const highlightsResponse = await fetch(
        `${PYTHON_SERVICE_URL}/generate-highlights`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            video_url: input.videoUrl,
            output_path: input.output_path,
          }),
        },
      );

      if (!highlightsResponse.ok) {
        throw new Error(
          `Failed to generate highlights: ${highlightsResponse.statusText}`,
        );
      }

      return highlightsResponse.json();
    }),
});
