import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const requiredFilters = [
  "acompressor", "acrossfade", "adelay", "aeval", "aformat", "alimiter", "afade", "amix", "amovie", "anull", "anullsrc", "apad", "aresample", "asetrate",
  "asetpts", "asplit", "atempo", "atrim", "concat", "ebur128", "equalizer", "highpass", "loudnorm", "lowpass", "sidechaincompress", "volume",
];
const opts = { maxBuffer: 16 * 1024 * 1024 };

async function resolveBinary(name: "ffmpeg" | "ffprobe"): Promise<string> {
  const explicit = process.env[name === "ffmpeg" ? "ROOKIE_FFMPEG" : "ROOKIE_FFPROBE"];
  if (explicit) return explicit.includes(path.sep) ? path.resolve(explicit) : explicit;
  const configured = process.env.FFMPEG_PATH;
  if (!configured) return name;
  const file = process.platform === "win32" ? `${name}.exe` : name;
  if ((await stat(configured)).isDirectory()) return path.resolve(configured, file);
  return name === "ffmpeg" ? path.resolve(configured) : path.resolve(path.dirname(configured), file);
}

async function inspectBinaries() {
  const [ffmpeg, ffprobe] = await Promise.all([resolveBinary("ffmpeg"), resolveBinary("ffprobe")]);
  const [encoders, filters] = await Promise.all([
    exec(ffmpeg, ["-hide_banner", "-encoders"], opts),
    exec(ffmpeg, ["-hide_banner", "-filters"], opts),
    exec(ffprobe, ["-v", "quiet", "-version"], opts),
  ]);
  if (!/^\s*A\S*\s+aac\s/m.test(encoders.stdout)) throw new Error(`${ffmpeg} lacks required native AAC encoder (aac)`);
  const videoEncoders = new Set<string>();
  for (const line of encoders.stdout.split("\n")) {
    const match = /^\s*V\S*\s+(\S+)\s/.exec(line);
    if (match) videoEncoders.add(match[1]);
  }
  const names = new Set(filters.stdout.split("\n").map(line => line.trim().split(/\s+/)[1]));
  const missing = requiredFilters.filter(name => !names.has(name));
  if (missing.length) throw new Error(`${ffmpeg} lacks required audio filters: ${missing.join(", ")}`);
  return { ffmpeg, ffprobe, videoEncoders };
}

// Each host configuration is probed once. Failed checks must be retryable after installation.
let lastConfig: string;
let checked: ReturnType<typeof inspectBinaries> | undefined;
export function mediaBinaries() {
  const config = JSON.stringify([process.env.ROOKIE_FFMPEG, process.env.ROOKIE_FFPROBE, process.env.FFMPEG_PATH, process.env.PATH]);
  if (!checked || config !== lastConfig) {
    lastConfig = config;
    const pending = inspectBinaries();
    checked = pending;
    void pending.catch(() => { if (checked === pending) checked = undefined; });
  }
  return checked;
}

export async function runFfmpeg(args: string[], cwd?: string) {
  return exec((await mediaBinaries()).ffmpeg, ["-nostdin", "-hide_banner", ...args], { ...opts, cwd });
}

export async function runFfprobe(args: string[]) {
  return exec((await mediaBinaries()).ffprobe, args, opts);
}

export const aacOutput = ["-c:a", "aac", "-aac_coder", "fast", "-b:a", "256k", "-ar", "48000", "-ac", "2"];

export class InvalidAudioClock extends Error {}

export interface VerifyAudioOptions {
  requireAudio?: boolean;
  probe?: (videoPath: string) => Promise<string>;
}

async function defaultProbeAudio(videoPath: string): Promise<string> {
  const { stdout } = await runFfprobe(
    ["-v", "error", "-select_streams", "a:0", "-show_entries",
      "stream=sample_rate,time_base,start_pts,duration_ts", "-of", "json", videoPath],
  );
  return stdout;
}

export async function verifyAudioWindow(
  videoPath: string,
  expectedSamples: number,
  stage: "baseline" | "loudnorm" | "mix" | "mux",
  options: VerifyAudioOptions = {},
): Promise<boolean> {
  const clockError = (message: string, cause?: unknown): Error =>
    stage === "baseline"
      ? new InvalidAudioClock(message, cause ? { cause } : undefined)
      : new Error(message, cause ? { cause } : undefined);
  const probe = options.probe ?? defaultProbeAudio;
  let timing: string;
  try {
    timing = await probe(videoPath);
  } catch (err) {
    throw clockError(`${stage}: ffprobe failed while verifying audio clock: ${err instanceof Error ? err.message : String(err)}`, err);
  }
  let parsed: { streams?: unknown };
  try {
    parsed = JSON.parse(timing) as { streams?: unknown };
  } catch (err) {
    throw clockError(`${stage}: malformed ffprobe JSON while verifying audio clock`, err);
  }
  if (!parsed || !Array.isArray(parsed.streams)) {
    throw clockError(`${stage}: ffprobe output missing streams array: ${timing.trim()}`);
  }
  const [track] = parsed.streams as Array<Record<string, unknown> | undefined>;
  if (!track && stage === "baseline") {
    if (options.requireAudio) {
      throw clockError(`baseline: expected a zero-based 48 kHz track of ${expectedSamples} samples; got no audio stream`);
    }
    return false;
  }
  if (track?.sample_rate !== "48000" || track.time_base !== "1/48000" || track.start_pts !== 0 ||
      !Number.isSafeInteger(track.duration_ts) || (track.duration_ts as number) <= 0 || track.duration_ts !== expectedSamples) {
    throw clockError(`${stage}: expected a zero-based 48 kHz track of ${expectedSamples} samples; got ${timing.trim()}`);
  }
  return true;
}
