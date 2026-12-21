import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { aacOutput, runFfmpeg, verifyAudioWindow } from "./ffmpeg";
export { InvalidAudioClock, verifyAudioWindow, type VerifyAudioOptions } from "./ffmpeg";
export { buildSpeedAudioFilterChain, renderSpeedAudioWav } from "./speed-audio";

const LOUDNORM_TARGET = "I=-16:TP=-1.5:LRA=11";

export async function encodeBaselineMp4(input: string, output: string): Promise<void> {
  await runFfmpeg(
    ["-v", "error", "-i", input, "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "copy",
      ...aacOutput,
      "-movie_timescale", "48000", "-movflags", "+faststart", output],
  );
}

interface LoudnormMeasure {
  input_i: string;
  input_tp: string;
  input_lra: string;
  input_thresh: string;
  target_offset: string;
}

export async function normalizeLoudness(
  videoPath: string,
  expectedSamples: number,
  options: { requireAudio?: boolean } = {},
): Promise<void> {
  if (!await verifyAudioWindow(videoPath, expectedSamples, "baseline", options)) return;
  const measure = await runFfmpeg(
    ["-hide_banner", "-nostats", "-i", videoPath, "-vn", "-af", `loudnorm=${LOUDNORM_TARGET}:print_format=json`, "-f", "null", "-"],
  );
  const jsonStart = measure.stderr.lastIndexOf("{");
  const jsonEnd = measure.stderr.lastIndexOf("}");
  if (jsonStart < 0 || jsonEnd <= jsonStart) throw new Error("loudnorm measure: no JSON block in ffmpeg output");
  const m = JSON.parse(measure.stderr.slice(jsonStart, jsonEnd + 1)) as LoudnormMeasure;
  if (m.input_i === "-inf") return;
  // Give dynamic loudnorm lookahead past the cut, then keep only the presentation window.
  const trim = `atrim=end_sample=${expectedSamples}`;
  const filter =
    `${trim},apad,loudnorm=${LOUDNORM_TARGET}` +
    `:measured_I=${m.input_i}:measured_TP=${m.input_tp}` +
    `:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}` +
    `:offset=${m.target_offset}:linear=true:print_format=summary,aresample=48000,${trim}`;
  const tmpPath = path.join(path.dirname(videoPath), `.${randomUUID()}.mp4`);
  try {
    await runFfmpeg(["-nostats", "-i", videoPath, "-c:v", "copy", "-af", filter,
      ...aacOutput, "-movie_timescale", "48000", "-movflags", "+faststart", tmpPath]);
    await verifyAudioWindow(tmpPath, expectedSamples, "loudnorm");
    await fs.rename(tmpPath, videoPath);
  } finally {
    await fs.rm(tmpPath, { force: true });
  }
}

export async function attachCoverArtToMp4(videoPath: string, coverImagePath: string): Promise<void> {
  const ext = path.extname(coverImagePath).toLowerCase();
  const coverCodec = ext === ".jpg" || ext === ".jpeg" ? "copy" : ext === ".png" ? "copy" : "png";
  const tmpPath = path.join(path.dirname(videoPath), `.cover-${randomUUID()}.mp4`);
  try {
    await runFfmpeg([
      "-v", "error", "-y",
      "-i", videoPath,
      "-i", coverImagePath,
      "-map", "0:v:0",
      "-map", "0:a?",
      "-map", "1:v:0",
      "-c:v:0", "copy",
      "-c:a", "copy",
      "-c:v:1", coverCodec,
      "-disposition:v:1", "attached_pic",
      "-movflags", "+faststart",
      tmpPath,
    ]);
    await fs.rename(tmpPath, videoPath);
  } finally {
    await fs.rm(tmpPath, { force: true });
  }
}

export { cachedFourBusAudio, mixFourBusAudio, muxVideoWithCachedAudio } from "./four-bus";
