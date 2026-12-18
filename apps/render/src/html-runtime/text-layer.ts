import { overshoot, speedGraph, typographyAt, type Vec2 } from "@rookie/motion-math";
import { deriveTextParts, type VideoClip, type VideoSpec, type VideoTextObject } from "@rookie/video-spec";
import { svg } from "./media";
import { hexWithOpacity, textPaint, type Inline } from "./text-paint";
import { numberValue, propertyReader, px, unit } from "./scene-motion";

let nextTextId = 0;

export function textLayer(obj: VideoTextObject, clip: VideoClip, fps: VideoSpec["fps"], font: string) {
  const prop = propertyReader(fps);
  const el = document.createElement("div");
  const s = obj.style;
  const strokes = obj.strokes ?? [];
  const shadows = obj.shadows ?? [];
  // A width animation can introduce its own band on an unpainted glyph.
  const animatedStroke = !strokes.length && clip.animations.some(a => a.property === "text.stroke_width");
  if (!font) throw new Error("No verified font for " + obj.object_id);
  const compact = (s.background_mode === "pill" || s.background_mode === "box") && !!(s.background || s.border || s.finish === "gradient_pill");
  const centered = compact || !obj.text_path;
  const plate = centered ? document.createElement("div") : el;
  if (centered) {
    Object.assign(el.style, {
      display: "flex",
      alignItems: "center",
      justifyContent: { left: "flex-start", center: "center", right: "flex-end" }[s.align],
    });
    Object.assign(plate.style, compact
      ? { display: "inline-block", width: "fit-content", maxWidth: "100%", height: "auto", boxSizing: "border-box" }
      : { position: "relative", width: "100%", height: "auto", boxSizing: "border-box" });
    el.append(plate);
  }
  Object.assign(el.style, {
    width: "100%", height: "100%", position: "relative", overflow: "hidden", whiteSpace: "pre-wrap",
    fontFamily: font, fontSize: px(s.font_size), fontWeight: String(s.weight), textAlign: s.align, lineHeight: String(s.line_height),
    letterSpacing: s.letter_spacing + "em", color: s.color, textTransform: s.text_transform,
    textWrap: "balance",
  });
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
  if (s.finish === "gradient_pill") plate.style.backgroundImage = "linear-gradient(110deg,#e2e9fd,#ebdaf5 60%,#f8e7ef)";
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
  if (wordAnchors.length && sourceParts.filter(p => p.kind === "word").length !== wordAnchors.length) {
    throw new Error("Word windows must match text word parts");
  }
  const parts = sourceParts
    .filter(p => animatedIds.has(p.part_id) || p.kind === "line" || p.kind === motionKind || wordAnchors.length && p.kind === "word")
    .sort((a, b) => a.text_range.start - b.text_range.start || b.text_range.end - a.text_range.end ||
      ["line", "word", "grapheme"].indexOf(a.kind) - ["line", "word", "grapheme"].indexOf(b.kind));
  const chars = Array.from(obj.text);
  const paint = textPaint(plate, {
    ...obj, shadows, strokes: animatedStroke ? [{ color: "currentColor", width: 0, opacity: 1 }] : strokes,
  }, "type" + nextTextId++);
  // One traversal assigns ranges, run boundaries and stagger indices to every paint pass.
  const spans: { nodes: Inline[]; id: string; word: number; line: number }[] = [];
  let index = 0, word = 0, line = 0;
  const runs = obj.spans ?? [{ text: obj.text }];
  const leaves: { nodes: Inline[]; size: number; unit: number }[] = [];
  const clipRiseUnits: { wrapper: HTMLSpanElement; el: HTMLSpanElement; unit: number }[] = [];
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
        if (chars[start] !== "\n" || chars[start - 1] !== "\r") {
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
      if (motion && !clipRise && unitNo >= 0) leaves.push({ nodes, size, unit: unitNo });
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
        Object.assign(span.style, { position: "relative", display: "inline-block" });
        if (lineIndex > 0) span.style.fontSize = px(Math.round(s.font_size * s.secondary_line_scale));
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
      spans.push({ nodes, id: p.part_id, word: p.kind === "word" ? word++ : -1, line: lineIndex });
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
        clipRiseUnits.push({ wrapper: span, el: inner, unit: nextUnit });
        return inner;
      }) : nodes;
      populate(children, range.start, range.end, lineIndex < 0 ? lineNo : lineIndex, nextUnit);
      cursor = range.end;
    }
    append(parents, cursor, end, lineNo, unitNo);
  }

  populate(paint.layers, 0, chars.length);
  if (s.background_mode === "line") { plate.style.backgroundColor = ""; plate.style.border = ""; }

  function animateText(nodes: Inline[], local: number, id: string | null) {
    for (const [p, css, suffix] of [
      ["text.color", "color", ""], ["text.weight", "fontWeight", ""], ["text.letter_spacing", "letterSpacing", "em"],
    ] as const) {
      const value = prop(clip, p, local, id);
      if (value !== undefined) for (const node of nodes) node.style[css] = value + suffix;
    }
    const width = prop(clip, "text.stroke_width", local, id);
    const color = prop(clip, "text.stroke_color", local, id);
    if (width !== undefined || color !== undefined) {
      paint.setStroke(
        id === null ? paint.layers : nodes,
        typeof width === "number" ? width : undefined,
        typeof color === "string" ? color : undefined,
      );
    }
  }

  return {
    element: el,
    draw(frame: number, local: number, progress: number) {
      const typo = clip.primitives?.typography;
      const typ = typo && typographyAt(frame * fps.den / fps.num, progress, typo);
      if (typ) Object.assign(el.style, {
        left: px(typ.left_px), top: px(typ.top_px), fontWeight: String(typ.wght),
        fontVariationSettings: '"wght" ' + typ.wght, letterSpacing: px(typ.letter_spacing_px),
        lineHeight: String(typ.line_height), clipPath: typ.clip_path,
      });
      animateText([el], local, null);
      for (const part of spans) animateText(part.nodes, local, part.id);
      if (motion && clipRise) for (const item of clipRiseUnits) {
        const p = unit((local - item.unit * motion.stagger_frames) / motion.duration_frames);
        const eased = speedGraph(p, .16, 1, .3, 1);
        item.wrapper.style.overflow = p >= 1 ? "visible" : "hidden";
        item.el.style.transform = `translateY(${((1 - eased) * 112).toFixed(2)}%)`;
      } else if (motion) for (const leaf of leaves) {
        const p = unit((local - leaf.unit * motion.stagger_frames) / motion.duration_frames);
        const factor = motion.effect === "spring" ? overshoot(p, { cycles: 1.25, decay: 4 }) : speedGraph(p, .16, 1, .3, 1);
        const size = px(Math.round(leaf.size * factor));
        for (const node of leaf.nodes) node.style.fontSize = size;
      }
      for (const part of spans) {
        const at = prop(clip, "transform.position", local, part.id) as Vec2 | undefined;
        const scale = numberValue(prop(clip, "transform.scale", local, part.id), 1);
        const angle = numberValue(prop(clip, "transform.rotation", local, part.id), 0);
        const rx = numberValue(prop(clip, "transform.rotate_x", local, part.id), 0);
        const ry = numberValue(prop(clip, "transform.rotate_y", local, part.id), 0);
        const transform = (rx || ry ? `perspective(${obj.transform.perspective ?? 1200}px) rotateX(${rx}deg) rotateY(${ry}deg) ` : "") +
          (scale !== 1 ? "scale(" + scale + ")" : "") + (angle ? " rotate(" + angle + "deg)" : "");
        const opacity = String(numberValue(prop(clip, "opacity", local, part.id), 1) * (part.line > 0 ? s.secondary_line_opacity : 1));
        const blur = numberValue(prop(clip, "filter.blur", local, part.id), 0);
        const w = wordAnchors[part.word];
        let clipPath = "";
        if (w) {
          const seconds = frame * fps.den / fps.num;
          const node = part.nodes[0];
          const width = node instanceof HTMLElement ? node.offsetWidth : node.getComputedTextLength();
          const reveal = Math.round(width * (1 - unit((seconds - w.start_s) / (w.end_s - w.start_s))));
          if (reveal) clipPath = "inset(0 " + px(reveal) + " 0 0)";
        }
        for (const node of part.nodes) {
          if (at) { node.style.left = px(Math.round(at[0])); node.style.top = px(Math.round(at[1])); }
          node.style.transform = transform;
          node.style.opacity = opacity;
          node.style.filter = blur ? "blur(" + px(blur) + ")" : "";
          if (w) node.style.clipPath = clipPath;
        }
      }
      paint.draw(local);
    },
  };
}
