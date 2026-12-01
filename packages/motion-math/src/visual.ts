// SPDX-License-Identifier: MIT
import { subpathMorph } from './morph.ts';
import { finite, nonnegative, positive, unit } from './scalars.ts';

export type Vec2 = readonly [number, number];
type Vec3 = readonly [number, number, number];
type Rect = readonly [number, number, number, number];
type Matrix2D = readonly [number, number, number, number, number, number];

// Wire objects are closed. These small boundary checks are shared with typography.
export function fields(value: object, names: string): void {
  const keys = names.split(' ');
  if (Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key))) {
    throw new TypeError('Expected fields ' + names);
  }
}

export function vector(values: readonly number[], length: number, name: string): void {
  if (!Array.isArray(values) || values.length !== length) throw new TypeError('Invalid ' + name);
  for (const value of values) finite(value, name);
}

function integer(value: number, name: string, min: number, max = Number.MAX_SAFE_INTEGER): void {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError('Invalid ' + name);
}

function canvasSize(canvas: Vec2): void {
  vector(canvas, 2, 'canvas');
  for (const side of canvas) integer(side, 'canvas dimension', 1);
}

export interface MirrorTileSpec {
  canvas: Vec2;
  translation_px: Vec2;
  rotation_deg: number;
  scale: Vec2;
  expansion: number;
}

/** Transforms act about the canvas center: axis scale, rotation, translation (in pixels).
 * uv_matrix maps viewport pixels to unfolded texture coordinates. In each odd cell,
 * reflect that UV axis. tileMatrix maps a source pixel directly into the viewport.
 */
export function mirrorTile(spec: MirrorTileSpec) {
  fields(spec, 'canvas translation_px rotation_deg scale expansion');
  canvasSize(spec.canvas);
  vector(spec.translation_px, 2, 'translation_px');
  vector(spec.scale, 2, 'scale');
  const [width, height] = spec.canvas;
  const [sx, sy] = spec.scale;
  positive(sx, 'scale.x');
  positive(sy, 'scale.y');
  const angle = finite(spec.rotation_deg, 'rotation_deg') * (Math.PI / 180);
  if (finite(spec.expansion, 'expansion') < 1) throw new RangeError('expansion must be >= 1');
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const cx = width / 2 + spec.translation_px[0], cy = height / 2 + spec.translation_px[1];
  const ua = cos / (sx * width), uc = sin / (sx * width);
  const vb = -sin / (sy * height), vd = cos / (sy * height);
  const ue = 0.5 - ua * cx - uc * cy, vf = 0.5 - vb * cx - vd * cy;
  const uv_matrix: Matrix2D = [ua, vb, uc, vd, ue, vf];

  // An affine function on a rectangle reaches its extrema at its corners.
  const midU = ua * width / 2 + uc * height / 2 + ue;
  const midV = vb * width / 2 + vd * height / 2 + vf;
  const halfU = (Math.abs(ua) * width + Math.abs(uc) * height) / 2;
  const halfV = (Math.abs(vb) * width + Math.abs(vd) * height) / 2;
  const source_crop_px: Rect = [(midU - halfU) * width, (midV - halfV) * height,
    (midU + halfU) * width, (midV + halfV) * height];
  const tile_bounds: Rect = [Math.floor(midU - spec.expansion * halfU), Math.floor(midV - spec.expansion * halfV),
    Math.ceil(midU + spec.expansion * halfU) - 1, Math.ceil(midV + spec.expansion * halfV) - 1];
  if (!tile_bounds.every(Number.isSafeInteger)) throw new RangeError('Tile index exceeds integer precision');

  function tileMatrix(column: number, row: number): Matrix2D {
    integer(column, 'column', tile_bounds[0], tile_bounds[2]);
    integer(row, 'row', tile_bounds[1], tile_bounds[3]);
    const flipX = Math.abs(column % 2), flipY = Math.abs(row % 2);
    const x = (column + flipX - 0.5) * width * sx, y = (row + flipY - 0.5) * height * sy;
    return [(1 - 2 * flipX) * sx * cos, (1 - 2 * flipX) * sx * sin,
      -(1 - 2 * flipY) * sy * sin, (1 - 2 * flipY) * sy * cos,
      cx + x * cos - y * sin, cy + x * sin + y * cos];
  }
  return { tile_bounds, source_crop_px, uv_matrix, tileMatrix };
}

type Directional = { kind: 'directional'; samples: number; shutter_angle_deg: number };
export type MotionBlurSpec =
  | Directional & { velocity_px: Vec2 }
  | Directional & { angle_deg: number; speed_px: number }
  | { kind: 'radial'; samples: number; center_px: Vec2; strength: number };

