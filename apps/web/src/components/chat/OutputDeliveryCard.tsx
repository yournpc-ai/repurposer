import { useEffect, useState } from "react"
import { Image, PanelRight, Play, Video } from "@/components/ui/icons"
import { useTranslation } from "react-i18next"

import { anchorCardOf, anchorLabel, isChatVideoOutput } from "@/lib/anchorCards"
import { authorizePlayback, playbackPath, toAbsoluteUrl } from "@/lib/api"
import { downloadOutputPoster, useOutputPoster } from "@/lib/outputPoster"
import { outputAspect } from "@/lib/outputAspect"
import { cn, formatDuration } from "@/lib/utils"
import type { Output } from "@/lib/types"

export function OutputPosterImage({
  output,
  className,
}: {
  output: Output
  className?: string
}) {
  const poster = useOutputPoster(output)
  if (poster) {
    return <img src={poster} alt="" className={cn("h-full w-full object-contain", className)} />
  }
  return (
    <span className={cn("flex h-full w-full items-center justify-center bg-muted text-muted-foreground", className)}>
      <Video className="h-6 w-6" />
    </span>
  )
}

/** Playable hero delivery card in chat, with one-click popout to the single Workbench Movie stage. */
export function OutputDeliveryCard({
  output,
  onOpen,
}: {
  output: Output
  onOpen: (outputId: string) => void
}) {
  const { t } = useTranslation()
  const poster = useOutputPoster(output)
  const [playing, setPlaying] = useState(false)
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(null)
  const [resolving, setResolving] = useState(false)

  useEffect(() => {
    setPlaying(false)
    setResolvedUrl(null)
    setResolving(false)
  }, [output.id])

  if (!isChatVideoOutput(output)) return null
  const card = anchorCardOf(output)
  const typeWord = t(`chat.anchorCards.types.${output.type}`, { defaultValue: output.type })
  const label = anchorLabel(card, typeWord, null)
  const aspect = outputAspect(output)
  const portrait = aspect < 1
  const rawVideoUrl = toAbsoluteUrl(card.videoUrl)

  const handlePlay = async () => {
    if (!rawVideoUrl) {
      onOpen(output.id)
      return
    }
    const privatePath = playbackPath(rawVideoUrl)
    if (!privatePath) {
      setResolvedUrl(rawVideoUrl)
      setPlaying(true)
      return
    }
    if (resolving) return
    setResolving(true)
    try {
      const auth = await authorizePlayback(privatePath)
      setResolvedUrl(auth.url)
      setPlaying(true)
    } catch {
      onOpen(output.id)
    } finally {
      setResolving(false)
    }
  }

  const handleOpenWorkbench = () => {
    setPlaying(false)
    onOpen(output.id)
  }

  return (
    <div className={cn(portrait ? "w-fit max-w-full" : "w-full max-w-[520px]")}>
      <div
        data-output-id={output.id}
        className={cn(
          "group relative overflow-hidden rounded-lg bg-muted shadow-xs",
          "after:pointer-events-none after:absolute after:inset-0 after:rounded-lg after:ring-1 after:ring-inset after:ring-black/8 dark:after:ring-white/10",
          portrait ? "h-80 max-w-full" : "w-full",
        )}
      >
        <div className={cn("relative", portrait ? "h-full" : "w-full")} style={{ aspectRatio: aspect }}>
          {playing && resolvedUrl ? (
            <video
              src={resolvedUrl}
              poster={poster ?? undefined}
              controls
              autoPlay
              playsInline
              className="block h-full w-full rounded-lg bg-muted object-cover"
            />
          ) : (
            <button
              type="button"
              disabled={resolving}
              aria-label={t(rawVideoUrl ? "chat.anchorCards.play" : "chat.anchorCards.view", { name: label })}
              onClick={() => void handlePlay()}
              className="relative block h-full w-full rounded-lg text-left focus-visible:outline-2 focus-visible:outline-ring/30"
            >
              <OutputPosterImage output={output} className="rounded-lg object-cover" />
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/55 via-black/10 to-transparent"
              />
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 flex items-center justify-center"
              >
                <span className="flex h-12 w-12 items-center justify-center rounded-full bg-black/55 text-white shadow-md ring-1 ring-white/25 backdrop-blur-md transition-transform group-hover:scale-105 group-focus-visible:scale-105 motion-reduce:transition-none">
                  <Play className="ml-0.5 h-5 w-5 fill-current" />
                </span>
              </span>
              <span className="pointer-events-none absolute right-3 bottom-2.5 left-3 flex items-center justify-between gap-2">
                <span className="truncate text-[13px] font-medium text-white drop-shadow-xs">
                  {label}
                </span>
                {card.durationSec != null ? (
                  <span className="shrink-0 rounded-md bg-black/60 px-1.5 py-0.5 font-mono text-[11px] leading-4 text-white backdrop-blur-sm">
                    {formatDuration(card.durationSec)}
                  </span>
                ) : null}
              </span>
            </button>
          )}
          <div
            className={cn(
              "absolute top-2.5 right-2.5 z-10 flex items-center gap-1.5 transition-opacity",
              "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100",
            )}
          >
            {poster ? (
              <button
                type="button"
                aria-label={t("chat.outputViewer.downloadCover")}
                title={t("chat.outputViewer.downloadCover")}
                onClick={(event) => {
                  event.stopPropagation()
                  void downloadOutputPoster(output.id, poster, `${label}-cover.png`)
                }}
                className="flex size-8 items-center justify-center rounded-full bg-black/55 text-white ring-1 ring-white/20 backdrop-blur-md hover:bg-black/75 focus-visible:outline-2 focus-visible:outline-white"
              >
                <Image className="size-4" />
              </button>
            ) : null}
            <button
              type="button"
              aria-label={t("chat.anchorCards.view", { name: label })}
              title={t("chat.anchorCards.view", { name: label })}
              onClick={(event) => {
                event.stopPropagation()
                handleOpenWorkbench()
              }}
              className="flex size-8 items-center justify-center rounded-full bg-black/55 text-white ring-1 ring-white/20 backdrop-blur-md hover:bg-black/75 focus-visible:outline-2 focus-visible:outline-white"
            >
              <PanelRight className="size-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
