import { motion, useMotionValueEvent, useScroll, useTransform } from "motion/react"
import { useRef, useState } from "react"

import { LogoMark } from "@/components/LogoMark"
import { Film, Scan } from "@/components/ui/icons"
import { SegmentedControl } from "@/components/ui/segmented-control-clean"
import { useReducedMotion } from "../motion"
import { AtmosphereBackdrop } from "./AtmosphereBackdrop"
import { useLandingV2Copy } from "./copy"
import { EditorialHeading } from "./EditorialHeading"
import { RackFocusReveal } from "./scroll-motion"

type Version = "v1" | "v2"
const versions: { value: Version }[] = [{ value: "v1" }, { value: "v2" }]

export function PrecisionEditing() {
  const { copy: { workflow: copy } } = useLandingV2Copy()
  const reduce = useReducedMotion()
  const track = useRef<HTMLDivElement>(null)
  const { scrollYProgress } = useScroll({
    target: track,
    offset: ["start 0.86", "end 0.93"],
  })
  const rise = useTransform(scrollYProgress, [0, 0.28], [56, 0])
  const windowOpacity = useTransform(scrollYProgress, [0, 0.24], [0, 1])
  // The moving type comes to rest at 00:08 before the selection starts.
  const forward = useTransform(scrollYProgress, [0.08, 0.38], ["-14%", "9%"])
  const backward = useTransform(scrollYProgress, [0.08, 0.38], ["14%", "-8%"])
  const playhead = useTransform(scrollYProgress, [0.08, 0.38], ["37.5%", "50%"])
  const timecode = useTransform(scrollYProgress, (p): string =>
    p < 0.23 ? "00:06" : p < 0.38 ? "00:07" : "00:08",
  )
  const draw = useTransform(scrollYProgress, [0.38, 0.52], ["0%", "100%"])
  const boxOpacity = useTransform(scrollYProgress, [0.38, 0.41, 0.7, 0.76], [0, 1, 1, 0])
  const chatY = useTransform(scrollYProgress, [0.5, 0.65], [64, 0])
  const chatOpacity = useTransform(scrollYProgress, [0.5, 0.64], [0, 1])
  const done = useTransform(scrollYProgress, (progress) => progress >= 0.73)
  const [complete, setComplete] = useState(done.get())
  const [selection, setSelection] = useState<Version | null>(null)
  useMotionValueEvent(done, "change", setComplete)

  // Keep manual comparisons local to this visit, then resume the scroll sequence.
  const finished = reduce || complete || selection !== null
  const version = selection ?? (finished ? "v2" : "v1")
  const manual = reduce || selection !== null

  return (
    <section id="workflow" aria-labelledby="lv2-edit-title" className="lv2-container scroll-mt-20 py-14 lg:py-[72px]">
      <div className="lv2-inner">
        <EditorialHeading id="lv2-edit-title" titleLead={copy.titleLead} titleMuted={copy.titleMuted} />
        <motion.div
          ref={track}
          className="mt-10 lg:mt-14"
          onViewportLeave={reduce ? undefined : () => setSelection(null)}
        >
          <div className="relative isolate overflow-hidden rounded-panel p-4 sm:p-8 md:p-[5%] motion-safe:sticky motion-safe:top-[max(64px,10svh)]">
            <AtmosphereBackdrop variant="aperture" className="absolute inset-0 -z-10" />
            <motion.div
              className="overflow-hidden rounded-xl bg-[var(--lv2-card-bg)] shadow-[var(--lv2-window-shadow)] md:w-[76%]"
              style={manual ? { y: 0, opacity: 1 } : { y: rise, opacity: windowOpacity }}
            >
              <div className="flex items-center justify-between gap-2 px-3 py-2.5 sm:px-5">
                <span className="flex min-w-0 items-center gap-2 text-xs font-medium sm:text-sm">
                  <Film className="size-4 shrink-0 text-muted-foreground" />
                  <span className="truncate">{copy.previewLabel}</span>
                </span>
                <SegmentedControl<Version>
                  size="sm"
                  variant="tray"
                  aria-label={copy.versionLabel}
                  options={versions}
                  value={version}
                  onChange={setSelection}
                />
              </div>
              <div className="mx-2 sm:mx-3">
                <div className="lv2-type-frame" data-version={version} role="img" aria-label={copy.previewLabel + " · " + version}>
                  {[-2, -1, 0, 1, 2].map((line) => line === 0 ? (
                    <div key={line} className="relative">
                      <div className="lv2-type-target">MAKE IT CUT</div>
                      <motion.div
                        className="pointer-events-none absolute -inset-x-[5%] -inset-y-[7%]"
                        style={{ opacity: manual ? 0 : boxOpacity }}
                      >
                        <motion.div style={{ width: draw }} className="relative h-full border border-white bg-white/10">
                          <span className="absolute -top-1 -left-1 size-2 rounded-xs bg-white" />
                          <span className="absolute -right-1 -bottom-1 size-2 rounded-xs bg-white" />
                          <svg viewBox="0 0 24 24" className="absolute top-full left-full w-[3cqw] drop-shadow-md" fill="white" stroke="black">
                            <path d="M2 2 21 11 13 13 10 21Z" />
                          </svg>
                        </motion.div>
                      </motion.div>
                    </div>
                  ) : (
                    <motion.div
                      key={line}
                      className="lv2-type-outline"
                      style={{ x: line % 2 ? (manual ? "9%" : forward) : (manual ? "-8%" : backward) }}
                    >
                      / MAKE IT MOVE / MAKE IT MOVE / MAKE IT MOVE /
                    </motion.div>
                  ))}
                </div>
                <div className="flex items-center gap-3 px-1 py-3.5 font-mono text-[11px] text-[var(--lv2-muted)]">
                  <motion.span>{manual ? "00:08" : timecode}</motion.span>
                  <div className="h-1 flex-1 rounded-full bg-foreground/10">
                    <motion.div style={{ width: manual ? "50%" : playhead }} className="relative h-full rounded-full bg-foreground">
                      <span className="absolute top-1/2 right-0 size-2.5 -translate-y-1/2 rounded-full border-2 border-foreground bg-card" />
                    </motion.div>
                  </div>
                  <span>00:16</span>
                </div>
              </div>
            </motion.div>

            <motion.div
              className="relative z-10 mt-3 rounded-xl bg-[var(--lv2-card-bg)] shadow-[var(--lv2-float-shadow)] md:absolute md:top-1/2 md:right-[4%] md:mt-0 md:w-[32%] md:-translate-y-1/2"
              style={manual ? { opacity: 1, y: 0 } : { opacity: chatOpacity, y: chatY }}
            >
              <div className="flex items-center gap-2 border-b border-[var(--lv2-card-border)] px-4 py-3 font-mono text-xs">
                <Scan className="size-4" />00:08
                <span className="ml-auto text-[var(--lv2-muted)]">#cut-{version}</span>
              </div>
              <div className="space-y-3 p-4 text-[13px] leading-relaxed md:max-lg:p-3 md:max-lg:text-xs lg:space-y-4 lg:p-5 lg:text-sm">
                <p className="ml-auto w-fit max-w-[92%] rounded-2xl rounded-tr-sm bg-[var(--lv2-wash)] px-3.5 py-2.5">{copy.request}</p>
                <div className="flex items-start gap-2.5">
                  <LogoMark className="mt-0.5 size-5 shrink-0" />
                  <div className="grid flex-1">
                    {!finished && <span className="col-start-1 row-start-1 text-[var(--lv2-muted)]">•••</span>}
                    <div aria-hidden={!finished} className="col-start-1 row-start-1 motion-safe:transition-opacity motion-safe:duration-300 aria-hidden:opacity-0">
                      <p>{copy.reply}</p>
                      <span className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                        <span className="size-1.5 rounded-full bg-emerald-500" />v2
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </motion.div>
          </div>
          <div aria-hidden="true" className="motion-safe:h-[60svh]" />
        </motion.div>
        <RackFocusReveal className="mt-7 grid gap-6 md:grid-cols-3 md:gap-10">
          {copy.details.map((detail) => (
            <div key={detail.title}>
              <h3 className="mb-2 font-display text-xl tracking-tight">{detail.title}</h3>
              <p className="text-base leading-relaxed text-pretty text-[var(--lv2-muted)]">{detail.description}</p>
            </div>
          ))}
        </RackFocusReveal>
      </div>
    </section>
  )
}
