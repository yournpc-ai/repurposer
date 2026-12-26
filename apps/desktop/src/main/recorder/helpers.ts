// Pure geometry, CLI argument, filename, and preference helpers for Rookie Desktop's
// native screen recorder. Kept free of Electron imports so everything stays unit-testable.

export type ScreenRecorderMode = "region" | "fullscreen"
export type ScreenRecorderCountdownSeconds = 0 | 3 | 5
export type ScreenRecorderStatus = "idle" | "selecting" | "countdown" | "recording" | "processing"

export interface ScreenRect {
  x: number
  y: number
  width: number
  height: number
}

export interface ScreenRecorderPrefs {
  mode: ScreenRecorderMode
  countdownSeconds: ScreenRecorderCountdownSeconds
  includeMic: boolean
  showClicks: boolean
  revealAfterStop: boolean
  lastRect: ScreenRect | null
}

export interface ScreenRecorderStartRequest {
  mode: ScreenRecorderMode
  localRect: ScreenRect | null
  countdownSeconds: ScreenRecorderCountdownSeconds
  includeMic: boolean
  showClicks: boolean
  revealAfterStop: boolean
}

export interface ScreenRecorderState {
  status: ScreenRecorderStatus
  mode: ScreenRecorderMode
  startedAt: number | null
  elapsedSeconds: number
  countdownRemaining: number
  outputDir: string
  lastRecordingPath: string | null
  lastRecordingDurationSeconds: number | null
  lastError: string | null
  options: Omit<ScreenRecorderPrefs, "lastRect">
  supported: boolean
}

export interface OverlayInitPayload {
  locale: "zh" | "en"
  displayBounds: ScreenRect
  windowBounds: ScreenRect
  scaleFactor: number
  initialRect: ScreenRect
  rookieWindowRect: ScreenRect | null
  outputDir: string
  options: Omit<ScreenRecorderPrefs, "lastRect">
}

export const RECORDER_OVERLAY_PARTITION = "rookie-recorder-overlay"
export const RECORDER_GLOBAL_SHORTCUT = "CommandOrControl+Shift+6"

export const RECORDER_OVERLAY_IPC = {
  init: "rookie:recorder.overlay.init",
  start: "rookie:recorder.overlay.start",
  cancel: "rookie:recorder.overlay.cancel",
  openFolder: "rookie:recorder.overlay.openFolder",
  snapRookieWindow: "rookie:recorder.overlay.snapRookieWindow",
  countdown: "rookie:recorder.overlay.countdown",
} as const

export const DEFAULT_RECORDER_PREFS: ScreenRecorderPrefs = {
  mode: "region",
  countdownSeconds: 3,
  includeMic: false,
  showClicks: true,
  revealAfterStop: false,
  lastRect: null,
}

function toFiniteInt(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : fallback
}

function makeEvenAtLeast(value: number, minEven: number, maxLimit: number): number {
  const safeMax = Math.max(2, Math.floor(maxLimit / 2) * 2)
  const clamped = Math.max(minEven, Math.min(Math.round(value), safeMax))
  const even = Math.floor(clamped / 2) * 2
  return Math.max(Math.min(minEven, safeMax), even)
}

/**
 * Clamp a capture rectangle strictly inside `bounds` with integer coordinates and
 * even width/height (>= minSize) so H.264 yuv420p pipelines never fail on odd dimensions.
 */
export function clampCaptureRect(rect: ScreenRect, bounds: ScreenRect, minSize = 64): ScreenRect {
  const bx = toFiniteInt(bounds.x, 0)
  const by = toFiniteInt(bounds.y, 0)
  const bw = Math.max(2, toFiniteInt(bounds.width, 1280))
  const bh = Math.max(2, toFiniteInt(bounds.height, 720))

  const minEven = Math.max(2, Math.ceil(minSize / 2) * 2)
  const width = makeEvenAtLeast(toFiniteInt(rect.width, Math.round(bw * 0.65)), minEven, bw)
  const height = makeEvenAtLeast(toFiniteInt(rect.height, Math.round(bh * 0.65)), minEven, bh)

  const maxX = bx + bw - width
  const maxY = by + bh - height
  const x = Math.max(bx, Math.min(toFiniteInt(rect.x, bx), maxX))
  const y = Math.max(by, Math.min(toFiniteInt(rect.y, by), maxY))

  return { x, y, width, height }
}

