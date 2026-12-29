import { Link } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"

import { PublicSiteFooter, PublicSiteHeader } from "@/components/public/PublicSiteChrome"
import { LEGAL_CONFIG, LEGAL_ROUTES } from "@/lib/legal"

export interface LegalSection {
  id: string
  heading: string
  paragraphs: string[]
  bullets?: string[]
}

export function LegalDocumentPage({
  kind,
  title,
  subtitle,
  sections,
}: {
  kind: "terms" | "privacy"
  title: string
  subtitle: string
  sections: LegalSection[]
}) {
  const { i18n } = useTranslation()
  const isZh = (i18n.resolvedLanguage ?? i18n.language).startsWith("zh")

  return (
    <div className="min-h-svh bg-background text-foreground">
      <PublicSiteHeader
        currentPath={kind === "terms" ? "/terms" : "/privacy"}
        maxWidthClass="max-w-5xl"
      />

      <main className="mx-auto max-w-3xl px-5 py-12 sm:px-8 sm:py-16">
        <nav className="mb-8 flex items-center gap-4 text-xs sm:text-sm" aria-label="Legal navigation">
          <Link
            to={LEGAL_ROUTES.terms}
            className={
              kind === "terms"
                ? "font-medium text-foreground underline underline-offset-4"
                : "text-muted-foreground transition-colors hover:text-foreground"
            }
          >
            {isZh ? "服务条款" : "Terms of Service"}
          </Link>
          <Link
            to={LEGAL_ROUTES.privacy}
            className={
              kind === "privacy"
                ? "font-medium text-foreground underline underline-offset-4"
                : "text-muted-foreground transition-colors hover:text-foreground"
            }
          >
            {isZh ? "隐私政策" : "Privacy Policy"}
          </Link>
        </nav>
        <div className="border-b border-subtle pb-8">
          <p className="font-mono text-xs tracking-wider text-muted-foreground uppercase">
            {isZh ? `最后更新：${LEGAL_CONFIG.lastUpdated}` : `Last updated: ${LEGAL_CONFIG.lastUpdated}`}
          </p>
          <h1 className="mt-3 text-3xl font-semibold tracking-tight sm:text-4xl">{title}</h1>
          <p className="mt-3 text-sm leading-relaxed text-muted-foreground sm:text-base">{subtitle}</p>
        </div>

        <article className="mt-10 space-y-10">
          {sections.map((section) => (
            <section key={section.id} id={section.id} className="space-y-3">
              <h2 className="text-lg font-semibold tracking-tight text-foreground sm:text-xl">
                {section.heading}
              </h2>
              {section.paragraphs.map((p, idx) => (
                <p key={idx} className="text-sm leading-7 text-muted-foreground sm:text-[15px]">
                  {p}
                </p>
              ))}
              {section.bullets && section.bullets.length > 0 && (
                <ul className="list-disc space-y-2 pl-5 text-sm leading-7 text-muted-foreground sm:text-[15px]">
                  {section.bullets.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </article>

        <div className="mt-14 border-t border-subtle pt-6 text-xs text-muted-foreground">
          © {new Date().getFullYear()} {LEGAL_CONFIG.brandName} ·{" "}
          {isZh ? LEGAL_CONFIG.operatorNameZh : LEGAL_CONFIG.operatorNameEn}
        </div>
      </main>

      <PublicSiteFooter maxWidthClass="max-w-5xl" />
    </div>
  )
}
