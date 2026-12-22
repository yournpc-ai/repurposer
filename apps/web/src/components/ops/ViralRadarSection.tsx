import { useMemo, useState } from "react"
import { useNavigate } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { Badge, type BadgeTone } from "@/components/ui/badge-clean"
import { StudioSidePanelPortal } from "@/components/StudioSidePanelContext"
import { Button } from "@/components/ui/button-clean"
import { Dialog } from "@/components/ui/dialog-clean"
import { EmptyState } from "@/components/ui/empty-state-clean"
import {
  FilterMenu,
  type FilterGroup,
  type FilterValue,
} from "@/components/ui/filter-menu-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  ExternalLink,
  Plus,
  Scan,
  SlidersHorizontal,
  Trash2,
  X,
  Zap,
} from "@/components/ui/icons"
import { Popover } from "@/components/ui/popover-clean"
import { SegmentedControl } from "@/components/ui/segmented-control-clean"
import { Select, type SelectOption } from "@/components/ui/select-clean"
import { Switch } from "@/components/ui/switch-clean"
import { TextField } from "@/components/ui/text-field-clean"
import { apiFetch } from "@/lib/api"
import {
  SOCIAL_PLATFORM_CATALOG,
  formatCompactMetric,
  type DesktopOpsBridge,
  type DesktopViralItem,
  type DesktopViralItemStatus,
  type DesktopWatchlistAccount,
  type SocialPlatformId,
} from "@/lib/opsTypes"
import { cn } from "@/lib/utils"

interface ViralRadarSectionProps {
  ops: DesktopOpsBridge
  watchlist: DesktopWatchlistAccount[]
  viralItems: DesktopViralItem[]
  activeProfileId: string | null
  onChanged: () => Promise<void> | void
}

type ViralFilter = "all" | DesktopViralItemStatus
type VelocityBucket = "hot" | "rising" | "normal"
type RadarSubView = "feed" | "watchlist"

const SCOUTABLE_PLATFORMS = SOCIAL_PLATFORM_CATALOG.filter((p) => p.supportsScout)

function viralStatusTone(status: DesktopViralItemStatus): BadgeTone {
  switch (status) {
    case "filmed":
      return "success"
    case "dismissed":
      return "neutral"
    case "saved":
      return "neutral"
    default:
      return "warning"
  }
}

function velocityTone(score: number): BadgeTone {
  if (score >= 3) return "warning"
  return "neutral"
}

function platformMonogram(platform: SocialPlatformId): string {
  switch (platform) {
    case "youtube":
      return "YT"
    case "x":
      return "X"
    case "tiktok":
      return "TT"
    case "instagram":
      return "IG"
    case "xiaohongshu":
      return "XH"
    case "douyin":
      return "DY"
    case "bilibili":
      return "BL"
    case "channels":
      return "WX"
  }
}

function getVelocityBucket(score: number | null): VelocityBucket {
  if (typeof score === "number" && score >= 3) return "hot"
  if (typeof score === "number" && score >= 1.5) return "rising"
  return "normal"
}

