import { execFile } from "node:child_process";
import os from "node:os";
import { promisify } from "node:util";
import { mediaBinaries } from "./ffmpeg";
import { angleBackend } from "./html-runtime/cdp";

const exec = promisify(execFile);

export type VideoEncoderId =
  | "h264_videotoolbox"
  | "h264_nvenc"
  | "h264_qsv"
  | "h264_amf"
  | "libx264";

export interface VideoEncoderSpec {
  id: VideoEncoderId;
  hwAccelerated: boolean;
  /** FFmpeg output video codec args (excluding -vf, -pix_fmt, colorspace, timescale). */
  outputArgs: (threads?: number) => string[];
}

export interface HardwareProfile {
  platform: NodeJS.Platform;
  arch: string;
  cpuCount: number;
  memoryGb: number;
  angleBackend: "metal" | "swiftshader";
  videoEncoder: VideoEncoderSpec;
  availableEncoders: VideoEncoderId[];
  chromePoolSize: number;
  pageLimit: number;
}

export interface HardwareSummary {
  platform: NodeJS.Platform;
  arch: string;
  cpu_count: number;
  memory_gb: number;
  angle_backend: "metal" | "swiftshader";
  video_encoder: VideoEncoderId;
  hw_accelerated: boolean;
  available_encoders: VideoEncoderId[];
  chrome_pool_size: number;
  page_limit: number;
}

interface EncoderCandidate {
  id: VideoEncoderId;
  hwAccelerated: boolean;
  buildArgs: (threads: number) => string[];
}

const VALID_ENCODER_IDS = new Set<VideoEncoderId>([
  "h264_videotoolbox",
  "h264_nvenc",
  "h264_qsv",
  "h264_amf",
  "libx264",
]);

function encoderCandidates(platform: NodeJS.Platform): EncoderCandidate[] {
  const vtQuality: EncoderCandidate = {
    id: "h264_videotoolbox",
    hwAccelerated: true,
    buildArgs: () => [
      "-c:v", "h264_videotoolbox",
      "-profile:v", "high",
      "-allow_sw", "0",
      "-q:v", "68",
      "-realtime", "false",
      "-bf", "0",
    ],
  };
  const vtBitrateFallback: EncoderCandidate = {
    id: "h264_videotoolbox",
    hwAccelerated: true,
    buildArgs: () => [
      "-c:v", "h264_videotoolbox",
      "-profile:v", "high",
      "-allow_sw", "0",
      "-b:v", "12M",
      "-bf", "0",
    ],
  };
  const nvenc: EncoderCandidate = {
    id: "h264_nvenc",
    hwAccelerated: true,
    buildArgs: () => [
      "-c:v", "h264_nvenc",
      "-profile:v", "high",
      "-preset", "p4",
      "-tune", "hq",
      "-rc", "vbr",
      "-cq", "19",
      "-b:v", "0",
      "-bf", "0",
    ],
  };
  const qsv: EncoderCandidate = {
    id: "h264_qsv",
    hwAccelerated: true,
    buildArgs: () => [
      "-c:v", "h264_qsv",
      "-profile:v", "high",
      "-global_quality", "19",
      "-bf", "0",
    ],
  };
  const amf: EncoderCandidate = {
    id: "h264_amf",
    hwAccelerated: true,
    buildArgs: () => [
      "-c:v", "h264_amf",
      "-profile:v", "high",
      "-quality", "quality",
      "-rc", "cqp",
      "-qp_i", "18",
      "-qp_p", "18",
      "-bf", "0",
    ],
  };
  const x264: EncoderCandidate = {
    id: "libx264",
    hwAccelerated: false,
    buildArgs: (threads: number) => [
      "-c:v", "libx264",
      "-profile:v", "high",
      "-threads", String(Math.max(2, Math.min(8, Math.round(threads)))),
      "-bf", "0",
      "-preset", "veryfast",
      "-crf", "18",
    ],
  };

  if (platform === "darwin") {
    return [vtQuality, vtBitrateFallback, x264];
  }
  return [nvenc, qsv, amf, x264];
}

function parseBoundedInt(raw: string | undefined, min: number, max: number): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isInteger(n) && n >= min && n <= max ? n : undefined;
}

export function computeChromePoolSize(
  cpuCount = os.availableParallelism ? os.availableParallelism() : os.cpus().length,
  memoryGb = os.totalmem() / (1024 ** 3),
  envRaw = process.env.ROOKIE_CHROME_POOL_SIZE,
): number {
  const configured = parseBoundedInt(envRaw, 1, 8);
  if (configured !== undefined) return configured;
  if (cpuCount >= 16 && memoryGb >= 32) return 3;
  if (cpuCount >= 12 && memoryGb >= 24) return 2;
  return 1;
}

