import { motion, useInView, useScroll, useTransform } from "motion/react"
import { useRef, type ReactNode } from "react"

import { useReducedMotion } from "../motion"
import { useLandingV2Copy, type LandingKeptCopy } from "./copy"
import { EditorialHeading } from "./EditorialHeading"
import { PORTRAIT_FULL_URL, PORTRAIT_CUTOUT_URL } from "./portrait"

export function EditorialCraftComparison() {
  const {
    copy: {
      craft: { visualStage },
    },
  } = useLandingV2Copy()
  return (
    <section
      id="craft"
      aria-labelledby="lv2-craft-title"
      className="lv2-container scroll-mt-20 py-14 lg:py-[72px]"
    >
      <div className="lv2-inner">
        <EditorialHeading
          id="lv2-craft-title"
          titleLead={visualStage.titleLead}
          titleMuted={visualStage.titleMuted}
        />
        <MotionComparison vs={visualStage} />
      </div>
    </section>
  )
}

function MotionComparison({ vs }: { vs: LandingKeptCopy["craft"]["visualStage"] }) {
  const reduced = useReducedMotion()
  const stage = useRef<HTMLDivElement>(null)
  const inView = useInView(stage)
  return (
    <div
      ref={stage}
      className="lv2-craft mt-12 grid grid-cols-1 gap-8 md:grid-cols-2 lg:mt-14"
      data-paused={!inView || reduced}
    >
      {/* LEFT: Common AI Slideshow Assembly */}
      <EditReveal side="common" technique={vs.commonTechnique}>
        <div className="flex items-center justify-between gap-2 pb-3">
          <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--lv2-muted)]">
            <span className="size-1.5 rounded-full bg-foreground/30" />
            {vs.commonBadge}
          </span>
          <span className="font-mono text-[10px] tracking-[0.06em] text-[var(--lv2-muted)] uppercase">
            LINEAR
          </span>
        </div>

        {/* Flat 16:10 Slideshow Canvas */}
        <div className="relative aspect-[16/10] w-full [container-type:inline-size] overflow-hidden rounded-[8px] border border-white/10 bg-[#141518]">
          {/* Flat boxed ungraded photo with plain black pillarbox */}
          <div
            className="absolute inset-0 flex items-center justify-center p-4"
            data-craft-motion="photo"
          >
            <img
              src={PORTRAIT_FULL_URL}
              alt=""
              loading="lazy"
              className="h-full w-[76%] rounded-[2px] object-cover object-top opacity-85 saturate-[0.72]"
            />
          </div>
          {/* Generic flat gray bar + plain centered overlay text */}
          <div
            className="absolute inset-x-6 bottom-5 rounded-[4px] bg-black/70 px-3 py-2 text-center"
            data-craft-motion="caption"
          >
            <p className="text-[15px] font-semibold tracking-normal text-white/90">
              {vs.sampleHeadline}
            </p>
            <p className="mt-0.5 text-[10px] text-white/60">{vs.sampleSubline}</p>
          </div>
        </div>

        {/* Uniform Even-Spaced Pacing Strip */}
        <div className="mt-3.5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-x-2 text-[11px] text-[var(--lv2-muted)]">
            <span>{vs.commonPacingLabel}</span>
            <span className="font-mono text-[10px]">1.1s · 1.1s · 1.1s · 1.1s</span>
          </div>
          <div className="relative grid grid-cols-4 gap-1 overflow-x-clip">
            {[0, 1, 2, 3].map((slot) => (
              <div
                key={slot}
                className="h-4 rounded-[3px] border border-white/10 bg-foreground/10"
              />
            ))}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 -inset-y-0.5"
              data-craft-motion="playhead"
            >
              <div className="h-full w-[1.5px] bg-foreground/50" />
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-2 text-[10px] text-[var(--lv2-muted)]">
            <span>{vs.commonAudioLabel}</span>
            <span className="font-mono">BGM + VO</span>
          </div>
        </div>
      </EditReveal>

      {/* RIGHT: Rookie Editorial Direction (EXACT SAME SUBJECT) */}
      <EditReveal side="rookie" technique={vs.rookieTechnique}>
        <div className="flex items-center justify-between gap-2 pb-3">
          <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-foreground">
            <span className="size-1.5 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]" />
            {vs.rookieBadge}
          </span>
          <span className="font-mono text-[10px] font-semibold tracking-[0.06em] text-emerald-500 dark:text-emerald-400">
            SPATIAL
          </span>
        </div>

        {/* Multi-Layer Spatial Composited 16:10 Cinema Stage */}
        <div className="relative aspect-[16/10] w-full [container-type:inline-size] overflow-hidden rounded-[8px] border border-white/15 bg-[#0b0d12]">
          {/* Layer 1: Warm architectural film backdrop + 35mm optical halation */}
          <div
            aria-hidden="true"
            className="absolute inset-0"
            style={{
              background:
                "radial-gradient(circle at 68% 36%, rgba(245,158,11,0.34) 0%, rgba(239,68,68,0.14) 32%, rgba(11,13,18,0.96) 72%)",
            }}
          />
          <img
            src={PORTRAIT_FULL_URL}
            alt=""
            loading="lazy"
            className="absolute inset-0 h-full w-full scale-110 object-cover object-top opacity-28 blur-[10px] saturate-125"
          />
          {/* Subtle editorial light sweep */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 w-1/3 opacity-25"
            data-craft-motion="sweep"
            style={{
              background:
                "linear-gradient(90deg, transparent 0%, rgba(255,214,165,0.65) 50%, transparent 100%)",
            }}
          />

          {/* Layer 2 (BEHIND Subject): Giant Swiss Display Typography moving with exponential inertia */}
          <div
            className="pointer-events-none absolute inset-x-0 top-[20%] flex justify-center select-none"
            data-craft-motion="type"
          >
            <span className="font-display text-[17cqw] leading-none font-black tracking-[-0.06em] text-white/95">
              {vs.sampleHeadline}
            </span>
          </div>

          {/* Layer 3 (IN FRONT OF Typography): Razor-clean Breakout Subject Cutout of the EXACT SAME PERSON */}
          <div
            className="pointer-events-none absolute inset-x-0 bottom-[-6%] flex h-[88%] justify-center"
            data-craft-motion="subject"
          >
            <img
              src={PORTRAIT_CUTOUT_URL}
              alt=""
              loading="lazy"
              className="h-full w-auto object-contain drop-shadow-[0_14px_32px_rgba(0,0,0,0.72)]"
            />
          </div>

          {/* Layer 4: Subtle Optical Framing Vignette + Crisp Micro Caption */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-black/20"
          />
          <div className="absolute top-2.5 left-3 flex items-center gap-1.5 rounded-full bg-black/55 px-2.5 py-0.5 backdrop-blur-sm">
            <span className="size-1.5 rounded-full bg-amber-400" />
            <span className="font-mono text-[9.5px] tracking-[0.08em] text-white/85 uppercase">
              35MM HALATION
            </span>
          </div>
          <div
            className="absolute inset-x-4 bottom-3 text-center"
            data-craft-motion="subtitle"
          >
            <p className="text-[11.5px] font-medium tracking-[-0.01em] text-white drop-shadow-[0_1px_4px_rgba(0,0,0,0.9)]">
              {vs.sampleSubline}
            </p>
          </div>
        </div>

        {/* Dynamic Non-Uniform Narrative Pacing & 4-Bus J/L Bridge Strip */}
        <div className="mt-3.5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-x-2 text-[11px] text-foreground">
            <span className="font-medium">{vs.rookiePacingLabel}</span>
            <span className="font-mono text-[10px] text-emerald-500 dark:text-emerald-400">
              0.6s · 1.9s · 0.4s · 1.5s
            </span>
          </div>
          <div className="relative flex items-center gap-1 overflow-x-clip">
            <div className="h-4 w-[14%] rounded-[3px] bg-sky-400/75" />
            <div className="h-4 w-[44%] rounded-[3px] bg-emerald-400/75" />
            <div className="h-4 w-[10%] rounded-[3px] bg-amber-400/85" />
            <div className="h-4 flex-1 rounded-[3px] bg-sky-400/55" />
            {/* J-cut pre-lap audio bridge indicator */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute right-[24%] -bottom-[3px] left-[48%] h-[3px] rounded-full bg-emerald-400"
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 -inset-y-0.5"
              data-craft-motion="playhead"
            >
              <div className="h-full w-[1.5px] bg-white shadow-[0_0_6px_rgba(255,255,255,0.9)]" />
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-2 text-[10px] text-[var(--lv2-muted)]">
            <span>{vs.rookieAudioLabel}</span>
            <span className="font-mono text-emerald-500 dark:text-emerald-400">J-CUT</span>
          </div>
        </div>
      </EditReveal>
    </div>
  )
}

function EditReveal({
  side,
  technique,
  children,
}: {
  side: "common" | "rookie"
  technique: string
  children: ReactNode
}) {
  // Measure the stationary wrapper so each stacked mobile edit enters independently.
  const target = useRef<HTMLDivElement>(null)
  const reduced = useReducedMotion()
  const { scrollYProgress } = useScroll({
    target,
    offset: ["start end", "start start"],
  })
  const rookie = side === "rookie"
  const range = rookie ? [0.46, 0.7] : [0, 0.2]
  const opacity = useTransform(scrollYProgress, range, [0, 1])
  const y = useTransform(scrollYProgress, range, [rookie ? 36 : 18, 0])

  return (
    <div ref={target} className="min-w-0">
      <motion.figure style={reduced ? { opacity: 1, y: 0 } : { opacity, y }}>
        {children}
        <figcaption className="mt-5 max-w-[62ch] text-[15px] leading-relaxed text-pretty text-[var(--lv2-muted)] lg:mt-6 lg:text-base">
          {technique}
        </figcaption>
      </motion.figure>
    </div>
  )
}
