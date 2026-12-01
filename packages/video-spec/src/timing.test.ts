import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { SourceTimeCurve } from "./schema";
import { evaluateSourceTicksAtFrame, secondsToTicks, ticksToFrames, ticksToSeconds } from "./timing";

const fixture = JSON.parse(
  readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "../fixtures/timing_golden.json"),
    "utf8",
  ),
);

test("ticks_to_frames golden law (exact round-half-up, rational fps)", () => {
  for (const c of fixture.ticks_to_frames) {
    assert.equal(
      ticksToFrames(c.ticks, c.rate, c.fps_num, c.fps_den),
      c.frames,
      `ticks=${c.ticks} rate=${c.rate} fps=${c.fps_num}/${c.fps_den}`,
    );
  }
});

test("seconds_to_ticks golden law", () => {
  for (const c of fixture.seconds_to_ticks) {
    assert.equal(secondsToTicks(c.seconds, c.rate), c.ticks, `seconds=${c.seconds}`);
  }
});

test("negative ticks are rejected, never silently clamped", () => {
  assert.throws(() => ticksToFrames(-1, 90000, 30));
  assert.throws(() => secondsToTicks(-0.5, 90000));
});

test("ticksToSeconds is display-only inverse", () => {
  assert.equal(ticksToSeconds(45000, 90000), 0.5);
});

test("source clock has no preroll: clip-local zero equals the trim-in including at rational fps", () => {
  const mapping = { fps: { num: 30000, den: 1001 }, source_start_ticks: 27_000, playback_rate: 0.5 };
  assert.equal(evaluateSourceTicksAtFrame(mapping, 0), 27_000);
  assert.equal(evaluateSourceTicksAtFrame(mapping, 1), 28_502);
  assert.equal(evaluateSourceTicksAtFrame(mapping, 4), 33_006);
  assert.throws(() => evaluateSourceTicksAtFrame(mapping, -1));
});

test("speed ramps use outgoing easing and hit every knot and hold in random access order", () => {
  for (const easing of ["linear", "ease_in", "ease_out", "ease_in_out", [0, 0, 1, 1]] as const) {
    const source_time_curve: SourceTimeCurve = [
      { out_frame: 0, source_ticks: 9000, easing: typeof easing === "string" ? easing : [...easing] },
      { out_frame: 30, source_ticks: 99000 }, { out_frame: 45, source_ticks: 99000 },
    ];
    const mapping = { fps: { num: 30, den: 1 }, source_start_ticks: 9000, source_time_curve };
    const evaluate = (f: number) => evaluateSourceTicksAtFrame(mapping, f);
    const ticks = Array.from({ length: 46 }, (_, i) => evaluate(i));
    for (let i = 1; i < ticks.length; i++) assert.ok(ticks[i] >= ticks[i - 1]);
    for (const frame of [45, 0, 42, 30, 22, 0]) assert.equal(evaluate(frame), ticks[frame]);
    assert.equal(ticks[0], 9000);
    for (let i = 30; i <= 45; i++) assert.equal(ticks[i], 99000);
    if (easing === "ease_in") assert.ok(ticks[15] < 54000);
    else if (easing === "ease_out") assert.ok(ticks[15] > 54000);
    else assert.equal(ticks[15], 54000);
    if (easing === "ease_in_out") assert.ok(ticks[5] < 24000 && ticks[25] > 84000);
    assert.throws(() => evaluate(46), /exceeds/);
  }
});
