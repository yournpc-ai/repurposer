import type { VideoTextObject } from "@rookie/video-spec";
import { svg } from "./media";

type Run = NonNullable<VideoTextObject["spans"]>[number];
export type Inline = HTMLElement | SVGTextContentElement;

export function hexWithOpacity(hex: string, opacity: number): string {
  if (hex === "currentColor") return hex;
  const rgb = parseInt(hex.slice(1), 16);
  return `rgba(${rgb >> 16}, ${(rgb >> 8) & 255}, ${rgb & 255}, ${opacity})`;
}

const backplates = {
  tape: "polygon(1% 8%,99% 0,98% 93%,0 100%)",
  slant: "polygon(5% 0,100% 0,95% 100%,0 100%)",
  brush: "polygon(1% 16%,8% 10%,4% 7%,94% 0,91% 6%,100% 4%,96% 18%,99% 25%,96% 62%,100% 71%,94% 80%,97% 89%,6% 100%,9% 92%,0 94%,4% 68%,0 74%,3% 37%)",
};

export function textPaint(el: HTMLElement, obj: VideoTextObject, id: string) {
  const style = obj.style;
  const mode = style.background_mode;
  if (mode === "tape" || mode === "brush" || mode === "slant") {
    const plate = document.createElement("div");
    Object.assign(plate.style, {position: "absolute", inset: "0", pointerEvents: "none",
      backgroundColor: el.style.backgroundColor, clipPath: backplates[mode], zIndex: "-1"});
    el.style.isolation = "isolate";
    el.style.backgroundColor = "";
    el.append(plate);
  }
  // Each band adds its own thickness around the inner bands.
  let radius = 0;
  const outlines = [...(obj.strokes ?? [])].reverse().map(stroke => {
    radius += stroke.width;
    return {...stroke, width: radius};
  }).reverse();
  const gradient = obj.fill_gradient;
  const finishGradient = style.finish === "chrome"
    ? "linear-gradient(#fff 8%,#dce6ed 44%,#80909d 50%,#e9f3fb 80%)"
    : style.finish === "split_ink" ? "linear-gradient(100deg,#fff2dc 53%,#ff9e87 53%)" : undefined;
  const neon = (local: number) => `0 0 ${8 + 4*Math.cos(local*.13)}px #13c9c0`;
  // A width keyframe controls the band against the face. Outer bands keep their own thickness.
  const innerWidth = outlines.at(-1)?.width ?? 0;
  const innerOpacity = outlines.at(-1)?.opacity ?? 1;
  if (obj.text_path) {
    const highlights: {run: SVGTSpanElement; boxes: SVGElement}[] = [];
    const drawing = svg("svg"), defs = svg("defs"), path = svg("path");
    drawing.setAttribute("width", "100%");
    drawing.setAttribute("height", "100%");
    path.id = id + "-curve";
    path.setAttribute("d", obj.text_path);
    defs.append(path);
    if (gradient) {
      const fill = svg("linearGradient");
      fill.id = id + "-ink";
      // Anchor ink to the title box. Animated glyph bounds can retain a previous
      // frame's gradient transform in Chrome when a path is sought out of order.
      const angle = gradient.angle * Math.PI / 180;
      const dx = Math.sin(angle), dy = -Math.cos(angle);
      const {width, height} = obj.layout;
      const length = Math.abs(width * dx) + Math.abs(height * dy);
      fill.setAttribute("gradientUnits", "userSpaceOnUse");
      fill.setAttribute("x1", String((width - length*dx)/2));
      fill.setAttribute("y1", String((height - length*dy)/2));
      fill.setAttribute("x2", String((width + length*dx)/2));
      fill.setAttribute("y2", String((height + length*dy)/2));
      for (const [i, color] of gradient.colors.entries()) {
        const stop = svg("stop");
        stop.setAttribute("offset", String(i / (gradient.colors.length - 1)));
        stop.setAttribute("stop-color", color);
        fill.append(stop);
      }
      defs.append(fill);
    }
    const bars = svg("g"), ink = svg("g"), text = svg("text"), curve = svg("textPath");
    drawing.append(defs, bars, ink);
    curve.setAttribute("href", "#" + path.id);
    const offset = {left: "0%", center: "50%", right: "100%"}[style.align];
    curve.setAttribute("startOffset", offset);
    text.setAttribute("text-anchor", {left: "start", center: "middle", right: "end"}[style.align]);
    text.setAttribute("fill", gradient ? `url(#${id}-ink)` : "currentColor");
    text.style.whiteSpace = "pre";
    text.id = id + "-glyphs";
    text.append(curve);
    const bands: {outer: SVGFEMorphologyElement; flood: SVGFEFloodElement}[] = [];
    if (outlines.length || obj.shadows?.length) {
      const filter = svg("filter"), merge = svg("feMerge");
      filter.id = id + "-paint";
      filter.setAttribute("filterUnits", "userSpaceOnUse");
      filter.setAttribute("width", String(obj.layout.width));
      filter.setAttribute("height", String(obj.layout.height));
      filter.setAttribute("x", "0");
      filter.setAttribute("y", "0");
      filter.setAttribute("color-interpolation-filters", "sRGB");
      function composite(color: string, opacity: number, alpha: string) {
        const flood = svg("feFlood"), tint = svg("feComposite"), layer = svg("feMergeNode");
        flood.setAttribute("flood-color", color);
        flood.setAttribute("flood-opacity", String(opacity));
        tint.setAttribute("operator", "in");
        tint.setAttribute("in2", alpha);
        const result = "layer" + merge.children.length;
        tint.setAttribute("result", result);
        layer.setAttribute("in", result);
        filter.append(flood, tint);
        merge.append(layer);
        return flood;
      }
      for (const shadow of [...(obj.shadows ?? [])].reverse()) {
        const blur = svg("feGaussianBlur"), offset = svg("feOffset");
        blur.setAttribute("in", "SourceAlpha");
        blur.setAttribute("stdDeviation", String(shadow.blur / 2));
        offset.setAttribute("dx", String(shadow.offset[0]));
        offset.setAttribute("dy", String(shadow.offset[1]));
        offset.setAttribute("result", "shadow");
        filter.append(blur, offset);
        composite(shadow.color, shadow.opacity, "shadow");
      }
      for (const stroke of outlines) {
        const outer = svg("feMorphology");
        outer.setAttribute("in", "SourceAlpha");
        outer.setAttribute("operator", "dilate");
        outer.setAttribute("radius", String(stroke.width));
        outer.setAttribute("result", "outline");
        filter.append(outer);
        bands.push({outer, flood: composite(stroke.color, stroke.opacity, "outline")});
      }
      const foreground = svg("feMergeNode");
      foreground.setAttribute("in", "SourceGraphic");
      merge.append(foreground);
      filter.append(merge);
      defs.append(filter);
      ink.setAttribute("filter", `url(#${filter.id})`);
    }
    ink.append(text);
    el.append(drawing);
    if (finishGradient) Object.assign(el.style, {
      backgroundImage: finishGradient, backgroundClip: "text", webkitTextFillColor: "transparent",
    });
    if (style.finish === "outline") el.style.webkitTextFillColor = "transparent";
    if (path.getTotalLength() === 0) throw new Error("Text path must have measurable length");
    function appendPath(parent: Inline, value: string, run?: Run) {
      const span = svg("tspan");
      if (run?.color) span.setAttribute("fill", run.color);
      if (run?.background) {
        const boxes = svg("g");
        boxes.setAttribute("fill", run.background);
        bars.append(boxes);
        highlights.push({run: span, boxes});
      }
      span.textContent = value;
      parent.append(span);
      return span;
    }
    function setStroke(nodes: Inline[], width?: number, color?: string) {
      if (nodes[0] === curve) {
        if (width != null) bands.forEach(({outer}, i) =>
          outer.setAttribute("radius", String(outlines[i].width - innerWidth + width)));
        if (color) bands.at(-1)?.flood.setAttribute("flood-color", color);
      } else {
        // A path filter paints the whole curve. Local overrides belong to the selected tspan.
        if (width != null) nodes[0].style.webkitTextStrokeWidth = width + "px";
        if (color) nodes[0].style.webkitTextStrokeColor = hexWithOpacity(color, innerOpacity);
      }
    }
    return {layers: [curve], append: appendPath, setStroke, draw(local: number) {
      if (style.finish === "neon") el.style.textShadow = neon(local);
      for (const {run, boxes} of highlights) {
        const count = run.getNumberOfChars();
        for (let i = 0; i < count; i++) {
          const start = run.getStartPositionOfChar(i), end = run.getEndPositionOfChar(i);
          const size = parseFloat(getComputedStyle(run).fontSize);
          const box = boxes.children[i] ?? boxes.appendChild(svg("rect"));
          box.setAttribute("transform", `translate(${Math.round(start.x)} ${Math.round(start.y)}) rotate(${run.getRotationOfChar(i)})`);
          box.setAttribute("y", String(-Math.round(size * .8)));
          box.setAttribute("height", String(Math.round(size)));
          box.setAttribute("width", String(Math.ceil(Math.hypot(end.x-start.x, end.y-start.y))));
        }
      }
    }};
  }
  // Stack entire paragraphs in one grid cell. Each pass owns its stacking context,
  // so even a transformed glyph can never paint over the next pass.
  const layers: HTMLElement[] = [];
  function layer(hidden: boolean) {
    const node = document.createElement("div");
    Object.assign(node.style, {gridArea: "1 / 1", minWidth: "0", isolation: "isolate"});
    if (hidden) {
      node.setAttribute("aria-hidden", "true");
      node.style.webkitTextFillColor = "transparent";
      node.style.pointerEvents = "none";
    }
    layers.push(node);
    el.append(node);
    return node;
  }
  const shadows = (obj.shadows ?? []).map(({offset, blur, color, opacity}) =>
    `${offset[0]}px ${offset[1]}px ${blur}px ${hexWithOpacity(color, opacity)}`).join(", ");
  const shadow = shadows || style.finish === "neon" ? layer(true) : undefined;
  if (shadow) shadow.style.textShadow = shadows;
  const firstBand = layers.length;
  for (const stroke of outlines) {
    layer(true).style.webkitTextStroke = `${2*stroke.width}px ${hexWithOpacity(stroke.color, stroke.opacity)}`;
  }
  if (layers.length) {
    el.style.display = "grid";
    layer(false);
  } else {
    layers.push(el);
  }
  const face = layers.length - 1;
  if (style.finish === "outline") layers[face].style.webkitTextFillColor = "transparent";

  function setStroke(nodes: Inline[], width?: number, color?: string) {
    if (width != null) outlines.forEach((band, i) => {
      nodes[firstBand+i].style.webkitTextStrokeWidth = 2*(band.width - innerWidth + width) + "px";
    });
    if (color && outlines.length) nodes[face-1].style.webkitTextStrokeColor = hexWithOpacity(color, innerOpacity);
  }

  // A parent background-clip:text cannot see glyphs inside transformed inline blocks.
  const gradientCSS = gradient ? `linear-gradient(${gradient.angle}deg,${gradient.colors.join(",")})` : finishGradient;
  if (gradientCSS) el.style.position = "relative";
  const gradientGlyphs: HTMLElement[] = [];
  function appendFlat(parent: Inline, value: string, run: Run, pass: number) {
    const span = document.createElement("span");
    if (pass === 0 && run.background) span.style.backgroundColor = run.background;
    if (pass === face && run.color) {
      span.style.color = run.color;
      span.style.webkitTextFillColor = run.color;
    }
    if (pass === face && gradientCSS && !run.color) {
      const glyphs = document.createElement("span");
      glyphs.textContent = value;
      Object.assign(glyphs.style, {
        position: "relative", backgroundImage: gradientCSS, backgroundClip: "text", webkitTextFillColor: "transparent",
        backgroundRepeat: "no-repeat",
      });
      gradientGlyphs.push(glyphs);
      span.append(glyphs);
    } else span.textContent = value;
    parent.append(span);
    return span;
  }
  return {layers, append: appendFlat, setStroke, draw(local: number) {
    if (shadow && style.finish === "neon") shadow.style.textShadow = shadows ? neon(local) + ", " + shadows : neon(local);
    if (!gradientGlyphs.length) return;
    // Authored gradients use canvas coordinates. Finishes follow the fitted plate.
    const size = gradient ? `${obj.layout.width}px ${obj.layout.height}px` : `${el.offsetWidth}px ${el.offsetHeight}px`;
    for (const glyphs of gradientGlyphs) {
      let x = 0, y = 0;
      for (let box: HTMLElement | null = glyphs; box && box !== el; box = box.offsetParent as HTMLElement | null) {
        x += box.offsetLeft;
        y += box.offsetTop;
      }
      glyphs.style.backgroundSize = size;
      glyphs.style.backgroundPosition = `${-x}px ${-y}px`;
    }
  }};
}
