import assert from "node:assert/strict"
import test from "node:test"

import { DEFAULT_WINDOW_BOUNDS, sanitizeBounds } from "./windowState"

const DISPLAYS = [{ x: 0, y: 0, width: 1728, height: 1117 }]

test("sanitizeBounds falls back to defaults on invalid input", () => {
  assert.deepEqual(sanitizeBounds(null, DISPLAYS), DEFAULT_WINDOW_BOUNDS)
  assert.deepEqual(sanitizeBounds("bad", DISPLAYS), DEFAULT_WINDOW_BOUNDS)
})

test("sanitizeBounds keeps valid visible bounds and clamps minimum dimensions", () => {
  assert.deepEqual(sanitizeBounds({ x: 80, y: 60, width: 500, height: 400, maximized: true }, DISPLAYS), {
    x: 80,
    y: 60,
    width: 960,
    height: 640,
    maximized: true,
  })
})

test("sanitizeBounds drops offscreen coordinates when an external monitor is unplugged", () => {
  assert.deepEqual(sanitizeBounds({ x: 2600, y: 100, width: 1280, height: 800 }, DISPLAYS), {
    width: 1280,
    height: 800,
    maximized: false,
  })
})
