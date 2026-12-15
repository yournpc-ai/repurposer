import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { evaluateSourceTicksAtFrame } from "@rookie/video-spec";
import { mediaBinaries, runFfmpeg, runFfprobe, verifyAudioWindow } from "../ffmpeg";
import { captureFrames, prepareHtmlBundle, renderVideo } from "../video";
import { createPage, launchChrome } from "./cdp";
import { adaptiveShardLimit, createCdpRenderer, pageLimit, type CdpObserver } from "./cdp-renderer";
import { minuteFixture, orbitDiagram, sha256 } from "./acceptance-fixture";

test("a sampled preview leaves a page for frame requests without reducing export throughput", () => {
  const spec = { width: 1920, height: 1080, tracks: [] } as unknown as Parameters<typeof adaptiveShardLimit>[0];
  assert.equal(adaptiveShardLimit(spec, {}), pageLimit);
  assert.equal(adaptiveShardLimit(spec, { frameStep: 3, scale: 0.5 }), Math.max(1, pageLimit - 1));
  assert.equal(adaptiveShardLimit(spec, { frameStep: 1 }), Math.max(1, pageLimit - 1));
});

const exec = promisify(execFile);
// Fixed before rendering. Include the film boundaries, the ramp's hold, typography,
// each procedural backend, the transition and a change in the WebGL scene's state.
const shuffle = [901, 0, 720, 1799, 163, 337, 1320, 846, 119, 475, 120, 717,
  1002, 206, 641, 1552, 879, 1108, 1214, 1781];
const selected = new Set(shuffle);
type SourceProof = Parameters<NonNullable<CdpObserver["source"]>>[0];
type PageReport = Parameters<NonNullable<CdpObserver["page"]>>[0];

async function rgb(file: string, crop?: string) {
  const { ffmpeg } = await mediaBinaries();
  const { stdout } = await exec(ffmpeg, ["-nostdin", "-v", "error", "-i", file, "-frames:v", "1",
    ...(crop ? ["-vf", crop] : []), "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"],
  { encoding: "buffer", maxBuffer: 8 * 1024 * 1024 });
  return stdout;
}

async function packetHashes(file: string, stream: string) {
  const { stdout } = await runFfprobe(["-v", "error", "-select_streams", stream, "-show_packets",
    "-show_data_hash", "sha256", "-show_entries", "packet=data_hash", "-of", "json", file]);
  return (JSON.parse(stdout).packets as { data_hash: string }[]).map(p => p.data_hash);
}

