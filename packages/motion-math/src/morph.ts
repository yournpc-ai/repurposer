// SPDX-License-Identifier: MIT
import { flattenSvgPath, pointAtLength, type Contour, type Point } from './svg-path.ts'

interface Bounds { x: number; y: number; w: number; h: number }
interface Shape {
  contour: Contour
  bounds: Bounds
  area: number
  children: Shape[]
}

function boundsOf(points: Iterable<Point>): Bounds {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const [x, y] of points) {
    left = Math.min(left, x); right = Math.max(right, x)
    top = Math.min(top, y); bottom = Math.max(bottom, y)
  }
  return { x: left, y: top, w: right - left, h: bottom - top }
}

function area(points: Point[]): number {
  return points.reduce((sum, p, i) => {
    const q = points[(i + 1) % points.length]
    return sum + p[0] * q[1] - q[0] * p[1]
  }, 0) / 2
}

function contains(shape: Shape, [x, y]: Point): boolean {
  let inside = false
  const points = shape.contour.points
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i], b = points[j]
    if ((a[1] > y) !== (b[1] > y) && x < a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1])) inside = !inside
  }
  return inside
}

function hierarchy(contours: Contour[]): Shape[] {
  const shapes: Shape[] = contours.map(contour => ({
    contour, bounds: boundsOf(contour.points), area: contour.closed ? area(contour.points) : 0, children: [],
  }))
  const roots: Shape[] = []
  for (const shape of shapes) {
    let parent: Shape | undefined
    if (shape.contour.closed) {
      if (shape.area === 0) throw new RangeError('Morph requires closed rings with nonzero area')
      for (const other of shapes) {
        const size = Math.abs(other.area)
        if (size > Math.abs(shape.area) && (!parent || size < Math.abs(parent.area)) &&
            contains(other, shape.contour.points[0])) parent = other
      }
    }
    ;(parent ? parent.children : roots).push(shape)
  }
  return roots
}

// A point inside this ring's fill, including for a concave parent. Use horizontal
// slabs between vertices: their scanlines cannot be tangent to a polygon vertex.
function anchorIn(shape: Shape, desired: Point): Point {
  const region = [shape, ...shape.children]
  if (contains(shape, desired) && !shape.children.some(child => contains(child, desired))) return desired
  const ys = [...new Set(region.flatMap(s => s.contour.points.map(p => p[1])))].sort((a, b) => a - b)
  let best = Infinity
  let point: Point | undefined
  for (let i = 1; i < ys.length; i++) {
    const y = (ys[i - 1] + ys[i]) / 2
    if ((y - desired[1]) ** 2 > best) continue
    const xs: number[] = []
    for (const { contour } of region) {
      for (let k = 0; k < contour.points.length; k++) {
        const a = contour.points[k], b = contour.points[(k + 1) % contour.points.length]
        if ((a[1] > y) !== (b[1] > y)) xs.push(a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]))
      }
    }
    xs.sort((a, b) => a - b)
    for (let k = 0; k < xs.length; k += 2) {
      const x = (xs[k] + xs[k + 1]) / 2
      const d = (x - desired[0]) ** 2 + (y - desired[1]) ** 2
      if (d < best) { best = d; point = [x, y] }
    }
  }
  if (!point) throw new RangeError('SVG ring has no interior')
  return point
}

const center = (b: Bounds): Point => [b.x + b.w / 2, b.y + b.h / 2]
const fraction = (v: number, start: number, span: number) => span === 0 ? 0.5 : (v - start) / span
const normalized = (p: Point, b: Bounds): Point => [fraction(p[0], b.x, b.w), fraction(p[1], b.y, b.h)]

function remap(p: Point, from: Bounds, to: Bounds): Point {
  const [u, v] = normalized(p, from)
  return [to.x + u * to.w, to.y + v * to.h]
}

