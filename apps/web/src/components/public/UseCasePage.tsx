import { useMemo, useState } from "react"
import { Link, useNavigate } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"

import {
  PublicFaqAccordion,
  PublicSiteFooter,
  PublicSiteHeader,
} from "@/components/public/PublicSiteChrome"
import { Badge } from "@/components/ui/badge-clean"
import { BlurCrossfade } from "@/components/ui/blur-crossfade"
import { Breadcrumb } from "@/components/ui/breadcrumb-clean"
import { Button } from "@/components/ui/button-clean"
import { Card, CardContent, CardHeader } from "@/components/ui/card-clean"
import { ArrowUpRight, Check, Play } from "@/components/ui/icons"
import { NumberTicker } from "@/components/ui/number-ticker"
import { SegmentedControl, type SegmentOption } from "@/components/ui/segmented-control-clean"
import { useAuth } from "@/lib/auth-context"
import { stageLandingCreate } from "@/lib/landingCreate"
import type { PublicShowcaseEntry } from "@/lib/publicShowcase"
import { SITE_URL } from "@/lib/publicSite"
import { USE_CASE_LIST, type UseCaseSpec } from "@/lib/useCases"

export function buildUseCaseStructuredData(
  spec: UseCaseSpec,
  films: readonly PublicShowcaseEntry[],
): string {
  const canonicalUrl = `${SITE_URL}${spec.path}`
  const graph = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebPage",
        "@id": `${canonicalUrl}#webpage`,
        url: canonicalUrl,
        name: spec.seoTitle,
        description: spec.seoDescription,
        inLanguage: "en-US",
        isPartOf: { "@id": `${SITE_URL}/#website` },
        about: { "@id": `${SITE_URL}/#software` },
      },
      ...(films.length > 0
        ? [
            {
              "@type": "ItemList",
              "@id": `${canonicalUrl}#films`,
              name: `${spec.navTitleEn} — Rookie Showcase Films`,
              numberOfItems: films.length,
              itemListElement: films.map((film, idx) => ({
                "@type": "ListItem",
                position: idx + 1,
                url: `${SITE_URL}/s/${encodeURIComponent(film.slug)}`,
                name: film.title,
              })),
            },
          ]
        : []),
      {
        "@type": "FAQPage",
        "@id": `${canonicalUrl}#faq`,
        mainEntity: spec.faqsEn.map((item) => ({
          "@type": "Question",
          name: item.q,
          acceptedAnswer: { "@type": "Answer", text: item.a },
        })),
      },
      {
        "@type": "BreadcrumbList",
        "@id": `${canonicalUrl}#breadcrumb`,
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Home", item: `${SITE_URL}/` },
          { "@type": "ListItem", position: 2, name: spec.navTitleEn, item: canonicalUrl },
        ],
      },
    ],
  }
  return JSON.stringify(graph).replace(/</g, "\\u003c")
}

export function buildUseCaseHead(
  spec: UseCaseSpec,
  films: readonly PublicShowcaseEntry[] = [],
) {
  const canonicalUrl = `${SITE_URL}${spec.path}`
  return {
    links: [{ rel: "canonical", href: canonicalUrl }],
    meta: [
      { title: spec.seoTitle },
      { name: "description", content: spec.seoDescription },
      { property: "og:type", content: "website" },
      { property: "og:site_name", content: "Rookie" },
      { property: "og:url", content: canonicalUrl },
      { property: "og:title", content: spec.seoTitle },
      { property: "og:description", content: spec.seoDescription },
      { property: "og:image", content: `${SITE_URL}/og.png` },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:title", content: spec.seoTitle },
      { name: "twitter:description", content: spec.seoDescription },
      { name: "twitter:image", content: `${SITE_URL}/og.png` },
    ],
    scripts: [
      {
        type: "application/ld+json",
        children: buildUseCaseStructuredData(spec, films),
      },
    ],
  }
}

export function selectUseCaseFilms(
  all: readonly PublicShowcaseEntry[],
  featuredSlugs: readonly string[],
): PublicShowcaseEntry[] {
  const bySlug = new Map(all.map((item) => [item.slug, item]))
  const picked: PublicShowcaseEntry[] = []
  for (const slug of featuredSlugs) {
    const match = bySlug.get(slug)
    if (match) picked.push(match)
  }
  return picked.length > 0 ? picked : all.slice(0, 3)
}

