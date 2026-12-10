import { useCallback, useRef } from "react"

/** Observe the actual video so clipped marquee copies and hidden layouts stay idle. */
export function usePreviewVideo(enabled: boolean) {
  const element = useRef<HTMLVideoElement | null>(null)
  const ref = useCallback((video: HTMLVideoElement | null) => {
    element.current = video
    if (!video || !enabled || typeof IntersectionObserver === "undefined") return

    let visible = false
    const sync = () => {
      if (visible && !document.hidden) {
        void video.play().catch(() => undefined)
      } else {
        video.pause()
      }
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting
      sync()
    })
    observer.observe(video)
    document.addEventListener("visibilitychange", sync)
    return () => {
      observer.disconnect()
      document.removeEventListener("visibilitychange", sync)
      element.current = null
      video.pause()
    }
  }, [enabled])

  return { ref, element }
}
