import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { computeSceneDigest, type RuntimeManifest, type SceneDigestInput } from "@repurposer/html-runtime-contract";
import { SOURCE_TICKS_PER_SECOND, type VideoClip, type VideoSpec } from "@repurposer/video-spec";
import { browserExecutable } from "../component-runtime/platform";
import { runFfmpeg, runFfprobe } from "../ffmpeg";

type RangeRenderer = (startFrame: number, endFrameExclusive: number, file: string) => Promise<void>;
const root = fileURLToPath(new URL("../../../../", import.meta.url));
const sha = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
const defaultCache = path.join(os.tmpdir(), "repurposer-scene-cache");
const running = new Map<string, Promise<void>>();

async function runtimeIdentity(backend: string, browser: string | undefined) {
  const modules = ["apps/render/src/video/remotion", "packages/video-remotion/src", "packages/video-spec/src"];
  const files = ["apps/render/src/video/raw.ts", "apps/render/src/video/tailwindWebpack.ts",
    "apps/render/src/component-runtime/worker.ts"];
  for (const dir of modules) {
    for (const name of await fs.readdir(path.join(root, dir), { recursive: true }))
      if (/\.(?:tsx?|css)$/.test(name) && !name.includes(".test.")) files.push(path.join(dir, name));
  }
  const [source, lock, ffmpeg] = await Promise.all([
    Promise.all(files.sort().map(async name => [name, sha(await fs.readFile(path.join(root, name)))])),
    fs.readFile(path.join(root, "pnpm-lock.yaml")), runFfmpeg(["-version"]),
  ]);
  const browserHash = browser && sha(await fs.readFile(browser));
  return {
    contract_version: 1 as const, compiler_digest: sha("video-spec scene projection v1"),
    runtime_digest: sha(JSON.stringify(source)),
    renderer_digest: sha(JSON.stringify([sha(lock), ffmpeg.stdout, browserHash, os.platform(), os.arch(), os.release(),
      process.version, backend])),
  };
}
const engines = new Map<string, ReturnType<typeof runtimeIdentity>>();

async function engineFor(spec: VideoSpec) {
  const isolated = spec.tracks.some(t => t.clips.some(c => c.object.kind === "custom_component"));
  const sidecar = isolated && process.platform === "linux" && process.env.COMPONENT_ISOLATION_MODE === "sidecar-no-net";
  const browser = sidecar ? undefined : isolated ? browserExecutable() : process.env.ROOKIE_CHROME;
  const deploy = process.env.ROOKIE_RENDERER_DIGEST;
  // A remote sidecar has its own Chrome and system fonts. Without an image pin,
  // scope reuse to the live Unix socket; a restarted sidecar gets a new identity.
  const file = sidecar && !deploy ? new URL(process.env.COMPONENT_SIDECAR_URL!).pathname : browser;
  const st = file && await fs.stat(file, { bigint: true });
  const instance = st && [st.dev, st.ino, st.size, st.ctimeNs].join("/");
  const key = JSON.stringify([sidecar ? "sidecar" : isolated ? "local-isolation" : "remotion",
    deploy, file, instance, process.env.ROOKIE_FFMPEG, process.env.FFMPEG_PATH]);
  let engine = engines.get(key);
  if (!engine) {
    engine = runtimeIdentity(key, browser).catch(error => { engines.delete(key); throw error; });
    engines.set(key, engine);
  }
  return engine;
}

function visualClip(clip: VideoClip) {
  const { audio_override, preserve_pitch, source, animations, object, ...timing } = clip;
  let painted: unknown = object;
  if (object.kind === "video") {
    const { gain_db, muted, ...visual } = object;
    painted = visual;
  }
  if (object.kind === "motion_block" || object.kind === "custom_component") {
    painted = { ...object, resources: object.resources.map(({ url, storage_key, gain_db, muted, ...resource }) => resource) };
  }
  const pinned = source && { digest: source.digest, start_frame: source.start_frame, end_frame: source.end_frame };
  return { ...timing, source: pinned, object: painted, animations: animations.filter(a => a.property !== "audio.gain") };
}

