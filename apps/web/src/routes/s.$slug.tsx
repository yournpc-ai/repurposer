import { createFileRoute, Link, notFound, useHydrated, useNavigate } from "@tanstack/react-router"
import { getRouterInstance } from "@tanstack/react-start"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import { Button } from "@/components/ui/button-clean"
import { ArrowLeft, Copy } from "@/components/ui/icons"
import { HolidayRevealStage, isHolidayDemo } from "@/components/showcase/HolidayRevealStage"
import { useAuth } from "@/lib/auth-context"
import { stageLandingCreate } from "@/lib/landingCreate"
import { fetchShowcaseDemo, type Demo } from "@/lib/showcase"

export const Route = createFileRoute("/s/$slug")({
  loader: async ({ params, abortController }) => {
    const demo = await fetchShowcaseDemo(params.slug, abortController.signal)
    if (!demo) throw notFound()
    return { demo, origin: (await getRouterInstance()).origin }
  },
  head: ({ loaderData, matches }) => {
    if (!loaderData) return {}
    const { demo, origin } = loaderData
    const root = matches.find((match) => (match.routeId as string) === "__root__")
    const zh = (root?.loaderData as { lang?: string } | undefined)?.lang === "zh"
    const title = zh ? demo.titleZh || demo.title : demo.title
    const description = (zh ? demo.styleTagZh || demo.styleTag : demo.styleTag) || title
    const url = new URL(`/s/${encodeURIComponent(demo.slug)}`, origin)
    const image = new URL(demo.poster || "/og.png", url).href
    return {
      links: [{ rel: "canonical", href: url.href }],
      meta: [
        { title }, { name: "description", content: description },
        { property: "og:type", content: "video.other" },
        { property: "og:url", content: url.href },
        { property: "og:title", content: title },
        { property: "og:description", content: description },
        { property: "og:video", content: new URL(demo.src, url).href },
        { property: "og:image", content: image },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: title },
        { name: "twitter:description", content: description },
        { name: "twitter:image", content: image },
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
  const { demo } = Route.useLoaderData()
  return <ShowcasePage key={demo.slug} demo={demo} />
}

export function ShowcasePage({ demo }: { demo: Demo }) {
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
    <main className="mx-auto flex min-h-svh max-w-5xl flex-col justify-center gap-5 px-4 py-8 sm:px-8">
      <div>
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
    </main>
  )
}
