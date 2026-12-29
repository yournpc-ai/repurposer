import { useEffect, useMemo, useRef, useState } from "react"
import type { TimelineScene } from "./semanticTimeline"

/**
 * Lightweight, CORS-safe offscreen video frame sampler for cinema filmstrip thumbnails
 * and instant hover frame-scrub previews.
 *
 * - Runs on its own detached silent `<video>` element so it NEVER disturbs main playback.
 * - Fails silently to `null` / empty map under CORS restrictions or jsdom test environments.
 * - Uses quantized 0.25s LRU cache so scrubbing back and forth is 0ms instant.
 */

const MAX_SCENE_THUMBS = 20
const PASS1_FRAME_COUNT = 30
const PORTRAIT_DENSE_FRAMES = 84
const LANDSCAPE_DENSE_FRAMES = 108
const MAX_FILMSTRIP_FRAMES = 120
const MAX_SCRUB_CACHE = 128
const SCRUB_QUANTUM_S = 0.25
const DIFF_W = 48
const DIFF_H = 27
const PIXEL_DIFF_LUMA = 16
const LOCAL_CHANGE_RATIO = 0.018

/**
 * Fraction (0..1) of micro-pixels whose luminance changed significantly (>= 16/255).
 * Unlike whole-frame mean diff, this reliably detects crisp thin-line chart growth,
 * floating cards, and subtitles even on bright 85%-constant paper backgrounds.
 */
export function computeFrameVisualDelta(
  prev: Uint8ClampedArray | null,
  curr: Uint8ClampedArray,
): number {
  if (!prev || prev.length !== curr.length || curr.length === 0) return 1
  let changed = 0
  const count = curr.length / 4
  for (let i = 0; i < curr.length; i += 4) {
    const l1 = prev[i] * 0.299 + prev[i + 1] * 0.587 + prev[i + 2] * 0.114
    const l2 = curr[i] * 0.299 + curr[i + 1] * 0.587 + curr[i + 2] * 0.114
    if (Math.abs(l1 - l2) >= PIXEL_DIFF_LUMA) changed++
  }
  return changed / count
}

function sampleMicroFrame(
  video: HTMLVideoElement,
  ctx: CanvasRenderingContext2D | null,
): Uint8ClampedArray | null {
  if (!ctx || !video.videoWidth || !video.videoHeight) return null
  try {
    ctx.drawImage(video, 0, 0, DIFF_W, DIFF_H)
    return ctx.getImageData(0, 0, DIFF_W, DIFF_H).data
  } catch {
    return null
  }
}

/**
 * Extract center-cropped (skip top/bottom 12% to ignore letterbox & subtitles)
 * MovieBarcode `#RRGGBB`, perceived luma (0..1), and warm-cool warmth (-1..+1)
 * directly from the already-sampled 48x27 micro-frame with zero extra video decoding.
 */
function computeMicroFrameColorTelemetry(pixels: Uint8ClampedArray): {
  barcodeHex: string
  luma: number
  warmth: number
} {
  const yStart = Math.floor(DIFF_H * 0.12)
  const yEnd = Math.max(yStart + 1, Math.ceil(DIFF_H * 0.88))
  let rSum = 0
  let gSum = 0
  let bSum = 0
  let count = 0
  for (let y = yStart; y < yEnd; y++) {
    const rowOffset = y * DIFF_W * 4
    for (let x = 0; x < DIFF_W; x++) {
      const idx = rowOffset + x * 4
      rSum += pixels[idx]
      gSum += pixels[idx + 1]
      bSum += pixels[idx + 2]
      count++
    }
  }
  if (count === 0) {
    return { barcodeHex: "#808080", luma: 0.5, warmth: 0 }
  }
  const r = Math.min(255, Math.max(0, Math.round(rSum / count)))
  const g = Math.min(255, Math.max(0, Math.round(gSum / count)))
  const b = Math.min(255, Math.max(0, Math.round(bSum / count)))
  const barcodeHex = `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`
  const luma = Math.min(1, Math.max(0, (r * 0.299 + g * 0.587 + b * 0.114) / 255))
  const warmth = Math.min(1, Math.max(-1, ((r - b) + (g - b) * 0.18) / 140))
  return { barcodeHex, luma, warmth }
}