function windows(spec: VideoSpec) {
  const first = new Map<string, number>();
  for (const t of spec.tracks) if (t.kind === "visual" && t.role === "main") for (const c of t.clips) {
    if (c.scene_id && c.start_frame < spec.duration_frames)
      first.set(c.scene_id, Math.max(0, Math.min(first.get(c.scene_id) ?? c.start_frame, c.start_frame)));
  }
  const cuts = new Map<number, string>([[0, "timeline"]]);
  for (const [scene, start] of first) cuts.set(start, scene);
  const ordered = [...cuts].sort(([a], [b]) => a - b);
  return ordered.map(([start_frame, scene_id], i) => ({
    scene_id, start_frame, end_frame: ordered[i + 1]?.[0] ?? spec.duration_frames, seed: 0, heavy_3d: false,
  }));
}

export async function sceneKey(spec: VideoSpec, scene: SceneDigestInput["scene"], engine: SceneDigestInput["runtime"]) {
  const intersects = (w: { start_frame: number; end_frame: number }) =>
    w.start_frame < scene.end_frame && w.end_frame > scene.start_frame;
  const transitions = spec.transitions ?? [];
  const active = transitions.filter(intersects);
  const neighbors = new Set(active.flatMap(t => [t.from_clip_id, t.to_clip_id]));
  const digests = new Set(spec.fonts.map(f => f.digest));
  const visuals: SceneDigestInput["visuals"] = [];
  for (const track of spec.tracks.filter(t => t.kind === "visual").sort((a, b) => a.order - b.order)) {
    for (const clip of track.clips) {
      if (clip.object.kind === "audio" || (!intersects(clip) && !neighbors.has(clip.clip_id))) continue;
      if (clip.source) digests.add(clip.source.digest);
      if (clip.object.kind === "motion_block" || clip.object.kind === "custom_component")
        for (const asset of clip.object.resources) digests.add(asset.digest);
      // Cue offsets and tails also affect motion blocks outside the blend itself.
      const linked = transitions.filter(t => t.from_clip_id === clip.clip_id || t.to_clip_id === clip.clip_id);
      visuals.push({ clip_id: clip.clip_id, object_id: clip.object.object_id, object_kind: clip.object.kind,
        properties: JSON.parse(JSON.stringify({ track_id: track.track_id, role: track.role, clip: visualClip(clip), linked })) });
    }
  }
  return computeSceneDigest({
    runtime: engine, output: { width: spec.width, height: spec.height, fps: spec.fps, timebase: SOURCE_TICKS_PER_SECOND },
    scene, visuals, assets: [
      ...[...digests].map(d => ({ path: "assets/" + d, sha256: d })),
      ...(scene.program ? [{ path: scene.program.asset_path, sha256: scene.program.sha256 }] : []),
    ],
    transitions: active.map(t => ({ id: t.transition_id, start_frame: t.start_frame, end_frame: t.end_frame, properties: t })),
    global_visual_windows: [{ id: "composition", start_frame: scene.start_frame, end_frame: scene.end_frame,
      properties: JSON.parse(JSON.stringify({ background: spec.background, style: spec.style, color_grade: spec.color_grade,
        duration_frames: spec.duration_frames, fonts: spec.fonts.map(({ url, ...font }) => font) })) }],
  });
}

async function checkFrames(file: string, count: number, fps: VideoSpec["fps"], exact: boolean) {
  const { stdout } = await runFfprobe(["-v", "error", "-show_entries", "stream=codec_type,nb_frames,time_base,start_pts,duration_ts",
    "-of", "json", file]);
  const { streams } = JSON.parse(stdout);
  const [v] = streams;
  if (streams.length !== 1 || v.codec_type !== "video" || Number(v.nb_frames) !== count || v.start_pts !== 0 ||
      (exact && (v.time_base !== "1/" + fps.num || v.duration_ts !== count * fps.den)))
    throw new Error("Invalid silent video frame window: " + stdout.trim());
}

