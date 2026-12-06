import { motion, useScroll, useTransform } from "motion/react"
import { useRef } from "react"
import { useTranslation } from "react-i18next"

import { LogoMark } from "@/components/LogoMark"
import { ArrowUp } from "@/components/ui/icons"
import { LEGAL_LINKS, SOCIAL_CHANNELS } from "../content"
import { useReducedMotion } from "../motion"
import { useLandingCreate } from "../useLandingCreate"
import { useLandingV2Copy } from "./copy"
import { EDITORIAL_EASE } from "./scroll-motion"

type Entry = { label: string; href?: string; external?: boolean }

/**
 * Video-editor transform bounding box wrapping "Rookie" in the closing headline
 * (inspired by shaders.com's `the [canvas]` bounding box + 8 handles + cursor).
 */
function TransformWordmark({ label, reduce }: { label: string; reduce: boolean }) {
  const handles = [
    { pos: "-top-[3.5px] -left-[3.5px]", tone: "border-[#9e846c] dark:border-[#cbb398]" },
    { pos: "-top-[3.5px] left-1/2 -translate-x-1/2", tone: "border-[#849298] dark:border-[#cbd3d6]" },
    { pos: "-top-[3.5px] -right-[3.5px]", tone: "border-[#6e8994] dark:border-[#8faab6]" },
    { pos: "top-1/2 -left-[3.5px] -translate-y-1/2", tone: "border-[#8f8980] dark:border-[#cbc3b8]" },
    { pos: "top-1/2 -right-[3.5px] -translate-y-1/2", tone: "border-[#6b847c] dark:border-[#869f94]" },
    { pos: "-bottom-[3.5px] -left-[3.5px]", tone: "border-[#7d8d94] dark:border-[#9eb4be]" },
    { pos: "-bottom-[3.5px] left-1/2 -translate-x-1/2", tone: "border-[#6c8892] dark:border-[#86a2b0]" },
    { pos: "-bottom-[3.5px] -right-[3.5px]", tone: "border-[#6b8278] dark:border-[#849c90]" },
  ]

  return (
    <span className="lv2-transform-box mx-1.5 inline-block px-3 py-0.5 align-baseline sm:mx-2 sm:px-4">
      {/* Top-left tiny dimension telemetry badge */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute -top-5 left-0 font-mono text-[10px] leading-none font-normal tracking-[0.04em] whitespace-nowrap text-[#78746e] dark:text-[#b4bcc0]/80"
      >
        1920 × 1080 · 60fps
      </span>

      {/* 8 pixel-crisp resize handles tinted along the Morandi mineral gradient border */}
      {handles.map((h) => (
        <span
          key={h.pos}
          aria-hidden="true"
          className={`pointer-events-none absolute size-[6px] border bg-[var(--background)] ${h.pos} ${h.tone}`}
        />
      ))}

      <span>{label}</span>

      {/* Minimalist studio pointer cursor settling cleanly at bottom-right handle */}
      <motion.svg
        aria-hidden="true"
        viewBox="0 0 20 22"
        fill="none"
        initial={reduce ? undefined : { opacity: 0, x: 18, y: 14 }}
        whileInView={reduce ? undefined : { opacity: 1, x: 0, y: 0 }}
        viewport={{ once: true, amount: 0.6 }}
        transition={{ duration: 0.72, delay: 0.22, ease: EDITORIAL_EASE }}
        className="pointer-events-none absolute -right-3 -bottom-5 size-5 drop-shadow-[0_3px_8px_rgba(0,0,0,0.45)] sm:-right-4 sm:-bottom-6 sm:size-6"
      >
        <path
          d="M2.5 2L17.5 9.2L10.6 11.4L8.2 18.5L2.5 2Z"
          className="fill-[#111113] stroke-white/90 dark:fill-[#14161a] dark:stroke-[#cbd3d6]"
          strokeWidth="1.45"
          strokeLinejoin="round"
        />
      </motion.svg>
    </span>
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
    offset: ["start end", "center center"],
  })
  const strongOpacity = useTransform(scrollYProgress, [0.15, 0.95], reduce ? [1, 1] : [0.28, 1])
  const strongScale = useTransform(scrollYProgress, [0.15, 0.95], reduce ? [1, 1] : [0.985, 1])

  const company: Entry[] = [
    { label: t("landing.footerItems.changelog") },
    { label: t("landing.footerItems.terms"), href: LEGAL_LINKS.terms || undefined },
    { label: t("landing.footerItems.privacy"), href: LEGAL_LINKS.privacy || undefined },
  ]
  const social: Entry[] = [
    { label: "X", href: SOCIAL_CHANNELS.x || undefined, external: true },
    { label: "Discord", href: SOCIAL_CHANNELS.discord || undefined, external: true },
    { label: "TikTok" },
  ]

  return (
    <div>
      {/* Closing CTA — Pure naked editorial typography + gradient-border [Rookie] transform box */}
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
              className="flex flex-col gap-5 font-display text-[34px] leading-[1.12] font-normal tracking-[-0.03em] md:text-[50px] lg:text-[62px]"
            >
              <span className="text-[var(--lv2-subtle)]">{copy.closing.lineMuted}</span>
              <motion.span
                style={{ opacity: strongOpacity, scale: strongScale }}
                className="text-foreground"
              >
                {locale === "zh" ? (
                  <>
                    把剪辑全部交给
                    <TransformWordmark label="Rookie" reduce={reduce} />
                  </>
                ) : (
                  <>
                    Cut it all with
                    <TransformWordmark label="Rookie" reduce={reduce} />.
                  </>
                )}
              </motion.span>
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
