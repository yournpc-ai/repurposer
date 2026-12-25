import { useMemo, useState } from "react"
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"

import { LogoMark } from "@/components/LogoMark"
import { Badge } from "@/components/ui/badge-clean"
import { Button } from "@/components/ui/button-clean"
import { Card, CardContent, CardHeader } from "@/components/ui/card-clean"
import { ArrowLeft, Play } from "@/components/ui/icons"
import { SegmentedControl, type SegmentOption } from "@/components/ui/segmented-control-clean"
import { useAuth } from "@/lib/auth-context"
import { fetchPublicShowcaseList, type PublicShowcaseEntry } from "@/lib/publicShowcase"
import { SITE_URL } from "@/lib/publicSite"

const GALLERY_TITLE = "Film Gallery — Rookie AI Video Editor"
const GALLERY_DESCRIPTION =
  "Watch real creator talking-head edits, product launch films, 3D motion explainers, and data stories edited with Rookie AI Video Editor."

type AspectFilter = "all" | "16:9" | "9:16"

function buildGalleryStructuredData(items: readonly PublicShowcaseEntry[]): string {
  const canonicalUrl = `${SITE_URL}/gallery`
  const graph = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "CollectionPage",
        "@id": `${canonicalUrl}#webpage`,
        url: canonicalUrl,
        name: GALLERY_TITLE,
        description: GALLERY_DESCRIPTION,
        isPartOf: { "@id": `${SITE_URL}/#website` },
        mainEntity: { "@id": `${canonicalUrl}#itemlist` },
      },
      {
        "@type": "ItemList",
        "@id": `${canonicalUrl}#itemlist`,
        name: "Rookie Showcase Films",
        numberOfItems: items.length,
        itemListElement: items.map((item, idx) => ({
          "@type": "ListItem",
          position: idx + 1,
          url: `${SITE_URL}/s/${encodeURIComponent(item.slug)}`,
          name: item.title,
        })),
      },
      {
        "@type": "BreadcrumbList",
        "@id": `${canonicalUrl}#breadcrumb`,
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Home", item: `${SITE_URL}/` },
          { "@type": "ListItem", position: 2, name: "Gallery", item: canonicalUrl },
        ],
      },
    ],
  }
  return JSON.stringify(graph).replace(/</g, "\\u003c")
}

export const Route = createFileRoute("/gallery")({
  loader: async ({ abortController }) => {
    const items = await fetchPublicShowcaseList(abortController.signal)
    return { items }
  },
  head: ({ loaderData }) => {
    const canonicalUrl = `${SITE_URL}/gallery`
    const items = loaderData?.items ?? []
    return {
      links: [{ rel: "canonical", href: canonicalUrl }],
      meta: [
        { title: GALLERY_TITLE },
        { name: "description", content: GALLERY_DESCRIPTION },
        { property: "og:type", content: "website" },
        { property: "og:site_name", content: "Rookie" },
        { property: "og:url", content: canonicalUrl },
        { property: "og:title", content: GALLERY_TITLE },
        { property: "og:description", content: GALLERY_DESCRIPTION },
        { property: "og:image", content: `${SITE_URL}/og.png` },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: GALLERY_TITLE },
        { name: "twitter:description", content: GALLERY_DESCRIPTION },
        { name: "twitter:image", content: `${SITE_URL}/og.png` },
      ],
      scripts: [
        {
          type: "application/ld+json",
          children: buildGalleryStructuredData(items),
        },
      ],
    }
  },
  component: GalleryPage,
})

