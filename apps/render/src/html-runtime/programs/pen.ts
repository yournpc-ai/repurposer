import * as motion from "./motion";
import type { VideoSpec } from "@rookie/video-spec";
import rough from "roughjs";
import { canvasOf, checkReadable } from "../media";

declare const ROOKIE_HEAVY: boolean;
const d3 = require("./d3.js");
const libs = { motion, rough, d3 };

export type Surface = SVGSVGElement | HTMLCanvasElement | HTMLDivElement;

export type ProgramTheme = {
  background: string;
  accent: string;
  surface: string;
  text: string;
  muted: string;
  primaryFont: string;
  aspect: "16:9" | "9:16" | "1:1" | "custom";
};

export type SafeArea = { top: number; right: number; bottom: number; left: number };

export type ProgramAudioWord = { text: string; start: number; end: number };

export type ProgramAudio = {
  bpm: number | null;
  beats: readonly number[];
  onsets: readonly number[];
  words: readonly ProgramAudioWord[];
  rms(t?: number): number;
  speechActive(t?: number): boolean;
};

export type TextMeasureOptions = {
  font?: string;
  size?: number;
  weight?: number | string;
  letterSpacing?: number;
};

export type TextMetricsBox = {
  width: number;
  height: number;
  ascent: number;
  descent: number;
};

export type AssetMetaEntry = {
  url: string;
  width: number;
  height: number;
  image: HTMLImageElement;
};

type Timing = {
  width: number;
  height: number;
  fps: number;
  durationFrames: number;
  sceneStartFrame?: number;
  sceneEndFrame?: number;
  assets: Record<string, string>;
  theme?: ProgramTheme;
  rhythm?: VideoSpec["rhythm"];
  audioOffset?: number;
};

export type ProgramContext = Timing & {
  root: Surface | CanvasRenderingContext2D;
  canvas?: HTMLCanvasElement;
  ctx2d?: CanvasRenderingContext2D;
  el: Surface;
  frame: number;
  progress: number;
  localFrame: number;
  localDurationFrames: number;
  localProgress: number;
  time: number;
  localTime: number;
  localDuration: number;
  state: Record<string, unknown>;
  onDispose(fn: () => void): void;
  theme: ProgramTheme;
  safeArea: SafeArea;
  audio: ProgramAudio;
  assetMeta: Record<string, AssetMetaEntry>;
  measureText(text: string, opts?: TextMeasureOptions): TextMetricsBox;
  rand(seed?: number): () => number;
  noise2D(x: number, y: number, seed?: number): number;
  libs: typeof libs & { THREE?: typeof import("three") };
};

export type Paint = (ctx: ProgramContext) => void | string | Promise<void | string>;

export type AuthoredDrawHandle = ((frame: number) => Promise<void>) & { dispose(): void };

export function createSeededRng(seed: number): () => number {
  let s = (seed >>> 0) || 0x9e3779b9;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2D(ix: number, iy: number, seed: number): number {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed | 0, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (((h ^ (h >>> 16)) >>> 0) / 2147483648) - 1;
}

export function deterministicNoise2D(x: number, y: number, seed = 1337): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const n00 = hash2D(ix, iy, seed);
  const n10 = hash2D(ix + 1, iy, seed);
  const n01 = hash2D(ix, iy + 1, seed);
  const n11 = hash2D(ix + 1, iy + 1, seed);
  return (n00 + (n10 - n00) * u) + ((n01 + (n11 - n01) * u) - (n00 + (n10 - n00) * u)) * v;
}

export function computeSafeArea(width: number, height: number): SafeArea {
  if (height > width) {
    return {
      top: Math.round(height * 0.10),
      right: Math.round(width * 0.14),
      bottom: Math.round(height * 0.20),
      left: Math.round(width * 0.06),
    };
  }
  return {
    top: Math.round(height * 0.06),
    right: Math.round(width * 0.06),
    bottom: Math.round(height * 0.08),
    left: Math.round(width * 0.06),
  };
}

export function deriveProgramTheme(spec: Pick<VideoSpec, "width" | "height" | "background" | "style" | "fonts">): ProgramTheme {
  const ratio = spec.width / Math.max(1, spec.height);
  const aspect: ProgramTheme["aspect"] = Math.abs(ratio - 16 / 9) < 0.05 ? "16:9"
    : Math.abs(ratio - 9 / 16) < 0.05 ? "9:16"
    : Math.abs(ratio - 1) < 0.05 ? "1:1"
    : "custom";
  const st = spec.style;
  return {
    background: spec.background || st?.canvas_bg || "#0B0B0D",
    accent: st?.accent || "#FF3B30",
    surface: st?.surface_bg || "#16161A",
    text: st?.ink || "#F5F5F7",
    muted: st?.secondary_ink || "#9A9AA4",
    primaryFont: spec.fonts?.[0]?.family || "Inter",
    aspect,
  };
}

