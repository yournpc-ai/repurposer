import { animate, motion, useInView, useMotionValue, useTransform } from "motion/react"
import { useEffect, useRef, useState } from "react"

import { ChevronLeft, ChevronRight } from "@/components/ui/icons"
import { useReducedMotion } from "../motion"
import { useLandingV2Copy, type BentoCard, type BentoCardId, type Locale } from "./copy"
import { PORTRAIT_CUTOUT_URL } from "./portrait"
import { EditorialHeading } from "./EditorialHeading"
import { useEdgeReveal } from "./ScrollReveal"
import { DepthParallaxStage } from "./scroll-motion"
import { DirectionPreview, EmotionPreview } from "./StoryPreviews"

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
        </div>
      )}
    </DepthParallaxStage>
  )
}

function GradeVisual({ locale, entered }: { locale: Locale; entered: boolean }) {
  const zh = locale === "zh"
  const { copy } = useLandingV2Copy()
  const image = copy.films.items.find(film => film.id === "product-promo-nothing-brand")?.posterUrl
  const reduce = useReducedMotion()
  const slider = useRef<HTMLInputElement>(null)
  const [manual, setManual] = useState(false)
  const position = useMotionValue(50)
  const clipPath = useTransform(position, value => `inset(0 0 0 ${value}%)`)
  const left = useTransform(position, value => `${value}%`)

  useEffect(() => {
    const input = slider.current
    if (!input || !entered || reduce || manual) return
    const sync = position.on("change", value => { input.value = String(value) })
    const sweep = animate(position, [position.get(), 84, 18, 50], {
      delay: 0.45, duration: 3.4, ease: "easeInOut",
    })
    return () => {
      sweep.stop()
      sync()
    }
  }, [position, entered, reduce, manual])

  return (
    <DepthParallaxStage variant="diamond" spotlight={false}>
      {() => (
        <div className="lv2-edit-window">
          <div className="flex justify-between font-medium">
            <span>{zh ? "原片" : "Original"}</span>
            <span>{zh ? "胶片调色" : "Film grade"}</span>
          </div>
          <div className="relative my-[4%] flex-1 overflow-hidden rounded-[1.6cqw] bg-black focus-within:ring-2 focus-within:ring-ring">
            <img src={image} loading="lazy" alt="" className="absolute inset-0 size-full scale-150 -translate-x-[7%] -translate-y-[18%] object-cover object-top origin-top" />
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
              onFocus={() => setManual(true)}
              onPointerDown={() => setManual(true)}
              onChange={event => { setManual(true); position.set(event.currentTarget.valueAsNumber) }}
              className="absolute inset-0 size-full cursor-ew-resize opacity-0"
            />
          </div>
          <div className="flex justify-between text-[var(--lv2-muted)]">
            <span>{zh ? "暖调 · 高光光晕" : "Warm highlights · Halation"}</span>
          </div>
        </div>
      )}
    </DepthParallaxStage>
  )
}

const shots = [
  { time: 1.7, en: "Let the snow set the scene.", zh: "窗外的雪，交代了冬天。" },
  { time: 3.7, en: "Let the music lead us inside.", zh: "跟着唱片声，走进屋里。" },
  { time: 5.7, en: "Hold until the bow is tied.", zh: "等手把蝴蝶结系好，再收尾。" },
]

function ReviewVisual({ locale }: { locale: Locale }) {
  const [shot, setShot] = useState(shots[2])

  return (
    <DepthParallaxStage variant="arch" spotlight={false}>
      {() => (
        <div className="lv2-edit-window">
          <div className="flex min-h-0 flex-1 flex-col">
            <img
              className="min-h-0 w-full flex-1 rounded-[1.5cqw] object-cover"
              src={`/landing/story/cozy-${shot.time}.jpg`}
              loading="lazy"
              alt={locale === "zh" ? "温暖版审片画面" : "Frame from the cozy cut"}
            />
            <div className="mt-[2%] flex gap-[2%]">
              {shots.map(item => (
                <button key={item.time} type="button"
                  aria-pressed={shot === item}
                  onClick={() => setShot(item)}
                  className="flex-1 rounded-[1cqw] py-[1.4%] font-mono text-[var(--lv2-muted)] hover:bg-[var(--lv2-wash)] aria-pressed:bg-[var(--lv2-wash)] aria-pressed:text-foreground"
                >
                  00:0{item.time}
                </button>
              ))}
            </div>
            <p className="mt-[2%] text-center" aria-live="polite">{shot[locale]}</p>
          </div>
        </div>
      )}
    </DepthParallaxStage>
  )
}

function BentoVisual({ id, locale, entered }: { id: BentoCardId; locale: Locale; entered: boolean }) {
  switch (id) {
    case "direction":
      return <DirectionPreview locale={locale} entered={entered} />
    case "emotion":
      return <EmotionPreview locale={locale} entered={entered} />
    case "compositing":
      return <CompositingVisual locale={locale} />
    case "grade":
      return <GradeVisual locale={locale} entered={entered} />
    case "qa-review":
      return <ReviewVisual locale={locale} />
  }
}

function CapabilityCard({ card, locale, column }: { card: BentoCard; locale: Locale; column: number }) {
  const slot = useRef<HTMLElement>(null)
  const art = useRef<HTMLDivElement>(null)
  const entered = useInView(art, { margin: "-52px 0px 0px 0px" })
  const wide = card.id === "direction" || card.id === "emotion"
  const reveal = useEdgeReveal(slot, 44, column, true)

  return (
    <article ref={slot} className={`lv2-capability min-w-0 ${wide ? "md:col-span-3" : "md:col-span-2"}`} data-entered={entered}>
      <motion.div className="lv2-reveal" style={reveal}>
        <div ref={art} className="lv2-capability-art">
          <BentoVisual id={card.id} locale={locale} entered={entered} />
        </div>
        <h3 className="lv2-feature-title mt-5 text-foreground">{card.title}</h3>
        <p className="lv2-chapter-description mt-1.5 max-w-[58ch] pr-3 text-pretty">{card.description}</p>
      </motion.div>
    </article>
  )
}

export function CapabilitiesBento() {
  const { copy: { bento }, locale } = useLandingV2Copy()

  return (
    <section id="capabilities" aria-labelledby="lv2-bento-title" className="lv2-chapter">
      <div className="lv2-chapter-body">
        <EditorialHeading id="lv2-bento-title" titleLead={bento.titleLead} titleMuted={bento.titleMuted} />
        <div className="mt-[var(--lv2-heading-gap)] grid grid-cols-1 gap-y-10 md:grid-cols-6 md:gap-x-2 md:gap-y-12">
          {bento.cards.map((card, i) => (
            <CapabilityCard key={card.id} card={card} locale={locale} column={i < 2 ? i : i - 2} />
          ))}
        </div>
      </div>
    </section>
  )
}
