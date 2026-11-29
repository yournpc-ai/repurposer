// Video family render driver for video-spec.
// Reuses the shared staging cache and audio post-pass, with its own video-spec entry.
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { bundle } from "@remotion/bundler";
import type { VideoSpec } from "@repurposer/video-spec";

import { encodeBaselineMp4, InvalidAudioClock, normalizeLoudness } from "../audio";
import { stageVideoSpecSources } from "./staging";
export { stageVideoSpecSources } from "./staging";
import { renderIsolatedVideo } from "../component-runtime/render";
import { renderRawVideo, hasAudio } from "./raw";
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
): Promise<VideoRenderResult> {
  assertVideoSupported(spec);
  await fs.mkdir(outDir, { recursive: true });

  // Stage remote sources into the shared local cache first (the renderer's
  // law: Remotion's internal asset fetch ignores HTTPS_PROXY and downloads
  // inside the delayRender budget). Dedup per URL is stageRemoteSource's.
  const stagedSpec = await stageVideoSpecSources(spec);

  const videoPath = path.join(outDir, `${basename}.mp4`);
  const hasSoundSource = hasAudio(spec);
  const work = await fs.mkdtemp(path.join(outDir, ".encode-"));
  const baseline = path.join(work, "baseline.mp4");
  const intermediate = path.join(work, "mix.mov");
  try {
    // Keep Remotion's PCM mix intact until the MP4 muxer can record AAC priming.
    const destination = hasSoundSource ? intermediate : baseline;
    if (spec.tracks.some(t => t.clips.some(c => c.object.kind === "custom_component"))) {
      await renderIsolatedVideo(stagedSpec, componentSources, destination);
    } else {
      await renderRawVideo(stagedSpec, await getVideoBundle(), destination);
    }
    if (hasSoundSource) {
      await encodeBaselineMp4(intermediate, baseline);
      await fs.unlink(intermediate);
    }
    // Optional loudness processing may fall back only to a completed MP4.
    try {
      const expectedSamples = Math.round(spec.duration_frames * 48000 * spec.fps.den / spec.fps.num);
      await normalizeLoudness(baseline, expectedSamples, { requireAudio: hasSoundSource });
    } catch (err) {
      if (err instanceof InvalidAudioClock) throw err;
      console.error("video loudnorm post-pass failed, keeping original audio:", err);
    }
    await fs.rename(baseline, videoPath);
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }

  return { videoPath };
}
