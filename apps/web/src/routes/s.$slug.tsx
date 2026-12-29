import { createFileRoute, Link, notFound, useHydrated, useNavigate } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import { PublicSiteFooter, PublicSiteHeader } from "@/components/public/PublicSiteChrome"
import { Button } from "@/components/ui/button-clean"
import { ArrowLeft, Copy, Play } from "@/components/ui/icons"
import { HolidayRevealStage, isHolidayDemo } from "@/components/showcase/HolidayRevealStage"
import { useAuth } from "@/lib/auth-context"
import { stageLandingCreate } from "@/lib/landingCreate"
import {
  fetchPublicShowcaseList,
  selectRelatedShowcases,
  type PublicShowcaseEntry,
} from "@/lib/publicShowcase"
import { SITE_URL } from "@/lib/publicSite"
import { fetchShowcaseDemo, type Demo } from "@/lib/showcase"

function buildShowcaseStructuredData(
  demo: Demo,
  url: string,
  image: string,
  videoHref: string,
): string {
  const title = demo.title
  const description = demo.styleTag
    ? `${title} — ${demo.styleTag}, edited with Rookie AI Video Editor.`
    : `${title} — edited with Rookie AI Video Editor.`
  const graph = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "VideoObject",
        "@id": `${url}#video`,
        name: title,
        description,
        thumbnailUrl: image,
        contentUrl: videoHref,
        embedUrl: url,
        uploadDate: "2026-12-09",
        publisher: { "@id": `${SITE_URL}/#organization` },
      },
      {
        "@type": "BreadcrumbList",
        "@id": `${url}#breadcrumb`,
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Home", item: `${SITE_URL}/` },
          { "@type": "ListItem", position: 2, name: "Gallery", item: `${SITE_URL}/gallery` },
          { "@type": "ListItem", position: 3, name: title, item: url },
        ],
      },
    ],
  }
  return JSON.stringify(graph).replace(/</g, "\\u003c")
}

export const Route = createFileRoute("/s/$slug")({
  loader: async ({ params, abortController }) => {
    const [demo, allDemos] = await Promise.all([
      fetchShowcaseDemo(params.slug, abortController.signal),
      fetchPublicShowcaseList(abortController.signal).catch(() => [] as PublicShowcaseEntry[]),
    ])
    if (!demo) throw notFound()
    const related = selectRelatedShowcases(allDemos, demo.slug, 6)
    return { demo, related }
  },
  head: ({ loaderData, matches }) => {
    if (!loaderData) return {}
    const { demo } = loaderData
    const root = matches.find((match) => (match.routeId as string) === "__root__")
    const zh = (root?.loaderData as { lang?: string } | undefined)?.lang === "zh"
    const title = zh ? demo.titleZh || demo.title : demo.title
    const tag = zh ? demo.styleTagZh || demo.styleTag : demo.styleTag
    const description = tag
      ? zh
        ? `${title} · ${tag} — 使用 Rookie AI 视频剪辑师制作。`
        : `${title} — ${tag}, edited with Rookie AI Video Editor.`
      : `${title} — Rookie AI Video Editor`
    const url = new URL(`/s/${encodeURIComponent(demo.slug)}`, SITE_URL)
    const image = new URL(demo.poster || "/og.png", SITE_URL).href
    const videoHref = new URL(demo.src, SITE_URL).href
    return {
      links: [{ rel: "canonical", href: url.href }],
      meta: [
        { title: `${title} · Rookie` },
        { name: "description", content: description },
        { property: "og:type", content: "video.other" },
        { property: "og:site_name", content: "Rookie" },
        { property: "og:url", content: url.href },
        { property: "og:title", content: title },
        { property: "og:description", content: description },
        { property: "og:video", content: videoHref },
        { property: "og:image", content: image },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: title },
        { name: "twitter:description", content: description },
        { name: "twitter:image", content: image },
      ],
      scripts: [
        {
          type: "application/ld+json",
          children: buildShowcaseStructuredData(demo, url.href, image, videoHref),
        },
      ],
    }
  },
  component: ShowcaseRoute,
  notFoundComponent: Unavailable,
})

function Unavailable() {
  const { t } = useTranslation()
  return (
    <main className="mx-auto max-w-xl space-y-4 px-5 py-16">
      <h1>{t("recipes.shelf.unavailable")}</h1>
      <Link to="/" className="underline">{t("nav.home")}</Link>
    </main>
  )
}

function ShowcaseRoute() {
  const { demo, related } = Route.useLoaderData()
  return <ShowcasePage key={demo.slug} demo={demo} related={related} />
}

