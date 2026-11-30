import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import type { VideoSpec } from "@repurposer/video-spec";
import { renderSpeedAudioWav } from "../audio";
import { CACHE_DIR, stageRemoteSource } from "../stage";

export type StageSourceFn = (
  url: string,
  cacheKey?: string,
  expectedSha256?: string,
) => Promise<string>;

async function sha256File(filePath: string): Promise<string> {
  const bytes = await fs.readFile(filePath);
  return createHash("sha256").update(bytes).digest("hex");
}

async function ensureSpeedAudioOverride(
  stagedSourceUrl: string,
  sourceDigest: string,
  fps: number,
  startFrame: number,
  endFrame: number,
  outputFrames: number,
  playbackRate: number,
  preservePitch: boolean,
): Promise<{ url: string; digest: string; start_frame: number; end_frame: number } | undefined> {
  const port = Number(process.env.RENDER_PORT ?? 3001);
  const prefix = `http://127.0.0.1:${port}/cache/`;
  if (!stagedSourceUrl.startsWith(prefix)) return undefined;
  const inputPath = path.join(CACHE_DIR, stagedSourceUrl.slice(prefix.length));
  const key = createHash("sha1")
    .update(
      `speed-v1:${sourceDigest}:${startFrame}:${endFrame}:${outputFrames}:${playbackRate.toFixed(6)}:${preservePitch ? 1 : 0}`,
    )
    .digest("hex");
  const outName = `${key}.wav`;
  const outPath = path.join(CACHE_DIR, outName);
  try {
    const stat = await fs.stat(outPath);
    if (stat.size > 44) {
      const digest = await sha256File(outPath);
      return { url: `${prefix}${outName}`, digest, start_frame: 0, end_frame: outputFrames };
    }
  } catch {
    // Generate deterministically on cache miss.
  }
  const ok = await renderSpeedAudioWav(inputPath, outPath, {
    startSeconds: startFrame / fps,
    sourceDurationSeconds: Math.max(1, endFrame - startFrame) / fps,
    playbackRate,
    preservePitch,
    outputDurationSeconds: outputFrames / fps,
  });
  if (!ok) return undefined;
  const digest = await sha256File(outPath);
  return { url: `${prefix}${outName}`, digest, start_frame: 0, end_frame: outputFrames };
}

/**
 * Stage all remote fonts, clip sources, MotionBlock resources, and speed-adjusted
 * audio overrides into the shared local loopback cache so Chromium/Remotion never
 * hits external URLs directly inside delayRender.
 */
export async function stageVideoSpecSources(
  spec: VideoSpec,
  stageFn: StageSourceFn = stageRemoteSource,
): Promise<VideoSpec> {
  const fps = spec.fps.num / spec.fps.den;
  const isHostStaging = stageFn === stageRemoteSource;
  return {
    ...spec,
    fonts: await Promise.all(
      spec.fonts.map(async (font) => ({
        ...font,
        url: await stageFn(font.url, undefined, font.digest),
      })),
    ),
    tracks: await Promise.all(
      spec.tracks.map(async (track) => ({
        ...track,
        clips: await Promise.all(
          track.clips.map(async (clip) => {
            const stagedSource = clip.source
              ? {
                  ...clip.source,
                  url: await stageFn(clip.source.url, undefined, clip.source.digest),
                }
              : clip.source;

            let audioOverride = clip.audio_override;
            if (audioOverride) {
              audioOverride = {
                ...audioOverride,
                url: await stageFn(audioOverride.url, undefined, audioOverride.digest),
              };
            } else if (
              isHostStaging &&
              stagedSource &&
              clip.playback_rate !== undefined &&
              Math.abs(clip.playback_rate - 1) > 1e-4 &&
              (clip.object.kind === "audio" || (clip.object.kind === "video" && !clip.object.muted))
            ) {
              const srcStart = stagedSource.start_frame ?? 0;
              const srcEnd = stagedSource.end_frame ?? srcStart + (clip.end_frame - clip.start_frame);
              audioOverride = await ensureSpeedAudioOverride(
                stagedSource.url,
                stagedSource.digest,
                fps,
                srcStart,
                srcEnd,
                clip.end_frame - clip.start_frame,
                clip.playback_rate,
                clip.preserve_pitch ?? true,
              );
            }

            if (
              (clip.object.kind === "motion_block" || clip.object.kind === "custom_component") &&
              clip.object.resources.length > 0
            ) {
              const stagedResources = await Promise.all(
                clip.object.resources.map(async (resource) => ({
                  ...resource,
                  url: await stageFn(resource.url, undefined, resource.digest),
                })),
              );
              return {
                ...clip,
                source: stagedSource,
                ...(audioOverride ? { audio_override: audioOverride } : {}),
                object: {
                  ...clip.object,
                  resources: stagedResources,
                },
              };
            }
            if (stagedSource !== clip.source || audioOverride !== clip.audio_override) {
              return {
                ...clip,
                source: stagedSource,
                ...(audioOverride ? { audio_override: audioOverride } : {}),
              };
            }
            return clip;
          }),
        ),
      })),
    ),
  };
}
