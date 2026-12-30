import { useCallback, useEffect, useMemo, useState } from "react"
import { createFileRoute, useNavigate } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { useStudioHeader } from "@/components/StudioHeaderContext"
import { useOptionalStudioSidePanel } from "@/components/StudioSidePanelContext"
import { ExtensionInstallDisclosure } from "@/components/automations/ExtensionInstallDisclosure"
import { AnalyticsLoopSection } from "@/components/ops/AnalyticsLoopSection"
import { BrandProfileDialog } from "@/components/ops/CreatorProfileSection"
import { PublishHubSection } from "@/components/ops/PublishHubSection"
import { ScoutingInboxSection } from "@/components/ops/ScoutingInboxSection"
import { Badge } from "@/components/ui/badge-clean"
import { Button } from "@/components/ui/button-clean"
import { EmptyState } from "@/components/ui/empty-state-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import { Layers, Monitor, PanelRight, RefreshCw, Settings } from "@/components/ui/icons"
import { Popover } from "@/components/ui/popover-clean"
import { SegmentedControl } from "@/components/ui/segmented-control-clean"
import { Select, type SelectOption } from "@/components/ui/select-clean"
import {
  desktopBridge,
  useDesktopShell,
  type DesktopCommunityBrowserStatus,
  type DesktopPlatformSessionStatus,
} from "@/lib/desktop"
import {
  SOCIAL_PLATFORM_CATALOG,
  getDesktopOpsBridge,
  type DesktopCreatorProfile,
  type DesktopMetricSnapshot,
  type DesktopOpsOverview,
  type DesktopPublicationRecord,
  type DesktopViralItem,
  type DesktopWatchlistAccount,
  type SocialPlatformId,
} from "@/lib/opsTypes"
import { PlatformIcon } from "@/components/publish/PlatformIcon"
import { cn } from "@/lib/utils"

type OpsTab = "publish" | "intel" | "analytics"
type SearchOpsTab = OpsTab | "leads" | "radar" | "guardrails" | "profiles"

const VALID_SEARCH_TABS = new Set<SearchOpsTab>([
  "publish",
  "intel",
  "analytics",
  "leads",
  "radar",
  "guardrails",
  "profiles",
])

interface OpsSearch {
  tab?: SearchOpsTab
  projectId?: string
  outputId?: string
}

function resolveSearchTab(raw?: SearchOpsTab): {
  tab: OpsTab
  openProfilesDialog?: boolean
} {
  if (raw === "leads" || raw === "radar" || raw === "intel") return { tab: "intel" }
  if (raw === "analytics") return { tab: "analytics" }
  if (raw === "guardrails" || raw === "profiles") {
    return { tab: "publish", openProfilesDialog: true }
  }
  return { tab: "publish" }
}

