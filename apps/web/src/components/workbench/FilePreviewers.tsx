"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import { Streamdown } from "streamdown"

import { MediaRegionSelectionOverlay } from "@/components/results/MediaRegionSelectionOverlay"
import { Button } from "@/components/ui/button-clean"
import { EmptyState } from "@/components/ui/empty-state-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import { SegmentedControl } from "@/components/ui/segmented-control-clean"
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  Layers,
  MessageSquarePlus,
  Music2,
  Scan,
  Video as VideoIcon,
} from "@/components/ui/icons"
import { Spinner } from "@/components/ui/spinner-clean"
import { apiFetch } from "@/lib/api"
import {
  formatRegionPixelTag,
  formatTimeRange,
  type MediaRegionSelection,
} from "@/lib/mediaRegionSelection"
import { streamdownPlugins } from "@/lib/streamdownMermaid"
import type { WorkbenchAsset } from "@/lib/workbench"
import {
  formatCitationTimestamp,
  formatClockSeconds,
  MediaTransportBar,
} from "./MediaTransportBar"
import { AnnotateHintPill, RegionNotePopover } from "./RegionNotePopover"
import { useWorkbench } from "./WorkbenchContext"

export type CapturedWebShot = {
  id: string
  label: string
  url: string
}

export function capturedWebShotsOf(asset: WorkbenchAsset): CapturedWebShot[] {
  if (asset.type !== "web_page") return []
  const raw = asset.meta?.captured_shots
  if (!Array.isArray(raw)) return []
  const out: CapturedWebShot[] = []
  for (const item of raw) {
    if (!item || typeof item !== "object") continue
    const rec = item as Record<string, unknown>
    const url = typeof rec.url === "string" ? rec.url.trim() : ""
    if (!url) continue
    const id = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : `s${out.length}`
    const label =
      typeof rec.label === "string" && rec.label.trim()
        ? rec.label.trim()
        : `View ${out.length + 1}`
    out.push({ id, label, url })
  }
  return out
}

export type PreviewAssetKind =
  | "web_shots"
  | "image"
  | "video"
  | "audio"
  | "pdf"
  | "markdown"
  | "text"
  | "model_3d"
  | "file"

