import * as motionMath from "@rookie/motion-math";
import rough from "roughjs";
import { canvasOf } from "../media";

declare const ROOKIE_HEAVY: boolean;
const d3 = require("./d3.js");
const libs = {motionMath, rough, d3};

export type Surface = SVGSVGElement | HTMLCanvasElement | HTMLDivElement;
type Timing = {
  width: number;
  height: number;
  fps: number;
  durationFrames: number;
  sceneStartFrame?: number;
  sceneEndFrame?: number;
  assets: Record<string, string>;
};
export type Paint = (ctx: Timing & {
  root: Surface | CanvasRenderingContext2D;
  canvas?: HTMLCanvasElement;
  ctx2d?: CanvasRenderingContext2D;
  el: Surface;
  frame: number;
  progress: number;
  localFrame: number;
  localDurationFrames: number;
  localProgress: number;
  libs: typeof libs & { THREE?: typeof import("three") };
}) => void | string | Promise<void | string>;

export function authoredDraw(surface: Surface, kind: string, timing: Timing, render: Paint) {
  const canvas = surface instanceof HTMLCanvasElement ? surface : undefined;
  const gpu = kind === "webgl" ? canvasOf(timing.width, timing.height) : undefined;
  const context = canvas?.getContext("2d") ?? undefined;
  const libraries = gpu && ROOKIE_HEAVY ? { ...libs, THREE: require("three") } : libs;
  const images = Promise.all(Object.values(timing.assets).map(url => {
    const image = new Image();
    image.src = url;
    return image.decode();
  }));
  const sceneStart = timing.sceneStartFrame ?? 0;
  const sceneDur = Math.max(1, (timing.sceneEndFrame ?? timing.durationFrames) - sceneStart);
  return async (frame: number) => {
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
  };
}
