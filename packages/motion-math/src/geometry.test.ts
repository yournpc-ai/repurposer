// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { subpathMorph } from './morph.ts'
import { flattenSvgPath, sampleShapePoints, type Point } from './svg-path.ts'

function arcHole(x: number, y: number, r: number): string {
  return `M${x-r} ${y}a${r} ${r} 0 1 1 ${2*r} 0a${r} ${r} 0 1 1 ${-2*r} 0z`
}

function curvedHole(x: number, y: number, r: number): string {
  return `M${x} ${y-r}q${-r} 0 ${-r} ${r}t${r} ${r}q${r} 0 ${r} ${-r}t${-r} ${-r}z`
}

const centers: Point[] = [[32, 26], [70, 25], [109, 27], [130, 56], [94, 68], [55, 63], [25, 61]]
const outerA = 'M14 6h132q9 0 9 9v67q0 9-9 9H14Q5 91 5 82V15Q5 6 14 6Z'
const outerB = 'M10 16C15 4 28 4 46 5S128 2 147 8Q158 13 155 31L151 82Q150 93 138 92L17 90Q4 87 6 75Z'
const holesA = centers.map(([x, y], i) => arcHole(x, y, 5 + i % 3))
const holesB = centers.map(([x, y], i) => curvedHole(x + (i % 3) * 2, y + (i % 2) * 3, 6 + i % 3))
const logoA = [outerA, ...holesA].join(' ')
const logoB = [holesB[4], holesB[3], holesB[6], outerB, holesB[2], holesB[1], holesB[5], holesB[0]].join(' ')

// Independent even-odd rasterizer + four-neighbor flood fill. Inspect the
// actual filled silhouette, so intersecting, escaped or collapsed holes fail.
function enclosedComponents(path: string): number {
  const width = 164, height = 100
  const raster = new Uint8Array(width * height)
  const rings = flattenSvgPath(path)
  for (let y = 0; y < height; y++) {
    const line = y + 0.5, xs: number[] = []
    for (const { points } of rings) {
      for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const p = points[i], q = points[j]
        if ((p[1] > line) !== (q[1] > line)) xs.push(p[0] + (line - p[1]) * (q[0] - p[0]) / (q[1] - p[1]))
      }
    }
    xs.sort((a, b) => a - b)
    for (let i = 0; i < xs.length; i += 2) {
      const left = Math.max(0, Math.ceil(xs[i] - 0.5)), right = Math.min(width, Math.ceil(xs[i + 1] - 0.5))
      raster.fill(1, y * width + left, y * width + right)
    }
  }
  let enclosed = 0
  const queue = new Int32Array(raster.length)
  for (let i = 0; i < raster.length; i++) {
    if (raster[i]) continue
    let head = 0, tail = 1, outside = false
    queue[0] = i
    raster[i] = 1
    while (head < tail) {
      const n = queue[head++], x = n % width, y = Math.floor(n / width)
      if (x === 0 || x === width-1 || y === 0 || y === height-1) outside = true
      const add = (index: number) => {
        if (!raster[index]) { raster[index] = 1; queue[tail++] = index }
      }
      if (x > 0) add(n-1)
      if (x + 1 < width) add(n+1)
      if (y > 0) add(n-width)
      if (y + 1 < height) add(n+width)
    }
    if (!outside) enclosed++
  }
  return enclosed
}

test('seven shuffled, curved holes survive every frame of a 270-frame morph', () => {
  const at = subpathMorph(logoA, logoB)
  assert.equal(at(0), logoA)
  assert.equal(at(1), logoB)
  let preserved = 0
  const ordered = Array.from({ length: 270 }, (_, frame) => {
    const path = at(frame / 269)
    assert.equal(enclosedComponents(path), 7, 'frame ' + frame)
    preserved++
    return path
  })
  for (let i = 0; i < 270; i++) {
    const frame = (i * 97) % 270
    assert.equal(at(frame / 269), ordered[frame])
  }
  console.log('subpathMorph: seven enclosed raster components at ' + preserved + '/270 frames; shuffled paths byte-identical')
})

test('0 ↔ 7 holes, nested islands, disjoint outside components and open paths', () => {
  for (const [a, b] of [[outerA, logoB], [logoB, outerA]]) {
    const morph = subpathMorph(a, b)
    assert.equal(morph(0), a)
    assert.equal(morph(1), b)
    assert.equal(enclosedComponents(morph(0.5)), 7)
  }
  const island = 'M20 20h88v60H20z M30 30h60v40H30z M50 40h20v20H50z M55 45h10v10H55z'
  const other = 'M115 20h20v18h-20z'
  const reordered = island.split(' M').map((s, i) => i ? 'M' + s : s).reverse().join(' ')
  assert.equal(enclosedComponents(subpathMorph(island + ' ' + other, other + ' ' + reordered)(0.4)), 2)
  const open = flattenSvgPath(subpathMorph('M0 0 10 0', 'M0 20l20 0')(0.5))[0]
  assert.equal(open.closed, false)
  assert.deepEqual(open.points[0], [0, 10])
  assert.deepEqual(open.points.at(-1), [15, 10])
})