function canSampleVideoFrames(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") return false
  // Skip in jsdom where canvas 2d / media decoding are not implemented.
  if (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent)) return false
  return true
}

function captureVideoFrame(
  video: HTMLVideoElement,
  targetWidth: number,
  quality = 0.84,
): string | null {
  if (!video.videoWidth || !video.videoHeight) return null
  try {
    const scale = Math.min(1, targetWidth / video.videoWidth)
    const w = Math.max(64, Math.round(video.videoWidth * scale))
    const h = Math.max(64, Math.round(video.videoHeight * scale))
    const canvas = document.createElement("canvas")
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext("2d")
    if (!ctx) return null
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = "high"
    ctx.drawImage(video, 0, 0, w, h)
    const url = canvas.toDataURL("image/jpeg", quality)
    return url && url.startsWith("data:image/") ? url : null
  } catch {
    // Tainted canvas (missing CORS header) — abort cleanly without noise.
    return null
  }
}

function waitForEvent(
  el: HTMLVideoElement,
  eventName: string,
  signal: AbortSignal,
  timeoutMs = 2400,
): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(false)
      return
    }
    let settled = false
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      el.removeEventListener(eventName, onOk)
      el.removeEventListener("error", onErr)
      signal.removeEventListener("abort", onAbort)
      resolve(ok)
    }
    const onOk = () => finish(true)
    const onErr = () => finish(false)
    const onAbort = () => finish(false)
    const timer = window.setTimeout(() => finish(false), timeoutMs)
    el.addEventListener(eventName, onOk, { once: true })
    el.addEventListener("error", onErr, { once: true })
    signal.addEventListener("abort", onAbort, { once: true })
  })
}

export interface FilmstripFrame {
  time: number
  url: string
  /** Normalized visual change delta (0..1) relative to the preceding sampled frame. */
  delta?: number
  /** Center-cropped representative frame color (`#RRGGBB`) for real MovieBarcode rendering. */
  barcodeHex?: string
  /** Normalized perceived luminance (0..1) of the center-cropped frame. */
  luma?: number
  /** Warm-cool color bias (-1 cool steel blue .. +1 warm amber/gold). */
  warmth?: number
}

export interface VideoFilmstripHandle {
  /** Sampled JPEG data URLs keyed by `scene.sceneId`. */
  sceneThumbs: Readonly<Record<string, string>>
  /** Continuous evenly-spaced filmstrip frames across the entire cut for V1 celluloid strip. */
  stripFrames: readonly FilmstripFrame[]
  /** Lookup cached/nearest frame thumbnail for any hovered timestamp immediately. */
  getNearestThumb: (seconds: number) => string | null
  /** Live decoded thumbnail at the currently hovered timestamp (throttled + LRU cached). */
  requestHoverFrame: (seconds: number | null) => void
  hoverThumb: string | null
}

