import { overshoot, speedGraph, maskAt, subpathMorph, typographyAt, type Vec2 } from "@rookie/motion-math";
import { deriveTextParts, evaluateProperty, type VideoClip, type VideoSpec, type VideoTextObject } from "@rookie/video-spec";
import { canvasOf, createMedia, svg } from "./media";
import { textPaint, type Inline } from "./text-paint";
import { shapeLayer } from "./shapes";
import { gradeLayer } from "./grade";
import { authoredDraw, type Paint, type Surface } from "./programs/pen";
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
const prop = (clip: VideoClip, p: Prop, f: number, part: string | null = null) =>
  evaluateProperty(clip.animations, clip.object.object_id, p, f, part);
let nextId = 0;

function textLayer(obj: VideoTextObject, clip: VideoClip, fps: VideoSpec["fps"], font: string) {
  const el = document.createElement("div");
  const s = obj.style;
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
    textWrap: "balance", paintOrder: "stroke fill",
    webkitTextStroke: s.stroke ? px(s.stroke.width) + " " + s.stroke.color : "",
    textShadow: s.shadow ? [...s.shadow.offset.map(px), px(s.shadow.blur), s.shadow.color].join(" ") : "" });
  (el.style as CSSStyleDeclaration & { webkitFontSmoothing?: string }).webkitFontSmoothing = "antialiased";
  Object.assign(plate.style, {
    padding: [...s.background_padding].reverse().map(px).join(" "),
    borderRadius: px(s.background_mode === "pill" ? 999 : s.background_radius),
    backgroundColor: s.background ? s.background + Math.round(s.background_opacity * 255).toString(16).padStart(2, "0") : "",
    border: s.border ? px(s.border.width) + " solid " + s.border.color : "",
    ...(compact && s.background && s.background_opacity < 1
      ? { backdropFilter: "blur(12px) saturate(1.2)", webkitBackdropFilter: "blur(12px) saturate(1.2)", boxShadow: "0 8px 24px rgba(0, 0, 0, 0.14)" }
      : {}),
  });
  if (s.finish === "chrome" || s.finish === "split_ink") {
    plate.style.backgroundImage = s.finish === "chrome" ? "linear-gradient(#fff 8%,#dce6ed 44%,#80909d 50%,#e9f3fb 80%)" : "linear-gradient(100deg,#fff2dc 53%,#ff9e87 53%)";
    plate.style.backgroundClip="text"; plate.style.webkitTextFillColor="transparent";
  }
  if (s.finish === "outline") el.style.webkitTextFillColor="transparent";
  if (s.finish === "gradient_pill") plate.style.backgroundImage="linear-gradient(110deg,#e2e9fd,#ebdaf5 60%,#f8e7ef)";
  const animatedIds = new Set(clip.animations.map(a => a.target_text_part_id).filter(Boolean));
  const wordAnchors = clip.primitives?.typography?.word_windows ?? [];
  const motion = obj.motion;
  const styled = !!(obj.spans || obj.strokes || obj.shadows || obj.fill_gradient || motion || obj.text_path);
  const motionKind = motion?.unit === "character" ? "grapheme" : motion ? "word" : undefined;
  const sourceParts = [...obj.parts];
  for (const kind of ["line", "word", "grapheme"] as const) {
    if ((kind === "line" && styled || kind === motionKind || kind === "word" && wordAnchors.length) &&
        !sourceParts.some(p => p.kind === kind)) sourceParts.push(...deriveTextParts(obj.text, kind));
  }
  if (wordAnchors.length && sourceParts.filter(p => p.kind === "word").length !== wordAnchors.length)
    throw new Error("Word windows must match text word parts");
  const parts = sourceParts.filter(p => animatedIds.has(p.part_id) || p.kind === "line" || p.kind === motionKind || wordAnchors.length && p.kind === "word")
    .sort((a,b) => a.text_range.start-b.text_range.start || b.text_range.end-a.text_range.end ||
      ["line","word","grapheme"].indexOf(a.kind)-["line","word","grapheme"].indexOf(b.kind));
  const chars = Array.from(obj.text);
  const paint = textPaint(plate, obj, "type" + nextId++);
  const spans: {el: HTMLSpanElement | SVGTSpanElement; id: string; word: number; line: number}[] = [];
  let index = 0, word = 0, line = 0;
  const runs = obj.spans ?? [{text: obj.text}];
  const leaves: {el: Inline; size: number; unit: number}[] = [];
  let runIndex = 0, runEnd = Array.from(runs[0].text).length, unitIndex = 0;
  function append(node: Inline, start: number, end: number, lineNo: number, unitNo: number) {
    if (!styled) {
      node.append(chars.slice(start, end).join(""));
      return;
    }
    while (start < end) {
      if (start === runEnd) runEnd += Array.from(runs[++runIndex].text).length;
      const run = runs[runIndex], until = Math.min(end, runEnd);
      const value = chars.slice(start, until).join("");
      const leaf = paint.append(node, value, run);
      if (run.weight) {
        leaf.style.fontWeight = String(run.weight);
        leaf.style.fontVariationSettings = `"wght" ${run.weight}`;
      }
      const lineSize = s.font_size * (lineNo > 0 ? s.secondary_line_scale : 1);
      const size = Math.max(1, Math.round(run.font_size ?? (lineSize * (run.font_size_scale ?? 1))));
      leaf.style.fontSize = px(size);
      if (motion && unitNo >= 0) leaves.push({el: leaf, size, unit: unitNo});
      start = until;
    }
  }
  function populate(node: Inline, start: number, end: number, lineNo = 0, unitNo = -1) {
    let cursor = start;
    while (index < parts.length) {
      const p = parts[index], range = p.text_range;
      if (range.start >= end || range.end > end) break;
      if (range.start < cursor || range.end <= range.start) { index++; continue; }
      append(node, cursor, range.start, lineNo, unitNo);
      const span = obj.text_path ? svg("tspan") : document.createElement("span");
      span.dataset.partId = p.part_id;
      Object.assign(span.style, { position: "relative", display: "inline-block" });
      const lineIndex=p.kind === "line" ? line++ : -1;
      if(lineIndex>0) span.style.fontSize=px(Math.round(s.font_size*s.secondary_line_scale));
      if(lineIndex>=0 && s.background_mode==="line"){
        Object.assign(span.style,{backgroundColor:plate.style.backgroundColor,borderRadius:plate.style.borderRadius,border:plate.style.border});
      }
      spans.push({el:span, id:p.part_id, word:p.kind === "word" ? word++ : -1,line:lineIndex});
      index++;
      populate(span, range.start, range.end, lineIndex < 0 ? lineNo : lineIndex, p.kind === motionKind ? unitIndex++ : unitNo);
      node.append(span);
      cursor = range.end;
    }
    append(node, cursor, end, lineNo, unitNo);
  }
  populate(paint.container, 0, chars.length);
  if (s.background_mode==="line"){ plate.style.backgroundColor=""; plate.style.border=""; }
  return { element: el, draw(frame:number, local:number, progress:number) {
    if(s.finish==="neon") el.style.textShadow="0 0 "+px(8+4*Math.cos(local*0.13))+" #13c9c0";
    const typo = clip.primitives?.typography;
    const typ = typo && typographyAt(frame * fps.den / fps.num, progress, typo);
    if (typ) Object.assign(el.style, { left:px(typ.left_px), top:px(typ.top_px), fontWeight:String(typ.wght),
      fontVariationSettings:'"wght" ' + typ.wght, letterSpacing:px(typ.letter_spacing_px), lineHeight:String(typ.line_height), clipPath:typ.clip_path });
    for (const [p, css, suffix] of [
      ["text.color","color",""],["text.stroke_color","webkitTextStrokeColor",""],["text.stroke_width","webkitTextStrokeWidth","px"],
      ["text.weight","fontWeight",""],["text.letter_spacing","letterSpacing","em"],
    ] as const) {
      const v = prop(clip,p,local);
      if (v !== undefined) el.style[css] = v + suffix;
      for (const part of spans) {
        const value = prop(clip,p,local,part.id);
        if (value !== undefined) part.el.style[css] = value + suffix;
      }
    }
    if (motion) for (const leaf of leaves) {
      const p = unit((local - leaf.unit * motion.stagger_frames) / motion.duration_frames);
      const factor = motion.effect === "spring" ? overshoot(p, {cycles: 1.25, decay: 4}) : speedGraph(p, .16, 1, .3, 1);
      leaf.el.style.fontSize = px(Math.round(leaf.size * factor));
    }
    for (const part of spans) {
      const at = prop(clip,"transform.position",local,part.id) as Vec2 | undefined;
      if (at) { part.el.style.left=px(Math.round(at[0])); part.el.style.top=px(Math.round(at[1])); }
      const scale = number(prop(clip,"transform.scale",local,part.id),1), angle = number(prop(clip,"transform.rotation",local,part.id),0);
      part.el.style.transform = (scale !== 1 ? "scale("+scale+")" : "") + (angle ? " rotate("+angle+"deg)" : "");
      part.el.style.opacity=String(number(prop(clip,"opacity",local,part.id),1)*(part.line>0?s.secondary_line_opacity:1));
      const blur=number(prop(clip,"filter.blur",local,part.id),0);
      part.el.style.filter=blur?"blur("+px(blur)+")":"";
      if (part.word >= 0 && wordAnchors[part.word]) {
        const seconds = frame * fps.den / fps.num;
        const w = wordAnchors[part.word];
        const reveal = Math.round((part.el instanceof SVGTSpanElement ? part.el.getComputedTextLength() : part.el.offsetWidth) * (1-unit((seconds-w.start_s)/(w.end_s-w.start_s))));
        part.el.style.clipPath = "inset(0 " + px(reveal) + " 0 0)";
      }
    }
    paint.draw();
  }};
}

