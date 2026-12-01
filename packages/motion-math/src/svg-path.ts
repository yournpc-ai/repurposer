// SPDX-License-Identifier: MIT
import { hash01, uint32 } from './scalars.ts'

// A quarter-million vertices bounds expansion of one SVG input, independently
// of command count. Vertex positions also feed Float32 point-cloud attributes.
const MAX_FLAT_VERTICES = 262_144
export type Point = readonly [number, number]

export interface Contour {
  points: Point[]
  closed: boolean
  // The final stop includes the closing edge of a closed contour.
  stops: number[]
  length: number
}

const pointDistance = (p: Point, q: Point) => Math.hypot(p[0] - q[0], p[1] - q[1])
const midpoint = (p: Point, q: Point): Point => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]
const reflected = (origin: Point, p: Point): Point => [2 * origin[0] - p[0], 2 * origin[1] - p[1]]
const same = (p: Point, q: Point) => p[0] === q[0] && p[1] === q[1]

function chordDistance(p: Point, a: Point, b: Point): number {
  const dx = b[0] - a[0], dy = b[1] - a[1]
  const squared = dx * dx + dy * dy
  if (squared === 0) return pointDistance(p, a)
  const u = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / squared))
  return Math.hypot(p[0] - a[0] - u * dx, p[1] - a[1] - u * dy)
}

function flattenBezier(a: Point, b: Point, c: Point, d: Point, error: number, append: (p: Point) => void, depth = 0): void {
  if (Math.max(chordDistance(b, a, d), chordDistance(c, a, d)) <= error) {
    append(d)
    return
  }
  if (depth === 52) throw new RangeError('SVG Bézier tolerance exceeds binary subdivision precision')
  const ab = midpoint(a, b), bc = midpoint(b, c), cd = midpoint(c, d)
  const left = midpoint(ab, bc), right = midpoint(bc, cd), center = midpoint(left, right)
  flattenBezier(a, ab, left, center, error, append, depth + 1)
  flattenBezier(center, right, cd, d, error, append, depth + 1)
}

// SVG endpoint-to-center conversion. Subdivide at a bounded sagitta in the
// unit circle scaled by the larger ellipse radius (also valid after rotation).
function flattenArc(a: Point, b: Point, rx: number, ry: number, degrees: number,
  large: number, sweep: number, error: number, append: (p: Point) => void): void {
  if (same(a, b)) return
  if (rx === 0 || ry === 0) { append(b); return }
  const phi = (degrees % 360) * Math.PI / 180
  const cos = Math.cos(phi), sin = Math.sin(phi)
  const dx = (a[0] - b[0]) / 2, dy = (a[1] - b[1]) / 2
  const x = cos * dx + sin * dy, y = -sin * dx + cos * dy
  const scale = Math.max(1, Math.hypot(x / rx, y / ry))
  rx *= scale
  ry *= scale
  const ux = x / rx, uy = y / ry, norm = Math.hypot(ux, uy)
  if (!Number.isFinite(norm) || norm === 0) throw new RangeError('SVG arc exceeds center conversion precision')
  const sign = large === sweep ? -1 : 1
  const offset = sign * Math.sqrt(Math.max(0, 1 - norm * norm))
  const cx = (uy / norm) * offset, cy = -(ux / norm) * offset
  const start = Math.atan2(uy - cy, ux - cx)
  const smallArc = 2 * Math.asin(Math.min(1, norm))
  const delta = (sweep ? 1 : -1) * (large ? 2 * Math.PI - smallArc : smallArc)
  const angleStep = Math.min(Math.PI / 2, 4 * Math.asin(Math.sqrt(Math.min(1, error / (2 * Math.max(rx, ry))))))
  const pieces = Math.ceil(Math.abs(delta) / angleStep)
  if (!Number.isFinite(pieces) || pieces > MAX_FLAT_VERTICES) throw new RangeError('SVG arc exceeds vertex budget')
  const centerX = (a[0] + b[0]) / 2 + cos * rx * cx - sin * ry * cy
  const centerY = (a[1] + b[1]) / 2 + sin * rx * cx + cos * ry * cy
  for (let i = 1; i < pieces; i++) {
    const angle = start + delta * i / pieces
    const ex = rx * Math.cos(angle), ey = ry * Math.sin(angle)
    append([centerX + cos * ex - sin * ey, centerY + sin * ex + cos * ey])
  }
  append(b)
}

