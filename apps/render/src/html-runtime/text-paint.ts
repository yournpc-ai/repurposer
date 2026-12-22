import type { VideoTextObject } from "@rookie/video-spec";

type Run = NonNullable<VideoTextObject["spans"]>[number];
export type Inline = HTMLElement;

export function hexWithOpacity(hex: string, opacity: number): string {
  if (hex === "currentColor") return hex;
  const rgb = parseInt(hex.slice(1), 16);
  return `rgba(${rgb >> 16}, ${(rgb >> 8) & 255}, ${rgb & 255}, ${opacity})`;
}

export function textPaint(el: HTMLElement, obj: VideoTextObject, _id: string) {
  // Each band adds its own thickness around the inner bands.
  let radius = 0;
  const outlines = [...(obj.strokes ?? [])].reverse().map(stroke => {
    radius += stroke.width;
    return { ...stroke, width: radius };
  }).reverse();
  const gradient = obj.fill_gradient;
  // A width keyframe controls the band against the face. Outer bands keep their own thickness.
  const innerWidth = outlines.at(-1)?.width ?? 0;
  const innerOpacity = outlines.at(-1)?.opacity ?? 1;

  // Stack entire paragraphs in one grid cell. Each pass owns its stacking context,
  // so even a transformed glyph can never paint over the next pass.
  const layers: HTMLElement[] = [];
  function layer(hidden: boolean) {
    const node = document.createElement("div");
    Object.assign(node.style, { gridArea: "1 / 1", minWidth: "0", isolation: "isolate" });
    if (hidden) {
      node.setAttribute("aria-hidden", "true");
      node.style.webkitTextFillColor = "transparent";
      node.style.pointerEvents = "none";
    }
    layers.push(node);
    el.append(node);
    return node;
  }
  const shadows = (obj.shadows ?? []).map(({ offset, blur, color, opacity }) =>
    `${offset[0]}px ${offset[1]}px ${blur}px ${hexWithOpacity(color, opacity)}`).join(", ");
  const shadow = shadows ? layer(true) : undefined;
  if (shadow) shadow.style.textShadow = shadows;
  const firstBand = layers.length;
  for (const stroke of outlines) {
    layer(true).style.webkitTextStroke = `${2 * stroke.width}px ${hexWithOpacity(stroke.color, stroke.opacity)}`;
  }
  if (layers.length) {
    el.style.display = "grid";
    layer(false);
  } else {
    layers.push(el);
  }
  const face = layers.length - 1;

  function setStroke(nodes: Inline[], width?: number, color?: string) {
    if (width != null) outlines.forEach((band, i) => {
      nodes[firstBand + i].style.webkitTextStrokeWidth = 2 * (band.width - innerWidth + width) + "px";
    });
    if (color && outlines.length) nodes[face - 1].style.webkitTextStrokeColor = hexWithOpacity(color, innerOpacity);
  }

  // A parent background-clip:text cannot see glyphs inside transformed inline blocks.
  const gradientCSS = gradient ? `linear-gradient(${gradient.angle}deg,${gradient.colors.join(",")})` : undefined;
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
  return {
    layers,
    append: appendFlat,
    setStroke,
    draw() {
      if (!gradientGlyphs.length) return;
      const size = `${obj.layout.width}px ${obj.layout.height}px`;
      for (const glyphs of gradientGlyphs) {
        let x = 0, y = 0;
        for (let box: HTMLElement | null = glyphs; box && box !== el; box = box.offsetParent as HTMLElement | null) {
          x += box.offsetLeft;
          y += box.offsetTop;
        }
        glyphs.style.backgroundSize = size;
        glyphs.style.backgroundPosition = `${-x}px ${-y}px`;
      }
    },
  };
}
