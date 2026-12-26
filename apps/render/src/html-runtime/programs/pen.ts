import * as motion from "./motion";
import { SOURCE_TICKS_PER_SECOND, type SubtitleCue, type SubtitleStyle, type VideoSpec } from "@rookie/video-spec";
import rough from "roughjs";
import { canvasOf, checkReadable, mediaEvent } from "../media";
import { findActiveSubtitleCue, parseInlineHighlight, stripInlineHighlight, type InlineSegment } from "../subtitle-layer";
import { buildStudioEnv, isModelAssetUrl, normalizeModelGroup, type ProgramModelEntry, type StudioEnvPreset } from "./three-helpers";

declare const ROOKIE_HEAVY: boolean;
const d3 = require("./d3.js");
const libs = { motion, rough, d3 };

export type Surface = HTMLDivElement;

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

export type ProgramVideoEntry = {
  url: string;
  width: number;
  height: number;
  source: HTMLImageElement | HTMLVideoElement;
  currentTime: number;
};

export type ProgramVideoSlotSpec = {
  name: string;
  url: string;
  digest: string;
  start_frame: number;
  end_frame?: number;
  playback_rate: number;
  loop: boolean;
};

export type ProgramSubtitleCue = {
  cue_id: string;
  start_s: number;
  end_s: number;
  text: string;
  plainText: string;
  lines: readonly (readonly InlineSegment[])[];
  words: readonly ProgramAudioWord[];
};

export type ProgramSubtitles = {
  active: ProgramSubtitleCue | null;
  cues: readonly ProgramSubtitleCue[];
  style: SubtitleStyle | null;
  renderMode: "builtin" | "program" | null;
};

type Timing = {
  width: number;
  height: number;
  fps: number;
  fpsRat?: { num: number; den: number };
  durationFrames: number;
  sceneStartFrame?: number;
  sceneEndFrame?: number;
  assets: Record<string, string>;
  videoSlots?: readonly ProgramVideoSlotSpec[];
  vars?: Readonly<Record<string, string>>;
  theme?: ProgramTheme;
  rhythm?: VideoSpec["rhythm"];
  subtitleTrack?: VideoSpec["subtitles"];
  audioOffset?: number;
};

export type SpringOptions = {
  stiffness?: number;
  damping?: number;
  mass?: number;
  bounce?: number;
  visualDuration?: number;
};

export type KeyframesOptions = {
  ease?: string | ((t: number) => number);
  clamp?: boolean;
};

export type ProgramContext = Timing & {
  root: HTMLDivElement;
  el: HTMLDivElement;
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
  createStudioEnv?: (renderer: unknown, preset?: StudioEnvPreset) => import("three").Texture;
  getThreeRenderer?: (canvasOrOpts?: HTMLCanvasElement | Record<string, unknown>, opts?: Record<string, unknown>) => import("three").WebGLRenderer;
  getWebGPURenderer?: (canvasOrOpts?: HTMLCanvasElement | Record<string, unknown>, opts?: Record<string, unknown>) => Promise<Record<string, unknown>>;
  theme: ProgramTheme;
  safeArea: SafeArea;
  audio: ProgramAudio;
  subtitles: ProgramSubtitles;
  assetMeta: Record<string, AssetMetaEntry>;
  models: Record<string, ProgramModelEntry>;
  videos: Record<string, ProgramVideoEntry>;
  vars: Readonly<Record<string, string>>;
  measureText(text: string, opts?: TextMeasureOptions): TextMetricsBox;
  spring(delaySec?: number, opts?: SpringOptions): number;
  mixColor(from: string, to: string, progress: number): string;
  keyframes(times: readonly number[], values: readonly number[], opts?: KeyframesOptions): number;
  rand(seed?: number): () => number;
  noise2D(x: number, y: number, seed?: number): number;
  libs: typeof libs & {
    THREE?: typeof import("three");
    THREE_WEBGPU?: Record<string, unknown>;
    TSL?: Record<string, unknown>;
    RoomEnvironment?: typeof import("three/examples/jsm/environments/RoomEnvironment.js").RoomEnvironment;
    RoundedBoxGeometry?: typeof import("three/examples/jsm/geometries/RoundedBoxGeometry.js").RoundedBoxGeometry;
    GLTFLoader?: typeof import("three/examples/jsm/loaders/GLTFLoader.js").GLTFLoader;
    EffectComposer?: typeof import("three/examples/jsm/postprocessing/EffectComposer.js").EffectComposer;
    RenderPass?: typeof import("three/examples/jsm/postprocessing/RenderPass.js").RenderPass;
    UnrealBloomPass?: typeof import("three/examples/jsm/postprocessing/UnrealBloomPass.js").UnrealBloomPass;
    BokehPass?: typeof import("three/examples/jsm/postprocessing/BokehPass.js").BokehPass;
    OutputPass?: typeof import("three/examples/jsm/postprocessing/OutputPass.js").OutputPass;
    ShaderPass?: typeof import("three/examples/jsm/postprocessing/ShaderPass.js").ShaderPass;
    mergeGeometries?: typeof import("three/examples/jsm/utils/BufferGeometryUtils.js").mergeGeometries;
  };
};

