import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { htmlScenePlan } from "../html-runtime/prepare";
import test from "node:test";
import type { VideoClip, VideoSpec } from "@rookie/video-spec";
import { runFfmpeg, runFfprobe } from "../ffmpeg";
import { expandTransitionCacheRanges, renderCachedScenes } from "./scene-cache";

const block = (id: string, start: number, end: number): VideoClip => ({
  scene_id: id, clip_id: id, start_frame: start, end_frame: end, source: null, animations: [],
  object: { kind: "program", object_id: id, source: 'export function render(){return "<div style=\\"width:100%;height:100%;background:#00ff00\\"></div>"}',
    sha256: "b".repeat(64), layout: { x: 0, y: 0, width: 64, height: 64 }, opacity: 1,
    transform: { x: 0, y: 0, scale: 1, rotation: 0, origin: "center" } },
});
const template: VideoSpec = {
  family: "video", format: 1, width: 64, height: 64, background: "#222222", sample_rate: 48000,
  fps: { num: 30000, den: 1001 }, duration_frames: 29, fonts: [],
  tracks: [{ track_id: "main", kind: "visual", role: "main", order: 1,
    clips: [block("intro", 0, 4), block("detail", 4, 16), block("ending", 16, 29)] }],
  provenance: { composition_id: "comp", composition_version_id: "rev", content_digest: "a".repeat(64) },
};

test("cached scenes depend on the camera and on parents outside the scene window", async () => {
  const spec = structuredClone(template);
  const [parent, middle, child] = spec.tracks[0].clips;
  child.parent_clip_id = middle.clip_id;
  middle.parent_clip_id = parent.clip_id;
  const digest = async () => (await htmlScenePlan(spec)).scenes.at(-1)!.scene_digest;
  const original = await digest();
  assert.ok(parent.object.kind === "program");
  parent.object.transform.rotate_x = 14;
  const tilted = await digest();
  assert.notEqual(original, tilted);
  spec.camera = {perspective: 1200, animations: [{
    animation_id: "zoom", property: "camera.zoom", target_object_id: "camera", target_text_part_id: null,
    keyframes: [{at: 0, value: 1.8, easing: {kind: "linear"}}],
  }]};
  assert.notEqual(tilted, await digest());
});

test("scene cache reuses untouched MP4s, invalidates transition neighbors and copies exact NTSC packet PTS", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rookie-scene-cache-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const out = path.join(dir, "out.mp4"), cache = path.join(dir, "cache");
  const spec = structuredClone(template);
  const source = { url: "https://example.test/first?sig=one", digest: "3".repeat(64) };
  spec.tracks[0].clips[0].source = source;
  const calls: number[][] = [];
  async function render(start: number, end: number, file: string) {
    calls.push([start, end]);
    await runFfmpeg(["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=64x64:rate=29.97",
      "-frames:v", String(end - start), "-c:v", "mpeg4", "-bf", "2", file]);
  }
  const assemble = async () => renderCachedScenes(spec, out, render, cache, (await htmlScenePlan(spec)).scenes);
  const rendered = () => calls.splice(0).sort((a, b) => a[0] - b[0]);
  await assemble();
  assert.deepEqual(rendered(), [[0, 4], [4, 16], [16, 29]]);
  source.url += "changed";
  spec.provenance.composition_version_id = "new-version";
  spec.tracks.push({ track_id: "dialogue", kind: "audio", role: "dialogue", order: 2, clips: [] });
  await assemble();
  assert.deepEqual(rendered(), []);
  const middle = spec.tracks[0].clips[1];
  assert.ok(middle.object.kind === "program");
  middle.object.source = 'export function render(){return "<div style=\\"width:100%;height:100%;background:#ffffff\\"></div>"}';
  await assemble();
  assert.deepEqual(rendered(), [[4, 16]]);
  spec.transitions = [{ kind: "crossfade", transition_id: "cut", start_frame: 13, cut_frame: 16, end_frame: 19,
    from_clip_id: "detail", to_clip_id: "ending" }];
  await assemble();
  assert.deepEqual(rendered(), [[4, 16], [16, 29]]);
  middle.object.source = 'export function render(){return "<div style=\\"width:100%;height:100%;background:#eeeeee\\"></div>"}';
  await assemble();
  assert.deepEqual(rendered(), [[4, 16], [16, 29]]);
  const overlay = block("overlay", 0, 4);
  overlay.scene_id = null;
  spec.tracks.push({ track_id: "overlay", kind: "visual", role: "overlay", order: 0, clips: [overlay] });
  await assemble(); assert.deepEqual(rendered(), [[0, 4]]);
  spec.tracks.at(-1)!.order = 10;
  await assemble(); assert.deepEqual(rendered(), [[0, 4]]);
  const { stdout } = await runFfprobe(["-v", "error", "-show_entries", "stream=codec_type,time_base,start_pts,duration_ts,nb_frames:packet=pts",
    "-of", "json", out]);
  const { streams, packets } = JSON.parse(stdout);
  assert.deepEqual(streams, [{ codec_type: "video", time_base: "1/30000", start_pts: 0, duration_ts: 29029, nb_frames: "29" }]);
  assert.deepEqual(packets.map((p: { pts: number }) => p.pts).sort((a: number, b: number) => a - b),
    Array.from({ length: 29 }, (_, i) => i * 1001));
  t.diagnostic("29 frames, start_pts=0, duration_ts=29029, time_base=1/30000; all 29 presentation timestamps verified");
});