// Rectangular minimum-cost assignment (Hungarian algorithm), rows <= columns.
// Iteration order gives a deterministic tie-break for equal-cost assignments.
function assign(costs: number[][]): number[] {
  const n = costs.length, m = costs[0].length
  const u = new Float64Array(n + 1), v = new Float64Array(m + 1)
  const row = new Int32Array(m + 1), previous = new Int32Array(m + 1)
  for (let i = 1; i <= n; i++) {
    row[0] = i
    let col = 0
    const best = new Float64Array(m + 1).fill(Infinity), used = new Uint8Array(m + 1)
    do {
      used[col] = 1
      const current = row[col]
      let delta = Infinity, next = 0
      for (let j = 1; j <= m; j++) {
        if (used[j]) continue
        const value = costs[current - 1][j - 1] - u[current] - v[j]
        if (value < best[j]) { best[j] = value; previous[j] = col }
        if (best[j] < delta) { delta = best[j]; next = j }
      }
      for (let j = 0; j <= m; j++) {
        if (used[j]) { u[row[j]] += delta; v[j] -= delta }
        else best[j] -= delta
      }
      col = next
    } while (row[col] !== 0)
    do {
      const prev = previous[col]
      row[col] = row[prev]
      col = prev
    } while (col !== 0)
  }
  const result = Array<number>(n)
  for (let j = 1; j <= m; j++) if (row[j]) result[row[j] - 1] = j - 1
  return result
}

type Pair = [Shape | undefined, Shape | undefined]

function pairShapes(left: Shape[], right: Shape[], a: Bounds, b: Bounds): Pair[] {
  if (!left.length) return right.map(s => [undefined, s])
  if (left.length > right.length) return pairShapes(right, left, b, a).map(([q, p]) => [p, q])
  const features = (s: Shape, frame: Bounds) => {
    const [x, y] = normalized(center(s.bounds), frame)
    return [x, y, Math.sqrt(Math.abs(s.area) / (frame.w * frame.h || 1))]
  }
  const source = left.map(s => features(s, a)), target = right.map(s => features(s, b))
  const costs = source.map(([x, y, size]) => target.map(([tx, ty, ts]) =>
    (tx - x) ** 2 + (ty - y) ** 2 + (ts - size) ** 2))
  const matches = assign(costs)
  const used = new Set(matches)
  return [...left.map((s, i): Pair => [s, right[matches[i]]]),
    ...right.flatMap((s, i): Pair[] => used.has(i) ? [] : [[undefined, s]])]
}

function sample(shape: Shape, count: number, depth: number): Point[] {
  const { contour } = shape
  const n = contour.closed ? count : count - 1
  const points = Array.from({ length: count }, (_, i) => pointAtLength(contour, contour.length * i / n))
  if (contour.closed && (shape.area < 0) !== (depth % 2 === 1)) points.reverse()
  return points
}