export function UseCasePage({
  spec,
  films,
}: {
  spec: UseCaseSpec
  films: readonly PublicShowcaseEntry[]
}) {
  const { t, i18n } = useTranslation()
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? "en").toLowerCase().startsWith("zh")
  const { isAuthenticated, setLoginOpen } = useAuth()
  const navigate = useNavigate()
  const [activeStepId, setActiveStepId] = useState(spec.steps[0].id)

  const stepOptions = useMemo<SegmentOption<string>[]>(
    () =>
      spec.steps.map((step) => ({
        value: step.id,
        label: isZh ? step.tabZh : step.tabEn,
      })),
    [spec.steps, isZh],
  )

  const activeStep = useMemo(
    () => spec.steps.find((s) => s.id === activeStepId) ?? spec.steps[0],
    [spec.steps, activeStepId],
  )

  const handleTryWorkflow = () => {
    stageLandingCreate({ prompt: isZh ? spec.starterPromptZh : spec.starterPromptEn })
    if (isAuthenticated) void navigate({ to: "/home" })
    else setLoginOpen(true)
  }

  const highlights = isZh ? spec.highlightsZh : spec.highlightsEn
  const faqs = isZh ? spec.faqsZh : spec.faqsEn
  const siblingCases = USE_CASE_LIST.filter((c) => c.slug !== spec.slug)

  return (
    <div className="min-h-svh bg-background text-foreground">
      <PublicSiteHeader currentPath={spec.path} maxWidthClass="max-w-5xl" />

      <main className="mx-auto max-w-5xl space-y-16 px-5 py-12 sm:px-8 sm:py-16">
        {/* Hero */}
        <section className="space-y-6">
          <Breadcrumb
            separator="chevron"
            items={[
              {
                label: t("nav.home"),
                href: "/",
                onClick: (e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
                  e.preventDefault()
                  void navigate({ to: "/" })
                },
              },
              { label: t("landing.publicNav.useCases") },
              { label: isZh ? spec.navTitleZh : spec.navTitleEn },
            ]}
          />

          <Badge tone="neutral" size="md">
            {isZh ? spec.badgeZh : spec.badgeEn}
          </Badge>

          <h1 className="max-w-3xl text-3xl font-normal tracking-[-0.03em] sm:text-4xl">
            {isZh ? spec.headlineZh : spec.headlineEn}
          </h1>

          <p className="max-w-2xl text-base leading-relaxed text-muted-foreground">
            {isZh ? spec.leadZh : spec.leadEn}
          </p>

          <div className="flex flex-wrap items-center gap-3">
            <Button variant="primary" onClick={handleTryWorkflow}>
              {isZh ? "用这个工作流开始过稿" : "Start this workflow in Studio"}
            </Button>
            <Link to="/gallery">
              <Button variant="secondary" iconRight={<ArrowUpRight className="size-3.5" />}>
                {t("landing.footerItems.gallery")}
              </Button>
            </Link>
          </div>

          {/* AffectUI NumberTicker Metrics */}
          <div className="grid grid-cols-3 gap-4 border-t border-subtle pt-6">
            {spec.metrics.map((metric, idx) => (
              <div key={metric.labelEn} className="space-y-1">
                <div className="font-mono text-2xl font-normal tracking-tight text-foreground tabular-nums">
                  {metric.prefix ?? ""}
                  <NumberTicker value={metric.value} duration={750} delay={idx * 70} />
                  {(isZh ? metric.suffixZh : metric.suffixEn) && (
                    <span className="ml-0.5 text-sm text-muted-foreground">
                      {isZh ? metric.suffixZh : metric.suffixEn}
                    </span>
                  )}
                </div>
                <div className="text-xs text-muted-foreground">
                  {isZh ? metric.labelZh : metric.labelEn}
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Real Rendered Showcase Films for this Use Case */}
        {films.length > 0 && (
          <section aria-labelledby="uc-films-heading" className="space-y-5">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="space-y-1">
                <h2 id="uc-films-heading" className="text-xl font-normal tracking-[-0.02em] sm:text-2xl">
                  {isZh ? "真实成片案例" : "Real films built with this workflow"}
                </h2>
                <p className="text-sm text-muted-foreground">
                  {isZh
                    ? "点开任意成片观看完整视频并一键拍同款。"
                    : "Open any film to watch in full and remix with your own assets."}
                </p>
              </div>
              <Link
                to="/gallery"
                className="text-xs text-muted-foreground transition-colors hover:text-foreground"
              >
                {isZh ? "浏览全部成片 →" : "Browse full gallery →"}
              </Link>
            </div>

            <ul className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {films.map((film) => {
                const title = isZh ? film.titleZh || film.title : film.title
                const tag = isZh ? film.styleTagZh || film.styleTag : film.styleTag
                return (
                  <Card key={film.slug} as="li" interactive className="overflow-hidden">
                    <div className="relative aspect-video w-full overflow-hidden rounded-[calc(var(--aui-radius-lg)-4px)] bg-muted">
                      {film.poster ? (
                        <img
                          src={film.poster}
                          alt={title}
                          loading="lazy"
                          className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                        />
                      ) : (
                        <div className="flex size-full items-center justify-center bg-muted text-muted-foreground">
                          <Play className="size-6" />
                        </div>
                      )}
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute right-2.5 bottom-2.5 inline-flex size-8 items-center justify-center rounded-full bg-black/70 text-white backdrop-blur-xs"
                      >
                        <Play className="ml-0.5 size-3.5 fill-current" />
                      </span>
                    </div>
                    <CardHeader
                      titleAs="h3"
                      title={
                        <Link to="/s/$slug" params={{ slug: film.slug }}>
                          {title}
                        </Link>
                      }
                      description={tag}
                      action={
                        <Badge tone="neutral" size="sm">
                          {film.aspect}
                        </Badge>
                      }
                    />
                  </Card>
                )
              })}
            </ul>
          </section>
        )}

        {/* Interactive 3-Step Workflow — AffectUI SegmentedControl + BlurCrossfade */}
        <section aria-labelledby="uc-steps-heading" className="space-y-5">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div className="space-y-1">
              <h2 id="uc-steps-heading" className="text-xl font-normal tracking-[-0.02em] sm:text-2xl">
                {isZh ? "Rookie 怎么完成这类片子" : "How Rookie handles this workflow"}
              </h2>
              <p className="text-sm text-muted-foreground">
                {isZh
                  ? "从素材取证、编导过稿到局部精修，每一步你都看得见、改得动。"
                  : "From intake and pre-approval script to frame-level revisions—every step stays transparent."}
              </p>
            </div>
            <SegmentedControl
              variant="tray"
              size="sm"
              aria-label={isZh ? "查看制作步骤" : "Inspect workflow step"}
              options={stepOptions}
              value={activeStepId}
              onChange={setActiveStepId}
            />
          </div>

          <Card>
            <CardContent className="p-6">
              <BlurCrossfade id={`${activeStep.id}-${isZh ? "zh" : "en"}`} duration={340} blur={7}>
                <div className="space-y-3">
                  <h3 className="text-base font-medium text-foreground">
                    {isZh ? activeStep.titleZh : activeStep.titleEn}
                  </h3>
                  <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">
                    {isZh ? activeStep.bodyZh : activeStep.bodyEn}
                  </p>
                  <div className="inline-flex items-center gap-2 rounded-md bg-muted px-3 py-1.5 text-xs text-muted-foreground">
                    <Check className="size-3.5 shrink-0 text-success" />
                    <span>{isZh ? activeStep.detailZh : activeStep.detailEn}</span>
                  </div>
                </div>
              </BlurCrossfade>
            </CardContent>
          </Card>

          {/* SSR-complete 3-column summary so all highlights are immediately scannable */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {highlights.map((item) => (
              <Card key={item.title}>
                <CardHeader titleAs="h3" title={item.title} />
                <CardContent>
                  <p className="text-sm leading-relaxed text-muted-foreground">{item.body}</p>
                </CardContent>
              </Card>
            ))}
          </div>
        </section>

        {/* FAQ */}
        <section aria-labelledby="uc-faq-heading" className="space-y-4 border-t border-subtle pt-10">
          <h2 id="uc-faq-heading" className="text-xl font-normal tracking-[-0.02em] sm:text-2xl">
            {isZh ? "场景常见问题" : "Frequently Asked Questions"}
          </h2>
          <PublicFaqAccordion items={faqs} />
        </section>

        {/* Sibling Use-Case Cross-links */}
        <section className="flex flex-col items-start justify-between gap-4 rounded-xl border border-subtle bg-card p-6 sm:flex-row sm:items-center">
          <div className="space-y-1">
            <h2 className="text-base font-medium">
              {isZh ? "探索更多 Rookie 剪辑场景" : "Explore other Rookie editing workflows"}
            </h2>
            <p className="text-sm text-muted-foreground">
              {isZh
                ? "同一套 AI 原生引擎与 LiveBench 审片台，适配从发布会大片到五秒换镜。"
                : "One AI-native engine and LiveBench review studio—from launch films to 5-second UI swaps."}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {siblingCases.map((other) => (
              <Link key={other.slug} to={other.path}>
                <Button variant="ghost" size="sm">
                  {isZh ? other.navTitleZh : other.navTitleEn}
                </Button>
              </Link>
            ))}
          </div>
        </section>
      </main>

      <PublicSiteFooter maxWidthClass="max-w-5xl" />
    </div>
  )
}
