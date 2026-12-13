import { useCallback, useRef } from "react"

/** Marquee copies use the video itself. A zoomed preview measures its fixed frame. */
export function usePreviewVideo(enabled: boolean, frameThreshold?: number, onBlocked?: () => void) {
  const element = useRef<HTMLVideoElement | null>(null)
  const ref = useCallback((video: HTMLVideoElement | null) => {
    element.current = video
    if (!video || !enabled || typeof IntersectionObserver === "undefined") return

    const threshold = frameThreshold ?? 0
    let visible = false
    const sync = () => {
      if (visible && !document.hidden) {
        void video.play().catch(error => {
          if (visible && error?.name === "NotAllowedError") onBlocked?.()
        })
      } else {
        video.pause()
      }
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting && (threshold === 0 || entry.intersectionRatio >= threshold)
      sync()
    }, { threshold })
    observer.observe(frameThreshold === undefined ? video : video.parentElement ?? video)
    document.addEventListener("visibilitychange", sync)
    return () => {
      visible = false
      observer.disconnect()
      document.removeEventListener("visibilitychange", sync)
      element.current = null
      video.pause()
    }
  }, [enabled, frameThreshold, onBlocked])

  return { ref, element }
}
