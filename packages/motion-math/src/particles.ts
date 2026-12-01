// SPDX-License-Identifier: MIT
import { finite, hash01, nonnegative, positive, uint32, unit } from "./scalars.ts";

/** Distances share the point cloud's local coordinate system. radius is in CSS pixels,
 *  aperture is the additional blur radius in pixels per unit from the focal plane. */
export interface SpiralParams {
  seed: number;
  turns: number;
  spread: number;
  depth: number;
  radius: number;
  focus_z: number;
  aperture: number;
}

/** Serialized clip input. Sample both paths with count and seed, then reuse
 *  the two clouds and these same spiral parameters for every frame. */
export interface ParticleTransitionSpec extends SpiralParams {
  kind: "particle_transition";
  from_path: string;
  to_path: string;
  count: number;
}

export interface ParticleBuffers {
  position: Float32Array;
  depth: Float32Array;
  radius: Float32Array;
  opacity: Float32Array;
}

function overlaps(a: Float32Array, b: Float32Array): boolean {
  return a.buffer === b.buffer && a.byteOffset < b.byteOffset + b.byteLength
    && b.byteOffset < a.byteOffset + a.byteLength;
}

function channel(a: Float32Array, length: number, origins: Float32Array, targets: Float32Array) {
  if (!(a instanceof Float32Array) || a.length !== length) throw new RangeError("invalid particle output shape");
  if (overlaps(a, origins) || overlaps(a, targets)) throw new RangeError("output overlaps input cloud");
}

/** Moving cubic Bézier control points rotate about the local Z axis. Index + seed
 *  determine the phase, orbit radius and depth excursion. Supplying out allocates
 *  no arrays or objects; every channel is overwritten, including at both endpoints. */
export function evaluateSpiralParticles(
  origins: Float32Array, targets: Float32Array, progress: number, params: SpiralParams | ParticleTransitionSpec,
  out?: ParticleBuffers,
): ParticleBuffers {
  unit(progress);
  const seed = uint32(params.seed), turns = finite(params.turns, "turns");
  const spread = nonnegative(params.spread, "spread"), depth = nonnegative(params.depth, "depth");
  const radius = positive(params.radius, "radius"), focus = finite(params.focus_z, "focus_z");
  const aperture = nonnegative(params.aperture, "aperture");
  if (!(origins instanceof Float32Array) || !(targets instanceof Float32Array)
    || !origins.length || origins.length % 3 || targets.length !== origins.length
    || !origins.every(Number.isFinite) || !targets.every(Number.isFinite)) {
    throw new RangeError("particle clouds must contain equal nonempty arrays of finite XYZ triples");
  }
  const count = origins.length / 3;
  const buffers = out ?? {
    position: new Float32Array(origins.length), depth: new Float32Array(count),
    radius: new Float32Array(count), opacity: new Float32Array(count),
  };
  if (out) {
    channel(out.position, origins.length, origins, targets);
    channel(out.depth, count, origins, targets);
    channel(out.radius, count, origins, targets);
    channel(out.opacity, count, origins, targets);
    if (overlaps(out.position, out.depth) || overlaps(out.position, out.radius) || overlaps(out.position, out.opacity)
      || overlaps(out.depth, out.radius) || overlaps(out.depth, out.opacity) || overlaps(out.radius, out.opacity)) {
      throw new RangeError("particle output channels overlap");
    }
  }

  const xyz = buffers.position;
  if (progress === 0 || progress === 1) {
    xyz.set(progress === 0 ? origins : targets);
  } else {
    const p = progress;
    // P1 = origin + orbit, P2 = target + orbit. Combine Bernstein weights.
    const mix = p * p * (3 - 2 * p), lift = 3 * p * (1 - p);
    for (let i = 0; i < count; i++) {
      const j = 3 * i;
      const theta = 2 * Math.PI * (turns * p + hash01(j, seed));
      const orbit = spread * lift * Math.sqrt(hash01(j + 1, seed));
      xyz[j] = origins[j] + (targets[j] - origins[j]) * mix + orbit * Math.cos(theta);
      xyz[j + 1] = origins[j + 1] + (targets[j + 1] - origins[j + 1]) * mix + orbit * Math.sin(theta);
      xyz[j + 2] = origins[j + 2] + (targets[j + 2] - origins[j + 2]) * mix
        + depth * lift * (2 * hash01(j + 2, seed) - 1);
    }
  }
  for (let i = 0; i < count; i++) {
    const z = xyz[3 * i + 2];
    const disc = radius + aperture * Math.abs(z - focus);
    buffers.depth[i] = z;
    buffers.radius[i] = disc;
    buffers.opacity[i] = (radius / disc) ** 2;
  }
  return buffers;
}

/** THREE.Points + ShaderMaterial({ transparent: true, depthWrite: false }).
 *  BufferGeometry: position (vec3), radius and opacity (float). ShaderMaterial
 *  supplies position/modelViewMatrix/projectionMatrix. Set uPixelRatio to the
 *  renderer's pixel ratio and uColor to a linear RGB color. Explicitly render
 *  after updating attributes. depth is available on the CPU for other consumers. */
export const BOKEH_PARTICLE_VERTEX_GLSL = `
attribute float radius;
attribute float opacity;
uniform float uPixelRatio;
varying float vOpacity;

void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = 2.0 * radius * uPixelRatio;
  vOpacity = opacity;
}
`;

export const BOKEH_PARTICLE_FRAGMENT_GLSL = `
uniform vec3 uColor;
varying float vOpacity;

void main() {
  vec2 disc = 2.0 * gl_PointCoord - 1.0;
  float r2 = dot(disc, disc);
  if (r2 >= 1.0) discard;
  float edge = 1.0 - smoothstep(0.64, 1.0, r2);
  gl_FragColor = vec4(uColor, vOpacity * edge);
}
`;