/** Velocities are pixels per frame; the shutter integrates symmetrically about the sample time. */
export function motionBlurKernel(spec: MotionBlurSpec, point_px: Vec2 = [0, 0]) {
  integer(spec.samples, 'samples', 1, 255);
  vector(point_px, 2, 'point_px');
  let dx: number, dy: number;
  switch (spec.kind) {
    case 'directional': {
      const shutter = nonnegative(spec.shutter_angle_deg, 'shutter_angle_deg');
      if (shutter > 360) throw new RangeError('shutter_angle_deg must be <= 360');
      const exposure = shutter / 360;
      if ('velocity_px' in spec) {
        fields(spec, 'kind samples shutter_angle_deg velocity_px');
        vector(spec.velocity_px, 2, 'velocity_px');
        [dx, dy] = spec.velocity_px;
      } else {
        fields(spec, 'kind samples shutter_angle_deg angle_deg speed_px');
        const angle = finite(spec.angle_deg, 'angle_deg') * (Math.PI / 180);
        const magnitude = nonnegative(spec.speed_px, 'speed_px');
        dx = Math.cos(angle) * magnitude;
        dy = Math.sin(angle) * magnitude;
      }
      dx *= exposure;
      dy *= exposure;
      break;
    }
    case 'radial':
      fields(spec, 'kind samples center_px strength');
      vector(spec.center_px, 2, 'center_px');
      nonnegative(spec.strength, 'strength');
      dx = (point_px[0] - spec.center_px[0]) * spec.strength;
      dy = (point_px[1] - spec.center_px[1]) * spec.strength;
      break;
    default: throw new RangeError('Unknown blur kind');
  }

  const count = spec.samples;
  const step_px: Vec2 = count === 1 ? [0, 0] : [dx / (count - 1), dy / (count - 1)];
  const offsets_px = Array.from({ length: count }, (_, i): Vec2 => {
    const fraction = count === 1 ? 0 : i / (count - 1) - 0.5;
    return [dx * fraction, dy * fraction];
  });
  return { step_px, offsets_px, weights: Array<number>(count).fill(1 / count) };
}

export type MaskSpec =
  | { kind: 'iris_circle'; canvas: Vec2; center: Vec2 }
  | { kind: 'diagonal_wipe'; canvas: Vec2; angle_deg: number }
  | { kind: 'stepped_blinds'; canvas: Vec2; bands: number; stagger: number }
  | { kind: 'inset_pill'; canvas: Vec2; radius_px: number }
  | { kind: 'svg_path_mask'; from_path: string; to_path: string };

function polygon(points: Vec2[]): string {
  return points.length < 3 ? '' : 'M' + points.map(point => point.join(' ')).join('L') + 'Z';
}

function diagonal(w: number, h: number, angle: number, progress: number): string {
  const corners: Vec2[] = [[0, 0], [w, 0], [w, h], [0, h]];
  const rad = angle * (Math.PI / 180);
  const projections = corners.map(([x, y]) => x * Math.cos(rad) + y * Math.sin(rad));
  const low = Math.min(...projections), high = Math.max(...projections);
  const cut = low + progress * (high - low);
  const clipped: Vec2[] = [];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    const a = corners[i], b = corners[j], da = projections[i] - cut, db = projections[j] - cut;
    if (da <= 0) clipped.push(a);
    if ((da < 0 && db > 0) || (db < 0 && da > 0)) {
      const fraction = da / (da - db);
      clipped.push([a[0] + fraction * (b[0] - a[0]), a[1] + fraction * (b[1] - a[1])]);
    }
  }
  return polygon(clipped);
}