export function ViralRadarSection({
  ops,
  watchlist,
  viralItems,
  activeProfileId,
  onChanged,
}: ViralRadarSectionProps) {
  const { t } = useTranslation()
  const navigate = useNavigate()

  // Add account modal
  const [accountModalOpen, setAccountModalOpen] = useState(false)
  const [savingAccount, setSavingAccount] = useState(false)
  const [platform, setPlatform] = useState<SocialPlatformId>("youtube")
  const [handle, setHandle] = useState("")
  const [displayName, setDisplayName] = useState("")
  const [profileUrl, setProfileUrl] = useState("")
  const [followersText, setFollowersText] = useState("")
  const [category, setCategory] = useState("")

  // Actions
  const [scanningId, setScanningId] = useState<string | null>(null)
  const [togglingId, setTogglingId] = useState<string | null>(null)
  const [removingId, setRemovingId] = useState<string | null>(null)
  const [shootingId, setShootingId] = useState<string | null>(null)
  const [updatingItemId, setUpdatingItemId] = useState<string | null>(null)

  // Sub-view & selection
  const [subView, setSubView] = useState<RadarSubView>("feed")
  const [watchlistOpen, setWatchlistOpen] = useState(true)
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null)

  // Filters
  const [statusFilter, setStatusFilter] = useState<ViralFilter>("all")
  const [filterOpen, setFilterOpen] = useState(false)
  const [facetFilters, setFacetFilters] = useState<FilterValue>({})

  const platformOptions: SelectOption[] = SCOUTABLE_PLATFORMS.map((p) => ({
    value: p.id,
    label: t(`ops.platforms.${p.id}`),
  }))

  const filterGroups = useMemo<FilterGroup[]>(
    () => [
      {
        id: "platform",
        label: t("ops.radar.filterPlatform"),
        options: SCOUTABLE_PLATFORMS.map((p) => ({
          id: p.id,
          label: t(`ops.platforms.${p.id}`),
        })),
      },
      {
        id: "velocity",
        label: t("ops.radar.filterVelocity"),
        options: [
          { id: "hot", label: t("ops.radar.velocityHot") },
          { id: "rising", label: t("ops.radar.velocityRising") },
          { id: "normal", label: t("ops.radar.velocityNormal") },
        ],
      },
    ],
    [t],
  )

  const activeFilterChips = useMemo(() => {
    const chips: Array<{ groupId: string; optionId: string; label: string }> = []
    for (const group of filterGroups) {
      const selected = facetFilters[group.id] ?? []
      for (const optionId of selected) {
        const option = group.options.find((o) => o.id === optionId)
        if (option) {
          chips.push({
            groupId: group.id,
            optionId,
            label: `${group.label}: ${option.label}`,
          })
        }
      }
    }
    return chips
  }, [facetFilters, filterGroups])

  const activeFacetCount = activeFilterChips.length

  const removeFacetChip = (groupId: string, optionId: string) => {
    setFacetFilters((prev) => ({
      ...prev,
      [groupId]: (prev[groupId] ?? []).filter((id) => id !== optionId),
    }))
  }

  const clearFacetFilters = () => {
    setFacetFilters({})
  }

  const resetAccountForm = () => {
    setPlatform("youtube")
    setHandle("")
    setDisplayName("")
    setProfileUrl("")
    setFollowersText("")
    setCategory("")
  }

  const handleSaveAccount = async () => {
    if (!handle.trim() || !profileUrl.trim()) {
      toast.error(t("ops.radar.accountRequired"))
      return
    }
    setSavingAccount(true)
    try {
      const parsedFollowers = followersText.trim()
        ? Number(followersText.replace(/,/g, ""))
        : null
      await ops.upsertWatchlist({
        profileId: activeProfileId,
        platform,
        handle: handle.trim(),
        displayName: displayName.trim() || handle.trim(),
        profileUrl: profileUrl.trim(),
        followerCount:
          parsedFollowers !== null && Number.isFinite(parsedFollowers)
            ? Math.max(0, Math.round(parsedFollowers))
            : null,
        category: category.trim() || null,
        enabled: true,
      })
      toast.success(t("ops.radar.accountSaved"))
      setAccountModalOpen(false)
      resetAccountForm()
      await onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setSavingAccount(false)
    }
  }

  const handleToggleEnabled = async (account: DesktopWatchlistAccount) => {
    setTogglingId(account.id)
    try {
      await ops.upsertWatchlist({
        id: account.id,
        profileId: account.profileId,
        platform: account.platform,
        handle: account.handle,
        displayName: account.displayName,
        profileUrl: account.profileUrl,
        followerCount: account.followerCount,
        category: account.category,
        enabled: !account.enabled,
      })
      await onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setTogglingId(null)
    }
  }

  const handleRemoveAccount = async (account: DesktopWatchlistAccount) => {
    setRemovingId(account.id)
    try {
      await ops.removeWatchlist(account.id)
      toast.success(t("ops.radar.accountRemoved"))
      await onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setRemovingId(null)
    }
  }

  const handleScanAccount = async (account: DesktopWatchlistAccount) => {
    setScanningId(account.id)
    const platformLabel = t(`ops.platforms.${account.platform}`)
    try {
      const res = await ops.scanWatchlistAccount(account.id)
      if (res.captchaDetected) {
        toast.error(t("ops.radar.scanCaptcha", { platform: platformLabel }))
      } else if (res.needsLogin) {
        toast.error(t("ops.radar.scanNeedsLogin", { platform: platformLabel }))
      } else if (res.error) {
        toast.error(res.error)
      } else {
        toast.success(
          t("ops.radar.scanSucceeded", {
            found: res.foundCount,
            inserted: res.insertedCount,
          }),
        )
      }
      await onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setScanningId(null)
    }
  }

  const handleUpdateItemStatus = async (
    item: DesktopViralItem,
    nextStatus: DesktopViralItemStatus,
  ) => {
    setUpdatingItemId(item.id)
    try {
      await ops.updateViralItemStatus(item.id, nextStatus)
      toast.success(t("ops.radar.statusUpdated"))
      await onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setUpdatingItemId(null)
    }
  }

  const handleShootNow = async (item: DesktopViralItem) => {
    if (item.projectId) {
      void navigate({ to: "/projects/$id", params: { id: item.projectId } })
      return
    }
    setShootingId(item.id)
    try {
      const res = await apiFetch("/api/v1/projects", {
        method: "POST",
        body: JSON.stringify({ title: item.title.slice(0, 80) || item.authorHandle }),
      })
      if (!res.ok) throw new Error(t("ops.radar.projectCreateFailed"))
      const created = (await res.json()) as { id: string }
      await ops.updateViralItemStatus(item.id, "filmed")
      const promptParts = [item.composerPrompt.trim()]
      if (item.hookBreakdown?.openingHook) {
        promptParts.push(
          `${t("ops.radar.openingHook")}: ${item.hookBreakdown.openingHook}`,
        )
      }
      if (item.hookBreakdown?.pacingStructure) {
        promptParts.push(
          `${t("ops.radar.pacingStructure")}: ${item.hookBreakdown.pacingStructure}`,
        )
      }
      if (item.sourceUrl && !item.composerPrompt.includes(item.sourceUrl)) {
        promptParts.push(`Reference: ${item.sourceUrl}`)
      }
      const prefillPrompt = promptParts.filter(Boolean).join("\n\n")
      toast.success(t("ops.radar.projectCreated"))
      await onChanged()
      void navigate({
        to: "/projects/$id",
        params: { id: created.id },
        state: { prefillPrompt } as never,
      })
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : t("ops.radar.projectCreateFailed"),
      )
    } finally {
      setShootingId(null)
    }
  }

  const filteredItems = useMemo(() => {
    const selectedPlatforms = facetFilters.platform ?? []
    const selectedVelocities = facetFilters.velocity ?? []

    return viralItems.filter((item) => {
      if (statusFilter !== "all" && item.status !== statusFilter) return false
      if (
        selectedPlatforms.length > 0 &&
        !selectedPlatforms.includes(item.platform)
      ) {
        return false
      }
      if (selectedVelocities.length > 0) {
        const bucket = getVelocityBucket(item.velocityScore)
        if (!selectedVelocities.includes(bucket)) return false
      }
      return true
    })
  }, [facetFilters, statusFilter, viralItems])

  const effectiveSelectedItemId = useMemo(() => {
    if (filteredItems.length === 0) return null
    if (selectedItemId && filteredItems.some((item) => item.id === selectedItemId)) {
      return selectedItemId
    }
    return filteredItems[0]!.id
  }, [filteredItems, selectedItemId])

  const selectedIdx = useMemo(
    () => filteredItems.findIndex((item) => item.id === effectiveSelectedItemId),
    [effectiveSelectedItemId, filteredItems],
  )
  const selectedItem = selectedIdx >= 0 ? filteredItems[selectedIdx]! : null
  const selectedVelocityTone =
    selectedItem && typeof selectedItem.velocityScore === "number"
      ? velocityTone(selectedItem.velocityScore)
      : null

  const renderPlatformTile = (platform: SocialPlatformId) => (
    <span
      aria-hidden="true"
      className="grid size-[22px] shrink-0 place-items-center rounded-[6px] bg-background text-[9px] font-semibold tracking-tight text-muted-foreground shadow-[0_0_0_0.5px_rgba(0,0,0,0.09),0_1px_1.5px_rgba(0,0,0,0.06)]"
    >
      {platformMonogram(platform)}
    </span>
  )

  const renderWatchlistTable = (compact: boolean) => (
    <div className={cn("overflow-x-auto", compact && "max-h-56 overflow-y-auto")}>
      <table className="w-full min-w-[660px] border-collapse text-left text-[12.5px]">
        <thead className={cn(compact && "sticky top-0 z-10 bg-background")}>
          <tr className="border-b border-border/45 text-[11.5px] font-medium text-muted-foreground/70">
            <th className="px-2.5 py-2 font-medium">{t("ops.radar.colAccount")}</th>
            <th className="px-2.5 py-2 font-medium">{t("ops.radar.colPlatform")}</th>
            {!compact ? (
              <th className="px-2.5 py-2 font-medium">{t("ops.radar.colCategory")}</th>
            ) : null}
            <th className="px-2.5 py-2 text-right font-medium">{t("ops.radar.colFollowers")}</th>
            <th className="px-2.5 py-2 font-medium">{t("ops.radar.colLastScan")}</th>
            <th className="px-2.5 py-2 text-center font-medium">{t("ops.radar.colActive")}</th>
            <th className="px-2.5 py-2 text-right font-medium">{t("ops.radar.colActions")}</th>
          </tr>
        </thead>
        <tbody>
          {watchlist.map((account) => (
            <tr
              key={account.id}
              className={cn(
                "border-b border-border/45 transition-colors last:border-b-0 hover:bg-foreground/[0.03]",
                !account.enabled && "opacity-60",
              )}
            >
              <td className="max-w-[220px] px-2.5 py-2.5">
                <div className="flex items-center gap-2.5">
                  {renderPlatformTile(account.platform)}
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate text-[13px] font-medium text-foreground">
                      {account.displayName || account.handle}
                    </span>
                    <a
                      href={account.profileUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex w-fit items-center gap-1 text-[11.5px] text-muted-foreground hover:text-foreground hover:underline"
                    >
                      <ExternalLink className="size-3" />
                      <span className="truncate">{account.handle}</span>
                    </a>
                  </div>
                </div>
              </td>
              <td className="px-2.5 py-2.5 text-[12px] text-muted-foreground">
                {t(`ops.platforms.${account.platform}`)}
              </td>
              {!compact ? (
                <td className="px-2.5 py-2.5 text-[12px] text-muted-foreground">
                  {account.category || "--"}
                </td>
              ) : null}
              <td className="px-2.5 py-2.5 text-right font-mono text-[12px] tabular-nums text-foreground">
                {account.followerCount !== null
                  ? formatCompactMetric(account.followerCount)
                  : "--"}
              </td>
              <td className="px-2.5 py-2.5 text-[11.5px] text-muted-foreground">
                {account.lastScannedAt
                  ? account.lastScannedAt.slice(0, 16).replace("T", " ")
                  : t("ops.radar.neverScanned")}
              </td>
              <td className="px-2.5 py-2.5">
                <div className="flex justify-center">
                  <Switch
                    size="sm"
                    aria-label={t("ops.radar.enabledLabel")}
                    checked={account.enabled}
                    disabled={togglingId === account.id}
                    onChange={() => void handleToggleEnabled(account)}
                  />
                </div>
              </td>
              <td className="px-2.5 py-2.5">
                <div className="flex items-center justify-end gap-1">
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={scanningId === account.id}
                    icon={<Scan className="size-3.5" />}
                    onClick={() => void handleScanAccount(account)}
                  >
                    {scanningId === account.id
                      ? t("ops.radar.scanning")
                      : t("ops.radar.scanNow")}
                  </Button>
                  <IconButton
                    variant="ghost"
                    size="sm"
                    disabled={removingId === account.id}
                    icon={<Trash2 className="size-3.5" />}
                    label={t("common.delete")}
                    onClick={() => void handleRemoveAccount(account)}
                  />
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
      {/* Center Pane: Toolbar + Watchlist / Breakout Feed */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/45 px-5 py-3">
          <div className="flex flex-wrap items-center gap-3">
            <SegmentedControl<RadarSubView>
              size="sm"
              variant="tray"
              value={subView}
              onChange={setSubView}
              options={[
                {
                  value: "feed",
                  label: t("ops.radar.subTabRadar"),
                  count: viralItems.length,
                },
                {
                  value: "watchlist",
                  label: t("ops.radar.subTabWatchlist"),
                  count: watchlist.length,
                },
              ]}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {subView === "feed" ? (
              <>
                <SegmentedControl<ViralFilter>
                  size="sm"
                  variant="underline"
                  value={statusFilter}
                  onChange={setStatusFilter}
                  options={(["all", "new", "saved", "filmed", "dismissed"] as const).map(
                    (f) => ({
                      value: f,
                      label:
                        f === "all"
                          ? t("ops.radar.allStatuses")
                          : t(`ops.radar.status.${f}`),
                    }),
                  )}
                />

                <div className="relative inline-flex">
                  <Button
                    variant={activeFacetCount > 0 ? "primary" : "secondary"}
                    size="sm"
                    icon={<SlidersHorizontal className="size-3.5" />}
                    aria-expanded={filterOpen}
                    onClick={() => setFilterOpen((prev) => !prev)}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <span>{t("ops.radar.filterButton")}</span>
                      {activeFacetCount > 0 ? (
                        <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full border border-current/25 px-1 text-[10px] font-semibold leading-none tabular-nums">
                          {activeFacetCount}
                        </span>
                      ) : null}
                    </span>
                  </Button>
                  <Popover
                    open={filterOpen}
                    onClose={() => setFilterOpen(false)}
                    side="bottom"
                    align="end"
                    unstyled
                    width={300}
                  >
                    <FilterMenu
                      title={t("ops.radar.filterButton")}
                      groups={filterGroups}
                      value={facetFilters}
                      onChange={setFacetFilters}
                      defaultOpen={["platform", "velocity"]}
                      hints={false}
                    />
                  </Popover>
                </div>
              </>
            ) : null}

            <Button
              variant="primary"
              size="sm"
              icon={<Plus className="size-3.5" />}
              onClick={() => {
                resetAccountForm()
                setAccountModalOpen(true)
              }}
            >
              {t("ops.radar.addAccount")}
            </Button>
          </div>
        </div>

        {/* Scrollable Center Body */}
        <div className="flex flex-1 flex-col gap-6 overflow-y-auto px-5 py-4">
          {subView === "watchlist" ? (
            <div className="flex flex-col gap-3">
              <div className="min-w-0">
                <h2 className="text-[13px] font-medium text-foreground">
                  {t("ops.radar.watchlistTitle")}
                </h2>
                <p className="mt-0.5 text-[12px] text-muted-foreground">
                  {t("ops.radar.watchlistDesc")}
                </p>
              </div>
              {watchlist.length === 0 ? (
                <EmptyState
                  icon={<Scan className="size-6" />}
                  title={t("ops.radar.watchlistEmptyTitle")}
                  text={t("ops.radar.watchlistEmptyText")}
                  action={
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<Plus className="size-3.5" />}
                      onClick={() => setAccountModalOpen(true)}
                    >
                      {t("ops.radar.addAccount")}
                    </Button>
                  }
                />
              ) : (
                renderWatchlistTable(false)
              )}
            </div>
          ) : (
            <>
              {/* Active Filter Chips */}
              {activeFilterChips.length > 0 ? (
                <div className="flex flex-wrap items-center gap-2">
                  {activeFilterChips.map((chip) => (
                    <Button
                      key={`${chip.groupId}:${chip.optionId}`}
                      variant="secondary"
                      size="sm"
                      iconRight={<X className="size-3" />}
                      onClick={() => removeFacetChip(chip.groupId, chip.optionId)}
                    >
                      {chip.label}
                    </Button>
                  ))}
                  <Button variant="ghost" size="sm" onClick={clearFacetFilters}>
                    {t("ops.radar.clearFilters")}
                  </Button>
                </div>
              ) : null}

              {/* Collapsible Quick Watchlist Strip (keeps Scan now 1 click away) */}
              {watchlist.length > 0 ? (
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <div
                      role="button"
                      tabIndex={0}
                      aria-expanded={watchlistOpen}
                      onClick={() => setWatchlistOpen((open) => !open)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault()
                          setWatchlistOpen((open) => !open)
                        }
                      }}
                      className="inline-flex cursor-pointer items-center gap-1.5 text-[11.5px] font-medium text-muted-foreground/70 hover:text-foreground"
                    >
                      <ChevronDown
                        className={cn(
                          "size-3.5 transition-transform",
                          watchlistOpen && "rotate-180",
                        )}
                      />
                      <span>{t("ops.radar.watchlistTitle")}</span>
                      <span className="tabular-nums text-muted-foreground/60">
                        {watchlist.length}
                      </span>
                    </div>
                  </div>
                  {watchlistOpen ? renderWatchlistTable(true) : null}
                </div>
              ) : null}

              {/* Viral Breakout Feed List */}
              <div className="flex flex-col gap-2">
                <div className="flex items-baseline justify-between gap-2 border-b border-border/45 pb-2.5">
                  <div>
                    <h2 className="text-[13px] font-medium text-foreground">
                      {t("ops.radar.feedTitle")}
                    </h2>
                    <p className="mt-0.5 text-[12px] text-muted-foreground">
                      {t("ops.radar.feedDesc")}
                    </p>
                  </div>
                </div>

                {filteredItems.length === 0 ? (
                  <EmptyState
                    icon={<Zap className="size-6" />}
                    title={t("ops.radar.feedEmptyTitle")}
                    text={t("ops.radar.feedEmptyText")}
                    action={
                      activeFacetCount > 0 || statusFilter !== "all" ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            clearFacetFilters()
                            setStatusFilter("all")
                          }}
                        >
                          {t("ops.radar.clearFilters")}
                        </Button>
                      ) : undefined
                    }
                  />
                ) : (
                  <div className="flex flex-col">
                    {filteredItems.map((item) => {
                      const isSelected = item.id === effectiveSelectedItemId
                      const vTone =
                        typeof item.velocityScore === "number"
                          ? velocityTone(item.velocityScore)
                          : null
                      return (
                        <div
                          key={item.id}
                          className="border-b border-border/45 py-0.5 last:border-b-0"
                        >
                          <div
                            role="button"
                            tabIndex={0}
                            aria-pressed={isSelected}
                            onClick={() => setSelectedItemId(item.id)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault()
                                setSelectedItemId(item.id)
                              }
                            }}
                            className={cn(
                              "flex min-h-[64px] cursor-pointer items-center gap-3 rounded-[10px] px-2.5 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-1",
                              isSelected
                                ? "bg-foreground/[0.05]"
                                : "hover:bg-foreground/[0.03]",
                              item.status === "dismissed" && "opacity-65",
                            )}
                          >
                            {renderPlatformTile(item.platform)}

                            <div className="flex min-w-0 flex-1 flex-col gap-1">
                              <p className="line-clamp-1 text-[13px] font-medium leading-snug text-foreground">
                                {item.title}
                              </p>
                              <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-muted-foreground">
                                <span>{t(`ops.platforms.${item.platform}`)}</span>
                                <span aria-hidden="true" className="text-muted-foreground/45">
                                  ·
                                </span>
                                <span>{item.authorName || item.authorHandle}</span>
                                {typeof item.velocityScore === "number" && vTone ? (
                                  <Badge
                                    tone={vTone}
                                    icon={
                                      item.velocityScore >= 3 ? (
                                        <Zap className="size-3" />
                                      ) : undefined
                                    }
                                  >
                                    {t("ops.radar.velocityBadge", {
                                      score: item.velocityScore.toFixed(1),
                                    })}
                                  </Badge>
                                ) : null}
                                <Badge tone={viralStatusTone(item.status)} dot>
                                  {t(`ops.radar.status.${item.status}`)}
                                </Badge>
                              </div>
                            </div>

                            <div className="hidden shrink-0 items-center gap-4 text-right text-[11.5px] tabular-nums sm:flex">
                              <div className="flex flex-col">
                                <span className="font-mono text-[12.5px] font-medium text-foreground">
                                  {formatCompactMetric(item.views)}
                                </span>
                                <span className="text-[10.5px] text-muted-foreground/70">
                                  {t("ops.radar.views")}
                                </span>
                              </div>
                              <div className="flex flex-col">
                                <span className="font-mono text-[12.5px] font-medium text-foreground">
                                  {formatCompactMetric(item.likes)}
                                </span>
                                <span className="text-[10.5px] text-muted-foreground/70">
                                  {t("ops.radar.likes")}
                                </span>
                              </div>
                              <div className="hidden flex-col xl:flex">
                                <span className="font-mono text-[12.5px] font-medium text-foreground">
                                  {formatCompactMetric(item.bookmarks)}
                                </span>
                                <span className="text-[10.5px] text-muted-foreground/70">
                                  {t("ops.radar.bookmarks")}
                                </span>
                              </div>
                              <div className="hidden flex-col xl:flex">
                                <span className="font-mono text-[12.5px] font-medium text-foreground">
                                  {formatCompactMetric(item.comments)}
                                </span>
                                <span className="text-[10.5px] text-muted-foreground/70">
                                  {t("ops.radar.comments")}
                                </span>
                              </div>
                            </div>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Right Persistent Inspector: Hook Breakdown & Shoot in Rookie Workbench */}
      <StudioSidePanelPortal fallbackClassName="lg:w-[400px] xl:w-[430px]">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/45 px-5 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <h3 className="truncate text-[13px] font-medium text-foreground">
              {t("ops.radar.inspectorTitle")}
            </h3>
            {selectedItem && typeof selectedItem.velocityScore === "number" && selectedVelocityTone ? (
              <Badge
                tone={selectedVelocityTone}
                icon={selectedItem.velocityScore >= 3 ? <Zap className="size-3" /> : undefined}
              >
                {t("ops.radar.velocityBadge", {
                  score: selectedItem.velocityScore.toFixed(1),
                })}
              </Badge>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            {selectedItem ? (
              <a
                href={selectedItem.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={t("ops.radar.openSource")}
                className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.05] hover:text-foreground"
              >
                <ExternalLink className="size-3.5" />
              </a>
            ) : null}
            <IconButton
              variant="ghost"
              size="sm"
              disabled={selectedIdx <= 0}
              icon={<ChevronLeft className="size-4" />}
              label={t("ops.leads.prevLead")}
              onClick={() => {
                const prev = filteredItems[selectedIdx - 1]
                if (prev) setSelectedItemId(prev.id)
              }}
            />
            <IconButton
              variant="ghost"
              size="sm"
              disabled={selectedIdx < 0 || selectedIdx >= filteredItems.length - 1}
              icon={<ChevronRight className="size-4" />}
              label={t("ops.leads.nextLead")}
              onClick={() => {
                const next = filteredItems[selectedIdx + 1]
                if (next) setSelectedItemId(next.id)
              }}
            />
          </div>
        </div>

        {!selectedItem ? (
          <div className="flex flex-1 items-center justify-center p-6">
            <EmptyState
              icon={<Zap className="size-6" />}
              title={t("ops.radar.inspectorTitle")}
              text={t("ops.radar.selectItemHint")}
            />
          </div>
        ) : (
          <>
            <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-5 py-4">
              {/* Identity + Badges */}
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  {renderPlatformTile(selectedItem.platform)}
                  <span className="text-[12px] font-medium text-muted-foreground">
                    {t(`ops.platforms.${selectedItem.platform}`)}
                  </span>
                  <Badge tone={viralStatusTone(selectedItem.status)} dot>
                    {t(`ops.radar.status.${selectedItem.status}`)}
                  </Badge>
                </div>
                <h4 className="text-[14.5px] font-medium leading-snug text-foreground">
                  {selectedItem.title}
                </h4>
                <div className="flex flex-wrap items-center gap-2 text-[12px] text-muted-foreground">
                  <span>{selectedItem.authorName || selectedItem.authorHandle}</span>
                  <span className="text-muted-foreground/45">·</span>
                  <span>{selectedItem.authorHandle}</span>
                </div>
              </div>

              {/* 4-Column Metric Strip */}
              <div className="grid grid-cols-2 gap-y-2 rounded-[10px] bg-foreground/[0.025] px-3 py-2.5 sm:grid-cols-4 sm:gap-y-0">
                <div className="flex flex-col gap-0.5 px-1.5 sm:first:pl-0.5">
                  <span className="text-[11px] text-muted-foreground/75">
                    {t("ops.radar.views")}
                  </span>
                  <span className="font-mono text-[13px] font-medium tabular-nums text-foreground">
                    {formatCompactMetric(selectedItem.views)}
                  </span>
                </div>
                <div className="flex flex-col gap-0.5 px-1.5">
                  <span className="text-[11px] text-muted-foreground/75">
                    {t("ops.radar.likes")}
                  </span>
                  <span className="font-mono text-[13px] font-medium tabular-nums text-foreground">
                    {formatCompactMetric(selectedItem.likes)}
                  </span>
                </div>
                <div className="flex flex-col gap-0.5 px-1.5">
                  <span className="text-[11px] text-muted-foreground/75">
                    {t("ops.radar.bookmarks")}
                  </span>
                  <span className="font-mono text-[13px] font-medium tabular-nums text-foreground">
                    {formatCompactMetric(selectedItem.bookmarks)}
                  </span>
                </div>
                <div className="flex flex-col gap-0.5 px-1.5 sm:last:pr-0.5">
                  <span className="text-[11px] text-muted-foreground/75">
                    {t("ops.radar.comments")}
                  </span>
                  <span className="font-mono text-[13px] font-medium tabular-nums text-foreground">
                    {formatCompactMetric(selectedItem.comments)}
                  </span>
                </div>
              </div>

              {/* Structured 3-Part Hook Breakdown */}
              {selectedItem.hookBreakdown ? (
                <div className="flex flex-col gap-3 border-t border-border/45 pt-4">
                  <p className="text-[11.5px] font-medium text-muted-foreground/70">
                    {t("ops.radar.hookTitle")}
                  </p>
                  <div className="flex flex-col gap-3 text-[12px]">
                    <div className="border-l-2 border-foreground/25 pl-3">
                      <p className="text-[11px] font-medium text-muted-foreground/75">
                        {t("ops.radar.openingHook")}
                      </p>
                      <p className="mt-0.5 leading-relaxed text-foreground">
                        {selectedItem.hookBreakdown.openingHook}
                      </p>
                    </div>
                    <div className="border-l-2 border-foreground/15 pl-3">
                      <p className="text-[11px] font-medium text-muted-foreground/75">
                        {t("ops.radar.pacingStructure")}
                      </p>
                      <p className="mt-0.5 leading-relaxed text-foreground/90">
                        {selectedItem.hookBreakdown.pacingStructure}
                      </p>
                    </div>
                    <div className="border-l-2 border-foreground/15 pl-3">
                      <p className="text-[11px] font-medium text-muted-foreground/75">
                        {t("ops.radar.takeaway")}
                      </p>
                      <p className="mt-0.5 leading-relaxed text-foreground/90">
                        {selectedItem.hookBreakdown.takeaway}
                      </p>
                    </div>
                  </div>
                </div>
              ) : null}

              {/* Reference Rookie Video Prompt Preview */}
              {selectedItem.composerPrompt ? (
                <div className="flex flex-col gap-2 border-t border-border/45 pt-4">
                  <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-muted-foreground/70">
                    <Clapperboard className="size-3.5 shrink-0" />
                    <span>{t("ops.leads.videoPitch")}</span>
                  </div>
                  <div className="rounded-[10px] bg-foreground/[0.025] p-3 text-[12px] leading-relaxed text-foreground/90">
                    {selectedItem.composerPrompt}
                  </div>
                </div>
              ) : null}
            </div>

            {/* Sticky Footer */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border/45 px-5 py-3">
              <div className="flex items-center gap-1.5">
                {selectedItem.status !== "saved" ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={updatingItemId === selectedItem.id}
                    onClick={() => void handleUpdateItemStatus(selectedItem, "saved")}
                  >
                    {t("ops.radar.saveItem")}
                  </Button>
                ) : null}
                {selectedItem.status !== "dismissed" ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={updatingItemId === selectedItem.id}
                    onClick={() => void handleUpdateItemStatus(selectedItem, "dismissed")}
                  >
                    {t("ops.radar.dismissItem")}
                  </Button>
                ) : (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={updatingItemId === selectedItem.id}
                    onClick={() => void handleUpdateItemStatus(selectedItem, "new")}
                  >
                    {t("ops.radar.restoreItem")}
                  </Button>
                )}
              </div>

              <Button
                variant={selectedItem.projectId ? "secondary" : "primary"}
                size="sm"
                loading={shootingId === selectedItem.id}
                icon={<Clapperboard className="size-3.5" />}
                onClick={() => void handleShootNow(selectedItem)}
              >
                {selectedItem.projectId
                  ? t("ops.radar.openProject")
                  : shootingId === selectedItem.id
                    ? t("ops.radar.shooting")
                    : t("ops.radar.shootNow")}
              </Button>
            </div>
          </>
        )}
      </StudioSidePanelPortal>

      {/* Add Watchlist Account Dialog */}
      <Dialog
        open={accountModalOpen}
        onOpenChange={setAccountModalOpen}
        size="md"
        title={t("ops.radar.accountModalTitle")}
        description={t("ops.radar.accountModalDesc")}
        closeLabel={t("common.close")}
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setAccountModalOpen(false)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={savingAccount}
              onClick={() => void handleSaveAccount()}
            >
              {t("common.save")}
            </Button>
          </div>
        }
      >
        <div className="flex flex-col gap-3">
          <Select
            label={t("ops.radar.platformLabel")}
            options={platformOptions}
            value={platform}
            onChange={(val) => setPlatform(val as SocialPlatformId)}
          />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <TextField
              label={t("ops.radar.handleLabel")}
              placeholder={t("ops.radar.handlePlaceholder")}
              value={handle}
              onChange={(e) => setHandle(e.target.value)}
            />
            <TextField
              label={t("ops.radar.displayNameLabel")}
              placeholder={t("ops.radar.displayNamePlaceholder")}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
            />
          </div>
          <TextField
            label={t("ops.radar.profileUrlLabel")}
            placeholder={t("ops.radar.profileUrlPlaceholder")}
            value={profileUrl}
            onChange={(e) => setProfileUrl(e.target.value)}
          />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <TextField
              label={t("ops.radar.followersLabel")}
              placeholder={t("ops.radar.followersPlaceholder")}
              value={followersText}
              onChange={(e) => setFollowersText(e.target.value)}
            />
            <TextField
              label={t("ops.radar.categoryLabel")}
              placeholder={t("ops.radar.categoryPlaceholder")}
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            />
          </div>
        </div>
      </Dialog>
    </div>
  )
}
