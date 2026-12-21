import type { VideoClip, VideoSpec } from "@rookie/video-spec";
import { canvasOf, createMedia, svg } from "./media";
import { shapeLayer } from "./shapes";
import { gradeLayer } from "./grade";
import { authoredDraw, buildProgramTiming, type AuthoredDrawHandle, type Paint, type Surface } from "./programs/pen";
import type { particleLayer } from "./particles";
import { textLayer } from "./text-layer";
import { maskLayer, type LayerHandle } from "./mask-layer";
import { evaluateTransitions, hasDirectionalBlurTransition } from "./transitions";
import { numberValue, propertyReader, px, sceneMotion, unit, type SceneMotion } from "./scene-motion";
import { framedMedia } from "./framed-media";

export { px, sceneMotion };

declare const ROOKIE_HEAVY: boolean;
export function particles(canvas: HTMLCanvasElement): ReturnType<typeof particleLayer> {
  if (ROOKIE_HEAVY) return (require("./particles") as typeof import("./particles")).particleLayer(canvas);
  throw new Error("Missing heavy_3d declaration");
}

let nextBlurId = 0;

export interface VisualLayerHandle extends LayerHandle {
  draw(frame: number, override?: string, slotOverrides?: Record<string, string>): Promise<void>;
}

export function createLayer(
  clip: VideoClip,
  spec: VideoSpec,
  parent: HTMLElement,
  offline: boolean,
  motion: SceneMotion,
): VisualLayerHandle {
  const prop = propertyReader(spec.fps);
  const obj = clip.object;
  if (obj.kind === "audio") throw new Error("Invalid visual layer");
  const root = document.createElement("div");
  Object.assign(root.dataset, { clipId: clip.clip_id, objectId: obj.object_id, objectKind: obj.kind });
  Object.assign(root.style, {
    position: "absolute", width: px(obj.layout.width), height: px(obj.layout.height),
    transformOrigin: obj.transform.origin === "center" ? "center" : "top left",
    mixBlendMode: obj.blend_mode ?? "normal",
  });
  const combinedMask = obj.mask && clip.primitives?.mask;
  const mask = maskLayer(clip, root, spec, offline, motion, createLayer, Boolean(combinedMask));
  if (mask) parent.append(mask.host);
  parent.append(root);
  const text = obj.kind === "text" && textLayer(obj, clip, spec.fps, spec.fonts
    .filter(f => f.font_id === obj.style.font.font_id && f.font_set_digest === obj.style.font.digest)
    .map(f => JSON.stringify(f.family)).join(","));
  const media = (obj.kind === "image" || obj.kind === "video") && createMedia(clip, spec, offline);
  const framed = media && obj.frame ? framedMedia(media, obj.frame, obj.layout) : undefined;
  const particle = clip.primitives?.particles;
  const canvas = particle && canvasOf(obj.layout.width, obj.layout.height);
  const cloud = canvas && particles(canvas);
  const shape = !canvas && obj.kind === "shape" && shapeLayer(obj);
  const isAdjustment = obj.kind === "adjustment";
  let programDraw: AuthoredDrawHandle | undefined;
  let programEl: Surface | undefined;
  if (obj.kind === "program") {
    const paint = obj.asset_path ? (window as unknown as { __ROOKIE_RENDER__?: Record<string, Paint> }).__ROOKIE_RENDER__?.[obj.asset_path] : undefined;
    if (!paint) throw new Error("Missing compiled program render for " + clip.clip_id);
    programEl = obj.program_kind === "html" ? document.createElement("div") : obj.program_kind === "svg" ? svg("svg") : canvasOf(obj.layout.width, obj.layout.height);
    programEl.setAttribute("width", String(Math.round(obj.layout.width)));
    programEl.setAttribute("height", String(Math.round(obj.layout.height)));
    Object.assign(programEl.style, { position: "absolute", inset: "0", width: "100%", height: "100%" });
    if (programEl instanceof SVGSVGElement) programEl.setAttribute("viewBox", "0 0 " + obj.layout.width + " " + obj.layout.height);
    programDraw = authoredDraw(
      programEl,
      obj.program_kind,
      buildProgramTiming(
        spec, obj.layout.width, obj.layout.height,
        obj.scrub?.start ?? clip.start_frame, obj.scrub?.end ?? clip.end_frame,
        obj.asset_ids ?? [], obj.scrub?.duration, obj.scrub?.offset,
        obj.video_slots ?? [],
      ),
      paint,
      offline,
    );
    const isLocalBox = obj.layout.width * obj.layout.height < spec.width * spec.height * 0.9;
    programEl.style.pointerEvents = "none";
    if (isLocalBox || programEl instanceof HTMLCanvasElement) {
      programEl.dataset.programSurface = "";
      programEl.style.pointerEvents = "auto";
    }
    root.append(programEl);
  }
  if (isAdjustment) {
    root.style.pointerEvents = "none";
  } else if (canvas) root.append(canvas);
  else if (text) root.append(text.element);
  else if (media) root.append(framed?.frameHost ?? media.element);
  else if (shape) {
    root.style.pointerEvents = "none";
    root.append(shape.element);
  }
  let innerMask: ReturnType<typeof maskLayer>;
  if (combinedMask) {
    const content = document.createElement("div");
    Object.assign(content.style, { width: "100%", height: "100%" });
    content.append(...Array.from(root.childNodes));
    innerMask = maskLayer(clip, content, spec, offline, motion, createLayer);
    root.append(innerMask!.host, content);
  }
  const grade = "color_grade" in obj ? obj.color_grade : undefined;
  const visualFx = obj.visual_fx;
  const hasFilterFx = Boolean(
    visualFx && (
      visualFx.invert ||
      visualFx.thermal ||
      visualFx.gradient_map ||
      visualFx.posterize ||
      visualFx.hue_rotate ||
      visualFx.fisheye
    ),
  );
  const effects = (grade || hasFilterFx || isAdjustment || clip.animations.some(
    a => a.property.startsWith("color_grade.") || a.property.startsWith("filter.") || a.property.startsWith("fx."),
  )) && gradeLayer(root, grade, { backdrop: isAdjustment, fx: visualFx, size: { width: obj.layout.width, height: obj.layout.height } });

  let dirBlurHost: SVGSVGElement | undefined;
  let dirBlurEl: SVGFEGaussianBlurElement | undefined;
  let dirBlurId = "";
  if (hasDirectionalBlurTransition(spec, clip) || clip.velocity_blur) {
    dirBlurId = "dirblur" + nextBlurId++;
    dirBlurHost = svg("svg");
    Object.assign(dirBlurHost.style, { width: "0", height: "0", position: "absolute" });
    const defs = svg("defs"), filt = svg("filter");
    filt.id = dirBlurId;
    filt.setAttribute("x", "-20%"); filt.setAttribute("y", "-20%");
    filt.setAttribute("width", "140%"); filt.setAttribute("height", "140%");
    dirBlurEl = svg("feGaussianBlur");
    dirBlurEl.setAttribute("stdDeviation", "0 0");
    filt.append(dirBlurEl); defs.append(filt); dirBlurHost.append(defs);
    parent.append(dirBlurHost);
  }

  return {
    root,
    async draw(frame: number, override?: string, slotOverrides?: Record<string, string>) {
      const local = frame - clip.start_frame;
      const progress = unit(local / Math.max(1, clip.end_frame - clip.start_frame - 1));
      const tr = evaluateTransitions(spec, clip, frame);
      const opacity = numberValue(prop(clip, "opacity", local), obj.opacity) * tr.opacityMul;
      let blurX = tr.blurX, blurY = tr.blurY;
      if (local > 0 && clip.velocity_blur) {
        const [vx, vy] = motion.blur(clip, frame, clip.velocity_blur);
        blurX = Math.max(blurX, vx);
        blurY = Math.max(blurY, vy);
      }
      root.style.clipPath = tr.clipPath;
      root.style.left = "0px"; root.style.top = "0px";
      root.style.opacity = String(opacity);
      const placement = motion.at(frame).placement(clip);
      root.style.transformOrigin = placement.origin;
      root.style.transform = placement.css;
      const transitionFilters = tr.filters;
      if (dirBlurEl) {
        dirBlurEl.setAttribute("stdDeviation", blurX.toFixed(2) + " " + blurY.toFixed(2));
        if (blurX || blurY) transitionFilters.push("url(#" + dirBlurId + ")");
      }
      const adjBlur = obj.kind === "adjustment" ? (obj.blur_px ?? 0) : 0;
      const adjBloom = obj.kind === "adjustment" ? (obj.bloom ?? 0) : 0;
      const effIntensity = numberValue(prop(clip, "color_grade.intensity", local), grade?.intensity ?? 1);
      const animBloom = prop(clip, "filter.bloom", local);
      const effBloom = typeof animBloom === "number" ? animBloom : Math.max(adjBloom, (grade?.bloom ?? 0) * effIntensity);
      const animStreak = prop(clip, "filter.anamorphic_streak", local);
      const effStreak = typeof animStreak === "number" ? animStreak : (grade?.anamorphic_streak ?? 0) * effIntensity;
      const fxState = effects ? {
        invert: numberValue(prop(clip, "fx.invert", local), visualFx?.invert ?? 0),
        thermal: numberValue(prop(clip, "fx.thermal", local), visualFx?.thermal ?? 0),
        gradientMapMix: numberValue(prop(clip, "fx.gradient_map_mix", local), visualFx?.gradient_map?.mix ?? 0),
        posterize: numberValue(prop(clip, "fx.posterize", local), visualFx?.posterize ?? 0),
        hueRotate: numberValue(prop(clip, "fx.hue_rotate", local), visualFx?.hue_rotate ?? 0),
        fisheye: numberValue(prop(clip, "fx.fisheye", local), visualFx?.fisheye ?? 0),
      } : undefined;
      if (effects) {
        effects.draw(
          frame, effIntensity,
          numberValue(prop(clip, "color_grade.saturation", local), grade?.saturation ?? 0),
          numberValue(prop(clip, "filter.blur", local), adjBlur),
          numberValue(prop(clip, "filter.motion_blur", local), 0),
          effBloom, effStreak, fxState,
        );
      } else {
        root.style.filter = "";
      }
      if (transitionFilters.length) {
        root.style.filter = (root.style.filter ? root.style.filter + " " : "") + transitionFilters.join(" ");
      }
      if (mask) await mask.draw(local, progress, frame);
      if (innerMask) await innerMask.draw(local, progress, frame);
      if (programDraw && obj.kind === "program") {
        // HUD mounting enables pointer events on layer roots. Keep transparent overlays pass-through.
        root.style.pointerEvents = "none";
        await programDraw(frame + (obj.scrub?.offset ?? 0), slotOverrides);
      }
      if (text) text.draw(frame, local, progress);
      if (media) {
        await media.draw(frame, override);
        framed?.position();
      }
      if (cloud && particle) cloud.draw(particle, progress);
      const reveal = prop(clip, "path.reveal", local);
      if (shape && typeof reveal === "number") {
        for (const path of shape.paths) {
          path.style.strokeDasharray = "1";
          path.style.strokeDashoffset = String(1 - reveal);
        }
      }
    },
    dispose() {
      if (media) media.dispose();
      if (effects) effects.dispose();
      cloud?.dispose();
      mask?.dispose();
      innerMask?.dispose();
      programDraw?.dispose();
      dirBlurHost?.remove();
      programEl?.remove();
      root.remove();
    },
  };
}
