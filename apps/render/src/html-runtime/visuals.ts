import { overshoot, speedGraph, maskAt, subpathMorph, typographyAt, type Vec2 } from "@rookie/motion-math";
import { deriveTextParts, evaluateProperty, type VideoClip, type VideoSpec, type VideoTextObject } from "@rookie/video-spec";
import { canvasOf, createMedia, svg } from "./media";
import { computeCornerPinMatrix3d } from "./homography";
import { hexWithOpacity, textPaint, type Inline } from "./text-paint";
import { boxShadows, dropShadows, shapeLayer, svgShapeLayer } from "./shapes";
import { gradeLayer } from "./grade";
import { authoredDraw, buildProgramTiming, type AuthoredDrawHandle, type Paint, type Surface } from "./programs/pen";
import type { particleLayer } from "./particles";

declare const ROOKIE_HEAVY: boolean;
export function particles(canvas: HTMLCanvasElement): ReturnType<typeof particleLayer> {
  if (ROOKIE_HEAVY) return (require("./particles") as typeof import("./particles")).particleLayer(canvas);
  throw new Error("Missing heavy_3d declaration");
}

export const px = (n: number) => n + "px";
const unit = (n: number) => Math.max(0, Math.min(1, n));
const number = (v: unknown, fallback: number) => typeof v === "number" ? v : fallback;
type Prop = Parameters<typeof evaluateProperty>[2];
const propertyReader = (fps: VideoSpec["fps"]) =>
  (clip: VideoClip, p: Prop, f: number, part: string | null = null) =>
    evaluateProperty(clip.animations, clip.object.object_id, p, f, part, fps);
let nextId = 0;

