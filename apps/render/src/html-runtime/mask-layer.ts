import { maskAt, speedGraph, subpathMorph, type Vec2 } from "@rookie/motion-math";
import type { VideoClip, VideoSpec } from "@rookie/video-spec";
import { svg } from "./media";
import { svgShapeLayer } from "./shapes";
import { numberValue, projectedPlane, propertyReader, px, unit, type SceneMotion } from "./scene-motion";

export interface LayerHandle {
  root: HTMLElement;
  draw(frame: number, override?: string): Promise<void>;
  dispose(): void;
}

export type LayerFactory = (
  clip: VideoClip,
  spec: VideoSpec,
  parent: HTMLElement,
  offline: boolean,
  motion: SceneMotion,
) => LayerHandle;

let nextMaskId = 0;

export function maskLayer(
  clip: VideoClip,
  root: HTMLElement,
  spec: VideoSpec,
  offline: boolean,
  motion: SceneMotion,
  createMatteLayer: LayerFactory,
  nativeOnly = false,
) {
  const prop = propertyReader(spec.fps);
  const obj = clip.object;
  if (obj.kind === "audio") return;
  const mask = obj.mask;
  const primitive = nativeOnly ? undefined : clip.primitives?.mask;
  if (!mask && !primitive) return;
  const { width, height } = obj.layout;
  const id = "mask" + nextMaskId++;
  const host = svg("svg"), defs = svg("defs"), m = svg("mask");
  Object.assign(host.style, { width: "0", height: "0", position: "absolute", pointerEvents: "none" });
  m.id = id;
  m.setAttribute("x", "0"); m.setAttribute("y", "0");
  m.setAttribute("maskUnits", "userSpaceOnUse");
  m.setAttribute("width", String(width)); m.setAttribute("height", String(height));

  // AE Cross-Layer Track Matte: use another clip (text, shape, image, video, program) as alpha/luma matte!
  if (mask?.shape === "matte" && mask.matte_clip_id) {
    const matteClip = spec.tracks.flatMap(t => t.clips).find(c => c.clip_id === mask.matte_clip_id && c.object.kind !== "audio");
    if (matteClip && matteClip.clip_id !== clip.clip_id && matteClip.object.kind !== "audio") {
      const mode = mask.matte_mode ?? "alpha";
      const mObj = matteClip.object;

      // Pure SVG mask for text and shape mattes: Chromium Blink skips <foreignObject> inside
      // CSS mask-image: url(#mask), so native SVG <text>/<path> guarantees razor-sharp matte cutouts.
      if (mObj.kind === "text" || mObj.kind === "shape") {
        m.style.maskType = "luminance";
        const bgRect = svg("rect");
        bgRect.setAttribute("width", String(width));
        bgRect.setAttribute("height", String(height));
        bgRect.setAttribute("fill", mode === "alpha_inverted" ? "white" : "black");
        const g = svg("g");
        const inkFill = mode === "alpha_inverted" ? "black" : mode === "luma" ? (mObj.kind === "text" ? mObj.style.color : (mObj.fill ?? "white")) : "white";
        let textNodes: SVGTextElement[] = [];
        if (mObj.kind === "text") {
          const s = mObj.style;
          const family = spec.fonts
            .filter(f => f.font_id === s.font.font_id && f.font_set_digest === s.font.digest)
            .map(f => JSON.stringify(f.family)).join(",");
          const lines = (s.text_transform === "uppercase" ? mObj.text.toUpperCase() : mObj.text).split(/\r?\n/);
          const lineStep = s.font_size * s.line_height;
          const totalH = lines.length * lineStep;
          const anchor = { left: "start", center: "middle", right: "end" }[s.align];
          const tx = { left: 0, center: mObj.layout.width / 2, right: mObj.layout.width }[s.align];
          textNodes = lines.map((lineText, idx) => {
            const t = svg("text");
            const sz = idx > 0 ? Math.round(s.font_size * s.secondary_line_scale) : s.font_size;
            t.textContent = lineText;
            t.setAttribute("x", String(tx));
            t.setAttribute("y", String((mObj.layout.height - totalH) / 2 + (idx + 0.5) * lineStep));
            t.setAttribute("text-anchor", anchor);
            t.setAttribute("dominant-baseline", "central");
            t.setAttribute("fill", inkFill);
            t.style.fontFamily = family;
            t.style.fontSize = px(sz);
            t.style.fontWeight = String(s.weight);
            t.style.fontVariationSettings = `"wght" ${s.weight}`;
            t.style.letterSpacing = s.letter_spacing + "em";
            g.append(t);
            return t;
          });
        } else {
          const shp = svgShapeLayer(mObj);
          // A percentage size would inherit the zero-size defs host.
          shp.element.setAttribute("width", String(mObj.layout.width));
          shp.element.setAttribute("height", String(mObj.layout.height));
          for (const p of shp.paths) {
            if (mObj.fill) p.setAttribute("fill", inkFill);
            if (mObj.stroke) p.setAttribute("stroke", inkFill);
          }
          g.append(shp.element);
        }
        m.append(bgRect, g);
        defs.append(m);
        host.append(defs);
        root.style.maskImage = "url(#" + id + ")";
        (root.style as CSSStyleDeclaration & { webkitMaskImage?: string }).webkitMaskImage = "url(#" + id + ")";
        return {
          host,
          async draw(_local: number, _p: number, frame = clip.start_frame + _local) {
            const active = frame >= matteClip.start_frame && frame < matteClip.end_frame;
            if (!active) {
              g.setAttribute("opacity", "0");
              return;
            }
            const mLocal = frame - matteClip.start_frame;
            const resolved = motion.at(frame);
            // The SVG mask lives in the receiving layer's local coordinates.
            // Both layers can have independent animated parent chains.
            const relative = projectedPlane(resolved.globalMatrix(clip)).inverse()
              .multiply(projectedPlane(resolved.globalMatrix(matteClip)));
            const opacity = numberValue(prop(matteClip, "opacity", mLocal), mObj.opacity);
            g.setAttribute("opacity", String(Number.isFinite(relative.m11) ? opacity : 0));
            if (Number.isFinite(relative.m11)) g.style.transform = relative.toString();
            if (mObj.kind === "text" && mObj.motion?.effect === "clip_rise") {
              for (let i = 0; i < textNodes.length; i++) {
                const p = unit((mLocal - i * mObj.motion.stagger_frames) / mObj.motion.duration_frames);
                const eased = speedGraph(p, .16, 1, .3, 1);
                textNodes[i].setAttribute("opacity", String(eased > 0.01 ? 1 : 0));
              }
            }
          },
          dispose() { host.remove(); },
        };
      }

      m.style.maskType = mode === "luma" ? "luminance" : "alpha";
      const fo = svg("foreignObject");
      fo.setAttribute("x", "0"); fo.setAttribute("y", "0");
      fo.setAttribute("width", String(spec.width)); fo.setAttribute("height", String(spec.height));
      if (mode === "alpha_inverted") {
        const invFilter = svg("filter");
        invFilter.id = id + "-inv";
        const cm = svg("feColorMatrix");
        cm.setAttribute("type", "matrix");
        cm.setAttribute("values", "1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 -1 1");
        invFilter.append(cm);
        defs.append(invFilter);
        fo.setAttribute("filter", "url(#" + invFilter.id + ")");
      }
      const foBody = document.createElement("div");
      Object.assign(foBody.style, { position: "relative", width: px(spec.width), height: px(spec.height), overflow: "hidden" });
      fo.append(foBody);
      const matteLayer = createMatteLayer(matteClip, spec, foBody, offline, motion);
      m.append(fo);
      defs.append(m);
      host.append(defs);
      root.style.maskImage = "url(#" + id + ")";
      (root.style as CSSStyleDeclaration & { webkitMaskImage?: string }).webkitMaskImage = "url(#" + id + ")";
      return {
        host,
        async draw(local: number, _p: number, frame = clip.start_frame + local) {
          await matteLayer.draw(frame);
        },
        dispose() { matteLayer.dispose(); host.remove(); },
      };
    }
  }

  const bg = svg("rect"), path = svg("path");
  const filter = svg("filter"), blur = svg("feGaussianBlur");
  m.style.maskType = "luminance";
  bg.setAttribute("width", String(width)); bg.setAttribute("height", String(height));
  bg.setAttribute("fill", mask?.invert ? "white" : "black"); path.setAttribute("fill", mask?.invert ? "black" : "white");
  path.setAttribute("fill-rule", "evenodd"); filter.id = id + "-blur"; filter.append(blur);
  m.append(bg, path); defs.append(filter, m); host.append(defs);
  root.style.maskImage = "url(#" + id + ")";
  (root.style as CSSStyleDeclaration & { webkitMaskImage?: string }).webkitMaskImage = "url(#" + id + ")";
  const geometry = primitive && (primitive.kind === "svg_path_mask" ? primitive :
    { ...primitive, canvas: [Math.max(1, Math.round(width)), Math.max(1, Math.round(height))] as Vec2 });
  const morph = geometry?.kind === "svg_path_mask" && subpathMorph(geometry.from_path, geometry.to_path);
  return {
    host,
    async draw(local: number, p: number) {
      if (geometry) {
        const progress = unit(numberValue(prop(clip, "mask.progress", local), p));
        path.setAttribute("d", morph ? morph(progress) : maskAt(progress, geometry));
        return;
      }
      const k = mask!;
      const center = (prop(clip, "mask.center", local) ?? k.center) as Vec2;
      const size = (prop(clip, "mask.size", local) ?? k.size) as Vec2;
      const progress = numberValue(prop(clip, "mask.progress", local), k.progress ?? 1);
      const cx = center[0] * width, cy = center[1] * height, rx = size[0] * width * progress / 2, ry = size[1] * height * progress / 2;
      const feather = numberValue(prop(clip, "mask.feather", local), k.feather_px ?? 0);
      blur.setAttribute("stdDeviation", String(feather / 2));
      path.setAttribute("filter", feather ? "url(#" + filter.id + ")" : "none");
      path.setAttribute("transform", "rotate(" + (k.angle_deg ?? 0) + " " + cx + " " + cy + ")");
      let d: string;
      if (k.shape === "ellipse" || k.shape === "circle") {
        const x = k.shape === "circle" ? Math.min(rx, ry) : rx, y = k.shape === "circle" ? x : ry;
        d = "M" + (cx - x) + " " + cy + "a" + x + " " + y + " 0 1 0 " + (2 * x) + " 0a" + x + " " + y + " 0 1 0 " + (-2 * x) + " 0Z";
      } else if (k.shape === "polygon") {
        d = "M" + k.points!.map(([x, y]) => (cx + (x * width - cx) * progress) + " " + (cy + (y * height - cy) * progress)).join("L") + "Z";
      } else {
        const diag = Math.hypot(width, height) * 1.25, wipe = k.shape === "linear_wipe";
        const l = wipe ? cx - diag / 2 : cx - rx, t = wipe ? cy - diag / 2 : cy - ry, w = wipe ? diag * progress : 2 * rx, h = wipe ? diag : 2 * ry;
        const r = Math.min(w / 2, h / 2, k.shape === "pill" ? Math.min(rx, ry) : k.corner_radius ?? 0);
        d = "M" + (l + r) + " " + t + "h" + (w - 2 * r) + "q" + r + " 0 " + r + " " + r + "v" + (h - 2 * r) + "q0 " + r + " " + (-r) + " " + r + "h" + (2 * r - w) + "q" + (-r) + " 0 " + (-r) + " " + (-r) + "v" + (2 * r - h) + "q0 " + (-r) + " " + r + " " + (-r) + "Z";
      }
      path.setAttribute("d", d);
    },
    dispose() { host.remove(); },
  };
}
