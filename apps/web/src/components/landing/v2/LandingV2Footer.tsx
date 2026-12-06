import { useTranslation } from "react-i18next"

import { LogoMark } from "@/components/LogoMark"
import { ArrowUp } from "@/components/ui/icons"
import { LEGAL_LINKS, SOCIAL_CHANNELS } from "../content"
import { useLandingCreate } from "../useLandingCreate"
import { useLandingV2Copy } from "./copy"

type Entry = { label: string; href?: string; external?: boolean }

export function LandingV2Footer() {
  const { t } = useTranslation()
  const { copy } = useLandingV2Copy()
  const create = useLandingCreate()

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
      {/* Closing CTA Band — Devin Figure 5: centered two-tone H1 scale + dual pill buttons, no box card */}
      <section
        id="early-access"
        aria-labelledby="early-access-title"
        className="scroll-mt-20 pt-24 pb-20 lg:pt-[120px] lg:pb-24"
      >
        <div className="lv2-container">
          <div className="lv2-inner flex flex-col items-center text-center">
            <h2
              id="early-access-title"
              className="flex flex-col gap-3 font-display text-[36px] leading-[1.1] font-normal tracking-[-0.03em] md:text-[52px] lg:text-[64px]"
            >
              <span className="text-[var(--lv2-subtle)]">{copy.closing.lineMuted}</span>
              <span className="text-foreground">{copy.closing.lineStrong}</span>
            </h2>

            <div className="mt-8 flex flex-wrap items-center justify-center gap-[10px]">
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