export function buildProgramTiming(
  spec: VideoSpec,
  width: number,
  height: number,
  sceneStartFrame: number,
  sceneEndFrame: number,
  assetIds: readonly string[] = [],
  durationFrames?: number,
  offset = 0,
): Timing {
  const seconds = offset * spec.fps.den / spec.fps.num;
  return {
    width,
    height,
    fps: spec.fps.num / spec.fps.den,
    durationFrames: durationFrames ?? spec.duration_frames,
    sceneStartFrame,
    sceneEndFrame,
    assets: Object.fromEntries(assetIds.map(id => [id, spec.program_assets![id].url])),
    theme: deriveProgramTheme(spec),
    rhythm: spec.rhythm,
    audioOffset: seconds,
  };
}

let measureCanvas: HTMLCanvasElement | undefined;
function browserMeasureText(text: string, opts?: TextMeasureOptions): TextMetricsBox {
  const size = Math.max(1, Number(opts?.size ?? 64));
  const weight = opts?.weight ?? 700;
  const font = opts?.font || "Inter, sans-serif";
  const letterSpacing = Number(opts?.letterSpacing ?? 0);
  if (!measureCanvas && typeof document !== "undefined") {
    measureCanvas = document.createElement("canvas");
  }
  const c2d = measureCanvas?.getContext("2d");
  if (!c2d) {
    const estWidth = Math.max(0, text.length * size * 0.58 + Math.max(0, text.length - 1) * letterSpacing);
    return { width: estWidth, height: size, ascent: size * 0.8, descent: size * 0.2 };
  }
  // Invalid canvas font assignments silently keep the previous call's metrics.
  // Reset first, then accept either a family list or CSS shorthand from authored code.
  c2d.font = `${weight} ${size}px sans-serif`;
  c2d.font = /(?:^|\s)\d+(?:\.\d+)?(?:px|pt|em|rem)(?:\s|\/)/i.test(font)
    ? font : `${weight} ${size}px ${font}`;
  const metrics = c2d.measureText(text);
  const extraSpacing = text.length > 1 ? (text.length - 1) * letterSpacing : 0;
  const ascent = metrics.actualBoundingBoxAscent || size * 0.78;
  const descent = metrics.actualBoundingBoxDescent || size * 0.22;
  return {
    width: Math.max(0, metrics.width + extraSpacing),
    height: Math.max(1, ascent + descent),
    ascent,
    descent,
  };
}

function buildLocalAudio(
  rhythm: VideoSpec["rhythm"] | undefined,
  clipStartS: number,
  clipDurS: number,
  getCurrentLocalTime: () => number,
): ProgramAudio {
  const beats = (rhythm?.beats_s ?? [])
    .filter(t => t >= clipStartS - 1e-4 && t <= clipStartS + clipDurS + 1e-4)
    .map(t => Math.round((t - clipStartS) * 10000) / 10000);
  const onsets = (rhythm?.onsets_s ?? [])
    .filter(t => t >= clipStartS - 1e-4 && t <= clipStartS + clipDurS + 1e-4)
    .map(t => Math.round((t - clipStartS) * 10000) / 10000);
  const words: ProgramAudioWord[] = (rhythm?.speech_words ?? [])
    .filter(w => w.end_s >= clipStartS && w.start_s <= clipStartS + clipDurS)
    .map(w => ({
      text: w.text,
      start: Math.max(0, Math.round((w.start_s - clipStartS) * 10000) / 10000),
      end: Math.min(clipDurS, Math.round((w.end_s - clipStartS) * 10000) / 10000),
    }));
  const env = rhythm?.rms_envelope;
  const envHz = rhythm?.rms_hz ?? 30;
  return {
    bpm: rhythm?.bpm ?? null,
    beats,
    onsets,
    words,
    rms(t?: number) {
      const lt = t ?? getCurrentLocalTime();
      const absT = clipStartS + lt;
      if (env && env.length > 0) {
        const idx = Math.max(0, Math.min(env.length - 1, Math.round(absT * envHz)));
        return env[idx] ?? 0;
      }
      // Clean beat-decay pulse fallback when raw RMS envelope is omitted
      let energy = 0;
      for (const b of beats) {
        const dt = lt - b;
        if (dt >= 0 && dt < 0.35) energy = Math.max(energy, Math.exp(-dt * 9));
      }
      return energy;
    },
    speechActive(t?: number) {
      const lt = t ?? getCurrentLocalTime();
      for (const w of words) {
        if (lt >= w.start && lt <= w.end) return true;
      }
      return false;
    },
  };
}