test('full SVG commands, repetitions, close reset, adjacent arc flags and smooth control reflection', () => {
  const compact = 'm1 2 2 3h4v-2c1-2 3 2 4 0s3 2 5 0q2 4 4 0t4 0a2 3 35 011 2zm1 1h2'
  const explicit = 'M1 2L3 5H7V3C8 1 10 5 11 3S14 5 16 3Q18 7 20 3T24 3A2 3 35 0 1 25 5ZM2 3L4 3'
  assert.deepEqual(flattenSvgPath(compact), flattenSvgPath(explicit))
  const reflected = 'M0 0C1 1 2 2 3 0C4 -2 5 1 6 0Q7 1 8 0Q9 -1 10 0'
  assert.deepEqual(flattenSvgPath('M0 0C1 1 2 2 3 0S5 1 6 0Q7 1 8 0T10 0'), flattenSvgPath(reflected))
  const circle = flattenSvgPath(arcHole(0, 0, 30), 0.001)[0]
  assert.ok(Math.abs(circle.length - 60 * Math.PI) < 0.01)
  assert.deepEqual(flattenSvgPath('M0 0h1v1z l2 0')[1].points, [[0, 0], [2, 0]])
  for (const bad of ['M0', 'L0 0', 'M0 0L1,', 'M0 0X1 1', 'M0 0A1 1 0 2 0 2 2']) {
    assert.throws(() => flattenSvgPath(bad))
  }
  assert.throws(() => subpathMorph(outerA, outerB)({} as number))
})

test('cyclic least-displacement alignment keeps identical rings stationary across reversed winding', () => {
  const a = 'M0 0H8V8H0Z', b = 'M8 8V0H0V8Z'
  assert.deepEqual(flattenSvgPath(subpathMorph(a, b, { samples: 4 })(0.5))[0].points, [[0, 0], [8, 0], [8, 8], [0, 8]])
})

test('seeded XYZ samples share SVG geometry; arc-length spacing includes every counter of a glyph', () => {
  const glyph = 'M0 0H20V40H0Z M5 5H15V15H5Z M5 25H15V35H5Z'
  const cloud = sampleShapePoints(glyph, 80, 19)
  assert.ok(cloud instanceof Float32Array)
  assert.deepEqual(cloud, sampleShapePoints(glyph, 80, 19))
  assert.notDeepEqual(cloud, sampleShapePoints(glyph, 80, 20))
  const perContour = [0, 0, 0]
  for (let i = 0; i < cloud.length; i += 3) {
    const [x, y, z] = cloud.subarray(i, i+3)
    assert.equal(z, 0)
    if (x === 0 || x === 20 || y === 0 || y === 40) perContour[0]++
    else {
      const second = y < 20, low = second ? 5 : 25, high = second ? 15 : 35
      assert.ok(x === 5 || x === 15 || y === low || y === high)
      perContour[second ? 1 : 2]++
    }
  }
  assert.deepEqual(perContour, [47, 17, 16])
  const circle = sampleShapePoints(arcHole(0, 0, 20), 24, 0)
  for (let i = 0; i < 24; i++) {
    const j = (i+1) % 24
    const distance = Math.hypot(circle[3*i] - circle[3*j], circle[3*i+1] - circle[3*j+1])
    assert.ok(Math.abs(distance - 40*Math.sin(Math.PI/24)) < 0.01)
  }
  assert.equal(sampleShapePoints(glyph, 0, 0).length, 0)
  assert.throws(() => sampleShapePoints(glyph, 1.5, 0))
})

test('unrepresentable coordinates and impractical curve tolerance fail at the path boundary', () => {
  assert.throws(() => flattenSvgPath('M0 0A1e308 1e308 0 1 1 1 1'), /Float32 range/)
  assert.throws(() => flattenSvgPath('M3e38 0l3e38 0'), /Float32 range/)
  assert.throws(() => flattenSvgPath('M0 0A1e30 1e30 0 1 1 1 1'), /vertex budget/)
  assert.throws(() => flattenSvgPath('M0 0C0 1 1 1 1 0', Number.MIN_VALUE), /precision|vertex budget/)
})
