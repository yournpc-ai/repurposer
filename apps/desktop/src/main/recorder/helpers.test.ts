import assert from "node:assert/strict"
import test from "node:test"

import {
  DEFAULT_RECORDER_PREFS,
  buildMacScreencaptureArgs,
  buildRemuxMp4Args,
  clampCaptureRect,
  computeDefaultSelectionRect,
  formatElapsedClock,
  formatRecordingBasename,
  globalToLocalRect,
  localToGlobalRect,
  sanitizeRecorderPrefs,
  sanitizeStartRequest,
} from "./helpers"

test("clampCaptureRect clamps inside multi-monitor display bounds and forces even dimensions", () => {
  const display = { x: 1512, y: 0, width: 1920, height: 1080 }
  const clamped = clampCaptureRect({ x: 1400, y: -20, width: 801, height: 603 }, display)
  assert.deepEqual(clamped, { x: 1512, y: 0, width: 800, height: 602 })
  assert.equal(clamped.width % 2, 0)
  assert.equal(clamped.height % 2, 0)

  const tiny = clampCaptureRect({ x: 3400, y: 1050, width: 15, height: 15 }, display, 64)
  assert.deepEqual(tiny, { x: 1512 + 1920 - 64, y: 1080 - 64, width: 64, height: 64 })
})

test("localToGlobalRect and globalToLocalRect preserve exact coordinates even with menu-bar offset", () => {
  const display = { x: 0, y: 0, width: 1512, height: 982 }
  // Simulate macOS shifting overlay top below a 38px notched menu bar
  const overlayBounds = { x: 0, y: 38, width: 1512, height: 944 }
  const globalRect = localToGlobalRect({ x: 100, y: 40, width: 801, height: 501 }, overlayBounds, display)
  assert.deepEqual(globalRect, { x: 100, y: 78, width: 800, height: 500 })

  const backToLocal = globalToLocalRect(globalRect, overlayBounds)
  assert.deepEqual(backToLocal, { x: 100, y: 40, width: 800, height: 500 })
})

test("computeDefaultSelectionRect prefers Rookie window when requested, then remembered rect, then centered fallback", () => {
  const display = { x: 0, y: 0, width: 1440, height: 900 }
  const rookieWin = { x: 80, y: 60, width: 1200, height: 760 }
  const remembered = { x: 200, y: 120, width: 640, height: 480 }

  assert.deepEqual(computeDefaultSelectionRect(display, rookieWin, remembered, true), rookieWin)
  assert.deepEqual(computeDefaultSelectionRect(display, rookieWin, remembered, false), remembered)

  // Offscreen remembered rect falls back to visible Rookie window, then centered 68% box.
  const offscreen = { x: 4000, y: 0, width: 640, height: 480 }
  assert.deepEqual(computeDefaultSelectionRect(display, rookieWin, offscreen, false), rookieWin)

  const centered = computeDefaultSelectionRect(display, null, offscreen, false)
  assert.equal(centered.width % 2, 0)
  assert.equal(centered.height % 2, 0)
  assert.ok(centered.x > 0 && centered.y > 0)
})

test("buildMacScreencaptureArgs formats region, fullscreen, mic, and click flags cleanly", () => {
  const display = { x: 0, y: 0, width: 1512, height: 982 }
  const regionArgs = buildMacScreencaptureArgs({
    mode: "region",
    globalRect: { x: 120, y: 90, width: 1001, height: 601 },
    displayBounds: display,
    includeMic: true,
    showClicks: true,
    outputPath: "/tmp/out.mov",
  })
  assert.deepEqual(regionArgs, ["-v", "-x", "-R120,90,1000,600", "-g", "-k", "/tmp/out.mov"])

  const fullArgs = buildMacScreencaptureArgs({
    mode: "fullscreen",
    globalRect: { x: 120, y: 90, width: 400, height: 400 },
    displayBounds: display,
    includeMic: false,
    showClicks: false,
    outputPath: "/tmp/full.mov",
  })
  assert.deepEqual(fullArgs, ["-v", "-x", "-R0,0,1512,982", "/tmp/full.mov"])
})

test("buildRemuxMp4Args produces faststart args for copy, videotoolbox, and libx264", () => {
  const copy = buildRemuxMp4Args("/tmp/a.mov", "/tmp/a.mp4", "copy")
  assert.ok(copy.includes("-c:v") && copy.includes("copy") && copy.includes("+faststart"))

  const vt = buildRemuxMp4Args("/tmp/a.mov", "/tmp/a.mp4", "videotoolbox")
  assert.ok(vt.includes("h264_videotoolbox") && vt.includes("yuv420p"))

  const x264 = buildRemuxMp4Args("/tmp/a.mov", "/tmp/a.mp4", "libx264")
  assert.ok(x264.includes("libx264") && x264.includes("yuv420p"))
})

test("formatting and preference sanitization reject invalid payloads gracefully", () => {
  assert.equal(formatElapsedClock(0), "00:00")
  assert.equal(formatElapsedClock(65), "01:05")
  assert.equal(formatElapsedClock(3661), "1:01:01")
  assert.equal(formatRecordingBasename(new Date(2026, 11, 26, 1, 5, 9)), "Rookie-20261226-010509")

  assert.deepEqual(sanitizeRecorderPrefs(null), DEFAULT_RECORDER_PREFS)
  assert.deepEqual(
    sanitizeRecorderPrefs({
      mode: "fullscreen",
      countdownSeconds: 5,
      includeMic: true,
      showClicks: false,
      revealAfterStop: false,
      lastRect: { x: 10, y: 20, width: 500, height: 300 },
    }),
    {
      mode: "fullscreen",
      countdownSeconds: 5,
      includeMic: true,
      showClicks: false,
      revealAfterStop: false,
      lastRect: { x: 10, y: 20, width: 500, height: 300 },
    },
  )

  const req = sanitizeStartRequest({
    mode: "weird",
    countdownSeconds: 99,
    localRect: { x: 0, y: 0, width: 4, height: 4 },
  })
  assert.equal(req.mode, "region")
  assert.equal(req.countdownSeconds, 3)
  assert.equal(req.localRect, null)
})
