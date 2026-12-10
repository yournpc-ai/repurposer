import { animate, motion, useInView, useMotionValue, useTransform } from "motion/react"
import { useEffect, useRef, useState } from "react"

import {
  AudioLines,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Mic,
  Music2,
  SlidersHorizontal,
  Sparkles,
} from "@/components/ui/icons"
import { cn } from "@/lib/utils"
import { useReducedMotion } from "../motion"
import { useLandingV2Copy, type BentoCard, type BentoCardId, type Locale } from "./copy"
import { DepthParallaxStage, RackFocusReveal } from "./scroll-motion"
import { PORTRAIT_CUTOUT_URL } from "./portrait"
import { SectionHeading } from "./SectionHeading"

// Lay out type by glyph width along a cylinder. The portrait intersects its
// centre plane, so the browser depth-sorts the back and front of the orbit.
const orbitText = "ROOKIE • MOTION • STUDIO • "
const widths = Array.from(orbitText, letter => {
  if (letter === "I") return .32
  if (letter === " ") return .36
  if (letter === "•") return .46
  return letter === "M" ? .94 : .74
})
const arc = widths.reduce((sum, width) => sum + width, 0)
const orbit = Array.from(orbitText.repeat(2), (letter, i) => {
  const k = i % orbitText.length
  const angle = (widths.slice(0, k).reduce((sum, width) => sum + width, 0) + widths[k] / 2) * 180 / arc
  return { letter, angle: angle + (i >= orbitText.length ? 180 : 0) }
})

function CompositingVisual({ locale }: { locale: Locale }) {
  const zh = locale === "zh"
  return (
    <DepthParallaxStage variant="prism" spotlight={false} className="@container">
      {() => (
        <div className="lv2-orbit-frame" role="img" aria-label={zh ? "立体文字环绕人物，在前景和背后交替穿行" : "A ribbon of 3D type circles the subject, passing behind and in front of him"}>
          <div className="lv2-orbit-camera" aria-hidden="true">
            <img src={PORTRAIT_CUTOUT_URL} alt="" loading="lazy" className="lv2-orbit-subject" />
            <div className="lv2-orbit-axis">
              <div className="lv2-orbit-type">
                {orbit.map(({ letter, angle }, i) => letter !== " " && (
                  <span key={i} style={{ transform: `rotateY(${angle}deg) translateZ(35cqw)` }}>{letter}</span>
                ))}
              </div>
            </div>
          </div>
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/60 via-transparent via-25% to-transparent" />
          <div className="absolute inset-x-[5%] bottom-[5%] flex items-center justify-between font-mono text-[clamp(9px,1.9cqw,12px)] text-white/90">
            <span className="flex items-center gap-[1cqw]"><span className="size-[1cqw] rounded-full bg-emerald-400" />{zh ? "实时合成" : "Live composite"}</span>
            <span>CAM 01　·　35 mm</span>
          </div>
        </div>
      )}
    </DepthParallaxStage>
  )
}

// Fixed illustrative envelopes. The gain dips during the two highlighted voice regions.
const mixTracks = [
  { icon: Mic, zh: "人声", en: "Voice", peaks: [0,0,0,52,87,60,91,47,0,0,0,0,64,96,54,88,68,0,0,0] },
  { icon: Music2, zh: "配乐", en: "Music", peaks: [76,86,73,32,30,34,28,34,78,84,77,82,33,29,32,36,34,79,84,72] },
  { icon: AudioLines, zh: "拟音", en: "Foley", peaks: [0,0,92,16,0,0,0,0,0,88,21,0,0,0,0,0,0,94,16,0] },
  { icon: Sparkles, zh: "环境声", en: "Ambience", peaks: [28,34,30,38,32,26,36,40,34,30,28,36,32,34,38,30,28,34,32,26] },
].map(track => ({
  ...track,
  path: track.peaks.flatMap((peak, i) => [0.46, 0.85, 0.66, 1, 0.54].map((factor, j) => {
    const height = Math.max(3, peak * factor)
    return `M${i * 5 + j + .5} ${50 - height / 2}v${height}`
  })).join(" "),
}))

