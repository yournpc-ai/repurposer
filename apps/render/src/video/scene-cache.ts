import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { computeSceneDigest, type RuntimeManifest, type SceneDigestInput } from "@rookie/html-runtime-contract";
import { SOURCE_TICKS_PER_SECOND, type VideoClip, type VideoSpec } from "@rookie/video-spec";
import { envByteBudget, pruneFileCache } from "../cache-gc";
import { runFfmpeg, runFfprobe } from "../ffmpeg";
import { computeChromePoolSize } from "../hardware";

const GLOBAL_DURATION_REF = /\b(?:progress|durationFrames|duration)\b/;

type RangeRenderer = (startFrame: number, endFrameExclusive: number, file: string) => Promise<void>;
const defaultCache = path.join(os.tmpdir(), "repurposer-scene-cache");
const SCENE_CACHE_MAX_BYTES = envByteBudget("ROOKIE_SCENE_CACHE_MAX_BYTES", 1536 * 1024 * 1024);
const SCENE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const running = new Map<string, Promise<void>>();

function visualClip(clip: VideoClip) {
  const { audio_override, preserve_pitch, source, animations, object, ...timing } = clip;
  let painted: unknown = object;
  if (object.kind === "video") {
    const { gain_db, muted, audio_lead_seconds, audio_trail_seconds, ...visual } = object;
    painted = visual;
  } else if (object.kind === "program" && object.video_slots?.length) {
    painted = {
      ...object,
      video_slots: object.video_slots.map(({ url: _url, ...slot }) => slot),
    };
  }
  const pinned = source && { digest: source.digest, start_frame: source.start_frame, end_frame: source.end_frame };
  return { ...timing, source: pinned, object: painted, animations: animations.filter(a => a.property !== "audio.gain") };
}