/** Flatten SVG into independent polylines. Tolerance is measured in SVG user units. */
export function flattenSvgPath(path: string, tolerance = 0.01): Contour[] {
  if (typeof path !== 'string' || !Number.isFinite(tolerance) || tolerance <= 0) {
    throw new TypeError('Expected SVG path data and a positive finite tolerance')
  }
  const number = /[+-]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][+-]?\d+)?/y
  const whitespace = /[ \t\n\r]/
  const commandToken = /[MLHVCSQTAZmlhvcsqtaz]/
  const contours: Contour[] = []
  let cursor = 0, command = '', previous = '', allowComma = false
  let pen: Point = [0, 0], control: Point = pen, start: Point = pen
  let points: Point[] = [], vertices = 0
  function skipSpace(): void { while (cursor < path.length && whitespace.test(path[cursor])) cursor++ }
  function read(flag = false): number {
    skipSpace()
    if (allowComma && path[cursor] === ',') { cursor++; skipSpace() }
    allowComma = true
    if (flag && (path[cursor] === '0' || path[cursor] === '1')) return Number(path[cursor++])
    number.lastIndex = cursor
    const token = flag ? null : number.exec(path)
    if (!token) throw new SyntaxError('Invalid SVG argument at ' + cursor)
    const value = Number(token[0])
    if (!Number.isFinite(Math.fround(value))) throw new RangeError('SVG argument exceeds finite Float32 range')
    cursor = number.lastIndex
    return value
  }
  function append(p: Point): void {
    if (!Number.isFinite(Math.fround(p[0])) || !Number.isFinite(Math.fround(p[1]))) throw new RangeError('SVG position exceeds finite Float32 range')
    if (!points.length || !same(points[points.length - 1], p)) {
      if (++vertices > MAX_FLAT_VERTICES) throw new RangeError('SVG path exceeds vertex budget')
      points.push(p)
    }
  }
  function finish(closed: boolean): void {
    if (closed && points.length > 1 && same(points[0], points[points.length - 1])) points.pop()
    if (points.length >= 2) {
      const stops = [0]
      const edges = closed ? points.length : points.length - 1
      for (let i = 0; i < edges; i++) stops.push(stops[i] + pointDistance(points[i], points[(i + 1) % points.length]))
      if (!Number.isFinite(stops[edges])) throw new RangeError('SVG contour exceeds finite coordinates')
      contours.push({ points, closed, stops, length: stops[edges] })
    }
    points = []
  }
  while (true) {
    skipSpace()
    if (cursor === path.length) break
    if (commandToken.test(path[cursor])) {
      command = path[cursor++]
      allowComma = false
    } else if (!command) throw new SyntaxError('Expected SVG command at ' + cursor)
    const op = command.toUpperCase(), relative = op !== command
    if (!previous && op !== 'M') throw new SyntaxError('SVG path must start with moveto')
    const pair = (): Point => [read() + (relative ? pen[0] : 0), read() + (relative ? pen[1] : 0)]
    if (op === 'M') {
      finish(false)
      pen = pair()
      start = pen
      append(pen)
      command = relative ? 'l' : 'L'
    } else if (op === 'Z') {
      finish(true)
      pen = start
      command = ''
    } else {
      if (!points.length) { start = pen; append(pen) }
      let end: Point
      if (op === 'C' || op === 'S') {
        const c1 = op === 'C' ? pair() : previous === 'C' || previous === 'S' ? reflected(pen, control) : pen
        control = pair()
        end = pair()
        flattenBezier(pen, c1, control, end, tolerance, append)
      } else if (op === 'Q' || op === 'T') {
        control = op === 'Q' ? pair() : previous === 'Q' || previous === 'T' ? reflected(pen, control) : pen
        end = pair()
        const c1: Point = [(pen[0] + 2 * control[0]) / 3, (pen[1] + 2 * control[1]) / 3]
        const c2: Point = [(end[0] + 2 * control[0]) / 3, (end[1] + 2 * control[1]) / 3]
        flattenBezier(pen, c1, c2, end, tolerance, append)
      } else if (op === 'A') {
        const rx = read(), ry = read(), angle = read(), large = read(true), sweep = read(true)
        if (rx < 0 || ry < 0) throw new RangeError('SVG arc radii must be nonnegative')
        end = pair()
        flattenArc(pen, end, rx, ry, angle, large, sweep, tolerance, append)
      } else {
        if (op === 'H') end = [read() + (relative ? pen[0] : 0), pen[1]]
        else if (op === 'V') end = [pen[0], read() + (relative ? pen[1] : 0)]
        else end = pair()
        append(end)
      }
      pen = end
    }
    previous = op
  }
  finish(false)
  if (!contours.length) throw new RangeError('SVG path has no measurable contours')
  return contours
}

export function pointAtLength(contour: Contour, distance: number): Point {
  let low = 0, high = contour.stops.length - 1
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2)
    if (contour.stops[middle] <= distance) low = middle
    else high = middle
  }
  const p = contour.points[low], q = contour.points[high % contour.points.length]
  const t = (distance - contour.stops[low]) / (contour.stops[high] - contour.stops[low])
  return [p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]
}

/** XYZ boundary samples. Give every contour a sample when the budget permits,
 * then apportion by arc length. Seed shifts the equally spaced samples within each contour. */
export function sampleShapePoints(svgPath: string, count: number, seed: number): Float32Array {
  if (!Number.isSafeInteger(count) || count < 0) throw new RangeError('Expected a nonnegative integer count')
  uint32(seed)
  const contours = flattenSvgPath(svgPath)
  const length = contours.reduce((sum, contour) => sum + contour.length, 0)
  const minimum = count >= contours.length ? 1 : 0
  const remaining = count - minimum * contours.length
  const quotas = contours.map(({ length: span }) => remaining * span / length)
  const counts = quotas.map(value => minimum + Math.floor(value))
  const ranked = quotas.map((value, index) => ({ index, remainder: value % 1 }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index)
  const leftover = count - counts.reduce((sum, value) => sum + value, 0)
  for (let i = 0; i < leftover; i++) counts[ranked[i].index]++
  const out = new Float32Array(count * 3)
  let offset = 0
  for (let i = 0; i < contours.length; i++) {
    const phase = hash01(i, seed)
    for (let j = 0; j < counts[i]; j++) {
      const p = pointAtLength(contours[i], contours[i].length * (j + phase) / counts[i])
      out[offset] = p[0]
      out[offset + 1] = p[1]
      offset += 3
    }
  }
  return out
}
