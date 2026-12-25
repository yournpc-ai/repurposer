import { createFileRoute, Link, notFound, useHydrated, useNavigate } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import { Button } from "@/components/ui/button-clean"
import { ArrowLeft, Copy, Download } from "@/components/ui/icons"
import { useAuth } from "@/lib/auth-context"
import { fetchSharedOutput, type SharedOutputPublic } from "@/lib/outputShare"
import { SITE_URL } from "@/lib/publicSite"

export const Route = createFileRoute("/v/$token")({
  loader: async ({ params, abortController }) => {
    const video = await fetchSharedOutput(params.token, abortController.signal)
    if (!video) throw notFound()
    return { video }
  },
  head: ({ loaderData }) => {
    if (!loaderData) return {}
    const { video } = loaderData
    const title = `${video.title} · Rookie`
    const description = "Watch this video created with Rookie."
    const url = new URL(`/v/${encodeURIComponent(video.share_token)}`, SITE_URL)
    const image = new URL(video.poster_url || "/og.png", SITE_URL).href
    const videoHref = new URL(video.video_url, SITE_URL).href
    return {
      links: [{ rel: "canonical", href: url.href }],
      meta: [
        { title },
        { name: "description", content: description },
        { name: "robots", content: "noindex, nofollow" },
        { property: "og:type", content: "video.other" },
        { property: "og:url", content: url.href },
        { property: "og:title", content: video.title },
        { property: "og:description", content: description },
        { property: "og:video", content: videoHref },
        { property: "og:image", content: image },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: video.title },
        { name: "twitter:description", content: description },
        { name: "twitter:image", content: image },
      ],
    }
  },
  component: SharedVideoRoute,
  notFoundComponent: SharedVideoUnavailable,
})

function SharedVideoUnavailable() {
  const { t } = useTranslation()
  return (
    <main className="mx-auto flex min-h-svh max-w-xl flex-col justify-center gap-4 px-5 py-16">
      <h1 className="text-xl font-semibold">{t("workbench.share.unavailableTitle")}</h1>
      <p className="text-sm text-muted-foreground">{t("workbench.share.unavailableDesc")}</p>
      <div>
        <Link to="/" className="text-sm underline underline-offset-4">
          {t("nav.home")}
        </Link>
      </div>
    </main>
  )
}

function SharedVideoRoute() {
  const { video } = Route.useLoaderData()
  return <SharedVideoPage key={video.share_token} video={video} />
}

export function SharedVideoPage({ video }: { video: SharedOutputPublic }) {
  const { t } = useTranslation()
  const hydrated = useHydrated()
  const { isAuthenticated } = useAuth()
  const navigate = useNavigate()

  const homePath = isAuthenticated ? "/home" : "/"

  const metaParts = [
    video.duration_seconds
      ? t("workbench.movieDuration", {
          seconds: Math.round(video.duration_seconds * 10) / 10,
        })
      : null,
    video.aspect,
  ].filter(Boolean)

  const handleCopyLink = () => {
    if (!navigator.clipboard) return
    void navigator.clipboard.writeText(window.location.href).then(
      () => toast.success(t("workbench.share.linkCopied")),
      () => {},
    )
  }

  return (
    <main className="mx-auto flex min-h-svh max-w-5xl flex-col justify-center gap-5 px-4 py-8 sm:px-8">
      <div className="flex items-center justify-between gap-3">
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
          <span>{t("workbench.share.madeWithRookie")}</span>
        </a>
      </div>

      <video
        src={video.video_url}
        poster={video.poster_url ?? undefined}
        controls
        playsInline
        preload="metadata"
        aria-label={video.title}
        className="max-h-[70svh] w-full rounded-xl bg-black object-contain"
      />

      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <header className="min-w-0">
          <h1 className="truncate text-xl font-semibold tracking-tight sm:text-2xl">
            {video.title}
          </h1>
          {metaParts.length > 0 && (
            <p className="mt-1 text-xs text-muted-foreground">
              {metaParts.join(" · ")}
            </p>
          )}
        </header>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            icon={<Copy className="size-3.5" />}
            disabled={!hydrated}
            onClick={handleCopyLink}
          >
            {t("workbench.share.copyLink")}
          </Button>
          <a
            href={video.video_url}
            download
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex"
          >
            <Button
              type="button"
              variant="secondary"
              icon={<Download className="size-3.5" />}
            >
              {t("workbench.player.download")}
            </Button>
          </a>
          <Button
            type="button"
            disabled={!hydrated}
            onClick={() => void navigate({ to: homePath })}
          >
            {t("workbench.share.createWithRookie")}
          </Button>
        </div>
      </div>
    </main>
  )
}