function fileExtensionOf(asset: WorkbenchAsset): string {
  const candidates = [asset.title, asset.file_url]
  for (const raw of candidates) {
    if (!raw) continue
    const clean = raw.split(/[?#]/)[0] ?? ""
    const match = /\.([a-z0-9]{1,8})$/i.exec(clean)
    if (match) return match[1].toLowerCase()
  }
  return ""
}

function inlineTextOf(asset: WorkbenchAsset): string | null {
  const meta = asset.meta ?? {}
  for (const key of ["content", "text", "transcript", "body"]) {
    const val = meta[key]
    if (typeof val === "string" && val.trim()) return val
  }
  if (Array.isArray(meta.words) && meta.words.length > 0) {
    const words = meta.words
      .map((w) => (w && typeof w === "object" && typeof (w as { word?: unknown }).word === "string"
        ? (w as { word: string }).word.trim()
        : ""))
      .filter(Boolean)
    if (words.length > 0) return words.join(" ")
  }
  return null
}

export function classifyAsset(asset: WorkbenchAsset): PreviewAssetKind {
  if (capturedWebShotsOf(asset).length > 0) return "web_shots"
  const ext = fileExtensionOf(asset)
  const mime = typeof asset.meta?.mime_type === "string" ? asset.meta.mime_type.toLowerCase() : ""

  if (
    asset.type === "audio" ||
    asset.type === "voice_sample" ||
    mime.startsWith("audio/") ||
    ["wav", "mp3", "m4a", "aac", "ogg", "flac", "opus"].includes(ext)
  ) {
    return "audio"
  }
  if (
    asset.type === "video" ||
    mime.startsWith("video/") ||
    ["mp4", "webm", "mov", "m4v"].includes(ext)
  ) {
    return "video"
  }
  if (
    asset.type === "image" ||
    asset.type === "web_page" ||
    mime.startsWith("image/") ||
    ["png", "jpg", "jpeg", "webp", "gif", "avif", "svg"].includes(ext)
  ) {
    return "image"
  }
  if (mime === "application/pdf" || ext === "pdf") {
    return "pdf"
  }
  if (mime === "text/markdown" || ["md", "markdown"].includes(ext)) {
    return "markdown"
  }
  if (
    asset.type === "model_3d" ||
    ["glb", "gltf", "obj", "usdz"].includes(ext)
  ) {
    return "model_3d"
  }
  if (
    asset.type === "transcript" ||
    mime.startsWith("text/") ||
    mime === "application/json" ||
    ["txt", "srt", "vtt", "json", "csv", "tsv", "yaml", "yml", "xml", "js", "ts", "tsx", "jsx", "py", "css", "html", "log"].includes(ext) ||
    inlineTextOf(asset) !== null
  ) {
    return "text"
  }
  return "file"
}

export function isPreviewableAsset(asset: WorkbenchAsset): boolean {
  return Boolean(
    asset.file_url ||
      capturedWebShotsOf(asset).length > 0 ||
      inlineTextOf(asset) !== null,
  )
}

export function assetKindIcon(kind: PreviewAssetKind) {
  switch (kind) {
    case "audio":
      return <Music2 className="size-3.5" />
    case "video":
      return <VideoIcon className="size-3.5" />
    case "image":
    case "web_shots":
      return <ImageIcon className="size-3.5" />
    case "model_3d":
      return <Layers className="size-3.5" />
    case "pdf":
    case "markdown":
    case "text":
    case "file":
      return <FileText className="size-3.5" />
  }
}

function formatByteSize(bytes: unknown): string | null {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) return null
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function AudioAssetStage({
  asset,
  label,
  url,
  onCiteAsset,
  onCiteTime,
  onCiteRange,
}: {
  asset: WorkbenchAsset
  label: string
  url: string
  onCiteAsset: () => void
  onCiteTime: (seconds: number) => void
  onCiteRange: (start: number, end: number) => void
}) {
  const { t } = useTranslation()
  const audioRef = useRef<HTMLAudioElement>(null)
  const [playing, setPlaying] = useState(false)
  const [muted, setMuted] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(
    typeof asset.meta?.duration_seconds === "number" && asset.meta.duration_seconds > 0
      ? asset.meta.duration_seconds
      : 0,
  )

  const togglePlay = useCallback(() => {
    const el = audioRef.current
    if (!el) return
    if (el.paused) void el.play().catch(() => setPlaying(false))
    else el.pause()
  }, [])

  const toggleMute = useCallback(() => {
    const el = audioRef.current
    if (!el) return
    el.muted = !el.muted
    setMuted(el.muted)
  }, [])

  const metaParts = [
    t("workbench.fileKinds.audio"),
    duration > 0 ? formatClockSeconds(duration) : null,
  ].filter(Boolean)

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-subtle px-3.5 text-xs text-muted-foreground">
        <span className="truncate">{metaParts.join(" · ")}</span>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            icon={<MessageSquarePlus className="size-3.5" />}
            onClick={onCiteAsset}
          >
            {t("workbench.inspector.citeInChat")}
          </Button>
          <a
            href={url}
            download
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t("workbench.player.download")}
            title={t("workbench.player.download")}
            className="ui-icbc"
            data-size="sm"
            data-variant="ghost"
          >
            <Download className="size-3.5" />
          </a>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col items-center justify-center p-6">
        <div className="flex w-full max-w-[440px] flex-col items-center gap-4">
          <div className="flex flex-col items-center gap-2 text-center">
            <Music2 className="size-6 text-muted-foreground" />
            <p className="max-w-full truncate text-sm font-medium text-foreground">
              {label}
            </p>
          </div>

          <audio
            ref={audioRef}
            src={url}
            preload="metadata"
            onLoadedMetadata={(e) => {
              if (Number.isFinite(e.currentTarget.duration)) {
                setDuration(e.currentTarget.duration)
              }
            }}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
            onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
            className="hidden"
          />

          <div className="w-full rounded-xl border border-subtle bg-muted px-3 py-2">
            <MediaTransportBar
              playing={playing}
              playLabel={t("workbench.player.play")}
              pauseLabel={t("workbench.player.pause")}
              onTogglePlay={togglePlay}
              onPause={() => audioRef.current?.pause()}
              currentSeconds={currentTime}
              durationSeconds={duration}
              sliderAriaLabel={t("workbench.player.seek")}
              sliderMin={0}
              sliderMax={duration > 0 ? duration : 1}
              sliderStep={0.02}
              sliderValue={Math.min(currentTime, duration > 0 ? duration : 1)}
              sliderDisabled={duration <= 0}
              onSliderChange={(seconds) => {
                if (audioRef.current) audioRef.current.currentTime = seconds
                setCurrentTime(seconds)
              }}
              resetKey={asset.id}
              onCiteTime={onCiteTime}
              onCiteRange={onCiteRange}
              muted={muted}
              onToggleMute={toggleMute}
              surface="muted"
            />
          </div>
        </div>
      </div>
    </div>
  )
}

