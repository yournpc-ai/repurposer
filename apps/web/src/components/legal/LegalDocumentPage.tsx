import { Link } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"

import { LogoMark } from "@/components/LogoMark"
import { Button } from "@/components/ui/button-clean"
import { ArrowLeft } from "@/components/ui/icons"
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

  const toggleLanguage = () => {
    void i18n.changeLanguage(isZh ? "en" : "zh")
  }

  return (
    <div className="min-h-svh bg-background text-foreground">
      <header className="sticky top-0 z-30 border-b border-subtle bg-background">
        <div className="mx-auto flex h-14 max-w-4xl items-center justify-between gap-4 px-5 sm:px-8">
          <div className="flex items-center gap-4">
            <Link
              to="/"
              className="inline-flex items-center gap-2 text-sm font-medium text-foreground transition-opacity hover:opacity-80"
            >
              <LogoMark className="size-6" />
              <span>{LEGAL_CONFIG.brandName}</span>
            </Link>
            <span className="text-muted-foreground">/</span>
            <nav className="flex items-center gap-3 text-xs sm:text-sm" aria-label="Legal navigation">
              <Link
                to={LEGAL_ROUTES.terms}
                className={
                  kind === "terms"
                    ? "font-medium text-foreground"
                    : "text-muted-foreground transition-colors hover:text-foreground"
                }
              >
                {isZh ? "服务条款" : "Terms"}
              </Link>
              <Link
                to={LEGAL_ROUTES.privacy}
                className={
                  kind === "privacy"
                    ? "font-medium text-foreground"
                    : "text-muted-foreground transition-colors hover:text-foreground"
                }
              >
                {isZh ? "隐私政策" : "Privacy"}
              </Link>
            </nav>
          </div>

          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" onClick={toggleLanguage}>
              {isZh ? "EN" : "中文"}
            </Button>
            <Link
              to="/"
              className="inline-flex items-center gap-1.5 px-2 text-xs text-muted-foreground transition-colors hover:text-foreground sm:text-sm"
            >
              <ArrowLeft className="size-3.5" />
              <span>{isZh ? "返回首页" : "Home"}</span>
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-5 py-12 sm:px-8 sm:py-16">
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

        <footer className="mt-14 border-t border-subtle pt-6 text-xs text-muted-foreground">
          © {new Date().getFullYear()} {LEGAL_CONFIG.brandName} ·{" "}
          {isZh ? LEGAL_CONFIG.operatorNameZh : LEGAL_CONFIG.operatorNameEn}
        </footer>
      </main>
    </div>
  )
}
