// Video family render driver for video-spec.
// Render visual ranges and the full composition audio independently, then stream-copy both.
import fs from "node:fs/promises";
import os from "node:os";
import { measureFourBuses } from "../four-bus";
import path from "node:path";

import type { AudioBusGroup } from "@rookie/html-runtime-contract";
import type { VideoSpec } from "@rookie/video-spec";

import { attachCoverArtToMp4, cachedFourBusAudio, muxVideoWithCachedAudio } from "../audio";
import { defaultAudioBuses, videoAudioPlan } from "./audio-plan";
import { expandTransitionCacheRanges, renderCachedScenes, type SceneCacheResult } from "./scene-cache";
import { stageVideoSpecSources } from "./staging";
export { stageVideoSpecSources } from "./staging";
import { stageRemoteSource } from "../stage";
import { compileStagedBundle, htmlScenePlan, type BundleOptions } from "../html-runtime/prepare";
import { createCdpRenderer, type CdpObserver, type DomTelemetry } from "../html-runtime/cdp-renderer";
import type { FrameFormat } from "../html-runtime/cdp";

export interface VideoRenderOptions {
  sceneCacheDir?: string;
  audioCacheDir?: string;
  observer?: CdpObserver;
  frameFormat?: FrameFormat;
  frameStride?: number;
  scale?: number;
  signal?: AbortSignal;
  coverImage?: { url: string; digest?: string };
}

export interface VideoRenderResult {
  videoPath: string;
  engine: "html";
  sceneCache: SceneCacheResult[];
  audioCache: { digest: string; hit: boolean } | null;
}

export async function prepareHtmlBundle(spec: VideoSpec, directory: string, options: BundleOptions) {
  const stage = options.mode === "preview_live"
    ? (url: string, key?: string, digest?: string) => stageRemoteSource(url, key, digest, options.allowedMediaOrigins ?? [])
    : stageRemoteSource;
  const staged = await stageVideoSpecSources(spec, stage, { prepareSpeedAudio: false });
  const manifest = await compileStagedBundle(staged, directory, options, options.audioBuses ?? defaultAudioBuses, await htmlScenePlan(staged));
  return { staged, manifest };
}

export async function captureFrames(spec: VideoSpec, frames: number[], audioBuses = defaultAudioBuses, maxDimension = 640, pictureOnly = false) {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), "rookie-review-"));
  try {
    const staged = await stageVideoSpecSources(spec, undefined, {prepareSpeedAudio: false});
    const picture = async () => {
      const shots: {frame: number; png: string; dom_telemetry?: DomTelemetry}[] = [];
      if (!frames.length) return shots;
      const directory = path.join(work, "bundle");
      // The runtime paints frame zero before accepting the first CDP seek.
      const sampleFrames = [...new Set([0, ...frames])];
      const manifest = await compileStagedBundle(staged, directory, {mode: "export_offline", sampleFrames},
        audioBuses, await htmlScenePlan(staged));
      const renderer = await createCdpRenderer(directory, manifest, staged);
      try {
        const clampedMax = Math.max(320, Math.min(1920, Math.round(maxDimension)));
        await renderer.capture(frames, (frame, png, domTelemetry) => {
          shots.push({
            frame,
            png: png.toString("base64"),
            ...(domTelemetry ? { dom_telemetry: domTelemetry } : {}),
          });
        }, {singlePage: true, scale: Math.min(1, clampedMax / Math.max(spec.width, spec.height)), collectDomTelemetry: true});
      } finally { await renderer.close(); }
      return shots;
    };
    if (pictureOnly) return {frames: await picture(), audio: null};
    const audio = async () => {
      const {input, sources} = await videoAudioPlan(staged, audioBuses);
      return measureFourBuses(input, sources, work);
    };
    const [shots, levels] = await Promise.allSettled([picture(), audio()]);
    if (shots.status === "rejected") throw shots.reason;
    if (levels.status === "rejected") throw levels.reason;
    return {frames: shots.value, audio: levels.value};
  } finally { await fs.rm(work, {recursive: true, force: true}); }
}

