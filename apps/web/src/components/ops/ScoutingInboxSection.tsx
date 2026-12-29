import { useCallback, useEffect, useMemo, useState } from "react"
import { useNavigate } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge-clean"
import {
  StudioSidePanelPortal,
  useOptionalStudioSidePanel,
} from "@/components/StudioSidePanelContext"
import { Button } from "@/components/ui/button-clean"
import { Dialog } from "@/components/ui/dialog-clean"
import { EmptyState } from "@/components/ui/empty-state-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import {
  Check,
  Clapperboard,
  Copy,
  ExternalLink,
  FileText,
  Globe,
  Play,
  Plus,
  Save,
  Scan,
  Settings,
  Sparkles,
  Trash2,
  Zap,
} from "@/components/ui/icons"
import { SegmentedControl } from "@/components/ui/segmented-control-clean"
import { Select, type SelectOption } from "@/components/ui/select-clean"
import { Switch } from "@/components/ui/switch-clean"
import { TextArea } from "@/components/ui/text-area-clean"
import { TextField } from "@/components/ui/text-field-clean"
import { apiFetch } from "@/lib/api"
import {
  desktopBridge,
  type DesktopAutomation,
  type DesktopCommunityPlatform,
  type DesktopDaySummary,
  type DesktopLeadRecord,
} from "@/lib/desktop"
import {
  SOCIAL_PLATFORM_CATALOG,
  formatCompactMetric,
  type DesktopCreatorProfile,
  type DesktopOpsBridge,
  type DesktopViralItem,
  type DesktopWatchlistAccount,
  type SocialPlatformId,
} from "@/lib/opsTypes"
import { PlatformTile } from "@/components/publish/PlatformIcon"
import {
  fetchTemplates,
  templateToDemo,
  type CompositionTemplateSummary,
} from "@/lib/templates"
import { MarkdownDocEditor } from "@/components/assets/MarkdownDocEditor"
import { WatchUrlModal } from "@/components/assets/WatchAndVariantModals"
import {
  createLibraryDoc,
  formatLeadToMarkdown,
  formatViralToMarkdown,
  listLibraryDocs,
  updateLibraryDoc,
  type LibraryDocRecord,
} from "@/lib/libraryDocs"
import { cn } from "@/lib/utils"

interface ScoutingInboxSectionProps {
  ops: DesktopOpsBridge
  watchlist: DesktopWatchlistAccount[]
  viralItems: DesktopViralItem[]
  activeProfileId: string | null
  activeProfile?: DesktopCreatorProfile | null
  onLeadsCountChange?: (count: number) => void
  onChanged: () => Promise<void> | void
}

type InboxFilter = "all" | "viral" | "leads" | "filmed"
type RightMode = "inspector" | "trackers"
type ReplyTone = "original" | "concise" | "warm"
type SchedulePreset = "daily" | "every6h" | "weekdays" | "manual"

type UnifiedFeedItem =
  | { kind: "viral"; id: string; sortTs: string; viral: DesktopViralItem }
  | { kind: "lead"; id: string; sortTs: string; lead: DesktopLeadRecord }

const SCOUTABLE_PLATFORMS = SOCIAL_PLATFORM_CATALOG.filter((p) => p.supportsScout)

function todayKey(): string {
  const dt = new Date()
  const y = dt.getFullYear()
  const m = String(dt.getMonth() + 1).padStart(2, "0")
  const d = String(dt.getDate()).padStart(2, "0")
  return `${y}-${m}-${d}`
}

function cronToPreset(cronExpr: string | null | undefined): SchedulePreset {
  if (!cronExpr) return "manual"
  const c = cronExpr.trim()
  if (c.includes("*/6")) return "every6h"
  if (c.endsWith("1-5")) return "weekdays"
  return "daily"
}

function presetToCron(preset: SchedulePreset): string | null {
  switch (preset) {
    case "daily":
      return "0 9 * * *"
    case "every6h":
      return "0 */6 * * *"
    case "weekdays":
      return "0 9 * * 1-5"
    default:
      return null
  }
}

function detectReplyPlatform(url: string): DesktopCommunityPlatform | null {
  const lower = url.toLowerCase()
  if (lower.includes("youtube.com") || lower.includes("youtu.be")) return "youtube"
  if (lower.includes("x.com") || lower.includes("twitter.com")) return "x"
  return null
}

function detectLeadPlatformId(lead: DesktopLeadRecord): SocialPlatformId | null {
  const lower = `${lead.platform} ${lead.postUrl}`.toLowerCase()
  if (lower.includes("youtube") || lower.includes("youtu.be")) return "youtube"
  if (
    lower.includes("x.com") ||
    lower.includes("twitter") ||
    (lead.platform ?? "").toLowerCase() === "x"
  ) {
    return "x"
  }
  return null
}

function buildToneDraft(lead: DesktopLeadRecord, tone: ReplyTone): string {
  const base = (lead.commentDraft ?? "").trim()
  if (tone === "original" || !base) return base
  const sentences = base
    .split(/(?<=[.!?。！？])\s+/)
    .map((s) => s.trim())
    .filter(Boolean)
  if (tone === "concise") {
    const tight = sentences.slice(0, 2).join(" ")
    return tight.length <= 180 ? tight : `${tight.slice(0, 177).trimEnd()}...`
  }
  const core = sentences[0] ?? base
  if (/[\u4e00-\u9fff]/.test(base)) {
    return `很认同你对「${lead.productName}」的分享。${core} 欢迎一起交流实操细节！`
  }
  return `Really appreciate how clearly you framed ${lead.productName}. ${core} Happy to swap quick notes!`
}

function enrichPromptWithProfile(
  basePrompt: string,
  profile: DesktopCreatorProfile | null | undefined,
): string {
  const trimmed = basePrompt.trim()
  if (!profile) return trimmed
  const extra = [
    profile.niche ? `Channel niche: ${profile.niche}` : "",
    profile.targetAudience ? `Target audience: ${profile.targetAudience}` : "",
    profile.toneRules ? `Tone & brand rules: ${profile.toneRules}` : "",
    profile.ctaGoal ? `Ending CTA: ${profile.ctaGoal}` : "",
    profile.playbookMarkdown?.trim()
      ? `Playbook: ${profile.playbookMarkdown.trim().slice(0, 400)}`
      : "",
  ]
    .filter(Boolean)
    .join(" · ")
  if (!extra || trimmed.includes(profile.niche)) return trimmed
  return `${trimmed}\n\n[${profile.name}] ${extra}`
}

