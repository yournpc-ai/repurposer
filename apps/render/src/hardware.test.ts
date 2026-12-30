import assert from "node:assert/strict";
import test from "node:test";
import { computeChromePoolSize, computePageLimit, detectHardware, summarizeHardware } from "./hardware";

test("computeChromePoolSize and computePageLimit scale from host resources and honor env overrides", () => {
  assert.equal(computeChromePoolSize(4, 8, undefined), 1);
  assert.equal(computeChromePoolSize(8, 16, undefined), 1);
  assert.equal(computeChromePoolSize(12, 24, undefined), 2);
  assert.equal(computeChromePoolSize(16, 32, undefined), 3);
  assert.equal(computeChromePoolSize(4, 8, "4"), 4);
  assert.equal(computeChromePoolSize(16, 32, "99"), 3);

  assert.equal(computePageLimit(1, 8, 16, undefined), 3);
  assert.equal(computePageLimit(2, 12, 24, undefined), 5);
  assert.equal(computePageLimit(3, 16, 32, undefined), 8);
  assert.equal(computePageLimit(2, 12, 24, "10"), 10);
});

test("detectHardware probes a live H.264 encoder and produces a serializable summary", async () => {
  const hw = await detectHardware();
  assert.ok(hw.cpuCount >= 1);
  assert.ok(hw.memoryGb > 0);
  assert.ok(hw.availableEncoders.includes(hw.videoEncoder.id));
  assert.ok(hw.videoEncoder.outputArgs().includes(hw.videoEncoder.id));
  const summary = summarizeHardware(hw);
  assert.equal(summary.video_encoder, hw.videoEncoder.id);
  assert.equal(summary.hw_accelerated, hw.videoEncoder.hwAccelerated);
  assert.equal(summary.chrome_pool_size, hw.chromePoolSize);
  assert.equal(summary.page_limit, hw.pageLimit);
});