/** SVG clip geometry in local pixel coordinates. Apply evenodd when consuming compound paths. */
export function maskAt(p: number, spec: MaskSpec): string {
  unit(p);
  if (spec.kind === 'svg_path_mask') {
    fields(spec, 'kind from_path to_path');
    return subpathMorph(spec.from_path, spec.to_path)(p);
  }
  canvasSize(spec.canvas);
  const [w, h] = spec.canvas;
  switch (spec.kind) {
    case 'iris_circle': {
      fields(spec, 'kind canvas center');
      vector(spec.center, 2, 'center');
      const x = unit(spec.center[0], 'center.x') * w, y = unit(spec.center[1], 'center.y') * h;
      const r = Math.hypot(Math.max(x, w - x), Math.max(y, h - y)) * p;
      if (p === 0) return '';
      return `M${x - r} ${y}a${r} ${r} 0 1 0 ${2*r} 0a${r} ${r} 0 1 0 ${-2*r} 0Z`;
    }
    case 'diagonal_wipe':
      fields(spec, 'kind canvas angle_deg');
      return diagonal(w, h, finite(spec.angle_deg, 'angle_deg'), p);
    case 'stepped_blinds': {
      fields(spec, 'kind canvas bands stagger');
      integer(spec.bands, 'bands', 1, 256);
      if (unit(spec.stagger, 'stagger') === 1) throw new RangeError('stagger must be < 1');
      const bandHeight = h / spec.bands;
      const stagger = spec.bands === 1 ? 0 : spec.stagger;
      let path = '';
      for (let i = 0; i < spec.bands; i++) {
        const start = stagger * i / Math.max(1, spec.bands - 1);
        const local = Math.max(0, Math.min(1, (p - start) / (1 - stagger)));
        if (local > 0) path += `M0 ${i * bandHeight}h${w * local}v${bandHeight}h${-w * local}Z`;
      }
      return path;
    }
    case 'inset_pill': {
      fields(spec, 'kind canvas radius_px');
      const r = Math.min(w*p/2, h*p/2, nonnegative(spec.radius_px, 'radius_px') * (1-p));
      if (p === 0) return '';
      const l = w*(1-p)/2, t = h*(1-p)/2, b = h-t, right = w-l;
      return `M${l+r} ${t}H${right-r}Q${right} ${t} ${right} ${t+r}V${b-r}Q${right} ${b} ${right-r} ${b}H${l+r}Q${l} ${b} ${l} ${b-r}V${t+r}Q${l} ${t} ${l+r} ${t}Z`;
    }
    default: throw new RangeError('Unknown mask kind');
  }
}

export interface MatchCutSpec { from_origin: Vec2; to_origin: Vec2 }

/** Each layer adds its offset to its own local anchor, landing on the same composition pixel. */
export function matchCutAt(p: number, spec: MatchCutSpec) {
  unit(p);
  fields(spec, 'from_origin to_origin');
  vector(spec.from_origin, 2, 'from_origin');
  vector(spec.to_origin, 2, 'to_origin');
  const [ax, ay] = spec.from_origin, [bx, by] = spec.to_origin;
  const origin: Vec2 = [(1-p)*ax + p*bx, (1-p)*ay + p*by];
  return { origin, from_offset_px: [origin[0]-ax, origin[1]-ay] as Vec2,
    to_offset_px: [origin[0]-bx, origin[1]-by] as Vec2 };
}

export interface CameraTraverseSpec { axis: Vec3; from_distance: number; to_distance: number }

/** Column-major world-to-view matrix for a fixed-orientation camera moving along a world axis. */
export function cameraTraverseAt(p: number, spec: CameraTraverseSpec): number[] {
  unit(p);
  fields(spec, 'axis from_distance to_distance');
  vector(spec.axis, 3, 'axis');
  const distance = (1-p)*finite(spec.from_distance, 'from_distance') + p*finite(spec.to_distance, 'to_distance');
  const [x, y, z] = spec.axis;
  const length = positive(Math.hypot(x, y, z), 'axis length');
  return [1,0,0,0, 0,1,0,0, 0,0,1,0, -x/length*distance, -y/length*distance, -z/length*distance, 1];
}

export interface BentoLayoutSpec { from_rects: readonly Rect[]; to_rects: readonly Rect[] }

function rectEdges(rect: Rect): Rect {
  vector(rect, 4, 'rect');
  const [x, y, w, h] = rect;
  integer(x, 'x', Number.MIN_SAFE_INTEGER);
  integer(y, 'y', Number.MIN_SAFE_INTEGER);
  integer(w, 'width', 1);
  integer(h, 'height', 1);
  integer(x+w, 'right', Number.MIN_SAFE_INTEGER);
  integer(y+h, 'bottom', Number.MIN_SAFE_INTEGER);
  return [x, y, x+w, y+h];
}

/** Quantize shared edges once geometrically so adjacent cells always meet. */
export function bentoLayoutAt(p: number, spec: BentoLayoutSpec): Rect[] {
  unit(p);
  fields(spec, 'from_rects to_rects');
  if (!Array.isArray(spec.from_rects) || !Array.isArray(spec.to_rects) ||
      !spec.from_rects.length || spec.from_rects.length !== spec.to_rects.length) {
    throw new RangeError('Bento layouts need equally many nonempty rects');
  }
  return spec.from_rects.map((rect, i) => {
    const a = rectEdges(rect), b = rectEdges(spec.to_rects[i]);
    const [x, y, r, bottom] = a.map((value, j) => Math.round((1-p)*value + p*b[j]));
    return [x, y, r-x, bottom-y];
  });
}
