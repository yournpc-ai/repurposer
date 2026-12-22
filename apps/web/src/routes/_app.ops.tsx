import { useCallback, useEffect, useMemo, useState } from "react"
import { createFileRoute } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { useStudioHeader } from "@/components/StudioHeaderContext"
import { ExtensionInstallDisclosure } from "@/components/automations/ExtensionInstallDisclosure"
import { AnalyticsLoopSection } from "@/components/ops/AnalyticsLoopSection"
import { CommunityLeadsSection } from "@/components/ops/CommunityLeadsSection"
import { CreatorProfileSection } from "@/components/ops/CreatorProfileSection"
import { PublishHubSection } from "@/components/ops/PublishHubSection"
import { ViralRadarSection } from "@/components/ops/ViralRadarSection"
import { AwaySummary, type AwayItem } from "@/components/ui/away-summary-clean"
import { Badge } from "@/components/ui/badge-clean"
import { Button } from "@/components/ui/button-clean"
import { Card } from "@/components/ui/card-clean"
import { EmptyState } from "@/components/ui/empty-state-clean"
import {
  Layers,
  Monitor,
  RefreshCw,
  Scan,
  Sparkles,
  Upload,
  Zap,
} from "@/components/ui/icons"
import { SegmentedControl } from "@/components/ui/segmented-control-clean"
import { Select, type SelectOption } from "@/components/ui/select-clean"
import { StatCard } from "@/components/ui/stat-card-clean"
import { TrendChart } from "@/components/ui/trend-chart-clean"
import {
  desktopBridge,
  useDesktopShell,
  type DesktopCommunityBrowserStatus,
  type DesktopPlatformSessionStatus,
} from "@/lib/desktop"
import {
  SOCIAL_PLATFORM_CATALOG,
  formatCompactMetric,
  getDesktopOpsBridge,
  type DesktopCreatorProfile,
  type DesktopMetricSnapshot,
  type DesktopOpsOverview,
  type DesktopPublicationRecord,
  type DesktopViralItem,
  type DesktopWatchlistAccount,
  type SocialPlatformId,
} from "@/lib/opsTypes"

type OpsTab = "publish" | "leads" | "radar" | "analytics" | "profiles"

const VALID_OPS_TABS = new Set<OpsTab>(["publish", "leads", "radar", "analytics", "profiles"])

interface OpsSearch {
  tab?: OpsTab
}

export const Route = createFileRoute("/_app/ops")({
  validateSearch: (search: Record<string, unknown>): OpsSearch => {
    const raw = typeof search.tab === "string" ? search.tab : ""
    return VALID_OPS_TABS.has(raw as OpsTab) ? { tab: raw as OpsTab } : {}
  },
  component: OpsPage,
})

function todayKey(): string {
  const dt = new Date()
  const y = dt.getFullYear()
  const m = String(dt.getMonth() + 1).padStart(2, "0")
  const d = String(dt.getDate()).padStart(2, "0")
  return `${y}-${m}-${d}`
}

const GLOBAL_PLATFORMS = SOCIAL_PLATFORM_CATALOG.filter((p) => p.region === "global")
const CN_PLATFORMS = SOCIAL_PLATFORM_CATALOG.filter((p) => p.region === "cn")

function readPlatformSession(
  status: DesktopCommunityBrowserStatus | null,
  platformId: SocialPlatformId,
): DesktopPlatformSessionStatus | null {
  if (!status) return null
  const extended = status as unknown as {
    platforms?: Partial<Record<SocialPlatformId, DesktopPlatformSessionStatus>>
    [key: string]: unknown
  }
  const fromMap = extended.platforms?.[platformId]
  if (fromMap && typeof fromMap.signedIn === "boolean") return fromMap
  const direct = extended[platformId]
  if (
    direct &&
    typeof direct === "object" &&
    "signedIn" in direct &&
    typeof (direct as { signedIn?: unknown }).signedIn === "boolean"
  ) {
    return direct as DesktopPlatformSessionStatus
  }
  return null
}

