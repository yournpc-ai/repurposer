import { mirrorTile, motionBlurKernel } from "@rookie/motion-math";
import { evaluateSourceTicksAtFrame, SOURCE_TICKS_PER_SECOND, type VideoClip, type VideoSpec, type VideoVisualFx } from "@rookie/video-spec";

type Effect = NonNullable<VideoClip["primitives"]>;
const svgNS = "http://www.w3.org/2000/svg";
export function svg<K extends keyof SVGElementTagNameMap>(name: K) {
  return document.createElementNS(svgNS, name);
}
export function canvasOf(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}
// The live iframe has an opaque origin. A successful decode alone can still
// taint every canvas the source touches, including a program's private caches.
export function checkReadable(source: HTMLImageElement | HTMLVideoElement) {
  const ctx = canvasOf(1, 1).getContext("2d")!;
  ctx.drawImage(source, 0, 0, 1, 1);
  ctx.getImageData(0, 0, 1, 1);
}
export function ticksFor(spec: VideoSpec, clip: VideoClip, frame: number) {
  const raw = evaluateSourceTicksAtFrame({
    fps: spec.fps,
    source_start_ticks: Math.round((clip.source!.start_frame ?? 0) * SOURCE_TICKS_PER_SECOND * spec.fps.den / spec.fps.num),
    playback_rate: clip.playback_rate, source_time_curve: clip.source_time_curve,
  }, frame - clip.start_frame);
  if (clip.source?.end_frame !== undefined) {
    const maxTicks = Math.max(0, Math.round(clip.source.end_frame * SOURCE_TICKS_PER_SECOND * spec.fps.den / spec.fps.num) - 1);
    return Math.max(0, Math.min(raw, maxTicks));
  }
  return Math.max(0, raw);
}

export function mediaEvent(el: HTMLMediaElement, event: string, start: () => void = () => {}) {
  return new Promise<void>((resolve, reject) => {
    const done = () => { clear(); resolve(); };
    const fail = () => { clear(); reject(new Error("Could not decode media: " + (el.error?.message ?? el.currentSrc))); };
    const clear = () => { el.removeEventListener(event, done); el.removeEventListener("error", fail); };
    el.addEventListener(event, done, { once: true });
    el.addEventListener("error", fail, { once: true });
    start();
    if (el.error) fail();
  });
}

function parseHexRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function applyKeying(ctx: CanvasRenderingContext2D, width: number, height: number, fx: VideoVisualFx) {
  const ck = fx.chroma_key;
  const lk = fx.luma_key;
  if (!ck && !lk) return;
  const img = ctx.getImageData(0, 0, width, height);
  const d = img.data;
  if (ck) {
    const [kr, kg, kb] = parseHexRgb(ck.color);
    // Rec.601 Cb/Cr chroma coordinates for luminance-invariant green/blue/custom screen keying
    const kCb = -0.168736 * kr - 0.331264 * kg + 0.5 * kb;
    const kCr = 0.5 * kr - 0.418688 * kg - 0.081312 * kb;
    const sim = Math.max(0.01, ck.similarity * 160);
    const smooth = Math.max(1, ck.smoothness * 100);
    const spill = ck.spill;
    const greenDominant = kg > kr && kg > kb;
    const blueDominant = kb > kr && kb > kg;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2];
      const cb = -0.168736 * r - 0.331264 * g + 0.5 * b;
      const cr = 0.5 * r - 0.418688 * g - 0.081312 * b;
      const dist = Math.hypot(cb - kCb, cr - kCr);
      const alphaFactor = Math.max(0, Math.min(1, (dist - sim) / smooth));
      d[i + 3] = Math.round(d[i + 3] * alphaFactor);
      if (spill > 0 && alphaFactor > 0) {
        if (greenDominant) {
          const maxRB = Math.max(r, b);
          if (g > maxRB) d[i + 1] = Math.round(g - (g - maxRB) * spill);
        } else if (blueDominant) {
          const maxRG = Math.max(r, g);
          if (b > maxRG) d[i + 2] = Math.round(b - (b - maxRG) * spill);
        }
      }
    }
  }
  if (lk) {
    const thresh = lk.threshold;
    const smooth = Math.max(0.005, lk.smoothness);
    const inv = Boolean(lk.invert);
    for (let i = 0; i < d.length; i += 4) {
      const luma = (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255;
      const raw = (luma - thresh) / smooth;
      const factor = Math.max(0, Math.min(1, inv ? 1 - raw : raw));
      d[i + 3] = Math.round(d[i + 3] * factor);
    }
  }
  ctx.putImageData(img, 0, 0);
}

type Size = {width: number; height: number};

function fittedBox(layout: Size, sw: number, sh: number, fit: "cover" | "contain") {
  const scale = (fit === "cover" ? Math.max : Math.min)(layout.width / sw, layout.height / sh);
  const width = sw * scale, height = sh * scale;
  return {left: (layout.width - width) / 2, top: (layout.height - height) / 2, width, height};
}

