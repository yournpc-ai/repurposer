import { useMemo, useState } from "react"
import { useNavigate } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { Badge, type BadgeTone } from "@/components/ui/badge-clean"
import { Button } from "@/components/ui/button-clean"
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card-clean"
import { Dialog } from "@/components/ui/dialog-clean"
import { EmptyState } from "@/components/ui/empty-state-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import {
  Clapperboard,
  ExternalLink,
  Plus,
  Scan,
  Trash2,
  Zap,
} from "@/components/ui/icons"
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

const SCOUTABLE_PLATFORMS = SOCIAL_PLATFORM_CATALOG.filter((p) => p.supportsScout)

function viralStatusTone(status: DesktopViralItemStatus): BadgeTone {
  switch (status) {
    case "filmed":
      return "success"
    case "saved":
      return "info"
    case "dismissed":
      return "neutral"
    default:
      return "warning"
  }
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
  const [statusFilter, setStatusFilter] = useState<ViralFilter>("all")

  const platformOptions: SelectOption[] = SCOUTABLE_PLATFORMS.map((p) => ({
    value: p.id,
    label: t(`ops.platforms.${p.id}`),
  }))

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
    if (statusFilter === "all") return viralItems
    return viralItems.filter((item) => item.status === statusFilter)
  }, [statusFilter, viralItems])

  return (
    <div className="flex flex-col gap-6">
      {/* Watchlist Accounts */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold tracking-tight text-foreground">
              {t("ops.radar.watchlistTitle")}
            </h2>
            <p className="mt-0.5 text-[13px] text-muted-foreground">
              {t("ops.radar.watchlistDesc")}
            </p>
          </div>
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
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {watchlist.map((account) => (
              <Card key={account.id} className={cn(!account.enabled && "opacity-70")}>
                <CardHeader
                  title={
                    <span className="flex flex-wrap items-center gap-2">
                      <Badge tone="info">
                        {t(`ops.platforms.${account.platform}`)}
                      </Badge>
                      <span>{account.displayName || account.handle}</span>
                      {account.category ? (
                        <Badge tone="neutral">{account.category}</Badge>
                      ) : null}
                    </span>
                  }
                  description={
                    <span className="flex flex-wrap items-center gap-2">
                      <a
                        href={account.profileUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 hover:text-foreground hover:underline"
                      >
                        <ExternalLink className="size-3" />
                        <span>{account.handle}</span>
                      </a>
                      {account.followerCount !== null ? (
                        <span>
                          {t("ops.radar.followersCount", {
                            count: formatCompactMetric(account.followerCount),
                          })}
                        </span>
                      ) : null}
                    </span>
                  }
                  action={
                    <IconButton
                      variant="ghost"
                      size="sm"
                      disabled={removingId === account.id}
                      icon={<Trash2 className="size-3.5" />}
                      label={t("common.delete")}
                      onClick={() => void handleRemoveAccount(account)}
                    />
                  }
                />

                <CardFooter className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-3">
                    <Switch
                      size="sm"
                      label={t("ops.radar.enabledLabel")}
                      checked={account.enabled}
                      disabled={togglingId === account.id}
                      onChange={() => void handleToggleEnabled(account)}
                    />
                    <span className="text-[11.5px] text-muted-foreground">
                      {account.lastScannedAt
                        ? t("ops.radar.lastScanned", {
                            time: account.lastScannedAt.slice(0, 16).replace("T", " "),
                          })
                        : t("ops.radar.neverScanned")}
                    </span>
                  </div>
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
                </CardFooter>
              </Card>
            ))}
          </div>
        )}
      </div>

      {/* Viral Feed */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold tracking-tight text-foreground">
              {t("ops.radar.feedTitle")}
            </h2>
            <p className="mt-0.5 text-[13px] text-muted-foreground">
              {t("ops.radar.feedDesc")}
            </p>
          </div>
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
        </div>

        {filteredItems.length === 0 ? (
          <EmptyState
            icon={<Zap className="size-6" />}
            title={t("ops.radar.feedEmptyTitle")}
            text={t("ops.radar.feedEmptyText")}
          />
        ) : (
          <div className="flex flex-col gap-3">
            {filteredItems.map((item) => (
              <Card
                key={item.id}
                className={cn(item.status === "dismissed" && "opacity-65")}
              >
                <CardHeader
                  title={
                    <span className="flex flex-wrap items-center gap-2">
                      <Badge tone="info">
                        {t(`ops.platforms.${item.platform}`)}
                      </Badge>
                      {typeof item.velocityScore === "number" ? (
                        <Badge tone="warning">
                          {t("ops.radar.velocityBadge", {
                            score: item.velocityScore.toFixed(1),
                          })}
                        </Badge>
                      ) : null}
                      <Badge tone={viralStatusTone(item.status)} dot>
                        {t(`ops.radar.status.${item.status}`)}
                      </Badge>
                      <span>{item.title}</span>
                    </span>
                  }
                  description={
                    <span className="flex flex-wrap items-center gap-3">
                      <span>{item.authorName || item.authorHandle}</span>
                      <a
                        href={item.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 hover:text-foreground hover:underline"
                      >
                        <ExternalLink className="size-3" />
                        <span>{t("ops.radar.openSource")}</span>
                      </a>
                    </span>
                  }
                  action={
                    <Button
                      variant={item.projectId ? "secondary" : "primary"}
                      size="sm"
                      loading={shootingId === item.id}
                      icon={<Clapperboard className="size-3.5" />}
                      onClick={() => void handleShootNow(item)}
                    >
                      {item.projectId
                        ? t("ops.radar.openProject")
                        : shootingId === item.id
                          ? t("ops.radar.shooting")
                          : t("ops.radar.shootNow")}
                    </Button>
                  }
                />

                <CardContent className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
                    <span>
                      {t("ops.radar.views")}:{" "}
                      <strong className="font-medium text-foreground">
                        {formatCompactMetric(item.views)}
                      </strong>
                    </span>
                    <span>
                      {t("ops.radar.likes")}:{" "}
                      <strong className="font-medium text-foreground">
                        {formatCompactMetric(item.likes)}
                      </strong>
                    </span>
                    <span>
                      {t("ops.radar.bookmarks")}:{" "}
                      <strong className="font-medium text-foreground">
                        {formatCompactMetric(item.bookmarks)}
                      </strong>
                    </span>
                    <span>
                      {t("ops.radar.comments")}:{" "}
                      <strong className="font-medium text-foreground">
                        {formatCompactMetric(item.comments)}
                      </strong>
                    </span>
                  </div>

                  {item.hookBreakdown ? (
                    <div className="grid grid-cols-1 gap-2 rounded-lg border border-subtle bg-muted/30 p-3 text-[12.5px] sm:grid-cols-3">
                      <div>
                        <p className="text-[11px] font-medium text-muted-foreground">
                          {t("ops.radar.openingHook")}
                        </p>
                        <p className="mt-0.5 text-foreground/90">
                          {item.hookBreakdown.openingHook}
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] font-medium text-muted-foreground">
                          {t("ops.radar.pacingStructure")}
                        </p>
                        <p className="mt-0.5 text-foreground/90">
                          {item.hookBreakdown.pacingStructure}
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] font-medium text-muted-foreground">
                          {t("ops.radar.takeaway")}
                        </p>
                        <p className="mt-0.5 text-foreground/90">
                          {item.hookBreakdown.takeaway}
                        </p>
                      </div>
                    </div>
                  ) : null}
                </CardContent>

                <CardFooter className="flex items-center justify-end gap-2">
                  {item.status !== "saved" ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={updatingItemId === item.id}
                      onClick={() => void handleUpdateItemStatus(item, "saved")}
                    >
                      {t("ops.radar.saveItem")}
                    </Button>
                  ) : null}
                  {item.status !== "dismissed" ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={updatingItemId === item.id}
                      onClick={() => void handleUpdateItemStatus(item, "dismissed")}
                    >
                      {t("ops.radar.dismissItem")}
                    </Button>
                  ) : (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={updatingItemId === item.id}
                      onClick={() => void handleUpdateItemStatus(item, "new")}
                    >
                      {t("ops.radar.restoreItem")}
                    </Button>
                  )}
                </CardFooter>
              </Card>
            ))}
          </div>
        )}
      </div>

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
