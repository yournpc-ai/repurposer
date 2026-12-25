import { useEffect, useState } from "react"
import { AtSign, Download, Maximize2, Play, Video } from "@/components/ui/icons"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { IconButton } from "@/components/ui/icon-button-clean"
import { useOptionalWorkbench } from "@/components/workbench/WorkbenchContext"
import { useIsMobile } from "@/hooks/use-mobile"
import { anchorCardOf, anchorLabel, isChatVideoOutput } from "@/lib/anchorCards"
import { authorizePlayback, downloadFile, playbackPath, toAbsoluteUrl } from "@/lib/api"
import { useOutputPoster } from "@/lib/outputPoster"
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
      <Video className="size-6" />
    </span>
  )
}

/** Clean media delivery card in chat markdown: zero floating buttons on cover,
 * desktop opens directly in the right-hand Workbench (mobile plays inline),
 * and a compact footer exposes Annotate / Cite / Download. */
export function OutputDeliveryCard({
  output,
  onOpen,
}: {
  output: Output
  onOpen: (outputId: string) => void
}) {
  const { t } = useTranslation()
  const workbench = useOptionalWorkbench()
  const isMobile = useIsMobile()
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

  // Desktop with Workbench opens the right-hand stage directly (avoids dual-player conflict);
  // mobile and standalone previews play cleanly inline inside the card.
  const useInlinePlay = Boolean(rawVideoUrl) && (isMobile || !workbench)

  const handleInlinePlay = async () => {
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

  const handleOpenWorkbench = (selectRegion = false) => {
    setPlaying(false)
    if (selectRegion && workbench) {
      workbench.openWorkbench({
        tab: "player",
        outputId: output.id,
        title: label,
        selectRegion: true,
      })
      return
    }
    onOpen(output.id)
  }

  const handleCoverClick = () => {
    if (useInlinePlay) {
      void handleInlinePlay()
    } else {
      handleOpenWorkbench(false)
    }
  }

  const handleCite = () => {
    if (!workbench) return
    const ok = workbench.citeMention({
      type: "output",
      id: output.id,
      label,
    })
    if (ok) toast.success(t("workbench.inspector.regionCited"))
  }

  const handleDownload = () => {
    if (!output.files.video) return
    void downloadFile(output.files.video, `${label}.mp4`).catch(() => {
      toast.error(t("chat.outputViewer.downloadError"))
    })
  }

  return (
    <div
      data-output-id={output.id}
      data-slot="output-delivery-card"
      className={cn(
        "overflow-hidden rounded-xl border border-subtle bg-card",
        portrait ? "w-full sm:w-[300px]" : "w-full max-w-[440px]",
      )}
    >
      <div
        className={cn(
          "group relative w-full overflow-hidden bg-black",
          portrait ? "h-[340px] sm:h-[300px]" : "w-full",
        )}
        style={portrait ? undefined : { aspectRatio: aspect }}
      >
        {playing && resolvedUrl ? (
          <video
            src={resolvedUrl}
            poster={poster ?? undefined}
            controls
            autoPlay
            playsInline
            className="block h-full w-full bg-black object-contain"
          />
        ) : (
          <button
            type="button"
            disabled={resolving}
            aria-label={t(
              useInlinePlay ? "chat.anchorCards.play" : "chat.anchorCards.view",
              { name: label },
            )}
            onClick={handleCoverClick}
            className="relative flex h-full w-full cursor-pointer items-center justify-center bg-black text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          >
            <OutputPosterImage
              output={output}
              className={portrait ? "h-full w-full object-contain" : "h-full w-full object-cover"}
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 flex items-center justify-center"
            >
              <span className="flex size-11 items-center justify-center rounded-full border border-white/25 bg-black/60 text-white backdrop-blur-sm transition-transform group-hover:scale-105 group-focus-visible:scale-105 motion-reduce:transition-none">
                <Play className="ml-0.5 size-4 fill-current" />
              </span>
            </span>
            {card.durationSec != null ? (
              <span className="pointer-events-none absolute right-2.5 bottom-2.5 rounded-md bg-black/70 px-1.5 py-0.5 font-mono text-xs tabular-nums text-white">
                {formatDuration(card.durationSec)}
              </span>
            ) : null}
          </button>
        )}
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-subtle bg-card px-3 py-2">
        <span
          className="min-w-0 flex-1 truncate text-xs font-medium text-foreground"
          title={label}
        >
          {label}
        </span>

        <div className="flex shrink-0 items-center gap-1">
          {isMobile && workbench ? (
            <IconButton
              size="sm"
              variant="ghost"
              icon={<Maximize2 className="size-3.5" />}
              label={t("workbench.openInWorkbench")}
              onClick={() => handleOpenWorkbench(false)}
            />
          ) : null}
          {workbench ? (
            <IconButton
              size="sm"
              variant="ghost"
              icon={<AtSign className="size-3.5" />}
              label={t("workbench.inspector.citeInChat")}
              onClick={handleCite}
            />
          ) : null}
          {rawVideoUrl ? (
            <IconButton
              size="sm"
              variant="ghost"
              icon={<Download className="size-3.5" />}
              label={t("workbench.player.download")}
              onClick={handleDownload}
            />
          ) : null}
        </div>
      </div>
    </div>
  )
}
