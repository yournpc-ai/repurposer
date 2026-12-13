import { motion, useInView, useMotionValueEvent, useScroll, useTransform } from "motion/react"
import { useRef, useState } from "react"

import { LogoMark } from "@/components/LogoMark"
import { Film, Pause, Play, RotateCcw, Scan, Volume2, VolumeX } from "@/components/ui/icons"
import { SegmentedControl } from "@/components/ui/segmented-control-clean"
import { useReducedMotion } from "../motion"
import { AtmosphereBackdrop } from "./AtmosphereBackdrop"
import { useLandingV2Copy } from "./copy"
import { EditorialHeading } from "./EditorialHeading"
import envelope from "./echo.json"
import { ScrollReveal } from "./ScrollReveal"
import { DURATION, useCutPlayback, type Phase, type Version } from "./useCutPlayback"

const versions: { value: Version }[] = [{ value: "v1" }, { value: "v2" }]
const score = envelope.map((peak, i) => `M${i * 3 + 1} ${21 - peak}v${peak * 2}`).join(" ")
const formatTime = (seconds: number) => `00:0${seconds.toFixed(1)}`

// Only frames 150–164 differ. The music strip and the playhead share a fixed six-second scale.
function CutTimeline({ playback, label, highlight }: {
  playback: ReturnType<typeof useCutPlayback>
  label: string
  highlight: boolean
}) {
  const { time, version, seek } = playback
  const input = useRef<HTMLInputElement>(null)
  const left = useTransform(time, value => `${value / DURATION * 100}%`)
  useMotionValueEvent(time, "change", value => {
    if (input.current) {
      input.current.value = String(value)
      input.current.setAttribute("aria-valuetext", formatTime(value))
    }
  })

  return (
    <div className="lv2-cut-timeline" data-highlight={highlight}>
      <div aria-hidden="true" className="lv2-cut-strip">
        {["macro", "overhead", "fall", "title"].map(shot => (
          <span key={shot} style={{ backgroundImage: `url(/landing/review/${shot}.jpg)` }} />
        ))}
      </div>
      <div className="lv2-cut-change" aria-hidden="true" />
      <svg className="lv2-cut-score" viewBox="0 0 300 42" preserveAspectRatio="none" aria-hidden="true">
        <path d={score} stroke="currentColor" strokeWidth="2" />
      </svg>
      <motion.div aria-hidden="true" className="lv2-cut-cursor" style={{ left }} />
      <input ref={input} type="range" min={0} max={DURATION} step="any"
        aria-label={label + " · " + version} defaultValue={time.get()}
        onChange={event => seek(event.currentTarget.valueAsNumber)}
        className="absolute inset-0 size-full cursor-ew-resize opacity-0" />
    </div>
  )
}

