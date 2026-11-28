import assert from "node:assert/strict";
import test from "node:test";

import { assertDynamicComponentFrames, componentSampleFrames } from "./dynamics";
import { ComponentPolicyError } from "./policy";

test("static TSX output is rejected from bounded real-frame samples", () => {
  const staticPixels = Buffer.from("same rendered AbsoluteFill pixels");
  assert.throws(
    () => assertDynamicComponentFrames([
      { frame: 0, png: staticPixels },
      { frame: 30, png: staticPixels },
      { frame: 59, png: staticPixels },
    ]),
    ComponentPolicyError,
  );
});

test("one changed sampled frame proves bounded dynamic output without source scans", () => {
  assert.doesNotThrow(() => assertDynamicComponentFrames([
    { frame: 0, png: Buffer.from("first") },
    { frame: 30, png: Buffer.from("changed") },
    { frame: 59, png: Buffer.from("first") },
  ]));
});

test("a quarter-frame pulse between identical black opening, midpoint and ending is motion", () => {
  const frames = componentSampleFrames(60);
  assert.deepEqual(frames, [0, 15, 30, 59]);
  assert.deepEqual(componentSampleFrames(2), [0, 1]);
  assert.doesNotThrow(() => assertDynamicComponentFrames(frames.map(frame => ({
    frame, png: Buffer.from(frame === 15 ? "pulse" : "black"),
  }))));
});