test("a failed single-scene generation can retry and a later assembly cannot consume its cache entry", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rookie-single-scene-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const spec = structuredClone(template);
  spec.tracks[0].clips = []; spec.fps = { num: 30, den: 1 }; spec.duration_frames = 2;
  const cache = path.join(dir, "cache");
  await assert.rejects(renderCachedScenes(spec, path.join(dir, "fail.mp4"), async (_, __, f) => {
    await fs.writeFile(f, "incomplete"); throw new Error("interrupted scene");
  }, cache, (await htmlScenePlan(spec)).scenes), /interrupted scene/);
  assert.deepEqual(await fs.readdir(cache), []);
  let renders = 0;
  const render = async (_: number, __: number, f: string) => {
    renders++;
    await runFfmpeg(["-v", "error", "-f", "lavfi", "-i", "color=s=64x64:r=30", "-frames:v", "2", "-c:v", "mpeg4", f]);
  };
  await Promise.all(["first", "concurrent"].map(async n => renderCachedScenes(spec, path.join(dir, n + ".mp4"), render, cache, (await htmlScenePlan(spec)).scenes)));
  await renderCachedScenes(spec, path.join(dir, "again.mp4"), render, cache, (await htmlScenePlan(spec)).scenes);
  assert.equal(renders, 1);
  assert.equal((await fs.readdir(cache)).filter(p => p.endsWith(".mp4")).length, 1);
});

test("scene cache invalidates only scenes whose subtitle cues or active subtitle style changed", async () => {
  const spec = structuredClone(template);
  spec.fps = { num: 10, den: 1 };
  spec.duration_frames = 30;
  spec.tracks[0].clips = [block("s1", 0, 10), block("s2", 10, 20), block("s3", 20, 30)];
  spec.subtitles = {
    render_mode: "builtin",
    style: {
      preset: "glass",
      font_size: 40,
      font: { font_id: "noto-sans-sc", digest: "f".repeat(64) },
      position: "bottom",
      y_offset_px: 0,
      color: "#FFFFFF",
      highlight_color: "#FACC15",
      karaoke: false,
      weight: 600,
      line_height: 1.22,
      letter_spacing: 0,
      text_transform: "none",
      secondary_line_scale: 0.78,
      secondary_line_opacity: 0.88,
      background: "#10141C",
      background_mode: "box",
      background_opacity: 0.8,
      background_padding: [26, 12],
      background_radius: 16,
      border: null,
      strokes: [],
      shadows: [],
    },
    cues: [
      { cue_id: "c1", start_s: 0.2, end_s: 0.9, text: "First scene line" },
      { cue_id: "c2", start_s: 1.2, end_s: 1.9, text: "Second scene line" },
    ],
  };

  const digests = async () => (await htmlScenePlan(spec)).scenes.map(s => s.scene_digest);
  const base = await digests();

  // Edit cue in scene 2 only -> only scene 2 digest changes; scene 1 & scene 3 stay cached
  spec.subtitles.cues[1].text = "Second scene edited";
  const afterCueEdit = await digests();
  assert.equal(afterCueEdit[0], base[0]);
  assert.notEqual(afterCueEdit[1], base[1]);
  assert.equal(afterCueEdit[2], base[2]);

  // Edit subtitle style -> scenes with cues (s1, s2) invalidate; cueless scene 3 stays cached
  spec.subtitles.style.background_opacity = 0.6;
  const afterStyleEdit = await digests();
  assert.notEqual(afterStyleEdit[0], afterCueEdit[0]);
  assert.notEqual(afterStyleEdit[1], afterCueEdit[1]);
  assert.equal(afterStyleEdit[2], afterCueEdit[2]);
});

