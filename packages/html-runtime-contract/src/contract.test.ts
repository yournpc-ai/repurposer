import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ticksToFrames } from "../../video-spec/src/timing";
import { assertRuntimeMessageMatchesVersion, audioBusGroupSchema, audioDigestInputSchema, buildRuntimeCsp, computeAudioDigest, computeSceneDigest,
  hitResultSchema, hostToIframeMessageSchema, iframeToHostMessageSchema, runtimeManifestSchema, sceneDigestInputSchema,
  type AudioDigestInput, type AudioEvent, type SceneDigestInput } from "./index";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const manifest = runtimeManifestSchema.parse(JSON.parse(read("../fixture/manifest.json")));
const html = read("../fixture/index.html");
const chrome = JSON.parse(read("../../../docs/experiments/mg-render/boundary/evidence/manifest.json")).binary_sha256.chromium;
function sceneInput(i: number): SceneDigestInput {
  const { scene_digest, ...scene } = manifest.scenes[i];
  const markup = html.match(new RegExp('<section data-scene-id="' + scene.scene_id + '".*?</section>'))![0];
  const attr = (name: string) => markup.match(new RegExp('data-' + name + '="([^"]+)"'))![1];
  return {
    runtime: { contract_version: 1, compiler_digest: sha("rookie-fixture-v1"),
      runtime_digest: manifest.provenance.runtime_digest, renderer_digest: chrome },
    output: manifest.output, scene: { ...scene, seed: 0 }, visuals: [{ clip_id: attr("clip-id"),
      object_id: attr("object-id"), object_kind: attr("object-kind"), properties: { markup } }],
    assets: manifest.assets.filter(a => i === 1 && a.path === "motion.js"), transitions: [], global_visual_windows: [],
  };
}
test("fixture entry, runtime, upstream content and both visual cache keys verify from bytes", async () => {
  for (const a of manifest.assets) assert.equal(sha(read("../fixture/" + a.path)), a.sha256);
  assert.equal(sha(html.match(/<style>([\s\S]+?)<\/style>/)![1] + html.match(/<script type="module">([\s\S]+?)<\/script>/)![1]),
    manifest.provenance.runtime_digest);
  assert.equal(sha(html.split("<main>")[1].split('<script type="module">')[0] + manifest.assets.find(a => a.path === "motion.js")!.sha256), manifest.provenance.content_digest);
  for (const [i, scene] of manifest.scenes.entries()) assert.equal(await computeSceneDigest(sceneInput(i)), scene.scene_digest);
});

test("frame boundaries use video-spec tick quantization, including half frames and NTSC", () => {
  const golden = JSON.parse(read("../../video-spec/fixtures/timing_golden.json"));
  for (const g of golden.ticks_to_frames) {
    const output = { ...manifest.output, timebase: g.rate, fps: { num: g.fps_num, den: g.fps_den } };
    const frame = ticksToFrames(g.ticks, output.timebase, output.fps.num, output.fps.den);
    assert.equal(frame, g.frames);
    const normalized = sceneDigestInputSchema.parse({ ...sceneInput(0), output, scene: { ...sceneInput(0).scene,
      start_frame: frame, end_frame: frame + 1 } });
    assert.equal(normalized.scene.start_frame, g.frames);
  }
  const { timebase, fps } = manifest.output;
  assert.deepEqual([0, 135000, 270000].map(t => ticksToFrames(t, timebase, fps.num, fps.den)),
    [...manifest.scenes.map(s => s.start_frame), manifest.duration_frames]);
});

