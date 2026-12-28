"use client"

import { useCallback, useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import { Button } from "@/components/ui/button-clean"
import { Dialog } from "@/components/ui/dialog-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import { Tooltip } from "@/components/ui/tooltip-clean"
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  Share2,
} from "@/components/ui/icons"
import {
  createOutputShare,
  revokeOutputShare,
  type OutputShareInfo,
} from "@/lib/outputShare"

export function OutputShareAction({
  outputId,
  videoUrl,
  isStaleDraft = false,
  compact = false,
  onRequestExport,
}: {
  outputId?: string | null
  videoUrl?: string | null
  isStaleDraft?: boolean
  compact?: boolean
  onRequestExport?: () => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [revoking, setRevoking] = useState(false)
  const [share, setShare] = useState<OutputShareInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    setShare(null)
    setError(null)
    setCopied(false)
  }, [outputId])

  const loadShare = useCallback(
    async (regenerate = false) => {
      if (!outputId) return
      setLoading(true)
      setError(null)
      try {
        const result = await createOutputShare(outputId, { regenerate })
        setShare(result)
        setOpen(true)
        if (regenerate) {
          toast.success(t("workbench.share.linkReset"))
        }
      } catch (err) {
        const message =
          err instanceof Error ? err.message : t("workbench.share.failed")
        setError(message)
        toast.error(message)
      } finally {
        setLoading(false)
      }
    },
    [outputId, t],
  )

  const shareUrl =
    share && typeof window !== "undefined"
      ? new URL(share.share_path, window.location.origin).href
      : share?.share_path ?? ""

  const handleCopy = useCallback(() => {
    if (!shareUrl || !navigator.clipboard) return
    void navigator.clipboard.writeText(shareUrl).then(
      () => {
        setCopied(true)
        toast.success(t("workbench.share.linkCopied"))
        window.setTimeout(() => setCopied(false), 1800)
      },
      () => {},
    )
  }, [shareUrl, t])

  const handleRevoke = useCallback(async () => {
    if (!outputId) return
    setRevoking(true)
    try {
      await revokeOutputShare(outputId)
      setShare(null)
      setOpen(false)
      toast.success(t("workbench.share.linkDisabled"))
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : t("workbench.share.failed"),
      )
    } finally {
      setRevoking(false)
    }
  }, [outputId, t])

  const handleTrigger = () => {
    if (!outputId) {
      setOpen(true)
      return
    }
    void loadShare(false)
  }

  const downloadHref = share?.video_url || videoUrl || null

  return (
    <>
      {compact ? (
        <Tooltip
          content={
            loading
              ? t("workbench.share.generating")
              : t("workbench.share.exportAction")
          }
          side="bottom"
          delay={250}
        >
          <IconButton
            size="sm"
            variant="ghost"
            disabled={loading}
            label={
              loading
                ? t("workbench.share.generating")
                : t("workbench.share.exportAction")
            }
            icon={
              loading ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Share2 className="size-3.5" />
              )
            }
            onClick={handleTrigger}
          />
        </Tooltip>
      ) : (
        <Button
          size="sm"
          variant="secondary"
          disabled={loading}
          icon={
            loading ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Share2 className="size-3.5" />
            )
          }
          onClick={handleTrigger}
        >
          {loading
            ? t("workbench.share.generating")
            : t("workbench.share.exportAction")}
        </Button>
      )}

      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) setOpen(false)
        }}
        title={t("workbench.share.dialogTitle")}
        description={
          outputId
            ? t("workbench.share.dialogDescription")
            : t("workbench.share.notExportedDescription")
        }
        closeLabel={t("common.close")}
        size="md"
      >
        {!outputId ? (
          <div className="space-y-4">
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t("workbench.share.notExportedHint")}
            </p>
            <div className="flex justify-end gap-2">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setOpen(false)}
              >
                {t("common.cancel")}
              </Button>
              {onRequestExport ? (
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => {
                    onRequestExport()
                    setOpen(false)
                  }}
                >
                  {t("workbench.share.askToExport")}
                </Button>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {isStaleDraft ? (
              <p className="rounded-lg border border-subtle bg-muted px-3 py-2 text-xs text-muted-foreground">
                {t("workbench.share.staleDraftNotice")}
              </p>
            ) : null}

            {error ? (
              <p className="text-xs text-destructive">{error}</p>
            ) : null}

            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={shareUrl}
                aria-label={t("workbench.share.publicLinkLabel")}
                onFocus={(e) => e.currentTarget.select()}
                className="h-9 min-w-0 flex-1 rounded-md border border-subtle bg-muted px-3 font-mono text-xs text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              />
              <Button
                size="sm"
                variant="primary"
                icon={
                  copied ? (
                    <Check className="size-3.5" />
                  ) : (
                    <Copy className="size-3.5" />
                  )
                }
                disabled={!shareUrl}
                onClick={handleCopy}
              >
                {copied
                  ? t("workbench.share.copied")
                  : t("workbench.share.copyLink")}
              </Button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-subtle pt-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {shareUrl ? (
                  <a
                    href={shareUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex"
                  >
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<ExternalLink className="size-3.5" />}
                    >
                      {t("workbench.share.openPage")}
                    </Button>
                  </a>
                ) : null}
                {downloadHref ? (
                  <a
                    href={downloadHref}
                    download
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex"
                  >
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<Download className="size-3.5" />}
                    >
                      {t("workbench.player.download")}
                    </Button>
                  </a>
                ) : null}
              </div>

              <div className="flex items-center gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={loading || revoking}
                  icon={<RefreshCw className="size-3.5" />}
                  onClick={() => void loadShare(true)}
                >
                  {t("workbench.share.resetLink")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={loading || revoking}
                  onClick={() => void handleRevoke()}
                >
                  {t("workbench.share.disableLink")}
                </Button>
              </div>
            </div>
          </div>
        )}
      </Dialog>
    </>
  )
}
