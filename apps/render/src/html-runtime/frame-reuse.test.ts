import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { deriveTextParts, videoSpecSchema, type VideoSpec } from "@rookie/video-spec";
import { runFfmpeg, runFfprobe, verifyAudioWindow } from "../ffmpeg";
import { renderVideo } from "../video";
import { defaultAudioBuses } from "../video/audio-plan";
import { programClip, sha256 } from "./acceptance-fixture";
import { createCdpRenderer, pageLimit, type CdpObserver } from "./cdp-renderer";
import { compileRuntimeBundle, describeRuntimeScenes } from "./compiler";
import { frameReuse, isStaticProgramSource } from "./frame-state";

const hash = "0".repeat(64);
const frames = (length: number) => Array.from({length}, (_, i) => i);
const visual = {layout: {x: 0, y: 0, width: 128, height: 64}, opacity: 1,
  transform: {x: 0, y: 0, origin: "center", scale: 1, rotation: 0}};
const rectSource = 'export function render(){return "<div style=\\"width:100%;height:100%;background:#f15b28\\"></div>"}';
const rectAssetPath = "assets/programs/" + sha256(rectSource) + ".mjs";
const rect = {...visual, kind: "program", source: rectSource, sha256: sha256(rectSource), asset_path: rectAssetPath};
const staticPaths = new Set([rectAssetPath]);
const adj = {...visual, kind: "adjustment"};
function clip(id: string, start_frame: number, end_frame: number, object: object, extra = {}) {
  return {clip_id: id, scene_id: "s", start_frame, end_frame, source: null, animations: [], object: {...object, object_id: id}, ...extra};
}
function film(duration_frames: number, clips: unknown[], extra = {}) {
  return videoSpecSchema.parse({family: "video", format: 1, width: 128, height: 64, fps: {num: 60, den: 1},
    sample_rate: 48000, background: "#121212", duration_frames, fonts: [],
    provenance: {composition_id: "4d32b964-15c4-4698-9cd8-b44105cc4651",
      composition_version_id: "dfa47897-c356-47e9-a6fb-b0511c29e42a", content_digest: hash},
    tracks: [{track_id: "main", kind: "visual", role: "main", order: 0, clips}], ...extra});
}
const scenes = (spec: VideoSpec) => describeRuntimeScenes(spec).map(({seed, ...s}) => ({...s, scene_digest: hash}));
async function setup(t: TestContext, spec: VideoSpec) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rookie-reuse-"));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const manifest = await compileRuntimeBundle(spec, dir, {mode: "export_offline", scenes: scenes(spec),
    resolveAsset: url => url, audioBuses: defaultAudioBuses,
    runtime: {contract_version: 1, runtime_digest: hash, compiler_digest: hash, renderer_digest: hash}});
  const pages: Parameters<NonNullable<CdpObserver["page"]>>[0][] = [];
  const output: Buffer[] = [], source: number[] = [];
  const renderer = await createCdpRenderer(dir, manifest, spec, {
    frame(f, bytes) { output[f] = bytes; }, page(p) { pages.push(p); }, source(s) { source.push(s.sourceIndex); },
  });
  t.after(() => renderer.close());
  return {renderer, output, pages, source, file: path.join(dir, "film.mp4")};
}