const _springCache = new Map<string, ReturnType<typeof motion.spring>>();
const _EASE_BY_NAME: Record<string, (t: number) => number> = {
  easeIn: motion.easeIn,
  easeOut: motion.easeOut,
  easeInOut: motion.easeInOut,
  circIn: motion.circIn,
  circOut: motion.circOut,
  circInOut: motion.circInOut,
  backIn: motion.backIn,
  backOut: motion.backOut,
  backInOut: motion.backInOut,
  anticipate: motion.anticipate,
};

function sampleSpringAt(localTime: number, delaySec = 0, opts?: SpringOptions): number {
  const dt = localTime - (Number.isFinite(delaySec) ? delaySec : 0);
  if (dt <= 0) return 0;
  const spec = opts && typeof opts === "object" ? opts : { stiffness: 260, damping: 24, mass: 1 };
  const key = JSON.stringify(spec);
  let gen = _springCache.get(key);
  if (!gen) {
    gen = motion.spring({ keyframes: [0, 1], ...(spec as Record<string, unknown>) });
    if (_springCache.size >= 64) _springCache.delete(_springCache.keys().next().value!);
    _springCache.set(key, gen);
  }
  const res = gen.next(dt * 1000);
  return Number.isFinite(res.value) ? res.value : 1;
}

function sampleMixColor(from: string, to: string, progress: number): string {
  const p = motion.clamp(0, 1, Number.isFinite(progress) ? progress : 0);
  return String(motion.mixColor(from, to)(p));
}

function sampleKeyframesAt(
  localTime: number,
  times: readonly number[],
  values: readonly number[],
  opts?: KeyframesOptions,
): number {
  const resolvedEase =
    typeof opts?.ease === "string"
      ? _EASE_BY_NAME[opts.ease] ?? motion.easeOut
      : opts?.ease;
  const fn = motion.transform(
    [...times],
    [...values],
    {
      ...(resolvedEase ? { ease: resolvedEase } : {}),
      ...(opts?.clamp !== undefined ? { clamp: opts.clamp } : {}),
    },
  );
  return fn(localTime);
}

export type Paint = (ctx: ProgramContext) => void | string | Promise<void | string>;