export function useVideoFilmstrip(
  videoUrl: string | null | undefined,
  scenes: TimelineScene[],
  enabled: boolean,
  changeAnchorTimes?: readonly number[],
): VideoFilmstripHandle {
  const [sceneThumbs, setSceneThumbs] = useState<Record<string, string>>({})
  const [stripFrames, setStripFrames] = useState<FilmstripFrame[]>([])
  const [hoverThumb, setHoverThumb] = useState<string | null>(null)

  const sceneKey = useMemo(
    () =>
      scenes
        .slice(0, MAX_SCENE_THUMBS)
        .map((s) => `${s.sceneId}:${s.start.toFixed(2)}:${s.end.toFixed(2)}`)
        .join("|"),
    [scenes],
  )
  const anchorKey = useMemo(
    () => (changeAnchorTimes ?? []).slice(0, 48).map((t) => t.toFixed(2)).join(","),
    [changeAnchorTimes],
  )

  const scrubCacheRef = useRef<Map<number, string>>(new Map())
  const scrubVideoRef = useRef<HTMLVideoElement | null>(null)
  const scrubReadyRef = useRef(false)
  const scrubCorsBlockedRef = useRef(false)
  const scrubPendingRef = useRef<number | null>(null)
  const scrubBusyRef = useRef(false)
  const scrubTimerRef = useRef<number | null>(null)
  const activeUrlRef = useRef<string | null>(null)

  // Reset caches when video source changes.
  useEffect(() => {
    setSceneThumbs({})
    setStripFrames([])
    setHoverThumb(null)
    scrubCacheRef.current.clear()
    scrubReadyRef.current = false
    scrubCorsBlockedRef.current = false
    scrubPendingRef.current = null
    scrubBusyRef.current = false
    activeUrlRef.current = videoUrl ?? null
  }, [videoUrl])

  // Extract representative filmstrip frames for each scene asynchronously on a detached video.
  useEffect(() => {
    if (!enabled || !videoUrl || !canSampleVideoFrames()) return
    const abort = new AbortController()
    const video = document.createElement("video")
    video.crossOrigin = "anonymous"
    video.muted = true
    video.playsInline = true
    video.preload = "auto"
    video.src = videoUrl
    scrubVideoRef.current = video

    const run = async () => {
      const loaded = await waitForEvent(video, "loadeddata", abort.signal, 4000)
      if (!loaded || abort.signal.aborted) return
      scrubReadyRef.current = true

      const targetScenes = scenes.slice(0, MAX_SCENE_THUMBS)
      const totalDuration =
        Number.isFinite(video.duration) && video.duration > 0
          ? video.duration
          : targetScenes.at(-1)?.end ?? 0
      if (totalDuration <= 0) return

      const isPortraitVideo = video.videoHeight > video.videoWidth
      const targetWidth = isPortraitVideo ? 128 : 160
      const diffCanvas = document.createElement("canvas")
      diffCanvas.width = DIFF_W
      diffCanvas.height = DIFF_H
      const diffCtx = diffCanvas.getContext("2d", { willReadFrequently: true })

      const clampTime = (t: number) =>
        Math.min(Math.max(0.12, totalDuration - 0.08), Math.max(0.12, t))
      const sceneFor = (t: number) =>
        targetScenes.find((s) => t >= s.start - 0.02 && t <= s.end + 0.02)

      // Pass 1 (instant baseline): fast 18-frame skeleton + scene entrances so strip paints immediately.
      const pass1Candidates: number[] = []
      for (let i = 0; i < PASS1_FRAME_COUNT; i++) {
        pass1Candidates.push(clampTime(((i + 0.5) / PASS1_FRAME_COUNT) * totalDuration))
      }
      for (const scene of targetScenes) {
        const span = Math.max(0, scene.end - scene.start)
        pass1Candidates.push(clampTime(scene.start + Math.min(0.6, Math.max(0.15, span * 0.15))))
      }
      pass1Candidates.sort((a, b) => a - b)
      const pass1Times: number[] = []
      for (const t of pass1Candidates) {
        if (!pass1Times.length || t - pass1Times[pass1Times.length - 1] >= 0.45) {
          pass1Times.push(t)
        }
      }

      const byTime = new Map<number, FilmstripFrame>()
      const publishStrip = () => {
        const sorted = Array.from(byTime.values()).sort((a, b) => a.time - b.time)
        setStripFrames(sorted)
      }

      let prevMicro: Uint8ClampedArray | null = null
      for (const t of pass1Times.slice(0, 34)) {
        if (abort.signal.aborted || scrubCorsBlockedRef.current) break
        video.currentTime = t
        const seeked = await waitForEvent(video, "seeked", abort.signal, 1600)
        if (!seeked || abort.signal.aborted) continue
        const dataUrl = captureVideoFrame(video, targetWidth, 0.74)
        if (!dataUrl) {
          scrubCorsBlockedRef.current = true
          break
        }
        const micro = sampleMicroFrame(video, diffCtx)
        const delta = micro ? computeFrameVisualDelta(prevMicro, micro) : 0.5
        const color = micro ? computeMicroFrameColorTelemetry(micro) : null
        if (micro) prevMicro = micro
        const bucket = Math.round(t / SCRUB_QUANTUM_S) * SCRUB_QUANTUM_S
        scrubCacheRef.current.set(bucket, dataUrl)
        byTime.set(Math.round(t * 100), {
          time: t,
          url: dataUrl,
          delta,
          ...(color ?? {}),
        })
        publishStrip()
        const sc = sceneFor(t)
        if (sc) {
          const sid = sc.sceneId
          setSceneThumbs((prev) => (prev[sid] ? prev : { ...prev, [sid]: dataUrl }))
        }
      }

      // Pass 2 (background dense fill + local visual-change capture):
      // Fill up to 44 portrait / 28 landscape aspect-accurate slots so every scene reads as a continuous
      // celluloid filmstrip, plus keep any intermediate frame where local pixel change exceeds 1.8%.
      if (!abort.signal.aborted && !scrubCorsBlockedRef.current && byTime.size < MAX_FILMSTRIP_FRAMES) {
        const denseTarget = isPortraitVideo ? PORTRAIT_DENSE_FRAMES : LANDSCAPE_DENSE_FRAMES
        const denseCandidates: number[] = []
        for (let i = 0; i < denseTarget; i++) {
          denseCandidates.push(clampTime(((i + 0.5) / denseTarget) * totalDuration))
        }
        for (const t of changeAnchorTimes ?? []) {
          if (Number.isFinite(t) && t >= 0 && t <= totalDuration) {
            denseCandidates.push(clampTime(t))
          }
        }
        denseCandidates.sort((a, b) => a - b)

        const minGapS = Math.max(0.12, (totalDuration / denseTarget) * 0.45)
        let scanPrev: Uint8ClampedArray | null = null
        let batchPending = 0
        for (const ct of denseCandidates) {
          if (abort.signal.aborted || scrubCorsBlockedRef.current || byTime.size >= MAX_FILMSTRIP_FRAMES) break
          const alreadyNear = Array.from(byTime.values()).some((f) => Math.abs(f.time - ct) < minGapS)
          if (alreadyNear) continue
          video.currentTime = ct
          const seeked = await waitForEvent(video, "seeked", abort.signal, 1400)
          if (!seeked || abort.signal.aborted) continue
          const micro = sampleMicroFrame(video, diffCtx)
          if (!micro) {
            scrubCorsBlockedRef.current = true
            break
          }
          const delta = computeFrameVisualDelta(scanPrev, micro)
          const color = computeMicroFrameColorTelemetry(micro)
          scanPrev = micro
          const dataUrl = captureVideoFrame(video, targetWidth, 0.72)
          if (!dataUrl) {
            scrubCorsBlockedRef.current = true
            break
          }
          const bucket = Math.round(ct / SCRUB_QUANTUM_S) * SCRUB_QUANTUM_S
          scrubCacheRef.current.set(bucket, dataUrl)
          byTime.set(Math.round(ct * 100), {
            time: ct,
            url: dataUrl,
            delta: Math.max(delta, LOCAL_CHANGE_RATIO),
            ...color,
          })
          batchPending++
          if (batchPending >= 6) {
            batchPending = 0
            publishStrip()
          }
        }
        if (batchPending > 0 && !abort.signal.aborted) {
          publishStrip()
        }
      }
    }

    void run()
    return () => {
      abort.abort()
      if (scrubTimerRef.current !== null) {
        window.clearTimeout(scrubTimerRef.current)
        scrubTimerRef.current = null
      }
      if (scrubVideoRef.current === video) {
        scrubVideoRef.current = null
        scrubReadyRef.current = false
      }
      video.pause()
      video.removeAttribute("src")
      video.load()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, videoUrl, sceneKey, anchorKey])

  const getNearestThumb = (seconds: number): string | null => {
    const bucket = Math.round(seconds / SCRUB_QUANTUM_S) * SCRUB_QUANTUM_S
    const exact = scrubCacheRef.current.get(bucket)
    if (exact) return exact
    const scene = scenes.find((s) => seconds >= s.start && seconds <= s.end)
    if (scene && sceneThumbs[scene.sceneId]) return sceneThumbs[scene.sceneId]
    // Nearest cached bucket within 3s
    let best: string | null = null
    let bestDist = 3.0
    for (const [t, url] of scrubCacheRef.current.entries()) {
      const dist = Math.abs(t - seconds)
      if (dist < bestDist) {
        bestDist = dist
        best = url
      }
    }
    return best
  }

  const decodeBucket = (bucket: number) => {
    const video = scrubVideoRef.current
    if (
      !video ||
      !scrubReadyRef.current ||
      scrubCorsBlockedRef.current ||
      !canSampleVideoFrames()
    ) {
      return
    }
    if (scrubBusyRef.current) {
      scrubPendingRef.current = bucket
      return
    }
    const cached = scrubCacheRef.current.get(bucket)
    if (cached) {
      setHoverThumb(cached)
      return
    }
    scrubBusyRef.current = true
    const clamped = Math.max(0, Math.min(Math.max(0, (video.duration || bucket) - 0.05), bucket))
    const urlAtStart = activeUrlRef.current
    const onSeeked = () => {
      scrubBusyRef.current = false
      if (activeUrlRef.current !== urlAtStart) return
      const targetWidth = video.videoWidth >= video.videoHeight ? 384 : 216
      const dataUrl = captureVideoFrame(video, targetWidth, 0.84)
      if (!dataUrl) {
        scrubCorsBlockedRef.current = true
      } else {
        if (scrubCacheRef.current.size >= MAX_SCRUB_CACHE) {
          const oldestKey = scrubCacheRef.current.keys().next().value
          if (oldestKey !== undefined) scrubCacheRef.current.delete(oldestKey)
        }
        scrubCacheRef.current.set(bucket, dataUrl)
        setHoverThumb(dataUrl)
      }
      const next = scrubPendingRef.current
      scrubPendingRef.current = null
      if (next !== null && next !== bucket) decodeBucket(next)
    }
    const onErr = () => {
      scrubBusyRef.current = false
      scrubPendingRef.current = null
    }
    video.addEventListener("seeked", onSeeked, { once: true })
    video.addEventListener("error", onErr, { once: true })
    video.currentTime = clamped
  }

  const requestHoverFrame = (seconds: number | null) => {
    if (scrubTimerRef.current !== null) {
      window.clearTimeout(scrubTimerRef.current)
      scrubTimerRef.current = null
    }
    if (seconds === null || !enabled || !videoUrl) {
      scrubPendingRef.current = null
      setHoverThumb(null)
      return
    }
    const bucket = Math.round(seconds / SCRUB_QUANTUM_S) * SCRUB_QUANTUM_S
    const instant = scrubCacheRef.current.get(bucket)
    if (instant) {
      setHoverThumb(instant)
      return
    }
    const nearest = getNearestThumb(seconds)
    if (nearest) setHoverThumb(nearest)
    scrubTimerRef.current = window.setTimeout(() => {
      scrubTimerRef.current = null
      decodeBucket(bucket)
    }, 65)
  }

  return {
    sceneThumbs,
    stripFrames,
    getNearestThumb,
    requestHoverFrame,
    hoverThumb,
  }
}