test("static frames reset at 600, sparse PNGs are uncached, JPEG98 video retains all 600 ticks", async t => {
  const {renderer, output, pages, file} = await setup(t, film(601, [clip("block", 0, 601, rect)]));
  const png: Buffer[] = [];
  await renderer.capture(frames(601), (f, bytes) => { png[f] = bytes; });
  assert.deepEqual(pages.map(p => [p.totalFrames, p.capturedFrames, p.reusedFrames]), [[600, 1, 599], [1, 1, 0]]);
  assert.equal(png[0].readUInt32BE(), 0x89504e47);
  assert.equal(png[0], png[599]);
  assert.notEqual(png[599], png[600]);
  const sampled: number[] = [];
  await renderer.capture(frames(6), f => { sampled.push(f); }, {sample: new Set([1, 2, 5])});
  assert.deepEqual(sampled, [1, 2, 5]);
  assert.equal(pages.at(-1)!.capturedFrames, 3);
  assert.equal(pages.at(-1)!.reusedFrames, 0);
  pages.length = 0;
  await renderer.renderRange(0, 600, file);
  assert.equal(new Set(output).size, pages.length);
  assert.equal(pages.reduce((n, p) => n + p.reusedFrames, 0), 600 - pages.length);
  assert.equal(output[0].readUInt16BE(), 0xffd8);
  // JPEG quality 98 scales the standard luma quantization table to 4% (max 121 -> 5).
  const table = output[0].indexOf(Buffer.from([0xff, 0xdb]));
  assert.ok(table > 0);
  assert.equal(Math.max(...output[0].subarray(table + 5, table + 69)), 5);
  const {stdout} = await runFfprobe(["-v", "error", "-show_streams", "-of", "json", file]);
  const [v] = JSON.parse(stdout).streams;
  assert.deepEqual([v.codec_name, v.pix_fmt, v.color_space, v.color_primaries, v.color_transfer],
    ["h264", "yuv420p", "bt709", "bt709", "bt709"]);
  assert.deepEqual([v.start_pts, v.duration_ts, v.time_base, v.avg_frame_rate, v.nb_frames, v.duration],
    [0, 600, "1/60", "60/1", "600", "10.000000"]);
});

