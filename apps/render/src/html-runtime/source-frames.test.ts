import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runFfmpeg } from "../ffmpeg";
import { selectSourceFrames } from "./source-frames";

test("streamed source PTS preserves VFR holds, exact cuts, and the exclusive media end", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rookie-vfr-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const movie = path.join(dir, "clock.mkv");
  await runFfmpeg(["-v", "error", "-f", "lavfi", "-i", "testsrc=size=48x32:rate=10",
    "-frames:v", "5", "-vf", "setpts='if(lt(N,2),N,if(eq(N,2),4,if(eq(N,3),8,10)))'",
    "-fps_mode", "vfr", "-c:v", "ffv1", movie]);
  // The five decoded frames begin at 0, 100, 400, 800 and 1000 ms. The final frame lasts 100 ms.
  const ticks = [0, 8999, 9000, 9000, 35999, 36000, 71999, 72000, 90000, 98999];
  const rows = await selectSourceFrames(movie, ticks);
  assert.deepEqual(rows.map(row => row.sourceIndex), [0, 0, 1, 1, 1, 2, 2, 3, 4, 4]);
  assert.deepEqual(rows.map(row => row.pts), [0, 0, 100, 100, 100, 400, 400, 800, 1000, 1000]);
  assert.ok(rows.every(row => row.timeBase === "1/1000"));
  await assert.rejects(selectSourceFrames(movie, [99_000]), /outside the video presentation window/);
});
