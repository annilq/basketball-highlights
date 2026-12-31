import { roundHalfEven, roundToDigits } from "./numbers";
import type {
  DetectionResult,
  FeatureTable,
  RawShotEvent,
  ShotEvent,
} from "./types";

const COLUMNS = 9;

function at(table: FeatureTable, row: number, column: number): number {
  return table.values[row * COLUMNS + column];
}

export function classifyShots(
  table: FeatureTable,
  cuts: readonly number[],
  fps: number,
): RawShotEvent[] {
  const events: RawShotEvent[] = [];

  const frames = (seconds: number) => Math.max(1, roundHalfEven(seconds * fps));

  for (let cutIndex = 0; cutIndex < cuts.length - 1; cutIndex += 1) {
    const lo = cuts[cutIndex];
    const hi = cuts[cutIndex + 1];

    const near: number[] = [];
    for (let row = lo; row < hi; row += 1) {
      if (
        Math.abs(at(table, row, 0)) <= 21 &&
        at(table, row, 1) >= -25 &&
        at(table, row, 2) >= 13
      ) {
        near.push(row);
      }
    }
    if (near.length === 0) continue;

    const groups: number[][] = [];
    let current: number[] = [near[0]];
    for (let index = 1; index < near.length; index += 1) {
      if (near[index] - near[index - 1] > frames(0.42)) {
        groups.push(current);
        current = [near[index]];
      } else {
        current.push(near[index]);
      }
    }
    groups.push(current);

    for (const group of groups) {
      const end = group[group.length - 1];
      const start = Math.max(lo, group[0] - frames(0.34));
      const postLo = end + 1;
      const postHi = Math.min(hi, end + frames(0.65) + 1);
      const postLength = postHi - postLo;
      if (postLength < frames(0.18)) continue;

      const track: number[] = [];
      for (let row = start; row <= end; row += 1) {
        if (at(table, row, 2) >= 13 && Math.abs(at(table, row, 0)) <= 54) {
          track.push(row);
        }
      }
      if (track.length < 2) continue;

      let netAboveNine = 0;
      let netMax = -Infinity;
      for (let row = postLo; row < postHi; row += 1) {
        const value = at(table, row, 6);
        if (value > 9) netAboveNine += 1;
        if (value > netMax) netMax = value;
      }
      const sustained = netAboveNine >= frames(0.23) && netMax > 13;

      const inNetLength = Math.min(postLength, frames(0.35));
      let inNetHigh = 0;
      for (let row = postLo; row < postLo + inNetLength; row += 1) {
        if (at(table, row, 8) >= 24) inNetHigh += 1;
      }
      let netAboveEight = 0;
      for (let row = postLo; row < postHi; row += 1) {
        if (at(table, row, 6) > 8) netAboveEight += 1;
      }
      const supported =
        inNetHigh >= frames(0.09) &&
        netAboveEight >= frames(0.16) &&
        netMax >= 11;

      const rimLo = Math.max(lo, end - 3);
      const rimHi = Math.min(hi, end + frames(0.3));
      let rimMax = -Infinity;
      for (let row = rimLo; row < rimHi; row += 1) {
        const value = at(table, row, 7);
        if (value > rimMax) rimMax = value;
      }

      let bottom = 0;
      for (let index = 1; index < track.length; index += 1) {
        if (at(table, track[index], 1) > at(table, track[bottom], 1)) {
          bottom = index;
        }
      }
      let minBefore = Infinity;
      for (let index = 0; index <= bottom; index += 1) {
        const y = at(table, track[index], 1);
        if (y < minBefore) minBefore = y;
      }
      const fall = at(table, track[bottom], 1) - minBefore;

      if (group[0] - lo <= 1 && fall < 6) continue;

      let awayCount = 0;
      let lowCount = 0;
      for (let row = postLo; row < postHi; row += 1) {
        if (
          Math.abs(at(table, row, 0)) >= 24 &&
          at(table, row, 2) >= 32 &&
          at(table, row, 1) > -36
        ) {
          awayCount += 1;
        }
        if (
          Math.abs(at(table, row, 3)) >= 19 &&
          at(table, row, 4) >= 8 &&
          at(table, row, 5) >= 23
        ) {
          lowCount += 1;
        }
      }
      const rebound = awayCount >= frames(0.16);

      let minX = Infinity;
      let maxX = -Infinity;
      for (const row of track) {
        const x = at(table, row, 0);
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }

      const made = (sustained || supported) && rimMax >= 9 && !rebound;
      const miss =
        fall >= 8 &&
        at(table, track[bottom], 1) >= -15 &&
        (rebound || (lowCount >= frames(0.09) && maxX - minX <= 2 * fall));

      if (!(made || miss)) continue;

      let eventFrame = end;
      if (!made) {
        let closestIndex = 0;
        let closestDistance = Infinity;
        for (let index = 0; index < group.length; index += 1) {
          const row = group[index];
          const distance = Math.hypot(at(table, row, 0), at(table, row, 1));
          if (distance < closestDistance) {
            closestDistance = distance;
            closestIndex = index;
          }
        }
        eventFrame = group[closestIndex];
      }
      events.push({ frame: eventFrame, isMake: made });
    }
  }

  return events;
}

export function buildDetectionResult(
  rawEvents: readonly RawShotEvent[],
): DetectionResult {
  const events: ShotEvent[] = [];
  let makes = 0;
  rawEvents.forEach((event, index) => {
    if (event.isMake) makes += 1;
    events.push({
      frame: event.frame,
      is_make: event.isMake,
      attempts: index + 1,
      makes,
    });
  });
  const percentage =
    rawEvents.length === 0
      ? 0
      : roundToDigits((100 * makes) / rawEvents.length, 2);
  return {
    total_attempts: rawEvents.length,
    total_makes: makes,
    shooting_percentage: percentage,
    shot_events: events,
  };
}
