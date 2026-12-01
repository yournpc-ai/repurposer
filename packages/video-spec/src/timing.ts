import { cubicBezierY } from "./animation";
import type { SourceTimeCurve } from "./schema";

/**
 * Time law mirror of apps/api/app/editing/timing.py — one law, two
 * implementations, pinned to the same numbers by
 * fixtures/timing_golden.json. Times are integer ticks at a rate; every
 * range is [start, end); frames derive through ONE quantize formula
 * (exact round-half-up). Number math is exact here: realistic values stay
 * far below 2^53.
 */

/** Ticks → output frame number: floor(ticks * fps / rate + 1/2), integer math. */
export function ticksToFrames(
  ticks: number,
  rate: number,
  fpsNum: number,
  fpsDen = 1,
): number {
  if (!Number.isInteger(ticks) || ticks < 0) throw new Error("ticks must be a non-negative integer");
  return Math.floor((2 * ticks * fpsNum + rate * fpsDen) / (2 * rate * fpsDen));
}

/** Seconds → ticks, round-half-up (decimal inputs only; the API side parses
 * via exact rationals — fixtures keep the two honest). */
export function secondsToTicks(seconds: number, rate: number): number {
  if (!(seconds >= 0)) throw new Error("seconds must be non-negative");
  return Math.round(seconds * rate);
}

/** Ticks → seconds (display only; never a stored truth). */
export function ticksToSeconds(ticks: number, rate: number): number {
  return ticks / rate;
}

export const SOURCE_TICKS_PER_SECOND = 90_000;

export type SourceTimeMapping = {
  fps: { num: number; den: number };
  source_start_ticks: number;
  playback_rate?: number;
  source_time_curve?: SourceTimeCurve;
};

const easingControlPoints: Record<"ease_in" | "ease_out" | "ease_in_out", [number, number, number, number]> = {
  ease_in: [0.42, 0, 1, 1],
  ease_out: [0, 0, 0.58, 1],
  ease_in_out: [0.42, 0, 0.58, 1],
};

/** Clip-local output frame → absolute 90 kHz source PTS, including the exclusive end boundary. */
export function evaluateSourceTicksAtFrame(mapping: SourceTimeMapping, outFrame: number): number {
  if (!Number.isSafeInteger(outFrame) || outFrame < 0) throw new RangeError("outFrame must be a non-negative integer");
  const curve = mapping.source_time_curve;
  if (!curve) {
    const { num, den } = mapping.fps;
    return mapping.source_start_ticks + Math.round(outFrame * SOURCE_TICKS_PER_SECOND * den * (mapping.playback_rate ?? 1) / num);
  }
  let lo = 0, hi = curve.length - 1;
  if (outFrame > curve[hi].out_frame) throw new RangeError("outFrame exceeds the source curve");
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (curve[mid].out_frame <= outFrame) lo = mid;
    else hi = mid;
  }
  const from = curve[lo], to = curve[hi];
  if (outFrame === from.out_frame) return from.source_ticks;
  if (outFrame === to.out_frame) return to.source_ticks;
  const progress = (outFrame - from.out_frame) / (to.out_frame - from.out_frame);
  const easing = from.easing ?? "linear";
  const y = easing === "linear" ? progress : cubicBezierY(progress, typeof easing === "string" ? easingControlPoints[easing] : easing);
  return from.source_ticks + Math.round((to.source_ticks - from.source_ticks) * y);
}