/** Compute the overlap between two rects, or null if they barely/never intersect. */
export function intersectRects(a: ScreenRect, b: ScreenRect): ScreenRect | null {
  const left = Math.max(a.x, b.x)
  const top = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  const width = right - left
  const height = bottom - top
  if (width < 64 || height < 64) return null
  return { x: left, y: top, width, height }
}

/** Choose a sensible initial global selection rect on the active display. */
export function computeDefaultSelectionRect(
  displayBounds: ScreenRect,
  rookieWindowBounds: ScreenRect | null,
  rememberedRect: ScreenRect | null,
  preferRookieWindow = false,
): ScreenRect {
  if (preferRookieWindow && rookieWindowBounds) {
    const overlap = intersectRects(rookieWindowBounds, displayBounds)
    if (overlap) return clampCaptureRect(overlap, displayBounds)
  }

  if (rememberedRect) {
    const overlap = intersectRects(rememberedRect, displayBounds)
    if (overlap && overlap.width >= 120 && overlap.height >= 120) {
      return clampCaptureRect(overlap, displayBounds)
    }
  }

  if (rookieWindowBounds) {
    const overlap = intersectRects(rookieWindowBounds, displayBounds)
    if (overlap && overlap.width >= 240 && overlap.height >= 200) {
      return clampCaptureRect(overlap, displayBounds)
    }
  }

  const width = Math.round(displayBounds.width * 0.68)
  const height = Math.round(displayBounds.height * 0.68)
  const x = displayBounds.x + Math.round((displayBounds.width - width) / 2)
  const y = displayBounds.y + Math.round((displayBounds.height - height) / 2)
  return clampCaptureRect({ x, y, width, height }, displayBounds)
}

/** Convert an overlay-local CSS rect into global macOS screen coordinates clamped to displayBounds. */
export function localToGlobalRect(
  localRect: ScreenRect,
  overlayWindowBounds: ScreenRect,
  displayBounds: ScreenRect,
): ScreenRect {
  return clampCaptureRect(
    {
      x: overlayWindowBounds.x + localRect.x,
      y: overlayWindowBounds.y + localRect.y,
      width: localRect.width,
      height: localRect.height,
    },
    displayBounds,
  )
}

/** Convert a global macOS screen rect into overlay-local CSS coordinates. */
export function globalToLocalRect(globalRect: ScreenRect, overlayWindowBounds: ScreenRect): ScreenRect {
  return {
    x: Math.round(globalRect.x - overlayWindowBounds.x),
    y: Math.round(globalRect.y - overlayWindowBounds.y),
    width: Math.round(globalRect.width),
    height: Math.round(globalRect.height),
  }
}

/** Build `/usr/sbin/screencapture` CLI arguments for macOS hardware-accelerated video capture. */
export function buildMacScreencaptureArgs(opts: {
  mode: ScreenRecorderMode
  globalRect: ScreenRect
  displayBounds: ScreenRect
  includeMic: boolean
  showClicks: boolean
  outputPath: string
}): string[] {
  const targetRect =
    opts.mode === "fullscreen"
      ? clampCaptureRect(opts.displayBounds, opts.displayBounds, 16)
      : clampCaptureRect(opts.globalRect, opts.displayBounds, 64)

  const args: string[] = [
    "-v",
    "-x",
    `-R${targetRect.x},${targetRect.y},${targetRect.width},${targetRect.height}`,
  ]
  if (opts.includeMic) args.push("-g")
  if (opts.showClicks) args.push("-k")
  args.push(opts.outputPath)
  return args
}

