/**
 * @file Shot detection queries using TanStack Query with tRPC integration.
 *
 * Handles basketball video shot detection, caching, and error management.
 */

import { useMutation } from "@tanstack/react-query";

export interface DetectShotsInput {
  videoUrl?: string;
  file?: File;
}

export interface ShotEvent {
  frame: number;
  is_make: boolean;
  attempts: number;
  makes: number;
  player_label?: string | null;
}

export interface ShotPlayerTrack {
  label: string;
  first_frame: number;
  last_frame: number;
  observation_count: number;
}

export interface DetectionResult {
  total_attempts: number;
  total_makes: number;
  shooting_percentage: number;
  shot_events: ShotEvent[];
  player_tracks: ShotPlayerTrack[];
}

export function useDetectShotsMutation() {
  return useMutation<DetectionResult, Error, DetectShotsInput>({
    mutationFn: async ({ videoUrl }) => {
      // Otherwise, use JSON for URL input
      const response = await fetch("/api/trpc/shotDetection.detectShots", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ videoUrl }),
      });

      if (!response.ok) {
        const error = await response.text();
        throw new Error(error || "Failed to detect shots");
      }

      const result = await response.json();
      return result.result.data as DetectionResult;
    },
    onSuccess: (data) => {
      console.log("Shot detection completed:", data);
    },
    onError: (error) => {
      console.error("Shot detection failed:", error);
    },
  });
}

export interface GenerateShotClipInput {
  videoUrl?: string;
  shot_frame: number;
  duration?: number;
}

export interface GenerateShotClipResult {
  clip_path: string;
}

export function useGenerateShotClipMutation() {
  return useMutation<GenerateShotClipResult, Error, GenerateShotClipInput>({
    mutationFn: async ({ videoUrl, shot_frame, duration = 3 }) => {
      if (videoUrl) {
        const response = await fetch(
          "/api/trpc/shotDetection.generateShotClip",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ videoUrl, shot_frame, duration }),
          },
        );

        if (!response.ok) {
          const error = await response.text();
          throw new Error(error || "Failed to generate shot clip");
        }

        const result = await response.json();
        return result.result.data as GenerateShotClipResult;
      } else {
        throw new Error("Either videoUrl or video must be provided");
      }
    },
    onSuccess: (data) => {
      console.log("Shot clip generated:", data);
    },
    onError: (error) => {
      console.error("Failed to generate shot clip:", error);
    },
  });
}

export interface GenerateHighlightsInput {
  videoUrl?: string;
  output_path?: string;
}

export interface GenerateHighlightsResult {
  highlights_path: string;
}

export function useGenerateHighlightsMutation() {
  return useMutation<GenerateHighlightsResult, Error, GenerateHighlightsInput>({
    mutationFn: async ({ videoUrl, output_path = "highlights.mp4" }) => {
      // If video is provided, use FormData for file upload
      if (videoUrl) {
        const response = await fetch(
          "/api/trpc/shotDetection.generateHighlights",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ videoUrl, output_path }),
          },
        );

        if (!response.ok) {
          const error = await response.text();
          throw new Error(error || "Failed to generate highlights");
        }

        const result = await response.json();
        return result.result.data as GenerateHighlightsResult;
      } else {
        throw new Error("Either videoUrl or video must be provided");
      }
    },
    onSuccess: (data) => {
      console.log("Highlights generated:", data);
    },
    onError: (error) => {
      console.error("Failed to generate highlights:", error);
    },
  });
}
