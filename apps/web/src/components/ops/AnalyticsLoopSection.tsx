import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge-clean"
import { StudioSidePanelPortal } from "@/components/StudioSidePanelContext"
import { Button } from "@/components/ui/button-clean"
import {
  CompactBreakdown,
  type BreakdownItem,
} from "@/components/ui/compact-breakdown-clean"
import { Dialog } from "@/components/ui/dialog-clean"
import { EmptyState } from "@/components/ui/empty-state-clean"
import {
  Check,
  Copy,
  ExternalLink,
  Globe,
  MessageSquarePlus,
  Plus,
  RefreshCw,
  Save,
  ThumbsUp,
} from "@/components/ui/icons"
import { Select, type SelectOption } from "@/components/ui/select-clean"
import { StatCard } from "@/components/ui/stat-card-clean"
import { TextArea } from "@/components/ui/text-area-clean"
import { TextField } from "@/components/ui/text-field-clean"
import { TrendChart, type TrendSeries } from "@/components/ui/trend-chart-clean"
import {
  SOCIAL_PLATFORM_CATALOG,
  formatCompactMetric,
  type DesktopMetricSnapshot,
  type DesktopMetricWindowTag,
  type DesktopOpsBridge,
  type DesktopPublicationRecord,
  type SocialPlatformId,
} from "@/lib/opsTypes"
import { PlatformIcon } from "@/components/publish/PlatformIcon"
import { cn } from "@/lib/utils"

interface AnalyticsLoopSectionProps {
  ops: DesktopOpsBridge
  weeklyDigest: string
  publications: DesktopPublicationRecord[]
  snapshots: DesktopMetricSnapshot[]
  onChanged: () => Promise<void> | void
}

type ActiveMetric = "views" | "likes" | "bookmarks" | "comments"

const METRIC_COLORS: Record<ActiveMetric, string> = {
  views: "var(--aui-blue, #0190fe)",
  likes: "var(--aui-pink, #ee3e9e)",
  bookmarks: "var(--aui-amber, #e8b000)",
  comments: "var(--aui-teal, #13b3a0)",
}

const PLATFORM_COLORS: Record<SocialPlatformId, string> = {
  youtube: "var(--aui-blue, #0190fe)",
  x: "rgba(0, 96, 226, 0.58)",
  tiktok: "var(--aui-teal, #13b3a0)",
  instagram: "var(--aui-pink, #ee3e9e)",
  xiaohongshu: "var(--aui-amber, #e8b000)",
  douyin: "var(--aui-purple, #a651f0)",
  bilibili: "var(--aui-green, #5fc88a)",
  channels: "rgba(120, 128, 142, 0.72)",
}

function parseOptionalNumber(raw: string): number | null {
  const cleaned = raw.trim().replace(/,/g, "")
  if (!cleaned) return null
  const num = Number(cleaned)
  return Number.isFinite(num) ? num : null
}

function formatRoundedMetric(value: number): string {
  return formatCompactMetric(Math.round(value))
}

