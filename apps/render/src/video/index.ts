// Video family render driver for video-spec.
// Render visual ranges and the full composition audio independently, then stream-copy both.
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { AudioBusGroup } from "@repurposer/html-runtime-contract";
import type { VideoSpec } from "@repurposer/video-spec";

import { cachedFourBusAudio, muxVideoWithCachedAudio } from "../audio";
import { defaultAudioBuses, videoAudioPlan } from "./audio-plan";
import { renderCachedScenes, type SceneCacheResult } from "./scene-cache";
import { stageVideoSpecSources } from "./staging";
export { stageVideoSpecSources } from "./staging";
import { stageRemoteSource } from "../stage";
import { compileStagedBundle, htmlScenePlan, type BundleOptions } from "../html-runtime/prepare";
import { createCdpRenderer, type CdpObserver } from "../html-runtime/cdp-renderer";

let videoBundlePromise: Promise<string> | null = null;
function getVideoBundle(): Promise<string> {
  if (!videoBundlePromise) {
    const entryPoint = fileURLToPath(new URL("./remotion/entry.tsx", import.meta.url));
    videoBundlePromise = Promise.all([import("@remotion/bundler"), import("./tailwindWebpack")])
      .then(([{ bundle }, { createMotionKitWebpack, RENDER_ROOT }]) =>
        bundle({ entryPoint, webpackOverride: createMotionKitWebpack(RENDER_ROOT) }))
      .catch(error => { videoBundlePromise = null; throw error; });
  }
  return videoBundlePromise;
}

export type VideoEngine = "auto" | "html" | "remotion";
export class IncompatibleVideoEngine extends Error {}

export function resolveVideoEngine(spec: VideoSpec, requested: VideoEngine = "auto"): "html" | "remotion" {
  const clips = spec.tracks.flatMap(track => track.clips);
  const historical = clips.some(c => c.object.kind === "motion_block" || c.object.kind === "custom_component");
  const engine = requested === "auto" ? (historical ? "remotion" : "html") : requested;
  if (engine !== "html" && engine !== "remotion") throw new IncompatibleVideoEngine("Unknown video render engine");
  if (engine === "html" && historical)
    throw new IncompatibleVideoEngine("Historical motion blocks and custom components require Remotion playback");
  if (engine === "remotion" && (spec.scene_programs?.length || clips.some(c => c.primitives)))
    throw new IncompatibleVideoEngine("Scene programs and HTML primitives require the HTML renderer");
  return engine;
}

export interface VideoRenderOptions {
  engine?: VideoEngine;
  sceneCacheDir?: string;
  audioCacheDir?: string;
  observer?: CdpObserver;
}

export interface VideoRenderResult {
  videoPath: string;
  engine: "html" | "remotion";
  sceneCache: SceneCacheResult[];
  audioCache: { digest: string; hit: boolean } | null;
}

export async function prepareHtmlBundle(spec: VideoSpec, directory: string, options: BundleOptions) {
  resolveVideoEngine(spec, "html");
  const stage = options.mode === "preview_live"
    ? (url: string, key?: string, digest?: string) => stageRemoteSource(url, key, digest, options.allowedMediaOrigins ?? [])
    : stageRemoteSource;
  const staged = await stageVideoSpecSources(spec, stage, { prepareSpeedAudio: false });
  const manifest = await compileStagedBundle(staged, directory, options, options.audioBuses ?? defaultAudioBuses, await htmlScenePlan(staged));
  return { staged, manifest };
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
  componentSources?: Record<string, unknown>,
  audioBuses?: AudioBusGroup[],
  options: VideoRenderOptions = {},
): Promise<VideoRenderResult> {
  const engine = resolveVideoEngine(spec, options.engine);
  if (engine === "remotion") (await import("./capabilities")).assertVideoSupported(spec);
  await fs.mkdir(outDir, { recursive: true });

  // Stage remote sources into the shared local cache first (the renderer's
  // law: Remotion's internal asset fetch ignores HTTPS_PROXY and downloads
  // inside the delayRender budget). Dedup per URL is stageRemoteSource's.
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
  const isolated = picture.tracks.some(t => t.clips.some(c => c.object.kind === "custom_component"));
  const work = await fs.mkdtemp(path.join(outDir, ".encode-"));
  const silent = path.join(work, "picture.mp4");
  const videoPath = path.join(outDir, `${basename}.mp4`);
  let renderer: Awaited<ReturnType<typeof createCdpRenderer>> | undefined;
  try {
    const renderPicture = async () => {
      if (engine === "html") {
        const directory = path.join(work, "bundle");
        const plan = await htmlScenePlan(staged);
        return renderCachedScenes(picture, silent, async (start, end, file) => {
          if (!renderer) {
            const manifest = await compileStagedBundle(staged, directory, { mode: "export_offline" }, input.audio_buses, plan);
            renderer = await createCdpRenderer(directory, manifest, staged, options.observer);
          }
          await renderer.renderRange(start, end, file);
        }, options.sceneCacheDir, plan.scenes);
      }
      return renderCachedScenes(picture, silent, async (start, end, file) => {
        const range: [number, number] = [start, end - 1];
        if (isolated) await (await import("../component-runtime/render")).renderIsolatedVideo(picture, componentSources, file, range);
        else await (await import("./raw")).renderRawVideo(picture, await getVideoBundle(), file, undefined, range);
      }, options.sceneCacheDir);
    };
    // Settle both branches before releasing their working directory on failure.
    const [visual, audio] = await Promise.allSettled([
      renderPicture(), input.events.length ? cachedFourBusAudio(input, sources, options.audioCacheDir) : Promise.resolve(null),
    ]);
    if (visual.status === "rejected") throw visual.reason;
    if (audio.status === "rejected") throw audio.reason;
    if (audio.value) await muxVideoWithCachedAudio(silent, audio.value.path, videoPath, input.duration_samples);
    else await fs.rename(silent, videoPath);
    return { videoPath, engine, sceneCache: visual.value,
      audioCache: audio.value && { digest: audio.value.digest, hit: audio.value.hit } };
  } finally {
    try { await renderer?.close(); }
    finally { await fs.rm(work, { recursive: true, force: true }); }
  }
}