export function authoredDraw(surface: Surface, kind: string, timing: Timing, render: Paint): AuthoredDrawHandle {
  const canvas = surface instanceof HTMLCanvasElement ? surface : undefined;
  const gpu = kind === "webgl" ? canvasOf(timing.width, timing.height) : undefined;
  const context = canvas?.getContext("2d") ?? undefined;
  const libraries = gpu && ROOKIE_HEAVY ? { ...libs, THREE: require("three") } : libs;
  const assetMeta: Record<string, AssetMetaEntry> = {};
  const images = Promise.all(Object.entries(timing.assets).map(async ([id, url]) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.src = url;
    await image.decode();
    checkReadable(image);
    assetMeta[id] = { url, width: image.naturalWidth || 0, height: image.naturalHeight || 0, image };
  }));
  const sceneStart = timing.sceneStartFrame ?? 0;
  const sceneDur = Math.max(1, (timing.sceneEndFrame ?? timing.durationFrames) - sceneStart);
  const clipStartS = sceneStart / timing.fps - (timing.audioOffset ?? 0);
  const clipDurS = sceneDur / timing.fps;
  const state: Record<string, unknown> = {};
  const disposers: Array<() => void> = [];
  const onDispose = (fn: () => void) => {
    if (typeof fn === "function" && !disposers.includes(fn)) disposers.push(fn);
  };
  const safeArea = computeSafeArea(timing.width, timing.height);
  const theme: ProgramTheme = timing.theme ?? {
    background: "#0B0B0D", accent: "#FF3B30", surface: "#16161A",
    text: "#F5F5F7", muted: "#9A9AA4", primaryFont: "Inter",
    aspect: timing.height > timing.width ? "9:16" : timing.width === timing.height ? "1:1" : "16:9",
  };
  let currentLocalTime = 0;
  const audio = buildLocalAudio(timing.rhythm, clipStartS, clipDurS, () => currentLocalTime);
  const defaultSeed = (sceneStart * 2654435761 + 0x9e3779b9) >>> 0;

  const draw = (async (frame: number) => {
    await images;
    context?.reset();
    // Use a fresh DOM root so frame-specific attributes, styles and children cannot leak.
    const root = gpu ?? context ?? surface.cloneNode(false) as Surface;
    if (!canvas) {
      const child = root as SVGSVGElement | HTMLDivElement;
      child.removeAttribute("data-object-id");
      child.removeAttribute("data-clip-id");
      child.style.zIndex = "";
      surface.replaceChildren(child);
    }
    const localFrame = Math.max(0, frame - sceneStart);
    const localProgress = Math.max(0, Math.min(1, localFrame / Math.max(1, sceneDur - 1)));
    const time = frame / timing.fps;
    currentLocalTime = localFrame / timing.fps;
    const out = await render({
      ...timing,
      root,
      canvas: gpu ?? canvas,
      ctx2d: context,
      el: gpu ?? surface,
      frame,
      progress: Math.min(1, frame / Math.max(1, timing.durationFrames - 1)),
      localFrame,
      localDurationFrames: sceneDur,
      localProgress,
      time,
      localTime: currentLocalTime,
      localDuration: clipDurS,
      state,
      onDispose,
      theme,
      safeArea,
      audio,
      assetMeta,
      measureText: browserMeasureText,
      rand: (seed?: number) => createSeededRng(seed ?? defaultSeed),
      noise2D: (x: number, y: number, seed?: number) => deterministicNoise2D(x, y, seed ?? defaultSeed),
      libs: libraries,
    });
    if (typeof out === "string" && !canvas && out.trim()) {
      const child = root as SVGSVGElement | HTMLDivElement;
      const trimmed = out.trim();
      if (child instanceof SVGSVGElement) {
        const match = trimmed.match(/^<svg\b[^>]*>([\s\S]*)<\/svg>$/i);
        child.innerHTML = match ? match[1] : trimmed;
      } else {
        child.innerHTML = trimmed;
      }
    }
    for (const animation of surface.getAnimations({ subtree: true })) {
      animation.pause();
      animation.currentTime = localFrame * 1000 / timing.fps;
    }
    if (gpu) context!.drawImage(gpu, 0, 0);
    await Promise.all(Array.from(surface.querySelectorAll("img"), image => image.decode()));
  }) as AuthoredDrawHandle;

  draw.dispose = () => {
    for (const fn of disposers.splice(0)) {
      try { fn(); } catch { /* ignore cleanup errors during unmount */ }
    }
  };
  return draw;
}
