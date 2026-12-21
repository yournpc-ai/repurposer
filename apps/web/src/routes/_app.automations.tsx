import { useCallback, useEffect, useMemo, useState } from "react"
import { createFileRoute, useNavigate } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { useStudioHeader } from "@/components/StudioHeaderContext"
import { ModelBrandIcon } from "@/components/composer/ModelBrandIcons"
import { GmailConnectorCard } from "@/components/settings/GmailConnectorCard"
import { Badge } from "@/components/ui/badge-clean"
import { Button } from "@/components/ui/button-clean"
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card-clean"
import { Dialog } from "@/components/ui/dialog-clean"
import { EmptyState } from "@/components/ui/empty-state-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Clock,
  Copy,
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  Globe,
  History,
  Pencil,
  Play,
  Plus,
  Share2,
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
  type DesktopAutomationRun,
  type DesktopDaySummary,
  type DesktopGmailStatus,
  type DesktopLeadRecord,
  type DesktopReportRecord,
  type DesktopTaskKind,
} from "@/lib/desktop"
import { cn } from "@/lib/utils"

export const Route = createFileRoute("/_app/automations")({
  component: AutomationsPage,
})

const BUILTIN_DAILY_LEADS_ID = "builtin-daily-leads"
const BUILTIN_DAILY_REPORT_ID = "builtin-daily-report"
const BUILTIN_IDS = new Set([BUILTIN_DAILY_LEADS_ID, BUILTIN_DAILY_REPORT_ID])
const COMPOSER_DEFAULT_SENTINEL = "__composer_default__"

type ActiveTab = "leads" | "reports" | "tasks"
type LeadFilter = "all" | "pending" | "videos" | "commented" | "skipped"
type SchedulePreset = "daily9" | "weekdays9" | "every6h" | "manual" | "custom"

const PRESET_CRON: Record<Exclude<SchedulePreset, "custom">, string | null> = {
  daily9: "0 9 * * *",
  weekdays9: "0 9 * * 1-5",
  every6h: "0 */6 * * *",
  manual: null,
}

