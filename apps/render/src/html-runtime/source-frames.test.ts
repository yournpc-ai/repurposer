import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runFfmpeg } from "../ffmpeg";
import { videoSpecSchema } from "@rookie/video-spec";
import { frameIndexPath, prepareSourceFrames, selectSourceFrames } from "./source-frames";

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

test("offline VP9 plates retain transparent, translucent and opaque pixels", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rookie-alpha-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, "assets"));
  const source = "assets/foreground.webm";
  await runFfmpeg(["-v", "error", "-f", "lavfi", "-i",
    "nullsrc=s=48x32:r=1,format=yuva420p,geq=lum=128:cb=128:cr=128:a='if(lt(X,16),0,if(lt(X,32),128,255))'",
    "-frames:v", "1", "-c:v", "libvpx-vp9", "-lossless", "1", path.join(dir, source)]);
  const digest = createHash("sha256").update(await readFile(path.join(dir, source))).digest("hex");
  const spec = videoSpecSchema.parse({
    family: "video", format: 1, width: 48, height: 32, background: "#20cb83", sample_rate: 48000,
    duration_frames: 1, fps: { num: 1, den: 1 }, fonts: [],
    provenance: { composition_id: "4d32b964-15c4-4698-9cd8-b44105cc4651",
      composition_version_id: "dfa47897-c356-47e9-a6fb-b0511c29e42a", content_digest: digest },
    tracks: [{ track_id: "main", kind: "visual", role: "main", order: 0, clips: [{
      scene_id: "scene", clip_id: "person", start_frame: 0, end_frame: 1, animations: [],
      source: { url: source, digest, start_frame: 0, end_frame: 1 },
      object: { kind: "video", object_id: "person", fit: "contain", muted: true, gain_db: 0, opacity: 1,
        layout: { x: 0, y: 0, width: 48, height: 32 },
        transform: { x: 0, y: 0, scale: 1, rotation: 0, origin: "center" } },
    }] }],
  });
  await prepareSourceFrames(dir, spec, [{ path: source, sha256: digest }]);
  const index = JSON.parse(await readFile(path.join(dir, frameIndexPath), "utf8"));
  const plate = path.join(dir, index[0][0].asset_path);
  const { stdout } = await runFfmpeg(["-v", "error", "-i", plate, "-vf", "alphaextract", "-f", "md5", "-"]);
  const row = Buffer.concat([Buffer.alloc(16, 0), Buffer.alloc(16, 128), Buffer.alloc(16, 255)]);
  const expected = createHash("md5").update(Buffer.concat(Array(32).fill(row))).digest("hex");
  assert.equal(stdout.trim(), "MD5=" + expected);
});