export type RemuxMode = "copy" | "videotoolbox" | "libx264"

/** Build ffmpeg args to convert macOS `.mov` into a faststart-ready `.mp4`. */
export function buildRemuxMp4Args(inputMov: string, outputMp4: string, mode: RemuxMode): string[] {
  const common = ["-y", "-nostdin", "-hide_banner", "-v", "error", "-i", inputMov, "-map", "0:v:0", "-map", "0:a?"]
  if (mode === "copy") {
    return [...common, "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", outputMp4]
  }
  if (mode === "videotoolbox") {
    return [
      ...common,
      "-vf",
      "scale=trunc(iw/2)*2:trunc(ih/2)*2",
      "-c:v",
      "h264_videotoolbox",
      "-profile:v",
      "high",
      "-q:v",
      "72",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-movflags",
      "+faststart",
      outputMp4,
    ]
  }
  return [
    ...common,
    "-vf",
    "scale=trunc(iw/2)*2:trunc(ih/2)*2",
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "18",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-movflags",
    "+faststart",
    outputMp4,
  ]
}

export function formatRecordingBasename(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0")
  const yyyy = now.getFullYear()
  const mm = pad(now.getMonth() + 1)
  const dd = pad(now.getDate())
  const hh = pad(now.getHours())
  const mi = pad(now.getMinutes())
  const ss = pad(now.getSeconds())
  return `Rookie-${yyyy}${mm}${dd}-${hh}${mi}${ss}`
}

export function formatElapsedClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0))
  const hours = Math.floor(safe / 3600)
  const minutes = Math.floor((safe % 3600) / 60)
  const seconds = safe % 60
  const pad = (n: number) => String(n).padStart(2, "0")
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`
}

export function sanitizeScreenRect(raw: unknown): ScreenRect | null {
  if (!raw || typeof raw !== "object") return null
  const r = raw as Record<string, unknown>
  if (
    typeof r.x !== "number" ||
    typeof r.y !== "number" ||
    typeof r.width !== "number" ||
    typeof r.height !== "number"
  ) {
    return null
  }
  if (![r.x, r.y, r.width, r.height].every(Number.isFinite)) return null
  if (r.width < 16 || r.height < 16) return null
  return {
    x: Math.round(r.x),
    y: Math.round(r.y),
    width: Math.round(r.width),
    height: Math.round(r.height),
  }
}

export function sanitizeRecorderPrefs(raw: unknown): ScreenRecorderPrefs {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_RECORDER_PREFS }
  const obj = raw as Record<string, unknown>
  const mode: ScreenRecorderMode = obj.mode === "fullscreen" ? "fullscreen" : "region"
  const countdownSeconds: ScreenRecorderCountdownSeconds =
    obj.countdownSeconds === 0 || obj.countdownSeconds === 3 || obj.countdownSeconds === 5
      ? obj.countdownSeconds
      : DEFAULT_RECORDER_PREFS.countdownSeconds
  return {
    mode,
    countdownSeconds,
    includeMic: typeof obj.includeMic === "boolean" ? obj.includeMic : DEFAULT_RECORDER_PREFS.includeMic,
    showClicks: typeof obj.showClicks === "boolean" ? obj.showClicks : DEFAULT_RECORDER_PREFS.showClicks,
    revealAfterStop:
      typeof obj.revealAfterStop === "boolean" ? obj.revealAfterStop : DEFAULT_RECORDER_PREFS.revealAfterStop,
    lastRect: sanitizeScreenRect(obj.lastRect),
  }
}

export function sanitizeStartRequest(raw: unknown): ScreenRecorderStartRequest {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {}
  const prefs = sanitizeRecorderPrefs(obj)
  return {
    mode: prefs.mode,
    localRect: sanitizeScreenRect(obj.localRect),
    countdownSeconds: prefs.countdownSeconds,
    includeMic: prefs.includeMic,
    showClicks: prefs.showClicks,
    revealAfterStop: prefs.revealAfterStop,
  }
}
