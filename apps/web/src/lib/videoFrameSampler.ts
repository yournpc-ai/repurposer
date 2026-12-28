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

const MAX_SCENE_THUMBS = 14
const FILMSTRIP_FRAME_COUNT = 24
const MAX_SCRUB_CACHE = 72
const SCRUB_QUANTUM_S = 0.25

function canSampleVideoFrames(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") return false
  // Skip in jsdom where canvas 2d / media decoding are not implemented.
  if (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent)) return false
  return true
}

function captureVideoFrame(
  video: HTMLVideoElement,
  targetWidth: number,
  quality = 0.72,
): string | null {
  if (!video.videoWidth || !video.videoHeight) return null
  try {
    const scale = targetWidth / video.videoWidth
    const w = Math.max(32, Math.round(video.videoWidth * scale))
    const h = Math.max(32, Math.round(video.videoHeight * scale))
    const canvas = document.createElement("canvas")
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext("2d")
    if (!ctx) return null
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

      const targetWidth = video.videoWidth >= video.videoHeight ? 136 : 80

      // Build continuous evenly-spaced sample points across the entire film so wide scenes show true multi-frame progression.
      const frameCount = Math.min(FILMSTRIP_FRAME_COUNT, Math.max(12, Math.round(totalDuration / 1.35)))
      const samplePoints: Array<{ time: number; sceneId?: string }> = []
      for (let i = 0; i < frameCount; i++) {
        const ratio = (i + 0.5) / frameCount
        const t = Math.min(Math.max(0.18, totalDuration - 0.1), ratio * totalDuration)
        const scene = targetScenes.find((s) => t >= s.start && t <= s.end)
        samplePoints.push({ time: t, sceneId: scene?.sceneId })
      }
      // Guarantee every scene gets at least one representative mid-body frame (avoiding dark fade-in edge frames).
      for (const scene of targetScenes) {
        if (!samplePoints.some((p) => p.sceneId === scene.sceneId)) {
          const span = Math.max(0, scene.end - scene.start)
          const t = Math.min(
            Math.max(0, totalDuration - 0.1),
            scene.start + Math.min(1.2, Math.max(0.24, span * 0.45)),
          )
          samplePoints.push({ time: t, sceneId: scene.sceneId })
        }
      }
      samplePoints.sort((a, b) => a.time - b.time)

      const collectedStrip: FilmstripFrame[] = []
      for (const pt of samplePoints) {
        if (abort.signal.aborted || scrubCorsBlockedRef.current) break
        video.currentTime = pt.time
        const seeked = await waitForEvent(video, "seeked", abort.signal, 1800)
        if (!seeked || abort.signal.aborted) continue
        const dataUrl = captureVideoFrame(video, targetWidth)
        if (!dataUrl) {
          scrubCorsBlockedRef.current = true
          break
        }
        const bucket = Math.round(pt.time / SCRUB_QUANTUM_S) * SCRUB_QUANTUM_S
        scrubCacheRef.current.set(bucket, dataUrl)
        collectedStrip.push({ time: pt.time, url: dataUrl })
        setStripFrames([...collectedStrip])
        if (pt.sceneId) {
          const sid = pt.sceneId
          setSceneThumbs((prev) => (prev[sid] ? prev : { ...prev, [sid]: dataUrl }))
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
  }, [enabled, videoUrl, sceneKey])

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
      const targetWidth = video.videoWidth >= video.videoHeight ? 184 : 108
      const dataUrl = captureVideoFrame(video, targetWidth, 0.76)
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