test("strict envelopes, normalized boxes, four unique buses and contiguous scene windows", () => {
  const ready = { channel: "rookie-runtime-v1", type: "ready", version_id: manifest.provenance.version_id,
    content_digest: manifest.provenance.content_digest };
  const seek = { ...ready, type: "seek", frame: 45, request_id: "r1" };
  assertRuntimeMessageMatchesVersion(iframeToHostMessageSchema.parse(ready), manifest.provenance);
  assertRuntimeMessageMatchesVersion(hostToIframeMessageSchema.parse(seek), manifest.provenance);
  assert.throws(() => assertRuntimeMessageMatchesVersion(iframeToHostMessageSchema.parse({ ...ready,
    version_id: manifest.provenance.composition_id }), manifest.provenance));
  assert.throws(() => assertRuntimeMessageMatchesVersion(hostToIframeMessageSchema.parse({ ...seek,
    content_digest: sha("old") }), manifest.provenance));
  assert.throws(() => iframeToHostMessageSchema.parse({ ...ready, extra: 1 }));
  assert.throws(() => hostToIframeMessageSchema.parse({ ...seek, frame: -1 }));
  const hit = { scene_id: "s", clip_id: "c", object_id: "o", object_kind: "text",
    bbox: { x: 0.9, y: 0, width: 0.2, height: 1 } };
  assert.throws(() => hitResultSchema.parse(hit));
  assert.throws(() => runtimeManifestSchema.parse({ ...manifest, provenance: { ...manifest.provenance, typo: 2 } }));
  assert.throws(() => runtimeManifestSchema.parse({ ...manifest, scenes: [...manifest.scenes].reverse() }));
  assert.throws(() => runtimeManifestSchema.parse({ ...manifest, audio_buses: Array(4).fill(manifest.audio_buses[0]) }));
  assert.throws(() => runtimeManifestSchema.parse({ ...manifest, entry: "../escape.html" }));
  assert.throws(() => audioBusGroupSchema.parse({ bus: "voice", fx_chain: [] }));
  assert.throws(() => hostToIframeMessageSchema.parse({ ...seek, frame_overrides: [
    { clip_id: "c", asset_path: "foo.png" }, { clip_id: "c", asset_path: "bar.png" }] }));
});

test("each of seven visual inputs changes SHA-256; cache ignores notes, key order and asset set order", async () => {
  const original = sceneInput(0);
  original.assets.push({ path: "z.png", sha256: sha("z") }, { path: "a.png", sha256: sha("a") });
  const influence = { id: "fade", start_frame: 0, end_frame: 4, properties: { opacity: 0.5 } };
  const baseline = await computeSceneDigest(original);
  const mutations: Array<(input: SceneDigestInput) => void> = [
    i => { i.runtime.compiler_digest = sha("new") }, i => { i.output.fps.den = 1001 },
    i => { i.scene.seed++ }, i => { i.visuals[0].properties.markup = "new" },
    i => { i.assets[0].sha256 = sha("bytes") }, i => { i.transitions.push(influence) },
    i => { i.global_visual_windows.push(influence) },
  ];
  for (const mutate of mutations) {
    const next = structuredClone(original); mutate(next);
    assert.notEqual(await computeSceneDigest(next), baseline);
  }
  assert.equal(original.assets[0].path, "z.png");
  const reordered = structuredClone(original);
  reordered.assets.reverse();
  reordered.scene.editorial_note = "new project label";
  assert.equal(await computeSceneDigest(reordered), baseline);
  original.visuals[0].properties = { "10": 1, "2": 2, z: "蓝", a: [false, null] };
  reordered.visuals[0].properties = { a: [false, null], z: "蓝", "2": 2, "10": 1 };
  assert.equal(await computeSceneDigest(original), await computeSceneDigest(reordered));
  reordered.visuals[0].properties = JSON.parse('{"nested":{"__proto__":"ink"}}');
  original.visuals[0].properties = { nested: {} };
  assert.notEqual(await computeSceneDigest(original), await computeSceneDigest(reordered));
  original.visuals.push({ ...original.visuals[0], object_id: "front" });
  assert.notEqual(await computeSceneDigest(original), await computeSceneDigest({ ...original, visuals: [...original.visuals].reverse() }));
  await assert.rejects(computeSceneDigest({ ...original, assets: [original.assets[0], original.assets[0]] }));
});

test("CSP restricts network by mode and canonical HTTPS origin", () => {
  const offline = buildRuntimeCsp("export_offline");
  assert.match(offline, /connect-src 'none'/);
  assert.doesNotMatch(offline, /https?:|\*/);
  assert.match(offline, /script-src 'unsafe-inline';/);
  for (const mode of ["export_offline", "preview_live"] as const) {
    const directives = buildRuntimeCsp(mode).split("; ");
    for (const name of ["default", "connect", "frame", "worker", "object"])
      assert.ok(directives.includes(name + "-src 'none'"));
    for (const name of ["img", "media", "font"])
      assert.ok(directives.some(d => d.startsWith(name + "-src 'self' ")));
  }
  assert.throws(() => buildRuntimeCsp("export_offline", ["https://media.example"]));
  for (const bad of ["https://*.example", "http://media.example", "https://media.example/path",
    "https://user@media.example", "https://media.example;foo", "blob:", "*"])
    assert.throws(() => buildRuntimeCsp("preview_live", [bad]));
  const live = buildRuntimeCsp("preview_live", ["https://media.example", "https://media.example"]);
  assert.match(live, /media-src 'self' data: blob: https:\/\/media\.example$/);
  assert.match(live, /script-src 'self' 'unsafe-inline';/);
});