function AudioMixVisual({ locale }: { locale: Locale }) {
  const zh = locale === "zh"
  return (
    <DepthParallaxStage variant="orb" spotlight={false} className="@container">
      {({ floatY }) => (
        <>
          <div className="lv2-wide-window top-[6%] right-[10%] bottom-[15%] left-[5%]">
            <div className="flex items-center justify-between border-b border-[var(--lv2-card-border)] px-[4%] py-[3%]">
              <span className="flex items-center gap-2 font-medium">
                <SlidersHorizontal className="size-[1.2em]" />{zh ? "四路分轨混音" : "Four-track mix"}
              </span>
              <span className="font-mono text-[var(--lv2-muted)]">48 kHz · 24-bit</span>
            </div>
            <div className="relative mx-[4%] mb-[9%] grid min-h-0 flex-1 grid-rows-4 divide-y divide-[var(--lv2-card-border)]">
              {mixTracks.map(({ icon: Icon, path, ...track }, i) => (
                <div key={track.en} className="grid min-h-0 grid-cols-[26%_1fr] items-center">
                  <span className="flex items-center gap-[1cqw] font-medium">
                    <Icon className="size-[1.15em] text-[var(--lv2-muted)]" />{track[locale]}
                  </span>
                  <div className="relative h-full">
                    <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-x-0 top-[16%] h-[68%] w-full" aria-hidden="true">
                      <path d={path} stroke="currentColor" opacity={[.9,.52,.7,.38][i]} strokeWidth=".62" />
                      {i === 1 && <path d="M0 8H12L16 35H39L43 8H57L61 35H84L88 8H100" fill="none" stroke="currentColor" vectorEffect="non-scaling-stroke" />}
                    </svg>
                  </div>
                </div>
              ))}
              <div className="pointer-events-none absolute inset-y-0 right-0 w-[74%] border-none" aria-hidden="true">
                <div className="lv2-mix-head h-full w-full">
                  <div className="h-full w-px bg-foreground before:absolute before:size-[1.4cqw] before:-translate-x-1/2 before:rounded-full before:bg-foreground" />
                </div>
              </div>
            </div>
          </div>
          <motion.div style={{ y: floatY }} className="absolute right-[5%] bottom-[6%] w-[57%] rounded-xl bg-[var(--lv2-card-bg)] px-[3%] py-[2.5%] text-[clamp(10px,2.2cqw,13px)] shadow-[var(--lv2-float-shadow)] ring-1 ring-[var(--lv2-card-border)]">
            <div className="flex items-center justify-between font-medium">
              <span>{zh ? "配乐自动闪避" : "Auto-ducking"}</span>
              <span className="font-mono text-[.9em] text-[var(--lv2-muted)]">−9 dB</span>
            </div>
            <div className="my-[5%] h-[.85cqw] overflow-hidden rounded-full bg-foreground/10">
              <div className="lv2-mix-gain h-full origin-left rounded-full bg-foreground/80" />
            </div>
            <div className="flex items-center justify-between text-[.9em] text-[var(--lv2-muted)]">
              <span>{zh ? "母带响度" : "Master"}</span>
              <span className="flex items-center gap-1.5 font-mono"><span className="size-1.5 rounded-full bg-emerald-500" />−16 LUFS</span>
            </div>
          </motion.div>
        </>
      )}
    </DepthParallaxStage>
  )
}

function usePoster() {
  const { copy } = useLandingV2Copy()
  return (id: string) => copy.films.items.find((film) => film.id === id)?.posterUrl
}

function MontageVisual({ locale }: { locale: Locale }) {
  const poster = usePoster()
  const zh = locale === "zh"
  const clips = [
    "vlog-discover-uk-montage",
    "product-promo-nothing-brand",
    "visual-craft-3d-type-sculpture",
    "product-promo-starbucks-holiday",
    "visual-craft-kinetic-type-showreel",
  ]
  return (
    <DepthParallaxStage variant="hex" spotlight={false}>
      {() => (
        <div className="lv2-edit-window">
          <div className="flex items-center justify-between font-medium">
            <span>{zh ? "变速曲线" : "Speed ramp"}</span>
            <span className="font-mono text-[var(--lv2-muted)]">0.4× → 3× → 1×</span>
          </div>
          <div className="relative mt-[4%] flex-1">
            <svg viewBox="0 0 320 96" preserveAspectRatio="none" className="h-[53%] w-full" aria-hidden="true">
              {[12, 40, 68, 92].map(y => <path key={y} d={`M0 ${y}H320`} stroke="currentColor" opacity=".12" strokeDasharray="3 3" />)}
              <path d="M0 82 C55 82 54 12 96 12 S123 82 170 82 S200 32 240 32 S269 62 320 62" fill="none" stroke="currentColor" strokeWidth="2" />
              {[[0,82], [96,12], [170,82], [240,32], [320,62]].map(([x,y]) => (
                <circle key={x} cx={x} cy={y} r="4" stroke="currentColor" strokeWidth="2" fill="var(--lv2-card-bg)" />
              ))}
            </svg>
            <div className="mt-[3%] grid h-[38%] grid-cols-[1.4fr_.8fr_1.6fr_.7fr_1fr] gap-[1%]">
              {clips.map(id => <img key={id} loading="lazy" src={poster(id)} alt="" className="h-full min-h-0 w-full rounded-[1cqw] object-cover" />)}
            </div>
            <div className="lv2-montage-cursor absolute inset-y-0 left-0 w-full pointer-events-none" aria-hidden="true">
              <div className="h-full w-px bg-foreground shadow-[0_0_2px_white] before:absolute before:top-0 before:size-[2cqw] before:-translate-x-1/2 before:rotate-45 before:bg-foreground" />
            </div>
          </div>
          <div className="mt-[3%] flex justify-between font-mono text-[var(--lv2-muted)]">
            <span>00:00</span><span>00:02</span><span>00:04</span><span>00:06</span>
          </div>
        </div>
      )}
    </DepthParallaxStage>
  )
}

