import {
  motion,
  useMotionValueEvent,
  useScroll,
  useSpring,
  useTransform,
  type MotionValue,
} from "motion/react"
import { useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import { LogoMark } from "@/components/LogoMark"
import { ArrowUp } from "@/components/ui/icons"
import { LEGAL_LINKS, SOCIAL_CHANNELS } from "../content"
import { useReducedMotion } from "../motion"
import { useLandingCreate } from "../useLandingCreate"
import { useLandingV2Copy } from "./copy"

type Entry = { label: string; href?: string; external?: boolean }

const TRANSFORM_HANDLES = [
  { pos: "-top-[3.5px] -left-[3.5px]", tone: "border-[#9e846c] dark:border-[#cbb398]" },
  { pos: "-top-[3.5px] left-1/2 -translate-x-1/2", tone: "border-[#849298] dark:border-[#cbd3d6]" },
  { pos: "-top-[3.5px] -right-[3.5px]", tone: "border-[#6e8994] dark:border-[#8faab6]" },
  { pos: "top-1/2 -left-[3.5px] -translate-y-1/2", tone: "border-[#8f8980] dark:border-[#cbc3b8]" },
  { pos: "top-1/2 -right-[3.5px] -translate-y-1/2", tone: "border-[#6b847c] dark:border-[#869f94]" },
  { pos: "-bottom-[3.5px] -left-[3.5px]", tone: "border-[#7d8d94] dark:border-[#9eb4be]" },
  { pos: "-bottom-[3.5px] left-1/2 -translate-x-1/2", tone: "border-[#6c8892] dark:border-[#86a2b0]" },
  { pos: "-bottom-[3.5px] -right-[3.5px]", tone: "border-[#6b8278] dark:border-[#849c90]" },
] as const

/**
 * Scroll-driven transform bounding box dragged open diagonally (top-left -> bottom-right)
 * by the studio cursor once the left-to-right text illumination finishes sweeping across Line 2.
 */
function TransformBoxOverlay({
  progress,
  reduce,
}: {
  progress: MotionValue<number>
  reduce: boolean
}) {
  const boxProgress = useTransform(progress, [0.52, 0.95], [0, 1])
  const boxOpacity = useTransform(progress, [0.46, 0.54], [0, 1])
  const telemetryOpacity = useTransform(progress, [0.54, 0.65], [0, 1])
  const boxWidth = useTransform(boxProgress, [0, 1], ["0%", "100%"])
  const boxHeight = useTransform(boxProgress, [0, 1], ["0%", "100%"])

  const { locale } = useLandingV2Copy()
  const [telemetry, setTelemetry] = useState(reduce ? "1920 × 1080" : "0 × 0")

  useMotionValueEvent(boxProgress, "change", (v) => {
    if (reduce) return
    const next =
      v >= 0.97
        ? "1920 × 1080"
        : `${Math.round(v * 1920)} × ${Math.round(v * 1080)}`
    setTelemetry((prev) => (prev === next ? prev : next))
  })

  return (
    <motion.span
      aria-hidden="true"
      style={
        reduce
          ? { width: "100%", height: "100%", opacity: 1 }
          : { width: boxWidth, height: boxHeight, opacity: boxOpacity }
      }
      className="lv2-transform-box pointer-events-none absolute top-0 left-0 z-20 block"
    >
      {/* Top-left live dimension telemetry badge */}
      <motion.span
        style={reduce ? { opacity: 1 } : { opacity: telemetryOpacity }}
        className="pointer-events-none absolute -top-5 left-0 font-mono text-[10px] leading-none font-normal tracking-[0.04em] whitespace-nowrap tabular-nums text-[#78746e] dark:text-[#b4bcc0]/80"
      >
        {telemetry}{telemetry === "1920 × 1080" && (locale === "zh" ? " · 高帧率" : " · High frame rate")}
      </motion.span>

      {/* 8 pixel-crisp resize handles gliding outward cleanly along the growing edges */}
      {TRANSFORM_HANDLES.map((h) => (
        <span
          key={h.pos}
          className={`pointer-events-none absolute size-[6px] border bg-[var(--background)] ${h.pos} ${h.tone}`}
        />
      ))}

      {/* Studio pointer cursor locked to bottom-right corner, dragging the box open diagonally */}
      <svg
        viewBox="0 0 20 22"
        fill="none"
        className="pointer-events-none absolute -right-3 -bottom-5 size-5 drop-shadow-[0_3px_8px_rgba(0,0,0,0.45)] sm:-right-4 sm:-bottom-6 sm:size-6"
      >
        <path
          d="M2.5 2L17.5 9.2L10.6 11.4L8.2 18.5L2.5 2Z"
          className="fill-[#111113] stroke-white/90 dark:fill-[#14161a] dark:stroke-[#cbd3d6]"
          strokeWidth="1.45"
          strokeLinejoin="round"
        />
      </svg>
    </motion.span>
  )
}

export function LandingV2Footer() {
  const { t } = useTranslation()
  const { copy, locale } = useLandingV2Copy()
  const create = useLandingCreate()
  const reduce = useReducedMotion()
  const ctaRef = useRef<HTMLElement>(null)

  const { scrollYProgress } = useScroll({
    target: ctaRef,
    offset: ["start 0.92", "end 0.78"],
  })
  const smoothProgress = useSpring(scrollYProgress, {
    stiffness: 150,
    damping: 24,
    mass: 0.32,
  })

  // Phase 1 (0.04 -> 0.58): Feathered left-to-right light sweep turning Line 2 from Line 1's muted tone to crisp foreground
  const sweepPct = useTransform(smoothProgress, [0.04, 0.58], [-14, 114])
  const sweepMask = useTransform(
    sweepPct,
    (v) =>
      `linear-gradient(90deg, #000 0%, #000 ${Math.max(0, v - 14).toFixed(1)}%, transparent ${Math.max(0, v).toFixed(1)}%)`,
  )

  const company: Entry[] = [
    { label: t("landing.footerItems.changelog") },
    { label: t("landing.footerItems.terms"), href: LEGAL_LINKS.terms || undefined },
    { label: t("landing.footerItems.privacy"), href: LEGAL_LINKS.privacy || undefined },
  ]
  const social: Entry[] = [
    { label: "X", href: SOCIAL_CHANNELS.x || undefined, external: true },
    { label: "Discord", href: SOCIAL_CHANNELS.discord || undefined, external: true },
    { label: "TikTok", href: SOCIAL_CHANNELS.tiktok || undefined, external: true },
    ...(SOCIAL_CHANNELS.youtube ? [{ label: "YouTube", href: SOCIAL_CHANNELS.youtube, external: true }] : []),
    ...(SOCIAL_CHANNELS.threads ? [{ label: "Threads", href: SOCIAL_CHANNELS.threads, external: true }] : []),
    ...(SOCIAL_CHANNELS.reddit ? [{ label: "Reddit", href: SOCIAL_CHANNELS.reddit, external: true }] : []),
  ]

  const renderLineTwoContent = (withTransformBox: boolean) =>
    locale === "zh" ? (
      <>
        把剪辑全部交给
        <span className="relative mx-1.5 inline-block px-3 py-0.5 align-baseline sm:mx-2 sm:px-4">
          <span>Rookie</span>
          {withTransformBox && <TransformBoxOverlay progress={smoothProgress} reduce={reduce} />}
        </span>
      </>
    ) : (
      <>
        Cut it all with
        <span className="relative mx-1.5 inline-block px-3 py-0.5 align-baseline sm:mx-2 sm:px-4">
          <span>Rookie</span>
          {withTransformBox && <TransformBoxOverlay progress={smoothProgress} reduce={reduce} />}
        </span>
        .
      </>
    )

  return (
    <div>
      {/* Closing CTA — Scroll-driven left-to-right illumination + cursor-dragged Morandi transform box */}
      <section
        ref={ctaRef}
        id="early-access"
        aria-labelledby="early-access-title"
        className="relative scroll-mt-20 overflow-hidden pt-28 pb-24 lg:pt-[136px] lg:pb-28"
      >
        <div className="lv2-container relative z-10">
          <div className="lv2-inner flex flex-col items-center text-center">
            <h2
              id="early-access-title"
              className="flex flex-col items-center gap-5 font-display text-[34px] leading-[1.12] font-normal tracking-[-0.03em] md:text-[50px] lg:text-[62px]"
            >
              <span className="text-[var(--lv2-subtle)]">{copy.closing.lineMuted}</span>

              {/* Dual-layer line: muted base matching Line 1 + left-to-right swept bright foreground + dragged transform box */}
              <span className="relative inline-block">
                <span className="text-[var(--lv2-subtle)]">
                  {renderLineTwoContent(true)}
                </span>

                <motion.span
                  aria-hidden="true"
                  style={
                    reduce
                      ? undefined
                      : {
                          WebkitMaskImage: sweepMask,
                          maskImage: sweepMask,
                        }
                  }
                  className="pointer-events-none absolute inset-0 z-10 text-foreground"
                >
                  {renderLineTwoContent(false)}
                </motion.span>
              </span>
            </h2>

            <div className="mt-10 flex flex-wrap items-center justify-center gap-[10px]">
              <button
                type="button"
                onClick={() => create()}
                className="inline-flex h-[42px] items-center justify-center rounded-full bg-foreground px-5 text-[16px] font-normal tracking-[-0.01em] text-background transition-opacity hover:opacity-88"
              >
                {copy.closing.primaryCta}
              </button>
              <a
                href="#films"
                className="inline-flex h-[42px] items-center justify-center rounded-full border border-[var(--lv2-card-border)] bg-[var(--lv2-card-bg)] px-5 text-[16px] font-normal tracking-[-0.01em] text-foreground transition-colors hover:bg-accent"
              >
                {copy.closing.secondaryCta}
              </a>
            </div>
          </div>
        </div>
      </section>

      {/* Footer — Devin Figure 5 minimalist hairline grid */}
      <footer className="border-t border-[var(--lv2-card-border)]">
        <div className="lv2-container">
          <div className="lv2-inner pt-16 pb-12 lg:min-h-[300px]">
            <div className="grid grid-cols-1 gap-10 md:grid-cols-12 lg:gap-x-6">
              {/* Left brand & colophon */}
              <div className="flex flex-col justify-between gap-8 md:col-span-5">
                <div>
                  <a
                    href="#top"
                    className="inline-flex w-fit items-center gap-2 text-[17px] font-semibold tracking-[-0.02em] text-[var(--lv2-muted)] transition-colors hover:text-foreground"
                  >
                    <LogoMark className="size-5 opacity-80" />
                    <span>Rookie</span>
                  </a>
                  <p className="mt-2.5 max-w-xs text-[14px] leading-[1.45] text-[var(--lv2-muted)]">
                    {t("landing.footer.tagline")}
                  </p>
                </div>

                <p className="font-mono text-[11px] tracking-[0.04em] uppercase text-[var(--lv2-subtle)]">
                  {t("landing.footer.copyright", { year: new Date().getFullYear() })}
                </p>
              </div>

              {/* Link Columns */}
              <div className="grid grid-cols-2 gap-8 md:col-span-5 md:col-start-6">
                {(
                  [
                    ["company", company],
                    ["social", social],
                  ] as const
                ).map(([key, entries]) => (
                  <div key={key}>
                    <h3 className="text-[14px] font-medium text-foreground">
                      {t(`landing.footer.columns.${key}`)}
                    </h3>
                    <ul className="mt-3.5 space-y-2.5 text-[14px] text-[var(--lv2-muted)]">
                      {entries.map((entry) => (
                        <li key={entry.label}>
                          {entry.href ? (
                            <a
                              href={entry.href}
                              target={entry.external ? "_blank" : undefined}
                              rel={entry.external ? "noopener noreferrer" : undefined}
                              className="transition-colors hover:text-foreground"
                            >
                              {entry.label}
                            </a>
                          ) : (
                            <span>{entry.label}</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>

              {/* Back to top */}
              <div className="flex items-start md:col-span-2 md:justify-end">
                <a
                  href="#top"
                  className="inline-flex items-center gap-1.5 text-[13px] text-[var(--lv2-subtle)] transition-colors hover:text-foreground"
                >
                  <span>{t("landing.footer.backToTop")}</span>
                  <ArrowUp className="size-3.5" />
                </a>
              </div>
            </div>
          </div>
        </div>
      </footer>
    </div>
  )
}