function VideoAssetStage({
  asset,
  url,
  onCiteAsset,
  onCiteRegion,
  onSendRegionDirect,
  onCiteTime,
  onCiteRange,
}: {
  asset: WorkbenchAsset
  url: string
  onCiteAsset: () => void
  onCiteRegion: (region: MediaRegionSelection, note?: string) => void
  onSendRegionDirect?: (region: MediaRegionSelection, note: string) => void
  onCiteTime: (seconds: number) => void
  onCiteRange: (start: number, end: number) => void
}) {
  const { t } = useTranslation()
  const videoRef = useRef<HTMLVideoElement>(null)
  const frameContainerRef = useRef<HTMLDivElement>(null)
  const [playing, setPlaying] = useState(false)
  const [muted, setMuted] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(
    typeof asset.meta?.duration_seconds === "number" && asset.meta.duration_seconds > 0
      ? asset.meta.duration_seconds
      : 0,
  )
  const [aspect, setAspect] = useState(() => {
    const w = typeof asset.meta?.width === "number" ? asset.meta.width : 0
    const h = typeof asset.meta?.height === "number" ? asset.meta.height : 0
    return w > 0 && h > 0 ? w / h : 16 / 9
  })
  const [annotating, setAnnotating] = useState(false)
  const [region, setRegion] = useState<MediaRegionSelection | null>(null)
  const [draggingRegion, setDraggingRegion] = useState(false)

  useEffect(() => {
    if (!annotating) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (document.querySelector(".ui-vr-pill")) return
        setAnnotating(false)
        setRegion(null)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [annotating])

  const togglePlay = useCallback(() => {
    const el = videoRef.current
    if (!el) return
    if (el.paused) {
      setAnnotating(false)
      setRegion(null)
      void el.play().catch(() => setPlaying(false))
    } else {
      el.pause()
    }
  }, [])

  const toggleMute = useCallback(() => {
    const el = videoRef.current
    if (!el) return
    el.muted = !el.muted
    setMuted(el.muted)
  }, [])

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-subtle px-3.5 text-xs text-muted-foreground">
        <span className="truncate">{t("workbench.fileKinds.video")}</span>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            icon={<MessageSquarePlus className="size-3.5" />}
            onClick={onCiteAsset}
          >
            {t("workbench.inspector.citeInChat")}
          </Button>
          <a
            href={url}
            download
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t("workbench.player.download")}
            title={t("workbench.player.download")}
            className="ui-icbc"
            data-size="sm"
            data-variant="ghost"
          >
            <Download className="size-3.5" />
          </a>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col p-4">
        <div
          className="relative grid min-h-0 w-full flex-1 place-items-center"
          style={{ containerType: "size" }}
        >
          <div
            ref={frameContainerRef}
            className="relative"
            style={{ width: `min(100cqw, ${100 * aspect}cqh)`, aspectRatio: aspect }}
          >
            <div className="relative h-full w-full overflow-hidden rounded-lg border border-subtle bg-black">
              <video
                key={asset.id}
                ref={videoRef}
                src={url}
                playsInline
                onLoadedMetadata={(e) => {
                  const el = e.currentTarget
                  if (Number.isFinite(el.duration)) setDuration(el.duration)
                  if (el.videoWidth > 0 && el.videoHeight > 0) {
                    setAspect(el.videoWidth / el.videoHeight)
                  }
                }}
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onEnded={() => setPlaying(false)}
                onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
                className="h-full w-full cursor-pointer object-contain"
              />
              <MediaRegionSelectionOverlay
                mediaRef={videoRef}
                allowDirectDrag
                hideDefaultControls
                onClickTogglePlay={togglePlay}
                onDraggingChange={setDraggingRegion}
                control={{
                  enabled: annotating,
                  value: region,
                  onChange: (next) => {
                    setRegion(next)
                    if (next) setAnnotating(true)
                  },
                  onReselect: () => setRegion(null),
                  onCancel: () => {
                    setRegion(null)
                    setAnnotating(false)
                  },
                  onDone: () => {},
                }}
              />
            </div>
            {region ? (
              <RegionNotePopover
                key={`${region.mediaTimeMs}:${region.sourceRect.x}:${region.sourceRect.y}`}
                anchor={region.normalizedRect}
                anchorContainerRef={frameContainerRef}
                metaLabel={`${formatCitationTimestamp(region.mediaTimeMs / 1000)} · ${Math.round(region.sourceRect.width)}×${Math.round(region.sourceRect.height)}`}
                onAddToComposer={(note) => {
                  onCiteRegion(region, note || undefined)
                  setRegion(null)
                  setAnnotating(false)
                }}
                onSendDirect={
                  onSendRegionDirect
                    ? (note) => {
                        onSendRegionDirect(region, note)
                        setRegion(null)
                        setAnnotating(false)
                      }
                    : undefined
                }
                onCancel={() => {
                  setRegion(null)
                  setAnnotating(false)
                }}
              />
            ) : null}
          </div>
          {annotating && !region ? (
            <AnnotateHintPill
              visible={!draggingRegion}
              label={t("chat.outputViewer.annotateHint")}
            />
          ) : null}
        </div>
      </div>

      <div className="shrink-0 border-t border-subtle px-3.5 py-2.5">
        <MediaTransportBar
          playing={playing}
          playLabel={t("workbench.player.play")}
          pauseLabel={t("workbench.player.pause")}
          onTogglePlay={togglePlay}
          onPause={() => videoRef.current?.pause()}
          currentSeconds={currentTime}
          durationSeconds={duration}
          sliderAriaLabel={t("workbench.player.seek")}
          sliderMin={0}
          sliderMax={duration > 0 ? duration : 1}
          sliderStep={0.02}
          sliderValue={Math.min(currentTime, duration > 0 ? duration : 1)}
          onSliderChange={(seconds) => {
            if (videoRef.current) videoRef.current.currentTime = seconds
            setCurrentTime(seconds)
          }}
          resetKey={asset.id}
          onCiteTime={onCiteTime}
          onCiteRange={onCiteRange}
          annotating={annotating}
          onToggleAnnotate={() => {
            videoRef.current?.pause()
            setAnnotating((prev) => !prev)
            setRegion(null)
          }}
          muted={muted}
          onToggleMute={toggleMute}
        />
      </div>
    </div>
  )
}