function GradeVisual({ locale, entered }: { locale: Locale; entered: boolean }) {
  const zh = locale === "zh"
  const image = usePoster()("product-promo-nothing-brand")
  const reduce = useReducedMotion()
  const slider = useRef<HTMLInputElement>(null)
  const position = useMotionValue(50)
  const clipPath = useTransform(position, value => `inset(0 0 0 ${value}%)`)
  const left = useTransform(position, value => `${value}%`)

  useEffect(() => {
    const input = slider.current
    if (!input || !entered || reduce || input.matches(":focus")) return
    const sync = position.on("change", value => { input.value = String(value) })
    const sweep = animate(position, [50, 84, 18, 50], {
      delay: 0.85, duration: 3.4, ease: "easeInOut",
    })
    return () => {
      sweep.stop()
      sync()
    }
  }, [position, entered, reduce])

  return (
    <DepthParallaxStage variant="diamond" spotlight={false}>
      {() => (
        <div className="lv2-edit-window">
          <div className="flex justify-between font-medium">
            <span>{zh ? "原片" : "Original"}</span>
            <span>{zh ? "胶片调色" : "Film grade"}</span>
          </div>
          <div className="relative my-[4%] flex-1 overflow-hidden rounded-[1.6cqw] bg-black focus-within:ring-2 focus-within:ring-ring">
            <img src={image} loading="lazy" alt="" className="absolute inset-0 size-full scale-150 -translate-x-[7%] -translate-y-[18%] object-cover object-top origin-top grayscale contrast-75" />
            <motion.div style={{ clipPath }} className="absolute inset-0">
              <img src={image} loading="lazy" alt="" className="size-full origin-top scale-150 -translate-x-[7%] -translate-y-[18%] object-cover object-top contrast-110 saturate-125 sepia-[.28]" />
              <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_80%_12%,#ff9f6866,transparent_65%)] mix-blend-screen" />
            </motion.div>
            <motion.div style={{ left }} className="absolute inset-y-0 w-px bg-white">
              <span className="absolute top-1/2 flex size-[7cqw] -translate-1/2 items-center justify-center rounded-full bg-white text-black shadow-md">
                <ChevronLeft className="size-[3cqw]" /><ChevronRight className="size-[3cqw]" />
              </span>
            </motion.div>
            <input
              ref={slider}
              type="range"
              aria-label={zh ? "对比调色前后" : "Compare original and graded image"}
              min={0} max={100} defaultValue={50}
              onFocus={() => position.stop()}
              onPointerDown={() => position.stop()}
              onChange={event => { position.stop(); position.set(event.currentTarget.valueAsNumber) }}
              className="absolute inset-0 size-full cursor-ew-resize opacity-0"
            />
          </div>
          <div className="flex justify-between text-[var(--lv2-muted)]">
            <span>{zh ? "暖调 · 高光光晕" : "Warm highlights · Halation"}</span>
            <span className="font-mono">35 mm</span>
          </div>
        </div>
      )}
    </DepthParallaxStage>
  )
}

const checks = [
  { zh: "抠像边缘", en: "Matte edges", box: "12% 21% 30% 20%" },
  { zh: "前后景遮挡", en: "Occlusion", box: "42% 12% 15% 12%" },
  { zh: "字幕对比度", en: "Contrast", box: "74% 5% 7% 5%" },
  { zh: "竖屏安全区", en: "Safe areas", box: "7% 7% 6% 7%" },
  { zh: "成片响度", en: "Loudness", box: "0" },
]