export type AuthoredDrawHandle = ((frame: number, slotOverrides?: Record<string, string>) => Promise<void>) & { dispose(): void };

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
  videoSlots: readonly ProgramVideoSlotSpec[] = [],
  templateVars?: Readonly<Record<string, string>>,
): Timing {
  const seconds = offset * spec.fps.den / spec.fps.num;
  return {
    width,
    height,
    fps: spec.fps.num / spec.fps.den,
    fpsRat: spec.fps,
    durationFrames: durationFrames ?? spec.duration_frames,
    sceneStartFrame,
    sceneEndFrame,
    assets: Object.fromEntries(assetIds.map(id => [id, spec.program_assets![id].url])),
    ...(videoSlots.length ? { videoSlots } : {}),
    ...(templateVars && Object.keys(templateVars).length ? { vars: Object.freeze({ ...templateVars }) } : {}),
    theme: deriveProgramTheme(spec),
    rhythm: spec.rhythm,
    subtitleTrack: spec.subtitles,
    audioOffset: seconds,
  };
}

function toProgramSubtitleCue(cue: SubtitleCue): ProgramSubtitleCue {
  const rawLines = cue.text.replace(/\r\n?/g, "\n").split("\n").filter((l) => l.length > 0);
  return {
    cue_id: cue.cue_id,
    start_s: cue.start_s,
    end_s: cue.end_s,
    text: cue.text,
    plainText: stripInlineHighlight(cue.text),
    lines: rawLines.map((line) => parseInlineHighlight(line)),
    words: (cue.words ?? []).map((w) => ({ text: w.text, start: w.start_s, end: w.end_s })),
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

export function authoredDraw(
  surface: HTMLDivElement,
  timing: Timing,
  render: Paint,
  offline = false,
): AuthoredDrawHandle {
  const heavyLibs = ROOKIE_HEAVY
    ? {
        THREE: require("three") as typeof import("three"),
        THREE_WEBGPU: require("three/webgpu") as Record<string, unknown>,
        TSL: {
          ...(require("three/tsl") as Record<string, unknown>),
          bloom: (require("three/examples/jsm/tsl/display/BloomNode.js") as Record<string, unknown>).bloom,
          dof: (require("three/examples/jsm/tsl/display/DepthOfFieldNode.js") as Record<string, unknown>).dof,
          chromaticAberration: (require("three/examples/jsm/tsl/display/ChromaticAberrationNode.js") as Record<string, unknown>).chromaticAberration,
          film: (require("three/examples/jsm/tsl/display/FilmNode.js") as Record<string, unknown>).film,
        },
        RoomEnvironment: (
          require("three/examples/jsm/environments/RoomEnvironment.js") as typeof import("three/examples/jsm/environments/RoomEnvironment.js")
        ).RoomEnvironment,
        RoundedBoxGeometry: (
          require("three/examples/jsm/geometries/RoundedBoxGeometry.js") as typeof import("three/examples/jsm/geometries/RoundedBoxGeometry.js")
        ).RoundedBoxGeometry,
        GLTFLoader: (
          require("three/examples/jsm/loaders/GLTFLoader.js") as typeof import("three/examples/jsm/loaders/GLTFLoader.js")
        ).GLTFLoader,
        EffectComposer: (
          require("three/examples/jsm/postprocessing/EffectComposer.js") as typeof import("three/examples/jsm/postprocessing/EffectComposer.js")
        ).EffectComposer,
        RenderPass: (
          require("three/examples/jsm/postprocessing/RenderPass.js") as typeof import("three/examples/jsm/postprocessing/RenderPass.js")
        ).RenderPass,
        UnrealBloomPass: (
          require("three/examples/jsm/postprocessing/UnrealBloomPass.js") as typeof import("three/examples/jsm/postprocessing/UnrealBloomPass.js")
        ).UnrealBloomPass,
        BokehPass: (
          require("three/examples/jsm/postprocessing/BokehPass.js") as typeof import("three/examples/jsm/postprocessing/BokehPass.js")
        ).BokehPass,
        OutputPass: (
          require("three/examples/jsm/postprocessing/OutputPass.js") as typeof import("three/examples/jsm/postprocessing/OutputPass.js")
        ).OutputPass,
        ShaderPass: (
          require("three/examples/jsm/postprocessing/ShaderPass.js") as typeof import("three/examples/jsm/postprocessing/ShaderPass.js")
        ).ShaderPass,
        mergeGeometries: (
          require("three/examples/jsm/utils/BufferGeometryUtils.js") as typeof import("three/examples/jsm/utils/BufferGeometryUtils.js")
        ).mergeGeometries,
      }
    : undefined;
  const libraries = heavyLibs ? { ...libs, ...heavyLibs } : libs;
  const assetMeta: Record<string, AssetMetaEntry> = {};
  const models: Record<string, ProgramModelEntry> = {};
  const decodeImage = async (url: string): Promise<HTMLImageElement> => {
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      const image = new Image();
      image.crossOrigin = "anonymous";
      image.src = url;
      try {
        await image.decode();
        checkReadable(image);
        return image;
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError;
  };
  const assetsReady = Promise.all(Object.entries(timing.assets).map(async ([id, url]) => {
    if (isModelAssetUrl(url)) {
      if (!heavyLibs) throw new Error("3D model asset requires heavy3d runtime: " + id);
      const loader = new heavyLibs.GLTFLoader();
      const inlineEl = typeof document !== "undefined"
        ? document.querySelector(`script[data-rookie-model="${url.replaceAll('"', '\\"')}"]`)
        : null;
      let gltf: import("three/examples/jsm/loaders/GLTFLoader.js").GLTF;
      if (inlineEl && inlineEl.textContent) {
        const binStr = atob(inlineEl.textContent.trim());
        const bytes = new Uint8Array(binStr.length);
        for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
        // Under strict connect-src 'none' CSP, GLTFLoader's default ImageBitmapLoader calls fetch(blob:...)
        // and silently falls back to untextured clay. Shadowing createImageBitmap makes GLTFLoader use
        // TextureLoader (<img src="blob:...">), which obeys img-src blob: and loads all PBR textures cleanly.
        const g = globalThis as unknown as { createImageBitmap?: unknown };
        const savedCIB = g.createImageBitmap;
        g.createImageBitmap = undefined;
        try {
          gltf = await loader.parseAsync(bytes.buffer, "");
        } finally {
          g.createImageBitmap = savedCIB;
        }
      } else {
        gltf = await loader.loadAsync(url);
      }
      const rootScene = gltf.scene;
      const box = new heavyLibs.THREE.Box3().setFromObject(rootScene);
      const sz = box.getSize(new heavyLibs.THREE.Vector3());
      models[id] = {
        url,
        scene: rootScene,
        size: { x: sz.x, y: sz.y, z: sz.z },
        clone: (targetSize = 1.0) => normalizeModelGroup(heavyLibs.THREE, rootScene, targetSize),
      };
      return;
    }
    const image = await decodeImage(url);
    assetMeta[id] = { url, width: image.naturalWidth || 0, height: image.naturalHeight || 0, image };
  }));
  const slots = timing.videoSlots ?? [];
  const plateCache = new Map<string, HTMLImageElement>();
  const liveVideos: Array<{ slot: ProgramVideoSlotSpec; video: HTMLVideoElement; loaded: Promise<void> }> = [];
  if (!offline && slots.length > 0) {
    for (const slot of slots) {
      const video = document.createElement("video");
      video.crossOrigin = "anonymous";
      video.muted = true;
      video.playsInline = true;
      video.preload = "auto";
      const loaded = mediaEvent(video, "loadeddata", () => { video.src = slot.url; })
        .then(() => checkReadable(video));
      liveVideos.push({ slot, video, loaded });
    }
  }
  const fpsNum = timing.fpsRat?.num ?? timing.fps;
  const fpsDen = timing.fpsRat?.den ?? 1;
  async function loadPlate(url: string): Promise<HTMLImageElement> {
    const cached = plateCache.get(url);
    if (cached) return cached;
    const img = await decodeImage(url);
    if (plateCache.size >= 64) {
      const oldest = plateCache.keys().next().value;
      if (oldest !== undefined) plateCache.delete(oldest);
    }
    plateCache.set(url, img);
    return img;
  }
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

  const createStudioEnv = heavyLibs
    ? (renderer: unknown, preset: StudioEnvPreset = "neutral_studio") => {
        const isWebGPU = Boolean(renderer && typeof renderer === "object" && (renderer as { isWebGPURenderer?: boolean }).isWebGPURenderer);
        const threeMod = (isWebGPU ? heavyLibs.THREE_WEBGPU : heavyLibs.THREE) as typeof import("three");
        const envTex = buildStudioEnv(threeMod, heavyLibs.RoomEnvironment, renderer, preset);
        onDispose(() => envTex.dispose());
        return envTex;
      }
    : undefined;
  const getWebGPURenderer = heavyLibs
    ? async (canvasOrOpts?: HTMLCanvasElement | Record<string, unknown>, maybeOpts?: Record<string, unknown>) => {
        const key = "__rookie_webgpu_renderer__";
        const explicitCanvas = canvasOrOpts instanceof HTMLCanvasElement ? canvasOrOpts : undefined;
        const opts: Record<string, unknown> | undefined = explicitCanvas
          ? maybeOpts
          : (canvasOrOpts && typeof canvasOrOpts === "object" ? (canvasOrOpts as Record<string, unknown>) : maybeOpts);
        let entry = state[key] as { canvas: HTMLCanvasElement; renderer: Record<string, unknown> } | undefined;
        let targetCanvas = explicitCanvas ?? entry?.canvas;
        if (!targetCanvas) {
          targetCanvas = document.createElement("canvas");
          targetCanvas.width = Math.max(1, Math.round(timing.width));
          targetCanvas.height = Math.max(1, Math.round(timing.height));
          targetCanvas.style.cssText = "display:block;width:100%;height:100%;";
        }
        if (entry && explicitCanvas && entry.canvas !== explicitCanvas) {
          // Reuse the warm WebGPURenderer context instead of calling dispose() (which triggers
          // WEBGL_lose_context and fails capture). Swap the cached canvas into the new DOM slot.
          if (explicitCanvas.width > 0) entry.canvas.width = explicitCanvas.width;
          if (explicitCanvas.height > 0) entry.canvas.height = explicitCanvas.height;
          if (explicitCanvas.style.cssText) entry.canvas.style.cssText = explicitCanvas.style.cssText;
          if (explicitCanvas.className) entry.canvas.className = explicitCanvas.className;
          if (explicitCanvas.parentNode) explicitCanvas.replaceWith(entry.canvas);
          targetCanvas = entry.canvas;
        } else if (!entry) {
          const WebGPURendererCtor = heavyLibs.THREE_WEBGPU.WebGPURenderer as new (p: Record<string, unknown>) => Record<string, unknown>;
          const renderer = new WebGPURendererCtor({
            canvas: targetCanvas,
            alpha: true,
            antialias: true,
            forceWebGL: true,
            ...(opts && typeof opts === "object" ? opts : {}),
          });
          renderer.toneMapping = heavyLibs.THREE_WEBGPU.ACESFilmicToneMapping;
          renderer.toneMappingExposure =
            typeof opts?.toneMappingExposure === "number" ? opts.toneMappingExposure : 1.0;
          if (renderer.shadowMap && typeof renderer.shadowMap === "object") {
            (renderer.shadowMap as { enabled: boolean }).enabled = true;
          }
          await (renderer as { init: () => Promise<void> }).init();
          entry = { canvas: targetCanvas, renderer };
          state[key] = entry;
          onDispose(() => {
            if ((state[key] as typeof entry)?.renderer === renderer) delete state[key];
            if (typeof (renderer as { dispose?: () => void }).dispose === "function") {
              (renderer as { dispose: () => void }).dispose();
            }
          });
        }
        const w = Math.max(1, targetCanvas.width || timing.width);
        const h = Math.max(1, targetCanvas.height || timing.height);
        (entry.renderer as { setPixelRatio: (n: number) => void; setSize: (w: number, h: number, u: boolean) => void }).setPixelRatio(1);
        (entry.renderer as { setSize: (w: number, h: number, u: boolean) => void }).setSize(w, h, false);
        return entry.renderer;
      }
    : undefined;
  const getThreeRenderer = heavyLibs
    ? (canvasOrOpts?: HTMLCanvasElement | Record<string, unknown>, maybeOpts?: Record<string, unknown>) => {
        const key = "__rookie_three_renderer__";
        const explicitCanvas = canvasOrOpts instanceof HTMLCanvasElement ? canvasOrOpts : undefined;
        const opts: Record<string, unknown> | undefined = explicitCanvas
          ? maybeOpts
          : (canvasOrOpts && typeof canvasOrOpts === "object" ? (canvasOrOpts as Record<string, unknown>) : maybeOpts);
        let entry = state[key] as { canvas: HTMLCanvasElement; renderer: import("three").WebGLRenderer } | undefined;
        let targetCanvas = explicitCanvas ?? entry?.canvas;
        if (!targetCanvas) {
          targetCanvas = document.createElement("canvas");
          targetCanvas.width = Math.max(1, Math.round(timing.width));
          targetCanvas.height = Math.max(1, Math.round(timing.height));
          targetCanvas.style.cssText = "display:block;width:100%;height:100%;";
        }
        if (entry && explicitCanvas && entry.canvas !== explicitCanvas) {
          if (explicitCanvas.width > 0) entry.canvas.width = explicitCanvas.width;
          if (explicitCanvas.height > 0) entry.canvas.height = explicitCanvas.height;
          if (explicitCanvas.style.cssText) entry.canvas.style.cssText = explicitCanvas.style.cssText;
          if (explicitCanvas.className) entry.canvas.className = explicitCanvas.className;
          if (explicitCanvas.parentNode) explicitCanvas.replaceWith(entry.canvas);
          targetCanvas = entry.canvas;
        } else if (!entry) {
          const renderer = new heavyLibs.THREE.WebGLRenderer({
            canvas: targetCanvas,
            alpha: true,
            antialias: true,
            preserveDrawingBuffer: true,
            ...(opts && typeof opts === "object" ? opts : {}),
          });
          renderer.toneMapping = heavyLibs.THREE.ACESFilmicToneMapping;
          renderer.toneMappingExposure =
            typeof opts?.toneMappingExposure === "number" ? opts.toneMappingExposure : 1.0;
          renderer.shadowMap.enabled = true;
          renderer.shadowMap.type = heavyLibs.THREE.PCFSoftShadowMap;
          entry = { canvas: targetCanvas, renderer };
          state[key] = entry;
          onDispose(() => {
            if ((state[key] as typeof entry)?.renderer === renderer) delete state[key];
            renderer.dispose();
          });
        }
        const w = Math.max(1, targetCanvas.width || timing.width);
        const h = Math.max(1, targetCanvas.height || timing.height);
        entry.renderer.setPixelRatio(1);
        entry.renderer.setSize(w, h, false);
        return entry.renderer;
      }
    : undefined;

  const subTrack = timing.subtitleTrack;
  const subCues: readonly ProgramSubtitleCue[] = subTrack ? subTrack.cues.map(toProgramSubtitleCue) : [];
  const subCuesById = new Map(subCues.map((c) => [c.cue_id, c]));

  const draw = (async (frame: number, slotOverrides?: Record<string, string>) => {
    await assetsReady;
    // Use a fresh DOM root so frame-specific attributes, styles and children cannot leak.
    const root = surface.cloneNode(false) as HTMLDivElement;
    root.removeAttribute("data-object-id");
    root.removeAttribute("data-clip-id");
    root.style.zIndex = "";
    surface.replaceChildren(root);
    const localFrame = Math.max(0, frame - sceneStart);
    const localProgress = Math.max(0, Math.min(1, localFrame / Math.max(1, sceneDur - 1)));
    const time = frame / timing.fps;
    currentLocalTime = localFrame / timing.fps;

    const videos: Record<string, ProgramVideoEntry> = {};
    if (slots.length > 0) {
      await Promise.all(slots.map(async (slot, idx) => {
        const startTicks = Math.round(slot.start_frame * SOURCE_TICKS_PER_SECOND * fpsDen / fpsNum);
        const elapsedTicks = Math.round(localFrame * slot.playback_rate * SOURCE_TICKS_PER_SECOND * fpsDen / fpsNum);
        const overrideUrl = slotOverrides?.[slot.name];
        if (overrideUrl || offline) {
          if (!overrideUrl) throw new Error("Missing verified video slot frame override for " + slot.name);
          const img = await loadPlate(overrideUrl);
          const declaredEndTicks = slot.end_frame !== undefined
            ? Math.round(slot.end_frame * SOURCE_TICKS_PER_SECOND * fpsDen / fpsNum)
            : undefined;
          let targetTicks = startTicks + elapsedTicks;
          if (declaredEndTicks !== undefined) {
            const spanTicks = Math.max(1, declaredEndTicks - startTicks);
            targetTicks = slot.loop
              ? startTicks + (elapsedTicks % spanTicks)
              : Math.min(startTicks + elapsedTicks, Math.max(startTicks, declaredEndTicks - 1));
          }
          videos[slot.name] = {
            url: overrideUrl,
            width: img.naturalWidth || 0,
            height: img.naturalHeight || 0,
            source: img,
            currentTime: targetTicks / SOURCE_TICKS_PER_SECOND,
          };
          return;
        }
        const live = liveVideos[idx];
        await live.loaded;
        const video = live.video;
        const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
        const mediaDurTicks = dur > 0 ? Math.round(dur * SOURCE_TICKS_PER_SECOND) : 0;
        const declaredEndTicks = slot.end_frame !== undefined
          ? Math.round(slot.end_frame * SOURCE_TICKS_PER_SECOND * fpsDen / fpsNum)
          : mediaDurTicks;
        const endTicks = mediaDurTicks > 0 ? Math.min(mediaDurTicks, declaredEndTicks) : declaredEndTicks;
        const spanTicks = Math.max(1, endTicks - startTicks);
        const maxTick = Math.max(startTicks, Math.min(mediaDurTicks > 0 ? mediaDurTicks - 1 : endTicks - 1, endTicks - 1));
        const rawTick = slot.loop
          ? startTicks + (elapsedTicks % spanTicks)
          : (endTicks > 0 ? Math.min(startTicks + elapsedTicks, maxTick) : startTicks + elapsedTicks);
        const tick = Math.max(0, mediaDurTicks > 0 ? Math.min(rawTick, Math.max(0, mediaDurTicks - 1)) : rawTick);
        const rawSeconds = tick / SOURCE_TICKS_PER_SECOND;
        const maxPlayable = dur > 0 ? Math.max(0, dur - 1e-3) : rawSeconds;
        const seconds = Math.max(0, Math.min(rawSeconds, maxPlayable));
        const target = seconds === 0 ? 0 : (dur > 0 ? Math.min(seconds + 1e-6, dur - 1e-6) : seconds + 1e-6);
        if (Math.abs(video.currentTime - target) > 1.1e-6) {
          await mediaEvent(video, "seeked", () => { video.currentTime = target; });
        }
        videos[slot.name] = {
          url: slot.url,
          width: video.videoWidth || 0,
          height: video.videoHeight || 0,
          source: video,
          currentTime: seconds,
        };
      }));
    }

    const activeRawCue = subTrack ? findActiveSubtitleCue(subTrack.cues, time) : null;
    const subtitles: ProgramSubtitles = {
      active: activeRawCue ? (subCuesById.get(activeRawCue.cue_id) ?? toProgramSubtitleCue(activeRawCue)) : null,
      cues: subCues,
      style: subTrack?.style ?? null,
      renderMode: subTrack?.render_mode ?? null,
    };

    const out = await render({
      ...timing,
      root,
      el: root,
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
      ...(createStudioEnv ? { createStudioEnv } : {}),
      ...(getThreeRenderer ? { getThreeRenderer } : {}),
      ...(getWebGPURenderer ? { getWebGPURenderer } : {}),
      theme,
      safeArea,
      audio,
      subtitles,
      assetMeta,
      models,
      videos,
      vars: Object.freeze({ ...(timing.vars ?? {}) }),
      measureText: browserMeasureText,
      spring: (delaySec = 0, opts?: SpringOptions) => sampleSpringAt(currentLocalTime, delaySec, opts),
      mixColor: sampleMixColor,
      keyframes: (times: readonly number[], values: readonly number[], opts?: KeyframesOptions) =>
        sampleKeyframesAt(currentLocalTime, times, values, opts),
      rand: (seed?: number) => createSeededRng(seed ?? defaultSeed),
      noise2D: (x: number, y: number, seed?: number) => deterministicNoise2D(x, y, seed ?? defaultSeed),
      libs: libraries,
    });
    if (typeof out === "string" && out.trim()) {
      root.innerHTML = out.trim();
    }
    if (slots.length > 0) {
      const mountTargets = Array.from(surface.querySelectorAll<HTMLElement>("[data-video-slot]"));
      for (const host of mountTargets) {
        const slotName = host.dataset.videoSlot;
        if (!slotName || !Object.hasOwn(videos, slotName)) continue;
        const entry = videos[slotName];
        if (entry.source instanceof HTMLImageElement) {
          const img = document.createElement("img");
          img.crossOrigin = "anonymous";
          img.src = entry.url;
          img.style.cssText = "display:block;width:100%;height:100%;object-fit:inherit;object-position:inherit";
          host.replaceChildren(img);
        } else {
          const c = canvasOf(entry.width || host.clientWidth || 1, entry.height || host.clientHeight || 1);
          const c2d = c.getContext("2d");
          if (c2d && entry.width > 0 && entry.height > 0) {
            c2d.drawImage(entry.source, 0, 0, c.width, c.height);
          }
          c.style.cssText = "display:block;width:100%;height:100%;object-fit:inherit;object-position:inherit";
          host.replaceChildren(c);
        }
      }
    }
    for (const animation of surface.getAnimations({ subtree: true })) {
      animation.pause();
      animation.currentTime = localFrame * 1000 / timing.fps;
    }
    const imgElements = Array.from(surface.querySelectorAll("img")).filter(
      image => (image.getAttribute("src") ?? "").trim().length > 0,
    );
    await Promise.all(imgElements.map(async image => {
      try {
        await image.decode();
      } catch {
        const src = image.currentSrc || image.getAttribute("src") || "";
        if (!src) return;
        await decodeImage(src);
        await image.decode();
      }
    }));
    // Pre-decode any CSS background-image URLs mounted by HTML programs so large
    // sprite sheets (e.g. 4x web screenshots) never paint blank on cold frames.
    {
      const bgUrls = new Set<string>();
      for (const el of surface.querySelectorAll<HTMLElement>("[style*='url(']")) {
        const bg = el.style.backgroundImage;
        if (!bg || bg === "none") continue;
        for (const match of bg.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) {
          const candidate = match[1]?.trim();
          if (candidate && !candidate.startsWith("#")) bgUrls.add(candidate);
        }
      }
      if (bgUrls.size > 0) {
        await Promise.all(Array.from(bgUrls, url => loadPlate(url).catch(() => undefined)));
      }
    }
  }) as AuthoredDrawHandle;

  draw.dispose = () => {
    for (const { video } of liveVideos) {
      video.pause();
      video.removeAttribute("src");
      video.load();
    }
    liveVideos.length = 0;
    plateCache.clear();
    for (const fn of disposers.splice(0)) {
      try { fn(); } catch { /* ignore cleanup errors during unmount */ }
    }
  };
  return draw;
}