async function cachedRange(file: string, start: number, end: number, fps: VideoSpec["fps"], render: RangeRenderer) {
  try { await fs.access(file); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  const pending = running.get(file);
  if (pending) { await pending; return true; }
  const job = (async () => {
    const dir = await fs.mkdtemp(path.join(path.dirname(file), ".scene-"));
    try {
      const raw = path.join(dir, "raw.mp4"), normalized = path.join(dir, "video.mp4");
      await render(start, end, raw);
      await checkFrames(raw, end - start, fps, false);
      // Give every fragment the same integer packet clock before concat demuxing.
      await runFfmpeg(["-v", "error", "-i", raw, "-map", "0:v:0", "-c:v", "copy", "-an",
        "-video_track_timescale", String(fps.num), "-movie_timescale", String(fps.num), normalized]);
      await fs.rename(normalized, file);
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  })();
  running.set(file, job);
  try { await job; return false; } finally { running.delete(file); }
}

export type SceneCacheResult = { scene_id: string; scene_digest: string; hit: boolean };

async function legacyScenes(spec: VideoSpec) {
  const engine = await engineFor(spec);
  return Promise.all(windows(spec).map(async scene => ({ ...scene, scene_digest: await sceneKey(spec, scene, engine) })));
}

/** Half-open composition ranges. Only complete, normalized fragments become visible. */
export async function renderCachedScenes(spec: VideoSpec, outputPath: string, renderRange: RangeRenderer,
  cacheRoot = defaultCache, compiledScenes?: RuntimeManifest["scenes"]) {
  await fs.mkdir(cacheRoot, { recursive: true });
  const scenes = compiledScenes ?? await legacyScenes(spec);
  const results: SceneCacheResult[] = [];
  // The CDP renderer spends the page budget within each scene; historical jobs run two scenes at a time.
  const parallel = compiledScenes ? 1 : 2;
  for (let i = 0; i < scenes.length; i += parallel) {
    const jobs = await Promise.allSettled(scenes.slice(i, i + parallel).map(async scene => {
      const { scene_id, scene_digest, start_frame, end_frame } = scene;
      const hit = await cachedRange(path.join(cacheRoot, scene_digest + ".mp4"), start_frame, end_frame, spec.fps, renderRange);
      return { scene_id, scene_digest, hit };
    }));
    for (const job of jobs) {
      if (job.status === "rejected") throw job.reason;
      results.push(job.value);
    }
  }

  const { num, den } = spec.fps;
  const us = (f: number) => Math.round(f * den * 1e6 / num);
  const list = path.join(cacheRoot, ".concat-" + randomUUID());
  const out = outputPath + "." + randomUUID() + ".mp4";
  try {
    // Differences of rounded absolute boundaries keep ffconcat's microsecond offsets from accumulating.
    const lines = scenes.map(s => `file ${s.scene_digest}.mp4\nduration ${(us(s.end_frame) - us(s.start_frame)) / 1e6}`);
    await fs.writeFile(list, ["ffconcat version 1.0", ...lines].join("\n") + "\n");
    // Preserve B-frame ordering while snapping the encoder's decimal fps timestamps to the rational grid.
    const grid = `setts=pts=round(PTS/${den})*${den}:dts=round(DTS/${den})*${den}:duration=${den}`;
    await runFfmpeg(["-v", "error", "-f", "concat", "-safe", "1", "-i", list, "-map", "0:v:0", "-c:v", "copy", "-an",
      "-bsf:v", grid, "-video_track_timescale", String(num), "-movie_timescale", String(num), "-movflags", "+faststart", out]);
    await checkFrames(out, spec.duration_frames, spec.fps, true);
    await fs.rename(out, outputPath);
  } finally { await Promise.all([fs.rm(list, { force: true }), fs.rm(out, { force: true })]); }
  return results;
}