function QaReviewVisual({ locale, entered }: { locale: Locale; entered: boolean }) {
  const zh = locale === "zh"
  const poster = usePoster()
  const reduce = useReducedMotion()
  const [selected, select] = useState<number | null>(null)
  const [step, setStep] = useState(0)
  const active = selected ?? step

  useEffect(() => {
    if (!entered) {
      select(null)
      setStep(0)
      return
    }
    if (reduce || selected !== null) return
    const timers = checks.map((_, i) =>
      window.setTimeout(() => setStep((i + 1) % checks.length), 2200 + i * 1400),
    )
    return () => timers.forEach(timer => window.clearTimeout(timer))
  }, [entered, reduce, selected])

  return (
    <DepthParallaxStage variant="arch" spotlight={false}>
      {() => (
        <div className="lv2-edit-window">
          <div className="flex items-center justify-between border-b border-[var(--lv2-card-border)] pb-[3%] font-medium">
            <span>{zh ? "逐帧质检" : "Frame review"}</span>
            <span className="font-mono text-[var(--lv2-muted)]">00:06 · #360</span>
          </div>
          <div className="grid flex-1 grid-cols-[52%_1fr] gap-[4%] pt-[3%]">
            <div className="grid grid-rows-5 gap-px">
              {checks.map((check, index) => (
                <button
                  type="button"
                  key={check.en}
                  aria-pressed={active === index}
                  onClick={() => select(index)}
                  className="flex items-center gap-[2cqw] rounded-[1.5cqw] px-[2cqw] text-[var(--lv2-muted)] hover:bg-[var(--lv2-wash)] aria-pressed:bg-[var(--lv2-wash)] aria-pressed:text-foreground"
                >
                  <CheckCircle2 style={{ animationDelay: `${1 + index * .32}s` }} className="lv2-review-tick size-[4cqw] text-emerald-600 dark:text-emerald-400" />
                  {check[locale]}
                </button>
              ))}
            </div>
            <div className="relative overflow-hidden rounded-[1.5cqw] bg-black text-white">
              <img alt="" loading="lazy" src={poster("ads-creator-fortitude-talking-head")} className="absolute inset-0 size-full object-cover" />
              <span className="absolute inset-x-0 bottom-[10%] text-center text-[2.7cqw] font-medium text-shadow-md">
                {zh ? "每一步都算数" : "Every step counts"}
              </span>
              {active === 4 ? (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-[3cqw] bg-black/70 font-mono">
                  <AudioLines className="size-[8cqw]" />−16 LUFS
                </div>
              ) : (
                <div style={{ inset: checks[active].box }} className="absolute rounded-[1cqw] border border-white shadow-[0_0_0_100cqw_#0005] motion-safe:transition-[inset] motion-safe:duration-300" />
              )}
            </div>
          </div>
        </div>
      )}
    </DepthParallaxStage>
  )
}

function BentoVisual({ id, locale, entered }: { id: BentoCardId; locale: Locale; entered: boolean }) {
  switch (id) {
    case "compositing":
      return <CompositingVisual locale={locale} />
    case "audio-mix":
      return <AudioMixVisual locale={locale} />
    case "qa-review":
      return <QaReviewVisual locale={locale} entered={entered} />
    case "montage":
      return <MontageVisual locale={locale} />
    case "grade":
      return <GradeVisual locale={locale} entered={entered} />
  }
}

function CapabilityCard({ card, locale }: { card: BentoCard; locale: Locale }) {
  // Observe the stationary slot, even when its artwork is outside the viewport.
  const slot = useRef<HTMLElement>(null)
  const entered = useInView(slot)
  const from = {
    compositing: "left",
    "audio-mix": "right",
    montage: "left",
    grade: "below",
    "qa-review": "right",
  }[card.id]

  return (
    <article ref={slot} className="lv2-capability min-w-0" data-from={from} data-entered={entered}>
      <div className="lv2-capability-art mb-6">
        <BentoVisual id={card.id} locale={locale} entered={entered} />
      </div>
      <div className={cn("lv2-capability-copy", card.id === "compositing" || card.id === "audio-mix" ? "pr-4" : "pr-3")}>
        <h3 className="mb-2 font-display text-[20px] leading-[1.2] font-normal tracking-[-0.01em] text-foreground">
          {card.title}
        </h3>
        <p className="text-[16px] leading-[1.45] tracking-[-0.01em] text-[var(--lv2-muted)]">
          {card.description}
        </p>
      </div>
    </article>
  )
}

export function CapabilitiesBento() {
  const { copy, locale } = useLandingV2Copy()
  const topCards = copy.bento.cards.slice(0, 2)
  const bottomCards = copy.bento.cards.slice(2, 5)

  return (
    <section
      id="capabilities"
      aria-labelledby="lv2-bento-title"
      className="scroll-mt-20 overflow-clip py-14 lg:pt-[68px] lg:pb-[90px]"
    >
      <div className="lv2-container">
        <div className="lv2-inner">
          <RackFocusReveal className="mb-7 sm:mb-[30px]">
            <SectionHeading id="lv2-bento-title" title={copy.bento.title} subtitle={copy.bento.subtitle} />
          </RackFocusReveal>

          <div className="grid grid-cols-1 gap-y-12 md:grid-cols-2 md:gap-x-2">
            {topCards.map((card) => (
              <CapabilityCard key={card.id} card={card} locale={locale} />
            ))}
          </div>
          <div className="mt-12 grid grid-cols-1 gap-y-12 sm:mt-[60px] md:grid-cols-3 md:gap-x-2">
            {bottomCards.map((card) => (
              <CapabilityCard key={card.id} card={card} locale={locale} />
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}