function textLayer(obj: VideoTextObject, clip: VideoClip, fps: VideoSpec["fps"], font: string) {
  const prop = propertyReader(fps);
  const el = document.createElement("div");
  const s = obj.style;
  const strokes = obj.strokes ?? [];
  const shadows = obj.shadows ?? [];
  // A width animation can introduce its own band on an unpainted glyph.
  const animatedStroke = !strokes.length && clip.animations.some(a => a.property === "text.stroke_width");
  if (!font) throw new Error("No verified font for "+obj.object_id);
  const compact = (s.background_mode === "pill" || s.background_mode === "box") && !!(s.background || s.border || s.finish === "gradient_pill");
  const centered = compact || !obj.text_path;
  const plate = centered ? document.createElement("div") : el;
  if (centered) {
    Object.assign(el.style, { display: "flex", alignItems: "center",
      justifyContent: {left: "flex-start", center: "center", right: "flex-end"}[s.align] });
    Object.assign(plate.style, compact
      ? { display: "inline-block", width: "fit-content", maxWidth: "100%", height: "auto", boxSizing: "border-box" }
      : { position: "relative", width: "100%", height: "auto", boxSizing: "border-box" });
    el.append(plate);
  }
  Object.assign(el.style, { width: "100%", height: "100%", position: "relative", overflow: "hidden", whiteSpace: "pre-wrap",
    fontFamily: font, fontSize: px(s.font_size), fontWeight: String(s.weight), textAlign: s.align, lineHeight: String(s.line_height),
    letterSpacing: s.letter_spacing + "em", color: s.color, textTransform: s.text_transform,
    textWrap: "balance" });
  (el.style as CSSStyleDeclaration & { webkitFontSmoothing?: string }).webkitFontSmoothing = "antialiased";
  Object.assign(plate.style, {
    padding: s.background_mode === "line" ? "" : [...s.background_padding].reverse().map(px).join(" "),
    borderRadius: px(s.background_mode === "pill" ? 999 : s.background_radius),
    backgroundColor: s.background ? hexWithOpacity(s.background, s.background_opacity) : "",
    border: s.border ? px(s.border.width) + " solid " + s.border.color : "",
    ...(s.background_mode === "pill" && s.background && s.background_opacity < 1
      ? { backdropFilter: "blur(12px) saturate(1.2)", webkitBackdropFilter: "blur(12px) saturate(1.2)", boxShadow: "0 8px 24px rgba(0, 0, 0, 0.14)" }
      : {}),
  });
  if (s.finish === "gradient_pill") plate.style.backgroundImage="linear-gradient(110deg,#e2e9fd,#ebdaf5 60%,#f8e7ef)";
  const animatedIds = new Set(clip.animations.map(a => a.target_text_part_id).filter(Boolean));
  const wordAnchors = clip.primitives?.typography?.word_windows ?? [];
  const motion = obj.motion;
  const styled = !!(obj.spans || obj.fill_gradient || motion || obj.text_path || s.finish === "chrome" || s.finish === "split_ink");
  const needsLines = styled || s.background_mode === "line" || s.secondary_line_scale !== 1 || s.secondary_line_opacity !== 1;
  const motionKind = motion?.unit === "character" ? "grapheme" : motion?.unit === "line" ? "line" : motion ? "word" : undefined;
  const clipRise = motion?.effect === "clip_rise" && !obj.text_path;
  const sourceParts = [...obj.parts];
  for (const kind of ["line", "word", "grapheme"] as const) {
    if ((kind === "line" && needsLines || kind === motionKind || kind === "word" && wordAnchors.length) &&
        !sourceParts.some(p => p.kind === kind)) sourceParts.push(...deriveTextParts(obj.text, kind));
  }
  if (wordAnchors.length && sourceParts.filter(p => p.kind === "word").length !== wordAnchors.length)
    throw new Error("Word windows must match text word parts");
  const parts = sourceParts.filter(p => animatedIds.has(p.part_id) || p.kind === "line" || p.kind === motionKind || wordAnchors.length && p.kind === "word")
    .sort((a,b) => a.text_range.start-b.text_range.start || b.text_range.end-a.text_range.end ||
      ["line","word","grapheme"].indexOf(a.kind)-["line","word","grapheme"].indexOf(b.kind));
  const chars = Array.from(obj.text);
  const paint = textPaint(plate, {
    ...obj, shadows, strokes: animatedStroke ? [{color: "currentColor", width: 0, opacity: 1}] : strokes,
  }, "type" + nextId++);
  // One traversal assigns ranges, run boundaries and stagger indices to every paint pass.
  const spans: {nodes: Inline[]; id: string; word: number; line: number}[] = [];
  let index = 0, word = 0, line = 0;
  const runs = obj.spans ?? [{text: obj.text}];
  const leaves: {nodes: Inline[]; size: number; unit: number}[] = [];
  const clipRiseUnits: {wrapper: HTMLSpanElement; el: HTMLSpanElement; unit: number}[] = [];
  let runIndex = 0, runEnd = Array.from(runs[0].text).length, unitIndex = 0;
  function append(parents: Inline[], start: number, end: number, lineNo: number, unitNo: number) {
    if (start === end) return;
    if (!styled) {
      const text = chars.slice(start, end).join("").replace(/\r\n?/g, "\n");
      for (const parent of parents) parent.append(text);
      return;
    }
    while (start < end) {
      // Keep explicit breaks in the containing line flow, even across a rich-run boundary.
      if (!obj.text_path && (chars[start] === "\n" || chars[start] === "\r")) {
        if (chars[start] !== "\n" || chars[start-1] !== "\r") {
          for (const parent of parents) parent.append("\n");
        }
        start++;
        continue;
      }
      while (start >= runEnd) runEnd += Array.from(runs[++runIndex].text).length;
      const run = runs[runIndex], until = Math.min(end, runEnd);
      const value = chars.slice(start, until).join("");
      const lineSize = s.font_size * (lineNo > 0 ? s.secondary_line_scale : 1);
      const size = Math.max(1, Math.round(run.font_size ?? (lineSize * (run.font_size_scale ?? 1))));
      const nodes = parents.map((parent, pass) => {
        const leaf = paint.append(parent, value, run, pass);
        if (run.weight) {
          leaf.style.fontWeight = String(run.weight);
          leaf.style.fontVariationSettings = `"wght" ${run.weight}`;
        }
        leaf.style.fontSize = px(size);
        return leaf;
      });
      if (motion && !clipRise && unitNo >= 0) leaves.push({nodes, size, unit: unitNo});
      start = until;
    }
  }
  function populate(parents: Inline[], start: number, end: number, lineNo = 0, unitNo = -1) {
    let cursor = start;
    while (index < parts.length) {
      const p = parts[index], range = p.text_range;
      if (range.start >= end || range.end > end) break;
      index++;
      if (range.start < cursor || range.end <= range.start || /^[\r\n]+$/.test(p.text)) continue;
      append(parents, cursor, range.start, lineNo, unitNo);
      const lineIndex = p.kind === "line" ? line++ : -1;
      const nextUnit = p.kind === motionKind ? unitIndex++ : unitNo;
      const nodes = parents.map((parent, pass) => {
        const span = obj.text_path ? svg("tspan") : document.createElement("span");
        span.dataset.partId = p.part_id;
        Object.assign(span.style, {position: "relative", display: "inline-block"});
        if (lineIndex > 0) span.style.fontSize = px(Math.round(s.font_size*s.secondary_line_scale));
        if (lineIndex >= 0 && s.background_mode === "line") {
          // Paint the plate once but preserve identical border metrics on all passes.
          span.style.padding = [...s.background_padding].reverse().map(px).join(" ");
          span.style.border = plate.style.border;
          if (pass === 0) {
            span.style.backgroundColor = plate.style.backgroundColor;
            span.style.borderRadius = plate.style.borderRadius;
          } else span.style.borderColor = "transparent";
        }
        parent.append(span);
        return span;
      });
      spans.push({nodes, id: p.part_id, word: p.kind === "word" ? word++ : -1, line: lineIndex});
      const children = clipRise && p.kind === motionKind ? nodes.map(span => {
        if (!(span instanceof HTMLSpanElement)) return span;
        Object.assign(span.style, {
          overflow: "hidden",
          verticalAlign: "bottom",
          padding: "0.08em 0.14em 0.12em",
          margin: "-0.08em -0.14em -0.12em",
        });
        const inner = document.createElement("span");
        // Keep this local translation in 2D. A promoted glyph can retain the
        // raster scale of a previous frame when a parent also scales or blurs.
        inner.style.display = "inline-block";
        span.append(inner);
        clipRiseUnits.push({wrapper: span, el: inner, unit: nextUnit});
        return inner;
      }) : nodes;
      populate(children, range.start, range.end, lineIndex < 0 ? lineNo : lineIndex, nextUnit);
      cursor = range.end;
    }
    append(parents, cursor, end, lineNo, unitNo);
  }
  populate(paint.layers, 0, chars.length);
  if (s.background_mode==="line"){ plate.style.backgroundColor=""; plate.style.border=""; }
  function animateText(nodes: Inline[], local: number, id: string | null) {
    for (const [p, css, suffix] of [
      ["text.color","color",""],["text.weight","fontWeight",""],["text.letter_spacing","letterSpacing","em"],
    ] as const) {
      const value = prop(clip, p, local, id);
      if (value !== undefined) for (const node of nodes) node.style[css] = value + suffix;
    }
    const width = prop(clip, "text.stroke_width", local, id);
    const color = prop(clip, "text.stroke_color", local, id);
    if (width !== undefined || color !== undefined) {
      paint.setStroke(id === null ? paint.layers : nodes,
        typeof width === "number" ? width : undefined, typeof color === "string" ? color : undefined);
    }
  }
  return { element: el, draw(frame:number, local:number, progress:number) {
    const typo = clip.primitives?.typography;
    const typ = typo && typographyAt(frame * fps.den / fps.num, progress, typo);
    if (typ) Object.assign(el.style, { left:px(typ.left_px), top:px(typ.top_px), fontWeight:String(typ.wght),
      fontVariationSettings:'"wght" ' + typ.wght, letterSpacing:px(typ.letter_spacing_px), lineHeight:String(typ.line_height), clipPath:typ.clip_path });
    animateText([el], local, null);
    for (const part of spans) animateText(part.nodes, local, part.id);
    if (motion && clipRise) for (const item of clipRiseUnits) {
      const p = unit((local - item.unit * motion.stagger_frames) / motion.duration_frames);
      const eased = speedGraph(p, .16, 1, .3, 1);
      item.wrapper.style.overflow = p >= 1 ? "visible" : "hidden";
      item.el.style.transform = `translateY(${((1 - eased) * 112).toFixed(2)}%)`;
    } else if (motion) for (const leaf of leaves) {
      const p = unit((local - leaf.unit * motion.stagger_frames) / motion.duration_frames);
      const factor = motion.effect === "spring" ? overshoot(p, {cycles: 1.25, decay: 4}) : speedGraph(p, .16, 1, .3, 1);
      const size = px(Math.round(leaf.size * factor));
      for (const node of leaf.nodes) node.style.fontSize = size;
    }
    for (const part of spans) {
      const at = prop(clip,"transform.position",local,part.id) as Vec2 | undefined;
      const scale = number(prop(clip,"transform.scale",local,part.id),1), angle = number(prop(clip,"transform.rotation",local,part.id),0);
      const rx = number(prop(clip, "transform.rotate_x", local, part.id), 0);
      const ry = number(prop(clip, "transform.rotate_y", local, part.id), 0);
      const transform = (rx || ry ? `perspective(${obj.transform.perspective ?? 1200}px) rotateX(${rx}deg) rotateY(${ry}deg) ` : "") +
        (scale !== 1 ? "scale("+scale+")" : "") + (angle ? " rotate("+angle+"deg)" : "");
      const opacity = String(number(prop(clip,"opacity",local,part.id),1)*(part.line>0?s.secondary_line_opacity:1));
      const blur = number(prop(clip,"filter.blur",local,part.id),0);
      const w = wordAnchors[part.word];
      let clipPath = "";
      if (w) {
        const seconds = frame * fps.den / fps.num;
        const node = part.nodes[0];
        const width = node instanceof HTMLElement ? node.offsetWidth : node.getComputedTextLength();
        const reveal = Math.round(width * (1-unit((seconds-w.start_s)/(w.end_s-w.start_s))));
        if (reveal) clipPath = "inset(0 " + px(reveal) + " 0 0)";
      }
      for (const node of part.nodes) {
        if (at) { node.style.left = px(Math.round(at[0])); node.style.top = px(Math.round(at[1])); }
        node.style.transform = transform;
        node.style.opacity = opacity;
        node.style.filter = blur ? "blur("+px(blur)+")" : "";
        if (w) node.style.clipPath = clipPath;
      }
    }
    paint.draw(local);
  }};
}

