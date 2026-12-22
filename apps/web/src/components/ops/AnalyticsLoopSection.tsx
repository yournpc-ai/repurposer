import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge-clean"
import { Button } from "@/components/ui/button-clean"
import { Card, CardContent, CardHeader } from "@/components/ui/card-clean"
import { Dialog } from "@/components/ui/dialog-clean"
import { EmptyState } from "@/components/ui/empty-state-clean"
import { Check, Copy, ExternalLink, Plus, RefreshCw } from "@/components/ui/icons"
import { Select, type SelectOption } from "@/components/ui/select-clean"
import { TextArea } from "@/components/ui/text-area-clean"
import { TextField } from "@/components/ui/text-field-clean"
import {
  SOCIAL_PLATFORM_CATALOG,
  formatCompactMetric,
  type DesktopMetricSnapshot,
  type DesktopMetricWindowTag,
  type DesktopOpsBridge,
  type DesktopPublicationRecord,
  type SocialPlatformId,
} from "@/lib/opsTypes"

interface AnalyticsLoopSectionProps {
  ops: DesktopOpsBridge
  weeklyDigest: string
  publications: DesktopPublicationRecord[]
  snapshots: DesktopMetricSnapshot[]
  onChanged: () => Promise<void> | void
}

function parseOptionalNumber(raw: string): number | null {
  const cleaned = raw.trim().replace(/,/g, "")
  if (!cleaned) return null
  const num = Number(cleaned)
  return Number.isFinite(num) ? num : null
}