export const Route = createFileRoute("/_app/ops")({
  validateSearch: (search: Record<string, unknown>): OpsSearch => {
    const out: OpsSearch = {}
    if (typeof search.tab === "string" && VALID_SEARCH_TABS.has(search.tab as SearchOpsTab)) {
      out.tab = search.tab as SearchOpsTab
    }
    if (typeof search.projectId === "string" && search.projectId.trim()) {
      out.projectId = search.projectId.trim()
    }
    if (typeof search.outputId === "string" && search.outputId.trim()) {
      out.outputId = search.outputId.trim()
    }
    return out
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
  const navigate = useNavigate()
  const search = Route.useSearch()
  const ops = getDesktopOpsBridge()
  const sidePanel = useOptionalStudioSidePanel()
  const lang: "zh" | "en" = i18n.language.startsWith("zh") ? "zh" : "en"

  const initialRoute = resolveSearchTab(search.tab)
  const [tab, setTab] = useState<OpsTab>(initialRoute.tab)
  const [profilesDialogOpen, setProfilesDialogOpen] = useState<boolean>(
    Boolean(initialRoute.openProfilesDialog),
  )
  const [loading, setLoading] = useState(false)
  const [chromePopoverOpen, setChromePopoverOpen] = useState(false)
  const [guideOpen, setGuideOpen] = useState(false)
  const [todayLeadsCount, setTodayLeadsCount] = useState(0)
  const [returnProjectId, setReturnProjectId] = useState<string | null>(search.projectId ?? null)

  useEffect(() => {
    if (search.projectId) {
      setReturnProjectId(search.projectId)
    }
  }, [search.projectId])

  useEffect(() => {
    if (!search.tab || !VALID_SEARCH_TABS.has(search.tab)) return
    const resolved = resolveSearchTab(search.tab)
    setTab(resolved.tab)
    if (resolved.openProfilesDialog) {
      setProfilesDialogOpen(true)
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
        <div className="flex items-center gap-2 px-1 text-sm font-medium text-foreground">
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
          ops.getOverview(lang),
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
        window.dispatchEvent(new Event("rookie:ops-changed"))
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
      } finally {
        setLoading(false)
      }
    },
    [lang, ops, t],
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

  const clearHandoffSearch = useCallback(() => {
    if (!search.projectId && !search.outputId) return
    void navigate({
      to: "/ops",
      search: { tab: "publish" },
      replace: true,
    })
  }, [navigate, search.outputId, search.projectId])

  const extConnected = Boolean(browserStatus?.extensionConnected)

  const signedInCount = useMemo(
    () =>
      SOCIAL_PLATFORM_CATALOG.reduce(
        (count, p) => count + (readPlatformSession(browserStatus, p.id)?.signedIn ? 1 : 0),
        0,
      ),
    [browserStatus],
  )

  const pendingViralCount =
    overview?.pendingViralCount ??
    viralItems.filter((item) => item.status === "new" || item.status === "saved").length

  const intelBadgeCount = pendingViralCount + todayLeadsCount

  const activeProfile = useMemo(
    () =>
      (activeProfileId ? profiles.find((p) => p.id === activeProfileId) : null) ??
      profiles.find((p) => p.isDefault) ??
      profiles[0] ??
      null,
    [activeProfileId, profiles],
  )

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

  const renderPlatformRow = (platformId: SocialPlatformId) => {
    const session = readPlatformSession(browserStatus, platformId)
    const connected = Boolean(session?.signedIn)
    return (
      <div
        key={platformId}
        className="flex h-8 min-w-0 items-center justify-between gap-2 rounded-md bg-muted px-2.5"
      >
        <span className="flex min-w-0 items-center gap-2">
          <PlatformIcon
            platform={platformId}
            className={cn("size-3.5 shrink-0", !connected && "opacity-45")}
          />
          <span
            className={cn(
              "truncate text-xs",
              connected ? "font-medium text-foreground" : "text-muted-foreground",
            )}
          >
            {t(`ops.platforms.${platformId}`)}
          </span>
        </span>
        <span
          aria-hidden="true"
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            connected ? "bg-emerald-500" : "bg-muted-foreground/35",
          )}
        />
      </div>
    )
  }

  const globalSignedInCount = GLOBAL_PLATFORMS.filter(
    (p) => readPlatformSession(browserStatus, p.id)?.signedIn,
  ).length
  const cnSignedInCount = CN_PLATFORMS.filter(
    (p) => readPlatformSession(browserStatus, p.id)?.signedIn,
  ).length

  return (
    <div className="rookie-semantic-badges flex h-full min-h-0 w-full flex-col overflow-hidden bg-background">
      {/* Flat 48px Command Bar — AffectUI underline tabs + quiet trailing tools */}
      <div className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-subtle px-5">
        <SegmentedControl<OpsTab>
          size="sm"
          variant="underline"
          kind="tabs"
          aria-label={t("ops.title")}
          value={tab}
          onChange={setTab}
          options={[
            {
              value: "publish",
              label: t("ops.tabs.publish"),
              count: publications.length > 0 ? publications.length : undefined,
            },
            {
              value: "intel",
              label: t("ops.tabs.intel"),
              count: intelBadgeCount > 0 ? intelBadgeCount : undefined,
            },
            {
              value: "analytics",
              label: t("ops.tabs.analytics"),
            },
          ]}
        />

        <div className="flex items-center gap-1.5">
          <div className="w-40">
            <Select
              size="sm"
              aria-label={t("ops.profileSwitcher.label")}
              options={profileOptions}
              value={activeProfileId ?? "__all__"}
              onChange={(val) => void handleProfileSwitch(val)}
            />
          </div>

          <IconButton
            variant="ghost"
            size="sm"
            icon={<Settings className="size-3.5" />}
            label={t("ops.v2.manageProfiles")}
            onClick={() => setProfilesDialogOpen(true)}
          />

          <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-border-subtle" />

          <div className="relative">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setChromePopoverOpen((open) => !open)}
            >
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className={cn(
                    "size-1.5 rounded-full",
                    extConnected ? "bg-emerald-500" : "bg-muted-foreground",
                  )}
                />
                <span>
                  {extConnected
                    ? t("ops.statusStrip.pillConnected", {
                        signedIn: signedInCount,
                        total: SOCIAL_PLATFORM_CATALOG.length,
                      })
                    : t("ops.statusStrip.pillDisconnected")}
                </span>
              </span>
            </Button>

            <Popover
              open={chromePopoverOpen}
              onClose={() => setChromePopoverOpen(false)}
              align="end"
              width={360}
              title={t("ops.statusStrip.popoverTitle")}
              description={t("ops.statusStrip.popoverDesc")}
            >
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <Badge tone={extConnected ? "success" : "neutral"} live={extConnected} dot>
                    {extConnected
                      ? t("ops.statusStrip.extConnected")
                      : t("ops.statusStrip.extDisconnected")}
                  </Badge>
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
                    <IconButton
                      variant="ghost"
                      size="sm"
                      icon={<RefreshCw className={loading ? "size-3.5 animate-spin" : "size-3.5"} />}
                      label={t("ops.refresh")}
                      onClick={() => void refreshAll(activeProfileId)}
                    />
                  </div>
                </div>

                <div className="flex flex-col gap-3 border-t border-subtle pt-3">
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                      <span>{t("ops.regions.global")}</span>
                      <span className="tabular-nums">
                        {`${globalSignedInCount}/${GLOBAL_PLATFORMS.length}`}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {GLOBAL_PLATFORMS.map((p) => renderPlatformRow(p.id))}
                    </div>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                      <span>{t("ops.regions.cn")}</span>
                      <span className="tabular-nums">
                        {`${cnSignedInCount}/${CN_PLATFORMS.length}`}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {CN_PLATFORMS.map((p) => renderPlatformRow(p.id))}
                    </div>
                  </div>
                </div>

                <ExtensionInstallDisclosure
                  open={guideOpen}
                  extensionPath={browserStatus?.extensionPath}
                  connected={extConnected}
                  onAutoCollapse={() => setGuideOpen(false)}
                />
              </div>
            </Popover>
          </div>

          {sidePanel?.hasContent && !sidePanel.isOpen ? (
            <IconButton
              variant="ghost"
              size="sm"
              icon={<PanelRight className="size-3.5" />}
              label={t("ops.publish.inspectorTitle")}
              aria-pressed={false}
              onClick={() => sidePanel.setIsOpen(true)}
            />
          ) : null}
        </div>
      </div>

      {/* Full-Height Active Domain Body — 0 Nested Sub-Tabs */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {tab === "publish" ? (
          <PublishHubSection
            ops={ops}
            publications={publications}
            activeProfileId={activeProfileId}
            activeProfile={activeProfile}
            initialProjectId={search.projectId ?? null}
            initialOutputId={search.outputId ?? null}
            onConsumedHandoff={clearHandoffSearch}
            onReturnToProject={
              returnProjectId
                ? () => {
                    const pid = returnProjectId
                    setReturnProjectId(null)
                    void navigate({
                      to: "/projects/$id",
                      params: { id: pid },
                    })
                  }
                : undefined
            }
            onChanged={() => refreshAll(activeProfileId)}
          />
        ) : null}

        {tab === "intel" ? (
          <ScoutingInboxSection
            ops={ops}
            watchlist={watchlist}
            viralItems={viralItems}
            activeProfileId={activeProfileId}
            activeProfile={activeProfile}
            onLeadsCountChange={setTodayLeadsCount}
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
      </div>

      <BrandProfileDialog
        open={profilesDialogOpen}
        onOpenChange={setProfilesDialogOpen}
        ops={ops}
        profiles={profiles}
        activeProfileId={activeProfileId}
        onChanged={() => refreshAll(activeProfileId)}
      />
    </div>
  )
}
