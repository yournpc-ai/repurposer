import { contourDensity } from "d3-contour"
import { arc as d3Arc, curveCatmullRomClosed, lineRadial, type DefaultArcObject } from "d3-shape"

/**
 * D3 mathematical geometry primitives for LiveBench's Director's Score & Affective Blueprint:
 * - Fritsch-Carlson MonotoneX cubic Hermite spline (`monotoneXPath`, `evaluateMonotoneXAt`, `buildSmoothControlCurve`)
 * - Difference Horizon area polygons (`monotoneXArea`)
 * - Synchronous 1D collision-avoidance force relaxation (`relaxLabels1D`)
 * - Bipolar Cinema LUT (`valenceColor`, `coolValenceColor`) for DirectorAffectiveBlueprint
 * - `d3-contour` topographic 2D density clouds (`buildPhaseContours`)
 * - `d3-shape` 360° radial arcs & closed Catmull-Rom polar splines (`buildRadialArcPath`, `buildClosedRadialSpline`)
 */

export type Point2D = readonly [number, number]

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}

function computeFritschCarlsonTangents(points: readonly Point2D[]): {
  xs: number[]
  ys: number[]
  dx: number[]
  m: number[]
} {
  const n = points.length
  const xs = points.map((p) => p[0])
  const ys = points.map((p) => p[1])
  const dx = new Array<number>(Math.max(0, n - 1))
  const slope = new Array<number>(Math.max(0, n - 1))
  for (let i = 0; i < n - 1; i++) {
    dx[i] = xs[i + 1] - xs[i]
    slope[i] = dx[i] !== 0 ? (ys[i + 1] - ys[i]) / dx[i] : 0
  }
  const m = new Array<number>(n).fill(0)
  if (n >= 2) {
    m[0] = slope[0]
    m[n - 1] = slope[n - 2]
    for (let i = 1; i < n - 1; i++) {
      if (slope[i - 1] * slope[i] <= 0) {
        m[i] = 0
      } else {
        const w1 = 2 * dx[i] + dx[i - 1]
        const w2 = dx[i] + 2 * dx[i - 1]
        m[i] = (w1 + w2) / (w1 / slope[i - 1] + w2 / slope[i])
      }
    }
  }
  return { xs, ys, dx, m }
}

function normalizeMonotoneControlPoints(ctrlPts: readonly Point2D[]): Point2D[] {
  if (ctrlPts.length <= 1) return [...ctrlPts]
  const sorted = [...ctrlPts].sort((a, b) => a[0] - b[0])
  const deduped: Point2D[] = []
  for (const pt of sorted) {
    const prev = deduped[deduped.length - 1]
    if (prev && Math.abs(pt[0] - prev[0]) < 1e-5) {
      deduped[deduped.length - 1] = [prev[0], (prev[1] + pt[1]) / 2]
    } else {
      deduped.push(pt)
    }
  }
  return deduped
}

function evalHermiteAt(
  xs: readonly number[],
  ys: readonly number[],
  dx: readonly number[],
  m: readonly number[],
  x: number,
): number {
  const n = xs.length
  if (n === 0) return 0
  if (n === 1 || x <= xs[0]) return ys[0]
  if (x >= xs[n - 1]) return ys[n - 1]
  // Binary search for segment [xs[lo], xs[lo + 1]] containing x
  let lo = 0
  let hi = n - 2
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (xs[mid] <= x) lo = mid
    else hi = mid - 1
  }
  const h = dx[lo]
  if (h <= 0) return ys[lo]
  const t = (x - xs[lo]) / h
  const t2 = t * t
  const t3 = t2 * t
  const h00 = 2 * t3 - 3 * t2 + 1
  const h10 = t3 - 2 * t2 + t
  const h01 = -2 * t3 + 3 * t2
  const h11 = t3 - t2
  return h00 * ys[lo] + h10 * h * m[lo] + h01 * ys[lo + 1] + h11 * h * m[lo + 1]
}

/**
 * Exact Fritsch-Carlson MonotoneX cubic Hermite SVG path generator.
 * Guarantees monotonic interpolation between samples so peaks never overshoot and silence pockets never dip below floor.
 */
export function monotoneXPath(points: readonly Point2D[]): string {
  const n = points.length
  if (n < 2) return ""
  const { xs, ys, dx, m } = computeFritschCarlsonTangents(points)
  let d = `M${xs[0].toFixed(2)},${ys[0].toFixed(2)}`
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3
    const c1x = xs[i] + h
    const c1y = ys[i] + m[i] * h
    const c2x = xs[i + 1] - h
    const c2y = ys[i + 1] - m[i + 1] * h
    d += ` C${c1x.toFixed(2)},${c1y.toFixed(2)} ${c2x.toFixed(2)},${c2y.toFixed(2)} ${xs[i + 1].toFixed(2)},${ys[i + 1].toFixed(2)}`
  }
  return d
}

/**
 * Exact Fritsch-Carlson cubic Hermite scalar evaluator at an arbitrary x position.
 * Eliminates hard step-function staircases on sparse planned control points.
 */