function ImageAssetStage({
  label,
  url,
  shots,
  activeShotId,
  onSelectShot,
  onCiteAsset,
  onCiteRegion,
  onSendRegionDirect,
}: {
  label: string
  url: string
  shots?: CapturedWebShot[]
  activeShotId?: string
  onSelectShot?: (shotId: string) => void
  onCiteAsset: () => void
  onCiteRegion: (region: MediaRegionSelection, note?: string) => void
  onSendRegionDirect?: (region: MediaRegionSelection, note: string) => void
}) {
  const { t } = useTranslation()
  const imgRef = useRef<HTMLImageElement>(null)
  const frameContainerRef = useRef<HTMLDivElement>(null)
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null)
  const [annotating, setAnnotating] = useState(false)
  const [region, setRegion] = useState<MediaRegionSelection | null>(null)
  const [draggingRegion, setDraggingRegion] = useState(false)

  useEffect(() => {
    setNaturalSize(null)
    setAnnotating(false)
    setRegion(null)
  }, [url])

  useEffect(() => {
    if (!annotating) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (document.querySelector(".ui-vr-pill")) return
        setAnnotating(false)
        setRegion(null)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [annotating])

  const metaParts = [
    t("workbench.fileKinds.image"),
    naturalSize ? `${naturalSize.w}×${naturalSize.h}` : null,
  ].filter(Boolean)

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-subtle px-3.5 text-xs text-muted-foreground">
        <span className="truncate">{metaParts.join(" · ")}</span>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            size="sm"
            variant={annotating ? "primary" : "ghost"}
            icon={<Scan className="size-3.5" />}
            aria-label={t("workbench.player.live.annotate")}
            title={t("workbench.player.live.annotate")}
            aria-pressed={annotating}
            onClick={() => {
              setAnnotating((prev) => !prev)
              setRegion(null)
            }}
          >
            {t("workbench.player.live.annotateShort")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon={<MessageSquarePlus className="size-3.5" />}
            onClick={onCiteAsset}
          >
            {t("workbench.inspector.citeInChat")}
          </Button>
          <a
            href={url}
            download
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t("workbench.player.download")}
            title={t("workbench.player.download")}
            className="ui-icbc"
            data-size="sm"
            data-variant="ghost"
          >
            <Download className="size-3.5" />
          </a>
        </div>
      </div>

      {shots && shots.length > 1 && activeShotId && onSelectShot ? (
        <div className="shrink-0 border-b border-subtle px-3.5 py-1.5">
          <SegmentedControl
            size="sm"
            variant="underline"
            value={activeShotId}
            onChange={onSelectShot}
            options={shots.map((shot) => ({ value: shot.id, label: shot.label }))}
          />
        </div>
      ) : null}

      <div
        className="relative flex min-h-0 flex-1 items-center justify-center p-4"
        style={{ containerType: "size" }}
      >
        <div ref={frameContainerRef} className="relative flex max-h-full max-w-full items-center justify-center">
          <div className="relative flex max-h-full max-w-full items-center justify-center overflow-hidden rounded-lg border border-subtle bg-muted">
            <img
              key={url}
              ref={imgRef}
              src={url}
              alt={label}
              draggable={false}
              onLoad={(e) => {
                const el = e.currentTarget
                if (el.naturalWidth > 0 && el.naturalHeight > 0) {
                  setNaturalSize({ w: el.naturalWidth, h: el.naturalHeight })
                }
              }}
              className="block max-h-[calc(100dvh-10rem)] max-w-full select-none object-contain"
            />
            <MediaRegionSelectionOverlay
              mediaRef={imgRef}
              allowDirectDrag
              hideDefaultControls
              onDraggingChange={setDraggingRegion}
              control={{
                enabled: annotating,
                value: region,
                onChange: (next) => {
                  setRegion(next)
                  if (next) setAnnotating(true)
                },
                onReselect: () => setRegion(null),
                onCancel: () => {
                  setRegion(null)
                  setAnnotating(false)
                },
                onDone: () => {},
              }}
            />
          </div>
          {region ? (
            <RegionNotePopover
              key={`${region.sourceRect.x}:${region.sourceRect.y}:${region.sourceRect.width}`}
              anchor={region.normalizedRect}
              anchorContainerRef={frameContainerRef}
              metaLabel={`${Math.round(region.sourceRect.width)}×${Math.round(region.sourceRect.height)}`}
              onAddToComposer={(note) => {
                onCiteRegion(region, note || undefined)
                setRegion(null)
                setAnnotating(false)
              }}
              onSendDirect={
                onSendRegionDirect
                  ? (note) => {
                      onSendRegionDirect(region, note)
                      setRegion(null)
                      setAnnotating(false)
                    }
                  : undefined
              }
              onCancel={() => {
                setRegion(null)
                setAnnotating(false)
              }}
            />
          ) : null}
        </div>
        {annotating && !region ? (
          <AnnotateHintPill
            visible={!draggingRegion}
            label={t("chat.outputViewer.annotateHint")}
          />
        ) : null}
      </div>
    </div>
  )
}