export function AnalyticsLoopSection({
  ops,
  weeklyDigest,
  publications,
  snapshots,
  onChanged,
}: AnalyticsLoopSectionProps) {
  const { t } = useTranslation()
  const [copiedDigest, setCopiedDigest] = useState(false)
  const [syncingPlatform, setSyncingPlatform] = useState<SocialPlatformId | null>(null)

  // Manual snapshot dialog
  const [snapshotTarget, setSnapshotTarget] =
    useState<DesktopPublicationRecord | null>(null)
  const [windowTag, setWindowTag] = useState<DesktopMetricWindowTag>("24h")
  const [viewsText, setViewsText] = useState("")
  const [likesText, setLikesText] = useState("")
  const [bookmarksText, setBookmarksText] = useState("")
  const [commentsText, setCommentsText] = useState("")
  const [sharesText, setSharesText] = useState("")
  const [completionText, setCompletionText] = useState("")
  const [notesText, setNotesText] = useState("")
  const [savingSnapshot, setSavingSnapshot] = useState(false)

  const publishedWorks = useMemo(
    () => publications.filter((p) => p.status === "published"),
    [publications],
  )

  const latestSnapshotByPubId = useMemo(() => {
    const map = new Map<string, DesktopMetricSnapshot>()
    for (const snap of snapshots) {
      const existing = map.get(snap.publicationId)
      if (!existing || snap.capturedAt > existing.capturedAt) {
        map.set(snap.publicationId, snap)
      }
    }
    return map
  }, [snapshots])

  const handleCopyDigest = async () => {
    if (!weeklyDigest.trim()) return
    try {
      await navigator.clipboard.writeText(weeklyDigest)
      setCopiedDigest(true)
      toast.success(t("ops.analytics.digestCopied"))
      window.setTimeout(() => setCopiedDigest(false), 1800)
    } catch {
      toast.error(t("common.requestFailed"))
    }
  }

  const handleSyncPlatform = async (platform: SocialPlatformId) => {
    setSyncingPlatform(platform)
    const platformLabel = t(`ops.platforms.${platform}`)
    try {
      const res = await ops.syncCreatorMetrics(platform)
      if (res.captchaDetected) {
        toast.error(t("ops.analytics.syncCaptcha", { platform: platformLabel }))
      } else if (res.needsLogin) {
        toast.error(t("ops.analytics.syncNeedsLogin", { platform: platformLabel }))
      } else if (res.error) {
        toast.error(res.error)
      } else if (res.syncedCount === 0) {
        toast.info(t("ops.analytics.syncEmpty", { platform: platformLabel }))
      } else {
        toast.success(
          t("ops.analytics.syncSucceeded", {
            platform: platformLabel,
            count: res.syncedCount,
          }),
        )
      }
      await onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setSyncingPlatform(null)
    }
  }

  const openSnapshotDialog = (pub: DesktopPublicationRecord) => {
    setSnapshotTarget(pub)
    setWindowTag("24h")
    setViewsText("")
    setLikesText("")
    setBookmarksText("")
    setCommentsText("")
    setSharesText("")
    setCompletionText("")
    setNotesText("")
  }

  const handleSaveSnapshot = async () => {
    if (!snapshotTarget) return
    setSavingSnapshot(true)
    try {
      await ops.recordMetricSnapshot({
        publicationId: snapshotTarget.id,
        platform: snapshotTarget.platform,
        windowTag,
        views: parseOptionalNumber(viewsText),
        likes: parseOptionalNumber(likesText),
        bookmarks: parseOptionalNumber(bookmarksText),
        comments: parseOptionalNumber(commentsText),
        shares: parseOptionalNumber(sharesText),
        completionRate: parseOptionalNumber(completionText),
        notes: notesText.trim() || null,
      })
      toast.success(t("ops.analytics.snapshotSaved"))
      setSnapshotTarget(null)
      await onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setSavingSnapshot(false)
    }
  }

  const windowOptions: SelectOption[] = (["24h", "72h", "7d", "manual"] as const).map(
    (w) => ({
      value: w,
      label: t(`ops.analytics.window.${w}`),
    }),
  )

  return (
    <div className="flex flex-col gap-6">
      {/* Weekly Feedback Digest */}
      <Card>
        <CardHeader
          title={t("ops.analytics.digestTitle")}
          description={t("ops.analytics.digestDesc")}
          action={
            <Button
              variant="secondary"
              size="sm"
              disabled={!weeklyDigest.trim()}
              icon={
                copiedDigest ? (
                  <Check className="size-3.5" />
                ) : (
                  <Copy className="size-3.5" />
                )
              }
              onClick={() => void handleCopyDigest()}
            >
              {copiedDigest ? t("common.copied") : t("ops.analytics.copyDigest")}
            </Button>
          }
        />
        <CardContent>
          {weeklyDigest.trim() ? (
            <pre className="whitespace-pre-wrap rounded-lg border border-subtle bg-muted/35 p-3 font-mono text-[12px] leading-relaxed text-foreground/90">
              {weeklyDigest}
            </pre>
          ) : (
            <p className="text-[13px] text-muted-foreground">
              {t("ops.analytics.digestEmpty")}
            </p>
          )}
        </CardContent>
      </Card>

      {/* Per-platform quick sync */}
      <Card>
        <CardHeader
          title={t("ops.analytics.syncTitle")}
          description={t("ops.analytics.syncDesc")}
        />
        <CardContent className="flex flex-wrap gap-2">
          {SOCIAL_PLATFORM_CATALOG.map((platform) => (
            <Button
              key={platform.id}
              variant="secondary"
              size="sm"
              loading={syncingPlatform === platform.id}
              icon={<RefreshCw className="size-3.5" />}
              onClick={() => void handleSyncPlatform(platform.id)}
            >
              {syncingPlatform === platform.id
                ? t("ops.analytics.syncing")
                : t("ops.analytics.syncPlatform", {
                    platform: t(`ops.platforms.${platform.id}`),
                  })}
            </Button>
          ))}
        </CardContent>
      </Card>

      {/* Published Works Table */}
      <div className="flex flex-col gap-3">
        <div>
          <h2 className="text-[15px] font-semibold tracking-tight text-foreground">
            {t("ops.analytics.tableTitle")}
          </h2>
          <p className="mt-0.5 text-[13px] text-muted-foreground">
            {t("ops.analytics.tableDesc")}
          </p>
        </div>

        {publishedWorks.length === 0 ? (
          <EmptyState
            icon={<RefreshCw className="size-6" />}
            title={t("ops.analytics.emptyTitle")}
            text={t("ops.analytics.emptyText")}
          />
        ) : (
          <Card className="overflow-hidden p-0">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] border-collapse text-left text-[12.5px]">
                <thead>
                  <tr className="border-b border-subtle bg-muted/30 text-[11.5px] font-medium text-muted-foreground">
                    <th className="px-4 py-2.5">{t("ops.analytics.colWork")}</th>
                    <th className="px-3 py-2.5">{t("ops.analytics.colPlatform")}</th>
                    <th className="px-3 py-2.5">{t("ops.analytics.colWindow")}</th>
                    <th className="px-3 py-2.5 text-right">{t("ops.analytics.colViews")}</th>
                    <th className="px-3 py-2.5 text-right">{t("ops.analytics.colLikes")}</th>
                    <th className="px-3 py-2.5 text-right">{t("ops.analytics.colBookmarks")}</th>
                    <th className="px-3 py-2.5 text-right">{t("ops.analytics.colComments")}</th>
                    <th className="px-3 py-2.5 text-right">{t("ops.analytics.colCompletion")}</th>
                    <th className="px-4 py-2.5 text-right">{t("ops.analytics.colActions")}</th>
                  </tr>
                </thead>
                <tbody>
                  {publishedWorks.map((pub) => {
                    const snap =
                      latestSnapshotByPubId.get(pub.id) ?? pub.latestMetrics ?? null
                    return (
                      <tr
                        key={pub.id}
                        className="border-b border-subtle last:border-b-0"
                      >
                        <td className="max-w-[240px] px-4 py-3">
                          <div className="flex flex-col gap-0.5">
                            <span className="truncate font-medium text-foreground">
                              {pub.title || t("common.untitled")}
                            </span>
                            {pub.publishedUrl ? (
                              <a
                                href={pub.publishedUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex w-fit items-center gap-1 text-[11.5px] text-muted-foreground hover:text-foreground hover:underline"
                              >
                                <ExternalLink className="size-3" />
                                <span>{t("ops.analytics.openPublished")}</span>
                              </a>
                            ) : null}
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <Badge tone="info">{t(`ops.platforms.${pub.platform}`)}</Badge>
                        </td>
                        <td className="px-3 py-3">
                          {snap ? (
                            <Badge tone="neutral">
                              {t(`ops.analytics.window.${snap.windowTag}`)}
                            </Badge>
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              {t("ops.analytics.noSnapshot")}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-3 text-right font-mono">
                          {formatCompactMetric(snap?.views)}
                        </td>
                        <td className="px-3 py-3 text-right font-mono">
                          {formatCompactMetric(snap?.likes)}
                        </td>
                        <td className="px-3 py-3 text-right font-mono">
                          {formatCompactMetric(snap?.bookmarks)}
                        </td>
                        <td className="px-3 py-3 text-right font-mono">
                          {formatCompactMetric(snap?.comments)}
                        </td>
                        <td className="px-3 py-3 text-right font-mono">
                          {typeof snap?.completionRate === "number"
                            ? `${snap.completionRate.toFixed(1)}%`
                            : "--"}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <Button
                            variant="secondary"
                            size="sm"
                            icon={<Plus className="size-3.5" />}
                            onClick={() => openSnapshotDialog(pub)}
                          >
                            {t("ops.analytics.recordSnapshot")}
                          </Button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </Card>
        )}
      </div>

      {/* Manual Snapshot Dialog */}
      <Dialog
        open={Boolean(snapshotTarget)}
        onOpenChange={(open) => {
          if (!open) setSnapshotTarget(null)
        }}
        size="md"
        title={t("ops.analytics.snapshotModalTitle")}
        description={
          snapshotTarget
            ? `${t(`ops.platforms.${snapshotTarget.platform}`)} · ${snapshotTarget.title}`
            : t("ops.analytics.snapshotModalDesc")
        }
        closeLabel={t("common.close")}
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setSnapshotTarget(null)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={savingSnapshot}
              onClick={() => void handleSaveSnapshot()}
            >
              {t("common.save")}
            </Button>
          </div>
        }
      >
        <div className="flex flex-col gap-3">
          <Select
            label={t("ops.analytics.windowLabel")}
            options={windowOptions}
            value={windowTag}
            onChange={(val) => setWindowTag(val as DesktopMetricWindowTag)}
          />
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <TextField
              label={t("ops.analytics.viewsLabel")}
              value={viewsText}
              onChange={(e) => setViewsText(e.target.value)}
            />
            <TextField
              label={t("ops.analytics.likesLabel")}
              value={likesText}
              onChange={(e) => setLikesText(e.target.value)}
            />
            <TextField
              label={t("ops.analytics.bookmarksLabel")}
              value={bookmarksText}
              onChange={(e) => setBookmarksText(e.target.value)}
            />
            <TextField
              label={t("ops.analytics.commentsLabel")}
              value={commentsText}
              onChange={(e) => setCommentsText(e.target.value)}
            />
            <TextField
              label={t("ops.analytics.sharesLabel")}
              value={sharesText}
              onChange={(e) => setSharesText(e.target.value)}
            />
            <TextField
              label={t("ops.analytics.completionLabel")}
              value={completionText}
              onChange={(e) => setCompletionText(e.target.value)}
            />
          </div>
          <TextArea
            label={t("ops.analytics.notesLabel")}
            placeholder={t("ops.analytics.notesPlaceholder")}
            minRows={2}
            maxRows={4}
            value={notesText}
            onChange={(e) => setNotesText(e.target.value)}
          />
        </div>
      </Dialog>
    </div>
  )
}