export function PrecisionEditing() {
  const { copy: { workflow: copy } } = useLandingV2Copy()
  const reduce = useReducedMotion()
  const track = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const visible = useInView(stage, { margin: "-52px 0px -100px 0px" })
  // Leave the opening shot intact when arriving via the chapter link.
  const { scrollYProgress } = useScroll({ target: track, offset: ["start 180px", "end end"] })
  const phase = useTransform(scrollYProgress, (p): Phase => p < .16 ? "opening" : p < .62 ? "note" : "result")
  const [step, setStep] = useState(phase.get())
  useMotionValueEvent(phase, "change", setStep)
  const playback = useCutPlayback(step, visible, reduce)
  const { manual, version, muted, playing, comparing } = playback
  const result = manual || step === "result"
  const timecode = useTransform(playback.time, formatTime)
  const draw = useTransform(scrollYProgress, [.16, .33], ["0%", "100%"])
  const boxOpacity = useTransform(scrollYProgress, [.16, .19, .54, .62], [0, 1, 1, 0])
  const windowX = useTransform(scrollYProgress, [.24, .48], ["24%", "0%"])
  const noteY = useTransform(scrollYProgress, [.33, .49], [16, 0])
  const noteOpacity = useTransform(scrollYProgress, [.33, .49], [0, 1])

  return (
    <section id="workflow" aria-labelledby="lv2-edit-title" className="lv2-chapter">
      <div className="lv2-chapter-body">
        <EditorialHeading id="lv2-edit-title" titleLead={copy.titleLead} titleMuted={copy.titleMuted} />
        <div ref={track} className="mt-[var(--lv2-heading-gap)]">
          <div ref={stage} className="lv2-cut-stage" data-manual={manual}>
            <AtmosphereBackdrop variant="aperture" className="absolute inset-0 -z-10" />
            <motion.div className="lv2-cut-player" data-version={version} style={{ x: manual ? "0%" : windowX }}>
              <div className="flex items-center justify-between gap-2 px-3 py-2 text-xs sm:px-4 sm:py-2.5 sm:text-sm">
                <span className="flex items-center gap-2 font-medium">
                  <Film className="hidden size-4 min-[375px]:block" />{copy.previewLabel}
                  <span className="text-[10px] font-normal text-[var(--lv2-muted)] sm:text-xs">· {copy.preview}</span>
                </span>
                <SegmentedControl<Version> size="sm" variant="tray" aria-label={copy.versionLabel}
                  options={versions} value={version} onChange={playback.choose} />
              </div>
              <div className="mx-2.5 sm:mx-3">
                <div className="relative aspect-video overflow-hidden rounded-md bg-black">
                  <video ref={playback.player} className="absolute inset-0 size-full"
                    src="/landing/review/echo.mp4" poster={`/landing/review/${reduce ? "after" : "before"}.jpg`}
                    aria-label={copy.previewLabel + " · " + version} playsInline muted={muted}
                    preload={visible ? "auto" : "none"}
                    onPlay={() => playback.setPlaying(true)} onPause={() => playback.setPlaying(false)} />
                  <motion.div aria-hidden="true" className="lv2-cut-selection" style={{ opacity: manual ? 0 : boxOpacity }}>
                    <motion.div style={{ width: draw }} className="relative h-full border border-white bg-white/10">
                      <span className="absolute -top-1 -left-1 size-2 rounded-xs bg-white" />
                      <span className="absolute -right-1 -bottom-1 size-2 rounded-xs bg-white" />
                      <svg viewBox="0 0 24 24" className="absolute top-full left-full w-4 drop-shadow-md sm:w-5" fill="white" stroke="black">
                        <path d="M2 2 21 11 13 13 10 21Z" />
                      </svg>
                    </motion.div>
                  </motion.div>
                </div>
                <div className="lv2-cut-controls">
                  <button type="button" aria-label={playing ? copy.pause : copy.play} onClick={playback.togglePlay}>
                    {playing ? <Pause /> : <Play />}
                  </button>
                  <motion.span>{timecode}</motion.span>
                  <span className="text-[var(--lv2-muted)]">/ 00:06.0</span>
                  <button type="button" aria-label={muted ? copy.unmute : copy.mute} onClick={playback.toggleMute}>
                    {muted ? <VolumeX /> : <Volume2 />}
                  </button>
                  <button type="button" className="ml-auto font-sans font-medium" aria-pressed={comparing} onClick={playback.compare}>
                    <RotateCcw />{copy.compare}
                  </button>
                </div>
                <CutTimeline playback={playback} label={copy.timeline} highlight={result} />
              </div>
            </motion.div>

            <motion.div className="lv2-cut-note" style={{ opacity: manual ? 1 : noteOpacity, y: manual ? 0 : noteY }}>
              <div className="flex items-center gap-2 border-b border-[var(--lv2-card-border)] px-4 py-3 text-xs">
                <Scan className="size-4" />{copy.note}
                <span className="ml-auto font-mono text-[var(--lv2-muted)]">00:04.9</span>
              </div>
              <div className="space-y-3 p-3 text-[13px] leading-relaxed lg:space-y-4 lg:p-5 lg:text-sm">
                <p className="ml-auto w-fit max-w-[94%] rounded-2xl rounded-tr-sm bg-[var(--lv2-wash)] px-3.5 py-2.5">{copy.request}</p>
                <div className="flex items-start gap-2.5">
                  <LogoMark className="mt-0.5 size-5 shrink-0" />
                  <div className="grid flex-1">
                    {!result && <span className="col-start-1 row-start-1 text-[var(--lv2-muted)]">•••</span>}
                    <div aria-hidden={!result} className="col-start-1 row-start-1 motion-safe:transition-opacity motion-safe:duration-300 aria-hidden:opacity-0">
                      <p>{copy.reply}</p>
                      <span className="mt-2 inline-flex items-center gap-1.5 font-mono text-xs text-emerald-700 dark:text-emerald-400">
                        <span className="size-1.5 rounded-full bg-emerald-500" />v2 · +0.5 s
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </motion.div>
          </div>
          <div aria-hidden="true" className="motion-safe:h-[max(640px,88svh)]" />
        </div>
        <div className="mt-7 grid gap-6 md:grid-cols-3 md:gap-10">
          {copy.details.map((detail, i) => (
            <ScrollReveal key={detail.title} column={i}>
              <h3 className="mb-2 lv2-feature-title">{detail.title}</h3>
              <p className="lv2-chapter-description text-pretty">{detail.description}</p>
            </ScrollReveal>
          ))}
        </div>
      </div>
    </section>
  )
}