function PdfAssetStage({
  label,
  url,
  onCiteAsset,
}: {
  label: string
  url: string
  onCiteAsset: () => void
}) {
  const { t } = useTranslation()
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-subtle px-3.5 text-xs text-muted-foreground">
        <span className="truncate">{t("workbench.fileKinds.pdf")}</span>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            icon={<MessageSquarePlus className="size-3.5" />}
            onClick={onCiteAsset}
          >
            {t("workbench.inspector.citeInChat")}
          </Button>
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t("workbench.filePreview.openExternal")}
            title={t("workbench.filePreview.openExternal")}
            className="ui-icbc"
            data-size="sm"
            data-variant="ghost"
          >
            <ExternalLink className="size-3.5" />
          </a>
          <a
            href={url}
            download
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t("workbench.player.download")}
            title={t("workbench.player.download")}
            className="ui-icbc"
            data-size="sm"
            data-variant="ghost"
          >
            <Download className="size-3.5" />
          </a>
        </div>
      </div>
      <iframe
        src={url}
        title={label}
        className="min-h-0 w-full flex-1 border-0 bg-background"
      />
    </div>
  )
}

function TextOrMarkdownAssetStage({
  asset,
  kind,
  onCiteAsset,
}: {
  asset: WorkbenchAsset
  kind: "markdown" | "text"
  onCiteAsset: (quote?: string) => void
}) {
  const { t } = useTranslation()
  const inline = useMemo(() => inlineTextOf(asset), [asset])
  const [fetched, setFetched] = useState<{ url: string; text: string } | { url: string; error: true } | null>(null)
  const [copied, setCopied] = useState(false)
  const bodyRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (inline !== null || !asset.file_url) return
    const url = asset.file_url
    const controller = new AbortController()
    const isSameApi = url.startsWith("/")
    const fetcher = isSameApi
      ? apiFetch(url, { signal: controller.signal, toast: false })
      : fetch(url, { signal: controller.signal })
    void fetcher
      .then(async (res) => {
        if (!res.ok) throw new Error("Failed")
        const text = await res.text()
        if (!controller.signal.aborted) setFetched({ url, text })
      })
      .catch(() => {
        if (!controller.signal.aborted) setFetched({ url, error: true })
      })
    return () => controller.abort()
  }, [asset.file_url, inline])

  const rawText = inline ?? (fetched && "text" in fetched && fetched.url === asset.file_url ? fetched.text : null)
  const loadFailed = inline === null && fetched && "error" in fetched && fetched.url === asset.file_url
  const loading = inline === null && Boolean(asset.file_url) && rawText === null && !loadFailed

  const ext = fileExtensionOf(asset)
  const formattedText = useMemo(() => {
    if (rawText === null) return null
    if (ext === "json") {
      try {
        return JSON.stringify(JSON.parse(rawText), null, 2)
      } catch {
        return rawText
      }
    }
    return rawText
  }, [rawText, ext])

  const kindLabel =
    kind === "markdown"
      ? t("workbench.fileKinds.markdown")
      : ext
        ? ext.toUpperCase()
        : t("workbench.fileKinds.text")

  const handleCopy = async () => {
    if (!formattedText) return
    try {
      await navigator.clipboard.writeText(formattedText)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      // Ignore clipboard failures
    }
  }

  const handleCite = () => {
    const sel = typeof window !== "undefined" ? window.getSelection() : null
    const selectedText =
      sel && bodyRef.current && sel.rangeCount > 0 && bodyRef.current.contains(sel.anchorNode)
        ? sel.toString().trim()
        : ""
    onCiteAsset(selectedText ? selectedText.slice(0, 240) : undefined)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-subtle px-3.5 text-xs text-muted-foreground">
        <span className="truncate">{kindLabel}</span>
        <div className="flex shrink-0 items-center gap-1">
          {formattedText ? (
            <IconButton
              size="sm"
              variant="ghost"
              icon={copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
              label={t(copied ? "common.copied" : "common.copy")}
              onClick={handleCopy}
            />
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            icon={<MessageSquarePlus className="size-3.5" />}
            onClick={handleCite}
          >
            {t("workbench.inspector.citeInChat")}
          </Button>
          {asset.file_url ? (
            <a
              href={asset.file_url}
              download
              target="_blank"
              rel="noopener noreferrer"
              aria-label={t("workbench.player.download")}
              title={t("workbench.player.download")}
              className="ui-icbc"
              data-size="sm"
              data-variant="ghost"
            >
              <Download className="size-3.5" />
            </a>
          ) : null}
        </div>
      </div>

      <div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto px-6 py-5 thin-scroll">
        {loading ? (
          <div className="flex h-full items-center justify-center">
            <Spinner size={18} label={t("common.loading")} />
          </div>
        ) : formattedText !== null ? (
          kind === "markdown" ? (
            <article className="ui-th-message ui-markdown max-w-none text-sm leading-relaxed text-foreground">
              <Streamdown mode="static" plugins={streamdownPlugins}>
                {formattedText}
              </Streamdown>
            </article>
          ) : (
            <pre className="m-0 whitespace-pre-wrap break-words font-mono text-xs leading-6 text-foreground">
              {formattedText}
            </pre>
          )
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
            <FileText className="size-6 text-muted-foreground" />
            <p className="text-xs text-muted-foreground">
              {t("workbench.filePreview.unavailable")}
            </p>
          </div>
        )}
      </div>
    </div>
  )
}

function GenericFileStage({
  asset,
  kind,
  label,
  onCiteAsset,
}: {
  asset: WorkbenchAsset
  kind: "model_3d" | "file"
  label: string
  onCiteAsset: () => void
}) {
  const { t } = useTranslation()
  const ext = fileExtensionOf(asset)
  const sizeLabel = formatByteSize(asset.meta?.size_bytes ?? asset.meta?.file_size)
  const kindLabel =
    kind === "model_3d"
      ? t("workbench.fileKinds.model3d")
      : ext
        ? ext.toUpperCase()
        : t("workbench.fileKinds.file")

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-subtle px-3.5 text-xs text-muted-foreground">
        <span className="truncate">{kindLabel}</span>
        {asset.file_url ? (
          <a
            href={asset.file_url}
            download
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t("workbench.player.download")}
            title={t("workbench.player.download")}
            className="ui-icbc"
            data-size="sm"
            data-variant="ghost"
          >
            <Download className="size-3.5" />
          </a>
        ) : null}
      </div>

      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
        <div className="flex size-12 items-center justify-center rounded-xl border border-subtle bg-muted text-muted-foreground">
          {kind === "model_3d" ? <Layers className="size-5" /> : <FileText className="size-5" />}
        </div>
        <div className="max-w-xs space-y-1">
          <p className="truncate text-sm font-medium text-foreground">{label}</p>
          {sizeLabel ? <p className="text-xs text-muted-foreground">{sizeLabel}</p> : null}
        </div>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            icon={<MessageSquarePlus className="size-3.5" />}
            onClick={onCiteAsset}
          >
            {t("workbench.inspector.citeInChat")}
          </Button>
          {asset.file_url ? (
            <a href={asset.file_url} download target="_blank" rel="noopener noreferrer" className="inline-flex">
              <Button size="sm" variant="ghost" icon={<Download className="size-3.5" />}>
                {t("workbench.player.download")}
              </Button>
            </a>
          ) : null}
        </div>
      </div>
    </div>
  )
}

