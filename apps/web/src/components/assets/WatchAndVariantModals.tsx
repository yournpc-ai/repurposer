import { useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { MarkdownDocEditor } from "@/components/assets/MarkdownDocEditor"
import { Badge } from "@/components/ui/badge-clean"
import { Button } from "@/components/ui/button-clean"
import { Dialog } from "@/components/ui/dialog-clean"
import { Globe, Sparkles, Video } from "@/components/ui/icons"
import { SegmentedControl } from "@/components/ui/segmented-control-clean"
import { TextField } from "@/components/ui/text-field-clean"
import {
  exportPlatformVariants,
  watchUrlAndSummarize,
  type ExportedVariantRecord,
  type LibraryDocRecord,
  type VariantAdaptMode,
  type VariantPlatformId,
  type WatchUrlResult,
} from "@/lib/libraryDocs"

const GLOBAL_VARIANT_PLATFORMS: Array<{
  id: VariantPlatformId
  label: string
  region: "cn" | "global"
  hint: string
}> = [
  { id: "douyin", label: "抖音", region: "cn", hint: "9:16" },
  { id: "xiaohongshu", label: "小红书", region: "cn", hint: "9:16 / 3:4" },
  { id: "channels", label: "视频号", region: "cn", hint: "9:16" },
  { id: "bilibili", label: "B站", region: "cn", hint: "16:9 / 原画" },
  { id: "youtube_shorts", label: "YT Shorts", region: "global", hint: "9:16" },
  { id: "instagram_reels", label: "IG Reels", region: "global", hint: "9:16" },
  { id: "tiktok", label: "TikTok", region: "global", hint: "9:16" },
  { id: "youtube", label: "YouTube", region: "global", hint: "16:9" },
  { id: "x", label: "X", region: "global", hint: "H.264" },
]

export function WatchUrlModal({
  open,
  onClose,
  onSaved,
}: {
  open: boolean
  onClose: () => void
  onSaved?: (doc: LibraryDocRecord | null) => void
}) {
  const { t } = useTranslation()
  const [url, setUrl] = useState("")
  const [focusPrompt, setFocusPrompt] = useState("")
  const [maxVideos, setMaxVideos] = useState<"1" | "3" | "5">("3")
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<WatchUrlResult | null>(null)

  async function handleRun() {
    if (!url.trim()) {
      toast.error(t("assetsPage.watchUrl.urlRequired"))
      return
    }
    setRunning(true)
    setResult(null)
    try {
      const res = await watchUrlAndSummarize({
        url: url.trim(),
        focus_prompt: focusPrompt.trim() || undefined,
        max_videos: Number(maxVideos),
        save_to_library: true,
      })
      setResult(res)
      toast.success(t("assetsPage.watchUrl.doneToast", { count: res.watched_videos.length }))
      onSaved?.(res.saved_doc)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("assetsPage.watchUrl.failed"))
    } finally {
      setRunning(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
      title={t("assetsPage.watchUrl.title")}
      description={t("assetsPage.watchUrl.desc")}
      size="lg"
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <Button variant="ghost" size="sm" onClick={onClose}>
            {t("common.close")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            icon={<Sparkles className="size-3.5" />}
            loading={running}
            onClick={() => void handleRun()}
          >
            {running ? t("assetsPage.watchUrl.running") : t("assetsPage.watchUrl.runButton")}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        <TextField
          label={t("assetsPage.watchUrl.urlLabel")}
          placeholder={t("assetsPage.watchUrl.urlPlaceholder")}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto]">
          <TextField
            label={t("assetsPage.watchUrl.focusLabel")}
            placeholder={t("assetsPage.watchUrl.focusPlaceholder")}
            value={focusPrompt}
            onChange={(e) => setFocusPrompt(e.target.value)}
          />
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">
              {t("assetsPage.watchUrl.maxVideosLabel")}
            </span>
            <SegmentedControl
              variant="buttons"
              aria-label={t("assetsPage.watchUrl.maxVideosLabel")}
              value={maxVideos}
              onChange={setMaxVideos}
              options={[
                { value: "1", label: "1" },
                { value: "3", label: "3" },
                { value: "5", label: "5" },
              ]}
            />
          </div>
        </div>

        {result ? (
          <div className="flex flex-col gap-3 border-t border-subtle pt-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge>{result.platform}</Badge>
              <Badge>{result.mode === "profile" ? t("assetsPage.watchUrl.modeProfile") : t("assetsPage.watchUrl.modeVideo")}</Badge>
              {result.watched_videos.map((v, idx) => (
                <Badge key={idx}>
                  {v.watched_video_stream ? "MP4" : v.used_storyboard ? "Storyboard" : "Meta"} · {v.title.slice(0, 22)}
                </Badge>
              ))}
            </div>
            {result.warnings.length > 0 ? (
              <p className="text-xs text-muted-foreground">{result.warnings.join(" / ")}</p>
            ) : null}
            <MarkdownDocEditor
              value={result.summary_markdown}
              onChange={() => {}}
              defaultMode="preview"
              minRows={10}
            />
          </div>
        ) : null}
      </div>
    </Dialog>
  )
}

export function MultiPlatformExportModal({
  open,
  outputId,
  outputTitle,
  onClose,
  onExported,
}: {
  open: boolean
  outputId: string | null
  outputTitle: string
  onClose: () => void
  onExported?: (variants: ExportedVariantRecord[]) => void
}) {
  const { t } = useTranslation()
  const [selected, setSelected] = useState<VariantPlatformId[]>([
    "douyin",
    "xiaohongshu",
    "youtube_shorts",
    "instagram_reels",
    "tiktok",
  ])
  const [mode, setMode] = useState<VariantAdaptMode>("subtle_dedup")
  const [aspect, setAspect] = useState<"source" | "9:16" | "16:9" | "3:4">("source")
  const [running, setRunning] = useState(false)
  const [exported, setExported] = useState<ExportedVariantRecord[]>([])

  function togglePlatform(id: VariantPlatformId) {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  async function handleExport() {
    if (!outputId || selected.length === 0) {
      toast.error(t("assetsPage.variants.pickOne"))
      return
    }
    setRunning(true)
    setExported([])
    try {
      const res = await exportPlatformVariants(
        outputId,
        selected.map((platform) => ({
          platform,
          mode,
          target_aspect: aspect,
        })),
      )
      setExported(res.variants)
      toast.success(t("assetsPage.variants.doneToast", { count: res.variants.length }))
      onExported?.(res.variants)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("assetsPage.variants.failed"))
    } finally {
      setRunning(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
      title={t("assetsPage.variants.title")}
      description={`${outputTitle} · ${t("assetsPage.variants.desc")}`}
      size="lg"
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <Button variant="ghost" size="sm" onClick={onClose}>
            {t("common.close")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            icon={<Globe className="size-3.5" />}
            loading={running}
            disabled={selected.length === 0}
            onClick={() => void handleExport()}
          >
            {running
              ? t("assetsPage.variants.running")
              : t("assetsPage.variants.runButton", { count: selected.length })}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            {t("assetsPage.variants.platformsLabel")}
          </span>
          <div className="flex flex-wrap gap-2">
            {GLOBAL_VARIANT_PLATFORMS.map((p) => {
              const active = selected.includes(p.id)
              return (
                <Button
                  key={p.id}
                  size="sm"
                  variant={active ? "primary" : "secondary"}
                  onClick={() => togglePlatform(p.id)}
                >
                  {p.label}
                  <span className="ml-1 text-[11px] opacity-70">{p.hint}</span>
                </Button>
              )
            })}
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            {t("assetsPage.variants.modeLabel")}
          </span>
          <SegmentedControl
            variant="buttons"
            aria-label={t("assetsPage.variants.modeLabel")}
            value={mode}
            onChange={setMode}
            options={[
              { value: "subtle_dedup", label: t("assetsPage.variants.modeSubtle") },
              { value: "exact", label: t("assetsPage.variants.modeExact") },
              { value: "reframe_pad", label: t("assetsPage.variants.modePad") },
              { value: "reframe_crop", label: t("assetsPage.variants.modeCrop") },
            ]}
          />
        </div>

        <div className="flex flex-col gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            {t("assetsPage.variants.aspectLabel")}
          </span>
          <SegmentedControl
            variant="buttons"
            aria-label={t("assetsPage.variants.aspectLabel")}
            value={aspect}
            onChange={setAspect}
            options={[
              { value: "source", label: t("assetsPage.variants.aspectSource") },
              { value: "9:16", label: "9:16" },
              { value: "16:9", label: "16:9" },
              { value: "3:4", label: "3:4" },
            ]}
          />
        </div>

        {exported.length > 0 ? (
          <div className="flex flex-col gap-2 border-t border-subtle pt-3">
            <span className="text-xs font-medium text-foreground">
              {t("assetsPage.variants.exportedListTitle")}
            </span>
            <div className="divide-y divide-[var(--border-subtle)] rounded-md border border-subtle bg-secondary/40">
              {exported.map((item) => (
                <div key={item.output_id} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
                  <div className="flex min-w-0 items-center gap-2">
                    <Video className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate font-medium text-foreground">{item.title}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2 text-muted-foreground">
                    <span>{item.width}×{item.height}</span>
                    <Badge>{item.sha256.slice(0, 8)}</Badge>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </Dialog>
  )
}
