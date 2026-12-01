// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { followDelay, overshoot, speedGraph, springAt, wiggle } from "./motion.ts";

const spring = { from: -2, to: 3, velocity: 4, mass: 1, stiffness: 16, damping: 8 };
const noise = { seed: 0xf00d, frequency: 3.25, amplitude: 20 };
const bounce = { cycles: 2, decay: 3 };

test("AE values are bit-identical in a scrambled 60 s timeline at 30 fps", () => {
  const at = (frame: number) => {
    const t = frame / 30, p = frame / 1799;
    return new Float64Array([
      wiggle(t, noise), overshoot(p, bounce), followDelay(t, frame % 10, { delay_s: 0.16 }),
      speedGraph(p, 0.9, -0.7, 0.1, 2), springAt(t, { ...spring, damping: 1 }),
      springAt(t, spring), springAt(t, { ...spring, damping: 13 }),
    ]);
  };
  const reference = Array.from({ length: 1800 }, (_, i) => at(i));
  let error = 0;
  for (let i = 0; i < reference.length; i++) {
    const frame = i * 997 % reference.length;
    const sought = at(frame), expected = reference[frame];
    assert.deepEqual(Buffer.from(sought.buffer), Buffer.from(expected.buffer));
    for (let k = 0; k < sought.length; k++) error += Math.abs(sought[k] - expected[k]);
  }
  console.log(`AE shuffled frames=1800/1800 float64_values=12600 MAE=${error / 12600}`);
});

test("closed-form curves honor timing, velocity and degenerate Bézier slopes", () => {
  assert.equal(overshoot(0, bounce), 0);
  assert.ok(overshoot(0.25, bounce) > 1);
  assert.equal(overshoot(1, bounce), 1);
  assert.equal(followDelay(0, 2, { delay_s: 0.25 }), -0.5);
  assert.notEqual(wiggle(-0.4, noise), wiggle(-0.4, { ...noise, seed: 42 }));
  const y = (u: number) => 3 * (1 - u) * u * u + u ** 3;
  for (const u of [0.000001, 0.01, 0.3, 0.5, 0.8, 0.999]) {
    assert.ok(Math.abs(speedGraph(u ** 3, 0, 0, 0, 1) - y(u)) < 1e-14);
  }
  assert.equal(speedGraph(0.5, 1, 0, 0, 1), 0.5);
  for (const damping of [0, 8 - 1e-9, 8, 8 + 1e-9, 16]) {
    const opts = { ...spring, damping };
    assert.equal(springAt(0, opts), opts.from);
    assert.ok(Math.abs((springAt(1e-7, opts) - opts.from) / 1e-7 - opts.velocity) < 0.00001);
    if (damping > 0) assert.equal(springAt(1000, opts), opts.to);
  }
  assert.ok(Math.abs(springAt(Math.PI / 4, { ...spring, damping: 0 }) - 8) < 1e-14);
  assert.throws(() => speedGraph(0.5, -0.1, 0, 0.8, 1));
  assert.throws(() => wiggle(1, { ...noise, seed: 0.1 }));
  assert.throws(() => overshoot(NaN, bounce));
  assert.throws(() => springAt(1, { ...spring, mass: 0 }));
});