function maskLayer(clip: VideoClip, root: HTMLElement, spec: VideoSpec, offline: boolean, motion: SceneMotion, nativeOnly = false) {
  const prop = propertyReader(spec.fps);
  const obj = clip.object;
  if (obj.kind === "audio") return;
  const mask = obj.mask;
  const primitive = nativeOnly ? undefined : clip.primitives?.mask;
  if (!mask && !primitive) return;
  const { width, height } = obj.layout;
  const id = "mask" + nextId++;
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
            const opacity = number(prop(matteClip, "opacity", mLocal), mObj.opacity);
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
      const matteLayer = createLayer(matteClip, spec, foBody, offline, motion);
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
  return { host, async draw(local: number, p: number) {
    if (geometry) {
      const progress = unit(number(prop(clip, "mask.progress", local), p));
      path.setAttribute("d", morph ? morph(progress) : maskAt(progress, geometry));
      return;
    }
    const k = mask!;
    const center = (prop(clip, "mask.center", local) ?? k.center) as Vec2;
    const size = (prop(clip, "mask.size", local) ?? k.size) as Vec2;
    const progress = number(prop(clip, "mask.progress", local), k.progress ?? 1);
    const cx = center[0] * width, cy = center[1] * height, rx = size[0] * width * progress / 2, ry = size[1] * height * progress / 2;
    const feather = number(prop(clip, "mask.feather", local), k.feather_px ?? 0);
    blur.setAttribute("stdDeviation", String(feather / 2));
    path.setAttribute("filter", feather ? "url(#" + filter.id + ")" : "none");
    path.setAttribute("transform", "rotate(" + (k.angle_deg ?? 0) + " " + cx + " " + cy + ")");
    let d: string;
    if (k.shape === "ellipse" || k.shape === "circle") {
      const x = k.shape === "circle" ? Math.min(rx, ry) : rx, y = k.shape === "circle" ? x : ry;
      d = "M" + (cx - x) + " " + cy + "a" + x + " " + y + " 0 1 0 " + (2 * x) + " 0a" + x + " " + y + " 0 1 0 " + (-2 * x) + " 0Z";
    } else if (k.shape === "polygon") d = "M" + k.points!.map(([x, y]) => (cx + (x * width - cx) * progress) + " " + (cy + (y * height - cy) * progress)).join("L") + "Z";
    else {
      const diag = Math.hypot(width, height) * 1.25, wipe = k.shape === "linear_wipe";
      const l = wipe ? cx - diag / 2 : cx - rx, t = wipe ? cy - diag / 2 : cy - ry, w = wipe ? diag * progress : 2 * rx, h = wipe ? diag : 2 * ry;
      const r = Math.min(w / 2, h / 2, k.shape === "pill" ? Math.min(rx, ry) : k.corner_radius ?? 0);
      d = "M" + (l + r) + " " + t + "h" + (w - 2 * r) + "q" + r + " 0 " + r + " " + r + "v" + (h - 2 * r) + "q0 " + r + " " + (-r) + " " + r + "h" + (2 * r - w) + "q" + (-r) + " 0 " + (-r) + " " + (-r) + "v" + (2 * r - h) + "q0 " + (-r) + " " + r + " " + (-r) + "Z";
    }
    path.setAttribute("d", d);
  }, dispose() { host.remove(); } };
}