function maskLayer(clip: VideoClip, root: HTMLElement, spec: VideoSpec, offline: boolean, nativeOnly = false) {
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
    if (matteClip && matteClip.clip_id !== clip.clip_id) {
      const mode = mask.matte_mode ?? "alpha";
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
      const matteLayer = createLayer(matteClip, spec, foBody, offline);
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

export function createLayer(clip: VideoClip, spec: VideoSpec, parent: HTMLElement, offline: boolean) {
  const obj = clip.object;
  if (obj.kind === "audio") throw new Error("Invalid visual layer");
  const root = document.createElement("div");
  Object.assign(root.dataset,{clipId:clip.clip_id,objectId:obj.object_id,objectKind:obj.kind});
  Object.assign(root.style,{position:"absolute",width:px(obj.layout.width),height:px(obj.layout.height),
    transformOrigin:obj.transform.origin === "center" ? "center" : "top left",mixBlendMode:obj.blend_mode ?? "normal"});
  const combinedMask = obj.mask && clip.primitives?.mask;
  const mask = maskLayer(clip,root,spec,offline,Boolean(combinedMask));
  if (mask) parent.append(mask.host);
  parent.append(root);
  const text = obj.kind === "text" && textLayer(obj,clip,spec.fps,spec.fonts
    .filter(f => f.font_id === obj.style.font.font_id && f.font_set_digest === obj.style.font.digest)
    .map(f => JSON.stringify(f.family)).join(","));
  const media = ["image","web","video"].includes(obj.kind) && createMedia(clip,spec,offline);
  const particle = clip.primitives?.particles;
  const canvas = particle && canvasOf(obj.layout.width,obj.layout.height);
  const cloud = canvas && particles(canvas);
  const shape = !canvas && obj.kind === "shape" && shapeLayer(obj);
  const isAdjustment = obj.kind === "adjustment";
  let programDraw: ((frame: number) => Promise<void>) | undefined;
  let programEl: Surface | undefined;
  if (obj.kind === "program") {
    const paint = obj.asset_path ? (window as unknown as { __ROOKIE_RENDER__?: Record<string, Paint> }).__ROOKIE_RENDER__?.[obj.asset_path] : undefined;
    if (!paint) throw new Error("Missing compiled program render for " + clip.clip_id);
    programEl = obj.program_kind === "html" ? document.createElement("div") : obj.program_kind === "svg" ? svg("svg") : canvasOf(obj.layout.width, obj.layout.height);
    programEl.setAttribute("width", String(Math.round(obj.layout.width)));
    programEl.setAttribute("height", String(Math.round(obj.layout.height)));
    Object.assign(programEl.style, { position: "absolute", inset: "0", width: "100%", height: "100%" });
    if (programEl instanceof SVGSVGElement) programEl.setAttribute("viewBox", "0 0 " + obj.layout.width + " " + obj.layout.height);
    const assetMap = Object.fromEntries((obj.asset_ids ?? []).map(id => [id, spec.program_assets![id].url]));
    programDraw = authoredDraw(programEl, obj.program_kind, {
      width: obj.layout.width, height: obj.layout.height, fps: spec.fps.num / spec.fps.den,
      durationFrames: spec.duration_frames, sceneStartFrame: clip.start_frame, sceneEndFrame: clip.end_frame,
      assets: assetMap,
    }, paint);
    root.append(programEl);
  }
  if (isAdjustment) {
    root.style.pointerEvents = "none";
  } else if (canvas) root.append(canvas);
  else if (text) root.append(text.element);
  else if (media) root.append(media.element);
  else if (shape) {
    root.style.pointerEvents = "none";
    root.append(shape.element);
  }
  if ("frame" in obj && obj.frame) {
    const f=obj.frame; Object.assign(root.style,{borderRadius:px(f.corner_radius), overflow:"hidden",
      border:f.border_width ? px(f.border_width)+" solid "+f.border_color : "",
      boxShadow:f.shadow && f.shadow!=="none" ? "0 6px 16px #0005" : ""});
  }
  let innerMask: ReturnType<typeof maskLayer>;
  if(combinedMask) {
    const content = document.createElement("div");
    Object.assign(content.style,{width:"100%",height:"100%"});
    content.append(...Array.from(root.childNodes));
    innerMask=maskLayer(clip,content,spec,offline);
    root.append(innerMask!.host,content);
  }
  const grade="color_grade" in obj ? obj.color_grade : undefined;
  const effects=(grade || isAdjustment || clip.animations.some(a=>a.property.startsWith("color_grade.") || a.property.startsWith("filter."))) &&
    gradeLayer(root,grade,{backdrop:isAdjustment});
  // Directional SVG motion blur filter for whip_pan / whip_pan_up transitions (deterministic, zero runtime alloc).
  const hasWhipTransition = (spec.transitions ?? []).some(
    t => (t.kind === "whip_pan" || t.kind === "whip_pan_up") && (t.from_clip_id === clip.clip_id || t.to_clip_id === clip.clip_id),
  );
  let dirBlurHost: SVGSVGElement | undefined;
  let dirBlurEl: SVGFEGaussianBlurElement | undefined;
  let dirBlurId = "";
  if (hasWhipTransition) {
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
    const offset=(prop(clip,"transform.position",local) ?? [0,0]) as Vec2;
    let left=obj.layout.x+obj.transform.x+offset[0], top=obj.layout.y+obj.transform.y+offset[1];
    let opacity=number(prop(clip,"opacity",local),obj.opacity);
    let scale=number(prop(clip,"transform.scale",local),obj.transform.scale);
    const rot=number(prop(clip,"transform.rotation",local),obj.transform.rotation);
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
          left += (incoming ? 1-s : -s)*spec.width;
          if (peak > 0.04) {
            if (dirBlurEl) {
              dirBlurEl.setAttribute("stdDeviation", (18 * peak).toFixed(2) + " 0");
              transitionFilters.push("url(#" + dirBlurId + ")");
            } else {
              transitionFilters.push("blur("+(5.5*peak).toFixed(2)+"px)");
            }
          }
          break;
        case "whip_pan_up":
          top += (incoming ? 1-s : -s)*spec.height;
          if (peak > 0.04) {
            if (dirBlurEl) {
              dirBlurEl.setAttribute("stdDeviation", "0 " + (18 * peak).toFixed(2));
              transitionFilters.push("url(#" + dirBlurId + ")");
            } else {
              transitionFilters.push("blur("+(5.5*peak).toFixed(2)+"px)");
            }
          }
          break;
        case "zoom_through":
          scale*=incoming ? 0.8+0.2*s : 1+0.25*s; opacity*=fade;
          if (peak > 0.04) transitionFilters.push("blur("+(4.2*peak).toFixed(2)+"px)");
          break;
        case "zoom_pull":
          scale*=incoming ? 1.28-0.28*s : 1-0.22*s; opacity*=fade;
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
          const hash = Math.sin(frame * 12.9898 + (incoming ? 1.7 : 0.3)) * 43758.5453;
          const rand = hash - Math.floor(hash);
          left += (rand - 0.5) * spec.width * 0.08 * peak;
          opacity *= incoming ? (p < 0.35 ? 0 : 1) : (p > 0.65 ? 0 : 1);
          if (incoming && peak > 0.05) {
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
    const sx=scale*(obj.transform.flip_x?-1:1), sy=scale*(obj.transform.flip_y?-1:1);
    root.style.transform="translate3d("+left.toFixed(3)+"px,"+top.toFixed(3)+"px,0)"+(sx!==1 || sy!==1 ? " scale("+sx+","+sy+")" : "")+(rot ? " rotate("+rot+"deg)" : "");
    const adjBlur = obj.kind === "adjustment" ? (obj.blur_px ?? 0) : 0;
    const adjBloom = obj.kind === "adjustment" ? (obj.bloom ?? 0) : 0;
    if(effects) effects.draw(frame,number(prop(clip,"color_grade.intensity",local),grade?.intensity ?? 1),
      number(prop(clip,"color_grade.saturation",local),grade?.saturation??0),number(prop(clip,"filter.blur",local),adjBlur),
      number(prop(clip,"filter.motion_blur",local),0), number(prop(clip,"filter.bloom",local),adjBloom));
    else root.style.filter="";
    if (transitionFilters.length) {
      root.style.filter=(root.style.filter ? root.style.filter+" " : "")+transitionFilters.join(" ");
    }
    if (mask) await mask.draw(local,progress,frame);
    if (innerMask) await innerMask.draw(local,progress,frame);
    if (programDraw) await programDraw(frame);
    if (text) text.draw(frame,local,progress);
    if (media) await media.draw(frame,override);
    if (cloud && particle) cloud.draw(particle,progress);
    const reveal=prop(clip,"path.reveal",local);
    if (shape && typeof reveal === "number") for (const path of shape.paths) {
      path.style.strokeDasharray = "1";
      path.style.strokeDashoffset = String(1 - reveal);
    }
  }, dispose(){ if(media) media.dispose(); if(effects) effects.dispose(); cloud?.dispose(); mask?.dispose(); innerMask?.dispose(); dirBlurHost?.remove(); programEl?.remove(); root.remove(); }};
}