export function computePageLimit(
  chromePoolSize = computeChromePoolSize(),
  cpuCount = os.availableParallelism ? os.availableParallelism() : os.cpus().length,
  memoryGb = os.totalmem() / (1024 ** 3),
  envRaw = process.env.ROOKIE_RENDER_PAGE_LIMIT,
): number {
  const configured = parseBoundedInt(envRaw, 1, 12);
  if (configured !== undefined) return configured;
  if (chromePoolSize >= 3 && cpuCount >= 16 && memoryGb >= 32) return 8;
  if (chromePoolSize >= 2 && cpuCount >= 12 && memoryGb >= 24) return 5;
  return 3;
}

async function testEncoderCandidate(ffmpeg: string, candidate: EncoderCandidate, defaultThreads: number): Promise<boolean> {
  try {
    await exec(
      ffmpeg,
      [
        "-nostdin",
        "-hide_banner",
        "-v", "error",
        "-f", "lavfi",
        "-i", "color=c=black:s=64x64:r=30",
        "-frames:v", "2",
        ...candidate.buildArgs(defaultThreads),
        "-pix_fmt", "yuv420p",
        "-color_primaries", "bt709",
        "-color_trc", "bt709",
        "-colorspace", "bt709",
        "-f", "null",
        "-",
      ],
      { timeout: 6_000, maxBuffer: 2 * 1024 * 1024 },
    );
    return true;
  } catch {
    return false;
  }
}

async function inspectHardware(): Promise<HardwareProfile> {
  const platform = process.platform;
  const arch = process.arch;
  const cpuCount = os.availableParallelism ? os.availableParallelism() : os.cpus().length;
  const memoryGb = Math.round((os.totalmem() / (1024 ** 3)) * 10) / 10;
  const chromePoolSize = computeChromePoolSize(cpuCount, memoryGb);
  const pageLimit = computePageLimit(chromePoolSize, cpuCount, memoryGb);
  const defaultThreads = Math.max(2, Math.min(6, Math.floor(cpuCount / Math.max(1, chromePoolSize))));

  const { ffmpeg, videoEncoders } = await mediaBinaries();
  const requested = process.env.ROOKIE_VIDEO_ENCODER?.trim().toLowerCase();
  if (requested && requested !== "auto" && !VALID_ENCODER_IDS.has(requested as VideoEncoderId)) {
    throw new Error(`Unsupported ROOKIE_VIDEO_ENCODER: ${requested}`);
  }

  const candidates = encoderCandidates(platform).filter((c) => {
    if (!videoEncoders.has(c.id)) return false;
    if (requested && requested !== "auto") return c.id === requested;
    return true;
  });

  const availableEncoders: VideoEncoderId[] = [];
  let selected: EncoderCandidate | undefined;

  for (const candidate of candidates) {
    if (availableEncoders.includes(candidate.id)) continue;
    const ok = await testEncoderCandidate(ffmpeg, candidate, defaultThreads);
    if (ok) {
      availableEncoders.push(candidate.id);
      if (!selected) selected = candidate;
    }
  }

  if (!selected) {
    if (requested && requested !== "auto") {
      throw new Error(`Requested ROOKIE_VIDEO_ENCODER=${requested} is unavailable or failed self-test on ${platform}/${arch}`);
    }
    throw new Error(`No usable H.264 video encoder found in ${ffmpeg}`);
  }

  return {
    platform,
    arch,
    cpuCount,
    memoryGb,
    angleBackend: angleBackend(),
    videoEncoder: {
      id: selected.id,
      hwAccelerated: selected.hwAccelerated,
      outputArgs: (threads = defaultThreads) => selected!.buildArgs(threads),
    },
    availableEncoders,
    chromePoolSize,
    pageLimit,
  };
}

let cachedConfigKey = "";
let cachedProfile: Promise<HardwareProfile> | undefined;

export function detectHardware(): Promise<HardwareProfile> {
  const key = JSON.stringify([
    process.env.ROOKIE_FFMPEG,
    process.env.ROOKIE_FFPROBE,
    process.env.FFMPEG_PATH,
    process.env.PATH,
    process.env.ROOKIE_VIDEO_ENCODER,
    process.env.ROOKIE_CHROME_POOL_SIZE,
    process.env.ROOKIE_RENDER_PAGE_LIMIT,
    process.env.ROOKIE_ANGLE_BACKEND,
  ]);
  if (!cachedProfile || cachedConfigKey !== key) {
    cachedConfigKey = key;
    const pending = inspectHardware();
    cachedProfile = pending;
    void pending.catch(() => {
      if (cachedProfile === pending) cachedProfile = undefined;
    });
  }
  return cachedProfile;
}

export function summarizeHardware(profile: HardwareProfile): HardwareSummary {
  return {
    platform: profile.platform,
    arch: profile.arch,
    cpu_count: profile.cpuCount,
    memory_gb: profile.memoryGb,
    angle_backend: profile.angleBackend,
    video_encoder: profile.videoEncoder.id,
    hw_accelerated: profile.videoEncoder.hwAccelerated,
    available_encoders: profile.availableEncoders,
    chrome_pool_size: profile.chromePoolSize,
    page_limit: profile.pageLimit,
  };
}
