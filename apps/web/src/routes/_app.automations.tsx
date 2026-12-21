import { useCallback, useEffect, useMemo, useState } from "react"
import { createFileRoute, useNavigate } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { useStudioHeader } from "@/components/StudioHeaderContext"
import { Badge } from "@/components/ui/badge-clean"
import { Button } from "@/components/ui/button-clean"
import { Dialog } from "@/components/ui/dialog-clean"
import { EmptyState } from "@/components/ui/empty-state-clean"
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Copy,
  ExternalLink,
  FolderOpen,
  Globe,
  History,
  Pencil,
  Play,
  Plus,
  Square,
  Trash2,
  Workflow,
  X,
} from "@/components/ui/icons"
import { SegmentedControl } from "@/components/ui/segmented-control-clean"
import { Switch } from "@/components/ui/switch-clean"
import { TextArea } from "@/components/ui/text-area-clean"
import { TextField } from "@/components/ui/text-field-clean"
import { apiFetch } from "@/lib/api"
import {
  desktopBridge,
  useDesktopShell,
  type DesktopAutomation,
  type DesktopAutomationInput,
  type DesktopAutomationRun,
  type DesktopDaySummary,
  type DesktopLeadRecord,
  type DesktopProviderId,
} from "@/lib/desktop"
import { cn } from "@/lib/utils"

export const Route = createFileRoute("/_app/automations")({
  component: AutomationsPage,
})

const BUILTIN_DAILY_LEADS_ID = "builtin-daily-leads"

type ActiveTab = "leads" | "tasks"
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