export function UniversalAssetView({ assetId }: { assetId: string }) {
  const { t } = useTranslation()
  const { workbench, setSelectedAssetId, citeMention, sendChatMessage } = useWorkbench()

  const [baseId, requestedShotId] = assetId.split("#shot:")
  const asset = useMemo(() => {
    const all = workbench?.assets ?? []
    return all.find((a) => a.id === baseId) ?? all.find(isPreviewableAsset) ?? null
  }, [workbench?.assets, baseId])

  const kind = useMemo(() => (asset ? classifyAsset(asset) : null), [asset])
  const webShots = useMemo(() => (asset ? capturedWebShotsOf(asset) : []), [asset])
  const activeShot = useMemo(() => {
    if (webShots.length === 0) return null
    if (requestedShotId) {
      return webShots.find((s) => s.id === requestedShotId) ?? webShots[0]
    }
    return webShots[0]
  }, [webShots, requestedShotId])

  const baseTitle = asset?.title || t("workbench.chip.asset")
  const label =
    activeShot && webShots.length > 1
      ? `${baseTitle} · ${activeShot.label}`
      : baseTitle

  const handleCiteAsset = useCallback(
    (quote?: string) => {
      if (!asset) return
      const ok = citeMention({
        type: "asset",
        id: asset.id,
        label,
        ...(quote ? { quote } : {}),
      })
      if (ok) toast.success(t("workbench.inspector.regionCited"))
    },
    [asset, citeMention, label, t],
  )

  const handleCiteRegion = useCallback(
    (region: MediaRegionSelection, note?: string) => {
      if (!asset) return
      const ok = citeMention(
        {
          type: "asset",
          id: asset.id,
          label: `${label} · ${formatRegionPixelTag(region)}`,
          region,
        },
        note,
      )
      if (ok) toast.success(t("workbench.inspector.regionCited"))
    },
    [asset, citeMention, label, t],
  )

  const handleSendRegionDirect = useCallback(
    (region: MediaRegionSelection, note: string) => {
      if (!asset || !sendChatMessage) return
      const mention = {
        type: "asset" as const,
        id: asset.id,
        label: `${label} · ${formatRegionPixelTag(region)}`,
        region,
      }
      sendChatMessage(`@${mention.label} ${note}`, [mention])
    },
    [asset, label, sendChatMessage],
  )

  const handleCiteTime = useCallback(
    (seconds: number) => {
      if (!asset) return
      const stamp = formatCitationTimestamp(seconds)
      const ok = citeMention({
        type: "asset",
        id: asset.id,
        label: `${label} · ${stamp}`,
      })
      if (ok) toast.success(t("workbench.inspector.regionCited"))
    },
    [asset, citeMention, label, t],
  )

  const handleCiteRange = useCallback(
    (start: number, end: number) => {
      if (!asset) return
      const range = formatTimeRange(start, end)
      const ok = citeMention({
        type: "asset",
        id: asset.id,
        label: `${label} · ${range}`,
      })
      if (ok) toast.success(t("workbench.inspector.regionCited"))
    },
    [asset, citeMention, label, t],
  )

  if (!asset || !kind) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState
          bare
          icon={<ImageIcon className="size-5" />}
          title={t("workbench.inspector.emptyTitle")}
          text={t("workbench.inspector.emptyText")}
        />
      </div>
    )
  }

  if (kind === "audio" && asset.file_url) {
    return (
      <AudioAssetStage
        asset={asset}
        label={label}
        url={asset.file_url}
        onCiteAsset={() => handleCiteAsset()}
        onCiteTime={handleCiteTime}
        onCiteRange={handleCiteRange}
      />
    )
  }

  if (kind === "video" && asset.file_url) {
    return (
      <VideoAssetStage
        asset={asset}
        url={asset.file_url}
        onCiteAsset={() => handleCiteAsset()}
        onCiteRegion={handleCiteRegion}
        onSendRegionDirect={sendChatMessage ? handleSendRegionDirect : undefined}
        onCiteTime={handleCiteTime}
        onCiteRange={handleCiteRange}
      />
    )
  }

  if (kind === "web_shots" && activeShot) {
    return (
      <ImageAssetStage
        label={label}
        url={activeShot.url}
        shots={webShots}
        activeShotId={activeShot.id}
        onSelectShot={(shotId) => {
          const idx = webShots.findIndex((s) => s.id === shotId)
          setSelectedAssetId(idx <= 0 ? asset.id : `${asset.id}#shot:${shotId}`)
        }}
        onCiteAsset={() => handleCiteAsset()}
        onCiteRegion={handleCiteRegion}
        onSendRegionDirect={sendChatMessage ? handleSendRegionDirect : undefined}
      />
    )
  }

  if (kind === "image" && asset.file_url) {
    return (
      <ImageAssetStage
        label={label}
        url={asset.file_url}
        onCiteAsset={() => handleCiteAsset()}
        onCiteRegion={handleCiteRegion}
        onSendRegionDirect={sendChatMessage ? handleSendRegionDirect : undefined}
      />
    )
  }

  if (kind === "pdf" && asset.file_url) {
    return (
      <PdfAssetStage
        label={label}
        url={asset.file_url}
        onCiteAsset={() => handleCiteAsset()}
      />
    )
  }

  if (kind === "markdown" || kind === "text") {
    return (
      <TextOrMarkdownAssetStage
        asset={asset}
        kind={kind}
        onCiteAsset={handleCiteAsset}
      />
    )
  }

  return (
    <GenericFileStage
      asset={asset}
      kind={kind === "model_3d" ? "model_3d" : "file"}
      label={label}
      onCiteAsset={() => handleCiteAsset()}
    />
  )
}
