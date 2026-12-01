// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateSpiralParticles, type ParticleBuffers } from "./particles.ts";
import { sampleShapePoints } from "./svg-path.ts";

const origin = sampleShapePoints("M0 0H18Q35 0 24 15Q38 32 17 32H0Z M6 5h8v7H6z M6 19h10v8H6z", 128, 147);
const target = sampleShapePoints("M5 0L55 10 52 40 10 33Z M20 10L32 14 30 26 19 23Z", 128, 147);
const params = { seed: 97, turns: -1.75, spread: 20, depth: 36, radius: 2, aperture: 0.1, focus_z: -2 };
const channels = ["position", "depth", "radius", "opacity"] as const;

test("3D spiral and bokeh channels are bit-identical on shuffled seeks into reused buffers", () => {
  const count = origin.length / 3;
  const frames = 1800;
  const reference = Array.from({ length: frames }, (_, i) => evaluateSpiralParticles(origin, target, i / (frames - 1), params));
  const out = evaluateSpiralParticles(origin, target, 0, params);
  const originalViews = { ...out };
  let error = 0, values = 0;
  for (let i = 0; i < frames; i++) {
    const frame = i * 997 % frames;
    const result = evaluateSpiralParticles(origin, target, frame / (frames - 1), params, out);
    assert.equal(result, out);
    for (const name of channels) {
      const actual = result[name], expected = reference[frame][name];
      assert.equal(actual, originalViews[name]);
      assert.ok(Buffer.from(actual.buffer, actual.byteOffset, actual.byteLength)
        .equals(Buffer.from(expected.buffer, expected.byteOffset, expected.byteLength)), `frame ${frame}, ${name}`);
      for (let j = 0; j < actual.length; j++) error += Math.abs(actual[j] - expected[j]);
      values += actual.length;
    }
  }
  assert.equal(error, 0);
  console.log(`3D particles=${count} shuffled frames=${frames}/${frames} float32_values=${values} MAE=${error / values} reused_buffers=4/4`);
});

test("particle trajectories hit exact glyphs, occupy depth, and conserve integrated disc opacity", () => {
  const start = evaluateSpiralParticles(origin, target, 0, params);
  assert.deepEqual(start.position, origin);
  const end = evaluateSpiralParticles(origin, target, 1, params, start);
  assert.deepEqual(end.position, target);
  const mid = evaluateSpiralParticles(origin, target, 0.5, params);
  assert.ok(Math.max(...mid.depth) > 10 && Math.min(...mid.depth) < -10);
  for (let i = 0; i < mid.depth.length; i++) {
    assert.equal(mid.position[3 * i + 2], mid.depth[i]);
    assert.ok(Math.abs(mid.radius[i] ** 2 * mid.opacity[i] - params.radius ** 2) < 1e-6);
  }
  const straight = evaluateSpiralParticles(origin, target, 0.5, { ...params, spread: 0, depth: 0 });
  assert.deepEqual(straight.position, origin.map((x, i) => (x + target[i]) * 0.5));
  assert.throws(() => evaluateSpiralParticles(origin, target.subarray(1), 0.5, params));
  const alias: ParticleBuffers = { ...mid, depth: mid.position.subarray(1, 1 + mid.depth.length) };
  assert.throws(() => evaluateSpiralParticles(origin, target, 0.5, params, alias));
  assert.throws(() => evaluateSpiralParticles(origin, target, 0.5, params, { ...mid, position: origin }));
});