function AutomationsPage() {
  const { t } = useTranslation()
  const { isDesktop } = useDesktopShell()
  const navigate = useNavigate()
  const bridge = desktopBridge()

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
  const [loading, setLoading] = useState(true)
  const [creatingLeadId, setCreatingLeadId] = useState<string | null>(null)
  const [liveLogs, setLiveLogs] = useState<Record<string, { text: string; lastTool?: string }>>({})

  // Comment log modal state
  const [commentLead, setCommentLead] = useState<DesktopLeadRecord | null>(null)
  const [commentUrl, setCommentUrl] = useState("")
  const [commentNotes, setCommentNotes] = useState("")

  // Automation edit / create modal state
  const [editingTask, setEditingTask] = useState<DesktopAutomation | "new" | null>(null)
  const [taskName, setTaskName] = useState("")
  const [taskProvider, setTaskProvider] = useState<DesktopProviderId>("agy")
  const [taskPreset, setTaskPreset] = useState<SchedulePreset>("daily9")
  const [taskCron, setTaskCron] = useState("0 9 * * *")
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
      const [tasksList, runsList, leadsList, sum, folderList] = await Promise.all([
        bridge.automations.list(),
        bridge.automations.listRuns(undefined, 25),
        bridge.leads.list(day),
        bridge.leads.summary(day),
        bridge.files?.listAuthorizedFolders() ?? Promise.resolve([]),
      ])
      setAutomations(tasksList)
      setRuns(runsList)
      setLeads(leadsList)
      setSummary(sum)
      setFolders(folderList)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setLoading(false)
    }
  }, [bridge, day, t])

  useEffect(() => {
    void refreshAll()
  }, [refreshAll])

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

  const primaryTask = useMemo(
    () => automations.find((a) => a.id === BUILTIN_DAILY_LEADS_ID) ?? automations[0] ?? null,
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

  const openTaskModal = (task: DesktopAutomation | "new") => {
    setEditingTask(task)
    if (task === "new") {
      setTaskName("")
      setTaskProvider("agy")
      setTaskPreset("daily9")
      setTaskCron("0 9 * * *")
      setTaskEnabled(true)
      setTaskWakeCatchup(true)
      setTaskPrompt("")
    } else {
      setTaskName(task.name)
      setTaskProvider(task.providerId)
      const preset = detectPreset(task.cronExpr)
      setTaskPreset(preset)
      setTaskCron(task.cronExpr ?? "0 9 * * *")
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
    const cronExpr =
      taskPreset === "custom" ? taskCron.trim() || null : PRESET_CRON[taskPreset]
    const payload: DesktopAutomationInput = {
      ...(editingTask && editingTask !== "new" ? { id: editingTask.id } : {}),
      name,
      kind: "leads",
      providerId: taskProvider,
      prompt,
      enabled: taskEnabled,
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
    setCommentUrl(lead.commentUrl ?? "")
    setCommentNotes(lead.notes ?? "")
  }

  const handleSaveCommentLog = async () => {
    if (!commentLead || !bridge?.leads) return
    try {
      const updated = await bridge.leads.update(commentLead.id, {
        commented: true,
        skipped: false,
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
          icon={<Workflow className="size-6" />}
          title={t("automations.desktopOnlyTitle")}
          text={t("automations.desktopOnlyText")}
        />
      </div>
    )
  }

  const primaryRunning = primaryTask ? runningRunByTask.get(primaryTask.id) : undefined
  const isToday = day === formatLocalDay()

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

      {/* Live running strip */}
      {activeRuns.length > 0 ? (
        <div className="rounded-xl border border-subtle bg-foreground/[0.025] p-4">
          {activeRuns.map((run) => {
            const task = automations.find((a) => a.id === run.taskId)
            const log = liveLogs[run.id]
            return (
              <div key={run.id} className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <Badge tone="info" live>
                      {t("automations.task.liveStreamTitle")}
                    </Badge>
                    <span className="text-[13px] font-medium text-foreground">
                      {task?.name ?? run.taskId}
                    </span>
                    {log?.lastTool ? (
                      <span className="text-xs text-muted-foreground">
                        · {t("automations.task.liveToolStep", { tool: log.lastTool })}
                      </span>
                    ) : null}
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<Square className="size-3" />}
                    onClick={() => void handleCancelRun(run.id)}
                  >
                    {t("automations.actions.stopRun")}
                  </Button>
                </div>
                {log?.text ? (
                  <pre className="max-h-36 overflow-y-auto whitespace-pre-wrap rounded-lg bg-background/80 p-3 font-mono text-[11px] leading-relaxed text-muted-foreground">
                    {log.text}
                  </pre>
                ) : null}
              </div>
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
          <div
            key={stat.label}
            className="rounded-xl border border-subtle bg-card/60 px-4 py-3.5"
          >
            <div className="text-[11px] font-medium text-muted-foreground">{stat.label}</div>
            <div className="mt-1 text-2xl font-semibold tracking-tight text-foreground tabular-nums">
              {stat.value}
            </div>
          </div>
        ))}
      </div>

      {/* Tabs + Date Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl<ActiveTab>
          variant="tray"
          size="sm"
          value={tab}
          onChange={setTab}
          options={[
            {
              value: "leads",
              label: t("automations.tabs.leads"),
              count: summary.leads,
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
            <Button
              variant="ghost"
              size="sm"
              aria-label={t("automations.date.prevDay")}
              onClick={() => setDay((d) => shiftDay(d, -1))}
            >
              <ChevronLeft className="size-4" />
            </Button>
            <input
              type="date"
              value={day}
              onChange={(e) => {
                if (/^\d{4}-\d{2}-\d{2}$/.test(e.target.value)) setDay(e.target.value)
              }}
              className="h-8 rounded-lg border border-subtle bg-background px-2.5 text-xs font-medium text-foreground"
            />
            <Button
              variant="ghost"
              size="sm"
              aria-label={t("automations.date.nextDay")}
              onClick={() => setDay((d) => shiftDay(d, 1))}
            >
              <ChevronRight className="size-4" />
            </Button>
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
            <div className="flex flex-wrap items-center gap-1.5">
              {(["all", "pending", "videos", "commented", "skipped"] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setLeadFilter(f)}
                  className={cn(
                    "rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                    leadFilter === f
                      ? "border-foreground/25 bg-foreground text-background"
                      : "border-subtle bg-transparent text-muted-foreground hover:text-foreground",
                  )}
                >
                  {t(`automations.filters.${f}`)}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-muted-foreground">{t("automations.lead.humanNotice")}</p>
          </div>

          {!loading && filteredLeads.length === 0 ? (
            <EmptyState
              icon={<Clapperboard className="size-6" />}
              title={t("automations.lead.emptyTitle", { day })}
              text={t("automations.lead.emptyText")}
              action={
                primaryTask && !primaryRunning ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<Play className="size-3.5" />}
                    onClick={() => void handleRunTask(primaryTask)}
                  >
                    {t("automations.actions.runNow")}
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <div className="flex flex-col gap-3">
              {filteredLeads.map((lead) => (
                <div
                  key={lead.id}
                  className={cn(
                    "rounded-xl border border-subtle bg-card/70 p-4 transition-opacity",
                    lead.skipped && "opacity-60",
                  )}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-[15px] font-semibold text-foreground">
                          {lead.productName}
                        </h3>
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
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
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
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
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
                    </div>
                  </div>

                  {lead.visualAngle ? (
                    <div className="mt-3 rounded-lg bg-foreground/[0.03] px-3 py-2 text-[13px] text-foreground/90">
                      <span className="mr-1.5 text-[11px] font-medium text-muted-foreground">
                        {t("automations.lead.visualAngle")}:
                      </span>
                      {lead.visualAngle}
                    </div>
                  ) : null}

                  <div className="mt-3 rounded-lg border border-subtle bg-background/70 p-3">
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

                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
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

                    <div className="flex items-center gap-1.5">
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
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        /* TAB 2: Automations, Runs & Authorized Local Media Folders */
        <div className="flex flex-col gap-6">
          {/* Automations List */}
          <div className="flex flex-col gap-3">
            {automations.map((task) => {
              const running = runningRunByTask.get(task.id)
              const isBuiltin = task.id === BUILTIN_DAILY_LEADS_ID
              return (
                <div
                  key={task.id}
                  className="rounded-xl border border-subtle bg-card/70 p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-[14px] font-semibold text-foreground">{task.name}</h3>
                        {isBuiltin ? (
                          <Badge tone="neutral">{t("automations.task.builtinBadge")}</Badge>
                        ) : null}
                        <Badge tone="neutral">{task.providerId}</Badge>
                        {task.cronExpr ? (
                          <Badge tone={task.enabled ? "info" : "neutral"} dot={task.enabled}>
                            {task.cronExpr}
                          </Badge>
                        ) : (
                          <Badge tone="neutral">{t("automations.task.manualOnly")}</Badge>
                        )}
                        {task.catchUpOnWake && task.cronExpr ? (
                          <Badge tone="neutral">{t("automations.task.wakeCatchup")}</Badge>
                        ) : null}
                      </div>
                      <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                        {task.prompt}
                      </p>
                      {task.enabled && task.nextRunAt ? (
                        <div className="mt-2 text-[11px] text-muted-foreground">
                          {t("automations.task.nextRun", {
                            time: formatShortTime(task.nextRunAt),
                          })}
                        </div>
                      ) : null}
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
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
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={t("automations.actions.deleteTask")}
                          onClick={() => void handleDeleteTask(task.id)}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </div>
              )
            })}
          </div>

          {/* Recent Runs */}
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              <History className="size-3.5" />
              <span>{t("automations.task.recentRunsTitle")}</span>
            </div>
            {runs.length === 0 ? (
              <div className="rounded-xl border border-subtle px-4 py-6 text-center text-xs text-muted-foreground">
                {t("automations.task.noRuns")}
              </div>
            ) : (
              <div className="divide-y divide-border/60 rounded-xl border border-subtle bg-card/50">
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
                        <Badge tone={tone} live={run.status === "running"} dot={run.status !== "running"}>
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
          </div>

          {/* Authorized Local Media Folders (Desktop native MCP tools) */}
          <div className="rounded-xl border border-subtle bg-card/50 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <h3 className="text-[13px] font-semibold text-foreground">
                  {t("automations.folders.title")}
                </h3>
                <p className="mt-1 text-xs text-muted-foreground">
                  {t("automations.folders.subtitle")}
                </p>
              </div>
              <Button
                variant="secondary"
                size="sm"
                icon={<FolderOpen className="size-3.5" />}
                onClick={() => void handlePickFolder()}
              >
                {t("automations.actions.addFolder")}
              </Button>
            </div>
            {folders.length === 0 ? (
              <p className="mt-3 text-xs text-muted-foreground">{t("automations.folders.empty")}</p>
            ) : (
              <div className="mt-3 flex flex-col gap-1.5">
                {folders.map((folder) => (
                  <div
                    key={folder}
                    className="flex items-center justify-between gap-2 rounded-lg border border-subtle bg-background/70 px-3 py-2 text-xs"
                  >
                    <span className="truncate font-mono text-foreground/90">{folder}</span>
                    <button
                      type="button"
                      onClick={() => void handleRemoveFolder(folder)}
                      className="shrink-0 text-muted-foreground hover:text-foreground"
                      aria-label={t("common.remove")}
                    >
                      <X className="size-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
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
            minRows={3}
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
        <div className="flex w-full max-w-lg flex-col gap-4 p-1">
          <TextField
            label={t("automations.task.nameLabel")}
            value={taskName}
            onChange={(e) => setTaskName(e.target.value)}
            placeholder={t("automations.task.namePlaceholder")}
          />

          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-foreground">
              {t("automations.task.providerLabel")}
            </span>
            <SegmentedControl<DesktopProviderId>
              size="sm"
              variant="tray"
              value={taskProvider}
              onChange={setTaskProvider}
              options={[
                { value: "agy", label: "Antigravity (agy)" },
                { value: "claude-code", label: "Claude Code" },
              ]}
            />
          </div>

          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-foreground">
              {t("automations.task.scheduleLabel")}
            </span>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ["daily9", "scheduleDaily9"],
                  ["weekdays9", "scheduleWeekdays9"],
                  ["every6h", "scheduleEvery6h"],
                  ["manual", "scheduleManual"],
                  ["custom", "scheduleCustom"],
                ] as const
              ).map(([preset, key]) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => {
                    setTaskPreset(preset)
                    if (preset !== "custom" && PRESET_CRON[preset]) {
                      setTaskCron(PRESET_CRON[preset]!)
                    }
                  }}
                  className={cn(
                    "rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors",
                    taskPreset === preset
                      ? "border-foreground/30 bg-foreground text-background"
                      : "border-subtle bg-transparent text-muted-foreground hover:text-foreground",
                  )}
                >
                  {t(`automations.task.${key}`)}
                </button>
              ))}
            </div>
            {taskPreset === "custom" ? (
              <TextField
                label={t("automations.task.cronLabel")}
                value={taskCron}
                onChange={(e) => setTaskCron(e.target.value)}
                placeholder={t("automations.task.cronPlaceholder")}
              />
            ) : null}
          </div>

          {taskPreset !== "manual" ? (
            <div className="flex flex-col gap-3 rounded-lg border border-subtle p-3">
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
            </div>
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
