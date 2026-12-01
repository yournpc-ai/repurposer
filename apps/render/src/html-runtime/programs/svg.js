// SPDX-License-Identifier: MIT
export function draw(surface, frame, { color = "#426ff5", accent = "#bce8ff", period_frames = 90 }) {
  const ns = "http://www.w3.org/2000/svg";
  const { width, height } = surface.viewBox.baseVal;
  const t = 2 * Math.PI * (frame % period_frames) / period_frames;
  const circle = surface.firstElementChild ?? surface.appendChild(document.createElementNS(ns, "circle"));
  circle.setAttribute("cx", width * (0.5 + 0.3 * Math.cos(t)));
  circle.setAttribute("cy", height * (0.5 + 0.2 * Math.sin(t)));
  circle.setAttribute("r", Math.min(width, height) / 12);
  circle.setAttribute("fill", color);
  circle.setAttribute("stroke", accent);
}