function mediaPainter(canvas: HTMLCanvasElement, layout: Size, effects: Effect, fit: "cover" | "contain",
  crop?: {x:number;y:number;width:number;height:number}, fx?: VideoVisualFx) {
  const { width, height } = canvas;
  const tile = effects.mirror_tile && mirrorTile({ ...effects.mirror_tile, canvas: [width, height] });
  const source = canvasOf(width, height);
  const tiled = canvasOf(width, height);
  const context = canvas.getContext("2d")!;
  return (image: HTMLImageElement | HTMLVideoElement) => {
    const w = image instanceof HTMLVideoElement ? image.videoWidth : image.naturalWidth;
    const h = image instanceof HTMLVideoElement ? image.videoHeight : image.naturalHeight;
    const c = crop ?? { x: 0, y: 0, width: 1, height: 1 };
    const sw = w * c.width, sh = h * c.height;
    const box = fittedBox(layout, sw, sh, fit);
    const sc = source.getContext("2d")!;
    sc.clearRect(0, 0, width, height);
    // Layout pixels can be fractional while the canvas backing store must be integral.
    const sx = width / layout.width, sy = height / layout.height;
    sc.drawImage(image, w * c.x, h * c.y, sw, sh, box.left*sx, box.top*sy, box.width*sx, box.height*sy);
    if (fx?.chroma_key || fx?.luma_key) applyKeying(sc, width, height, fx);
    let plane = source;
    if (tile) {
      const tc = tiled.getContext("2d")!;
      tc.resetTransform();
      tc.clearRect(0, 0, width, height);
      const [l,t,r,b] = tile.tile_bounds;
      for (let y = t; y <= b; y++) for (let x = l; x <= r; x++) {
        tc.setTransform(...tile.tileMatrix(x, y));
        tc.drawImage(source, 0, 0);
      }
      plane = tiled;
    }
    context.resetTransform();
    context.clearRect(0, 0, width, height);
    const blur = effects.motion_blur;
    if (!blur) { context.drawImage(plane, 0, 0); return; }
    const kernel = motionBlurKernel(blur);
    context.globalCompositeOperation = "lighter";
    context.globalAlpha = kernel.weights[0];
    for (let i = 0; i < blur.samples; i++) {
      if (blur.kind === "directional") context.drawImage(plane, ...kernel.offsets_px[i]);
      else {
        const s = 1 + (blur.samples === 1 ? 0 : i / (blur.samples - 1) - 0.5) * blur.strength;
        context.drawImage(plane, blur.center_px[0] * (1-s), blur.center_px[1] * (1-s), width*s, height*s);
      }
    }
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
  };
}

export function createMedia(clip: VideoClip, spec: VideoSpec, offline: boolean) {
  const obj = clip.object;
  if (obj.kind !== "image" && obj.kind !== "video" && obj.kind !== "web") throw new Error("Not a media clip");
  if (!clip.source) throw new Error("Missing source for " + clip.clip_id);
  const video = obj.kind === "video" && !offline ? document.createElement("video") : undefined;
  const image = new Image();
  const element = video ?? image;
  element.crossOrigin = "anonymous";
  const crop = "crop" in obj ? obj.crop : undefined;
  const fx = obj.visual_fx;
  const composite = clip.primitives?.mirror_tile || clip.primitives?.motion_blur || crop || fx?.chroma_key || fx?.luma_key;
  const canvas = composite && canvasOf(obj.layout.width, obj.layout.height);
  const paint = canvas && mediaPainter(canvas, obj.layout, clip.primitives ?? {}, obj.fit, crop, fx);
  let loaded: Promise<void> | undefined;
  if (video) {
    video.preload = "auto"; video.muted = true; video.playsInline = true;
    loaded = mediaEvent(video, "loadeddata", () => { video.src = clip.source!.url; });
  } else if (obj.kind !== "video") { image.src = clip.source.url; loaded = image.decode(); }
  if (paint && loaded) loaded = loaded.then(() => checkReadable(element));
  const style = (canvas || element).style;
  Object.assign(style, { width: "100%", height: "100%", objectFit: canvas ? "fill" : obj.fit });
  let previous: string | undefined;
  return {
    element: canvas || element,
    isCanvas: Boolean(canvas),
    contentBox() {
      const {width, height} = obj.layout;
      const sw = (video ? video.videoWidth : image.naturalWidth) * (crop?.width ?? 1);
      const sh = (video ? video.videoHeight : image.naturalHeight) * (crop?.height ?? 1);
      return obj.fit === "contain" && sw && sh ? fittedBox(obj.layout, sw, sh, obj.fit)
        : {left: 0, top: 0, width, height};
    },
    async draw(frame: number, override?: string) {
      if (loaded) await loaded;
      if (video) {
        const rawSeconds = ticksFor(spec, clip, frame) / SOURCE_TICKS_PER_SECOND;
        const maxPlayable = Math.max(0, video.duration - 1e-3);
        const seconds = Math.max(0, Math.min(rawSeconds, maxPlayable));
        // Chromium can truncate e.g. 4.100000s to 4.099999s and present the previous frame.
        // Seek inside the selected tick (1/90000s), keeping the end of the stream exclusive.
        const target = seconds === 0 ? 0 : Math.min(seconds + 1e-6, video.duration - 1e-6);
        if (Math.abs(video.currentTime - target) > 1.1e-6)
          await mediaEvent(video, "seeked", () => { video.currentTime = target; });
      } else if (obj.kind === "video") {
        if (!override) throw new Error("Missing verified frame override");
        if (previous !== override) {
          image.src = override;
          await image.decode();
          previous = override;
        }
      }
      if (paint) paint(element);
    },
    dispose() {
      if (video) { video.pause(); video.removeAttribute("src"); video.load(); }
      image.removeAttribute("src");
    },
  };
}