export function ScoutingInboxSection({
  ops,
  watchlist,
  viralItems,
  activeProfileId,
  activeProfile,
  onLeadsCountChange,
  onChanged,
}: ScoutingInboxSectionProps) {
  const { t, i18n } = useTranslation()
  const isZh = i18n.language.startsWith("zh")
  const navigate = useNavigate()
  const bridge = desktopBridge()
  const sidePanel = useOptionalStudioSidePanel()

  const [filter, setFilter] = useState<InboxFilter>("all")
  const [rightMode, setRightMode] = useState<RightMode>("inspector")
  const [selectedKey, setSelectedKey] = useState<string | null>(null)

  const [leads, setLeads] = useState<DesktopLeadRecord[]>([])
  const [automations, setAutomations] = useState<DesktopAutomation[]>([])
  const [templates, setTemplates] = useState<CompositionTemplateSummary[]>([])
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>("__none__")

  const [runningAll, setRunningAll] = useState(false)
  const [scanningTrackerId, setScanningTrackerId] = useState<string | null>(null)
  const [shootingKey, setShootingKey] = useState<string | null>(null)
  const [openingReplyId, setOpeningReplyId] = useState<string | null>(null)

  const [draftEdits, setDraftEdits] = useState<Record<string, string>>({})
  const [draftTones, setDraftTones] = useState<Record<string, ReplyTone>>({})
  const [promptEdits, setPromptEdits] = useState<Record<string, string>>({})

  // Add watchlist account modal
  const [accountModalOpen, setAccountModalOpen] = useState(false)
  const [watchUrlOpen, setWatchUrlOpen] = useState(false)
  const [savingAccount, setSavingAccount] = useState(false)
  const [accPlatform, setAccPlatform] = useState<SocialPlatformId>("youtube")
  const [accHandle, setAccHandle] = useState("")
  const [accDisplayName, setAccDisplayName] = useState("")
  const [accUrl, setAccUrl] = useState("")
  const [accFollowers, setAccFollowers] = useState("")
  const [accSchedule, setAccSchedule] = useState<SchedulePreset>("daily")

  // Comment log modal
  const [commentLead, setCommentLead] = useState<DesktopLeadRecord | null>(null)
  const [actualComment, setActualComment] = useState("")
  const [commentUrl, setCommentUrl] = useState("")
  const [commentNotes, setCommentNotes] = useState("")
  const [savingComment, setSavingComment] = useState(false)

  // Save intel item into Personal Library Markdown Document
  const [saveDocOpen, setSaveDocOpen] = useState(false)
  const [saveDocMode, setSaveDocMode] = useState<"new" | "append">("new")
  const [saveDocTitle, setSaveDocTitle] = useState("")
  const [saveDocContent, setSaveDocContent] = useState("")
  const [saveDocTags, setSaveDocTags] = useState<string[]>([])
  const [saveDocSourceUrl, setSaveDocSourceUrl] = useState<string | null>(null)
  const [saveTargetDocId, setSaveTargetDocId] = useState("")
  const [existingDocs, setExistingDocs] = useState<LibraryDocRecord[]>([])
  const [savingDoc, setSavingDoc] = useState(false)

  const openSaveToLibrary = useCallback(
    (payload: { title: string; content: string; tags: string[]; sourceUrl: string }) => {
      setSaveDocTitle(payload.title)
      setSaveDocContent(payload.content)
      setSaveDocTags(payload.tags)
      setSaveDocSourceUrl(payload.sourceUrl)
      setSaveDocMode("new")
      setSaveDocOpen(true)
      void listLibraryDocs().then((docs) => {
        setExistingDocs(docs)
        if (docs.length > 0 && !saveTargetDocId) {
          setSaveTargetDocId(docs[0]!.id)
        }
      })
    },
    [saveTargetDocId],
  )

  const handleConfirmSaveToLibrary = useCallback(async () => {
    if (saveDocMode === "append") {
      const target = existingDocs.find((d) => d.id === saveTargetDocId)
      if (!target) {
        toast.error(t("ops.v2.saveTargetDocPlaceholder"))
        return
      }
      setSavingDoc(true)
      try {
        const updated = await updateLibraryDoc(target.id, {
          content: saveDocContent,
          mode: "append",
        })
        toast.success(t("ops.v2.saveToLibrarySuccess", { title: updated.title }))
        setSaveDocOpen(false)
      } catch {
        // apiFetch reports error
      } finally {
        setSavingDoc(false)
      }
      return
    }

    const cleanTitle = saveDocTitle.trim()
    if (!cleanTitle) {
      toast.error(t("assetsPage.docs.titleRequired"))
      return
    }
    setSavingDoc(true)
    try {
      const created = await createLibraryDoc({
        title: cleanTitle,
        content: saveDocContent,
        tags: saveDocTags,
        doc_kind: "intel",
        source_url: saveDocSourceUrl,
      })
      toast.success(t("ops.v2.saveToLibrarySuccess", { title: created.title }))
      setSaveDocOpen(false)
    } catch {
      // apiFetch reports error
    } finally {
      setSavingDoc(false)
    }
  }, [
    existingDocs,
    saveDocContent,
    saveDocMode,
    saveDocSourceUrl,
    saveDocTags,
    saveDocTitle,
    saveTargetDocId,
    t,
  ])

  const refreshLocalSources = useCallback(async () => {
    const day = todayKey()
    try {
      const [leadList, sum, autoList] = await Promise.all([
        bridge?.leads ? bridge.leads.list(day) : Promise.resolve([]),
        bridge?.leads
          ? bridge.leads.summary(day).catch(() => null)
          : Promise.resolve<DesktopDaySummary | null>(null),
        bridge?.automations ? bridge.automations.list() : Promise.resolve([]),
      ])
      setLeads(leadList)
      setAutomations(autoList.filter((a) => a.kind === "leads"))
      if (sum) {
        onLeadsCountChange?.(sum.leads)
      }
    } catch {
      // ignore transient errors
    }
  }, [bridge, onLeadsCountChange])

  useEffect(() => {
    void refreshLocalSources()
    const off = bridge?.automations?.onRunEvent?.((ev) => {
      if (ev.type === "finished") {
        void refreshLocalSources()
        void onChanged()
      }
    })
    return () => {
      off?.()
    }
  }, [bridge, onChanged, refreshLocalSources])

  useEffect(() => {
    let active = true
    void fetchTemplates({ includePublic: true })
      .then((list) => {
        if (active) setTemplates(list)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [])

  const allFeedItems = useMemo<UnifiedFeedItem[]>(() => {
    const viralWrapped: UnifiedFeedItem[] = viralItems
      .filter((v) => v.status !== "dismissed")
      .map((v) => ({
        kind: "viral",
        id: `viral:${v.id}`,
        sortTs: v.updatedAt || v.createdAt,
        viral: v,
      }))
    const leadsWrapped: UnifiedFeedItem[] = leads
      .filter((l) => !l.skipped)
      .map((l) => ({
        kind: "lead",
        id: `lead:${l.id}`,
        sortTs: l.updatedAt || l.createdAt,
        lead: l,
      }))
    return [...viralWrapped, ...leadsWrapped].sort((a, b) =>
      b.sortTs.localeCompare(a.sortTs),
    )
  }, [leads, viralItems])

  const feedCounts = useMemo(() => {
    let viral = 0
    let lead = 0
    let filmed = 0
    for (const item of allFeedItems) {
      if (item.kind === "viral") {
        viral += 1
        if (item.viral.status === "filmed" || Boolean(item.viral.projectId)) filmed += 1
      } else {
        lead += 1
        if (item.lead.videoCreated || Boolean(item.lead.projectId)) filmed += 1
      }
    }
    return {
      all: allFeedItems.length,
      viral,
      leads: lead,
      filmed,
    }
  }, [allFeedItems])

  const filteredFeed = useMemo(() => {
    return allFeedItems.filter((item) => {
      if (filter === "viral") return item.kind === "viral"
      if (filter === "leads") return item.kind === "lead"
      if (filter === "filmed") {
        return item.kind === "viral"
          ? item.viral.status === "filmed" || Boolean(item.viral.projectId)
          : item.lead.videoCreated || Boolean(item.lead.projectId)
      }
      return true
    })
  }, [allFeedItems, filter])

  const selectedItem = useMemo(() => {
    if (filteredFeed.length === 0) return null
    if (selectedKey) {
      const exact = filteredFeed.find((i) => i.id === selectedKey)
      if (exact) return exact
    }
    return filteredFeed[0]!
  }, [filteredFeed, selectedKey])

  const scheduleOptions: SelectOption[] = useMemo(
    () => [
      { value: "daily", label: t("ops.v2.freqDaily") },
      { value: "every6h", label: t("ops.v2.freqEvery6h") },
      { value: "weekdays", label: t("ops.v2.freqWeekdays") },
      { value: "manual", label: t("ops.v2.freqManual") },
    ],
    [t],
  )

  const templateOptions: SelectOption[] = useMemo(
    () => [
      { value: "__none__", label: t("ops.v2.chooseTemplateNone") },
      ...templates.map((tpl) => ({
        value: tpl.id,
        label: `${isZh ? tpl.name_zh?.trim() || tpl.name : tpl.name} (${tpl.aspect})`,
      })),
    ],
    [isZh, t, templates],
  )

  const handleRunAllTrackers = async () => {
    setRunningAll(true)
    const lang: "zh" | "en" = isZh ? "zh" : "en"
    try {
      const enabledAutos = automations.filter((a) => a.enabled)
      const autoTargets = enabledAutos.length > 0 ? enabledAutos : automations.slice(0, 1)
      for (const task of autoTargets) {
        await bridge?.automations?.runNow(task.id).catch(() => {})
      }
      for (const acc of watchlist.filter((w) => w.enabled)) {
        await ops.scanWatchlistAccount(acc.id, { language: lang }).catch(() => {})
      }
      await refreshLocalSources()
      await onChanged()
      window.dispatchEvent(new Event("rookie:ops-changed"))
    } finally {
      setRunningAll(false)
    }
  }

  const handleScanWatchlist = async (account: DesktopWatchlistAccount) => {
    setScanningTrackerId(account.id)
    const platformLabel = t(`ops.platforms.${account.platform}`)
    const lang: "zh" | "en" = isZh ? "zh" : "en"
    try {
      const res = await ops.scanWatchlistAccount(account.id, { language: lang })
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
      window.dispatchEvent(new Event("rookie:ops-changed"))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setScanningTrackerId(null)
    }
  }

  const handleUpdateWatchlistSchedule = async (
    account: DesktopWatchlistAccount,
    preset: SchedulePreset,
  ) => {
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
        enabled: account.enabled,
        cronExpr: presetToCron(preset),
        nextRunAt: null,
      })
      await onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    }
  }

  const handleUpdateAutomationSchedule = async (
    task: DesktopAutomation,
    preset: SchedulePreset,
  ) => {
    if (!bridge?.automations) return
    try {
      const cronExpr = presetToCron(preset)
      await bridge.automations.upsert({
        id: task.id,
        name: task.name,
        kind: "leads",
        platform: task.platform,
        searchQuery: task.searchQuery,
        providerId: task.providerId,
        model: task.model,
        prompt: task.prompt,
        timeoutSec: task.timeoutSec,
        enabled: cronExpr !== null,
        cronExpr,
        catchUpOnWake: task.catchUpOnWake,
      })
      await refreshLocalSources()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    }
  }

  const handleSaveWatchlistAccount = async () => {
    if (!accHandle.trim() || !accUrl.trim()) {
      toast.error(t("ops.radar.accountRequired"))
      return
    }
    setSavingAccount(true)
    try {
      const followers = accFollowers.trim()
        ? Number(accFollowers.replace(/,/g, ""))
        : null
      await ops.upsertWatchlist({
        profileId: activeProfileId,
        platform: accPlatform,
        handle: accHandle.trim(),
        displayName: accDisplayName.trim() || accHandle.trim(),
        profileUrl: accUrl.trim(),
        followerCount:
          followers !== null && Number.isFinite(followers)
            ? Math.max(0, Math.round(followers))
            : null,
        enabled: true,
        cronExpr: presetToCron(accSchedule),
      })
      toast.success(t("ops.radar.accountSaved"))
      setAccountModalOpen(false)
      setAccHandle("")
      setAccDisplayName("")
      setAccUrl("")
      setAccFollowers("")
      await onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setSavingAccount(false)
    }
  }

  const handleShootViral = async (item: DesktopViralItem) => {
    if (item.projectId) {
      void navigate({ to: "/projects/$id", params: { id: item.projectId } })
      return
    }
    const rawPrompt =
      promptEdits[`viral:${item.id}`] ??
      enrichPromptWithProfile(item.composerPrompt, activeProfile)
    const chosenTpl =
      selectedTemplateId !== "__none__"
        ? templates.find((tpl) => tpl.id === selectedTemplateId) ?? null
        : null

    if (chosenTpl) {
      if (ops.patchViralItem) {
        await ops.patchViralItem(item.id, { status: "filmed" })
      } else {
        await ops.updateViralItemStatus(item.id, "filmed")
      }
      await onChanged()
      void navigate({
        to: "/home",
        state: {
          prefillTemplate: templateToDemo(chosenTpl),
          prefillPrompt: rawPrompt,
        } as never,
      })
      return
    }

    setShootingKey(`viral:${item.id}`)
    try {
      const res = await apiFetch("/api/v1/projects", {
        method: "POST",
        body: JSON.stringify({ title: item.title.slice(0, 80) || item.authorHandle }),
      })
      if (!res.ok) throw new Error(t("ops.radar.projectCreateFailed"))
      const created = (await res.json()) as { id: string }
      if (ops.patchViralItem) {
        await ops.patchViralItem(item.id, { status: "filmed", projectId: created.id })
      } else {
        await ops.updateViralItemStatus(item.id, "filmed")
      }
      toast.success(t("ops.radar.projectCreated"))
      await onChanged()
      void navigate({
        to: "/projects/$id",
        params: { id: created.id },
        state: { prefillPrompt: rawPrompt } as never,
      })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("ops.radar.projectCreateFailed"))
    } finally {
      setShootingKey(null)
    }
  }

  const handleShootLead = async (lead: DesktopLeadRecord) => {
    if (lead.projectId) {
      void navigate({ to: "/projects/$id", params: { id: lead.projectId } })
      return
    }
    const basePrompt = [
      lead.composerPrompt.trim(),
      lead.websiteUrl && !lead.composerPrompt.includes(lead.websiteUrl)
        ? `Website: ${lead.websiteUrl}`
        : "",
    ]
      .filter(Boolean)
      .join("\n\n")
    const prefillPrompt = enrichPromptWithProfile(basePrompt, activeProfile)
    const chosenTpl =
      selectedTemplateId !== "__none__"
        ? templates.find((tpl) => tpl.id === selectedTemplateId) ?? null
        : null

    if (chosenTpl) {
      await bridge?.leads?.update(lead.id, { videoCreated: true, skipped: false })
      await refreshLocalSources()
      void navigate({
        to: "/home",
        state: {
          prefillTemplate: templateToDemo(chosenTpl),
          prefillPrompt,
        } as never,
      })
      return
    }

    setShootingKey(`lead:${lead.id}`)
    try {
      const res = await apiFetch("/api/v1/projects", {
        method: "POST",
        body: JSON.stringify({ title: `${lead.productName} Promo` }),
      })
      if (!res.ok) throw new Error(t("automations.lead.projectCreateFailed"))
      const created = (await res.json()) as { id: string }
      await bridge?.leads?.update(lead.id, {
        projectId: created.id,
        videoCreated: true,
        skipped: false,
      })
      await refreshLocalSources()
      toast.success(t("automations.lead.projectCreated"))
      void navigate({
        to: "/projects/$id",
        params: { id: created.id },
        state: { prefillPrompt } as never,
      })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("automations.lead.projectCreateFailed"))
    } finally {
      setShootingKey(null)
    }
  }

  const handleOpenLeadReply = async (lead: DesktopLeadRecord, draftText: string) => {
    const replyPlatform = detectReplyPlatform(lead.postUrl)
    if (replyPlatform && bridge?.browser) {
      setOpeningReplyId(lead.id)
      try {
        const res = await bridge.browser.openReply({
          platform: replyPlatform,
          url: lead.postUrl,
          commentDraft: draftText,
        })
        if (res.via === "extension") {
          toast.success(t("ops.leads.replyOpenedExtension"))
        } else if (res.via === "external") {
          toast.success(t("ops.leads.replyOpenedExternal"))
        } else {
          toast.success(t("ops.leads.replyOpenedBuiltin"))
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
      } finally {
        setOpeningReplyId(null)
      }
      return
    }
    try {
      await navigator.clipboard.writeText(draftText)
      toast.success(t("ops.leads.copiedDraft"))
    } catch {
      // ignore
    }
    window.open(lead.postUrl, "_blank", "noopener,noreferrer")
  }

  const handleSaveCommentLog = async () => {
    if (!commentLead || !bridge?.leads) return
    setSavingComment(true)
    try {
      await bridge.leads.update(commentLead.id, {
        commented: true,
        skipped: false,
        actualComment: actualComment.trim() || null,
        commentUrl: commentUrl.trim() || null,
        notes: commentNotes.trim() || null,
      })
      setCommentLead(null)
      await refreshLocalSources()
      window.dispatchEvent(new Event("rookie:ops-changed"))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setSavingComment(false)
    }
  }

  const trackerCount = automations.length + watchlist.length
  const sidePanelTitle =
    rightMode === "trackers"
      ? t("ops.v2.manageTrackers", { count: trackerCount })
      : selectedItem?.kind === "viral"
        ? t("ops.radar.inspectorTitle")
        : t("ops.leads.replyWorkbenchTitle")

  const sidePanelActions =
    rightMode === "trackers" ? (
      <Button variant="ghost" size="sm" onClick={() => setRightMode("inspector")}>
        {t("ops.v2.backToInbox")}
      </Button>
    ) : null

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
      {/* Center Unified Inbox — Flat AffectUI mail-inbox Single-Line Rows (Zero Cards) */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-subtle px-5 py-2">
          <SegmentedControl<InboxFilter>
            size="sm"
            variant="buttons"
            value={filter}
            onChange={setFilter}
            options={[
              {
                value: "all",
                label: t("ops.v2.filterAll"),
                count: feedCounts.all > 0 ? feedCounts.all : undefined,
              },
              {
                value: "viral",
                label: t("ops.v2.filterViralFeed", { count: feedCounts.viral }).replace(/\s*\([^)]*\)\s*$/, ""),
                count: feedCounts.viral > 0 ? feedCounts.viral : undefined,
              },
              {
                value: "leads",
                label: t("ops.v2.filterLeadsFeed", { count: feedCounts.leads }).replace(/\s*\([^)]*\)\s*$/, ""),
                count: feedCounts.leads > 0 ? feedCounts.leads : undefined,
              },
              {
                value: "filmed",
                label: t("ops.v2.filterFilmedFeed", { count: feedCounts.filmed }).replace(/\s*\([^)]*\)\s*$/, ""),
                count: feedCounts.filmed > 0 ? feedCounts.filmed : undefined,
              },
            ]}
          />

          <div className="flex items-center gap-1.5">
            <Button
              variant="secondary"
              size="sm"
              icon={<Sparkles className="size-3.5" />}
              onClick={() => setWatchUrlOpen(true)}
            >
              {t("assetsPage.watchUrl.button")}
            </Button>
            <Button
              variant={rightMode === "trackers" ? "secondary" : "ghost"}
              size="sm"
              icon={<Settings className="size-3.5" />}
              onClick={() => {
                setRightMode((m) => (m === "trackers" ? "inspector" : "trackers"))
                sidePanel?.setIsOpen(true)
              }}
            >
              {t("ops.v2.manageTrackers", { count: trackerCount })}
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={runningAll}
              icon={<Scan className="size-3.5" />}
              onClick={() => void handleRunAllTrackers()}
            >
              {runningAll ? t("ops.v2.runningTrackers") : t("ops.v2.runAllTrackers")}
            </Button>
          </div>
        </div>

        {filteredFeed.length === 0 ? (
          <EmptyState
            bare
            tall
            icon={<Zap className="size-6" />}
            title={t("ops.radar.feedEmptyTitle")}
            text={t("ops.radar.feedEmptyText")}
            action={
              <Button
                variant="secondary"
                size="sm"
                icon={<Plus className="size-3.5" />}
                onClick={() => {
                  setRightMode("trackers")
                  sidePanel?.setIsOpen(true)
                }}
              >
                {t("ops.v2.manageTrackers", { count: trackerCount })}
              </Button>
            }
          />
        ) : (
          <div className="flex flex-1 flex-col overflow-y-auto px-3 py-1.5">
            {filteredFeed.map((item) => {
              const isSelected = rightMode === "inspector" && selectedItem?.id === item.id
              if (item.kind === "viral") {
                const v = item.viral
                return (
                  <div
                    key={item.id}
                    role="button"
                    tabIndex={0}
                    aria-pressed={isSelected}
                    onClick={() => {
                      setSelectedKey(item.id)
                      setRightMode("inspector")
                      sidePanel?.setIsOpen(true)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault()
                        setSelectedKey(item.id)
                        setRightMode("inspector")
                        sidePanel?.setIsOpen(true)
                      }
                    }}
                    className={cn(
                      "flex min-h-11 cursor-pointer items-center gap-3 rounded-md border-b border-subtle px-3 py-2 text-left transition-colors last:border-b-0 focus-visible:outline-2 focus-visible:-outline-offset-2",
                      isSelected ? "bg-muted" : "hover:bg-accent",
                    )}
                  >
                    <div className="flex w-40 shrink-0 items-center gap-2.5">
                      <PlatformTile platform={v.platform} />
                      <span className="truncate text-xs font-medium text-foreground">
                        {v.authorName || v.authorHandle}
                      </span>
                    </div>

                    <div className="flex min-w-0 flex-1 items-baseline gap-2 overflow-hidden">
                      <span className="truncate text-xs font-medium text-foreground">
                        {v.title}
                      </span>
                      {v.hookBreakdown?.openingHook ? (
                        <span className="hidden truncate text-xs text-muted-foreground sm:inline">
                          {v.hookBreakdown.openingHook}
                        </span>
                      ) : null}
                    </div>

                    <div className="flex shrink-0 items-center gap-2.5 text-xs tabular-nums">
                      <span className="hidden font-mono text-muted-foreground sm:inline">
                        {formatCompactMetric(v.views)}
                      </span>
                      {typeof v.velocityScore === "number" && v.velocityScore > 0 ? (
                        <span
                          className={cn(
                            "font-mono",
                            v.velocityScore >= 3
                              ? "font-medium text-warning"
                              : "text-muted-foreground",
                          )}
                        >
                          {t("ops.radar.velocityBadge", { score: v.velocityScore })}
                        </span>
                      ) : null}
                      {v.status === "filmed" || v.projectId ? (
                        <Badge tone="success" dot>
                          {t("ops.radar.status.filmed")}
                        </Badge>
                      ) : null}
                    </div>
                  </div>
                )
              }

              const l = item.lead
              const platId = detectLeadPlatformId(l)
              return (
                <div
                  key={item.id}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSelected}
                  onClick={() => {
                    setSelectedKey(item.id)
                    setRightMode("inspector")
                    sidePanel?.setIsOpen(true)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault()
                      setSelectedKey(item.id)
                      setRightMode("inspector")
                      sidePanel?.setIsOpen(true)
                    }
                  }}
                  className={cn(
                    "flex min-h-11 cursor-pointer items-center gap-3 rounded-md border-b border-subtle px-3 py-2 text-left transition-colors last:border-b-0 focus-visible:outline-2 focus-visible:-outline-offset-2",
                    isSelected ? "bg-muted" : "hover:bg-accent",
                  )}
                >
                  <div className="flex w-40 shrink-0 items-center gap-2.5">
                    {platId ? (
                      <PlatformTile platform={platId} />
                    ) : (
                      <div className="grid size-6 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
                        <Globe className="size-3.5" />
                      </div>
                    )}
                    <span className="truncate text-xs font-medium text-foreground">
                      {l.productName}
                    </span>
                  </div>

                  <div className="flex min-w-0 flex-1 items-baseline gap-2 overflow-hidden">
                    <span className="truncate text-xs text-foreground">
                      {l.visualAngle || l.commentDraft}
                    </span>
                    {l.visualAngle && l.commentDraft ? (
                      <span className="hidden truncate text-xs text-muted-foreground sm:inline">
                        {l.commentDraft}
                      </span>
                    ) : null}
                  </div>

                  <div className="flex shrink-0 items-center gap-2 text-xs">
                    {l.commented ? (
                      <Badge tone="success" dot>
                        {t("automations.lead.statusCommented")}
                      </Badge>
                    ) : (
                      <span className="text-muted-foreground">{l.platform || "Web"}</span>
                    )}
                    {l.videoCreated || l.projectId ? (
                      <Badge tone="success" dot>
                        {t("automations.lead.statusVideo")}
                      </Badge>
                    ) : null}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Right Single-Header Panel — Flat AffectUI MailPanel & AgentSchedules Rows */}
      <StudioSidePanelPortal
        title={sidePanelTitle}
        actions={sidePanelActions}
        fallbackClassName="lg:w-[420px] xl:w-[450px]"
      >
        {rightMode === "trackers" ? (
          <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-5 py-4">
            {/* 1. Benchmark Creator Accounts — Flat Schedule Rows (AffectUI .ui-ags-rows, Zero Cards) */}
            <section className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-medium text-muted-foreground">
                  {t("ops.v2.watchlistTrackersTitle")}
                </h3>
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<Plus className="size-3.5" />}
                  onClick={() => setAccountModalOpen(true)}
                >
                  {t("ops.radar.addAccount")}
                </Button>
              </div>

              {watchlist.length === 0 ? (
                <p className="py-2 text-xs text-muted-foreground">
                  {t("ops.radar.watchlistEmptyText")}
                </p>
              ) : (
                <ul className="m-0 flex list-none flex-col divide-y divide-border-subtle p-0">
                  {watchlist.map((acc) => (
                    <li
                      key={acc.id}
                      className="flex flex-col gap-2 py-2.5 first:pt-1 last:pb-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <PlatformTile platform={acc.platform} />
                          <span className="truncate text-xs font-medium text-foreground">
                            {acc.displayName || acc.handle}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            loading={scanningTrackerId === acc.id}
                            onClick={() => void handleScanWatchlist(acc)}
                          >
                            {t("ops.radar.scanNow")}
                          </Button>
                          <Switch
                            size="sm"
                            checked={acc.enabled}
                            onChange={() =>
                              void ops
                                .upsertWatchlist({
                                  id: acc.id,
                                  profileId: acc.profileId,
                                  platform: acc.platform,
                                  handle: acc.handle,
                                  displayName: acc.displayName,
                                  profileUrl: acc.profileUrl,
                                  followerCount: acc.followerCount,
                                  category: acc.category,
                                  enabled: !acc.enabled,
                                  cronExpr: acc.cronExpr,
                                })
                                .then(() => onChanged())
                            }
                          />
                          <IconButton
                            variant="ghost"
                            size="sm"
                            icon={<Trash2 className="size-3.5" />}
                            label={t("common.delete")}
                            onClick={() =>
                              void ops.removeWatchlist(acc.id).then(() => onChanged())
                            }
                          />
                        </div>
                      </div>

                      <div className="w-40 pl-8">
                        <Select
                          size="sm"
                          aria-label={t("ops.v2.trackerScheduleLabel")}
                          options={scheduleOptions}
                          value={cronToPreset(acc.cronExpr)}
                          onChange={(val) =>
                            void handleUpdateWatchlistSchedule(acc, val as SchedulePreset)
                          }
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* 2. Keyword & Community Scouts — Flat Schedule Rows (Zero Cards) */}
            {automations.length > 0 ? (
              <section className="flex flex-col gap-2 border-t border-subtle pt-4">
                <h3 className="text-xs font-medium text-muted-foreground">
                  {t("ops.v2.keywordTrackersTitle")}
                </h3>
                <ul className="m-0 flex list-none flex-col divide-y divide-border-subtle p-0">
                  {automations.map((task) => (
                    <li
                      key={task.id}
                      className="flex flex-col gap-2 py-2.5 first:pt-1 last:pb-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-medium text-foreground">
                          {task.name}
                        </span>
                        <div className="flex items-center gap-1">
                          <div className="w-36">
                            <Select
                              size="sm"
                              aria-label={t("ops.v2.trackerScheduleLabel")}
                              options={scheduleOptions}
                              value={task.enabled ? cronToPreset(task.cronExpr) : "manual"}
                              onChange={(val) =>
                                void handleUpdateAutomationSchedule(
                                  task,
                                  val as SchedulePreset,
                                )
                              }
                            />
                          </div>
                          <IconButton
                            variant="ghost"
                            size="sm"
                            icon={<Play className="size-3.5" />}
                            label={t("automations.actions.runNow")}
                            onClick={() =>
                              void bridge?.automations
                                ?.runNow(task.id)
                                .then(() =>
                                  toast.success(
                                    t("ops.leads.scoutStarted", { name: task.name }),
                                  ),
                                )
                            }
                          />
                        </div>
                      </div>
                      {task.searchQuery ? (
                        <TextField
                          size="sm"
                          value={task.searchQuery}
                          onChange={(e) => {
                            const q = e.target.value
                            setAutomations((prev) =>
                              prev.map((a) =>
                                a.id === task.id ? { ...a, searchQuery: q } : a,
                              ),
                            )
                          }}
                          onBlur={() =>
                            void bridge?.automations?.upsert({
                              id: task.id,
                              name: task.name,
                              kind: "leads",
                              platform: task.platform,
                              searchQuery: task.searchQuery,
                              providerId: task.providerId,
                              model: task.model,
                              prompt: task.prompt,
                              timeoutSec: task.timeoutSec,
                              enabled: task.enabled,
                              cronExpr: task.cronExpr,
                              catchUpOnWake: task.catchUpOnWake,
                            })
                          }
                        />
                      ) : null}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </div>
        ) : !selectedItem ? (
          <EmptyState
            bare
            tall
            icon={<Zap className="size-5" />}
            title={t("ops.radar.inspectorTitle")}
            text={t("ops.radar.selectItemHint")}
          />
        ) : selectedItem.kind === "viral" ? (
          <>
            <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-muted-foreground">
                    {selectedItem.viral.authorName || selectedItem.viral.authorHandle}
                  </span>
                  <a
                    href={selectedItem.viral.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline"
                  >
                    <ExternalLink className="size-3" />
                    <span>{t("ops.radar.openSource")}</span>
                  </a>
                </div>
                <h3 className="text-sm font-medium text-foreground">
                  {selectedItem.viral.title}
                </h3>
              </div>

              {/* Flat 2px Left-Line Hook Breakdown (AffectUI .ui-ags-prompt — Zero Boxed Card) */}
              {selectedItem.viral.hookBreakdown ? (
                <div className="flex flex-col gap-2 border-l-2 border-subtle pl-3.5 text-xs">
                  <div>
                    <span className="font-medium text-foreground">
                      {t("ops.radar.openingHook")}:{" "}
                    </span>
                    <span className="text-muted-foreground">
                      {selectedItem.viral.hookBreakdown.openingHook}
                    </span>
                  </div>
                  <div>
                    <span className="font-medium text-foreground">
                      {t("ops.radar.pacingStructure")}:{" "}
                    </span>
                    <span className="text-muted-foreground">
                      {selectedItem.viral.hookBreakdown.pacingStructure}
                    </span>
                  </div>
                  {selectedItem.viral.hookBreakdown.takeaway ? (
                    <div>
                      <span className="font-medium text-foreground">
                        {t("ops.radar.takeaway")}:{" "}
                      </span>
                      <span className="text-muted-foreground">
                        {selectedItem.viral.hookBreakdown.takeaway}
                      </span>
                    </div>
                  ) : null}
                </div>
              ) : null}

              <Select
                label={t("ops.v2.chooseTemplateLabel")}
                options={templateOptions}
                value={selectedTemplateId}
                onChange={setSelectedTemplateId}
              />

              <TextArea
                label={t("ops.leads.videoPitch")}
                minRows={4}
                maxRows={8}
                value={
                  promptEdits[selectedItem.id] ??
                  enrichPromptWithProfile(
                    selectedItem.viral.composerPrompt,
                    activeProfile,
                  )
                }
                onChange={(e) =>
                  setPromptEdits((prev) => ({
                    ...prev,
                    [selectedItem.id]: e.target.value,
                  }))
                }
              />
            </div>

            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-subtle px-5 py-3">
              <Button
                variant="secondary"
                size="sm"
                icon={<FileText className="size-3.5" />}
                onClick={() => openSaveToLibrary(formatViralToMarkdown(selectedItem.viral))}
              >
                {t("ops.v2.saveToLibrary")}
              </Button>
              <Button
                variant="primary"
                size="sm"
                loading={shootingKey === selectedItem.id}
                icon={<Clapperboard className="size-3.5" />}
                onClick={() => void handleShootViral(selectedItem.viral)}
              >
                {selectedItem.viral.projectId
                  ? t("ops.radar.openProject")
                  : t("ops.radar.shootNow")}
              </Button>
            </div>
          </>
        ) : (
          <>
            <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>{selectedItem.lead.platform || "Web"}</span>
                  <a
                    href={selectedItem.lead.postUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 hover:text-foreground hover:underline"
                  >
                    <ExternalLink className="size-3" />
                    <span>{t("automations.actions.openPost")}</span>
                  </a>
                </div>
                <h3 className="text-sm font-medium text-foreground">
                  {selectedItem.lead.productName}
                </h3>
                {selectedItem.lead.visualAngle ? (
                  <p className="border-l-2 border-subtle pl-3 text-xs text-muted-foreground">
                    {selectedItem.lead.visualAngle}
                  </p>
                ) : null}
              </div>

              <div className="flex flex-col gap-2.5 border-t border-subtle pt-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-muted-foreground">
                    {t("ops.leads.replyDraftLabel")}
                  </span>
                  <SegmentedControl<ReplyTone>
                    size="sm"
                    variant="buttons"
                    value={draftTones[selectedItem.lead.id] ?? "original"}
                    onChange={(tone) => {
                      setDraftTones((prev) => ({
                        ...prev,
                        [selectedItem.lead.id]: tone,
                      }))
                      setDraftEdits((prev) => ({
                        ...prev,
                        [selectedItem.lead.id]: buildToneDraft(selectedItem.lead, tone),
                      }))
                    }}
                    options={[
                      { value: "original", label: t("ops.leads.toneOriginal") },
                      { value: "concise", label: t("ops.leads.toneConcise") },
                      { value: "warm", label: t("ops.leads.toneWarm") },
                    ]}
                  />
                </div>
                <TextArea
                  minRows={3}
                  maxRows={6}
                  value={
                    draftEdits[selectedItem.lead.id] ?? selectedItem.lead.commentDraft
                  }
                  onChange={(e) =>
                    setDraftEdits((prev) => ({
                      ...prev,
                      [selectedItem.lead.id]: e.target.value,
                    }))
                  }
                />
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    variant="primary"
                    size="sm"
                    loading={openingReplyId === selectedItem.lead.id}
                    onClick={() =>
                      void handleOpenLeadReply(
                        selectedItem.lead,
                        draftEdits[selectedItem.lead.id] ??
                          selectedItem.lead.commentDraft,
                      )
                    }
                  >
                    {t("ops.leads.openAndPrefill")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<Copy className="size-3.5" />}
                    onClick={() => {
                      const txt =
                        draftEdits[selectedItem.lead.id] ??
                        selectedItem.lead.commentDraft
                      void navigator.clipboard
                        .writeText(txt)
                        .then(() => toast.success(t("ops.leads.copiedDraft")))
                    }}
                  >
                    {t("ops.leads.copyDraft")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<Check className="size-3.5" />}
                    onClick={() => {
                      const txt =
                        draftEdits[selectedItem.lead.id] ??
                        selectedItem.lead.commentDraft
                      setCommentLead(selectedItem.lead)
                      setActualComment(selectedItem.lead.actualComment ?? txt)
                      setCommentUrl(selectedItem.lead.commentUrl ?? "")
                      setCommentNotes(selectedItem.lead.notes ?? "")
                    }}
                  >
                    {t("automations.actions.markCommented")}
                  </Button>
                </div>
              </div>

              <div className="flex flex-col gap-3 border-t border-subtle pt-4">
                <Select
                  label={t("ops.v2.chooseTemplateLabel")}
                  options={templateOptions}
                  value={selectedTemplateId}
                  onChange={setSelectedTemplateId}
                />
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<FileText className="size-3.5" />}
                    onClick={() => openSaveToLibrary(formatLeadToMarkdown(selectedItem.lead))}
                  >
                    {t("ops.v2.saveToLibrary")}
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    loading={shootingKey === selectedItem.id}
                    icon={<Clapperboard className="size-3.5" />}
                    onClick={() => void handleShootLead(selectedItem.lead)}
                  >
                    {selectedItem.lead.projectId
                      ? t("automations.actions.openProject")
                      : t("automations.actions.startVideo")}
                  </Button>
                </div>
              </div>
            </div>
          </>
        )}
      </StudioSidePanelPortal>

      {/* Save Scouted Intel to Personal Library Doc Modal */}
      <Dialog
        open={saveDocOpen}
        onOpenChange={setSaveDocOpen}
        width={760}
        title={t("ops.v2.saveToLibraryTitle")}
        description={t("ops.v2.saveToLibraryDesc")}
        closeLabel={t("common.close")}
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button variant="secondary" size="sm" onClick={() => setSaveDocOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={savingDoc}
              icon={<Save className="size-3.5" />}
              onClick={() => void handleConfirmSaveToLibrary()}
            >
              {t("ops.v2.saveToLibraryAction")}
            </Button>
          </div>
        }
      >
        <div className="flex flex-col gap-3.5">
          <SegmentedControl<"new" | "append">
            size="sm"
            variant="buttons"
            value={saveDocMode}
            onChange={setSaveDocMode}
            options={[
              { value: "new", label: t("ops.v2.saveModeNew") },
              { value: "append", label: t("ops.v2.saveModeAppend") },
            ]}
          />

          {saveDocMode === "new" ? (
            <TextField
              label={t("assetsPage.docs.titleLabel")}
              value={saveDocTitle}
              onChange={(e) => setSaveDocTitle(e.target.value)}
            />
          ) : existingDocs.length > 0 ? (
            <Select
              label={t("ops.v2.saveTargetDocLabel")}
              placeholder={t("ops.v2.saveTargetDocPlaceholder")}
              value={saveTargetDocId}
              options={existingDocs.map((d) => ({ value: d.id, label: d.title }))}
              onChange={setSaveTargetDocId}
            />
          ) : (
            <p className="text-xs text-muted-foreground">{t("ops.v2.saveNoDocsHint")}</p>
          )}

          <MarkdownDocEditor
            compact
            defaultMode="split"
            minRows={8}
            maxHeightClassName="max-h-[300px]"
            value={saveDocContent}
            onChange={setSaveDocContent}
            onSaveShortcut={() => void handleConfirmSaveToLibrary()}
          />
        </div>
      </Dialog>

      {/* Add Watchlist Account Modal */}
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
              onClick={() => void handleSaveWatchlistAccount()}
            >
              {t("common.save")}
            </Button>
          </div>
        }
      >
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-3">
            <Select
              label={t("ops.radar.platformLabel")}
              options={SCOUTABLE_PLATFORMS.map((p) => ({
                value: p.id,
                label: t(`ops.platforms.${p.id}`),
              }))}
              value={accPlatform}
              onChange={(v) => setAccPlatform(v as SocialPlatformId)}
            />
            <Select
              label={t("ops.v2.trackerScheduleLabel")}
              options={scheduleOptions}
              value={accSchedule}
              onChange={(v) => setAccSchedule(v as SchedulePreset)}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <TextField
              label={t("ops.radar.handleLabel")}
              placeholder={t("ops.radar.handlePlaceholder")}
              value={accHandle}
              onChange={(e) => setAccHandle(e.target.value)}
            />
            <TextField
              label={t("ops.radar.displayNameLabel")}
              placeholder={t("ops.radar.displayNamePlaceholder")}
              value={accDisplayName}
              onChange={(e) => setAccDisplayName(e.target.value)}
            />
          </div>
          <TextField
            label={t("ops.radar.profileUrlLabel")}
            placeholder={t("ops.radar.profileUrlPlaceholder")}
            value={accUrl}
            onChange={(e) => setAccUrl(e.target.value)}
          />
          <TextField
            label={t("ops.radar.followersLabel")}
            placeholder={t("ops.radar.followersPlaceholder")}
            value={accFollowers}
            onChange={(e) => setAccFollowers(e.target.value)}
          />
        </div>
      </Dialog>

      {/* Log Posted Comment Modal */}
      <Dialog
        open={Boolean(commentLead)}
        onOpenChange={(open) => {
          if (!open) setCommentLead(null)
        }}
        size="md"
        title={t("automations.lead.commentDialogTitle")}
        closeLabel={t("common.close")}
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button variant="secondary" size="sm" onClick={() => setCommentLead(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={savingComment}
              onClick={() => void handleSaveCommentLog()}
            >
              {t("common.save")}
            </Button>
          </div>
        }
      >
        <div className="flex flex-col gap-3">
          <TextArea
            label={t("automations.lead.actualCommentLabel")}
            placeholder={t("automations.lead.actualCommentPlaceholder")}
            minRows={3}
            maxRows={6}
            value={actualComment}
            onChange={(e) => setActualComment(e.target.value)}
          />
          <TextField
            label={t("automations.lead.commentUrlLabel")}
            placeholder={t("automations.lead.commentUrlPlaceholder")}
            value={commentUrl}
            onChange={(e) => setCommentUrl(e.target.value)}
          />
          <TextField
            label={t("automations.lead.notesLabel")}
            placeholder={t("automations.lead.notesPlaceholder")}
            value={commentNotes}
            onChange={(e) => setCommentNotes(e.target.value)}
          />
        </div>
      </Dialog>

      {watchUrlOpen ? (
        <WatchUrlModal
          open={watchUrlOpen}
          onClose={() => setWatchUrlOpen(false)}
          onSaved={() => void onChanged()}
        />
      ) : null}
    </div>
  )
}