export function ShowcasePage({
  demo,
  related = [],
}: {
  demo: Demo
  related?: readonly PublicShowcaseEntry[]
}) {
  const { t, i18n } = useTranslation()
  const zh = (i18n.resolvedLanguage ?? i18n.language).startsWith("zh")
  const title = zh ? demo.titleZh || demo.title : demo.title
  const tag = zh ? demo.styleTagZh || demo.styleTag : demo.styleTag
  const hydrated = useHydrated()
  const { isAuthenticated, setLoginOpen } = useAuth()
  const navigate = useNavigate()

  const handleMakeSimilar = () => {
    stageLandingCreate({ referenceDemoSlug: demo.slug })
    if (isAuthenticated) void navigate({ to: "/home" })
    else setLoginOpen(true)
  }

  const handleCopyLink = () => {
    if (!navigator.clipboard) return
    void navigator.clipboard.writeText(window.location.href).then(
      () => toast.success(t("recipes.shelf.linkCopied")),
      () => {},
    )
  }

  const homePath = isAuthenticated ? "/home" : "/"

  return (
    <div className="min-h-svh bg-background text-foreground">
      <PublicSiteHeader currentPath="/gallery" maxWidthClass="max-w-5xl" />
      <main className="mx-auto flex max-w-5xl flex-col gap-5 px-5 py-8 sm:px-8 sm:py-10">
        <div className="flex items-center justify-between gap-4">
          <a
            href={homePath}
            onClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
              event.preventDefault()
              void navigate({ to: homePath })
            }}
            className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
          >
            <ArrowLeft className="size-4" />
            {t("nav.home")}
          </a>
          <Link
            to="/gallery"
            className="text-sm text-muted-foreground transition-colors hover:text-foreground"
          >
            {t("landing.footerItems.gallery")}
          </Link>
        </div>
      {isHolidayDemo(demo) ? (
        <HolidayRevealStage
          demo={demo}
          title={title}
          tag={tag}
          hydrated={hydrated}
          onUseTemplate={handleMakeSimilar}
          onCopyLink={handleCopyLink}
        />
      ) : (
        <>
          <video src={demo.src} poster={demo.poster} controls playsInline preload="metadata"
            aria-label={title} className="max-h-[68svh] w-full rounded-lg bg-media-scrim object-contain" />
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <header className="min-w-0">
              <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
              {tag && <p className="mt-1 text-sm text-muted-foreground">{tag}</p>}
            </header>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <Button type="button" variant="secondary" icon={<Copy />} disabled={!hydrated} onClick={handleCopyLink}>
                {t("recipes.shelf.copyLink")}
              </Button>
              <Button type="button" disabled={!hydrated} onClick={handleMakeSimilar}>
                {t(demo.templateId || demo.templateReference ? "recipes.shelf.useTemplate" : "recipes.shelf.makeSimilar")}
              </Button>
            </div>
          </div>
        </>
      )}

      {related.length > 0 && (
        <section
          aria-labelledby="more-films-heading"
          className="mt-8 border-t border-subtle pt-8"
        >
          <div className="mb-4 flex items-baseline justify-between gap-4">
            <h2 id="more-films-heading" className="text-base font-medium tracking-tight">
              {zh ? "更多成片" : "More films"}
            </h2>
            <Link
              to="/gallery"
              className="text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              {zh ? "查看全部 →" : "View all →"}
            </Link>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {related.map((item) => {
              const itemTitle = zh ? item.titleZh || item.title : item.title
              const itemTag = zh ? item.styleTagZh || item.styleTag : item.styleTag
              return (
                <Link
                  key={item.slug}
                  to="/s/$slug"
                  params={{ slug: item.slug }}
                  className="group flex flex-col overflow-hidden rounded-lg border border-subtle bg-card transition-colors hover:bg-accent"
                >
                  <div className="relative aspect-video w-full overflow-hidden bg-muted">
                    {item.poster ? (
                      <img
                        src={item.poster}
                        alt={itemTitle}
                        loading="lazy"
                        className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                      />
                    ) : (
                      <div className="flex size-full items-center justify-center text-muted-foreground">
                        <Play className="size-5" />
                      </div>
                    )}
                  </div>
                  <div className="p-3">
                    <p className="truncate text-sm font-medium text-foreground">{itemTitle}</p>
                    {itemTag && (
                      <p className="mt-0.5 truncate text-xs text-muted-foreground">{itemTag}</p>
                    )}
                  </div>
                </Link>
              )
            })}
          </div>
        </section>
      )}
      </main>
      <PublicSiteFooter maxWidthClass="max-w-5xl" />
    </div>
  )
}
