// Video family render driver for video-spec.
// Render visual ranges and the full composition audio independently, then stream-copy both.
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { bundle } from "@remotion/bundler";
import type { AudioBusGroup } from "@repurposer/html-runtime-contract";
import type { VideoSpec } from "@repurposer/video-spec";

import { cachedFourBusAudio, muxVideoWithCachedAudio } from "../audio";
import { videoAudioPlan } from "./audio-plan";
import { renderCachedScenes } from "./scene-cache";
import { stageVideoSpecSources } from "./staging";
export { stageVideoSpecSources } from "./staging";
import { renderIsolatedVideo } from "../component-runtime/render";
import { renderRawVideo } from "./raw";
import { assertVideoSupported } from "./capabilities";
import { createMotionKitWebpack, RENDER_ROOT } from "./tailwindWebpack";

let videoBundlePromise: Promise<string> | null = null;
function getVideoBundle(): Promise<string> {
  if (!videoBundlePromise) {
    const entryPoint = fileURLToPath(new URL("./remotion/entry.tsx", import.meta.url));
    videoBundlePromise = bundle({
      entryPoint,
      webpackOverride: createMotionKitWebpack(RENDER_ROOT),
    });
  }
  return videoBundlePromise;
}

export interface VideoRenderResult {
  videoPath: string;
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
): Promise<VideoRenderResult> {
  assertVideoSupported(spec);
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
  try {
    const video = renderCachedScenes(picture, silent, async (start, end, file) => {
      const range: [number, number] = [start, end - 1];
      if (isolated) await renderIsolatedVideo(picture, componentSources, file, range);
      else await renderRawVideo(picture, await getVideoBundle(), file, undefined, range);
    });
    // Settle both branches before releasing their working directory on failure.
    const [visual, audio] = await Promise.allSettled([
      video, input.events.length ? cachedFourBusAudio(input, sources) : Promise.resolve(null),
    ]);
    if (visual.status === "rejected") throw visual.reason;
    if (audio.status === "rejected") throw audio.reason;
    if (audio.value) await muxVideoWithCachedAudio(silent, audio.value.path, videoPath, input.duration_samples);
    else await fs.rename(silent, videoPath);
    return { videoPath };
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}