/**
 * Render one video-spec to MP4. Every source URL must already be absolute
 * (the API dispatch seam absolutizes storage keys) — the renderer never
 * resolves relative keys.
 */
export async function renderVideo(
  spec: VideoSpec,
  outDir: string,
  basename: string,
  audioBuses?: AudioBusGroup[],
  options: VideoRenderOptions = {},
): Promise<VideoRenderResult> {
  await fs.mkdir(outDir, { recursive: true });

  const staged = await stageVideoSpecSources(spec, undefined, { prepareSpeedAudio: false });
  const { input, sources } = await videoAudioPlan(staged, audioBuses);
  const picture: VideoSpec = {
    ...staged,
    tracks: staged.tracks.map(track => ({
      ...track, clips: track.clips.filter(c => c.object.kind !== "audio").map(clip => {
        const { audio_override, preserve_pitch, ...visual } = clip;
        return { ...visual, animations: clip.animations.filter(a => a.property !== "audio.gain"),
          object: clip.object.kind === "video" ? { ...clip.object, muted: true, gain_db: 0 } : clip.object };
      }),
    })).filter(track => track.clips.length > 0),
  };
  const work = await fs.mkdtemp(path.join(outDir, ".encode-"));
  const silent = path.join(work, "picture.mp4");
  const videoPath = path.join(outDir, `${basename}.mp4`);
  let renderer: Awaited<ReturnType<typeof createCdpRenderer>> | undefined;
  try {
    const renderPicture = async () => {
      const directory = path.join(work, "bundle");
      const plan = await htmlScenePlan(staged, options.frameFormat);
      let initRenderer: Promise<Awaited<ReturnType<typeof createCdpRenderer>>> | undefined;
      const ensureRenderer = () => {
        if (!initRenderer) {
          initRenderer = (async () => {
            const manifest = await compileStagedBundle(staged, directory, { mode: "export_offline" }, input.audio_buses, plan);
            renderer = await createCdpRenderer(directory, manifest, staged, options.observer);
            return renderer;
          })();
        }
        return initRenderer;
      };
      const isProxy = (options.frameStride ?? 1) > 1 || (options.scale ?? 1) < 1;
      if (isProxy) {
        if (options.signal?.aborted) {
          const err = new Error("Render aborted");
          err.name = "AbortError";
          throw err;
        }
        const active = await ensureRenderer();
        await active.renderRange(0, picture.duration_frames, silent, {
          frameFormat: options.frameFormat,
          frameStride: options.frameStride,
          scale: options.scale,
          signal: options.signal,
        });
        return [] as SceneCacheResult[];
      }
      const cacheRanges = await expandTransitionCacheRanges(picture, plan.scenes, plan.runtime);
      return renderCachedScenes(picture, silent, async (start, end, file) => {
        if (options.signal?.aborted) {
          const err = new Error("Render aborted");
          err.name = "AbortError";
          throw err;
        }
        const active = await ensureRenderer();
        await active.renderRange(start, end, file, { frameFormat: options.frameFormat, signal: options.signal });
      }, options.sceneCacheDir, cacheRanges);
    };
    // Settle both branches before releasing their working directory on failure.
    const [visual, audio] = await Promise.allSettled([
      renderPicture(), input.events.length ? cachedFourBusAudio(input, sources, options.audioCacheDir) : Promise.resolve(null),
    ]);
    if (visual.status === "rejected") throw visual.reason;
    if (audio.status === "rejected") throw audio.reason;
    if (audio.value) await muxVideoWithCachedAudio(silent, audio.value.path, videoPath, input.duration_samples);
    else await fs.rename(silent, videoPath);
    if (options.coverImage?.url) {
      const stagedCover = await stageRemoteSource(options.coverImage.url, undefined, options.coverImage.digest);
      await attachCoverArtToMp4(videoPath, stagedCover);
    }
    return { videoPath, engine: "html", sceneCache: visual.value,
      audioCache: audio.value && { digest: audio.value.digest, hit: audio.value.hit } };
  } finally {
    try { await renderer?.close(); }
    finally { await fs.rm(work, { recursive: true, force: true }); }
  }
}
