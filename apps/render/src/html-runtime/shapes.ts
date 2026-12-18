import rough from "roughjs";
import type { VideoClip } from "@rookie/video-spec";
import { iconPaths } from "./lucide/paths";
import { svg } from "./media";
import { hexWithOpacity } from "./text-paint";

type Shape = Extract<VideoClip["object"], {kind: "shape"}>;

export const boxShadows = {
  none: "none",
  soft: "0 10px 28px rgba(15, 23, 42, 0.08), 0 2px 8px rgba(15, 23, 42, 0.04)",
  elevated: "0 24px 56px rgba(15, 23, 42, 0.15), 0 8px 20px rgba(15, 23, 42, 0.07)",
};

export const dropShadows = {
  none: "",
  soft: "drop-shadow(0 10px 14px rgba(15, 23, 42, 0.08)) drop-shadow(0 2px 4px rgba(15, 23, 42, 0.04))",
  elevated: "drop-shadow(0 24px 28px rgba(15, 23, 42, 0.15)) drop-shadow(0 8px 10px rgba(15, 23, 42, 0.07))",
};

export function glowDrops(color: string, radiusPx: number): string {
  const inner = Math.max(1, Math.round(radiusPx * 0.25));
  return `drop-shadow(0 0 ${inner}px ${color}) drop-shadow(0 0 ${radiusPx}px ${color})`;
}

export function shapeLayer(obj: Shape) {
  if (obj.shape !== "rect" || obj.rough || obj.svg_icon) return svgShapeLayer(obj);
  const element = document.createElement("div");
  const blur = obj.backdrop_blur ? `blur(${obj.backdrop_blur}px) saturate(1.2)` : "";
  Object.assign(element.style, {
    width: "100%", height: "100%", boxSizing: "border-box", pointerEvents: "auto",
    backgroundColor: obj.fill ? hexWithOpacity(obj.fill, obj.fill_opacity ?? 1) : "transparent",
    border: obj.stroke && obj.stroke_width > 0
      ? `${obj.stroke_width}px solid ${hexWithOpacity(obj.stroke, obj.stroke_opacity ?? 1)}` : "",
    borderRadius: obj.corner_radius + "px", boxShadow: boxShadows[obj.shadow ?? "none"],
    backdropFilter: blur, webkitBackdropFilter: blur,
  });
  return {element, paths: []};
}

// Chromium needs SVG geometry even for rectangles when used inside an SVG mask.
export function svgShapeLayer(obj: Shape) {
  const element = svg("svg");
  const {width, height} = obj.layout;
  const icon = obj.svg_icon;
  element.setAttribute("width", "100%");
  element.setAttribute("height", "100%");
  element.setAttribute("viewBox", icon ? "0 0 24 24" : `0 0 ${width} ${height}`);
  element.setAttribute("stroke-linecap", "round");
  element.setAttribute("stroke-linejoin", "round");
  if (obj.shadow && obj.shadow !== "none") {
    element.style.filter = dropShadows[obj.shadow];
  }
  const sketch = obj.rough && rough.svg(element);
  const options = {
    seed: obj.rough?.seed, roughness: obj.rough?.roughness, bowing: obj.rough?.bowing,
    disableMultiStroke: obj.rough?.stroke_sketch === false,
    fill: obj.fill ?? undefined, fillStyle: "solid", stroke: obj.stroke ?? "none", strokeWidth: obj.stroke_width,
  };
  // Icon paths live on Lucide's 24-unit grid. Stroke width on every shape is in canvas pixels.
  if (icon) {
    options.stroke = obj.stroke ?? obj.fill ?? "none";
    options.strokeWidth = obj.stroke_width ? obj.stroke_width * 24 / Math.min(width, height) : 2;
  }
  const paths: SVGGeometryElement[] = [];
  function add(d: string) {
    if (sketch) {
      const group = sketch.path(d, options);
      element.append(group);
      paths.push(...group.querySelectorAll("path"));
    } else {
      const path = svg("path");
      path.setAttribute("d", d);
      path.setAttribute("fill", obj.fill ?? "none");
      path.setAttribute("stroke", options.stroke);
      path.setAttribute("stroke-width", String(options.strokeWidth));
      element.append(path);
      paths.push(path);
    }
  }
  if (icon) {
    for (const d of iconPaths[icon.name]) add(d);
  } else if (obj.shape === "ellipse") {
    const rx = width / 2, ry = height / 2;
    add(`M0 ${ry}a${rx} ${ry} 0 1 0 ${width} 0a${rx} ${ry} 0 1 0 ${-width} 0Z`);
  } else if (obj.shape === "path") {
    add(obj.path!);
  } else {
    const r = Math.min(obj.corner_radius, width / 2, height / 2);
    add(`M${r} 0H${width-r}Q${width} 0 ${width} ${r}V${height-r}Q${width} ${height} ${width-r} ${height}H${r}Q0 ${height} 0 ${height-r}V${r}Q0 0 ${r} 0Z`);
  }
  for (const path of paths) {
    path.setAttribute("fill-opacity", String(obj.fill_opacity ?? 1));
    path.setAttribute("stroke-opacity", String(obj.stroke_opacity ?? 1));
    path.setAttribute("pathLength", "1");
    path.style.pointerEvents = "visiblePainted";
  }
  return {element, paths};
}
