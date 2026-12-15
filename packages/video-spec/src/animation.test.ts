import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { springAt, wiggle } from "@rookie/motion-math";
import { evaluateAnimation, evaluateKeyframes, evaluateProperty } from "./animation";
import type { VideoKeyframe } from "./schema";

const fixture = JSON.parse(
  readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "../fixtures/animation_golden.json"),
    "utf8",
  ),
);

test("keyframe evaluation golden law", () => {
  for (const c of fixture.cases) {
    const tolerance = c.tolerance ?? 1e-9;
    for (const p of c.points) {
      const actual = evaluateKeyframes(c.keyframes as VideoKeyframe[], p.frame);
      if (Array.isArray(p.value)) {
        const vec = actual as number[];
        assert.ok(Array.isArray(actual) && vec.length === p.value.length, c.name);
        vec.forEach((v, i) =>
          assert.ok(
            Math.abs(v - (p.value as number[])[i]) <= tolerance,
            `${c.name} @${p.frame}[${i}]: got ${v}, want ${(p.value as number[])[i]}`,
          ),
        );
      } else {
        assert.ok(
          Math.abs((actual as number) - p.value) <= tolerance,
          `${c.name} @${p.frame}: got ${actual}, want ${p.value}`,
        );
      }
    }
  }
});

test("keyframes evaluate correctly even when declared out of order", () => {
  const value = evaluateKeyframes(
    [
      { at: 10, value: 100, easing: { kind: "linear" } },
      { at: 0, value: 0, easing: { kind: "linear" } },
    ],
    5,
  );
  assert.equal(value, 50);
});

test("evaluateProperty finds the (object, property) pair only", () => {
  const animations = [
    {
      target_object_id: "obj_a",
      property: "opacity",
      keyframes: [{ at: 0, value: 0.5, easing: { kind: "linear" as const } }],
    },
  ];
  assert.equal(evaluateProperty(animations, "obj_a", "opacity", 0), 0.5);
  assert.equal(evaluateProperty(animations, "obj_b", "opacity", 0), undefined);
  assert.equal(evaluateProperty(animations, "obj_a", "transform.scale", 0), undefined);
});

test("evaluateProperty selects a whole object or one explicit TextPart", () => {
  const animations = [
    {
      target_object_id: "obj_a",
      property: "opacity",
      keyframes: [{ at: 0, value: 0.25, easing: { kind: "linear" as const } }],
    },
    {
      target_object_id: "obj_a",
      target_text_part_id: "line:0:4:part",
      property: "opacity",
      keyframes: [{ at: 0, value: 0.75, easing: { kind: "linear" as const } }],
    },
  ];
  assert.equal(evaluateProperty(animations, "obj_a", "opacity", 0), 0.25);
  assert.equal(
    evaluateProperty(animations, "obj_a", "opacity", 0, "line:0:4:part"),
    0.75,
  );
  assert.equal(
    evaluateProperty(animations, "obj_a", "opacity", 0, "line:5:9:other"),
    undefined,
  );
});

test("spring uses elapsed seconds, overshoots and lands exactly at each key", () => {
  const spring = {stiffness: 260, damping: 14, mass: 1, velocity: 0};
  const keys: VideoKeyframe[] = [
    {at: 4, value: 10, easing: {kind: "spring", spring}},
    {at: 20, value: 20, easing: {kind: "spring", spring}},
    {at: 60, value: 0, easing: {kind: "linear"}},
  ];
  const peak = Number(evaluateKeyframes(keys, 16));
  assert.ok(peak > 21);
  assert.equal(peak, evaluateKeyframes(keys, 10, {num: 30, den: 1}));
  assert.equal(evaluateKeyframes(keys, 20), 20);
  assert.equal(evaluateKeyframes(keys, 60), 0);
  const fps = {num: 30000, den: 1001};
  assert.equal(evaluateKeyframes(keys, 11, fps), 10 + 10 * springAt(7 * 1001 / 30000, {from: 0, to: 1, ...spring}));
});

test("wiggle is additive, independent per axis and deterministic under arbitrary seeks", () => {
  const noise = {seed: 2147483647, frequency: 2.5, amplitude: 12};
  const anim = {target_object_id: "camera", property: "camera.pan", wiggle: noise,
    keyframes: [{at: 0, value: [10, -20], easing: {kind: "linear"}}] as VideoKeyframe[]};
  const fps = {num: 24, den: 1};
  const value = evaluateAnimation(anim, 7, fps);
  evaluateAnimation(anim, 510, fps);
  assert.deepEqual(value, evaluateAnimation({...anim, sample_offset: 5}, 2, fps));
  assert.deepEqual(value, evaluateProperty([anim], "camera", "camera.pan", 7, fps));
  assert.deepEqual(value, [10 + wiggle(7/24, noise), -20 + wiggle(7/24, {...noise, seed: noise.seed + 1013})]);
  const scalar = {...anim, keyframes: [{...anim.keyframes[0], value: 10}]};
  assert.equal(evaluateAnimation(scalar, 7, fps), 10 + wiggle(7/24, noise));
  assert.deepEqual(evaluateAnimation({...anim, wiggle_range: [10, 20]}, 17, fps), value);
  assert.deepEqual(evaluateAnimation({...anim, wiggle_range: [10, 20]}, 20, fps), [10, -20]);
});
