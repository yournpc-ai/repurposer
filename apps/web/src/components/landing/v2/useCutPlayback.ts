import { useMotionValue } from "motion/react"
import { useEffect, useRef, useState } from "react"

export type Version = "v1" | "v2"
export type Phase = "opening" | "note" | "result"

export const DURATION = 6
export const NOTE_TIME = 4.9
export const COMPARE_TIME = 5.3
const LAST_FRAME = DURATION - 1 / 30
const REVIEW_START = 4.25

type Cue = {
  version: Version
  from: number
  until?: number
  compare?: boolean
}

const automatic: Record<Phase, Cue> = {
  opening: { version: "v1", from: 4.05, until: NOTE_TIME },
  note: { version: "v1", from: NOTE_TIME },
  result: { version: "v1", from: 4.65, until: 5.8, compare: true },
}
const still: Cue = { version: "v2", from: COMPARE_TIME }

// Both cuts share one file, back-to-back, so a version change never replaces
// the video element or has to wait for a different source to load.
export function useCutPlayback(phase: Phase, visible: boolean, reduce: boolean) {
  const player = useRef<HTMLVideoElement>(null)
  const time = useMotionValue(reduce ? COMPARE_TIME : NOTE_TIME)
  const passedOpening = useRef(false)
  const [ending, setEnding] = useState(automatic.result)
  const [manual, setManual] = useState<Cue | null>(null)
  const [muted, setMuted] = useState(true)
  const [playing, setPlaying] = useState(false)
  const [hidden, setHidden] = useState(false)
  const scrollCue = phase === "result" ? ending : automatic[phase]
  const cue = manual ?? (reduce ? still : scrollCue)
  const { version } = cue

  useEffect(() => {
    const sync = () => setHidden(document.hidden)
    sync()
    document.addEventListener("visibilitychange", sync)
    return () => document.removeEventListener("visibilitychange", sync)
  }, [])

  useEffect(() => {
    if (!visible) setManual(null)
    if (!visible || hidden) setMuted(true)
  }, [visible, hidden])

  useEffect(() => {
    // Scrolling back removes the selection without replaying the opening forward.
    if (!visible) passedOpening.current = false
    else if (phase !== "opening") passedOpening.current = true
    if (phase !== "result") setEnding(automatic.result)
    else if (!visible) setEnding(still)
  }, [visible, phase])

  useEffect(() => {
    if (!player.current || !visible || hidden) return
    const video = player.current
    const advance = manual ? setManual : setEnding
    const holdOpening = cue === automatic.opening && passedOpening.current
    const end = cue.until ?? cue.from
    const offset = cue.version === "v2" ? DURATION : 0
    let raf = 0
    let cancelled = false

    function seek(seconds: number) {
      video.currentTime = offset + seconds
      time.set(seconds)
    }

    function tick() {
      if (cancelled) return
      const elapsed = video.currentTime - offset
      if (elapsed >= end || video.ended) {
        video.pause()
        if (cue.compare && cue.version === "v1") {
          advance({ ...cue, version: "v2", until: manual ? end : COMPARE_TIME })
        } else if (cue.compare) {
          advance(still)
        } else {
          seek(end)
        }
        return
      }
      time.set(Math.max(0, elapsed))
      raf = requestAnimationFrame(tick)
    }

    function start() {
      seek(holdOpening ? NOTE_TIME : cue.from)
      if (holdOpening || cue.until === undefined) return
      void video.play().then(() => {
        if (!cancelled) raf = requestAnimationFrame(tick)
      }).catch(() => {
        if (!cancelled) {
          if (cue.compare) advance(still)
          else seek(end)
          setPlaying(false)
        }
      })
    }

    if (video.readyState >= 1) start()
    else video.addEventListener("loadedmetadata", start, { once: true })
    return () => {
      cancelled = true
      video.removeEventListener("loadedmetadata", start)
      cancelAnimationFrame(raf)
      video.pause()
    }
  }, [cue, manual, visible, hidden, time])

  return {
    player, time, version, muted, playing, setPlaying,
    comparing: !!cue.compare,
    manual: manual !== null || reduce,
    toggleMute: () => setMuted(value => !value),
    choose: (next: Version) => setManual({
      version: next,
      from: manual && !cue.compare ? Math.min(time.get(), LAST_FRAME) : COMPARE_TIME,
    }),
    seek: (from: number) => setManual({ version, from: Math.min(from, LAST_FRAME) }),
    compare: () => setManual({ version: "v1", from: REVIEW_START, until: 5.9, compare: true }),
    togglePlay: () => {
      if (playing) setManual({ version, from: Math.min(time.get(), LAST_FRAME) })
      else setManual({
        version,
        from: !manual || time.get() === COMPARE_TIME || time.get() >= LAST_FRAME - .01 ? 0 : time.get(),
        until: LAST_FRAME,
      })
    },
  }
}
