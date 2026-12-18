import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import {
  evaluateSourceTicksAtFrame, SOURCE_TICKS_PER_SECOND, type VideoClip, type VideoSpec,
} from "@rookie/video-spec";
import { renderSpeedAudioWav } from "../speed-audio";
import { CACHE_DIR, stageRemoteSource } from "../stage";

export type StageSourceFn = (
  url: string,
  cacheKey?: string,
  expectedSha256?: string,
) => Promise<string>;

async function ensureSpeedAudioOverride(
  source: NonNullable<VideoClip["source"]>,
  clip: VideoClip,
  fps: VideoSpec["fps"],
): Promise<VideoClip["audio_override"]> {
  const prefix = `http://127.0.0.1:${Number(process.env.RENDER_PORT ?? 3001)}/cache/`;
  if (!source.url.startsWith(prefix)) throw new Error("speed audio requires a staged cache source");
  const inputPath = path.join(CACHE_DIR, source.url.slice(prefix.length));
  const sourceFrameTicks = (frame: number) => Math.round(frame * SOURCE_TICKS_PER_SECOND * fps.den / fps.num);
  const outputFrames = clip.end_frame - clip.start_frame;
  const mapping = {
    fps,
    source_start_ticks: sourceFrameTicks(source.start_frame ?? 0),
    playback_rate: clip.playback_rate,
    source_time_curve: clip.source_time_curve,
  };
  const sourceEndTicks = clip.source_time_curve
    ? Math.max(...clip.source_time_curve.map(p => p.source_ticks))
    : source.end_frame === undefined
      ? evaluateSourceTicksAtFrame(mapping, outputFrames)
      : sourceFrameTicks(source.end_frame);
  const options = { mapping, outputFrames, sourceEndTicks, preservePitch: clip.preserve_pitch ?? true };
  const key = createHash("sha1").update(JSON.stringify(["speed-v2", source.digest, options])).digest("hex");
  const outName = `${key}.wav`;
  const outPath = path.join(CACHE_DIR, outName);
  try {
    await fs.access(outPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    if (!await renderSpeedAudioWav(inputPath, outPath, options)) return undefined;
  }
  const digest = createHash("sha256").update(await fs.readFile(outPath)).digest("hex");
  return { url: `${prefix}${outName}`, digest, start_frame: 0, end_frame: outputFrames };
}

/**
 * Stage all remote fonts, clip sources, and speed-adjusted
 * audio overrides into the shared local loopback cache so Chromium never
 * hits external URLs directly inside delayRender.
 */
export async function stageVideoSpecSources(
  spec: VideoSpec,
  stageFn: StageSourceFn = stageRemoteSource,
  { prepareSpeedAudio = true }: { prepareSpeedAudio?: boolean } = {},
): Promise<VideoSpec> {
  const isHostStaging = stageFn === stageRemoteSource;
  return {
    ...spec,
    ...(spec.program_assets && { program_assets:Object.fromEntries(await Promise.all(
      Object.entries(spec.program_assets).map(async ([id, asset]) => [id, {...asset,url:await stageFn(asset.url,undefined,asset.digest)}]),
    )) }),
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
              prepareSpeedAudio && isHostStaging &&
              stagedSource &&
              (clip.source_time_curve || (clip.playback_rate ?? 1) !== 1) &&
              (clip.object.kind === "audio" || (clip.object.kind === "video" && !clip.object.muted))
            ) {
              audioOverride = await ensureSpeedAudioOverride(stagedSource, clip, spec.fps);
            }

            let stagedObject = clip.object;
            if (clip.object.kind === "program" && clip.object.video_slots?.length) {
              stagedObject = {
                ...clip.object,
                video_slots: await Promise.all(
                  clip.object.video_slots.map(async (slot) => ({
                    ...slot,
                    url: await stageFn(slot.url, undefined, slot.digest),
                  })),
                ),
              };
            }

            if (stagedSource !== clip.source || audioOverride !== clip.audio_override || stagedObject !== clip.object) {
              return {
                ...clip,
                source: stagedSource,
                object: stagedObject,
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