function getDateKey(iso: string): string {
  if (/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso.slice(5, 10)
  return iso.slice(0, 10) || "—"
}

function getTimeKey(iso: string): string {
  const match = iso.match(/T(\d{2}:\d{2})/)
  return match ? match[1]! : ""
}

export function AnalyticsLoopSection({
  ops,
  weeklyDigest,
  publications,
  snapshots,
  onChanged,
}: AnalyticsLoopSectionProps) {
  const { t } = useTranslation()
  const [activeMetric, setActiveMetric] = useState<ActiveMetric>("views")
  const [selectedPubId, setSelectedPubId] = useState<string | null>(null)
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

  const effectiveSelectedPubId = useMemo(() => {
    if (publishedWorks.length === 0) return null
    if (selectedPubId && publishedWorks.some((p) => p.id === selectedPubId)) {
      return selectedPubId
    }
    return publishedWorks[0]!.id
  }, [publishedWorks, selectedPubId])

  const selectedPub = useMemo(
    () => publishedWorks.find((p) => p.id === effectiveSelectedPubId) ?? null,
    [effectiveSelectedPubId, publishedWorks],
  )

  const selectedPubSnapshots = useMemo(() => {
    if (!selectedPub) return []
    return snapshots
      .filter((s) => s.publicationId === selectedPub.id)
      .sort((a, b) => b.capturedAt.localeCompare(a.capturedAt) || b.id.localeCompare(a.id))
  }, [selectedPub, snapshots])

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

  const effectiveLatestSnapshots = useMemo(() => {
    const map = new Map<string, DesktopMetricSnapshot>()
    for (const pub of publishedWorks) {
      const snap = latestSnapshotByPubId.get(pub.id) ?? pub.latestMetrics ?? null
      if (snap) map.set(pub.id, snap)
    }
    for (const [pubId, snap] of latestSnapshotByPubId.entries()) {
      if (!map.has(pubId)) map.set(pubId, snap)
    }
    return Array.from(map.values())
  }, [latestSnapshotByPubId, publishedWorks])

  const aggregates = useMemo(() => {
    let totalViews = 0
    let totalLikes = 0
    let totalBookmarks = 0
    let totalComments = 0
    let completionSum = 0
    let completionCount = 0

    for (const snap of effectiveLatestSnapshots) {
      totalViews += typeof snap.views === "number" && Number.isFinite(snap.views) ? snap.views : 0
      totalLikes += typeof snap.likes === "number" && Number.isFinite(snap.likes) ? snap.likes : 0
      totalBookmarks +=
        typeof snap.bookmarks === "number" && Number.isFinite(snap.bookmarks)
          ? snap.bookmarks
          : 0
      totalComments +=
        typeof snap.comments === "number" && Number.isFinite(snap.comments)
          ? snap.comments
          : 0
      if (
        typeof snap.completionRate === "number" &&
        Number.isFinite(snap.completionRate)
      ) {
        completionSum += snap.completionRate
        completionCount += 1
      }
    }

    const avgCompletion =
      completionCount > 0 ? completionSum / completionCount : null
    const engagementRate =
      totalViews > 0
        ? ((totalLikes + totalBookmarks + totalComments) / totalViews) * 100
        : null

    return {
      totalViews,
      totalLikes,
      totalBookmarks,
      totalComments,
      avgCompletion,
      engagementRate,
    }
  }, [effectiveLatestSnapshots])

  const activeMetricLabel = useMemo(() => {
    switch (activeMetric) {
      case "likes":
        return t("ops.analytics.metricLikes")
      case "bookmarks":
        return t("ops.analytics.metricBookmarks")
      case "comments":
        return t("ops.analytics.metricComments")
      default:
        return t("ops.analytics.metricViews")
    }
  }, [activeMetric, t])

  const { chartLabels, chartTooltipLabels, chartSeries } = useMemo(() => {
    const sorted = [...snapshots].sort((a, b) =>
      a.capturedAt.localeCompare(b.capturedAt) || a.id.localeCompare(b.id),
    )

    const countsByDate = new Map<string, number>()
    for (const snap of sorted) {
      const dateKey = getDateKey(snap.capturedAt)
      countsByDate.set(dateKey, (countsByDate.get(dateKey) ?? 0) + 1)
    }

    const labels: string[] = []
    const tooltipLabels: string[] = []
    const values: (number | null)[] = []

    for (const snap of sorted) {
      const dateKey = getDateKey(snap.capturedAt)
      const timeKey = getTimeKey(snap.capturedAt)
      const windowLabel = t(`ops.analytics.window.${snap.windowTag}`)
      const sharedDay = (countsByDate.get(dateKey) ?? 0) > 1

      labels.push(sharedDay ? `${dateKey} · ${windowLabel}` : dateKey)
      tooltipLabels.push(
        `${dateKey}${timeKey ? ` ${timeKey}` : ""} · ${t(`ops.platforms.${snap.platform}`)} · ${windowLabel}`,
      )

      const raw = snap[activeMetric]
      values.push(typeof raw === "number" && Number.isFinite(raw) ? raw : null)
    }

    const series: TrendSeries[] = [
      {
        label: activeMetricLabel,
        values,
        color: METRIC_COLORS[activeMetric],
      },
    ]

    return { chartLabels: labels, chartTooltipLabels: tooltipLabels, chartSeries: series }
  }, [activeMetric, activeMetricLabel, snapshots, t])

  const breakdownItems = useMemo<BreakdownItem[]>(() => {
    const totals = new Map<SocialPlatformId, number>()
    for (const snap of effectiveLatestSnapshots) {
      const val = snap[activeMetric]
      if (typeof val !== "number" || !Number.isFinite(val) || val <= 0) continue
      totals.set(snap.platform, (totals.get(snap.platform) ?? 0) + val)
    }

    return Array.from(totals.entries())
      .map(([platform, value]) => ({
        id: platform,
        label: t(`ops.platforms.${platform}`),
        value,
        color: PLATFORM_COLORS[platform],
      }))
      .sort((a, b) => b.value - a.value)
  }, [activeMetric, effectiveLatestSnapshots, t])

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

  const selectedPubLatestSnap = selectedPub
    ? (latestSnapshotByPubId.get(selectedPub.id) ?? selectedPub.latestMetrics ?? null)
    : null

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
      {/* Center Pane: Visual Dashboard + Published Works Table */}
      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-5 py-4">
        {/* Interactive Metric Selector Cards */}
        <div
          role="tablist"
          aria-label={t("ops.analytics.trendTitle")}
          className="grid grid-cols-2 gap-3 lg:grid-cols-4"
        >
          <StatCard
            className="h-full"
            label={t("ops.analytics.metricViews")}
            icon={<Globe className="size-3.5" />}
            value={aggregates.totalViews}
            format={formatRoundedMetric}
            selected={activeMetric === "views"}
            onClick={() => setActiveMetric("views")}
            hitProps={{
              role: "tab",
              "aria-selected": activeMetric === "views",
            }}
            footer={
              aggregates.avgCompletion !== null
                ? `${t("ops.analytics.avgCompletion")}: ${aggregates.avgCompletion.toFixed(1)}%`
                : undefined
            }
          />
          <StatCard
            className="h-full"
            label={t("ops.analytics.metricLikes")}
            icon={<ThumbsUp className="size-3.5" />}
            value={aggregates.totalLikes}
            format={formatRoundedMetric}
            selected={activeMetric === "likes"}
            onClick={() => setActiveMetric("likes")}
            hitProps={{
              role: "tab",
              "aria-selected": activeMetric === "likes",
            }}
            footer={
              aggregates.engagementRate !== null
                ? `${t("ops.analytics.engagementRate")}: ${aggregates.engagementRate.toFixed(1)}%`
                : undefined
            }
          />
          <StatCard
            className="h-full"
            label={t("ops.analytics.metricBookmarks")}
            icon={<Save className="size-3.5" />}
            value={aggregates.totalBookmarks}
            format={formatRoundedMetric}
            selected={activeMetric === "bookmarks"}
            onClick={() => setActiveMetric("bookmarks")}
            hitProps={{
              role: "tab",
              "aria-selected": activeMetric === "bookmarks",
            }}
          />
          <StatCard
            className="h-full"
            label={t("ops.analytics.metricComments")}
            icon={<MessageSquarePlus className="size-3.5" />}
            value={aggregates.totalComments}
            format={formatRoundedMetric}
            selected={activeMetric === "comments"}
            onClick={() => setActiveMetric("comments")}
            hitProps={{
              role: "tab",
              "aria-selected": activeMetric === "comments",
            }}
          />
        </div>

        {/* 2-Column Visual Intelligence Row */}
        <div className="grid grid-cols-1 items-stretch gap-5 lg:grid-cols-12">
          <div className="flex flex-col gap-3 rounded-xl bg-foreground/[0.02] p-4 lg:col-span-7">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h2 className="text-[13px] font-medium text-foreground">
                  {t("ops.analytics.trendTitle")}
                </h2>
                <p className="mt-0.5 text-[12px] text-muted-foreground">
                  {t("ops.analytics.trendDesc")}
                </p>
              </div>
              <Badge tone="neutral" size="md">
                {activeMetricLabel}
              </Badge>
            </div>
            <div className="flex flex-1 flex-col justify-center pt-1">
              <TrendChart
                variant="area"
                height={200}
                labels={chartLabels}
                tooltipLabels={chartTooltipLabels}
                series={chartSeries}
                format={formatRoundedMetric}
                label={activeMetricLabel}
                emptyText={t("ops.analytics.trendEmpty")}
              />
            </div>
          </div>

          <div className="lg:col-span-5">
            <CompactBreakdown
              className="h-full !max-w-none"
              title={t("ops.analytics.breakdownTitle")}
              items={breakdownItems}
              format={formatRoundedMetric}
              totalLabel={t("ops.analytics.breakdownTotalLabel")}
              footer={
                breakdownItems.length === 0 ? (
                  <span className="text-xs text-muted-foreground">
                    {t("ops.analytics.breakdownEmpty")}
                  </span>
                ) : undefined
              }
            />
          </div>
        </div>

        {/* Published Works Performance Table */}
        <div className="flex flex-col gap-2">
          <div>
            <h2 className="text-[13px] font-medium text-foreground">
              {t("ops.analytics.tableTitle")}
            </h2>
            <p className="mt-0.5 text-[12px] text-muted-foreground">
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
            <div className="overflow-x-auto border-t border-border/50">
              <table className="w-full min-w-[700px] border-collapse text-left text-[12.5px]">
                <thead>
                  <tr className="border-b border-border text-[11.5px] font-medium text-muted-foreground/70">
                    <th className="px-2.5 py-2.5 font-medium">{t("ops.analytics.colWork")}</th>
                    <th className="px-2.5 py-2.5 font-medium">{t("ops.analytics.colPlatform")}</th>
                    <th className="px-2.5 py-2.5 font-medium">{t("ops.analytics.colWindow")}</th>
                    <th className="px-2.5 py-2.5 text-right font-medium">{t("ops.analytics.colViews")}</th>
                    <th className="px-2.5 py-2.5 text-right font-medium">{t("ops.analytics.colLikes")}</th>
                    <th className="px-2.5 py-2.5 text-right font-medium">{t("ops.analytics.colBookmarks")}</th>
                    <th className="px-2.5 py-2.5 text-right font-medium">{t("ops.analytics.colComments")}</th>
                    <th className="px-2.5 py-2.5 text-right font-medium">{t("ops.analytics.colCompletion")}</th>
                    <th className="px-2.5 py-2.5 text-right font-medium">{t("ops.analytics.colActions")}</th>
                  </tr>
                </thead>
                <tbody>
                  {publishedWorks.map((pub) => {
                    const isSelected = pub.id === effectiveSelectedPubId
                    const snap =
                      latestSnapshotByPubId.get(pub.id) ?? pub.latestMetrics ?? null
                    return (
                      <tr
                        key={pub.id}
                        onClick={() => setSelectedPubId(pub.id)}
                        className={cn(
                          "cursor-pointer border-b border-border transition-colors last:border-b-0",
                          isSelected
                            ? "bg-foreground/[0.05]"
                            : "hover:bg-foreground/[0.03]",
                        )}
                      >
                        <td className="max-w-[220px] px-2.5 py-3">
                          <div className="flex flex-col gap-0.5">
                            <span className="truncate text-[13px] font-medium text-foreground">
                              {pub.title || t("common.untitled")}
                            </span>
                            {pub.publishedUrl ? (
                              <a
                                href={pub.publishedUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                className="inline-flex w-fit items-center gap-1 text-[11.5px] text-muted-foreground hover:text-foreground hover:underline"
                              >
                                <ExternalLink className="size-3" />
                                <span>{t("ops.analytics.openPublished")}</span>
                              </a>
                            ) : null}
                          </div>
                        </td>
                        <td className="px-2.5 py-3 text-[12px] text-muted-foreground">
                          <span className="inline-flex items-center gap-1.5">
                            <PlatformIcon platform={pub.platform} className="size-3.5" />
                            <span>{t(`ops.platforms.${pub.platform}`)}</span>
                          </span>
                        </td>
                        <td className="px-2.5 py-3">
                          {snap ? (
                            <Badge tone="neutral">
                              {t(`ops.analytics.window.${snap.windowTag}`)}
                            </Badge>
                          ) : (
                            <span className="text-[12px] text-muted-foreground/75">
                              {t("ops.analytics.noSnapshot")}
                            </span>
                          )}
                        </td>
                        <td className="px-2.5 py-3 text-right font-mono tabular-nums text-foreground">
                          {formatCompactMetric(snap?.views)}
                        </td>
                        <td className="px-2.5 py-3 text-right font-mono tabular-nums text-foreground">
                          {formatCompactMetric(snap?.likes)}
                        </td>
                        <td className="px-2.5 py-3 text-right font-mono tabular-nums text-foreground">
                          {formatCompactMetric(snap?.bookmarks)}
                        </td>
                        <td className="px-2.5 py-3 text-right font-mono tabular-nums text-foreground">
                          {formatCompactMetric(snap?.comments)}
                        </td>
                        <td className="px-2.5 py-3 text-right font-mono tabular-nums text-foreground">
                          {typeof snap?.completionRate === "number"
                            ? `${snap.completionRate.toFixed(1)}%`
                            : "--"}
                        </td>
                        <td className="px-2.5 py-3 text-right">
                          <Button
                            variant="secondary"
                            size="sm"
                            icon={<Plus className="size-3.5" />}
                            onClick={(e) => {
                              e.stopPropagation()
                              openSnapshotDialog(pub)
                            }}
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
          )}
        </div>
      </div>

      {/* Right Persistent Inspector: Sync, Selected Work Snapshots & Digest */}
      <StudioSidePanelPortal fallbackClassName="lg:w-[400px] xl:w-[430px]">
        <div className="flex flex-1 flex-col gap-6 overflow-y-auto px-5 py-4">
          {/* 1. Creator Studio Quick Sync */}
          <section className="flex shrink-0 flex-col gap-3">
            <div>
              <h3 className="text-[13px] font-medium text-foreground">
                {t("ops.analytics.syncTitle")}
              </h3>
              <p className="mt-0.5 text-[12px] text-muted-foreground">
                {t("ops.analytics.syncDesc")}
              </p>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {SOCIAL_PLATFORM_CATALOG.map((platform) => (
                <Button
                  key={platform.id}
                  variant="secondary"
                  size="sm"
                  className="justify-start truncate"
                  loading={syncingPlatform === platform.id}
                  icon={<PlatformIcon platform={platform.id} className="size-3.5" />}
                  onClick={() => void handleSyncPlatform(platform.id)}
                >
                  {syncingPlatform === platform.id
                    ? t("ops.analytics.syncing")
                    : t("ops.analytics.syncPlatform", {
                        platform: t(`ops.platforms.${platform.id}`),
                      })}
                </Button>
              ))}
            </div>
          </section>

          {/* 2. Selected Work Snapshots */}
          <section className="flex shrink-0 flex-col gap-3 border-t border-border pt-5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[13px] font-medium text-foreground">
                {t("ops.analytics.inspectorWorkTitle")}
              </h3>
              {selectedPub ? (
                <span className="inline-flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
                  <PlatformIcon platform={selectedPub.platform} className="size-3.5" />
                  <span>{t(`ops.platforms.${selectedPub.platform}`)}</span>
                </span>
              ) : null}
            </div>
            {!selectedPub ? (
              <p className="text-[12px] leading-relaxed text-muted-foreground">
                {t("ops.analytics.inspectorWorkEmpty")}
              </p>
            ) : (
              <div className="flex flex-col gap-3">
                <div className="flex flex-col gap-0.5">
                  <span className="text-[13px] font-medium text-foreground">
                    {selectedPub.title || t("common.untitled")}
                  </span>
                  {selectedPub.publishedUrl ? (
                    <a
                      href={selectedPub.publishedUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex w-fit items-center gap-1 text-[11.5px] text-muted-foreground hover:text-foreground hover:underline"
                    >
                      <ExternalLink className="size-3" />
                      <span>{t("ops.analytics.openPublished")}</span>
                    </a>
                  ) : null}
                </div>

                {selectedPubLatestSnap ? (
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-[10px] bg-foreground/[0.025] px-3 py-2.5 text-[11.5px]">
                    <div className="flex items-baseline justify-between gap-2">
                      <dt className="text-muted-foreground">{t("ops.analytics.colViews")}</dt>
                      <dd className="font-mono font-medium tabular-nums text-foreground">
                        {formatCompactMetric(selectedPubLatestSnap.views)}
                      </dd>
                    </div>
                    <div className="flex items-baseline justify-between gap-2">
                      <dt className="text-muted-foreground">{t("ops.analytics.colLikes")}</dt>
                      <dd className="font-mono font-medium tabular-nums text-foreground">
                        {formatCompactMetric(selectedPubLatestSnap.likes)}
                      </dd>
                    </div>
                    <div className="flex items-baseline justify-between gap-2">
                      <dt className="text-muted-foreground">{t("ops.analytics.colBookmarks")}</dt>
                      <dd className="font-mono font-medium tabular-nums text-foreground">
                        {formatCompactMetric(selectedPubLatestSnap.bookmarks)}
                      </dd>
                    </div>
                    <div className="flex items-baseline justify-between gap-2">
                      <dt className="text-muted-foreground">{t("ops.analytics.colComments")}</dt>
                      <dd className="font-mono font-medium tabular-nums text-foreground">
                        {formatCompactMetric(selectedPubLatestSnap.comments)}
                      </dd>
                    </div>
                    {typeof selectedPubLatestSnap.completionRate === "number" ? (
                      <div className="col-span-2 border-t border-border pt-1.5 text-[11.5px] text-muted-foreground tabular-nums">
                        {`${t("ops.analytics.avgCompletion")}: ${selectedPubLatestSnap.completionRate.toFixed(1)}%`}
                      </div>
                    ) : null}
                  </dl>
                ) : (
                  <p className="text-[12px] text-muted-foreground">
                    {t("ops.analytics.noSnapshot")}
                  </p>
                )}

                {selectedPubSnapshots.length > 0 ? (
                  <div className="flex flex-col">
                    {selectedPubSnapshots.slice(0, 5).map((snap) => (
                      <div
                        key={snap.id}
                        className="flex items-center justify-between gap-2 border-b border-border py-2 text-[11.5px] last:border-b-0"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <Badge tone="neutral">
                            {t(`ops.analytics.window.${snap.windowTag}`)}
                          </Badge>
                          <span className="truncate font-mono text-[11px] text-muted-foreground">
                            {getDateKey(snap.capturedAt)}
                            {getTimeKey(snap.capturedAt) ? ` ${getTimeKey(snap.capturedAt)}` : ""}
                          </span>
                        </div>
                        <span className="shrink-0 font-mono text-[11.5px] tabular-nums text-foreground/85">
                          {`${formatCompactMetric(snap.views)} / ${formatCompactMetric(snap.likes)}`}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : null}

                <div>
                  <Button
                    variant="primary"
                    size="sm"
                    icon={<Plus className="size-3.5" />}
                    onClick={() => openSnapshotDialog(selectedPub)}
                  >
                    {t("ops.analytics.recordSnapshot")}
                  </Button>
                </div>
              </div>
            )}
          </section>

          {/* 3. Weekly Feedback Digest */}
          <section className="flex shrink-0 flex-col gap-3 border-t border-border pt-5">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-[13px] font-medium text-foreground">
                  {t("ops.analytics.digestTitle")}
                </h3>
                <p className="mt-0.5 text-[12px] text-muted-foreground">
                  {t("ops.analytics.digestDesc")}
                </p>
              </div>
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
            </div>
            {weeklyDigest.trim() ? (
              <pre className="whitespace-pre-wrap rounded-[10px] bg-foreground/[0.025] p-3 font-mono text-[11.5px] leading-relaxed text-foreground/90">
                {weeklyDigest}
              </pre>
            ) : (
              <p className="text-[12px] text-muted-foreground">
                {t("ops.analytics.digestEmpty")}
              </p>
            )}
          </section>
        </div>
      </StudioSidePanelPortal>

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