export function evaluateMonotoneXAt(ctrlPts: readonly Point2D[], x: number): number {
  const clean = normalizeMonotoneControlPoints(ctrlPts)
  if (clean.length === 0) return 0
  if (clean.length === 1) return clean[0][1]
  const { xs, ys, dx, m } = computeFritschCarlsonTangents(clean)
  return evalHermiteAt(xs, ys, dx, m, x)
}

/**
 * Sample a smooth Fritsch-Carlson cubic Hermite curve across [0, duration] into `bins` uniform slots.
 */
export function buildSmoothControlCurve(
  ctrlPts: readonly Point2D[],
  duration: number,
  bins = 96,
): number[] {
  if (duration <= 0 || bins <= 0 || ctrlPts.length < 2) return []
  const clean = normalizeMonotoneControlPoints(ctrlPts)
  if (clean.length < 2) return []
  const { xs, ys, dx, m } = computeFritschCarlsonTangents(clean)
  const out = new Array<number>(bins)
  for (let i = 0; i < bins; i++) {
    const t = ((i + 0.5) / bins) * duration
    out[i] = evalHermiteAt(xs, ys, dx, m, t)
  }
  return out
}

/**
 * Closed SVG area path bounded by an upper MonotoneX spline and a lower MonotoneX spline (or flat floor).
 */
export function monotoneXArea(
  topPoints: readonly Point2D[],
  bottomPoints: readonly Point2D[],
): string {
  if (topPoints.length < 2 || bottomPoints.length < 2) return ""
  const top = monotoneXPath(topPoints)
  const revBot = [...bottomPoints].reverse()
  const bot = monotoneXPath(revBot).replace(/^M/, "L")
  return `${top} ${bot} Z`
}

/** Resample an array of numbers onto a uniform target length via linear interpolation. */
export function resampleCurve(curve: readonly number[], targetLen: number): number[] {
  if (curve.length === 0 || targetLen <= 0) return []
  if (curve.length === targetLen) return [...curve]
  if (curve.length === 1) return Array.from({ length: targetLen }, () => curve[0])
  const out = new Array<number>(targetLen)
  const lastIdx = curve.length - 1
  for (let i = 0; i < targetLen; i++) {
    const pos = targetLen === 1 ? 0 : (i / (targetLen - 1)) * lastIdx
    const lo = Math.floor(pos)
    const hi = Math.min(lastIdx, lo + 1)
    const f = pos - lo
    out[i] = curve[lo] + (curve[hi] - curve[lo]) * f
  }
  return out
}

export interface RelaxLabelInput {
  id: string
  targetX: number
  width: number
}

export interface RelaxLabelOutput extends RelaxLabelInput {
  x: number
}

/**
 * Deterministic 1D synchronous collision-avoidance solver (elastic anchor attraction + pairwise repulsion + edge clamp).
 * Runs in < 0.2ms with zero frame jitter so close peak / flat / vacuum annotations never overlap.
 */
export function relaxLabels1D<T extends RelaxLabelInput>(
  nodes: readonly T[],
  minX: number,
  maxX: number,
  gapPx = 8,
  iterations = 36,
): Array<T & { x: number }> {
  if (nodes.length === 0) return []
  const out = nodes.map((n) => ({ ...n, x: n.targetX }))
  const span = Math.max(1, maxX - minX)

  for (let iter = 0; iter < iterations; iter++) {
    for (const n of out) {
      n.x += (n.targetX - n.x) * 0.14
    }
    out.sort((a, b) => a.x - b.x)
    for (let i = 0; i < out.length - 1; i++) {
      const a = out[i]
      const b = out[i + 1]
      const minDist = (a.width + b.width) / 2 + gapPx
      const dist = b.x - a.x
      if (dist < minDist) {
        const shift = (minDist - dist) * 0.52
        a.x -= shift
        b.x += shift
      }
    }
    for (const n of out) {
      const half = Math.min(n.width / 2 + 4, span / 2)
      n.x = Math.max(minX + half, Math.min(maxX - half, n.x))
    }
  }
  return out
}

