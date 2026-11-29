import { useTranslation } from "react-i18next"

import { LogoMark } from "@/components/LogoMark"
import { Button } from "@/components/ui/button-clean"
import { ArrowRight, ArrowUp } from "@/components/ui/icons"
import { LEGAL_LINKS, SOCIAL_CHANNELS } from "../content"
import { LANDING_CONTAINER } from "../layout"
import { useLandingCreate } from "../useLandingCreate"

type Entry = { label: string; href?: string; external?: boolean }

export function LandingV2Footer() {
  const { t } = useTranslation()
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
      {/* Closing CTA — clean elevated card, crisp single-line button, no "No card needed" line */}
      <section
        id="early-access"
        aria-labelledby="early-access-title"
        className="scroll-mt-24 pt-10 pb-20 sm:pt-14 sm:pb-28"
      >
        <div className={LANDING_CONTAINER}>
          <div className="rounded-[28px] border border-subtle bg-card px-6 py-14 text-center shadow-[0_1px_2px_rgb(0_0_0/4%),0_16px_40px_-24px_rgb(0_0_0/10%)] sm:px-14 sm:py-20">
            <h2
              id="early-access-title"
              className="mx-auto max-w-2xl font-hero text-[clamp(2.25rem,5vw,3.75rem)] leading-[1.08] font-normal tracking-tight text-balance text-foreground"
            >
              {t("landing.earlyAccess.title")}
            </h2>
            <p className="mx-auto mt-5 max-w-lg text-base leading-relaxed text-balance text-muted-foreground sm:text-lg">
              {t("landing.earlyAccess.description")}
            </p>
            <div className="mt-9 flex justify-center sm:mt-10">
              <Button
                size="lg"
                className="landing-cta rounded-full"
                iconRight={<ArrowRight className="size-4" />}
                onClick={() => create()}
              >
                {t("landing.openStudio")}
              </Button>
            </div>
          </div>
        </div>
      </section>

      {/* Footer — V2 compact hairline layout, original Footer copy */}
      <footer className="border-t border-subtle">
        <div className={`${LANDING_CONTAINER} py-10 sm:py-12`}>
          <div className="flex flex-col justify-between gap-8 md:flex-row md:items-start">
            <div>
              <a
                href="#top"
                className="inline-flex w-fit items-center gap-2 text-base font-semibold tracking-tight text-foreground sm:text-lg"
              >
                <LogoMark className="size-6" />
                <span>Rookie</span>
              </a>
              <p className="mt-2.5 max-w-xs text-sm text-muted-foreground">
                {t("landing.footer.tagline")}
              </p>
            </div>

            <div className="flex flex-wrap gap-12 sm:gap-16">
              {(
                [
                  ["company", company],
                  ["social", social],
                ] as const
              ).map(([key, entries]) => (
                <div key={key}>
                  <h3 className="text-xs font-medium tracking-wider uppercase text-meta-foreground">
                    {t(`landing.footer.columns.${key}`)}
                  </h3>
                  <ul className="mt-3 space-y-2 text-sm text-muted-foreground">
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
          </div>

          <div className="mt-10 flex flex-wrap items-center justify-between gap-4 border-t border-subtle pt-6 text-xs text-meta-foreground">
            <p>{t("landing.footer.copyright", { year: new Date().getFullYear() })}</p>
            <a
              href="#top"
              className="inline-flex items-center gap-1.5 transition-colors hover:text-foreground"
            >
              <span>{t("landing.footer.backToTop")}</span>
              <ArrowUp className="size-3.5" />
            </a>
          </div>
        </div>
      </footer>
    </div>
  )
}
