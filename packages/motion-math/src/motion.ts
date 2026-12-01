// SPDX-License-Identifier: MIT
import { finite, hash01, nonnegative, positive, uint32, unit } from "./scalars.ts";

export interface WiggleOptions { seed: number; frequency: number; amplitude: number }

/** Signed 1D gradient noise. Time in seconds, frequency in lattice cells per second. */
export function wiggle(t: number, { seed, frequency, amplitude }: WiggleOptions): number {
  const x = finite(t, "t") * nonnegative(frequency, "frequency");
  uint32(seed);
  nonnegative(amplitude, "amplitude");
  const cell = Math.floor(x);
  if (!Number.isSafeInteger(cell)) throw new RangeError("wiggle lattice index exceeds precision");
  const u = x - cell;
  const fade = u * u * u * (u * (u * 6 - 15) + 10);
  const left = (2 * hash01(cell, seed) - 1) * u;
  const right = (2 * hash01(cell + 1, seed) - 1) * (u - 1);
  return 2 * amplitude * (left + fade * (right - left));
}

/** Normalized approach to 1 with a decaying oscillation and an exact landing. */
export function overshoot(p: number, { cycles, decay }: { cycles: number; decay: number }): number {
  unit(p);
  nonnegative(cycles, "cycles");
  nonnegative(decay, "decay");
  return 1 - (1 - p) * Math.exp(-decay * p) * Math.cos(2 * Math.PI * cycles * p);
}

/** Local time in seconds; negative values denote a follower whose cue is still ahead. */
export function followDelay(t: number, index: number, { delay_s }: { delay_s: number }): number {
  if (!Number.isSafeInteger(index) || index < 0) throw new RangeError("index must be a nonnegative integer");
  return finite(t, "t") - index * nonnegative(delay_s, "delay_s");
}

function bezier(u: number, a: number, b: number): number {
  const v = 1 - u;
  return 3 * v * u * (v * a + u * b) + u * u * u;
}

/** CSS cubic Bézier with unconstrained y handles. Invert x to floating-point precision. */
export function speedGraph(p: number, x1: number, y1: number, x2: number, y2: number): number {
  unit(p); unit(x1, "x1"); unit(x2, "x2"); finite(y1, "y1"); finite(y2, "y2");
  if (p === 0 || p === 1) return p;
  let lo = 0, hi = 1;
  while (true) {
    const u = (lo + hi) * 0.5;
    const x = bezier(u, x1, x2);
    if (x === p || u === lo || u === hi) return bezier(u, y1, y2);
    if (x < p) lo = u;
    else hi = u;
  }
}

export interface SpringOptions {
  from: number;
  to: number;
  velocity: number;
  mass: number;
  stiffness: number;
  damping: number;
}

/** Solution to m*x'' + c*x' + k*(x-to) = 0. t is elapsed seconds, velocity is units/s. */
export function springAt(t: number, opts: SpringOptions): number {
  nonnegative(t, "t");
  const mass = positive(opts.mass, "mass");
  const omega = Math.sqrt(positive(opts.stiffness, "stiffness") / mass);
  const alpha = nonnegative(opts.damping, "damping") / (2 * mass);
  const from = finite(opts.from, "from"), to = finite(opts.to, "to");
  const delta = from - to, v = finite(opts.velocity, "velocity");
  if (t === 0) return from;
  if (alpha < omega) {
    const w = Math.sqrt((omega - alpha) * (omega + alpha));
    return to + Math.exp(-alpha * t) * (delta * Math.cos(w * t) + (v + alpha * delta) * Math.sin(w * t) / w);
  }
  if (alpha === omega) return to + Math.exp(-alpha * t) * (delta + (v + alpha * delta) * t);
  const w = Math.sqrt((alpha - omega) * (alpha + omega));
  const fast = -alpha - w, slow = omega * omega / fast;
  // expm1 retains the difference of the two exponentials near critical damping.
  return to + Math.exp(slow * t) * (delta + (v - slow * delta) * -Math.expm1(-2 * w * t) / (2 * w));
}
