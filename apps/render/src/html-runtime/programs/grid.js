// SPDX-License-Identifier: MIT
export function draw(surface, frame, { color = "#528bba", spacing_px = 32, speed_px = 1 }) {
  const ctx = surface.getContext("2d");
  const { width, height } = surface;
  const origin = ((frame * speed_px) % spacing_px + spacing_px) % spacing_px;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = color;
  for (let y = 0; y < height; y += spacing_px)
    for (let x = origin - spacing_px; x < width; x += spacing_px) ctx.fillRect(Math.round(x), y, 2, 2);
}