test("clip properties and pinned program bytes affect the cache key", async () => {
  const input = sceneInput(1);
  const base = await computeSceneDigest(input);
  const changed = structuredClone(input);
  changed.visuals[0].properties.step = 4;
  assert.notEqual(await computeSceneDigest(changed), base);
  input.assets[0].sha256 = sha("new program bytes");
  assert.notEqual(await computeSceneDigest(input), base);
});

test("audio digest hashes acoustic inputs, preserving event, FX and curve order", async () => {
  const event = {
    bus: "music" as const, source_sha256: sha("source"), start_sample: 0, duration_samples: 24000,
    source_in_sample: 100, source_out_sample: 24100, gain_db: -3, fade_in_samples: 8, fade_out_samples: 20,
    ducking: true, preserve_pitch: true, playback_rate: 1,
  };
  const input: AudioDigestInput = { engine_version: "rookie-mix-v1", sample_rate: 48000,
    duration_samples: 48000, audio_buses: structuredClone(manifest.audio_buses),
    events: [event, { ...event, source_sha256: sha("second"), bus: "sfx", ducking: false }] };
  input.audio_buses[1].fx_chain.nodes.push({ type: "highpass" }, { type: "volume" });
  const base = await computeAudioDigest(input);
  assert.match(base, /^[0-9a-f]{64}$/);
  for (const mutate of [
    (i: AudioDigestInput) => { i.engine_version += "b" },
    (i: AudioDigestInput) => { i.duration_samples++ },
    (i: AudioDigestInput) => { i.audio_buses[1].fx_chain.nodes.reverse() },
    (i: AudioDigestInput) => { i.events.reverse() },
    (i: AudioDigestInput) => { i.events[0].bus = "foley" },
    (i: AudioDigestInput) => { i.events[0].source_sha256 = sha("changed") },
    (i: AudioDigestInput) => { i.events[0].start_sample++ },
    (i: AudioDigestInput) => { i.events[0].source_in_sample++ },
    (i: AudioDigestInput) => { i.events[0].source_out_sample++ },
    (i: AudioDigestInput) => { i.events[0].duration_samples-- },
    (i: AudioDigestInput) => { i.events[0].gain_db++ },
    (i: AudioDigestInput) => { i.events[0].fade_in_samples++ },
    (i: AudioDigestInput) => { i.events[0].fade_out_samples++ },
    (i: AudioDigestInput) => { i.events[0].ducking = false },
    (i: AudioDigestInput) => { i.events[0].playback_rate = 2 },
    (i: AudioDigestInput) => { i.events[0].preserve_pitch = false },
    (i: AudioDigestInput) => { i.events[0].gain_automation = [{ sample: 200, gain: 0, easing: { kind: "hold" } }] },
  ]) {
    const next = structuredClone(input); mutate(next);
    assert.notEqual(await computeAudioDigest(next), base);
  }
  const curved = structuredClone(input);
  delete curved.events[0].playback_rate;
  curved.events[0].source_time_curve = [{ out_sample: 0, source_sample: 100, easing: "ease_in" },
    { out_sample: 8000, source_sample: 500 }, { out_sample: 24000, source_sample: 24100 }];
  const ramp = await computeAudioDigest(curved);
  assert.notEqual(ramp, base);
  curved.events[0].source_time_curve[0].easing = [0.3, 0.2, 0.7, 0.8];
  assert.notEqual(await computeAudioDigest(curved), ramp);
  assert.equal(audioDigestInputSchema.safeParse({ ...curved,
    events: [{ ...curved.events[0], source_time_curve: [] }] }).success, false);
  const shuffled = { ...input, audio_buses: [...input.audio_buses].reverse() };
  assert.equal(await computeAudioDigest(shuffled), base);
  assert.equal(shuffled.audio_buses[0].bus, "foley");
  for (const fields of [{ version_id: manifest.provenance.version_id }, { visuals: [] },
    { sample_rate: 44100 }, { audio_buses: Array(4).fill(input.audio_buses[0]) }])
    await assert.rejects(computeAudioDigest(Object.assign({}, input, fields)));
  for (const fields of [{ url: "https://example.invalid/signed" }, { source_in_sample: -1 },
    { start_sample: 48000 }, { source_sha256: "missing" }, { source_time_curve: curved.events[0].source_time_curve }])
    await assert.rejects(computeAudioDigest({ ...input, events: [Object.assign({}, event, fields)] }));

  // New golden audio fields affect digest and validate loop / bounds.
  const loopEvent: AudioEvent = {
    ...event,
    duration_samples: 48000,
    source_in_sample: 0,
    source_out_sample: 12000,
    loop: true,
    pan: -0.5,
    pitch_semitones: 3,
    tone: "telephone",
    source_lufs: -20,
    source_active_db: -18,
    source_energy: "high",
    is_ambience: true,
  };
  const loopBase = await computeAudioDigest({ ...input, events: [loopEvent] });
  for (const mutate of [
    (e: AudioEvent) => { e.loop = false },
    (e: AudioEvent) => { e.pan = 0.5 },
    (e: AudioEvent) => { e.pitch_semitones = -2 },
    (e: AudioEvent) => { e.tone = "crisp" },
    (e: AudioEvent) => { e.source_lufs = -14 },
    (e: AudioEvent) => { e.source_active_db = -12 },
    (e: AudioEvent) => { e.source_energy = "subtle" },
    (e: AudioEvent) => { e.is_ambience = false },
  ]) {
    const next = structuredClone(loopEvent); mutate(next);
    assert.notEqual(await computeAudioDigest({ ...input, events: [next] }), loopBase);
  }
  assert.equal(audioDigestInputSchema.safeParse({ ...input, events: [{ ...loopEvent, source_out_sample: 0 }] }).success, false);
  assert.equal(audioDigestInputSchema.safeParse({ ...input, events: [{ ...loopEvent, pan: 1.5 }] }).success, false);
  assert.equal(audioDigestInputSchema.safeParse({ ...input, events: [{ ...loopEvent, pitch_semitones: -13 }] }).success, false);
  assert.equal(audioDigestInputSchema.safeParse({ ...input, events: [{ ...loopEvent, tone: "echo" }] }).success, false);
  assert.equal(audioDigestInputSchema.safeParse({ ...input, events: [{ ...loopEvent, source_energy: "loud" }] }).success, false);

  // pan_automation participates in digest and enforces [-1, 1] and strictly increasing samples.
  const panEvent: AudioEvent = {
    ...event,
    pan_automation: [
      { sample: 0, pan: -1, easing: { kind: "linear" } },
      { sample: 12000, pan: 1, easing: { kind: "hold" } },
    ],
  };
  const panBase = await computeAudioDigest({ ...input, events: [panEvent] });
  assert.notEqual(panBase, base);
  assert.notEqual(
    await computeAudioDigest({
      ...input,
      events: [{ ...panEvent, pan_automation: [{ sample: 0, pan: 1, easing: { kind: "linear" } }, { sample: 12000, pan: -1, easing: { kind: "hold" } }] }],
    }),
    panBase,
  );
  assert.equal(audioDigestInputSchema.safeParse({ ...input, events: [{ ...event, pan_automation: [] }] }).success, false);
  assert.equal(audioDigestInputSchema.safeParse({ ...input, events: [{ ...event, pan_automation: [{ sample: 0, pan: 1.1, easing: { kind: "linear" } }] }] }).success, false);
  assert.equal(audioDigestInputSchema.safeParse({ ...input, events: [{ ...event, pan_automation: [{ sample: 0, pan: -1.1, easing: { kind: "linear" } }] }] }).success, false);
  assert.equal(audioDigestInputSchema.safeParse({
    ...input,
    events: [{ ...event, pan_automation: [{ sample: 100, pan: 0, easing: { kind: "linear" } }, { sample: 100, pan: 1, easing: { kind: "linear" } }] }],
  }).success, false);
});