test("lossless export matches every real screenshot through matte holds, cuts, text, program and video", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rookie-media-"));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const movie = path.join(dir, "clock.mp4");
  await runFfmpeg(["-v", "error", "-f", "lavfi", "-i", "testsrc=size=128x64:rate=30", "-frames:v", "4",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-bf", "0", "-video_track_timescale", "90000", movie]);
  const font = fileURLToPath(new URL("../../../api/assets/fonts/Inter-Variable.ttf", import.meta.url));
  const digest = sha256(await readFile(font));
  const parts = deriveTextParts("One Two", "word");
  const key = (at: number, value: unknown, kind = "linear") => ({at, value, easing: {kind}});
  const matteText = {...visual, kind: "text", text: "M", parts: [], segmentation_version: "scalar-grapheme-v1",
    layout_version: "explicit-line-inline-v1", style: {font_size: 48, weight: 700, color: "#ffffff", align: "left",
      line_height: 1, background: null, font: {font_id: "inter", digest}}};
  const spec = film(30, [
    clip("fill", 0, 8, {...rect, mask: {shape: "matte", matte_clip_id: "mask", center: [.5, .5], size: [1, 1]}}),
    clip("mask", 0, 8, matteText, {parent_clip_id: "matte_parent"}),
    clip("matte_parent", 0, 8, {...rect, opacity: 0}, {animations: [{animation_id: "slide", target_object_id: "matte_parent",
      target_text_part_id: null, property: "transform.position", keyframes: [
        key(0, [0, 0]), key(2, [20, 0], "hold"), key(5, [40, 0]), key(7, [40, 0])]}]}),
    clip("title", 8, 16, {...visual, kind: "text", text: "One Two", parts, segmentation_version: "scalar-grapheme-v1",
      layout_version: "explicit-line-inline-v1", motion: {unit: "word", effect: "clip_rise", duration_frames: 3, stagger_frames: 2},
      style: {font_size: 22, weight: 700, color: "#ffffff", align: "left", line_height: 1, background: null,
        font: {font_id: "inter", digest}}}, {animations: [{animation_id: "hide", target_object_id: "title",
      target_text_part_id: parts[1].part_id, property: "opacity", keyframes: [key(0, 1, "hold"), key(7, 0)]}]}),
    programClip("draw", "export function render({root,frame}){const c=document.createElement('canvas');c.width=128;c.height=64;const g=c.getContext('2d');g.fillStyle='#fff';g.fillRect(frame,0,10,10);root.append(c);}", 16, 19, 128, 64),
    clip("camera", 19, 27, {...visual, kind: "video", fit: "cover", muted: true, gain_db: 0},
      {source: {url: movie, digest: sha256(await readFile(movie)), start_frame: 0, end_frame: 8}}),
  ], {fonts: [{font_id: "inter", family: "Inter", format: "truetype", weight: 700, url: font, digest, font_set_digest: digest}],
    scene_cuts: [{scene_id: "s", start_frame: 0}, {scene_id: "next", start_frame: 7}]});
  const {renderer, output, pages, file, source} = await setup(t, spec);
  await renderer.renderRange(0, 30, file, {frameFormat: "png"});
  assert.deepEqual(source, [0, 0, 1, 1, 2, 2, 3, 3]);
  assert.ok(!output[0].equals(output[2]), "the matte follows its invisible parent");
  const captured = frames(30).filter(f => output[f] !== output[f-1]);
  assert.deepEqual(captured, [0, 1, 2, 5, 7, 8, 9, 10, 11, 12, 13, 15, 16, 17, 18, 19, 21, 23, 25, 27]);
  assert.equal(pages[0].capturedFrames, captured.length);
  await renderer.capture(frames(30), (f, png) => {
    assert.ok(png.equals(output[f]), "frame " + f + " differs from a real PNG capture");
  }, {sample: new Set(frames(30))});
  assert.equal(pages[1].capturedFrames, 30);
});

test("particle scenes keep 120-frame windows and never reuse active WebGL frames", async t => {
  const particles = {kind: "particle_transition", from_path: "M1 1L40 1L40 40Z", to_path: "M5 5L15 5L15 30Z",
    count: 48, seed: 71, turns: 2, spread: 10, depth: 20, radius: 2, focus_z: 1, aperture: .1};
  const {renderer, pages} = await setup(t, film(122, [clip("cloud", 117, 122, adj, {primitives: {particles}})]));
  await renderer.capture(frames(122), () => {});
  assert.deepEqual(pages.map(p => [p.totalFrames, p.capturedFrames, p.webglContexts, p.contextLosses]),
    [[120, 4, 1, 0], [2, 2, 1, 0]]);
});

test("a verified still reuses frames under 48 kHz audio, PNG and JPEG exports have distinct scene keys", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rookie-clock-"));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const image = path.join(dir, "plate.png"), audio = path.join(dir, "tone.wav");
  await runFfmpeg(["-v", "error", "-f", "lavfi", "-i", "testsrc=s=128x64", "-frames:v", "1", image]);
  await runFfmpeg(["-v", "error", "-f", "lavfi", "-i", "sine=frequency=400:sample_rate=48000:duration=1", audio]);
  const inline = async (file: string, type: string) => {
    const bytes = await readFile(file);
    return {url: "data:" + type + ";base64," + bytes.toString("base64"), digest: sha256(bytes)};
  };
  const spec = film(60, [clip("photo", 0, 60, {...visual, kind: "image", fit: "cover"}, {source: await inline(image, "image/png")})]);
  spec.tracks.push({track_id: "sound", kind: "audio", order: 0, role: "music", clips: [{
    clip_id: "tone", scene_id: null, start_frame: 0, end_frame: 60, animations: [],
    source: {...await inline(audio, "audio/wav"), start_frame: 0, end_frame: 60},
    object: {kind: "audio", object_id: "tone", gain_db: -12},
  }]});
  let reused = 0;
  const options = {sceneCacheDir: path.join(dir, "scenes"), audioCacheDir: path.join(dir, "audio")};
  const jpeg = await renderVideo(spec, dir, "default", undefined, {...options, observer: {
    page(p) { reused += p.reusedFrames; },
    frame(_, bytes) { assert.equal(bytes.readUInt16BE(), 0xffd8); },
  }});
  assert.equal(reused, 60 - Math.min(2, pageLimit));
  const png = await renderVideo(spec, dir, "lossless", undefined, {...options, frameFormat: "png"});
  assert.notEqual(jpeg.sceneCache[0].scene_digest, png.sceneCache[0].scene_digest);
  assert.deepEqual(png.audioCache, {digest: jpeg.audioCache!.digest, hit: true});
  for (const {videoPath} of [jpeg, png]) assert.ok(await verifyAudioWindow(videoPath, 48000, "mux", {requireAudio: true}));
});