export async function sceneKey(spec: VideoSpec, scene: SceneDigestInput["scene"], engine: SceneDigestInput["runtime"]) {
  const intersects = (w: { start_frame: number; end_frame: number }) =>
    w.start_frame < scene.end_frame && w.end_frame > scene.start_frame;
  const transitions = spec.transitions ?? [];
  const active = transitions.filter(intersects);
  const neighbors = new Set(active.flatMap(t => [t.from_clip_id, t.to_clip_id]));
  // A child can outlive its parent. Its placement still depends on the parent's curves.
  const byId = new Map(spec.tracks.flatMap(t => t.clips.map(c => [c.clip_id, c] as const)));
  for (const clip of byId.values()) {
    if (!intersects(clip) && !neighbors.has(clip.clip_id)) continue;
    let id = clip.parent_clip_id;
    while (id && !neighbors.has(id)) {
      neighbors.add(id);
      id = byId.get(id)?.parent_clip_id;
    }
  }
  const digests = new Set(spec.fonts.map(f => f.digest));
  const programImages = new Set<string>();
  const visuals: SceneDigestInput["visuals"] = [];
  for (const track of spec.tracks.filter(t => t.kind === "visual").sort((a, b) => a.order - b.order)) {
    for (const clip of track.clips) {
      if (clip.object.kind === "audio" || (!intersects(clip) && !neighbors.has(clip.clip_id))) continue;
      if (clip.object.kind === "program") {
        for (const id of clip.object.asset_ids ?? []) programImages.add(id);
        for (const slot of clip.object.video_slots ?? []) digests.add(slot.digest);
      }
      if (clip.source) digests.add(clip.source.digest);
      const linked = transitions.filter(t => t.from_clip_id === clip.clip_id || t.to_clip_id === clip.clip_id);
      visuals.push({ clip_id: clip.clip_id, object_id: clip.object.object_id, object_kind: clip.object.kind,
        properties: JSON.parse(JSON.stringify({ track_id: track.track_id, role: track.role, clip: visualClip(clip), linked })) });
    }
  }
  const hasProgram = visuals.some(v => v.object_kind === "program");
  const usesGlobalDuration = visuals.some(v => {
    if (v.object_kind !== "program") return false;
    const clipObj = (v.properties as { clip?: { object?: { source?: string } } })?.clip?.object;
    return typeof clipObj?.source === "string" && GLOBAL_DURATION_REF.test(clipObj.source);
  });
  const fpsVal = spec.fps.num / spec.fps.den;
  const sceneStartS = scene.start_frame / fpsVal;
  const sceneEndS = scene.end_frame / fpsVal;
  const sceneRhythm = hasProgram && spec.rhythm ? {
    bpm: spec.rhythm.bpm,
    beats_s: spec.rhythm.beats_s.filter(t => t >= sceneStartS - 0.05 && t <= sceneEndS + 0.05),
    onsets_s: spec.rhythm.onsets_s.filter(t => t >= sceneStartS - 0.05 && t <= sceneEndS + 0.05),
    speech_words: (spec.rhythm.speech_words ?? []).filter(w => w.end_s >= sceneStartS && w.start_s <= sceneEndS),
  } : undefined;
  const sceneSubtitleCues = spec.subtitles
    ? spec.subtitles.cues.filter(c => c.end_s > sceneStartS && c.start_s < sceneEndS)
    : [];
  const sceneSubtitles = spec.subtitles ? {
    render_mode: spec.subtitles.render_mode,
    ...(sceneSubtitleCues.length > 0 || spec.subtitles.render_mode === "program"
      ? { style: spec.subtitles.style }
      : {}),
    cues: sceneSubtitleCues,
  } : undefined;
  return computeSceneDigest({
    runtime: engine, output: { width: spec.width, height: spec.height, fps: spec.fps, timebase: SOURCE_TICKS_PER_SECOND },
    scene, visuals, assets: [
      ...[...digests].map(d => ({ path: "assets/" + d, sha256: d })),
      ...[...programImages].map(id => ({ path: "assets/program-images/" + id, sha256: spec.program_assets![id].digest })),
    ],
    transitions: active.map(t => ({ id: t.transition_id, start_frame: t.start_frame, end_frame: t.end_frame, properties: t })),
    global_visual_windows: [{ id: "composition", start_frame: scene.start_frame, end_frame: scene.end_frame,
      properties: JSON.parse(JSON.stringify({ background: spec.background, style: spec.style, color_grade: spec.color_grade, post_process: spec.post_process, camera: spec.camera,
        ...(sceneRhythm ? { rhythm: sceneRhythm } : {}),
        ...(sceneSubtitles ? { subtitles: sceneSubtitles } : {}),
        ...(usesGlobalDuration ? { duration_frames: spec.duration_frames } : {}),
        fonts: spec.fonts.map(({ url, ...font }) => font) })) }],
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
  try {
    await fs.access(file);
    const now = new Date();
    await fs.utimes(file, now, now).catch(() => {});
    return true;
  }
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

/**
 * Split editorial scenes along visual transition boundaries [start_frame, end_frame) so
 * editing one clip only invalidates the short transition overlap (e.g. 0.25-0.5s) instead of
 * busting the entire neighboring scene's cached MP4 body.
 */
export async function expandTransitionCacheRanges(
  spec: VideoSpec,
  scenes: RuntimeManifest["scenes"],
  runtime: SceneDigestInput["runtime"],
): Promise<RuntimeManifest["scenes"]> {
  const visualClipIds = new Set(
    spec.tracks.filter(t => t.kind === "visual").flatMap(t => t.clips.map(c => c.clip_id)),
  );
  const visualTransitions = (spec.transitions ?? []).filter(
    t => visualClipIds.has(t.from_clip_id) && visualClipIds.has(t.to_clip_id) && t.end_frame > t.start_frame,
  );
  if (!visualTransitions.length) return scenes;

  const out: RuntimeManifest["scenes"][number][] = [];
  for (const scene of scenes) {
    const cuts = new Set<number>([scene.start_frame, scene.end_frame]);
    for (const tr of visualTransitions) {
      if (tr.start_frame > scene.start_frame && tr.start_frame < scene.end_frame) cuts.add(tr.start_frame);
      if (tr.end_frame > scene.start_frame && tr.end_frame < scene.end_frame) cuts.add(tr.end_frame);
    }
    if (cuts.size === 2) {
      out.push(scene);
      continue;
    }
    const ordered = [...cuts].sort((a, b) => a - b);
    for (let i = 0; i < ordered.length - 1; i++) {
      const start_frame = ordered[i];
      const end_frame = ordered[i + 1];
      const subId = `${scene.scene_id}#${start_frame}-${end_frame}`;
      const subScene: SceneDigestInput["scene"] = {
        scene_id: subId,
        start_frame,
        end_frame,
        heavy_3d: scene.heavy_3d,
        seed: 0,
      };
      out.push({
        scene_id: subId,
        start_frame,
        end_frame,
        heavy_3d: scene.heavy_3d,
        scene_digest: await sceneKey(spec, subScene, runtime),
      });
    }
  }
  const [first, ...tail] = out;
  return first ? [first, ...tail] : scenes;
}

export type SceneCacheResult = { scene_id: string; scene_digest: string; hit: boolean };

/** Half-open composition ranges. Only complete, normalized fragments become visible. */
export async function renderCachedScenes(spec: VideoSpec, outputPath: string, renderRange: RangeRenderer,
  cacheRoot = defaultCache, scenes: RuntimeManifest["scenes"]) {
  await fs.mkdir(cacheRoot, { recursive: true });
  const results: SceneCacheResult[] = new Array(scenes.length);
  const concurrency = Math.max(1, Math.min(scenes.length, computeChromePoolSize()));
  let nextIndex = 0;
  const workers = Array.from({ length: concurrency }, async () => {
    while (true) {
      const idx = nextIndex++;
      if (idx >= scenes.length) return;
      const { scene_id, scene_digest, start_frame, end_frame } = scenes[idx];
      const hit = await cachedRange(path.join(cacheRoot, scene_digest + ".mp4"), start_frame, end_frame, spec.fps, renderRange);
      results[idx] = { scene_id, scene_digest, hit };
    }
  });
  await Promise.all(workers);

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
  if (results.some(r => !r.hit)) {
    const keep = new Set<string>([
      ...running.keys(),
      ...scenes.map(s => path.join(cacheRoot, s.scene_digest + ".mp4")),
    ]);
    void pruneFileCache(cacheRoot, SCENE_CACHE_MAX_BYTES, SCENE_CACHE_TTL_MS, {
      suffix: ".mp4",
      skipPaths: keep,
    }).catch(() => {});
  }
  return results;
}
