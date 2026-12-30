import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import { useNavigate } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { StudioSidePanelPortal } from "@/components/StudioSidePanelContext"
import { Button } from "@/components/ui/button-clean"
import { Dialog } from "@/components/ui/dialog-clean"
import { EmptyState } from "@/components/ui/empty-state-clean"
import {
  Check,
  Clapperboard,
  Copy,
  ExternalLink,
  Globe,
  MessageSquarePlus,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  ThumbsUp,
} from "@/components/ui/icons"
import { Select, type SelectOption } from "@/components/ui/select-clean"
import { TextArea } from "@/components/ui/text-area-clean"
import { TextField } from "@/components/ui/text-field-clean"
import { TrendChart, type TrendSeries } from "@/components/ui/trend-chart-clean"
import { apiFetch } from "@/lib/api"
import {
  SOCIAL_PLATFORM_CATALOG,
  formatCompactMetric,
  type DesktopMetricSnapshot,
  type DesktopMetricWindowTag,
  type DesktopNextTopicSuggestion,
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

// Strictly follows UI_GUIDELINES.md §10: chart-1..chart-5 fixed semantic palette, zero hardcoded hex/neon.
const METRIC_COLORS: Record<ActiveMetric, string> = {
  views: "var(--chart-1)",
  likes: "var(--chart-2)",
  bookmarks: "var(--chart-3)",
  comments: "var(--chart-4)",
}

const PLATFORM_CHART_TOKENS: Record<SocialPlatformId, string> = {
  youtube: "var(--chart-1)",
  xiaohongshu: "var(--chart-2)",
  douyin: "var(--chart-3)",
  x: "var(--chart-4)",
  tiktok: "var(--chart-1)",
  bilibili: "var(--chart-2)",
  instagram: "var(--chart-3)",
  channels: "var(--chart-5)",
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
  return iso.slice(0, 10) || "--"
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
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const lang: "zh" | "en" = i18n.language.startsWith("zh") ? "zh" : "en"

  const [activeMetric, setActiveMetric] = useState<ActiveMetric>("views")
  const [selectedPubId, setSelectedPubId] = useState<string | null>(null)
  const [copiedDigest, setCopiedDigest] = useState(false)
  const [syncingPlatform, setSyncingPlatform] = useState<SocialPlatformId | null>(null)
  const [syncingAll, setSyncingAll] = useState(false)
  const [lastAllSync, setLastAllSync] = useState<{
    time: string
    platforms: number
    snapshots: number
  } | null>(null)
  const [platformSyncBadges, setPlatformSyncBadges] = useState<
    Partial<Record<SocialPlatformId, { text: string; tone: "ok" | "muted" | "warn" }>>
  >({})

  // AI review & next-video suggestions
  const [aiSummary, setAiSummary] = useState<string>("")
  const [aiSuggestions, setAiSuggestions] = useState<DesktopNextTopicSuggestion[]>([])
  const [refreshingAi, setRefreshingAi] = useState(false)
  const [shootingSuggestionIdx, setShootingSuggestionIdx] = useState<number | null>(null)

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

  const loadAiReview = useCallback(
    async (force = false) => {
      if (!ops.generateAiReview || publishedWorks.length === 0) return
      if (force) setRefreshingAi(true)
      try {
        const res = await ops.generateAiReview({ language: lang, force })
        setAiSummary(res.summaryText)
        setAiSuggestions(res.suggestions)
      } catch {
        // fallback to overview weeklyDigest
      } finally {
        if (force) setRefreshingAi(false)
      }
    },
    [lang, ops, publishedWorks.length],
  )

  useEffect(() => {
    void loadAiReview(false)
  }, [loadAiReview, snapshots.length])

  const effectiveDigest = aiSummary.trim() || weeklyDigest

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

  const breakdownItems = useMemo<
    Array<{ id: SocialPlatformId; label: string; value: number; color: string }>
  >(() => {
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
        color: PLATFORM_CHART_TOKENS[platform],
      }))
      .sort((a, b) => b.value - a.value)
  }, [activeMetric, effectiveLatestSnapshots, t])

  const handleCopyDigest = async () => {
    if (!effectiveDigest.trim()) return
    try {
      await navigator.clipboard.writeText(effectiveDigest)
      setCopiedDigest(true)
      toast.success(t("ops.analytics.digestCopied"))
      window.setTimeout(() => setCopiedDigest(false), 1800)
    } catch {
      toast.error(t("common.requestFailed"))
    }
  }

  const handleSyncAll = async () => {
    if (!ops.syncAllCreatorMetrics) return
    setSyncingAll(true)
    try {
      const res = await ops.syncAllCreatorMetrics()
      const now = new Date()
      const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`
      setLastAllSync({
        time: hhmm,
        platforms: res.checkedPlatforms.length,
        snapshots: res.syncedCount,
      })
      toast.success(
        t("ops.v2.syncAllDone", {
          snapshots: res.syncedCount,
          promoted: res.promotedCount,
        }),
      )
      await onChanged()
      await loadAiReview(true)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setSyncingAll(false)
    }
  }

  const handleSyncPlatform = async (platform: SocialPlatformId) => {
    setSyncingPlatform(platform)
    const platformLabel = t(`ops.platforms.${platform}`)
    try {
      const res = await ops.syncCreatorMetrics(platform)
      if (res.captchaDetected) {
        setPlatformSyncBadges((prev) => ({
          ...prev,
          [platform]: { text: t("ops.analytics.syncBadgeCaptcha"), tone: "warn" },
        }))
        toast.error(t("ops.analytics.syncCaptcha", { platform: platformLabel }))
      } else if (res.needsLogin) {
        setPlatformSyncBadges((prev) => ({
          ...prev,
          [platform]: { text: t("ops.analytics.syncBadgeLogin"), tone: "warn" },
        }))
        toast.error(t("ops.analytics.syncNeedsLogin", { platform: platformLabel }))
      } else if (res.error) {
        setPlatformSyncBadges((prev) => ({
          ...prev,
          [platform]: { text: "!", tone: "warn" },
        }))
        toast.error(res.error)
      } else if (res.syncedCount === 0) {
        setPlatformSyncBadges((prev) => ({
          ...prev,
          [platform]: { text: "0", tone: "muted" },
        }))
        toast.info(t("ops.analytics.syncEmpty", { platform: platformLabel }))
      } else {
        setPlatformSyncBadges((prev) => ({
          ...prev,
          [platform]: { text: `${res.syncedCount}`, tone: "ok" },
        }))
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

  const handleShootSuggestion = async (item: DesktopNextTopicSuggestion, idx: number) => {
    setShootingSuggestionIdx(idx)
    try {
      const res = await apiFetch("/api/v1/projects", {
        method: "POST",
        body: JSON.stringify({ title: item.title.slice(0, 80) }),
      })
      if (!res.ok) throw new Error(t("common.requestFailed"))
      const created = (await res.json()) as { id: string }
      void navigate({
        to: "/projects/$id",
        params: { id: created.id },
        state: { prefillPrompt: item.composerPrompt } as never,
      })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setShootingSuggestionIdx(null)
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

  const breakdownMax = useMemo(
    () => Math.max(1, ...breakdownItems.map((item) => item.value)),
    [breakdownItems],
  )
  const breakdownTotal = useMemo(
    () => breakdownItems.reduce((sum, item) => sum + item.value, 0),
    [breakdownItems],
  )

  const metricStripItems: Array<{
    id: ActiveMetric
    label: string
    icon: ReactNode
    value: number
    sub?: string
  }> = [
    {
      id: "views",
      label: t("ops.analytics.metricViews"),
      icon: <Globe className="size-3.5" />,
      value: aggregates.totalViews,
      sub:
        aggregates.avgCompletion !== null
          ? `${t("ops.analytics.avgCompletion")} ${aggregates.avgCompletion.toFixed(1)}%`
          : undefined,
    },
    {
      id: "likes",
      label: t("ops.analytics.metricLikes"),
      icon: <ThumbsUp className="size-3.5" />,
      value: aggregates.totalLikes,
      sub:
        aggregates.engagementRate !== null
          ? `${t("ops.analytics.engagementRate")} ${aggregates.engagementRate.toFixed(1)}%`
          : undefined,
    },
    {
      id: "bookmarks",
      label: t("ops.analytics.metricBookmarks"),
      icon: <Save className="size-3.5" />,
      value: aggregates.totalBookmarks,
    },
    {
      id: "comments",
      label: t("ops.analytics.metricComments"),
      icon: <MessageSquarePlus className="size-3.5" />,
      value: aggregates.totalComments,
    },
  ]

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
      {/* Center Pane — Edge-to-Edge Flat AffectUI agent-analytics Layout (Zero Cards) */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {/* 1. Four Figures in One Hairline-Divided Strip */}
        <div
          role="tablist"
          aria-label={t("ops.analytics.trendTitle")}
          className="grid shrink-0 grid-cols-2 divide-y divide-border-subtle border-b border-subtle lg:grid-cols-4 lg:divide-x lg:divide-y-0"
        >
          {metricStripItems.map((m) => {
            const isSelected = activeMetric === m.id
            return (
              <button
                key={m.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                onClick={() => setActiveMetric(m.id)}
                className={cn(
                  "relative flex cursor-pointer flex-col gap-1 px-5 py-3.5 text-left transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2",
                  isSelected &&
                    "after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-foreground",
                )}
              >
                <span className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>{m.label}</span>
                  <span className="text-muted-foreground">{m.icon}</span>
                </span>
                <span className="flex items-baseline gap-2">
                  <b className="font-mono text-lg font-medium tabular-nums text-foreground">
                    {formatRoundedMetric(m.value)}
                  </b>
                  {m.sub ? (
                    <span className="truncate text-xs text-muted-foreground tabular-nums">
                      {m.sub}
                    </span>
                  ) : null}
                </span>
              </button>
            )
          })}
        </div>

        {/* 2. Flat Split Trend Chart + Platform Meter Share (Single Hairline Divider) */}
        <div className="grid shrink-0 grid-cols-1 border-b border-subtle lg:grid-cols-12">
          <div className="flex flex-col gap-3 px-5 py-4 lg:col-span-8">
            <div className="flex items-baseline justify-between gap-2">
              <div className="flex flex-wrap items-baseline gap-2">
                <h2 className="text-xs font-medium text-foreground">
                  {t("ops.analytics.trendTitle")}
                </h2>
                <span className="text-xs text-muted-foreground">
                  {t("ops.analytics.trendDesc")}
                </span>
              </div>
              <span className="shrink-0 text-xs font-medium text-muted-foreground">
                {activeMetricLabel}
              </span>
            </div>
            <div className="pt-1">
              <TrendChart
                variant="area"
                height={210}
                labels={chartLabels}
                tooltipLabels={chartTooltipLabels}
                series={chartSeries}
                format={formatRoundedMetric}
                label={activeMetricLabel}
                emptyText={t("ops.analytics.trendEmpty")}
              />
            </div>
          </div>

          <div className="flex flex-col gap-3 border-t border-subtle px-5 py-4 lg:col-span-4 lg:border-t-0 lg:border-l">
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="text-xs font-medium text-foreground">
                {t("ops.analytics.breakdownTitle")}
              </h2>
              {breakdownTotal > 0 ? (
                <span className="font-mono text-xs text-muted-foreground tabular-nums">
                  {formatRoundedMetric(breakdownTotal)}
                </span>
              ) : null}
            </div>

            {breakdownItems.length === 0 ? (
              <p className="py-6 text-xs text-muted-foreground">
                {t("ops.analytics.breakdownEmpty")}
              </p>
            ) : (
              <div className="flex flex-col gap-3 pt-1">
                {breakdownItems.map((item) => (
                  <div key={item.id} className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="inline-flex min-w-0 items-center gap-1.5 text-foreground">
                        <PlatformIcon platform={item.id} className="size-3.5 shrink-0" />
                        <span className="truncate">{item.label}</span>
                      </span>
                      <span className="shrink-0 font-mono font-medium tabular-nums text-foreground">
                        {formatRoundedMetric(item.value)}
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{
                          width: `${Math.max(4, (item.value / breakdownMax) * 100)}%`,
                          backgroundColor: item.color,
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* 3. Flat Published Works Table (AffectUI .ui-aan-table) */}
        <div className="flex flex-1 flex-col gap-2 px-5 py-4">
          <div className="flex flex-wrap items-baseline gap-2">
            <h2 className="text-xs font-medium text-foreground">
              {t("ops.analytics.tableTitle")}
            </h2>
            <span className="text-xs text-muted-foreground">
              {t("ops.analytics.tableDesc")}
            </span>
          </div>

          {publishedWorks.length === 0 ? (
            <EmptyState
              bare
              icon={<RefreshCw className="size-6" />}
              title={t("ops.analytics.emptyTitle")}
              text={t("ops.analytics.emptyText")}
            />
          ) : (
            <div className="thin-scroll overflow-x-auto">
              <table className="w-full min-w-[700px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-subtle text-xs font-medium text-muted-foreground">
                    <th className="px-2 py-2 font-medium">{t("ops.analytics.colWork")}</th>
                    <th className="px-2 py-2 font-medium">{t("ops.analytics.colPlatform")}</th>
                    <th className="px-2 py-2 font-medium">{t("ops.analytics.colWindow")}</th>
                    <th className="px-2 py-2 text-right font-medium">{t("ops.analytics.colViews")}</th>
                    <th className="px-2 py-2 text-right font-medium">{t("ops.analytics.colLikes")}</th>
                    <th className="px-2 py-2 text-right font-medium">{t("ops.analytics.colBookmarks")}</th>
                    <th className="px-2 py-2 text-right font-medium">{t("ops.analytics.colComments")}</th>
                    <th className="px-2 py-2 text-right font-medium">{t("ops.analytics.colCompletion")}</th>
                    <th className="px-2 py-2 text-right font-medium">{t("ops.analytics.colActions")}</th>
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
                          "cursor-pointer border-b border-subtle transition-colors last:border-b-0",
                          isSelected ? "bg-muted" : "hover:bg-accent",
                        )}
                      >
                        <td className="max-w-[240px] px-2 py-2.5">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-xs font-medium text-foreground">
                              {pub.title || t("common.untitled")}
                            </span>
                            {pub.publishedUrl ? (
                              <a
                                href={pub.publishedUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                aria-label={t("ops.analytics.openPublished")}
                                onClick={(e) => e.stopPropagation()}
                                className="shrink-0 text-muted-foreground hover:text-foreground"
                              >
                                <ExternalLink className="size-3" />
                              </a>
                            ) : null}
                          </div>
                        </td>
                        <td className="px-2 py-2.5 text-xs text-muted-foreground">
                          <span className="inline-flex items-center gap-1.5">
                            <PlatformIcon platform={pub.platform} className="size-3.5" />
                            <span>{t(`ops.platforms.${pub.platform}`)}</span>
                          </span>
                        </td>
                        <td className="px-2 py-2.5 text-xs text-muted-foreground">
                          {snap
                            ? t(`ops.analytics.window.${snap.windowTag}`)
                            : t("ops.analytics.noSnapshot")}
                        </td>
                        <td className="px-2 py-2.5 text-right font-mono tabular-nums text-foreground">
                          {formatCompactMetric(snap?.views)}
                        </td>
                        <td className="px-2 py-2.5 text-right font-mono tabular-nums text-foreground">
                          {formatCompactMetric(snap?.likes)}
                        </td>
                        <td className="px-2 py-2.5 text-right font-mono tabular-nums text-foreground">
                          {formatCompactMetric(snap?.bookmarks)}
                        </td>
                        <td className="px-2 py-2.5 text-right font-mono tabular-nums text-foreground">
                          {formatCompactMetric(snap?.comments)}
                        </td>
                        <td className="px-2 py-2.5 text-right font-mono tabular-nums text-foreground">
                          {typeof snap?.completionRate === "number"
                            ? `${snap.completionRate.toFixed(1)}%`
                            : "--"}
                        </td>
                        <td className="px-2 py-2.5 text-right">
                          <Button
                            variant="ghost"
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

      {/* Right Single-Header Inspector — Flat Sync, 2px Left-Line AI Review & Flat Topic Rows */}
      <StudioSidePanelPortal
        title={t("ops.analytics.digestTitle")}
        fallbackClassName="lg:w-[400px] xl:w-[430px]"
      >
        <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-5 py-4">
          {/* 1. 1-Click Sync All + Quiet Flat Per-Platform Triggers */}
          <section className="flex shrink-0 flex-col gap-2.5">
            <div>
              <h3 className="text-xs font-medium text-foreground">
                {t("ops.analytics.syncTitle")}
              </h3>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {t("ops.analytics.syncDesc")}
              </p>
            </div>
            {ops.syncAllCreatorMetrics ? (
              <Button
                variant="primary"
                size="sm"
                loading={syncingAll}
                disabled={Boolean(syncingPlatform)}
                icon={<RefreshCw className="size-3.5" />}
                onClick={() => void handleSyncAll()}
              >
                {syncingAll ? t("ops.v2.syncingAll") : t("ops.v2.syncAllPlatforms")}
              </Button>
            ) : null}

            {/* Persistent live progress & last-sync feedback */}
            {syncingAll ? (
              <div className="flex items-start gap-2 border-l-2 border-subtle pl-3 text-xs text-muted-foreground">
                <span
                  aria-hidden="true"
                  className="mt-1 size-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500"
                />
                <span>{t("ops.analytics.syncRunningAllHint")}</span>
              </div>
            ) : syncingPlatform ? (
              <div className="flex items-start gap-2 border-l-2 border-subtle pl-3 text-xs text-muted-foreground">
                <span
                  aria-hidden="true"
                  className="mt-1 size-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500"
                />
                <span>
                  {t("ops.analytics.syncRunningOneHint", {
                    platform: t(`ops.platforms.${syncingPlatform}`),
                  })}
                </span>
              </div>
            ) : lastAllSync ? (
              <div className="flex flex-col gap-1 border-l-2 border-subtle pl-3 text-xs text-muted-foreground">
                <span className="font-medium text-foreground tabular-nums">
                  {t("ops.analytics.syncLastAllSummary", {
                    time: lastAllSync.time,
                    platforms: lastAllSync.platforms,
                    snapshots: lastAllSync.snapshots,
                  })}
                </span>
                {lastAllSync.snapshots === 0 ? (
                  <span>{t("ops.analytics.syncLastAllZeroHint")}</span>
                ) : null}
              </div>
            ) : null}

            <div className="grid grid-cols-2 gap-1 pt-0.5">
              {SOCIAL_PLATFORM_CATALOG.map((platform) => {
                const badge = platformSyncBadges[platform.id]
                return (
                  <Button
                    key={platform.id}
                    variant="ghost"
                    size="sm"
                    className="justify-between truncate"
                    loading={syncingPlatform === platform.id}
                    disabled={syncingAll}
                    icon={<PlatformIcon platform={platform.id} className="size-3.5" />}
                    onClick={() => void handleSyncPlatform(platform.id)}
                  >
                    <span className="truncate">
                      {syncingPlatform === platform.id
                        ? t("ops.analytics.syncing")
                        : t("ops.analytics.syncPlatform", {
                            platform: t(`ops.platforms.${platform.id}`),
                          })}
                    </span>
                    {badge && syncingPlatform !== platform.id ? (
                      <span
                        className={cn(
                          "ml-1 shrink-0 text-xs tabular-nums",
                          badge.tone === "ok"
                            ? "font-medium text-emerald-500"
                            : badge.tone === "warn"
                              ? "text-warning"
                              : "text-muted-foreground",
                        )}
                      >
                        {badge.text}
                      </span>
                    ) : null}
                  </Button>
                )
              })}
            </div>
          </section>

          {/* 2. Real AI Review (2px Hairline Accent) & Flat Next-Video Rows (Zero Cards) */}
          <section className="flex shrink-0 flex-col gap-3 border-t border-subtle pt-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-medium text-foreground">
                {t("ops.analytics.digestTitle")}
              </h3>
              <div className="flex shrink-0 items-center gap-1">
                {ops.generateAiReview && publishedWorks.length > 0 ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    loading={refreshingAi}
                    icon={<Sparkles className="size-3.5" />}
                    onClick={() => void loadAiReview(true)}
                  >
                    {refreshingAi
                      ? t("ops.v2.refreshingAiReview")
                      : t("ops.v2.refreshAiReview")}
                  </Button>
                ) : null}
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!effectiveDigest.trim()}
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
            </div>

            {effectiveDigest.trim() ? (
              <p className="whitespace-pre-line border-l-2 border-subtle pl-3.5 text-xs leading-relaxed text-foreground">
                {effectiveDigest}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                {t("ops.analytics.digestEmpty")}
              </p>
            )}

            {aiSuggestions.length > 0 ? (
              <div className="flex flex-col gap-1 pt-1">
                <span className="text-xs font-medium text-muted-foreground">
                  {t("ops.v2.nextTopicsTitle")}
                </span>
                <ul className="m-0 flex list-none flex-col divide-y divide-border-subtle p-0">
                  {aiSuggestions.map((sug, idx) => (
                    <li
                      key={`${sug.platform}:${idx}`}
                      className="flex items-start justify-between gap-3 py-2.5 first:pt-1.5 last:pb-0.5"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                          <PlatformIcon platform={sug.platform} className="size-3.5 shrink-0" />
                          <span className="truncate">{sug.title}</span>
                        </div>
                        {sug.rationale ? (
                          <p className="text-xs text-muted-foreground">{sug.rationale}</p>
                        ) : null}
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="shrink-0"
                        loading={shootingSuggestionIdx === idx}
                        icon={<Clapperboard className="size-3.5" />}
                        onClick={() => void handleShootSuggestion(sug, idx)}
                      >
                        {t("ops.v2.shootSuggestion")}
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </section>

          {/* 3. Selected Work Snapshots — Flat Property Grid & Hairline History */}
          <section className="flex shrink-0 flex-col gap-2.5 border-t border-subtle pt-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-medium text-foreground">
                {t("ops.analytics.inspectorWorkTitle")}
              </h3>
              {selectedPub ? (
                <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                  <PlatformIcon platform={selectedPub.platform} className="size-3.5" />
                  <span>{t(`ops.platforms.${selectedPub.platform}`)}</span>
                </span>
              ) : null}
            </div>
            {!selectedPub ? (
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t("ops.analytics.inspectorWorkEmpty")}
              </p>
            ) : (
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-medium text-foreground">
                    {selectedPub.title || t("common.untitled")}
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<Plus className="size-3.5" />}
                    onClick={() => openSnapshotDialog(selectedPub)}
                  >
                    {t("ops.analytics.recordSnapshot")}
                  </Button>
                </div>

                {selectedPubLatestSnap ? (
                  <dl className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-xs">
                    <div className="flex items-baseline justify-between gap-2">
                      <dt className="text-muted-foreground">{t("ops.analytics.colViews")}</dt>
                      <dd className="m-0 font-mono font-medium tabular-nums text-foreground">
                        {formatCompactMetric(selectedPubLatestSnap.views)}
                      </dd>
                    </div>
                    <div className="flex items-baseline justify-between gap-2">
                      <dt className="text-muted-foreground">{t("ops.analytics.colLikes")}</dt>
                      <dd className="m-0 font-mono font-medium tabular-nums text-foreground">
                        {formatCompactMetric(selectedPubLatestSnap.likes)}
                      </dd>
                    </div>
                    <div className="flex items-baseline justify-between gap-2">
                      <dt className="text-muted-foreground">{t("ops.analytics.colBookmarks")}</dt>
                      <dd className="m-0 font-mono font-medium tabular-nums text-foreground">
                        {formatCompactMetric(selectedPubLatestSnap.bookmarks)}
                      </dd>
                    </div>
                    <div className="flex items-baseline justify-between gap-2">
                      <dt className="text-muted-foreground">{t("ops.analytics.colComments")}</dt>
                      <dd className="m-0 font-mono font-medium tabular-nums text-foreground">
                        {formatCompactMetric(selectedPubLatestSnap.comments)}
                      </dd>
                    </div>
                    {selectedPubLatestSnap.notes ? (
                      <div className="col-span-2 border-l-2 border-subtle pl-2.5 text-xs text-muted-foreground">
                        {selectedPubLatestSnap.notes}
                      </div>
                    ) : null}
                  </dl>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {t("ops.analytics.noSnapshot")}
                  </p>
                )}

                {selectedPubSnapshots.length > 0 ? (
                  <div className="flex flex-col divide-y divide-border-subtle border-t border-subtle pt-1">
                    {selectedPubSnapshots.slice(0, 5).map((snap) => (
                      <div
                        key={snap.id}
                        className="flex items-center justify-between gap-2 py-1.5 text-xs"
                      >
                        <div className="flex min-w-0 items-center gap-2 text-muted-foreground">
                          <span>{t(`ops.analytics.window.${snap.windowTag}`)}</span>
                          <span className="truncate font-mono">
                            {getDateKey(snap.capturedAt)}
                            {getTimeKey(snap.capturedAt) ? ` ${getTimeKey(snap.capturedAt)}` : ""}
                          </span>
                        </div>
                        <span className="shrink-0 font-mono tabular-nums text-foreground">
                          {`${formatCompactMetric(snap.views)} / ${formatCompactMetric(snap.likes)}`}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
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