function glitchOffset(frame: number, incoming: boolean) {
  const hash = Math.sin(frame * 12.9898 + (incoming ? 1.7 : 0)) * 43758.5453;
  return hash - Math.floor(hash);
}

type SceneMotion = ReturnType<typeof sceneMotion>;

function around(css: string, x: number, y: number) {
  return new DOMMatrix().translate(x, y).multiply(new DOMMatrix(css)).translate(-x, -y);
}

// Keep the projective mapping of z=0 while dropping depth between flattened layers.
function projectedPlane(matrix: DOMMatrix) {
  if (matrix.is2D) return matrix;
  const plane = DOMMatrix.fromMatrix(matrix);
  plane.m13 = plane.m23 = plane.m43 = plane.m31 = plane.m32 = plane.m34 = 0;
  plane.m33 = 1;
  return plane;
}

/** Resolve an entire parent chain in canvas coordinates, independent of paint order.
 * Only followers and velocity samples need numeric matrices. Ordinary layers keep CSS transforms. */
export function sceneMotion(spec: VideoSpec, clips: VideoClip[], isHud: (clip: VideoClip) => boolean) {
  const byId = new Map(clips.map(c => [c.clip_id, c]));
  const prop = propertyReader(spec.fps);
  function localPlacement(clip: VideoClip, frame: number) {
    const obj = clip.object;
    if (obj.kind === "audio") throw new Error("Audio has no placement");
    const local = frame - clip.start_frame;
    const offset = (prop(clip, "transform.position", local) ?? [0, 0]) as Vec2;
    let left = obj.layout.x + obj.transform.x + offset[0], top = obj.layout.y + obj.transform.y + offset[1];
    let scale = number(prop(clip, "transform.scale", local), obj.transform.scale);
    for (const t of spec.transitions ?? []) {
      if (frame < t.start_frame || frame >= t.end_frame || (t.to_clip_id !== clip.clip_id && t.from_clip_id !== clip.clip_id)) continue;
      const incoming = clip.clip_id === t.to_clip_id, p = (frame - t.start_frame) / (t.end_frame - t.start_frame);
      const s = p*p*(3-2*p);
      if (t.kind === "whip_pan") left += (incoming ? 1-s : -s) * spec.width;
      if (t.kind === "whip_pan_up") top += (incoming ? 1-s : -s) * spec.height;
      if (t.kind === "zoom_through") scale *= incoming ? 0.8+0.2*s : 1+0.25*s;
      if (t.kind === "zoom_pull") scale *= incoming ? 1.28-0.28*s : 1-0.22*s;
      if (t.kind === "glitch_slice") {
        left += (glitchOffset(frame, incoming) - 0.5) * spec.width * 0.08 * (1 - Math.abs(2*p-1));
      }
    }
    const animTl = prop(clip, "transform.corner_tl", local) as Vec2 | undefined;
    const animTr = prop(clip, "transform.corner_tr", local) as Vec2 | undefined;
    const animBr = prop(clip, "transform.corner_br", local) as Vec2 | undefined;
    const animBl = prop(clip, "transform.corner_bl", local) as Vec2 | undefined;
    const staticPin = obj.transform.corner_pin;
    if (staticPin || animTl || animTr || animBr || animBl) {
      const bx0 = obj.layout.x / spec.width, by0 = obj.layout.y / spec.height;
      const bx1 = (obj.layout.x + obj.layout.width) / spec.width, by1 = (obj.layout.y + obj.layout.height) / spec.height;
      const tl = animTl ?? staticPin?.[0] ?? [bx0, by0];
      const tr = animTr ?? staticPin?.[1] ?? [bx1, by0];
      const br = animBr ?? staticPin?.[2] ?? [bx1, by1];
      const bl = animBl ?? staticPin?.[3] ?? [bx0, by1];
      const dx = left - obj.layout.x, dy = top - obj.layout.y;
      const dst: [Vec2, Vec2, Vec2, Vec2] = [
        [tl[0] * spec.width + dx, tl[1] * spec.height + dy],
        [tr[0] * spec.width + dx, tr[1] * spec.height + dy],
        [br[0] * spec.width + dx, br[1] * spec.height + dy],
        [bl[0] * spec.width + dx, bl[1] * spec.height + dy],
      ];
      const mat = computeCornerPinMatrix3d(obj.layout.width, obj.layout.height, dst);
      if (mat) return {css: mat, origin: "0 0", ox: 0, oy: 0};
    }
    const tf = obj.transform;
    const rx = number(prop(clip, "transform.rotate_x", local), tf.rotate_x ?? 0);
    const ry = number(prop(clip, "transform.rotate_y", local), tf.rotate_y ?? 0);
    const rot = number(prop(clip, "transform.rotation", local), tf.rotation);
    const sx = scale * (tf.flip_x ? -1 : 1), sy = scale * (tf.flip_y ? -1 : 1);
    const center = tf.origin === "center";
    const move = `translate3d(${left.toFixed(3)}px,${top.toFixed(3)}px,0)`;
    const tilt = rx || ry ? `perspective(${tf.perspective ?? 1200}px) ${move} rotateX(${rx}deg) rotateY(${ry}deg)` : move;
    const css = tilt + (sx !== 1 || sy !== 1 ? ` scale(${sx},${sy})` : "") + (rot ? ` rotate(${rot}deg)` : "");
    return {css, origin: center ? "center" : "top left",
      ox: center ? obj.layout.width / 2 : 0, oy: center ? obj.layout.height / 2 : 0};
  }

  function resolve(frame: number) {
    const camera = spec.camera;
    let cameraCss = "";
    if (camera) {
      const get = (key: string) => evaluateProperty(camera.animations, "camera", "camera." + key, frame, spec.fps);
      const [x, y] = (get("pan") ?? [0, 0]) as Vec2;
      const zoom = Math.max(0.001, number(get("zoom"), 1));
      const rx = number(get("rotate_x"), 0), ry = number(get("rotate_y"), 0), roll = number(get("rotation"), 0);
      cameraCss = (rx || ry ? `perspective(${camera.perspective}px) rotateX(${rx}deg) rotateY(${ry}deg) ` : "") +
        `rotate(${roll}deg) translate3d(${x}px,${y}px,0) scale(${zoom})`;
    }
    const world = new Map<VideoClip, DOMMatrix>();
    const placements = new Map<VideoClip, ReturnType<typeof localPlacement>>();
    function placement(clip: VideoClip): ReturnType<typeof localPlacement> {
      const cached = placements.get(clip);
      if (cached) return cached;
      let own = localPlacement(clip, frame);
      if (clip.parent_clip_id) {
        const parent = byId.get(clip.parent_clip_id)!;
        if (parent.object.kind === "audio") throw new Error("Invalid parent");
        const {x, y} = parent.object.layout;
        const matrix = globalMatrix(parent).translate(-x, -y).multiply(around(own.css, own.ox, own.oy));
        world.set(clip, matrix);
        own = {css: matrix.toString(), origin: "0 0", ox: 0, oy: 0};
      }
      placements.set(clip, own);
      return own;
    }
    function globalMatrix(clip: VideoClip): DOMMatrix {
      const {css, ox, oy} = placement(clip);
      if (!world.has(clip)) world.set(clip, around(css, ox, oy));
      return world.get(clip)!;
    }
    function screen(clip: VideoClip) {
      const matrix = globalMatrix(clip);
      if (!cameraCss || isHud(clip)) return matrix;
      // worldContent flattens its children before applying the camera projection.
      return around(cameraCss, spec.width / 2, spec.height / 2).multiply(projectedPlane(matrix));
    }
    return {cameraCss, placement, screen, globalMatrix};
  }
  const frames = new Map<number, ReturnType<typeof resolve>>();
  function at(frame: number) {
    if (!frames.has(frame)) {
      if (frames.size === 2) frames.delete(frames.keys().next().value!);
      frames.set(frame, resolve(frame));
    }
    return frames.get(frame)!;
  }

  function blur(clip: VideoClip, frame: number, amount: number): Vec2 {
    if (clip.object.kind === "audio") return [0, 0];
    const {width, height} = clip.object.layout;
    const sample = (f: number) => {
      const m = at(f).screen(clip);
      const center = m.transformPoint({x: width/2, y: height/2});
      const x = center.x / center.w, y = center.y / center.w;
      const edge = m.transformPoint({x: width, y: height/2});
      const scale = Math.hypot(edge.x / edge.w - x, edge.y / edge.w - y) * 2 / width;
      return {x, y, scale};
    };
    const a = sample(frame - 1), b = sample(frame);
    // Approximate shutter travel in local pixels, including the motion of a zooming edge.
    const sigma = (distance: number, extent: number) => {
      const speed = Math.hypot(distance, extent * (b.scale - a.scale) / 2);
      return speed > 1 ? Math.min(48, speed * amount / (3 * Math.max(0.01, b.scale))) : 0;
    };
    return [sigma(b.x - a.x, width), sigma(b.y - a.y, height)];
  }
  return {at, blur};
}