test("production CDP: 60s cold and one 120-frame edit, source PTS, cold-seek pixels and packet copy",
  { timeout: 1_200_000 }, async t => {
    const root = process.env.ROOKIE_ACCEPTANCE_DIR ?? os.tmpdir();
    await mkdir(root, { recursive: true });
    const dir = await mkdtemp(path.join(root, "kernel-"));
    if (!process.env.ROOKIE_ACCEPTANCE_DIR) t.after(() => rm(dir, { recursive: true, force: true }));
    const previousPlateCache = process.env.ROOKIE_SOURCE_FRAME_CACHE;
    process.env.ROOKIE_SOURCE_FRAME_CACHE = path.join(dir, "source-frames");
    t.after(() => {
      if (previousPlateCache === undefined) delete process.env.ROOKIE_SOURCE_FRAME_CACHE;
      else process.env.ROOKIE_SOURCE_FRAME_CACHE = previousPlateCache;
    });
    const { spec, filmPath, close, origin, exposePlate } = await minuteFixture(dir);
    t.after(close);
    const sceneCacheDir = path.join(dir, "scenes"), audioCacheDir = path.join(dir, "audio");
    const sample = (kind: string, frame: number) => path.join(dir, kind + "-" + frame + ".png");
    const sources: SourceProof[] = [], coldPages: PageReport[] = [], hotPages: PageReport[] = [];
    const counted = new Set<number>();
    const reviewStart = performance.now();
    const reviewTimes = [0, 163, 337, 720, 1320, 1799];
    const review = await captureFrames(spec, reviewTimes);
    const reviewSeconds = (performance.now() - reviewStart) / 1000;
    assert.deepEqual(review.frames.map(frame => frame.frame), reviewTimes);
    const coldStart = performance.now();
    const cold = await renderVideo(spec, dir, "cold", undefined, { sceneCacheDir, audioCacheDir, frameFormat: "png", observer: {
      frame: async (frame, bytes) => {
        assert.ok(!counted.has(frame)); counted.add(frame);
        if (selected.has(frame)) await writeFile(sample("cold", frame), bytes);
      },
      source: s => sources.push(s), page: p => coldPages.push(p),
    } });
    const coldSeconds = (performance.now() - coldStart) / 1000;
    console.log("COLD", JSON.stringify({ seconds: coldSeconds, frames: counted.size, scenes: cold.sceneCache, audio: cold.audioCache }));
    t.diagnostic(`Same 60 s / 1080p composition: six-frame review ${reviewSeconds.toFixed(2)} s, full MP4 ${coldSeconds.toFixed(2)} s (${(coldSeconds/reviewSeconds).toFixed(1)}x)`);
    assert.equal(cold.engine, "html"); assert.equal(counted.size, 1800);
    assert.equal(cold.sceneCache.length, 15); assert.ok(cold.sceneCache.every(s => !s.hit));
    assert.equal(cold.audioCache?.hit, false);
    assert.equal(coldPages.reduce((n, p) => n + p.contextLosses, 0), 0);

    const edit = structuredClone(spec);
    edit.tracks.find(t => t.track_id === "graphics")!.clips[0] = orbitDiagram("s6", "#10ff17");
    edit.provenance.composition_version_id = "1d80bf69-f473-4056-9aee-6ae27c088259";
    edit.provenance.content_digest = sha256("camera-studies-v2");
    const hotStart = performance.now();
    const hot = await renderVideo(edit, dir, "hot", undefined, { sceneCacheDir, audioCacheDir, frameFormat: "png",
      observer: { page: p => hotPages.push(p) } });
    const hotSeconds = (performance.now() - hotStart) / 1000;
    console.log("HOT", JSON.stringify({ seconds: hotSeconds, pages: hotPages, scenes: hot.sceneCache, audio: hot.audioCache }));
    assert.deepEqual(hot.sceneCache.filter(s => !s.hit).map(s => s.scene_id), ["s6"]);
    // Heavy clips use fewer pages. The changed interval must still be covered exactly once.
    assert.equal(hotPages.length, Math.min(4, adaptiveShardLimit(edit, {})));
    const rendered = hotPages.flatMap(p => Array.from({ length: p.frames }, (_, i) => p.startFrame + i));
    assert.deepEqual(rendered.sort((a, b) => a - b), Array.from({ length: 120 }, (_, i) => 720 + i));
    assert.deepEqual(hot.audioCache, { digest: cold.audioCache!.digest, hit: true });
    for (const result of [cold, hot])
      assert.equal(await verifyAudioWindow(result.videoPath, 2_880_000, "mux", { requireAudio: true }), true);

    const bundle = path.join(dir, "bundle");
    const { staged, manifest } = await prepareHtmlBundle(spec, bundle, { mode: "export_offline" });
    assert.equal(manifest.scenes.find(s => s.scene_id === "s7")?.heavy_3d, true);
    const html = await readFile(path.join(bundle, manifest.entry), "utf8");
    assert.doesNotMatch(html, /data:(?:font|image|video|audio)\/[^;,]+;base64,[A-Za-z0-9+/=]{256}/i);
    assert.doesNotMatch(html, /[A-Za-z0-9+/=]{32768}/);
    assert.ok(manifest.assets.some(a => a.path.endsWith(".ttf")));
    assert.ok(manifest.assets.some(a => a.path.endsWith(".mp4")));
    assert.ok(manifest.assets.some(a => a.path.endsWith(".wav")));

    const single: PageReport[] = [];
    const baseline = await createCdpRenderer(bundle, manifest, staged, { page: p => single.push(p) });
    try {
      await baseline.capture(Array.from({ length: 1800 }, (_, i) => i), (frame, bytes) =>
        writeFile(sample("sequence", frame), bytes), { sample: selected, singlePage: true });
    } finally { await baseline.close(); }
    assert.equal(single.length, 1); assert.equal(single[0].frames, 1800); assert.equal(single[0].contextLosses, 0);
    assert.equal(single[0].webglContexts, 1, "all WebGL programs and particle layers share one context");
    const replay = await createCdpRenderer(bundle, manifest, staged);
    try {
      await replay.capture(shuffle, (frame, bytes) => writeFile(sample("visit", frame), bytes));
    } finally { await replay.close(); }
    const pixels = [];
    for (const frame of shuffle) {
      const [reference, parallel, visit] = await Promise.all(["sequence", "cold", "visit"].map(k => rgb(sample(k, frame))));
      assert.equal(reference.length, 1920 * 1080 * 3);
      let error = 0;
      for (let i = 0; i < reference.length; i++) error += Math.abs(reference[i] - visit[i]);
      const mae = error / reference.length;
      pixels.push({ frame, mae, rgbSha256: sha256(reference) });
      console.log("SEEK", frame, "RGB8", sha256(reference), "MAE", mae);
      assert.equal(mae, 0); assert.ok(reference.equals(parallel), "parallel shard mismatch at frame " + frame);
    }
    assert.ok(new Set(pixels.map(p => p.rgbSha256)).size >= 18, "sampled frames must show distinct pictures");

    // Compare the independently decoded source stream to the exact PNG bytes injected.
    const { stdout: clockJson } = await runFfprobe(["-v", "error", "-select_streams", "v:0", "-show_frames", "-show_entries",
      "stream=time_base:frame=best_effort_timestamp", "-of", "json", filmPath]);
    const clock = JSON.parse(clockJson) as { streams: { time_base: string }[]; frames: { best_effort_timestamp: number }[] };
    const [num,den] = clock.streams[0].time_base.split("/").map(BigInt);
    const { stdout: checksums } = await runFfmpeg(["-v", "error", "-i", filmPath, "-an", "-vf", "format=rgb24",
      "-fps_mode", "passthrough", "-f", "framehash", "-hash", "sha256", "-"]);
    const hashes = checksums.trim().split("\n").filter(l => !l.startsWith("#")).map(l => l.split(",").at(-1)!.trim());
    const decoded = new Map<string, string>();
    const camera = spec.tracks.flatMap(track => track.clips).find(c => c.clip_id === "camera")!;
    assert.equal(sources.length, 120);
    for (const proof of sources.sort((a,b) => a.frame-b.frame)) {
      const ticks = evaluateSourceTicksAtFrame({ fps: spec.fps, source_start_ticks: 18000,
        source_time_curve: camera.source_time_curve }, proof.frame - camera.start_frame);
      const index = clock.frames.reduce((ordinal, p, i) =>
        BigInt(p.best_effort_timestamp - clock.frames[0].best_effort_timestamp) * num * 90000n <= BigInt(ticks) * den ? i : ordinal, 0);
      assert.equal(proof.sourceIndex, index); assert.equal(proof.pts, clock.frames[index].best_effort_timestamp);
      assert.equal(proof.targetTicks, ticks); assert.equal(proof.timeBase, clock.streams[0].time_base);
      if (!decoded.has(proof.sha256))
        decoded.set(proof.sha256, sha256(await rgb(path.join(bundle, "assets/frames", proof.sha256 + ".png"))));
      assert.equal(decoded.get(proof.sha256), hashes[index]);

    }
    // Chrome color-manages tagged stills. Compare visible pixels to the same verified
    // source in a plain <img>, with the same browser profile and no composition runtime.
    const referenceChrome = await launchChrome(path.join(dir, "reference-profile"));
    try {
      const page = await createPage(referenceChrome.endpoint, origin + "/reference", 960, 540, "");
      try {
        for (const proof of sources.filter(s => selected.has(s.frame))) {
          const bytes = await readFile(path.join(bundle, "assets/frames", proof.sha256 + ".png"));
          await page.evaluate("plate.src=" + JSON.stringify(exposePlate(bytes)) + ";plate.decode()");
          const referenceFile = sample("camera-reference", proof.frame);
          await writeFile(referenceFile, await page.screenshot());
          const [expected, actual] = await Promise.all([rgb(referenceFile), rgb(sample("cold", proof.frame), "crop=960:540:144:128")]);
          assert.ok(actual.equals(expected), "displayed source frame at " + proof.frame);
        }
      } finally { await page.close(); }
    } finally { await referenceChrome.close(); }
    const details = { coldSeconds, hotSeconds, coldPages, hotPages, single, pixels, sources,
      distinctSourceFrames: decoded.size, htmlBytes: Buffer.byteLength(html), cold, hot };
    await writeFile(path.join(dir, "measurements.json"), JSON.stringify(details, null, 2));
    console.log("SOURCE", sources.length, "confirmed, unique", decoded.size, "offset=0; context losses", single[0].contextLosses);
    const cachedAudio = path.join(audioCacheDir, hot.audioCache!.digest, "audio.m4a");
    const [audio, muxAudio, muxVideo, coldVideo] = await Promise.all([
      packetHashes(cachedAudio, "a:0"), packetHashes(hot.videoPath, "a:0"),
      packetHashes(hot.videoPath, "v:0"), packetHashes(cold.videoPath, "v:0")]);
    assert.deepEqual(muxAudio, audio);
    const fragments = [];
    for (const s of hot.sceneCache) fragments.push(...await packetHashes(path.join(sceneCacheDir, s.scene_digest + ".mp4"), "v:0"));
    assert.deepEqual(muxVideo, fragments); assert.equal(muxVideo.length, 1800);
    assert.deepEqual(coldVideo.slice(0,720), muxVideo.slice(0,720));
    assert.deepEqual(coldVideo.slice(840), muxVideo.slice(840));
    assert.ok(muxVideo.slice(720,840).some((v,i) => v !== coldVideo[720+i]), "edited pixels must change the bitstream");
    for (const result of [cold, hot]) {
      const { stdout } = await runFfprobe(["-v", "error", "-show_streams", "-show_format", "-of", "json", result.videoPath]);
      const probe = JSON.parse(stdout), [v, a] = probe.streams;
      assert.deepEqual([v.codec_name,v.width,v.height,v.nb_frames,v.avg_frame_rate], ["h264",1920,1080,"1800","30/1"]);
      assert.deepEqual([a.codec_name,a.start_pts,a.duration_ts,a.sample_rate], ["aac",0,2880000,"48000"]);
      await writeFile(result.videoPath + ".ffprobe.json", stdout);
      console.log("FFPROBE", stdout);
    }
    console.log("EVIDENCE", dir, "copied AAC packets", audio.length, "copied H.264 packets", fragments.length,
      "HTML bytes", Buffer.byteLength(html), "hot target <=8s", hotSeconds <= 8);
    if (process.env.ROOKIE_HOT_MAX_SECONDS)
      assert.ok(hotSeconds <= Number(process.env.ROOKIE_HOT_MAX_SECONDS), "end-to-end hot edit took " + hotSeconds + " seconds");
  });
