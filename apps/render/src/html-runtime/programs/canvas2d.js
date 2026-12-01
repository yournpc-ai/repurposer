// SPDX-License-Identifier: MIT
export function draw(surface, frame, { color = "#426ff5", accent = "#bce8ff", period_frames = 90 }) {
  const context = surface.getContext("2d");
  const { width, height } = surface;
  const t = 2 * Math.PI * (frame % period_frames) / period_frames;
  context.clearRect(0, 0, width, height);
  const gradient = context.createLinearGradient(0, 0, width, height);
  gradient.addColorStop(0, color);
  gradient.addColorStop(1, accent);
  context.strokeStyle = gradient;
  context.lineWidth = Math.max(1, height / 65);
  context.beginPath();
  for (let i = 0; i <= 128; i++) {
    const x = width * i / 128;
    const y = height * (0.5 + 0.25 * Math.sin(2 * Math.PI * i / 128 + t));
    if (i === 0) context.moveTo(x, y);
    else context.lineTo(x, y);
  }
  context.stroke();
}