type MediaFrame = NonNullable<Extract<VideoClip["object"], {kind: "image"}>["frame"]>;

function framedMedia(media: ReturnType<typeof createMedia>, frame: MediaFrame, layout: {width: number; height: number}) {
  const frameHost = document.createElement("div");
  const phone = frame.device_frame === "iphone", browser = frame.device_frame === "browser";
  const shadowKey = frame.shadow ?? "none";
  const shadow = boxShadows[shadowKey];
  // Plain media without a device shell or border uses alpha-aware drop-shadow so transparent
  // rounded widgets, pills, stickers, and cutouts never cast a rectangular box halo.
  const useAlphaShadow = !phone && !browser && !frame.border_width && shadowKey !== "none";
  // Grow the shell outwards so the media keeps its exact size and position.
  Object.assign(frameHost.style, {
    position: "absolute", boxSizing: "content-box", borderRadius: px(frame.corner_radius),
    boxShadow: useAlphaShadow ? "none" : shadow,
    filter: useAlphaShadow ? dropShadows[shadowKey] : "",
  });
  const screen = document.createElement("div");
  Object.assign(screen.style, {
    position: "relative", width: "100%", height: "100%", overflow: "hidden", borderRadius: "inherit",
  });
  frameHost.append(screen);
  screen.append(media.element);
  media.element.style.display = "block";
  if (media.isCanvas) {
    Object.assign(media.element.style, {position: "absolute", width: px(layout.width), height: px(layout.height)});
  }
  if (phone) {
    const outer = shadow === "none" ? boxShadows.elevated : shadow;
    Object.assign(frameHost.style, {
      background: "linear-gradient(145deg, #4B433D 0%, #26211E 28%, #161311 72%, #3A322D 100%)",
      boxShadow: outer + ", inset 0 1.5px 2px rgba(255,255,255,0.22), inset 0 -1.5px 2px rgba(0,0,0,0.5)",
    });
    for (const [side, top, height] of [["left", "22%", "6%"], ["left", "30%", "6%"], ["right", "28%", "10%"]]) {
      const button = document.createElement("div");
      Object.assign(button.style, {
        position: "absolute", [side]: "-3px", top, height, width: "3px", borderRadius: "2px",
        background: "linear-gradient(#514942, #26211E 70%, #423B35)",
      });
      frameHost.append(button);
    }
  } else if (browser) {
    Object.assign(frameHost.style, {
      overflow: "hidden", borderRadius: "14px", border: "1px solid rgba(15,23,42,0.10)",
      marginLeft: "-1px", marginTop: "calc(-1px - var(--bar-height))", paddingTop: "var(--bar-height)",
    });
    screen.style.borderRadius = "0";
    const bar = document.createElement("div");
    Object.assign(bar.style, {
      position: "absolute", inset: "0 0 auto", height: "var(--bar-height)", background: "#F5F5F4",
      display: "flex", alignItems: "center", gap: "6px", paddingLeft: "12px",
      borderBottom: "1px solid rgba(15,23,42,0.10)",
    });
    for (const color of ["#FF5F57", "#FEBC2E", "#28C840"]) {
      const dot = document.createElement("div");
      Object.assign(dot.style, {width: "8px", height: "8px", borderRadius: "50%", background: color});
      bar.append(dot);
    }
    frameHost.prepend(bar);
  }
  // Paint above the image without shrinking its content box.
  if (phone || frame.border_width) {
    const rim = document.createElement("div");
    Object.assign(rim.style, {
      position: "absolute", inset: "0", borderRadius: "inherit", pointerEvents: "none",
      border: frame.border_width ? px(frame.border_width) + " solid " + (frame.border_color ?? "#000000") : "",
      boxShadow: phone ? "inset 0 0 0 1px rgba(255,255,255,0.08)" : "",
    });
    screen.append(rim);
  }
  let lastWidth = 0, lastHeight = 0;
  return {frameHost, position() {
    const {left, top, width, height} = media.contentBox();
    // For a fixed layout the centered offsets only change with the decoded aspect ratio.
    if (width === lastWidth && height === lastHeight) return;
    lastWidth = width;
    lastHeight = height;
    Object.assign(frameHost.style, {left: px(left), top: px(top), width: px(width), height: px(height)});
    if (phone) {
      const bezel = Math.max(4, Math.round(width * 0.032));
      const outerR = Math.round(width * 0.145);
      const innerR = Math.max(4, Math.round(outerR - bezel * 0.85));
      Object.assign(frameHost.style, {padding: px(bezel), margin: px(-bezel), borderRadius: px(outerR)});
      screen.style.borderRadius = px(innerR);
    } else if (browser) {
      const barHeight = Math.max(24, Math.round(width * 0.028));
      frameHost.style.setProperty("--bar-height", px(barHeight));
    }
    if (media.isCanvas) Object.assign(media.element.style, {left: px(-left), top: px(-top)});
  }};
}