function OpsPage() {
  const { t, i18n } = useTranslation()
  const { isDesktop } = useDesktopShell()
  const search = Route.useSearch()
  const ops = getDesktopOpsBridge()

  const [tab, setTab] = useState<OpsTab>(() => search.tab ?? "publish")
  const [loading, setLoading] = useState(false)
  const [guideOpen, setGuideOpen] = useState(false)
  const [todayLeadsCount, setTodayLeadsCount] = useState(0)
  const [lastRefreshedAt, setLastRefreshedAt] = useState<Date>(() => new Date())

  useEffect(() => {
    if (search.tab && VALID_OPS_TABS.has(search.tab)) {
      setTab(search.tab)
    }
  }, [search.tab])

  const [browserStatus, setBrowserStatus] =
    useState<DesktopCommunityBrowserStatus | null>(null)
  const [overview, setOverview] = useState<DesktopOpsOverview | null>(null)
  const [profiles, setProfiles] = useState<DesktopCreatorProfile[]>([])
  const [activeProfileId, setActiveProfileId] = useState<string | null>(null)
  const [watchlist, setWatchlist] = useState<DesktopWatchlistAccount[]>([])
  const [viralItems, setViralItems] = useState<DesktopViralItem[]>([])
  const [publications, setPublications] = useState<DesktopPublicationRecord[]>([])
  const [snapshots, setSnapshots] = useState<DesktopMetricSnapshot[]>([])

  const headerSlot = useMemo(
    () => ({
      left: (
        <div className="flex items-center gap-2 px-1 text-[13px] font-medium text-foreground">
          <Layers className="size-4 text-muted-foreground" />
          <span>{t("ops.title")}</span>
        </div>
      ),
    }),
    [t],
  )
  useStudioHeader(headerSlot)

  const refreshAll = useCallback(
    async (profileOverride?: string | null) => {
      if (!ops) return
      setLoading(true)
      try {
        const leadsBridge = desktopBridge()?.leads
        const [ov, profs, wl, viral, pubs, snaps, leadsSum] = await Promise.all([
          ops.getOverview(),
          ops.listProfiles(),
          ops.listWatchlist(profileOverride ?? undefined),
          ops.listViralItems({ limit: 100 }),
          ops.listPublications({ limit: 100 }),
          ops.listMetricSnapshots(undefined, 200),
          leadsBridge
            ? leadsBridge.summary(todayKey()).catch(() => null)
            : Promise.resolve(null),
        ])
        setOverview(ov)
        setProfiles(profs)
        setWatchlist(wl)
        setViralItems(viral)
        setPublications(pubs)
        setSnapshots(snaps)
        if (leadsSum) {
          setTodayLeadsCount(leadsSum.leads)
        }
        if (profileOverride === undefined) {
          const fallbackDefault =
            ov.activeProfileId ??
            profs.find((p) => p.isDefault)?.id ??
            profs[0]?.id ??
            null
          setActiveProfileId((prev) => prev ?? fallbackDefault)
        }
        setLastRefreshedAt(new Date())
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
      } finally {
        setLoading(false)
      }
    },
    [ops, t],
  )

  useEffect(() => {
    if (!isDesktop || !ops) return
    void refreshAll()
  }, [isDesktop, ops, refreshAll])

  useEffect(() => {
    if (!isDesktop) return
    const browser = desktopBridge()?.browser
    if (!browser) return
    let active = true
    void browser
      .getStatus()
      .then((status) => {
        if (active) setBrowserStatus(status)
      })
      .catch(() => {})
    const off = browser.onChanged((status) => {
      if (active) setBrowserStatus(status)
    })
    return () => {
      active = false
      off()
    }
  }, [isDesktop])

  const handleProfileSwitch = async (nextId: string) => {
    const resolved = nextId === "__all__" ? null : nextId
    setActiveProfileId(resolved)
    if (!ops) return
    if (resolved) {
      try {
        await ops.setDefaultProfile(resolved)
      } catch {
        // Switching filter remains usable even if persisting default fails
      }
    }
    await refreshAll(resolved)
  }

  const handleConnectChrome = async () => {
    const browser = desktopBridge()?.browser
    if (!browser?.installExtension) {
      setGuideOpen((open) => !open)
      return
    }
    setGuideOpen(true)
    try {
      const res = await browser.installExtension()
      toast.success(
        res.mode === "store"
          ? t("automations.browser.extStoreOpened")
          : t("automations.browser.extFolderRevealed"),
      )
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    }
  }

  const extConnected = Boolean(browserStatus?.extensionConnected)

  const pendingViralCount =
    overview?.pendingViralCount ??
    viralItems.filter((item) => item.status === "new" || item.status === "saved").length
  const publishedCount =
    overview?.publishedCount ??
    publications.filter((item) => item.status === "published").length
  const awaitingPublishCount = useMemo(
    () =>
      publications.filter(
        (p) => p.status === "draft" || p.status === "awaiting_user",
      ).length,
    [publications],
  )

  const viewsSparkline = useMemo(() => {
    const sorted = [...snapshots]
      .filter((s) => typeof s.views === "number" && Number.isFinite(s.views))
      .sort((a, b) => a.capturedAt.localeCompare(b.capturedAt))
    if (sorted.length < 2) return undefined
    const labels = sorted.map((s) => s.windowTag || s.capturedAt.slice(5, 10))
    const values = sorted.map((s) => s.views ?? 0)
    return (
      <TrendChart
        variant="sparkline"
        labels={labels}
        series={[{ label: t("ops.kpi.totalViews"), values }]}
        height={32}
        axis={false}
        tooltip={false}
        format={formatCompactMetric}
      />
    )
  }, [snapshots, t])

  const awayItems = useMemo<AwayItem[]>(() => {
    const list: AwayItem[] = []
    if (!extConnected) {
      list.push({
        id: "ext-offline",
        kind: "failed",
        title: t("ops.away.extOfflineTitle"),
        detail: t("ops.away.extOfflineDetail"),
        action: t("ops.away.extOfflineAction"),
      })
    }
    if (todayLeadsCount > 0) {
      list.push({
        id: "pending-leads",
        kind: "needs-you",
        title: t("ops.away.pendingLeadsTitle"),
        detail: t("ops.away.pendingLeadsDetail", { count: todayLeadsCount }),
        action: t("ops.away.pendingLeadsAction"),
      })
    }
    if (pendingViralCount > 0) {
      list.push({
        id: "pending-viral",
        kind: "needs-you",
        title: t("ops.away.pendingViralTitle"),
        detail: t("ops.away.pendingViralDetail", { count: pendingViralCount }),
        action: t("ops.away.pendingViralAction"),
      })
    }
    if (awaitingPublishCount > 0) {
      list.push({
        id: "awaiting-publish",
        kind: "done",
        title: t("ops.away.awaitingPublishTitle"),
        detail: t("ops.away.awaitingPublishDetail", { count: awaitingPublishCount }),
        action: t("ops.away.awaitingPublishAction"),
      })
    }
    return list
  }, [awaitingPublishCount, extConnected, pendingViralCount, t, todayLeadsCount])

  const handleAwayAction = (id: string) => {
    if (id === "ext-offline") {
      void handleConnectChrome()
    } else if (id === "pending-leads") {
      setTab("leads")
    } else if (id === "pending-viral") {
      setTab("radar")
    } else if (id === "awaiting-publish") {
      setTab("publish")
    }
  }

  if (!isDesktop || !ops) {
    return (
      <div className="mx-auto flex w-full max-w-4xl flex-col px-6 py-16">
        <EmptyState
          icon={<Monitor className="size-6" />}
          title={t("ops.desktopOnlyTitle")}
          text={t("ops.desktopOnlyText")}
        />
      </div>
    )
  }

  const profileOptions: SelectOption[] = [
    { value: "__all__", label: t("ops.profileSwitcher.none") },
    ...profiles.map((p) => ({
      value: p.id,
      label: p.name,
      description: p.isBuiltin ? t("ops.profileSwitcher.builtinBadge") : p.niche || undefined,
    })),
  ]

  const renderPlatformBadge = (platformId: SocialPlatformId) => {
    const session = readPlatformSession(browserStatus, platformId)
    const connected = Boolean(session?.signedIn)
    return (
      <Badge key={platformId} tone={connected ? "success" : "neutral"} dot>
        {t(`ops.platforms.${platformId}`)}
      </Badge>
    )
  }

  const kpiInitialLoading = loading && !overview

  return (
    <div className="rookie-semantic-badges mx-auto flex w-full max-w-6xl flex-col gap-5 px-6 py-7">
      {/* Command Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight text-foreground">
            {t("ops.title")}
          </h1>
          <p className="mt-1 text-[13px] text-muted-foreground">
            {t("ops.subtitle")}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="w-52">
            <Select
              size="sm"
              aria-label={t("ops.profileSwitcher.label")}
              options={profileOptions}
              value={activeProfileId ?? "__all__"}
              onChange={(val) => void handleProfileSwitch(val)}
            />
          </div>
          <Button
            variant="secondary"
            size="sm"
            loading={loading}
            icon={<RefreshCw className="size-3.5" />}
            onClick={() => void refreshAll(activeProfileId)}
          >
            {t("ops.refresh")}
          </Button>
        </div>
      </div>

      {/* Compact Live Chrome Extension 8-Platform Status Strip */}
      <Card className="gap-2.5 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-foreground">
              {t("ops.statusStrip.title")}
            </span>
            <Badge tone={extConnected ? "success" : "neutral"} live={extConnected} dot>
              {extConnected
                ? t("ops.statusStrip.extConnected")
                : t("ops.statusStrip.extDisconnected")}
            </Badge>
          </div>
          <div className="flex items-center gap-1.5">
            {!extConnected ? (
              <Button
                variant="primary"
                size="sm"
                onClick={() => void handleConnectChrome()}
              >
                {t("ops.statusStrip.connectChrome")}
              </Button>
            ) : null}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setGuideOpen((open) => !open)}
            >
              {guideOpen
                ? t("ops.statusStrip.hideGuide")
                : t("ops.statusStrip.openGuide")}
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-medium text-muted-foreground">
              {t("ops.regions.global")}
            </span>
            {GLOBAL_PLATFORMS.map((p) => renderPlatformBadge(p.id))}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-medium text-muted-foreground">
              {t("ops.regions.cn")}
            </span>
            {CN_PLATFORMS.map((p) => renderPlatformBadge(p.id))}
          </div>
        </div>

        <ExtensionInstallDisclosure
          open={guideOpen}
          extensionPath={browserStatus?.extensionPath}
          connected={extConnected}
          onAutoCollapse={() => setGuideOpen(false)}
        />
      </Card>

      {/* Top KPI Overview Bar (affectUI Pro StatCard) */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard
          label={t("ops.kpi.watchlist")}
          icon={<Scan className="size-4" />}
          value={overview?.watchlistCount ?? watchlist.length}
          footer={t("ops.kpi.watchlistFoot")}
          loading={kpiInitialLoading}
          onClick={() => setTab("radar")}
          selected={tab === "radar" ? true : undefined}
        />
        <StatCard
          label={t("ops.kpi.pendingViral")}
          icon={<Zap className="size-4" />}
          value={pendingViralCount}
          footer={t("ops.kpi.pendingViralFoot")}
          loading={kpiInitialLoading}
          onClick={() => setTab("radar")}
        />
        <StatCard
          label={t("ops.kpi.published")}
          icon={<Upload className="size-4" />}
          value={publishedCount}
          footer={t("ops.kpi.publishedFoot")}
          loading={kpiInitialLoading}
          onClick={() => setTab("publish")}
        />
        <StatCard
          label={t("ops.kpi.totalViews")}
          icon={<Sparkles className="size-4" />}
          value={overview?.totalViews ?? 0}
          format={(n) => formatCompactMetric(n)}
          footer={t("ops.kpi.totalViewsFoot")}
          loading={kpiInitialLoading}
          layout={viewsSparkline ? "inline" : "stacked"}
          chart={viewsSparkline}
          onClick={() => setTab("analytics")}
        />
      </div>

      {/* Contextual Ops Briefing */}
      {awayItems.length > 0 ? (
        <AwaySummary
          since={lastRefreshedAt}
          timeStyle="clock"
          locale={i18n.language}
          items={awayItems}
          onAction={handleAwayAction}
          labels={{
            title: t("ops.away.title"),
            gotIt: t("ops.away.gotIt"),
            showMore: (n) => t("ops.away.showMore", { count: n }),
            showLess: t("ops.away.showLess"),
            collapsed: (_away, n) => t("ops.away.collapsed", { count: n }),
            needsYou: (n) => t("ops.away.needsYou", { count: n }),
            done: (n) => t("ops.away.done", { count: n }),
            failed: (n) => t("ops.away.failed", { count: n }),
          }}
        />
      ) : null}

      {/* Main View Switcher */}
      <SegmentedControl<OpsTab>
        size="md"
        variant="tray"
        kind="tabs"
        value={tab}
        onChange={setTab}
        options={[
          {
            value: "publish",
            label: t("ops.tabs.publish"),
            badge: publications.length > 0 ? publications.length : undefined,
          },
          {
            value: "leads",
            label: t("ops.tabs.leads"),
            badge: todayLeadsCount > 0 ? todayLeadsCount : undefined,
          },
          {
            value: "radar",
            label: t("ops.tabs.radar"),
            badge: pendingViralCount > 0 ? pendingViralCount : undefined,
          },
          {
            value: "analytics",
            label: t("ops.tabs.analytics"),
          },
          {
            value: "profiles",
            label: t("ops.tabs.profiles"),
            badge: profiles.length > 0 ? profiles.length : undefined,
          },
        ]}
      />

      {/* Active Tab Panel */}
      {tab === "publish" ? (
        <PublishHubSection
          ops={ops}
          publications={publications}
          activeProfileId={activeProfileId}
          onChanged={() => refreshAll(activeProfileId)}
        />
      ) : null}

      {tab === "leads" ? (
        <CommunityLeadsSection
          onSummaryChange={(sum) => setTodayLeadsCount(sum.leads)}
        />
      ) : null}

      {tab === "radar" ? (
        <ViralRadarSection
          ops={ops}
          watchlist={watchlist}
          viralItems={viralItems}
          activeProfileId={activeProfileId}
          onChanged={() => refreshAll(activeProfileId)}
        />
      ) : null}

      {tab === "analytics" ? (
        <AnalyticsLoopSection
          ops={ops}
          weeklyDigest={overview?.weeklyDigest ?? ""}
          publications={publications}
          snapshots={snapshots}
          onChanged={() => refreshAll(activeProfileId)}
        />
      ) : null}

      {tab === "profiles" ? (
        <CreatorProfileSection
          ops={ops}
          profiles={profiles}
          activeProfileId={activeProfileId}
          onChanged={() => refreshAll(activeProfileId)}
        />
      ) : null}
    </div>
  )
}