function GalleryPage() {
  const { items } = Route.useLoaderData()
  const { t, i18n } = useTranslation()
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? "en").toLowerCase().startsWith("zh")
  const { isAuthenticated, setLoginOpen } = useAuth()
  const navigate = useNavigate()
  const [aspectFilter, setAspectFilter] = useState<AspectFilter>("all")

  const handleStart = () => {
    if (isAuthenticated) void navigate({ to: "/home" })
    else setLoginOpen(true)
  }

  const landscapeCount = useMemo(() => items.filter((i) => i.aspect === "16:9").length, [items])
  const portraitCount = useMemo(
    () => items.filter((i) => i.aspect === "9:16" || i.aspect === "4:5").length,
    [items],
  )

  const filterOptions = useMemo<SegmentOption<AspectFilter>[]>(
    () => [
      { value: "all", label: isZh ? "全部" : "All", count: items.length },
      { value: "16:9", label: isZh ? "横屏 16:9" : "16:9", count: landscapeCount },
      { value: "9:16", label: isZh ? "竖屏 9:16" : "9:16", count: portraitCount },
    ],
    [isZh, items.length, landscapeCount, portraitCount],
  )

  const visibleItems = useMemo(() => {
    if (aspectFilter === "all") return items
    if (aspectFilter === "9:16") {
      return items.filter((item) => item.aspect === "9:16" || item.aspect === "4:5")
    }
    return items.filter((item) => item.aspect === aspectFilter)
  }, [aspectFilter, items])

  return (
    <div className="min-h-svh bg-background text-foreground">
      <header className="border-b border-border/60">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-5 py-4 sm:px-8">
          <div className="flex items-center gap-3">
            <Link
              to="/"
              className="inline-flex items-center gap-2 text-sm font-semibold tracking-tight text-foreground transition-opacity hover:opacity-80"
            >
              <LogoMark className="size-5" />
              <span>Rookie</span>
            </Link>
            <span className="text-border">/</span>
            <span className="text-sm text-muted-foreground">
              {t("landing.footerItems.gallery")}
            </span>
          </div>
          <div className="flex items-center gap-3">
            <Link
              to="/mcp"
              className="hidden text-sm text-muted-foreground transition-colors hover:text-foreground sm:inline-flex"
            >
              {t("landing.footerItems.mcp")}
            </Link>
            <Button variant="primary" size="sm" onClick={handleStart}>
              {isZh ? "开始创作" : "Get started"}
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-5 py-12 sm:px-8 sm:py-16">
        <div className="mb-10 flex flex-col gap-6 sm:flex-row sm:items-end sm:justify-between">
          <div className="max-w-2xl">
            <Link
              to="/"
              className="mb-5 inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
            >
              <ArrowLeft className="size-4" />
              <span>{t("nav.home")}</span>
            </Link>
            <h1 className="text-3xl font-normal tracking-[-0.03em] sm:text-4xl">
              {isZh ? "Rookie 真实成片画廊" : "Films edited with Rookie"}
            </h1>
            <p className="mt-3 text-base leading-relaxed text-muted-foreground">
              {isZh
                ? "创作者口播与高能混剪、产品发布与商业广告、3D 动效与数据科普——点开任意作品观看完整成片并制作同款。"
                : "Creator cuts and talking-head edits, product launches and ads, 3D motion explainers and data stories—open any film to watch in full and make a similar cut."}
            </p>
          </div>

          <SegmentedControl
            variant="tray"
            size="sm"
            aria-label={isZh ? "按画幅筛选成片" : "Filter films by aspect ratio"}
            options={filterOptions}
            value={aspectFilter}
            onChange={setAspectFilter}
          />
        </div>

        <ul className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {visibleItems.map((item) => {
            const title = isZh ? item.titleZh || item.title : item.title
            const tag = isZh ? item.styleTagZh || item.styleTag : item.styleTag
            return (
              <Card key={item.slug} as="li" interactive className="overflow-hidden">
                <div className="relative aspect-video w-full overflow-hidden rounded-[calc(var(--aui-radius-lg)-4px)] bg-muted">
                  {item.poster ? (
                    <img
                      src={item.poster}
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
                  titleAs="h2"
                  title={
                    <Link to="/s/$slug" params={{ slug: item.slug }}>
                      {title}
                    </Link>
                  }
                  description={tag}
                  action={
                    <Badge tone="neutral" size="sm">
                      {item.aspect}
                    </Badge>
                  }
                />
                {item.isTemplate && (
                  <CardContent>
                    <Badge tone="info" size="sm">
                      {t("recipes.shelf.template")}
                    </Badge>
                  </CardContent>
                )}
              </Card>
            )
          })}
        </ul>
      </main>

      <footer className="border-t border-border/60">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-5 py-8 text-sm text-muted-foreground sm:px-8">
          <Link to="/" className="transition-colors hover:text-foreground">
            Rookie
          </Link>
          <div className="flex items-center gap-6">
            <Link to="/mcp" className="transition-colors hover:text-foreground">
              {t("landing.footerItems.mcp")}
            </Link>
            <Link to="/terms" className="transition-colors hover:text-foreground">
              {t("landing.footerItems.terms")}
            </Link>
            <Link to="/privacy" className="transition-colors hover:text-foreground">
              {t("landing.footerItems.privacy")}
            </Link>
          </div>
        </div>
      </footer>
    </div>
  )
}