export function createLayer(clip: VideoClip, spec: VideoSpec, parent: HTMLElement, offline: boolean, motion: SceneMotion) {
  const prop = propertyReader(spec.fps);
  const obj = clip.object;
  if (obj.kind === "audio") throw new Error("Invalid visual layer");
  const root = document.createElement("div");
  Object.assign(root.dataset,{clipId:clip.clip_id,objectId:obj.object_id,objectKind:obj.kind});
  Object.assign(root.style,{position:"absolute",width:px(obj.layout.width),height:px(obj.layout.height),
    transformOrigin:obj.transform.origin === "center" ? "center" : "top left",mixBlendMode:obj.blend_mode ?? "normal"});
  const combinedMask = obj.mask && clip.primitives?.mask;
  const mask = maskLayer(clip,root,spec,offline,motion,Boolean(combinedMask));
  if (mask) parent.append(mask.host);
  parent.append(root);
  const text = obj.kind === "text" && textLayer(obj,clip,spec.fps,spec.fonts
    .filter(f => f.font_id === obj.style.font.font_id && f.font_set_digest === obj.style.font.digest)
    .map(f => JSON.stringify(f.family)).join(","));
  const media = (obj.kind === "image" || obj.kind === "video") && createMedia(clip,spec,offline);
  const framed = media && obj.frame ? framedMedia(media, obj.frame, obj.layout) : undefined;
  const particle = clip.primitives?.particles;
  const canvas = particle && canvasOf(obj.layout.width,obj.layout.height);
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
      buildProgramTiming(spec, obj.layout.width, obj.layout.height,
        obj.scrub?.start ?? clip.start_frame, obj.scrub?.end ?? clip.end_frame, obj.asset_ids ?? [], obj.scrub?.duration,
        obj.scrub?.offset),
      paint,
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
  if(combinedMask) {
    const content = document.createElement("div");
    Object.assign(content.style,{width:"100%",height:"100%"});
    content.append(...Array.from(root.childNodes));
    innerMask=maskLayer(clip,content,spec,offline,motion);
    root.append(innerMask!.host,content);
  }
  const grade="color_grade" in obj ? obj.color_grade : undefined;
  const visualFx = obj.visual_fx;
  const hasFilterFx = Boolean(
    visualFx && (visualFx.invert || visualFx.thermal || visualFx.posterize || visualFx.hue_rotate || visualFx.fisheye),
  );
  const effects=(grade || hasFilterFx || isAdjustment || clip.animations.some(a=>a.property.startsWith("color_grade.") || a.property.startsWith("filter.") || a.property.startsWith("fx."))) &&
    gradeLayer(root,grade,{backdrop:isAdjustment, fx:visualFx, size:{width:obj.layout.width, height:obj.layout.height}});
  // Directional SVG motion blur filter for whip_pan / whip_pan_up transitions (deterministic, zero runtime alloc).
  const hasWhipTransition = (spec.transitions ?? []).some(
    t => (t.kind === "whip_pan" || t.kind === "whip_pan_up") && (t.from_clip_id === clip.clip_id || t.to_clip_id === clip.clip_id),
  );
  let dirBlurHost: SVGSVGElement | undefined;
  let dirBlurEl: SVGFEGaussianBlurElement | undefined;
  let dirBlurId = "";
  if (hasWhipTransition || clip.velocity_blur) {
    dirBlurId = "dirblur" + nextId++;
    dirBlurHost = svg("svg");
    Object.assign(dirBlurHost.style, { width: "0", height: "0", position: "absolute" });
    const defs = svg("defs");
    const filt = svg("filter");
    filt.id = dirBlurId;
    filt.setAttribute("x", "-20%");
    filt.setAttribute("y", "-20%");
    filt.setAttribute("width", "140%");
    filt.setAttribute("height", "140%");
    dirBlurEl = svg("feGaussianBlur");
    dirBlurEl.setAttribute("stdDeviation", "0 0");
    filt.append(dirBlurEl);
    defs.append(filt);
    dirBlurHost.append(defs);
    parent.append(dirBlurHost);
  }
  return { root, async draw(frame:number,override?:string) {
    const local=frame-clip.start_frame, progress=unit(local/Math.max(1,clip.end_frame-clip.start_frame-1));
    let opacity=number(prop(clip,"opacity",local),obj.opacity);
    let blurX = 0, blurY = 0;
    if (local > 0 && clip.velocity_blur) {
      [blurX, blurY] = motion.blur(clip, frame, clip.velocity_blur);
    }
    root.style.clipPath="";
    const transitionFilters: string[] = [];
    for (const t of spec.transitions ?? []) {
      if (t.start_frame>frame || frame>=t.end_frame || (t.to_clip_id!==clip.clip_id && t.from_clip_id!==clip.clip_id)) continue;
      const incoming=clip.clip_id===t.to_clip_id, p=unit((frame-t.start_frame)/(t.end_frame-t.start_frame)), fade=incoming ? p : 1-p;
      const peak=1-Math.abs(2*p-1), s=p*p*(3-2*p);
      switch(t.kind) {
        case "crossfade": opacity*=fade; break;
        case "dip_to_black": {
          const level = incoming ? Math.max(0, 2*p-1) : Math.max(0, 1-2*p);
          opacity *= level;
          transitionFilters.push("brightness("+level.toFixed(3)+")");
          break;
        }
        case "dip_to_white": {
          opacity *= incoming ? (p >= 0.5 ? 1 : 0) : (p < 0.5 ? 1 : 0);
          transitionFilters.push("brightness("+(1+4.5*peak).toFixed(3)+")");
          break;
        }
        case "luma_fade": {
          if (incoming) {
            opacity *= Math.pow(s, 0.8);
            transitionFilters.push("contrast("+(1+1.35*(1-s)).toFixed(3)+") brightness("+(1+0.45*(1-s)).toFixed(3)+")");
          } else {
            opacity *= Math.pow(1-s, 1.35);
            transitionFilters.push("contrast("+(1+1.15*s).toFixed(3)+") brightness("+(1-0.35*s).toFixed(3)+")");
          }
          break;
        }
        case "whip_pan":
          if (peak > 0.04) blurX = Math.max(blurX, 18 * peak);
          break;
        case "whip_pan_up":
          if (peak > 0.04) blurY = Math.max(blurY, 18 * peak);
          break;
        case "zoom_through":
          opacity*=fade;
          if (peak > 0.04) transitionFilters.push("blur("+(4.2*peak).toFixed(2)+"px)");
          break;
        case "zoom_pull":
          opacity*=fade;
          if (peak > 0.04) transitionFilters.push("blur("+(3.6*peak).toFixed(2)+"px)");
          break;
        case "film_flash": {
          opacity *= incoming ? (p < 0.45 ? 0 : Math.min(1, (p-0.45)/0.15)) : (p < 0.55 ? 1 : Math.max(0, 1-(p-0.55)/0.15));
          transitionFilters.push("brightness("+(1+2.2*peak).toFixed(3)+") saturate("+(1+0.9*peak).toFixed(3)+") sepia("+(0.45*peak).toFixed(3)+")");
          break;
        }
        case "wipe_reveal": if(incoming) root.style.clipPath="inset(0 "+(100*(1-p))+"% 0 0)"; break;
        case "split_open": if(incoming) { const m=(50*(1-s)).toFixed(3); root.style.clipPath="inset(0 "+m+"% 0 "+m+"%)"; } break;
        case "iris_focus": if(incoming) root.style.clipPath="circle("+px(Math.hypot(obj.layout.width,obj.layout.height)/2*p)+" at center)"; break;
        case "glitch_slice": {
          opacity *= incoming ? (p < 0.35 ? 0 : 1) : (p > 0.65 ? 0 : 1);
          if (incoming && peak > 0.05) {
            const rand = glitchOffset(frame, incoming);
            const topCut = Math.round(rand * 30 * peak);
            const bottomCut = Math.round((1 - rand) * 20 * peak);
            root.style.clipPath = "inset(" + topCut + "% 0 " + bottomCut + "% 0)";
          }
          transitionFilters.push("contrast("+(1+0.45*peak).toFixed(3)+") saturate("+(1+0.8*peak).toFixed(3)+")");
          break;
        }
      }
    }
    root.style.left="0px"; root.style.top="0px"; root.style.opacity=String(opacity);
    const placement = motion.at(frame).placement(clip);
    root.style.transformOrigin = placement.origin;
    root.style.transform = placement.css;
    if (dirBlurEl) {
      dirBlurEl.setAttribute("stdDeviation", blurX.toFixed(2) + " " + blurY.toFixed(2));
      if (blurX || blurY) transitionFilters.push("url(#" + dirBlurId + ")");
    }
    const adjBlur = obj.kind === "adjustment" ? (obj.blur_px ?? 0) : 0;
    const adjBloom = obj.kind === "adjustment" ? (obj.bloom ?? 0) : 0;
    const effIntensity = number(prop(clip,"color_grade.intensity",local),grade?.intensity ?? 1);
    const animBloom = prop(clip,"filter.bloom",local);
    const baseBloom = Math.max(adjBloom, (grade?.bloom ?? 0) * effIntensity);
    const effBloom = typeof animBloom === "number" ? animBloom : baseBloom;
    const animStreak = prop(clip,"filter.anamorphic_streak",local);
    const effStreak = typeof animStreak === "number" ? animStreak : (grade?.anamorphic_streak ?? 0) * effIntensity;
    const fxState = effects ? {
      invert: number(prop(clip, "fx.invert", local), visualFx?.invert ?? 0),
      thermal: number(prop(clip, "fx.thermal", local), visualFx?.thermal ?? 0),
      posterize: number(prop(clip, "fx.posterize", local), visualFx?.posterize ?? 0),
      hueRotate: number(prop(clip, "fx.hue_rotate", local), visualFx?.hue_rotate ?? 0),
      fisheye: number(prop(clip, "fx.fisheye", local), visualFx?.fisheye ?? 0),
    } : undefined;
    if(effects) effects.draw(frame,effIntensity,
      number(prop(clip,"color_grade.saturation",local),grade?.saturation??0),number(prop(clip,"filter.blur",local),adjBlur),
      number(prop(clip,"filter.motion_blur",local),0), effBloom, effStreak, fxState);
    else root.style.filter="";
    if (transitionFilters.length) {
      root.style.filter=(root.style.filter ? root.style.filter+" " : "")+transitionFilters.join(" ");
    }
    if (mask) await mask.draw(local,progress,frame);
    if (innerMask) await innerMask.draw(local,progress,frame);
    if (programDraw && obj.kind === "program") {
      // HUD mounting enables pointer events on layer roots. Keep transparent overlays pass-through.
      root.style.pointerEvents = "none";
      await programDraw(frame + (obj.scrub?.offset ?? 0));
    }
    if (text) text.draw(frame,local,progress);
    if (media) {
      await media.draw(frame,override);
      framed?.position();
    }
    if (cloud && particle) cloud.draw(particle,progress);
    const reveal=prop(clip,"path.reveal",local);
    if (shape && typeof reveal === "number") for (const path of shape.paths) {
      path.style.strokeDasharray = "1";
      path.style.strokeDashoffset = String(1 - reveal);
    }
  }, dispose(){ if(media) media.dispose(); if(effects) effects.dispose(); cloud?.dispose(); mask?.dispose(); innerMask?.dispose(); programDraw?.dispose(); dirBlurHost?.remove(); programEl?.remove(); root.remove(); }};
}
