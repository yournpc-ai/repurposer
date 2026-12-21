import { useCallback, useEffect, useMemo, useState } from "react"
import { createFileRoute, useNavigate } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { useStudioHeader } from "@/components/StudioHeaderContext"
import { ExtensionInstallDisclosure } from "@/components/automations/ExtensionInstallDisclosure"
import { ModelBrandIcon } from "@/components/composer/ModelBrandIcons"
import { Badge } from "@/components/ui/badge-clean"
import { Button } from "@/components/ui/button-clean"
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card-clean"
import { Dialog } from "@/components/ui/dialog-clean"
import { EmptyState } from "@/components/ui/empty-state-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Clock,
  Copy,
  ExternalLink,
  FolderOpen,
  Globe,
  History,
  LogIn,
  LogOut,
  Pencil,
  Play,
  Plus,
  Square,
  Trash2,
  X,
} from "@/components/ui/icons"
import { SegmentedControl } from "@/components/ui/segmented-control-clean"
import { Select, type SelectOption } from "@/components/ui/select-clean"
import { Switch } from "@/components/ui/switch-clean"
import { TextArea } from "@/components/ui/text-area-clean"
import { TextField } from "@/components/ui/text-field-clean"
import { apiFetch } from "@/lib/api"
import { useComposerModels } from "@/lib/composerModels"
import {
  desktopBridge,
  useDesktopShell,
  type DesktopAutomation,
  type DesktopAutomationInput,
  type DesktopAutomationPlatform,
  type DesktopAutomationRun,
  type DesktopCommunityBrowserStatus,
  type DesktopCommunityPlatform,
  type DesktopDaySummary,
  type DesktopLeadRecord,
  type DesktopTaskKind,
} from "@/lib/desktop"
import { cn } from "@/lib/utils"

export const Route = createFileRoute("/_app/automations")({
  component: AutomationsPage,
})

const BUILTIN_IDS = new Set([
  "builtin-youtube-scout",
  "builtin-x-scout",
  "builtin-daily-leads",
])
const BUILTIN_PRIMARY_ID = "builtin-youtube-scout"
const COMPOSER_DEFAULT_SENTINEL = "__composer_default__"

type ActiveTab = "leads" | "tasks"
type LeadFilter = "all" | "pending" | "videos" | "commented" | "skipped"
type ScheduleFrequency = "daily" | "weekdays" | "weekly" | "interval" | "manual"

interface ParsedSchedule {
  frequency: ScheduleFrequency
  hour: number
  minute: number
  weekday: number // 0=Sun..6=Sat
  intervalHours: number
}

function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, "0")
}

function parseCronToSchedule(cronExpr: string | null): ParsedSchedule {
  const fallback: ParsedSchedule = {
    frequency: "daily",
    hour: 9,
    minute: 0,
    weekday: 1,
    intervalHours: 6,
  }
  if (!cronExpr) return { ...fallback, frequency: "manual" }
  const parts = cronExpr.trim().split(/\s+/)
  if (parts.length !== 5) return fallback
  const [minStr, hourStr, dom, mon, dow] = parts
  const minute = /^\d+$/.test(minStr!) ? Math.min(59, Math.max(0, Number(minStr))) : 0

  const intervalMatch = /^\*\/(\d+)$/.exec(hourStr!)
  if (intervalMatch && dom === "*" && mon === "*" && dow === "*") {
    const step = Number(intervalMatch[1])
    if ([2, 4, 6, 8, 12].includes(step)) {
      return { ...fallback, frequency: "interval", minute, intervalHours: step }
    }
  }

  const hour = /^\d+$/.test(hourStr!) ? Math.min(23, Math.max(0, Number(hourStr))) : 9
  if (dom === "*" && mon === "*" && dow === "1-5") {
    return { ...fallback, frequency: "weekdays", hour, minute }
  }
  if (dom === "*" && mon === "*" && /^[0-7]$/.test(dow!)) {
    const wd = Number(dow) === 7 ? 0 : Number(dow)
    return { ...fallback, frequency: "weekly", hour, minute, weekday: wd }
  }
  if (dom === "*" && mon === "*" && dow === "*") {
    return { ...fallback, frequency: "daily", hour, minute }
  }
  return fallback
}

function buildCronFromSchedule(s: ParsedSchedule): string | null {
  if (s.frequency === "manual") return null
  if (s.frequency === "interval") return `0 */${s.intervalHours} * * *`
  if (s.frequency === "weekdays") return `${s.minute} ${s.hour} * * 1-5`
  if (s.frequency === "weekly") return `${s.minute} ${s.hour} * * ${s.weekday}`
  return `${s.minute} ${s.hour} * * *`
}

function formatHumanSchedule(
  cronExpr: string | null,
  t: (key: string, opts?: Record<string, unknown>) => string,
): string {
  if (!cronExpr) return t("automations.task.manualOnly")
  const s = parseCronToSchedule(cronExpr)
  const time = `${pad2(s.hour)}:${pad2(s.minute)}`
  if (s.frequency === "interval") {
    return t("automations.task.humanInterval", { hours: s.intervalHours })
  }
  if (s.frequency === "weekdays") {
    return t("automations.task.humanWeekdays", { time })
  }
  if (s.frequency === "weekly") {
    return t("automations.task.humanWeekly", {
      day: t(`automations.task.weekdays.${s.weekday}`),
      time,
    })
  }
  return t("automations.task.humanDaily", { time })
}

function formatLocalDay(date = new Date()): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, "0")
  const d = String(date.getDate()).padStart(2, "0")
  return `${y}-${m}-${d}`
}

function shiftDay(day: string, delta: number): string {
  const [y, m, d] = day.split("-").map(Number)
  const dt = new Date(y!, (m! || 1) - 1, (d! || 1) + delta)
  return formatLocalDay(dt)
}

function formatShortTime(iso: string | null): string {
  if (!iso) return ""
  const dt = new Date(iso)
  if (Number.isNaN(dt.getTime())) return ""
  return dt.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })
}

function shortModelLabel(model: string | null, fallbackLabel: string): string {
  if (!model) return fallbackLabel
  if (model.startsWith("cli:agy:")) return `agy · ${model.slice("cli:agy:".length)}`
  if (model.startsWith("cli:claude-code:")) return `Claude · ${model.slice("cli:claude-code:".length)}`
  if (model.startsWith("local:")) {
    const parts = model.split(":")
    return `${parts[1]} · ${parts.slice(2).join(":")}`
  }
  return model
}

