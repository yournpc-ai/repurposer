// SPDX-License-Identifier: MIT
export function draw(surface, frame, { color = "#426ff5", period_frames = 90 }) {
  const { width, height } = surface;
  const p = frame % period_frames / period_frames;
  const radius = Math.min(width, height) * 0.23;
  surface.drawParticles({
    kind: "particle_transition", color, seed: 19, count: 192, turns: 2, radius: 4,
    spread: radius, depth: radius / 2, focus_z: 0, aperture: 0.08,
    from_path: "M" + width / 2 + " " + (height / 2 - radius) + "l" + radius + " " + radius +
      "l-" + radius + " " + radius + "l-" + radius + " -" + radius + "Z",
    to_path: "M" + (width / 2 - radius) + " " + (height / 2 - radius) +
      "h" + (2 * radius) + "v" + (2 * radius) + "h-" + (2 * radius) + "Z",
  }, p);
}
