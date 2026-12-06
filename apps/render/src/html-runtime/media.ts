import { mirrorTile, motionBlurKernel } from "@rookie/motion-math";
import { evaluateSourceTicksAtFrame, SOURCE_TICKS_PER_SECOND, type VideoClip, type VideoSpec } from "@rookie/video-spec";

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

function mediaPainter(canvas: HTMLCanvasElement, effects: Effect, fit: "cover" | "contain",
  crop?: {x:number;y:number;width:number;height:number}) {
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
    const scale = (fit === "cover" ? Math.max : Math.min)(width / sw, height / sh);
    const sc = source.getContext("2d")!;
    sc.clearRect(0, 0, width, height);
    sc.drawImage(image, w * c.x, h * c.y, sw, sh, (width-sw*scale)/2, (height-sh*scale)/2, sw*scale, sh*scale);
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
  const crop = "crop" in obj ? obj.crop : undefined;
  const composite = clip.primitives?.mirror_tile || clip.primitives?.motion_blur || crop;
  const canvas = composite && canvasOf(obj.layout.width, obj.layout.height);
  const paint = canvas && mediaPainter(canvas, clip.primitives ?? {}, obj.fit, crop);
  let loaded: Promise<void> | undefined;
  if (video) {
    video.preload = "auto"; video.muted = true; video.playsInline = true;
    loaded = mediaEvent(video, "loadeddata", () => { video.src = clip.source!.url; });
  } else if (obj.kind !== "video") { image.src = clip.source.url; loaded = image.decode(); }
  const style = (canvas || element).style;
  Object.assign(style, { width: "100%", height: "100%", objectFit: obj.fit });
  let previous: string | undefined;
  return {
    element: canvas || element,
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