const TIME_OPTIONS: SelectOption[] = Array.from({ length: 48 }, (_, i) => {
  const hh = pad2(Math.floor(i / 2))
  const mm = i % 2 === 0 ? "00" : "30"
  const val = `${hh}:${mm}`
  return { value: val, label: val }
})

function AutomationsPage() {
  const { t } = useTranslation()
  const { isDesktop } = useDesktopShell()
  const navigate = useNavigate()
  const bridge = desktopBridge()
  const composerModels = useComposerModels()

  const headerSlot = useMemo(
    () => ({
      left: (
        <span className="px-1 text-[13px] font-medium text-foreground">
          {t("automations.title")}
        </span>
      ),
    }),
    [t],
  )
  useStudioHeader(headerSlot)

  const [tab, setTab] = useState<ActiveTab>("leads")
  const [day, setDay] = useState<string>(() => formatLocalDay())
  const [leadFilter, setLeadFilter] = useState<LeadFilter>("all")
  const [automations, setAutomations] = useState<DesktopAutomation[]>([])
  const [runs, setRuns] = useState<DesktopAutomationRun[]>([])
  const [leads, setLeads] = useState<DesktopLeadRecord[]>([])
  const [summary, setSummary] = useState<DesktopDaySummary>({
    day: formatLocalDay(),
    leads: 0,
    videos: 0,
    comments: 0,
    skipped: 0,
  })
  const [folders, setFolders] = useState<string[]>([])
  const [browserStatus, setBrowserStatus] = useState<DesktopCommunityBrowserStatus | null>(null)
  const [extGuideOpen, setExtGuideOpen] = useState(false)
  const [loading, setLoading] = useState(true)
  const [creatingLeadId, setCreatingLeadId] = useState<string | null>(null)
  const [openingReplyLeadId, setOpeningReplyLeadId] = useState<string | null>(null)
  const [liveLogs, setLiveLogs] = useState<Record<string, { text: string; lastTool?: string }>>({})

  // Comment log modal state
  const [commentLead, setCommentLead] = useState<DesktopLeadRecord | null>(null)
  const [actualComment, setActualComment] = useState("")
  const [commentUrl, setCommentUrl] = useState("")
  const [commentNotes, setCommentNotes] = useState("")

  // Automation edit / create modal state
  const [editingTask, setEditingTask] = useState<DesktopAutomation | "new" | null>(null)
  const [taskName, setTaskName] = useState("")
  const [taskKind, setTaskKind] = useState<DesktopTaskKind>("leads")
  const [taskPlatform, setTaskPlatform] = useState<DesktopAutomationPlatform>("youtube")
  const [taskSearchQuery, setTaskSearchQuery] = useState("")
  const [taskModel, setTaskModel] = useState<string>(COMPOSER_DEFAULT_SENTINEL)
  const [taskFreq, setTaskFreq] = useState<ScheduleFrequency>("daily")
  const [taskTime, setTaskTime] = useState("09:00")
  const [taskWeekday, setTaskWeekday] = useState("1")
  const [taskIntervalHours, setTaskIntervalHours] = useState("6")
  const [taskEnabled, setTaskEnabled] = useState(true)
  const [taskWakeCatchup, setTaskWakeCatchup] = useState(true)
  const [taskPrompt, setTaskPrompt] = useState("")
  const [savingTask, setSavingTask] = useState(false)

  const refreshLeads = useCallback(
    async (targetDay: string) => {
      if (!bridge?.leads) return
      const [list, sum] = await Promise.all([
        bridge.leads.list(targetDay),
        bridge.leads.summary(targetDay),
      ])
      setLeads(list)
      setSummary(sum)
    },
    [bridge],
  )

  const refreshAll = useCallback(async () => {
    if (!bridge?.automations || !bridge?.leads) {
      setLoading(false)
      return
    }
    try {
      const [tasksList, runsList, leadsList, sum, folderList, bStatus] = await Promise.all([
        bridge.automations.list(),
        bridge.automations.listRuns(undefined, 25),
        bridge.leads.list(day),
        bridge.leads.summary(day),
        bridge.files?.listAuthorizedFolders() ?? Promise.resolve([]),
        bridge.browser?.getStatus().catch(() => null) ?? Promise.resolve(null),
      ])
      setAutomations(tasksList)
      setRuns(runsList)
      setLeads(leadsList)
      setSummary(sum)
      setFolders(folderList)
      setBrowserStatus(bStatus)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setLoading(false)
    }
  }, [bridge, day, t])

  useEffect(() => {
    void refreshAll()
  }, [refreshAll])

  useEffect(() => {
    if (!bridge?.browser) return
    return bridge.browser.onChanged((next) => setBrowserStatus(next))
  }, [bridge])

  // Subscribe to live automation run events from Electron main process
  useEffect(() => {
    const auto = bridge?.automations
    if (!auto) return
    return auto.onRunEvent((ev) => {
      if (ev.type === "started") {
        setRuns((prev) => [ev.run, ...prev.filter((r) => r.id !== ev.run.id)].slice(0, 30))
        setLiveLogs((prev) => ({ ...prev, [ev.run.id]: { text: "" } }))
      } else if (ev.type === "progress") {
        setLiveLogs((prev) => {
          const cur = prev[ev.runId] ?? { text: "" }
          if (ev.event.type === "text") {
            return {
              ...prev,
              [ev.runId]: { ...cur, text: (cur.text + ev.event.delta).slice(-4000) },
            }
          }
          if (ev.event.type === "tool") {
            return {
              ...prev,
              [ev.runId]: { ...cur, lastTool: ev.event.name },
            }
          }
          return prev
        })
      } else if (ev.type === "finished") {
        setRuns((prev) => [ev.run, ...prev.filter((r) => r.id !== ev.run.id)].slice(0, 30))
        void refreshLeads(day)
        const taskNameForToast =
          automations.find((a) => a.id === ev.run.taskId)?.name ?? t("automations.title")
        if (ev.run.status === "succeeded") {
          toast.success(t("automations.task.runFinished", { name: taskNameForToast }))
        } else if (ev.run.status === "failed" || ev.run.status === "timed_out") {
          toast.error(
            ev.run.error || t("automations.task.runFailed", { name: taskNameForToast }),
          )
        }
      }
    })
  }, [automations, bridge, day, refreshLeads, t])

  const runningRunByTask = useMemo(() => {
    const map = new Map<string, DesktopAutomationRun>()
    for (const r of runs) {
      if (r.status === "running") map.set(r.taskId, r)
    }
    return map
  }, [runs])

  const activeRuns = useMemo(() => runs.filter((r) => r.status === "running"), [runs])

  const leadsTask = useMemo(
    () =>
      automations.find((a) => a.id === BUILTIN_PRIMARY_ID) ??
      automations.find((a) => a.kind === "leads") ??
      automations[0] ??
      null,
    [automations],
  )

  const filteredLeads = useMemo(() => {
    return leads.filter((lead) => {
      if (leadFilter === "all") return true
      if (leadFilter === "pending") return !lead.commented && !lead.skipped
      if (leadFilter === "videos") return lead.videoCreated
      if (leadFilter === "commented") return lead.commented
      if (leadFilter === "skipped") return lead.skipped
      return true
    })
  }, [leads, leadFilter])

  // Unified model selector options matching Home Composer (Cloud credits + BYOK + Host CLI)
  const modelSelectOptions = useMemo<SelectOption[]>(() => {
    const homeModelId = composerModels.model ?? composerModels.catalog?.default_model ?? "DeepSeek-Flash"
    const homeModelLabel = shortModelLabel(
      composerModels.model ?? null,
      composerModels.catalog?.default_model ?? "DeepSeek-Flash",
    )
    const opts: SelectOption[] = [
      {
        value: COMPOSER_DEFAULT_SENTINEL,
        label: t("automations.task.modelComposerDefault", { model: homeModelLabel }),
        description: t("automations.task.modelComposerDefaultBadge"),
        icon: <ModelBrandIcon model={homeModelId} className="size-3.5" />,
      },
    ]
    for (const m of composerModels.catalog?.models ?? ["DeepSeek-Flash", "MiniMax-M4"]) {
      opts.push({
        value: m,
        label: m,
        description: t("automations.task.modelCloudQuota"),
        icon: <ModelBrandIcon model={m} className="size-3.5" />,
      })
    }
    for (const local of composerModels.localModels ?? []) {
      opts.push({
        value: local.id,
        label: `${local.providerName} · ${local.name}`,
        description:
          local.kind === "cli"
            ? t("automations.task.modelCliQuota")
            : t("automations.task.modelByokQuota"),
        icon: <ModelBrandIcon model={local.name || local.model} provider={local.provider} className="size-3.5" />,
      })
    }
    return opts
  }, [composerModels.catalog, composerModels.localModels, composerModels.model, t])

  const openTaskModal = (task: DesktopAutomation | "new") => {
    setEditingTask(task)
    if (task === "new") {
      setTaskName("")
      setTaskKind("leads")
      setTaskPlatform("youtube")
      setTaskSearchQuery("")
      setTaskModel(COMPOSER_DEFAULT_SENTINEL)
      setTaskFreq("daily")
      setTaskTime("09:00")
      setTaskWeekday("1")
      setTaskIntervalHours("6")
      setTaskEnabled(true)
      setTaskWakeCatchup(true)
      setTaskPrompt("")
    } else {
      setTaskName(task.name)
      setTaskKind(task.kind)
      setTaskPlatform(task.platform ?? "web")
      setTaskSearchQuery(task.searchQuery ?? "")
      setTaskModel(task.model ?? COMPOSER_DEFAULT_SENTINEL)
      const parsed = parseCronToSchedule(task.cronExpr)
      setTaskFreq(parsed.frequency)
      setTaskTime(`${pad2(parsed.hour)}:${pad2(parsed.minute)}`)
      setTaskWeekday(String(parsed.weekday))
      setTaskIntervalHours(String(parsed.intervalHours))
      setTaskEnabled(task.enabled)
      setTaskWakeCatchup(task.catchUpOnWake)
      setTaskPrompt(task.prompt)
    }
  }

  const handleSaveTask = async () => {
    if (!bridge?.automations) return
    const name = taskName.trim()
    const prompt = taskPrompt.trim()
    if (!name || !prompt) {
      toast.error(t("common.requestFailed"))
      return
    }
    const [hhStr, mmStr] = taskTime.split(":")
    const cronExpr = buildCronFromSchedule({
      frequency: taskFreq,
      hour: Number(hhStr) || 9,
      minute: Number(mmStr) || 0,
      weekday: Number(taskWeekday) || 1,
      intervalHours: Number(taskIntervalHours) || 6,
    })
    const resolvedModel = taskModel === COMPOSER_DEFAULT_SENTINEL ? null : taskModel
    const providerId =
      resolvedModel?.startsWith("cli:agy:")
        ? "agy"
        : resolvedModel?.startsWith("cli:claude-code:")
          ? "claude-code"
          : "rookie"
    const payload: DesktopAutomationInput = {
      ...(editingTask && editingTask !== "new" ? { id: editingTask.id } : {}),
      name,
      kind: taskKind,
      platform: taskPlatform,
      searchQuery: taskSearchQuery.trim() || null,
      providerId,
      model: resolvedModel,
      prompt,
      enabled: taskFreq === "manual" ? false : taskEnabled,
      cronExpr,
      catchUpOnWake: taskWakeCatchup,
    }
    setSavingTask(true)
    try {
      const saved = await bridge.automations.upsert(payload)
      setAutomations((prev) => {
        const exists = prev.some((a) => a.id === saved.id)
        return exists ? prev.map((a) => (a.id === saved.id ? saved : a)) : [...prev, saved]
      })
      toast.success(t("automations.task.saved"))
      setEditingTask(null)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setSavingTask(false)
    }
  }

  const handleToggleTaskEnabled = async (task: DesktopAutomation, nextEnabled: boolean) => {
    if (!bridge?.automations) return
    try {
      const saved = await bridge.automations.upsert({
        id: task.id,
        name: task.name,
        kind: task.kind,
        platform: task.platform,
        searchQuery: task.searchQuery,
        providerId: task.providerId,
        prompt: task.prompt,
        model: task.model,
        timeoutSec: task.timeoutSec,
        enabled: nextEnabled,
        cronExpr: task.cronExpr,
        timezone: task.timezone,
        catchUpOnWake: task.catchUpOnWake,
      })
      setAutomations((prev) => prev.map((a) => (a.id === saved.id ? saved : a)))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    }
  }

  const handleDeleteTask = async (taskId: string) => {
    if (!bridge?.automations) return
    try {
      await bridge.automations.remove(taskId)
      setAutomations((prev) => prev.filter((a) => a.id !== taskId))
      toast.success(t("automations.task.deleted"))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    }
  }

  const handleRunTask = async (task: DesktopAutomation) => {
    if (!bridge?.automations) return
    try {
      await bridge.automations.runNow(task.id)
      toast.success(t("automations.task.runStarted", { name: task.name }))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    }
  }

  const handleCancelRun = async (runId: string) => {
    if (!bridge?.automations) return
    try {
      await bridge.automations.cancelRun(runId)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    }
  }

  const handleCopyDraft = async (lead: DesktopLeadRecord) => {
    try {
      await navigator.clipboard.writeText(lead.commentDraft)
      toast.success(t("automations.actions.copiedDraft"))
    } catch {
      toast.error(t("common.requestFailed"))
    }
  }

  const handleStartVideo = async (lead: DesktopLeadRecord) => {
    if (lead.projectId) {
      void navigate({ to: "/projects/$id", params: { id: lead.projectId } })
      return
    }
    setCreatingLeadId(lead.id)
    try {
      const res = await apiFetch("/api/v1/projects", {
        method: "POST",
        body: JSON.stringify({ title: `${lead.productName} Promo` }),
      })
      if (!res.ok) throw new Error(t("automations.lead.projectCreateFailed"))
      const created = (await res.json()) as { id: string }
      const updated = await bridge?.leads?.update(lead.id, {
        projectId: created.id,
        videoCreated: true,
        skipped: false,
      })
      if (updated) {
        setLeads((prev) => prev.map((l) => (l.id === updated.id ? updated : l)))
        void refreshLeads(day)
      }
      const promptParts = [lead.composerPrompt.trim()]
      if (lead.websiteUrl && !lead.composerPrompt.includes(lead.websiteUrl)) {
        promptParts.push(`Website: ${lead.websiteUrl}`)
      }
      const prefillPrompt = promptParts.filter(Boolean).join("\n\n")
      toast.success(t("automations.lead.projectCreated"))
      void navigate({
        to: "/projects/$id",
        params: { id: created.id },
        state: { prefillPrompt } as never,
      })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("automations.lead.projectCreateFailed"))
    } finally {
      setCreatingLeadId(null)
    }
  }

  const handleToggleSkip = async (lead: DesktopLeadRecord) => {
    if (!bridge?.leads) return
    const updated = await bridge.leads.update(lead.id, { skipped: !lead.skipped })
    if (updated) {
      setLeads((prev) => prev.map((l) => (l.id === updated.id ? updated : l)))
      void refreshLeads(day)
    }
  }

  const openCommentModal = (lead: DesktopLeadRecord) => {
    setCommentLead(lead)
    setActualComment(lead.actualComment ?? lead.commentDraft)
    setCommentUrl(lead.commentUrl ?? "")
    setCommentNotes(lead.notes ?? "")
  }

  const handleSaveCommentLog = async () => {
    if (!commentLead || !bridge?.leads) return
    try {
      const updated = await bridge.leads.update(commentLead.id, {
        commented: true,
        skipped: false,
        actualComment: actualComment.trim() || null,
        commentUrl: commentUrl.trim() || null,
        notes: commentNotes.trim() || null,
      })
      if (updated) {
        setLeads((prev) => prev.map((l) => (l.id === updated.id ? updated : l)))
        void refreshLeads(day)
      }
      setCommentLead(null)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    }
  }

  const handlePickFolder = async () => {
    if (!bridge?.files) return
    try {
      const next = await bridge.files.pickAuthorizedFolder()
      setFolders(next)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    }
  }

  const handleOpenBrowserLogin = async (platform: DesktopCommunityPlatform) => {
    if (!bridge?.browser) return
    try {
      const next = await bridge.browser.openLogin(platform)
      setBrowserStatus(next)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    }
  }

  const handleBrowserLogout = async (platform: DesktopCommunityPlatform) => {
    if (!bridge?.browser) return
    try {
      const next = await bridge.browser.logout(platform)
      setBrowserStatus(next)
      toast.success(t("automations.browser.loggedOutToast"))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    }
  }

  const handleToggleExtGuide = () => {
    setExtGuideOpen((prev) => !prev)
  }

  const handleOpenLeadReply = async (lead: DesktopLeadRecord) => {
    const lowerUrl = lead.postUrl.toLowerCase()
    const replyPlatform: DesktopCommunityPlatform | null =
      lowerUrl.includes("youtube.com") || lowerUrl.includes("youtu.be")
        ? "youtube"
        : lowerUrl.includes("x.com") || lowerUrl.includes("twitter.com")
          ? "x"
          : null
    if (replyPlatform && bridge?.browser) {
      setOpeningReplyLeadId(lead.id)
      try {
        const res = await bridge.browser.openReply({
          platform: replyPlatform,
          url: lead.postUrl,
          commentDraft: lead.commentDraft,
        })
        if (res.via === "extension") {
          toast.success(t("automations.community.replyOpenedExtension"))
        } else if (res.via === "external") {
          toast.success(t("automations.community.replyOpenedExternal"))
        } else {
          toast.success(t("automations.community.replyOpenedToast"))
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
      } finally {
        setOpeningReplyLeadId(null)
      }
      return
    }
    await handleCopyDraft(lead)
    window.open(lead.postUrl, "_blank", "noopener,noreferrer")
  }

  const handleRemoveFolder = async (folder: string) => {
    if (!bridge?.files) return
    try {
      const next = await bridge.files.removeAuthorizedFolder(folder)
      setFolders(next)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    }
  }

  if (!isDesktop || !bridge?.automations) {
    return (
      <div className="mx-auto flex h-full max-w-3xl items-center justify-center p-6">
        <EmptyState
          icon={<Clock className="size-6" />}
          title={t("automations.desktopOnlyTitle")}
          text={t("automations.desktopOnlyText")}
        />
      </div>
    )
  }

  const primaryRunning = leadsTask ? runningRunByTask.get(leadsTask.id) : undefined
  const isToday = day === formatLocalDay()

  const frequencySelectOptions: SelectOption[] = [
    {
      value: "daily",
      label: t("automations.task.freqDaily"),
      description: t("automations.task.freqDailyDesc"),
    },
    {
      value: "weekdays",
      label: t("automations.task.freqWeekdays"),
      description: t("automations.task.freqWeekdaysDesc"),
    },
    {
      value: "weekly",
      label: t("automations.task.freqWeekly"),
      description: t("automations.task.freqWeeklyDesc"),
    },
    {
      value: "interval",
      label: t("automations.task.freqInterval"),
      description: t("automations.task.freqIntervalDesc"),
    },
    {
      value: "manual",
      label: t("automations.task.scheduleManual"),
      description: t("automations.task.freqManualDesc"),
    },
  ]

  const weekdaySelectOptions: SelectOption[] = [1, 2, 3, 4, 5, 6, 0].map((d) => ({
    value: String(d),
    label: t(`automations.task.weekdays.${d}`),
  }))

  const intervalSelectOptions: SelectOption[] = [2, 4, 6, 8, 12].map((h) => ({
    value: String(h),
    label: t("automations.task.humanInterval", { hours: h }),
  }))

  const kindLabel = (kind: DesktopTaskKind) =>
    kind === "leads" ? t("automations.task.kindLeads") : t("automations.task.kindGeneral")

  return (
    <div className="rookie-semantic-badges mx-auto flex w-full max-w-5xl flex-col gap-6 px-6 py-7">
      {/* Page Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight text-foreground">
            {t("automations.title")}
          </h1>
          <p className="mt-1 text-[13px] text-muted-foreground">
            {t("automations.subtitle")}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {leadsTask ? (
            primaryRunning ? (
              <Button
                variant="secondary"
                size="sm"
                icon={<Square className="size-3.5" />}
                onClick={() => void handleCancelRun(primaryRunning.id)}
              >
                {t("automations.actions.stopRun")}
              </Button>
            ) : (
              <Button
                variant="primary"
                size="sm"
                icon={<Play className="size-3.5" />}
                onClick={() => void handleRunTask(leadsTask)}
              >
                {t("automations.actions.runNow")}
              </Button>
            )
          ) : null}
          <Button
            variant="secondary"
            size="sm"
            icon={<Plus className="size-3.5" />}
            onClick={() => openTaskModal("new")}
          >
            {t("automations.actions.newTask")}
          </Button>
        </div>
      </div>

      {/* Live Running Stream Card */}
      {activeRuns.length > 0 ? (
        <div className="flex flex-col gap-2.5">
          {activeRuns.map((run) => {
            const task = automations.find((a) => a.id === run.taskId)
            const log = liveLogs[run.id]
            return (
              <Card key={run.id}>
                <CardHeader
                  title={
                    <span className="inline-flex flex-wrap items-center gap-2">
                      <Badge tone="info" live>
                        {t("automations.task.liveStreamTitle")}
                      </Badge>
                      <span>{task?.name ?? run.taskId}</span>
                    </span>
                  }
                  description={
                    log?.lastTool
                      ? t("automations.task.liveToolStep", { tool: log.lastTool })
                      : undefined
                  }
                  action={
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={<Square className="size-3.5" />}
                      onClick={() => void handleCancelRun(run.id)}
                    >
                      {t("automations.actions.stopRun")}
                    </Button>
                  }
                />
                {log?.text ? (
                  <CardContent>
                    <pre className="max-h-36 overflow-y-auto whitespace-pre-wrap rounded-lg bg-muted/50 px-3 py-2 font-mono text-[11.5px] leading-relaxed text-muted-foreground">
                      {log.text}
                    </pre>
                  </CardContent>
                ) : null}
              </Card>
            )
          })}
        </div>
      ) : null}

      {/* Top View Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl<ActiveTab>
          size="md"
          variant="tray"
          value={tab}
          onChange={setTab}
          options={[
            {
              value: "leads",
              label: t("automations.tabs.leads"),
              badge: summary.leads > 0 ? summary.leads : undefined,
            },
            {
              value: "tasks",
              label: t("automations.tabs.tasks"),
              badge: automations.length,
            },
          ]}
        />

        {tab === "leads" ? (
          <div className="flex items-center gap-1.5">
            <IconButton
              variant="secondary"
              size="sm"
              icon={<ChevronLeft className="size-4" />}
              label={t("automations.date.prevDay")}
              onClick={() => setDay((d) => shiftDay(d, -1))}
            />
            <Button
              variant="secondary"
              size="sm"
              className="font-mono text-xs"
              onClick={() => setDay(formatLocalDay())}
            >
              {isToday ? `${t("automations.date.today")} · ${day}` : day}
            </Button>
            <IconButton
              variant="secondary"
              size="sm"
              disabled={isToday}
              icon={<ChevronRight className="size-4" />}
              label={t("automations.date.nextDay")}
              onClick={() => setDay((d) => shiftDay(d, 1))}
            />
          </div>
        ) : null}
      </div>

      {/* TAB 1: Today's Leads Ledger */}
      {tab === "leads" ? (
        <div className="flex flex-col gap-5">
          {/* 4-stat KPI strip */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              { key: "leads", label: t("automations.stats.leads"), value: summary.leads },
              { key: "videos", label: t("automations.stats.videos"), value: summary.videos },
              { key: "commented", label: t("automations.stats.commented"), value: summary.comments },
              { key: "skipped", label: t("automations.stats.skipped"), value: summary.skipped },
            ].map((stat) => (
              <Card key={stat.key} className="gap-1">
                <span className="text-xs text-muted-foreground">{stat.label}</span>
                <span className="text-2xl font-semibold tracking-tight text-foreground">
                  {stat.value}
                </span>
              </Card>
            ))}
          </div>

          {/* Filter pills */}
          <SegmentedControl<LeadFilter>
            size="sm"
            variant="underline"
            value={leadFilter}
            onChange={setLeadFilter}
            options={(["all", "pending", "videos", "commented", "skipped"] as const).map((f) => ({
              value: f,
              label: t(`automations.filters.${f}`),
            }))}
          />

          {/* Leads list */}
          {!loading && filteredLeads.length === 0 ? (
            <EmptyState
              icon={<Clock className="size-6" />}
              title={t("automations.lead.emptyTitle", { day })}
              text={t("automations.lead.emptyText")}
              action={
                leadsTask && !primaryRunning ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<Play className="size-3.5" />}
                    onClick={() => void handleRunTask(leadsTask)}
                  >
                    {t("automations.actions.runNow")}
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <div className="flex flex-col gap-3">
              {filteredLeads.map((lead) => (
                <Card
                  key={lead.id}
                  className={cn(lead.skipped && "opacity-60")}
                >
                  <CardHeader
                    title={
                      <span className="flex flex-wrap items-center gap-2">
                        <span>{lead.productName}</span>
                        {lead.platform ? (
                          <Badge tone="neutral">{lead.platform}</Badge>
                        ) : null}
                        {lead.videoCreated ? (
                          <Badge tone="info" dot>
                            {t("automations.lead.statusVideo")}
                          </Badge>
                        ) : null}
                        {lead.commented ? (
                          <Badge tone="success" dot>
                            {t("automations.lead.statusCommented")}
                          </Badge>
                        ) : null}
                        {lead.skipped ? (
                          <Badge tone="neutral">{t("automations.lead.statusSkipped")}</Badge>
                        ) : null}
                      </span>
                    }
                    description={
                      <span className="flex flex-wrap items-center gap-3">
                        <a
                          href={lead.postUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 hover:text-foreground hover:underline"
                        >
                          <ExternalLink className="size-3" />
                          <span>{t("automations.actions.openPost")}</span>
                        </a>
                        {lead.websiteUrl ? (
                          <a
                            href={lead.websiteUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 hover:text-foreground hover:underline"
                          >
                            <Globe className="size-3" />
                            <span>{t("automations.actions.openWebsite")}</span>
                          </a>
                        ) : null}
                        {typeof lead.commentCount === "number" ? (
                          <span>
                            {t("automations.lead.commentsCount", { count: lead.commentCount })}
                          </span>
                        ) : null}
                        {lead.publishedAt ? <span>{lead.publishedAt}</span> : null}
                      </span>
                    }
                    action={
                      <Button
                        variant={lead.projectId ? "secondary" : "primary"}
                        size="sm"
                        loading={creatingLeadId === lead.id}
                        icon={<Clapperboard className="size-3.5" />}
                        onClick={() => void handleStartVideo(lead)}
                      >
                        {lead.projectId
                          ? t("automations.actions.openProject")
                          : t("automations.actions.startVideo")}
                      </Button>
                    }
                  />

                  <CardContent className="flex flex-col gap-3">
                    {lead.visualAngle ? (
                      <div className="rounded-lg bg-muted/50 px-3 py-2 text-[13px] text-foreground/90">
                        <span className="mr-1.5 text-[11px] font-medium text-muted-foreground">
                          {t("automations.lead.visualAngle")}:
                        </span>
                        {lead.visualAngle}
                      </div>
                    ) : null}

                    <div className="rounded-lg border border-subtle bg-background/70 p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-muted-foreground">
                          {t("automations.lead.commentDraft")}
                        </span>
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={<Copy className="size-3.5" />}
                          onClick={() => void handleCopyDraft(lead)}
                        >
                          {t("automations.actions.copyDraft")}
                        </Button>
                      </div>
                      <p className="mt-1.5 whitespace-pre-wrap text-[13px] leading-relaxed text-foreground">
                        {lead.commentDraft}
                      </p>
                    </div>
                  </CardContent>

                  <CardFooter className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      {lead.commentUrl ? (
                        <a
                          href={lead.commentUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-foreground/80 hover:underline"
                        >
                          <ExternalLink className="size-3" />
                          <span>{lead.commentUrl}</span>
                        </a>
                      ) : null}
                      {lead.notes ? <span>· {lead.notes}</span> : null}
                    </div>

                    <div className="ml-auto flex items-center gap-1.5">
                      {(lead.postUrl.includes("youtube.com") ||
                        lead.postUrl.includes("youtu.be") ||
                        lead.postUrl.includes("x.com") ||
                        lead.postUrl.includes("twitter.com")) &&
                      bridge?.browser ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          loading={openingReplyLeadId === lead.id}
                          icon={<ExternalLink className="size-3.5" />}
                          onClick={() => void handleOpenLeadReply(lead)}
                        >
                          {t("automations.community.openAndPrefill")}
                        </Button>
                      ) : null}
                      <Button
                        variant="secondary"
                        size="sm"
                        icon={<Check className="size-3.5" />}
                        onClick={() => openCommentModal(lead)}
                      >
                        {lead.commented
                          ? t("automations.actions.editComment")
                          : t("automations.actions.markCommented")}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => void handleToggleSkip(lead)}
                      >
                        {lead.skipped
                          ? t("automations.actions.unskip")
                          : t("automations.actions.skip")}
                      </Button>
                    </div>
                  </CardFooter>
                </Card>
              ))}
            </div>
          )}
        </div>
      ) : (
        /* TAB 2: Automations, Community Browser Sessions, Runs & Folders */
        <div className="flex flex-col gap-6">
          {/* Community Browser Synergy Card (Chrome Extension + Public + Built-in) */}
          {bridge?.browser ? (
            <Card>
              <CardHeader
                icon={<Globe className="size-4 text-muted-foreground" />}
                title={
                  <span className="inline-flex flex-wrap items-center gap-2">
                    <span>{t("automations.browser.title")}</span>
                    <Badge
                      tone={browserStatus?.extensionConnected ? "success" : "neutral"}
                      dot
                    >
                      {browserStatus?.extensionConnected
                        ? t("automations.browser.extConnected")
                        : t("automations.browser.extDisconnected")}
                    </Badge>
                  </span>
                }
                description={t("automations.browser.subtitle")}
                action={
                  bridge.browser.installExtension ? (
                    <Button
                      variant={browserStatus?.extensionConnected ? "ghost" : "secondary"}
                      size="sm"
                      icon={
                        <ChevronDown
                          className={cn(
                            "size-3.5 transition-transform duration-200",
                            extGuideOpen && "rotate-180",
                          )}
                        />
                      }
                      onClick={handleToggleExtGuide}
                    >
                      {browserStatus?.extensionConnected
                        ? t("automations.browser.openExtGuide")
                        : t("automations.browser.installExt")}
                    </Button>
                  ) : undefined
                }
              />
              <CardContent className="flex flex-col">
                <ExtensionInstallDisclosure
                  open={extGuideOpen}
                  extensionPath={browserStatus?.extensionPath}
                  connected={Boolean(browserStatus?.extensionConnected)}
                  onAutoCollapse={() => setExtGuideOpen(false)}
                  className={cn(extGuideOpen && "mb-3")}
                />
                <div className="flex flex-wrap items-center gap-3">
                  {(["youtube", "x"] as const).map((plat) => {
                    const st = plat === "youtube" ? browserStatus?.youtube : browserStatus?.x
                    const mode = st?.mode ?? (plat === "youtube" ? "public" : "none")
                    const label = plat === "youtube" ? "YouTube" : "X"
                    const badgeTone =
                      mode === "extension" || mode === "builtin"
                        ? "success"
                        : mode === "public"
                          ? "info"
                          : "neutral"
                    const badgeText =
                      mode === "extension"
                        ? t("automations.browser.modeExtension")
                        : mode === "builtin"
                          ? t("automations.browser.modeBuiltin")
                          : mode === "public"
                            ? t("automations.browser.modePublic")
                            : t("automations.browser.signedOut")
                    return (
                      <div
                        key={plat}
                        className="flex min-w-[240px] flex-1 items-center justify-between gap-2 rounded-lg border border-subtle bg-background/70 px-3 py-2.5"
                      >
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-medium text-foreground">{label}</span>
                          <Badge tone={badgeTone} dot>
                            {badgeText}
                          </Badge>
                        </div>
                        <div className="flex items-center gap-1">
                          {mode !== "extension" ? (
                            <Button
                              variant={mode === "builtin" ? "ghost" : "secondary"}
                              size="sm"
                              icon={<LogIn className="size-3.5" />}
                              onClick={() => void handleOpenBrowserLogin(plat)}
                            >
                              {mode === "builtin"
                                ? t("automations.browser.switchAccount")
                                : t("automations.browser.builtinLogin", { platform: label })}
                            </Button>
                          ) : null}
                          {mode === "builtin" ? (
                            <IconButton
                              variant="ghost"
                              size="sm"
                              icon={<LogOut className="size-3.5" />}
                              label={t("automations.browser.logout")}
                              onClick={() => void handleBrowserLogout(plat)}
                            />
                          ) : null}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </CardContent>
            </Card>
          ) : null}

          {/* Automations List */}
          <div className="flex flex-col gap-3">
            {automations.map((task) => {
              const running = runningRunByTask.get(task.id)
              const isBuiltin = BUILTIN_IDS.has(task.id)
              const platformLabel =
                task.platform === "youtube"
                  ? "YouTube"
                  : task.platform === "x"
                    ? "X"
                    : t("automations.task.platformWeb")
              return (
                <Card key={task.id}>
                  <CardHeader
                    icon={<Clock className="size-4 text-muted-foreground" />}
                    title={
                      <span className="flex flex-wrap items-center gap-2">
                        <span>{task.name}</span>
                        {isBuiltin ? (
                          <Badge tone="neutral">{t("automations.task.builtinBadge")}</Badge>
                        ) : null}
                        <Badge tone="neutral">{platformLabel}</Badge>
                        <Badge tone="neutral">{kindLabel(task.kind)}</Badge>
                        <Badge tone="neutral">
                          <span className="inline-flex items-center gap-1.5">
                            <ModelBrandIcon
                              model={task.model ?? composerModels.model ?? composerModels.catalog?.default_model ?? "DeepSeek-Flash"}
                              provider={task.providerId === "rookie" ? undefined : task.providerId}
                              className="size-3"
                            />
                            <span>
                              {shortModelLabel(task.model, t("automations.task.modelComposerDefaultBadge"))}
                            </span>
                          </span>
                        </Badge>
                        <Badge tone={task.cronExpr && task.enabled ? "info" : "neutral"} dot={Boolean(task.cronExpr && task.enabled)}>
                          {formatHumanSchedule(task.cronExpr, t)}
                        </Badge>
                      </span>
                    }
                    description={
                      task.enabled && task.nextRunAt
                        ? t("automations.task.nextRun", { time: formatShortTime(task.nextRunAt) })
                        : undefined
                    }
                    action={
                      <div className="flex items-center gap-1.5">
                        {task.cronExpr ? (
                          <Switch
                            size="sm"
                            checked={task.enabled}
                            aria-label={t("automations.task.enabledLabel")}
                            onChange={(e) => void handleToggleTaskEnabled(task, e.target.checked)}
                          />
                        ) : null}
                        {running ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            icon={<Square className="size-3.5" />}
                            onClick={() => void handleCancelRun(running.id)}
                          >
                            {t("automations.actions.stopRun")}
                          </Button>
                        ) : (
                          <Button
                            variant="secondary"
                            size="sm"
                            icon={<Play className="size-3.5" />}
                            onClick={() => void handleRunTask(task)}
                          >
                            {t("automations.actions.runNow")}
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={<Pencil className="size-3.5" />}
                          onClick={() => openTaskModal(task)}
                        >
                          {t("automations.actions.editTask")}
                        </Button>
                        {!isBuiltin ? (
                          <IconButton
                            variant="ghost"
                            size="sm"
                            icon={<Trash2 className="size-3.5" />}
                            label={t("automations.actions.deleteTask")}
                            onClick={() => void handleDeleteTask(task.id)}
                          />
                        ) : null}
                      </div>
                    }
                  />
                  <CardContent>
                    <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                      {task.prompt}
                    </p>
                  </CardContent>
                </Card>
              )
            })}
          </div>

          {/* Recent Runs */}
          <Card>
            <CardHeader
              icon={<History className="size-4 text-muted-foreground" />}
              title={t("automations.task.recentRunsTitle")}
            />
            <CardContent className="p-0">
              {runs.length === 0 ? (
                <div className="px-4 py-6 text-center text-xs text-muted-foreground">
                  {t("automations.task.noRuns")}
                </div>
              ) : (
                <div className="divide-y divide-border/60">
                  {runs.map((run) => {
                    const task = automations.find((a) => a.id === run.taskId)
                    const tone =
                      run.status === "running"
                        ? "info"
                        : run.status === "succeeded"
                          ? "success"
                          : run.status === "cancelled"
                            ? "neutral"
                            : "danger"
                    const statusKey =
                      run.status === "running"
                        ? "statusRunning"
                        : run.status === "succeeded"
                          ? "statusSucceeded"
                          : run.status === "cancelled"
                            ? "statusCancelled"
                            : run.status === "timed_out"
                              ? "statusTimedOut"
                              : "statusFailed"
                    const triggerKey =
                      run.trigger === "cron"
                        ? "triggerCron"
                        : run.trigger === "wake_catchup"
                          ? "triggerWake"
                          : "triggerManual"
                    return (
                      <div
                        key={run.id}
                        className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge
                            tone={tone}
                            live={run.status === "running"}
                            dot={run.status !== "running"}
                          >
                            {t(`automations.task.${statusKey}`)}
                          </Badge>
                          <span className="font-medium text-foreground">
                            {task?.name ?? run.taskId}
                          </span>
                          <Badge tone="neutral">{t(`automations.task.${triggerKey}`)}</Badge>
                          {run.leadCount > 0 ? (
                            <span className="text-muted-foreground">
                              {t("automations.task.runLeadsCount", { count: run.leadCount })}
                            </span>
                          ) : null}
                          {run.error ? (
                            <span className="max-w-md truncate text-destructive">{run.error}</span>
                          ) : null}
                        </div>
                        <div className="flex items-center gap-2">
                          {run.projectId && run.sessionId ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              icon={<ExternalLink className="size-3" />}
                              onClick={() =>
                                void navigate({
                                  to: "/projects/$id",
                                  params: { id: run.projectId! },
                                  search: { c: run.sessionId! } as never,
                                })
                              }
                            >
                              {t("automations.community.openConversation")}
                            </Button>
                          ) : null}
                          <span className="text-muted-foreground">
                            {formatShortTime(run.startedAt)}
                          </span>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Authorized Local Media Folders */}
          <Card>
            <CardHeader
              icon={<FolderOpen className="size-4 text-muted-foreground" />}
              title={t("automations.folders.title")}
              description={t("automations.folders.subtitle")}
              action={
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<FolderOpen className="size-3.5" />}
                  onClick={() => void handlePickFolder()}
                >
                  {t("automations.actions.addFolder")}
                </Button>
              }
            />
            <CardContent>
              {folders.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t("automations.folders.empty")}</p>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {folders.map((folder) => (
                    <div
                      key={folder}
                      className="flex items-center justify-between gap-2 rounded-lg border border-subtle bg-background/70 px-3 py-1.5 text-xs"
                    >
                      <span className="truncate font-mono text-foreground/90">{folder}</span>
                      <IconButton
                        variant="ghost"
                        size="sm"
                        icon={<X className="size-3.5" />}
                        label={t("common.remove")}
                        onClick={() => void handleRemoveFolder(folder)}
                      />
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {/* Comment Log Dialog */}
      <Dialog
        open={Boolean(commentLead)}
        onOpenChange={(open) => {
          if (!open) setCommentLead(null)
        }}
        title={t("automations.lead.commentDialogTitle")}
        closeLabel={t("common.close")}
      >
        <div className="flex w-full max-w-md flex-col gap-4 p-1">
          <TextArea
            label={t("automations.lead.actualCommentLabel")}
            optional
            minRows={3}
            value={actualComment}
            onChange={(e) => setActualComment(e.target.value)}
            placeholder={t("automations.lead.actualCommentPlaceholder")}
          />
          <TextField
            label={t("automations.lead.commentUrlLabel")}
            optional
            value={commentUrl}
            onChange={(e) => setCommentUrl(e.target.value)}
            placeholder={t("automations.lead.commentUrlPlaceholder")}
          />
          <TextArea
            label={t("automations.lead.notesLabel")}
            optional
            minRows={2}
            value={commentNotes}
            onChange={(e) => setCommentNotes(e.target.value)}
            placeholder={t("automations.lead.notesPlaceholder")}
          />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setCommentLead(null)}>
              {t("common.cancel")}
            </Button>
            <Button variant="primary" size="sm" onClick={() => void handleSaveCommentLog()}>
              {t("common.save")}
            </Button>
          </div>
        </div>
      </Dialog>

      {/* Create / Edit Automation Dialog */}
      <Dialog
        open={Boolean(editingTask)}
        onOpenChange={(open) => {
          if (!open) setEditingTask(null)
        }}
        title={
          editingTask === "new"
            ? t("automations.task.dialogCreateTitle")
            : t("automations.task.dialogEditTitle")
        }
        closeLabel={t("common.close")}
      >
        <div className="flex max-h-[75vh] w-full max-w-lg flex-col gap-4 overflow-y-auto p-1">
          <TextField
            label={t("automations.task.nameLabel")}
            value={taskName}
            onChange={(e) => setTaskName(e.target.value)}
            placeholder={t("automations.task.namePlaceholder")}
          />

          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-foreground">
              {t("automations.task.platformLabel")}
            </span>
            <SegmentedControl<DesktopAutomationPlatform>
              size="sm"
              variant="tray"
              value={taskPlatform}
              onChange={setTaskPlatform}
              options={[
                { value: "youtube", label: "YouTube" },
                { value: "x", label: "X" },
                { value: "web", label: t("automations.task.platformWeb") },
              ]}
            />
          </div>

          {taskPlatform !== "web" ? (
            <TextField
              label={t("automations.task.searchQueryLabel")}
              value={taskSearchQuery}
              onChange={(e) => setTaskSearchQuery(e.target.value)}
              placeholder={
                taskPlatform === "youtube"
                  ? t("automations.task.searchQueryPlaceholderYoutube")
                  : t("automations.task.searchQueryPlaceholderX")
              }
            />
          ) : null}

          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-foreground">
              {t("automations.task.kindLabel")}
            </span>
            <SegmentedControl<DesktopTaskKind>
              size="sm"
              variant="tray"
              value={taskKind}
              onChange={setTaskKind}
              options={[
                { value: "leads", label: t("automations.task.kindLeads") },
                { value: "general", label: t("automations.task.kindGeneral") },
              ]}
            />
          </div>

          <Select
            label={t("automations.task.modelLabel")}
            value={taskModel}
            options={modelSelectOptions}
            onChange={(val) => setTaskModel(val)}
          />

          <Select
            label={t("automations.task.scheduleLabel")}
            value={taskFreq}
            options={frequencySelectOptions}
            onChange={(val) => setTaskFreq(val as ScheduleFrequency)}
          />

          {taskFreq === "daily" || taskFreq === "weekdays" ? (
            <Select
              label={t("automations.task.timeLabel")}
              value={taskTime}
              options={TIME_OPTIONS}
              onChange={(val) => setTaskTime(val)}
            />
          ) : null}

          {taskFreq === "weekly" ? (
            <div className="grid grid-cols-2 gap-3">
              <Select
                label={t("automations.task.weekdayLabel")}
                value={taskWeekday}
                options={weekdaySelectOptions}
                onChange={(val) => setTaskWeekday(val)}
              />
              <Select
                label={t("automations.task.timeLabel")}
                value={taskTime}
                options={TIME_OPTIONS}
                onChange={(val) => setTaskTime(val)}
              />
            </div>
          ) : null}

          {taskFreq === "interval" ? (
            <Select
              label={t("automations.task.intervalLabel")}
              value={taskIntervalHours}
              options={intervalSelectOptions}
              onChange={(val) => setTaskIntervalHours(val)}
            />
          ) : null}

          {taskFreq !== "manual" ? (
            <Card>
              <CardContent className="flex flex-col gap-3 py-3">
                <Switch
                  size="sm"
                  placement="end"
                  label={t("automations.task.enabledLabel")}
                  checked={taskEnabled}
                  onChange={(e) => setTaskEnabled(e.target.checked)}
                />
                <Switch
                  size="sm"
                  placement="end"
                  label={t("automations.task.wakeCatchup")}
                  description={t("automations.task.wakeCatchupDesc")}
                  checked={taskWakeCatchup}
                  onChange={(e) => setTaskWakeCatchup(e.target.checked)}
                />
              </CardContent>
            </Card>
          ) : null}

          <TextArea
            label={t("automations.task.promptLabel")}
            minRows={5}
            maxRows={12}
            value={taskPrompt}
            onChange={(e) => setTaskPrompt(e.target.value)}
            placeholder={t("automations.task.promptPlaceholder")}
          />

          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setEditingTask(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={savingTask}
              onClick={() => void handleSaveTask()}
            >
              {t("common.save")}
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  )
}