function align(points: Point[], target: Point[]): Point[] {
  let minimum = Infinity, best = 0
  for (let shift = 0; shift < points.length; shift++) {
    let cost = 0
    for (let i = 0; i < points.length; i++) {
      const q = target[(i + shift) % points.length], p = points[i]
      cost += (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2
    }
    if (cost < minimum) { minimum = cost; best = shift }
  }
  return target.map((_, i) => target[(i + best) % points.length])
}

export interface MorphOptions { samples?: number; tolerance?: number }

/** Prepare once, then evaluate at any absolute progress. Closed contours use
 * even-odd nesting; open subpaths pair separately and keep their endpoints. */
export function subpathMorph(from: string, to: string, options: MorphOptions = {}): (progress: number) => string {
  const { samples = 96, tolerance = 0.01 } = options
  if (!Number.isSafeInteger(samples) || samples < 3) throw new RangeError('Expected at least three samples')
  const source = flattenSvgPath(from, tolerance), target = flattenSvgPath(to, tolerance)
  const left = hierarchy(source), right = hierarchy(target)
  const leftFrame = boundsOf(source.flatMap(s => s.points)), rightFrame = boundsOf(target.flatMap(s => s.points))
  const mapped: { start: Point[]; end: Point[]; closed: boolean }[] = []

  function visit(a: Shape | undefined, b: Shape | undefined, depth: number, anchor?: Point): void {
    const shape = (a ?? b)!
    const start = a ? sample(a, samples, depth) : Array<Point>(samples).fill(anchor!)
    let end = b ? sample(b, samples, depth) : Array<Point>(samples).fill(anchor!)
    if (a && b && shape.contour.closed) end = align(start, end)
    mapped.push({ start, end, closed: shape.contour.closed })
    if (a && b) {
      pairGroup(a.children, b.children, a.bounds, b.bounds, depth + 1, a, b)
    } else {
      for (const child of shape.children) visit(a ? child : undefined, b ? child : undefined, depth + 1, anchor)
    }
  }

  function pairGroup(as: Shape[], bs: Shape[], frameA: Bounds, frameB: Bounds, depth: number,
    parentA?: Shape, parentB?: Shape): void {
    for (const [a, b] of pairShapes(as, bs, frameA, frameB)) {
      let anchor: Point | undefined
      if (!a || !b) {
        const existing = (a ?? b)!
        const parent = a ? parentB : parentA
        const desired = remap(center(existing.bounds), a ? frameA : frameB, a ? frameB : frameA)
        anchor = parent ? anchorIn(parent, desired) : desired
      }
      visit(a, b, depth, anchor)
    }
  }

  for (const closed of [true, false]) {
    pairGroup(left.filter(s => s.contour.closed === closed), right.filter(s => s.contour.closed === closed),
      leftFrame, rightFrame, 0)
  }
  return progress => {
    if (!Number.isFinite(progress) || progress < 0 || progress > 1) throw new RangeError('Expected progress in [0,1]')
    if (progress === 0) return from
    if (progress === 1) return to
    return mapped.map(({ start, end, closed }) => 'M' + start.map(([x, y], i) => {
      const [qx, qy] = end[i]
      return (x + (qx - x) * progress) + ' ' + (y + (qy - y) * progress)
    }).join('L') + (closed ? 'Z' : '')).join(' ')
  }
}

/** Build a closed regular polygon SVG path centered at (cx, cy). */
export function polygonPath(cx: number, cy: number, radius: number, sides: number, rotationDeg = -90): string {
  const n = Math.max(3, Math.round(sides))
  const rot = rotationDeg * Math.PI / 180
  const pts: string[] = []
  for (let i = 0; i < n; i++) {
    const a = rot + (i / n) * Math.PI * 2
    pts.push(`${(cx + Math.cos(a) * radius).toFixed(2)} ${(cy + Math.sin(a) * radius).toFixed(2)}`)
  }
  return 'M' + pts.join('L') + 'Z'
}

/** Build a closed N-pointed star SVG path centered at (cx, cy). */
export function starPath(cx: number, cy: number, outerRadius: number, innerRadius: number, points = 5, rotationDeg = -90): string {
  const n = Math.max(3, Math.round(points))
  const rot = rotationDeg * Math.PI / 180
  const pts: string[] = []
  for (let i = 0; i < n * 2; i++) {
    const r = i % 2 === 0 ? outerRadius : innerRadius
    const a = rot + (i / (n * 2)) * Math.PI * 2
    pts.push(`${(cx + Math.cos(a) * r).toFixed(2)} ${(cy + Math.sin(a) * r).toFixed(2)}`)
  }
  return 'M' + pts.join('L') + 'Z'
}

/** Build a closed circle approximation SVG path centered at (cx, cy). */
export function circlePath(cx: number, cy: number, radius: number, segments = 48): string {
  return polygonPath(cx, cy, radius, Math.max(12, Math.round(segments)), -90)
}

/** Morph smoothly across a sequence of 2+ SVG paths using a single normalized progress in [0, 1]. */
export function morphChain(paths: readonly string[], options: MorphOptions = {}): (progress: number) => string {
  if (paths.length < 2) throw new RangeError('morphChain requires at least two paths')
  const segments = paths.slice(0, -1).map((from, i) => subpathMorph(from, paths[i + 1], options))
  return progress => {
    const clamped = Math.max(0, Math.min(1, progress))
    const scaled = clamped * segments.length
    const idx = Math.min(segments.length - 1, Math.floor(scaled))
    return segments[idx](Math.max(0, Math.min(1, scaled - idx)))
  }
}