test("transitions include their exit frame, elapsed masks and time-varying post effects force captures", () => {
  const reuse = (spec: VideoSpec) => frames(spec.duration_frames).filter(frameReuse(spec, scenes(spec), {}, new Set(), staticPaths));
  const base = clip("a", 0, 8, rect);
  assert.deepEqual(reuse(film(8, [base, clip("b", 0, 8, rect)], {transitions: [{transition_id: "t", kind: "crossfade",
    from_clip_id: "a", to_clip_id: "b", start_frame: 2, cut_frame: 3, end_frame: 5}]})), [1, 6, 7]);
  assert.deepEqual(reuse(film(8, [base], {post_process: {grain: .2, intensity: 1}})), []);
  assert.deepEqual(reuse(film(8, [base], {post_process: {vignette: .2, intensity: 1}})), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(reuse(film(8, [clip("a", 0, 8, rect, {primitives: {mask: {kind: "iris_circle", center: [.5, .5]}}})])), []);
  const text = {...visual, kind: "text", text: "Hi", parts: [], segmentation_version: "scalar-grapheme-v1",
    layout_version: "explicit-line-inline-v1", style: {font_size: 22, weight: 700, color: "#ffffff", align: "left",
      line_height: 1, background: null, font: {font_id: "inter", digest: hash}},
    motion: {unit: "word", effect: "clip_rise", duration_frames: 10, stagger_frames: 0}};
  assert.deepEqual(reuse(film(8, [clip("title", 0, 8, text)])), []);
});

test("the page budget respects configuration, Chrome pool size, and heavy-filter limits", async t => {
  const previousLimit = process.env.ROOKIE_RENDER_PAGE_LIMIT;
  const previousPool = process.env.ROOKIE_CHROME_POOL_SIZE;
  t.after(() => {
    if (previousLimit === undefined) delete process.env.ROOKIE_RENDER_PAGE_LIMIT;
    else process.env.ROOKIE_RENDER_PAGE_LIMIT = previousLimit;
    if (previousPool === undefined) delete process.env.ROOKIE_CHROME_POOL_SIZE;
    else process.env.ROOKIE_CHROME_POOL_SIZE = previousPool;
  });
  const size = {width: 1920, height: 1080};
  const spec = film(8, [clip("a", 0, 8, rect)], size);
  const post = {...spec, post_process: {intensity: 1, bloom: .25}};
  const heavy = film(8, [clip("a", 0, 8, {...rect, visual_fx: {fisheye: .1}})], {...size, post_process: post.post_process});
  process.env.ROOKIE_CHROME_POOL_SIZE = "1";
  for (const [raw, limit] of [["1", 1], ["12", 12], ["13", 4], ["0", 4], ["1.5", 4], ["bad", 4]] as const) {
    process.env.ROOKIE_RENDER_PAGE_LIMIT = raw;
    // Read each setting at module startup, as a new worker would.
    const {adaptiveShardLimit} = await import(`./cdp-renderer.ts?pool1-limit=${raw}`) as typeof import("./cdp-renderer");
    assert.equal(adaptiveShardLimit(spec), limit);
    assert.equal(adaptiveShardLimit(post), Math.min(limit, 2));
    assert.equal(adaptiveShardLimit(heavy), 1);
  }
  process.env.ROOKIE_CHROME_POOL_SIZE = "3";
  const multiLimit = "8";
  process.env.ROOKIE_RENDER_PAGE_LIMIT = multiLimit;
  const multi = await import(`./cdp-renderer.ts?pool3-limit=${multiLimit}`) as typeof import("./cdp-renderer");
  assert.equal(multi.adaptiveShardLimit(spec), 8);
  assert.equal(multi.adaptiveShardLimit(post), 6);
  assert.equal(multi.adaptiveShardLimit(heavy), 3);
});

test("camera, spring, wiggle, ancestors and the last shutter trail guard adjacent frame reuse", async t => {
  const reuse = (spec: VideoSpec) => frames(spec.duration_frames).filter(frameReuse(spec, scenes(spec), {}, new Set(), staticPaths));
  const key = (at: number, value: unknown) => ({at, value, easing: {kind: "linear"}});
  const slide = {animation_id: "slide", target_object_id: "parent", target_text_part_id: null, property: "transform.position",
    keyframes: [{...key(0, [-42, 0]), easing: {kind: "spring", spring: {stiffness: 260, damping: 14}}}, key(6, [0, 0])]};
  const parent = clip("parent", 0, 10, {...rect, opacity: 0}, {animations: [slide]});
  const child = clip("child", 0, 10, {...rect, layout: {x: 48, y: 8, width: 32, height: 48}},
    {parent_clip_id: "parent", velocity_blur: .7});
  const linked = film(10, [child, parent], {fps: {num: 24, den: 1}});
  assert.deepEqual(reuse(linked), [8, 9]);
  const {renderer, output, file} = await setup(t, linked);
  await renderer.renderRange(0, 10, file, {frameFormat: "png"});
  assert.ok(!output[6].equals(output[7]), "first sharp frame replaces last motion blur");
  assert.equal(output[7], output[8]);
  await renderer.capture(frames(10), (i, png) => assert.ok(png.equals(output[i])), {sample: new Set(frames(10))});
  const still = clip("plate", 0, 10, rect, {velocity_blur: 0.5});
  const pan = {...slide, property: "camera.pan", target_object_id: "camera"};
  assert.deepEqual(reuse(film(10, [still], {camera: {animations: [pan]}})), [8, 9]);
  assert.deepEqual(reuse(film(10, [still], {camera: {animations: [{...pan, keyframes: [key(0, [1, 2])]}]}})), frames(10).slice(1));
  const wiggle = {frequency: 30, amplitude: 2};
  assert.deepEqual(reuse(film(10, [still], {fps: {num: 30, den: 1}, camera: {animations: [{...pan, wiggle}]}})), []);
  assert.deepEqual(reuse(film(10, [{...parent, animations: [{...slide, wiggle}]}])), []);
  // Inactive ancestors need no direct layer, yet their transform clocks still govern followers.
  const inactive = {...parent, end_frame: 1, animations: [{...slide, wiggle}]};
  const middle = clip("middle", 0, 1, rect, {parent_clip_id: "parent"});
  assert.deepEqual(reuse(film(10, [{...child, parent_clip_id: "middle"}, middle, inactive])), []);
});

test("isStaticProgramSource classifies pure HTML/SVG backdrops vs dynamic or heavy-3D programs", () => {
  const staticHtml = `export function render({ root }) {
    root.innerHTML = '<div style="width:100%;height:100%;background:#FBF8F5;background-image:radial-gradient(circle at 30% 20%, rgba(241,91,40,0.12), transparent 60%)"></div>';
  }`;
  const staticSvg = `export function render({ root, width, height }) {
    root.innerHTML = '<svg><rect width="' + width + '" height="' + height + '" fill="#FBF8F5"/></svg>';
  }`;
  assert.equal(isStaticProgramSource(staticHtml), true);
  assert.equal(isStaticProgramSource(staticSvg), true);

  for (const dynamicSource of [
    "export function render(ctx){ ctx.root.innerHTML = '<div>' + ctx.localTime + '</div>'; }",
    "export function render(ctx){ ctx.root.innerHTML = '<div>' + ctx.time + '</div>'; }",
    "export function render({root, frame}){ root.innerHTML = '<div>' + frame + '</div>'; }",
    "export function render({root, progress}){ root.innerHTML = '<div>' + progress + '</div>'; }",
    "export function render(ctx){ ctx.root.innerHTML = '<div>' + ctx.duration + '</div>'; }",
    "export function render(ctx){ ctx.root.innerHTML = '<div>' + ctx.fps + '</div>'; }",
    "export function render({root}){ const elapsed = 1; root.innerHTML = '<div>' + elapsed + '</div>'; }",
    "export function render({root}){ root.innerHTML = '<div>' + Date.now() + '</div>'; }",
    "export function render({root}){ root.innerHTML = '<div>' + performance.now() + '</div>'; }",
    "export function render({root}){ root.innerHTML = '<div>' + Math.random() + '</div>'; }",
    "export function render({root}){ requestAnimationFrame(() => {}); root.innerHTML = '<div/>'; }",
    "export function render({root}){ setInterval(() => {}, 10); root.innerHTML = '<div/>'; }",
    "export function render({root}){ setTimeout(() => {}, 10); root.innerHTML = '<div/>'; }",
    "import { easeOut } from 'motion'; export function render({root}){ root.innerHTML = '<div>' + easeOut(0.5) + '</div>'; }",
    "export function render(ctx){ void ctx.libs.motion; ctx.root.innerHTML = '<div/>'; }",
    "export function render({root}){ void THREE; root.innerHTML = '<div/>'; }",
    "export function render({root}){ root.innerHTML = '<canvas></canvas>'; }",
    "import * as d3 from 'd3'; export function render({root}){ void d3; root.innerHTML = '<div/>'; }",
    "export function render({root}){ root.innerHTML = '<style>@keyframes pulse{from{opacity:0}to{opacity:1}}</style><div style=\"animation:pulse 1s\"></div>'; }",
    "export function render({root}){ root.innerHTML = '<div style=\"transition:opacity 0.3s\"></div>'; }",
    "export function render({root}){ root.animate([], 100); root.innerHTML = '<div/>'; }",
    "export function render(ctx){ root.innerHTML = '<img src=\"' + ctx.assets.a + '\"/>'; }",
    "export function render({root}){ root.innerHTML = '<video></video>'; }",
    "export function render(ctx){ ctx.root.innerHTML = '<div>' + ctx.audio.rms() + '</div>'; }",
  ]) {
    assert.equal(isStaticProgramSource(dynamicSource), false, "expected dynamic: " + dynamicSource);
  }
});

test("static HTML ProgramObject reuses stationary frames, dynamic programs never reuse, and fades reuse once settled", async t => {
  const staticBackdrop = `export function render({ root }) {
    root.innerHTML = '<div style="width:100%;height:100%;background:#FBF8F5;background-image:radial-gradient(circle at 25% 25%, rgba(241,91,40,0.35), transparent 65%)"></div>';
  }`;
  const dynamicHtml = `export function render({ root, localTime }) {
    const x = Math.round(localTime * 120);
    root.innerHTML = '<div style="width:100%;height:100%;background:#18181b"><div style="width:16px;height:16px;background:#f15b28;transform:translateX(' + x + 'px)"></div></div>';
  }`;
  const key = (at: number, value: number) => ({ at, value, easing: { kind: "linear" } });
  const fadingStatic = {
    ...programClip("fade", staticBackdrop, 20, 30, 128, 64),
    animations: [{
      animation_id: "fade-in",
      target_object_id: "drawing-fade",
      target_text_part_id: null,
      property: "opacity",
      keyframes: [key(0, 0), key(4, 1)],
    }],
  };
  const spec = film(30, [
    programClip("still", staticBackdrop, 0, 10, 128, 64),
    programClip("moving", dynamicHtml, 10, 20, 128, 64),
    fadingStatic,
  ]);
  const { renderer, output, pages, file } = await setup(t, spec);
  await renderer.renderRange(0, 30, file, { frameFormat: "png" });
  const captured = frames(30).filter(f => output[f] !== output[f - 1]);
  assert.deepEqual(captured, [0, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]);
  assert.equal(pages[0].capturedFrames, captured.length);
  assert.equal(pages[0].reusedFrames, 30 - captured.length);
  await renderer.capture(frames(30), (f, png) => {
    assert.ok(png.equals(output[f]), "frame " + f + " differs from a real PNG capture");
  }, { sample: new Set(frames(30)) });
});