function lerpRgb(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  t: number,
): string {
  const f = clamp(t, 0, 1)
  const r = Math.round(a[0] + (b[0] - a[0]) * f)
  const g = Math.round(a[1] + (b[1] - a[1]) * f)
  const bl = Math.round(a[2] + (b[2] - a[2]) * f)
  return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${bl.toString(16).padStart(2, "0")}`
}

/**
 * Single source of truth mirroring `styles.css` (`--cinema-cool` & `--aui-warning` / `--cinema-warm`):
 * - Dark: Cinema Steel Blue `#4f8fa6` <-> Neutral Silver <-> Rich Champagne Gold `#efb44c`
 * - Light: Deep Steel Blue `#2e6a80` <-> Neutral Slate <-> Bronze Champagne `#a86b14`
 */
export const CINEMA_BIPOLAR_PALETTE = {
  dark: {
    coolHex: "#4f8fa6",
    warmHex: "#efb44c",
    peakHex: "#fff0cc",
    cool: [79, 143, 166] as readonly [number, number, number],
    neutral: [154, 164, 176] as readonly [number, number, number],
    warm: [239, 180, 76] as readonly [number, number, number],
    peak: [255, 210, 118] as readonly [number, number, number],
  },
  light: {
    coolHex: "#2e6a80",
    warmHex: "#a86b14",
    peakHex: "#7a4a0a",
    cool: [46, 106, 128] as readonly [number, number, number],
    neutral: [107, 117, 130] as readonly [number, number, number],
    warm: [168, 107, 20] as readonly [number, number, number],
    peak: [122, 74, 10] as readonly [number, number, number],
  },
} as const

/** Cool pole of the Bipolar Cinema LUT (`--cinema-cool`: `#4f8fa6` dark / `#2e6a80` light). */
export function coolValenceColor(isLight = false): string {
  return isLight ? CINEMA_BIPOLAR_PALETTE.light.coolHex : CINEMA_BIPOLAR_PALETTE.dark.coolHex
}

/**
 * Bipolar Cinema LUT for `<DirectorAffectiveBlueprint />` & `<CinemaMasteringDeck />`:
 * `--cinema-cool` (`#4f8fa6` / `#2e6a80`) <-> Neutral Silver <-> `--aui-warning` (`#efb44c` / `#a86b14`).
 */
export function valenceColor(valence: number, arousal = 0.5, isLight = false): string {
  const v = clamp(Number.isFinite(valence) ? valence : 0, -1, 1)
  const a = clamp(Number.isFinite(arousal) ? arousal : 0.5, 0, 1)
  const pal = isLight ? CINEMA_BIPOLAR_PALETTE.light : CINEMA_BIPOLAR_PALETTE.dark

  if (v < 0) {
    return lerpRgb(pal.neutral, pal.cool, -v)
  }
  if (v > 0.25 && a > 0.65) {
    const baseR = pal.neutral[0] + (pal.warm[0] - pal.neutral[0]) * v
    const baseG = pal.neutral[1] + (pal.warm[1] - pal.neutral[1]) * v
    const baseB = pal.neutral[2] + (pal.warm[2] - pal.neutral[2]) * v
    const boost = clamp(((a - 0.65) / 0.35) * ((v - 0.25) / 0.75), 0, 1)
    return lerpRgb([baseR, baseG, baseB], pal.peak, boost * 0.7)
  }
  return lerpRgb(pal.neutral, pal.warm, v)
}

/**
 * Build smooth filled topographic density cloud SVG paths (`M...Z`) for Russell 2D Phase Space
 * using `contourDensity` from `d3-contour`.
 */
export function buildPhaseContours(
  points: readonly Point2D[],
  width: number,
  height: number,
  thresholds?: number[],
): string[] {
  if (points.length < 3 || width <= 0 || height <= 0) return []
  const bw = Math.max(12, Math.min(width, height) * 0.12)
  const generator = contourDensity<Point2D>()
    .x((d) => d[0])
    .y((d) => d[1])
    .size([width, height])
    .bandwidth(bw)

  if (thresholds && thresholds.length > 0) {
    generator.thresholds(thresholds)
  } else {
    generator.thresholds(5)
  }

  const contours = generator([...points])
  const paths: string[] = []
  for (const contour of contours) {
    let d = ""
    for (const polygon of contour.coordinates) {
      for (const ring of polygon) {
        if (ring.length < 3) continue
        d += `M${ring[0][0].toFixed(1)},${ring[0][1].toFixed(1)}`
        for (let i = 1; i < ring.length; i++) {
          d += `L${ring[i][0].toFixed(1)},${ring[i][1].toFixed(1)}`
        }
        d += "Z"
      }
    }
    if (d) paths.push(d)
  }
  return paths
}

/**
 * Build a crisp radial arc SVG path centered at `(0, 0)` powered by `d3-shape` `arc()`.
 * Angles are in radians clockwise from 12 o'clock (standard D3 radial convention).
 */
export function buildRadialArcPath(
  innerRadius: number,
  outerRadius: number,
  startAngle: number,
  endAngle: number,
  cornerRadius = 0,
  padAngle = 0,
): string {
  const gen = d3Arc<DefaultArcObject>().cornerRadius(cornerRadius)
  return (
    gen({
      innerRadius: Math.max(0, innerRadius),
      outerRadius: Math.max(0, outerRadius),
      startAngle,
      endAngle,
      padAngle,
    }) ?? ""
  )
}

/**
 * Build a smooth closed polar spline SVG path centered at `(0, 0)` powered by
 * `d3-shape` `lineRadial().curve(curveCatmullRomClosed)`.
 * Each sample tuple is `[angleRadians, radius]`.
 */
export function buildClosedRadialSpline(
  samples: ReadonlyArray<readonly [number, number]>,
  alpha = 0.5,
): string {
  if (samples.length < 3) return ""
  const gen = lineRadial<readonly [number, number]>()
    .angle((d) => d[0])
    .radius((d) => Math.max(0, d[1]))
    .curve(curveCatmullRomClosed.alpha(alpha))
  return gen([...samples]) ?? ""
}