test("extending a trailing scene does not invalidate earlier scene digests unless they read global duration", async () => {
  const spec = structuredClone(template);
  spec.fps = { num: 10, den: 1 };
  spec.duration_frames = 30;
  spec.tracks[0].clips = [block("s1", 0, 10), block("s2", 10, 20), block("s3", 20, 30)];

  const before = (await htmlScenePlan(spec)).scenes.map(s => s.scene_digest);

  // Extend trailing scene s3 from 30 -> 45 frames; s1 & s2 must stay cached!
  spec.duration_frames = 45;
  spec.tracks[0].clips[2].end_frame = 45;
  const afterExtend = (await htmlScenePlan(spec)).scenes.map(s => s.scene_digest);
  assert.equal(afterExtend[0], before[0]);
  assert.equal(afterExtend[1], before[1]);
  assert.notEqual(afterExtend[2], before[2]);

  // If s1 explicitly reads global `progress`, changing total duration DOES invalidate s1.
  const s1Obj = spec.tracks[0].clips[0].object;
  assert.ok(s1Obj.kind === "program");
  s1Obj.source = 'export function render(ctx){return `<div style="opacity:${ctx.progress}"></div>`}';
  const withGlobalProgressBefore = (await htmlScenePlan(spec)).scenes[0].scene_digest;
  spec.duration_frames = 55;
  spec.tracks[0].clips[2].end_frame = 55;
  const withGlobalProgressAfter = (await htmlScenePlan(spec)).scenes[0].scene_digest;
  assert.notEqual(withGlobalProgressAfter, withGlobalProgressBefore);
});

test("expandTransitionCacheRanges isolates transition overlap so untouched neighbor body stays cached", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rookie-scene-split-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const out = path.join(dir, "out.mp4");
  const cache = path.join(dir, "cache");
  const spec = structuredClone(template);
  spec.transitions = [{
    kind: "crossfade", transition_id: "cut", start_frame: 13, cut_frame: 16, end_frame: 19,
    from_clip_id: "detail", to_clip_id: "ending",
  }];
  const calls: number[][] = [];
  async function render(start: number, end: number, file: string) {
    calls.push([start, end]);
    await runFfmpeg(["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=64x64:rate=29.97",
      "-frames:v", String(end - start), "-c:v", "mpeg4", "-bf", "2", file]);
  }
  const assemble = async () => {
    const plan = await htmlScenePlan(spec);
    const ranges = await expandTransitionCacheRanges(spec, plan.scenes, plan.runtime);
    return renderCachedScenes(spec, out, render, cache, ranges);
  };
  await assemble();
  assert.deepEqual(calls.splice(0).sort((a, b) => a[0] - b[0]), [[0, 4], [4, 13], [13, 16], [16, 19], [19, 29]]);

  // Editing `detail` must NOT re-render `ending`'s untouched [19, 29) body (only the 3-frame [16, 19) overlap)
  const middle = spec.tracks[0].clips[1];
  assert.ok(middle.object.kind === "program");
  middle.object.source = 'export function render(){return "<div style=\\"width:100%;height:100%;background:#eeeeee\\"></div>"}';
  await assemble();
  assert.deepEqual(calls.splice(0).sort((a, b) => a[0] - b[0]), [[4, 13], [13, 16], [16, 19]]);
});