function detectPreset(cronExpr: string | null): SchedulePreset {
  if (!cronExpr) return "manual"
  const norm = cronExpr.trim()
  if (norm === "0 9 * * *") return "daily9"
  if (norm === "0 9 * * 1-5") return "weekdays9"
  if (norm === "0 */6 * * *") return "every6h"
  return "custom"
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
  const [reports, setReports] = useState<DesktopReportRecord[]>([])
  const [summary, setSummary] = useState<DesktopDaySummary>({
    day: formatLocalDay(),
    leads: 0,
    videos: 0,
    comments: 0,
    skipped: 0,
  })
  const [folders, setFolders] = useState<string[]>([])
  const [gmailStatus, setGmailStatus] = useState<DesktopGmailStatus | null>(null)
  const [connectingGmail, setConnectingGmail] = useState(false)
  const [loading, setLoading] = useState(true)
  const [creatingLeadId, setCreatingLeadId] = useState<string | null>(null)
  const [deliveringReportId, setDeliveringReportId] = useState<string | null>(null)
  const [liveLogs, setLiveLogs] = useState<Record<string, { text: string; lastTool?: string }>>({})

  // Comment log modal state
  const [commentLead, setCommentLead] = useState<DesktopLeadRecord | null>(null)
  const [actualComment, setActualComment] = useState("")
  const [commentUrl, setCommentUrl] = useState("")
  const [commentNotes, setCommentNotes] = useState("")

  // Automation edit / create modal state
  const [editingTask, setEditingTask] = useState<DesktopAutomation | "new" | null>(null)
  const [taskName, setTaskName] = useState("")
  const [taskKind, setTaskKind] = useState<DesktopTaskKind>("general")
  const [taskModel, setTaskModel] = useState<string>(COMPOSER_DEFAULT_SENTINEL)
  const [taskPreset, setTaskPreset] = useState<SchedulePreset>("daily9")
  const [taskCron, setTaskCron] = useState("0 9 * * *")
  const [taskEnabled, setTaskEnabled] = useState(true)
  const [taskWakeCatchup, setTaskWakeCatchup] = useState(true)
  const [taskIncludeGit, setTaskIncludeGit] = useState(false)
  const [taskEmailEnabled, setTaskEmailEnabled] = useState(false)
  const [taskEmailTo, setTaskEmailTo] = useState("")
  const [taskEmailMode, setTaskEmailMode] = useState<"send" | "draft">("send")
  const [taskWebhookUrl, setTaskWebhookUrl] = useState("")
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

  const refreshReports = useCallback(async () => {
    if (!bridge?.automations?.listReports) return
    const list = await bridge.automations.listReports(30)
    setReports(list)
  }, [bridge])

  const refreshAll = useCallback(async () => {
    if (!bridge?.automations || !bridge?.leads) {
      setLoading(false)
      return
    }
    try {
      const [tasksList, runsList, leadsList, sum, reportList, folderList, gmail] = await Promise.all([
        bridge.automations.list(),
        bridge.automations.listRuns(undefined, 25),
        bridge.leads.list(day),
        bridge.leads.summary(day),
        bridge.automations.listReports?.(30) ?? Promise.resolve([]),
        bridge.files?.listAuthorizedFolders() ?? Promise.resolve([]),
        bridge.gmail?.getStatus() ?? Promise.resolve(null),
      ])
      setAutomations(tasksList)
      setRuns(runsList)
      setLeads(leadsList)
      setSummary(sum)
      setReports(reportList)
      setFolders(folderList)
      setGmailStatus(gmail)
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
    if (!bridge?.gmail) return
    return bridge.gmail.onChanged((next) => setGmailStatus(next))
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
        void refreshReports()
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
  }, [automations, bridge, day, refreshLeads, refreshReports, t])

  const runningRunByTask = useMemo(() => {
    const map = new Map<string, DesktopAutomationRun>()
    for (const r of runs) {
      if (r.status === "running") map.set(r.taskId, r)
    }
    return map
  }, [runs])

  const activeRuns = useMemo(() => runs.filter((r) => r.status === "running"), [runs])

  const leadsTask = useMemo(
    () => automations.find((a) => a.id === BUILTIN_DAILY_LEADS_ID) ?? automations.find((a) => a.kind === "leads") ?? null,
    [automations],
  )

  const reportTask = useMemo(
    () => automations.find((a) => a.id === BUILTIN_DAILY_REPORT_ID) ?? automations.find((a) => a.kind === "daily_report") ?? null,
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
      setTaskKind("general")
      setTaskModel(COMPOSER_DEFAULT_SENTINEL)
      setTaskPreset("daily9")
      setTaskCron("0 9 * * *")
      setTaskEnabled(true)
      setTaskWakeCatchup(true)
      setTaskIncludeGit(false)
      setTaskEmailEnabled(false)
      setTaskEmailTo("")
      setTaskEmailMode("send")
      setTaskWebhookUrl("")
      setTaskPrompt("")
    } else {
      setTaskName(task.name)
      setTaskKind(task.kind)
      setTaskModel(task.model ?? COMPOSER_DEFAULT_SENTINEL)
      const preset = detectPreset(task.cronExpr)
      setTaskPreset(preset)
      setTaskCron(task.cronExpr ?? "0 9 * * *")
      setTaskEnabled(task.enabled)
      setTaskWakeCatchup(task.catchUpOnWake)
      setTaskIncludeGit(task.includeGit)
      setTaskEmailEnabled(Boolean(task.delivery?.emailEnabled))
      setTaskEmailTo(task.delivery?.emailTo ?? "")
      setTaskEmailMode(task.delivery?.emailMode === "draft" ? "draft" : "send")
      setTaskWebhookUrl(task.delivery?.webhookUrl ?? "")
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
    const cronExpr =
      taskPreset === "custom" ? taskCron.trim() || null : PRESET_CRON[taskPreset]
    const resolvedModel = taskModel === COMPOSER_DEFAULT_SENTINEL ? null : taskModel
    const providerId =
      resolvedModel?.startsWith("cli:agy:")
        ? "agy"
        : resolvedModel?.startsWith("cli:claude-code:")
          ? "claude-code"
          : "rookie"
    const hasDelivery = taskEmailEnabled || Boolean(taskWebhookUrl.trim())
    const payload: DesktopAutomationInput = {
      ...(editingTask && editingTask !== "new" ? { id: editingTask.id } : {}),
      name,
      kind: taskKind,
      providerId,
      model: resolvedModel,
      prompt,
      enabled: taskEnabled,
      cronExpr,
      catchUpOnWake: taskWakeCatchup,
      includeGit: taskIncludeGit,
      delivery: hasDelivery
        ? {
            emailEnabled: taskEmailEnabled,
            emailTo: taskEmailTo.trim() || null,
            emailMode: taskEmailMode,
            webhookUrl: taskWebhookUrl.trim() || null,
          }
        : null,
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
        providerId: task.providerId,
        prompt: task.prompt,
        model: task.model,
        timeoutSec: task.timeoutSec,
        enabled: nextEnabled,
        cronExpr: task.cronExpr,
        timezone: task.timezone,
        catchUpOnWake: task.catchUpOnWake,
        includeGit: task.includeGit,
        delivery: task.delivery,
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

  const handleCopyReport = async (report: DesktopReportRecord) => {
    try {
      await navigator.clipboard.writeText(report.markdown)
      toast.success(t("automations.actions.copiedMarkdown"))
    } catch {
      toast.error(t("common.requestFailed"))
    }
  }

  const handleDownloadReport = (report: DesktopReportRecord) => {
    const blob = new Blob([report.markdown], { type: "text/markdown;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `rookie-report-${report.day}.md`
    a.click()
    URL.revokeObjectURL(url)
  }

  const handleDeliverReport = async (report: DesktopReportRecord) => {
    if (!bridge?.automations?.deliverReport) return
    setDeliveringReportId(report.id)
    try {
      const updated = await bridge.automations.deliverReport(report.id)
      setReports((prev) => prev.map((r) => (r.id === updated.id ? updated : r)))
      if (updated.deliveryError) {
        toast.error(updated.deliveryError)
      } else {
        toast.success(t("automations.actions.deliveredSuccess"))
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setDeliveringReportId(null)
    }
  }

  const handleDeleteReport = async (reportId: string) => {
    if (!bridge?.automations?.deleteReport) return
    try {
      await bridge.automations.deleteReport(reportId)
      setReports((prev) => prev.filter((r) => r.id !== reportId))
      toast.success(t("automations.report.deleted"))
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

  const handleRemoveFolder = async (folder: string) => {
    if (!bridge?.files) return
    try {
      const next = await bridge.files.removeAuthorizedFolder(folder)
      setFolders(next)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    }
  }

  const handleQuickConnectGmail = async () => {
    if (!bridge?.gmail) return
    setConnectingGmail(true)
    try {
      const next = await bridge.gmail.connect()
      setGmailStatus(next)
      toast.success(t("automations.gmail.connectedToast", { email: next.email ?? "Gmail" }))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setConnectingGmail(false)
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

  const primaryTask = tab === "reports" ? reportTask ?? leadsTask : leadsTask ?? reportTask
  const primaryRunning = primaryTask ? runningRunByTask.get(primaryTask.id) : undefined
  const isToday = day === formatLocalDay()

  const scheduleSelectOptions: SelectOption[] = [
    { value: "daily9", label: t("automations.task.scheduleDaily9"), description: "0 9 * * *" },
    { value: "weekdays9", label: t("automations.task.scheduleWeekdays9"), description: "0 9 * * 1-5" },
    { value: "every6h", label: t("automations.task.scheduleEvery6h"), description: "0 */6 * * *" },
    { value: "manual", label: t("automations.task.scheduleManual") },
    { value: "custom", label: t("automations.task.scheduleCustom") },
  ]

  const kindLabel = (kind: DesktopTaskKind) =>
    kind === "leads"
      ? t("automations.task.kindLeads")
      : kind === "daily_report"
        ? t("automations.task.kindDailyReport")
        : t("automations.task.kindGeneral")

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-6 py-7">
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
          {primaryTask ? (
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
                onClick={() => void handleRunTask(primaryTask)}
              >
                {tab === "reports"
                  ? t("automations.actions.generateReport")
                  : t("automations.actions.runNow")}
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

      {/* Live running strip */}
      {activeRuns.length > 0 ? (
        <div className="flex flex-col gap-3">
          {activeRuns.map((run) => {
            const task = automations.find((a) => a.id === run.taskId)
            const log = liveLogs[run.id]
            return (
              <Card key={run.id}>
                <CardHeader
                  title={
                    <span className="flex flex-wrap items-center gap-2">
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
                      icon={<Square className="size-3" />}
                      onClick={() => void handleCancelRun(run.id)}
                    >
                      {t("automations.actions.stopRun")}
                    </Button>
                  }
                />
                {log?.text ? (
                  <CardContent>
                    <pre className="max-h-36 overflow-y-auto whitespace-pre-wrap rounded-lg bg-muted/50 p-3 font-mono text-[11px] leading-relaxed text-muted-foreground">
                      {log.text}
                    </pre>
                  </CardContent>
                ) : null}
              </Card>
            )
          })}
        </div>
      ) : null}

      {/* Summary KPI Row */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: t("automations.stats.leads"), value: summary.leads },
          { label: t("automations.stats.videos"), value: summary.videos },
          { label: t("automations.stats.commented"), value: summary.comments },
          { label: t("automations.stats.skipped"), value: summary.skipped },
        ].map((stat) => (
          <Card key={stat.label}>
            <CardContent className="py-3.5">
              <div className="text-[11px] font-medium text-muted-foreground">{stat.label}</div>
              <div className="mt-1 text-2xl font-semibold tracking-tight text-foreground tabular-nums">
                {stat.value}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Tabs + Date Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-subtle pb-2">
        <SegmentedControl<ActiveTab>
          variant="underline"
          size="md"
          value={tab}
          onChange={setTab}
          options={[
            {
              value: "leads",
              label: t("automations.tabs.leads"),
              count: summary.leads,
            },
            {
              value: "reports",
              label: t("automations.tabs.reports"),
              count: reports.length,
            },
            {
              value: "tasks",
              label: t("automations.tabs.tasks"),
              count: automations.length,
            },
          ]}
        />

        {tab === "leads" ? (
          <div className="flex items-center gap-1.5">
            <IconButton
              variant="ghost"
              size="sm"
              icon={<ChevronLeft className="size-4" />}
              label={t("automations.date.prevDay")}
              onClick={() => setDay((d) => shiftDay(d, -1))}
            />
            <TextField
              type="date"
              size="sm"
              value={day}
              aria-label={t("automations.tabs.leads")}
              className="w-[144px]"
              onChange={(e) => {
                if (/^\d{4}-\d{2}-\d{2}$/.test(e.target.value)) setDay(e.target.value)
              }}
            />
            <IconButton
              variant="ghost"
              size="sm"
              icon={<ChevronRight className="size-4" />}
              label={t("automations.date.nextDay")}
              onClick={() => setDay((d) => shiftDay(d, 1))}
            />
            {!isToday ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setDay(formatLocalDay())}
              >
                {t("automations.date.today")}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* TAB 1: Today's Leads */}
      {tab === "leads" ? (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SegmentedControl<LeadFilter>
              variant="buttons"
              size="sm"
              value={leadFilter}
              onChange={setLeadFilter}
              options={[
                { value: "all", label: t("automations.filters.all") },
                { value: "pending", label: t("automations.filters.pending") },
                { value: "videos", label: t("automations.filters.videos") },
                { value: "commented", label: t("automations.filters.commented") },
                { value: "skipped", label: t("automations.filters.skipped") },
              ]}
            />
          </div>

          {!loading && filteredLeads.length === 0 ? (
            <EmptyState
              icon={<Clapperboard className="size-6" />}
              title={t("automations.lead.emptyTitle", { day })}
              text={t("automations.lead.emptyText")}
              action={
                leadsTask && !runningRunByTask.get(leadsTask.id) ? (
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
                <Card key={lead.id} className={cn(lead.skipped && "opacity-60")}>
                  <CardHeader
                    title={
                      <span className="flex flex-wrap items-center gap-2">
                        <span>{lead.productName}</span>
                        {lead.platform ? <Badge tone="neutral">{lead.platform}</Badge> : null}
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
      ) : tab === "reports" ? (
        /* TAB 2: Daily Reports & General Task Artifacts */
        <div className="flex flex-col gap-4">
          {!loading && reports.length === 0 ? (
            <EmptyState
              icon={<FileText className="size-6" />}
              title={t("automations.report.emptyTitle")}
              text={t("automations.report.emptyText")}
              action={
                reportTask && !runningRunByTask.get(reportTask.id) ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<Play className="size-3.5" />}
                    onClick={() => void handleRunTask(reportTask)}
                  >
                    {t("automations.actions.generateReport")}
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <div className="flex flex-col gap-3">
              {reports.map((report) => (
                <Card key={report.id}>
                  <CardHeader
                    icon={<FileText className="size-4 text-muted-foreground" />}
                    title={
                      <span className="flex flex-wrap items-center gap-2">
                        <span>{report.title}</span>
                        <Badge tone="neutral">{report.day}</Badge>
                        {report.deliveredEmail ? (
                          <Badge tone="success" dot>
                            {t("automations.report.deliveredEmail")}
                          </Badge>
                        ) : null}
                        {report.deliveredWebhook ? (
                          <Badge tone="success" dot>
                            {t("automations.report.deliveredWebhook")}
                          </Badge>
                        ) : null}
                      </span>
                    }
                    description={formatShortTime(report.createdAt)}
                    action={
                      <div className="flex items-center gap-1.5">
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={<Copy className="size-3.5" />}
                          onClick={() => void handleCopyReport(report)}
                        >
                          {t("automations.actions.copyMarkdown")}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={<Download className="size-3.5" />}
                          onClick={() => handleDownloadReport(report)}
                        >
                          {t("automations.actions.downloadMarkdown")}
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          loading={deliveringReportId === report.id}
                          icon={<Share2 className="size-3.5" />}
                          onClick={() => void handleDeliverReport(report)}
                        >
                          {t("automations.actions.deliverReport")}
                        </Button>
                        <IconButton
                          variant="ghost"
                          size="sm"
                          icon={<Trash2 className="size-3.5" />}
                          label={t("common.delete")}
                          onClick={() => void handleDeleteReport(report.id)}
                        />
                      </div>
                    }
                  />
                  <CardContent className="flex flex-col gap-2">
                    {report.deliveryError ? (
                      <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                        {report.deliveryError}
                      </div>
                    ) : null}
                    <pre className="max-h-[420px] overflow-y-auto whitespace-pre-wrap rounded-lg border border-subtle bg-background/70 p-4 font-sans text-[13px] leading-relaxed text-foreground">
                      {report.markdown}
                    </pre>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </div>
      ) : (
        /* TAB 3: Automations, Runs & Authorized Local Media Folders */
        <div className="flex flex-col gap-6">
          {/* Automations List */}
          <div className="flex flex-col gap-3">
            {automations.map((task) => {
              const running = runningRunByTask.get(task.id)
              const isBuiltin = BUILTIN_IDS.has(task.id)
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
                        {task.cronExpr ? (
                          <Badge tone={task.enabled ? "info" : "neutral"} dot={task.enabled}>
                            {task.cronExpr}
                          </Badge>
                        ) : (
                          <Badge tone="neutral">{t("automations.task.manualOnly")}</Badge>
                        )}
                        {task.delivery?.emailEnabled ? (
                          <Badge tone="neutral">{t("automations.task.badgeEmail")}</Badge>
                        ) : null}
                        {task.delivery?.webhookUrl ? (
                          <Badge tone="neutral">{t("automations.task.badgeWebhook")}</Badge>
                        ) : null}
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
                        <span className="text-muted-foreground">
                          {formatShortTime(run.startedAt)}
                        </span>
                      </div>
                    )
                  })}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Native Gmail OAuth Connector */}
          <GmailConnectorCard onStatusChange={setGmailStatus} />

          {/* Authorized Local Media & Git Folders */}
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
              {t("automations.task.kindLabel")}
            </span>
            <SegmentedControl<DesktopTaskKind>
              size="sm"
              variant="tray"
              value={taskKind}
              onChange={setTaskKind}
              options={[
                { value: "leads", label: t("automations.task.kindLeads") },
                { value: "daily_report", label: t("automations.task.kindDailyReport") },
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
            value={taskPreset}
            options={scheduleSelectOptions}
            onChange={(val) => {
              const preset = val as SchedulePreset
              setTaskPreset(preset)
              if (preset !== "custom" && PRESET_CRON[preset]) {
                setTaskCron(PRESET_CRON[preset]!)
              }
            }}
          />

          {taskPreset === "custom" ? (
            <TextField
              label={t("automations.task.cronLabel")}
              value={taskCron}
              onChange={(e) => setTaskCron(e.target.value)}
              placeholder={t("automations.task.cronPlaceholder")}
            />
          ) : null}

          <Card>
            <CardContent className="flex flex-col gap-3 py-3">
              {taskPreset !== "manual" ? (
                <>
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
                </>
              ) : null}
              <Switch
                size="sm"
                placement="end"
                label={t("automations.task.includeGitLabel")}
                description={t("automations.task.includeGitDesc")}
                checked={taskIncludeGit}
                onChange={(e) => setTaskIncludeGit(e.target.checked)}
              />
            </CardContent>
          </Card>

          {taskKind !== "leads" ? (
            <Card>
              <CardHeader title={t("automations.task.deliveryTitle")} titleAs="h4" />
              <CardContent className="flex flex-col gap-3">
                <Switch
                  size="sm"
                  placement="end"
                  label={t("automations.task.deliveryEmailLabel")}
                  description={t("automations.task.deliveryEmailDesc")}
                  checked={taskEmailEnabled}
                  onChange={(e) => setTaskEmailEnabled(e.target.checked)}
                />
                {taskEmailEnabled ? (
                  <div className="flex flex-col gap-3 rounded-lg border border-subtle bg-background/70 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs text-muted-foreground">
                        {gmailStatus?.connected && gmailStatus.email
                          ? t("automations.gmail.connectedAs", { email: gmailStatus.email })
                          : t("automations.gmail.connectRequiredHint")}
                      </span>
                      {!gmailStatus?.connected ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          loading={connectingGmail}
                          icon={<ExternalLink className="size-3.5" />}
                          onClick={() => void handleQuickConnectGmail()}
                        >
                          {t("automations.gmail.connect")}
                        </Button>
                      ) : null}
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <span className="text-xs font-medium text-foreground">
                        {t("automations.task.deliveryEmailModeLabel")}
                      </span>
                      <SegmentedControl<"send" | "draft">
                        size="sm"
                        variant="tray"
                        value={taskEmailMode}
                        onChange={setTaskEmailMode}
                        options={[
                          { value: "send", label: t("automations.task.deliveryEmailModeSend") },
                          { value: "draft", label: t("automations.task.deliveryEmailModeDraft") },
                        ]}
                      />
                    </div>
                    <TextField
                      label={t("automations.task.deliveryEmailToLabel")}
                      optional
                      value={taskEmailTo}
                      onChange={(e) => setTaskEmailTo(e.target.value)}
                      placeholder={t("automations.task.deliveryEmailToPlaceholder")}
                    />
                  </div>
                ) : null}
                <TextField
                  label={t("automations.task.deliveryWebhookLabel")}
                  optional
                  value={taskWebhookUrl}
                  onChange={(e) => setTaskWebhookUrl(e.target.value)}
                  placeholder={t("automations.task.deliveryWebhookPlaceholder")}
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
