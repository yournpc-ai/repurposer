import { useCallback, useEffect, useMemo, useState } from "react"
import { createFileRoute, useNavigate } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { useStudioHeader } from "@/components/StudioHeaderContext"
import {
  StudioSidePanelPortal,
  useOptionalStudioSidePanel,
} from "@/components/StudioSidePanelContext"
import { ModelBrandIcon } from "@/components/composer/ModelBrandIcons"
import { Badge, type BadgeTone } from "@/components/ui/badge-clean"
import { Button } from "@/components/ui/button-clean"
import { Card, CardContent } from "@/components/ui/card-clean"
import { EmptyState } from "@/components/ui/empty-state-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import {
  AlertCircle,
  ArrowRight,
  Clock,
  ExternalLink,
  FolderOpen,
  History,
  PanelRight,
  Play,
  Plus,
  RotateCcw,
  Square,
  Trash2,
  X,
} from "@/components/ui/icons"
import { SegmentedControl } from "@/components/ui/segmented-control-clean"
import { Select, type SelectOption } from "@/components/ui/select-clean"
import { Switch } from "@/components/ui/switch-clean"
import { TextArea } from "@/components/ui/text-area-clean"
import { TextField } from "@/components/ui/text-field-clean"
import { ThinkingLoader } from "@/components/ui/thinking-loader-clean"
import { useComposerModels } from "@/lib/composerModels"
import {
  desktopBridge,
  useDesktopShell,
  type DesktopAutomation,
  type DesktopAutomationInput,
  type DesktopAutomationPlatform,
  type DesktopAutomationRun,
  type DesktopCommunityBrowserStatus,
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
const COMPOSER_DEFAULT_SENTINEL = "__composer_default__"

const LOCAL_MEDIA_CAPABILITIES = [
  "desktop_probe_local_media",
  "desktop_extract_local_frames",
  "desktop_upload_local_file",
] as const

type AutomationsTab = "tasks" | "runs" | "folders"
type RunFilter = "all" | "running" | "succeeded" | "failed"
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
  if (model.startsWith("cli:claude-code:")) {
    return `Claude · ${model.slice("cli:claude-code:".length)}`
  }
  if (model.startsWith("local:")) {
    const parts = model.split(":")
    return `${parts[1]} · ${parts.slice(2).join(":")}`
  }
  return model
}

function runStatusMeta(status: DesktopAutomationRun["status"]): {
  tone: BadgeTone
  labelKey: string
} {
  switch (status) {
    case "running":
      return { tone: "info", labelKey: "automations.task.statusRunning" }
    case "succeeded":
      return { tone: "success", labelKey: "automations.task.statusSucceeded" }
    case "cancelled":
      return { tone: "neutral", labelKey: "automations.task.statusCancelled" }
    case "timed_out":
      return { tone: "danger", labelKey: "automations.task.statusTimedOut" }
    default:
      return { tone: "danger", labelKey: "automations.task.statusFailed" }
  }
}

function runTriggerLabelKey(trigger: DesktopAutomationRun["trigger"]): string {
  if (trigger === "cron") return "automations.task.triggerCron"
  if (trigger === "wake_catchup") return "automations.task.triggerWake"
  return "automations.task.triggerManual"
}

function snapTaskTime(hour: number, minute: number): string {
  const snappedMinute = minute >= 15 && minute < 45 ? "30" : "00"
  return `${pad2(hour)}:${snappedMinute}`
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
  const sidePanel = useOptionalStudioSidePanel()

  const headerSlot = useMemo(
    () => ({
      left: (
        <div className="flex items-center gap-2 px-1 text-[13px] font-medium text-foreground">
          <Clock className="size-4 text-muted-foreground" />
          <span>{t("automations.schedulerTitle")}</span>
        </div>
      ),
    }),
    [t],
  )
  useStudioHeader(headerSlot)

  const [automations, setAutomations] = useState<DesktopAutomation[]>([])
  const [runs, setRuns] = useState<DesktopAutomationRun[]>([])
  const [folders, setFolders] = useState<string[]>([])
  const [browserStatus, setBrowserStatus] =
    useState<DesktopCommunityBrowserStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [liveLogs, setLiveLogs] = useState<
    Record<string, { text: string; lastTool?: string }>
  >({})

  // Studio 3-column navigation & selection state
  const [activeTab, setActiveTab] = useState<AutomationsTab>("tasks")
  const [runFilter, setRunFilter] = useState<RunFilter>("all")
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)
  const [creatingNew, setCreatingNew] = useState(false)

  // Inline task workbench form state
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

  const populateFormForNew = useCallback(() => {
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
  }, [])

  const populateFormFromTask = useCallback((task: DesktopAutomation) => {
    setTaskName(task.name)
    setTaskKind(task.kind)
    setTaskPlatform(task.platform ?? "web")
    setTaskSearchQuery(task.searchQuery ?? "")
    setTaskModel(task.model ?? COMPOSER_DEFAULT_SENTINEL)
    const parsed = parseCronToSchedule(task.cronExpr)
    setTaskFreq(parsed.frequency)
    setTaskTime(snapTaskTime(parsed.hour, parsed.minute))
    setTaskWeekday(String(parsed.weekday))
    setTaskIntervalHours(String(parsed.intervalHours))
    setTaskEnabled(task.enabled)
    setTaskWakeCatchup(task.catchUpOnWake)
    setTaskPrompt(task.prompt)
  }, [])

  const refreshAll = useCallback(async () => {
    if (!bridge?.automations) {
      setLoading(false)
      return
    }
    try {
      const [tasksList, runsList, folderList, bStatus] = await Promise.all([
        bridge.automations.list(),
        bridge.automations.listRuns(undefined, 25),
        bridge.files?.listAuthorizedFolders() ?? Promise.resolve([]),
        bridge.browser?.getStatus().catch(() => null) ?? Promise.resolve(null),
      ])
      setAutomations(tasksList)
      setRuns(runsList)
      setFolders(folderList)
      setBrowserStatus(bStatus)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setLoading(false)
    }
  }, [bridge, t])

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
        setRuns((prev) =>
          [ev.run, ...prev.filter((r) => r.id !== ev.run.id)].slice(0, 30),
        )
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
        setRuns((prev) =>
          [ev.run, ...prev.filter((r) => r.id !== ev.run.id)].slice(0, 30),
        )
        const taskNameForToast =
          automations.find((a) => a.id === ev.run.taskId)?.name ??
          t("automations.schedulerTitle")
        if (ev.run.status === "succeeded") {
          toast.success(t("automations.task.runFinished", { name: taskNameForToast }))
        } else if (ev.run.status === "failed" || ev.run.status === "timed_out") {
          toast.error(
            ev.run.error || t("automations.task.runFailed", { name: taskNameForToast }),
          )
        }
      }
    })
  }, [automations, bridge, t])

  const runningRunByTask = useMemo(() => {
    const map = new Map<string, DesktopAutomationRun>()
    for (const r of runs) {
      if (r.status === "running") map.set(r.taskId, r)
    }
    return map
  }, [runs])

  const activeRuns = useMemo(() => runs.filter((r) => r.status === "running"), [runs])

  const runsByTask = useMemo(() => {
    const map = new Map<string, DesktopAutomationRun[]>()
    for (const r of runs) {
      const list = map.get(r.taskId)
      if (list) list.push(r)
      else map.set(r.taskId, [r])
    }
    for (const list of map.values()) {
      list.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
    }
    return map
  }, [runs])

  const latestRunByTask = useMemo(() => {
    const map = new Map<string, DesktopAutomationRun>()
    for (const [taskId, list] of runsByTask.entries()) {
      if (list[0]) map.set(taskId, list[0])
    }
    return map
  }, [runsByTask])

  const filteredRuns = useMemo(() => {
    if (runFilter === "all") return runs
    if (runFilter === "running") return runs.filter((r) => r.status === "running")
    if (runFilter === "succeeded") return runs.filter((r) => r.status === "succeeded")
    return runs.filter((r) => r.status === "failed" || r.status === "timed_out")
  }, [runFilter, runs])

  const runCounts = useMemo(() => {
    let running = 0
    let succeeded = 0
    let failed = 0
    for (const r of runs) {
      if (r.status === "running") running += 1
      else if (r.status === "succeeded") succeeded += 1
      else if (r.status === "failed" || r.status === "timed_out") failed += 1
    }
    return { all: runs.length, running, succeeded, failed }
  }, [runs])

  // Synchronously resolve the selected task (default to first task when not creating new)
  const effectiveSelectedTask = useMemo(() => {
    if (creatingNew) return null
    if (selectedTaskId) {
      const matched = automations.find((a) => a.id === selectedTaskId)
      if (matched) return matched
    }
    return automations[0] ?? null
  }, [automations, creatingNew, selectedTaskId])

  const effectiveSelectedRun = useMemo(() => {
    if (selectedRunId) {
      const inFiltered = filteredRuns.find((r) => r.id === selectedRunId)
      if (inFiltered) return inFiltered
      const inAll = runs.find((r) => r.id === selectedRunId)
      if (inAll && runFilter === "all") return inAll
    }
    return filteredRuns[0] ?? null
  }, [filteredRuns, runFilter, runs, selectedRunId])

  // Sync inline editor form whenever the selected task changes or updates from main process
  const syncTaskId = effectiveSelectedTask?.id ?? null
  const syncTaskUpdatedAt = effectiveSelectedTask?.updatedAt ?? null
  useEffect(() => {
    if (creatingNew) return
    const target = syncTaskId
      ? automations.find((a) => a.id === syncTaskId) ?? null
      : null
    if (target) {
      populateFormFromTask(target)
    }
  }, [automations, creatingNew, populateFormFromTask, syncTaskId, syncTaskUpdatedAt])

  const isDirty = useMemo(() => {
    if (creatingNew || !effectiveSelectedTask) return false
    const parsed = parseCronToSchedule(effectiveSelectedTask.cronExpr)
    const baselineModel = effectiveSelectedTask.model ?? COMPOSER_DEFAULT_SENTINEL
    const baselinePlatform = effectiveSelectedTask.platform ?? "web"
    const baselineQuery = effectiveSelectedTask.searchQuery ?? ""
    const baselineTime = snapTaskTime(parsed.hour, parsed.minute)
    return (
      taskName !== effectiveSelectedTask.name ||
      taskKind !== effectiveSelectedTask.kind ||
      taskPlatform !== baselinePlatform ||
      taskSearchQuery !== baselineQuery ||
      taskModel !== baselineModel ||
      taskFreq !== parsed.frequency ||
      taskTime !== baselineTime ||
      taskWeekday !== String(parsed.weekday) ||
      taskIntervalHours !== String(parsed.intervalHours) ||
      (taskFreq !== "manual" && taskEnabled !== effectiveSelectedTask.enabled) ||
      (taskFreq !== "manual" &&
        taskWakeCatchup !== effectiveSelectedTask.catchUpOnWake) ||
      taskPrompt !== effectiveSelectedTask.prompt
    )
  }, [
    creatingNew,
    effectiveSelectedTask,
    taskEnabled,
    taskFreq,
    taskIntervalHours,
    taskKind,
    taskModel,
    taskName,
    taskPlatform,
    taskPrompt,
    taskSearchQuery,
    taskTime,
    taskWakeCatchup,
    taskWeekday,
  ])

  const modelSelectOptions = useMemo<SelectOption[]>(() => {
    const homeModelId =
      composerModels.model ?? composerModels.catalog?.default_model ?? "DeepSeek-Flash"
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
        icon: (
          <ModelBrandIcon
            model={local.name || local.model}
            provider={local.provider}
            className="size-3.5"
          />
        ),
      })
    }
    return opts
  }, [composerModels.catalog, composerModels.localModels, composerModels.model, t])

  const handleStartNewTask = () => {
    setCreatingNew(true)
    setActiveTab("tasks")
    populateFormForNew()
    sidePanel?.setIsOpen(true)
  }

  const handleCancelNewTask = () => {
    setCreatingNew(false)
    if (automations[0]) {
      const target =
        (selectedTaskId && automations.find((a) => a.id === selectedTaskId)) ||
        automations[0]
      populateFormFromTask(target)
    }
  }

  const handleSelectTask = (task: DesktopAutomation) => {
    setCreatingNew(false)
    setSelectedTaskId(task.id)
    setActiveTab("tasks")
    populateFormFromTask(task)
    sidePanel?.setIsOpen(true)
  }

  const handleSelectRun = (run: DesktopAutomationRun) => {
    setCreatingNew(false)
    setSelectedRunId(run.id)
    setActiveTab("runs")
    sidePanel?.setIsOpen(true)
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
    const targetId = !creatingNew && effectiveSelectedTask ? effectiveSelectedTask.id : undefined
    const payload: DesktopAutomationInput = {
      ...(targetId ? { id: targetId } : {}),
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
        return exists
          ? prev.map((a) => (a.id === saved.id ? saved : a))
          : [...prev, saved]
      })
      setCreatingNew(false)
      setSelectedTaskId(saved.id)
      populateFormFromTask(saved)
      toast.success(t("automations.task.saved"))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setSavingTask(false)
    }
  }

  const handleToggleTaskEnabled = async (
    task: DesktopAutomation,
    nextEnabled: boolean,
  ) => {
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
      if (selectedTaskId === taskId) {
        setSelectedTaskId(null)
      }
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

  const goToOpsLeads = () => {
    void navigate({
      to: "/ops",
      search: { tab: "leads" } as never,
    })
  }

  const goToOps = () => {
    void navigate({ to: "/ops" })
  }

  const openRunConversation = (projectId: string, sessionId: string) => {
    void navigate({
      to: "/projects/$id",
      params: { id: projectId },
      search: { c: sessionId } as never,
    })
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

  const extConnected = Boolean(browserStatus?.extensionConnected)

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

  const platformLabel = (platform: DesktopAutomationPlatform | undefined) =>
    platform === "youtube"
      ? "YouTube"
      : platform === "x"
        ? "X"
        : t("automations.task.platformWeb")

  const selectedTaskLatestRun = effectiveSelectedTask
    ? latestRunByTask.get(effectiveSelectedTask.id) ?? null
    : null
  const selectedTaskRunning = effectiveSelectedTask
    ? runningRunByTask.get(effectiveSelectedTask.id) ?? null
    : null
  const selectedTaskRecentRuns = effectiveSelectedTask
    ? (runsByTask.get(effectiveSelectedTask.id) ?? []).slice(0, 3)
    : []
  const selectedTaskIsBuiltin = effectiveSelectedTask
    ? BUILTIN_IDS.has(effectiveSelectedTask.id)
    : false

  const selectedRunTask = effectiveSelectedRun
    ? automations.find((a) => a.id === effectiveSelectedRun.taskId) ?? null
    : null
  const selectedRunLiveText = effectiveSelectedRun
    ? liveLogs[effectiveSelectedRun.id]?.text || effectiveSelectedRun.outputText || ""
    : ""

  const renderTaskSidePanel = () => {
    if (!creatingNew && !effectiveSelectedTask) {
      return (
        <div className="flex h-full min-h-0 flex-col">
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-subtle px-4 py-3">
            <span className="text-[13px] font-semibold text-foreground">
              {t("automations.studio.inspectorTitle")}
            </span>
          </div>
          <div className="flex flex-1 items-center justify-center p-5">
            <EmptyState
              bare
              icon={<Clock className="size-5" />}
              title={t("automations.studio.inspectorTitle")}
              text={t("automations.studio.selectTaskHint")}
              action={
                <Button
                  variant="primary"
                  size="sm"
                  icon={<Plus className="size-3.5" />}
                  onClick={handleStartNewTask}
                >
                  {t("automations.actions.newTask")}
                </Button>
              }
            />
          </div>
        </div>
      )
    }

    const latestRunFailed =
      !creatingNew &&
      selectedTaskLatestRun != null &&
      (selectedTaskLatestRun.status === "failed" ||
        selectedTaskLatestRun.status === "timed_out")

    return (
      <div className="flex h-full min-h-0 flex-col">
        {/* Sticky Header */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-subtle px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-[13px] font-semibold text-foreground">
              {creatingNew
                ? t("automations.task.dialogCreateTitle")
                : effectiveSelectedTask!.name}
            </span>
            {!creatingNew && selectedTaskIsBuiltin ? (
              <Badge tone="neutral" className="shrink-0">
                {t("automations.task.builtinBadge")}
              </Badge>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {creatingNew ? (
              <Button variant="ghost" size="sm" onClick={handleCancelNewTask}>
                {t("common.cancel")}
              </Button>
            ) : (
              <>
                {selectedTaskRunning ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<Square className="size-3" />}
                    onClick={() => void handleCancelRun(selectedTaskRunning.id)}
                  >
                    {t("automations.actions.stopRun")}
                  </Button>
                ) : (
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<Play className="size-3" />}
                    onClick={() => void handleRunTask(effectiveSelectedTask!)}
                  >
                    {t("automations.actions.runNow")}
                  </Button>
                )}
                {!selectedTaskIsBuiltin ? (
                  <IconButton
                    variant="ghost"
                    size="sm"
                    icon={<Trash2 className="size-3.5" />}
                    label={t("automations.actions.deleteTask")}
                    onClick={() => void handleDeleteTask(effectiveSelectedTask!.id)}
                  />
                ) : null}
              </>
            )}
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4">
          {latestRunFailed && selectedTaskLatestRun ? (
            <div className="flex flex-col gap-2 rounded-xl border border-red-500/30 bg-red-500/[0.06] p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700 dark:text-red-300">
                  <AlertCircle className="size-3.5 shrink-0" />
                  <span>{t("automations.studio.latestRunFailedTitle")}</span>
                </span>
                <span className="text-[11px] text-red-700/75 dark:text-red-300/75">
                  {formatShortTime(selectedTaskLatestRun.startedAt)}
                </span>
              </div>
              {selectedTaskLatestRun.error ? (
                <pre className="whitespace-pre-wrap break-words font-mono text-[11.5px] leading-relaxed text-red-800 dark:text-red-200">
                  {selectedTaskLatestRun.error}
                </pre>
              ) : null}
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<RotateCcw className="size-3" />}
                  onClick={() => void handleRunTask(effectiveSelectedTask!)}
                >
                  {t("automations.studio.retryNow")}
                </Button>
                {selectedTaskLatestRun.projectId && selectedTaskLatestRun.sessionId ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<ExternalLink className="size-3" />}
                    onClick={() =>
                      openRunConversation(
                        selectedTaskLatestRun.projectId!,
                        selectedTaskLatestRun.sessionId!,
                      )
                    }
                  >
                    {t("automations.community.openConversation")}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}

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
            minRows={4}
            maxRows={10}
            value={taskPrompt}
            onChange={(e) => setTaskPrompt(e.target.value)}
            placeholder={t("automations.task.promptPlaceholder")}
          />

          {/* Recent Runs Mini-List */}
          {!creatingNew && selectedTaskRecentRuns.length > 0 ? (
            <div className="flex flex-col gap-2 border-t border-subtle pt-3">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <History className="size-3.5 text-muted-foreground" />
                  <span>{t("automations.studio.taskRecentRuns")}</span>
                </span>
              </div>
              <div className="flex flex-col gap-1.5">
                {selectedTaskRecentRuns.map((run) => {
                  const meta = runStatusMeta(run.status)
                  return (
                    <div
                      key={run.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => handleSelectRun(run)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault()
                          handleSelectRun(run)
                        }
                      }}
                      className="flex cursor-pointer flex-col gap-1 rounded-lg border border-subtle/80 bg-background/60 px-3 py-2 text-left transition-colors hover:border-subtle hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-offset-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <Badge
                          tone={meta.tone}
                          live={run.status === "running"}
                          dot={run.status !== "running"}
                        >
                          {t(meta.labelKey)}
                        </Badge>
                        <span className="text-[11px] text-muted-foreground tabular-nums">
                          {formatShortTime(run.startedAt)}
                        </span>
                      </div>
                      {run.error ? (
                        <p className="line-clamp-1 text-[11px] text-destructive">
                          {run.error}
                        </p>
                      ) : run.leadCount > 0 ? (
                        <span className="text-[11px] text-muted-foreground">
                          {t("automations.task.runLeadsCount", { count: run.leadCount })}
                        </span>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            </div>
          ) : null}
        </div>

        {/* Sticky Footer */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-subtle bg-background/80 px-4 py-3">
          {creatingNew ? (
            <Button variant="ghost" size="sm" onClick={handleCancelNewTask}>
              {t("common.cancel")}
            </Button>
          ) : isDirty ? (
            <Button
              variant="ghost"
              size="sm"
              icon={<RotateCcw className="size-3.5" />}
              onClick={() => populateFormFromTask(effectiveSelectedTask!)}
            >
              {t("automations.studio.resetEdits")}
            </Button>
          ) : (
            <span className="truncate text-[11.5px] text-muted-foreground">
              {formatHumanSchedule(effectiveSelectedTask!.cronExpr, t)}
            </span>
          )}
          <Button
            variant="primary"
            size="sm"
            loading={savingTask}
            disabled={!creatingNew && !isDirty}
            onClick={() => void handleSaveTask()}
          >
            {creatingNew
              ? t("automations.studio.createTask")
              : t("automations.studio.saveChanges")}
          </Button>
        </div>
      </div>
    )
  }

  const renderRunSidePanel = () => {
    const meta = effectiveSelectedRun ? runStatusMeta(effectiveSelectedRun.status) : null
    return (
      <div className="flex h-full min-h-0 flex-col">
        {/* Sticky Header */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-subtle px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-[13px] font-semibold text-foreground">
              {t("automations.studio.runInspectorTitle")}
            </span>
            {effectiveSelectedRun && meta ? (
              <Badge
                tone={meta.tone}
                live={effectiveSelectedRun.status === "running"}
                dot={effectiveSelectedRun.status !== "running"}
                className="shrink-0"
              >
                {t(meta.labelKey)}
              </Badge>
            ) : null}
          </div>
          {effectiveSelectedRun ? (
            <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
              {formatShortTime(effectiveSelectedRun.startedAt)}
            </span>
          ) : null}
        </div>

        {/* Scrollable Body */}
        <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4">
          {!effectiveSelectedRun ? (
            <div className="flex flex-1 items-center justify-center">
              <EmptyState
                bare
                icon={<History className="size-5" />}
                title={t("automations.studio.runInspectorTitle")}
                text={t("automations.studio.selectRunHint")}
              />
            </div>
          ) : (
            <>
              <Card>
                <CardContent className="flex flex-col gap-2.5 py-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[13px] font-semibold text-foreground">
                      {selectedRunTask?.name ?? effectiveSelectedRun.taskId}
                    </span>
                    <Badge tone="neutral" className="shrink-0">
                      {t(runTriggerLabelKey(effectiveSelectedRun.trigger))}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
                    <span className="inline-flex items-center gap-1.5 tabular-nums">
                      <Clock className="size-3.5 shrink-0" />
                      <span>
                        {formatShortTime(effectiveSelectedRun.startedAt)}
                        {effectiveSelectedRun.finishedAt
                          ? ` → ${formatShortTime(effectiveSelectedRun.finishedAt)}`
                          : ""}
                      </span>
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span>{t("automations.stats.leads")}:</span>
                      <span className="font-medium text-foreground tabular-nums">
                        {effectiveSelectedRun.leadCount}
                      </span>
                    </span>
                  </div>
                </CardContent>
              </Card>

              {effectiveSelectedRun.error ? (
                <div className="flex flex-col gap-2 rounded-xl border border-red-500/30 bg-red-500/[0.06] p-3.5">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700 dark:text-red-300">
                    <AlertCircle className="size-3.5 shrink-0" />
                    <span>{t("automations.studio.errorDetails")}</span>
                  </span>
                  <pre className="whitespace-pre-wrap break-words font-mono text-[11.5px] leading-relaxed text-red-800 dark:text-red-200">
                    {effectiveSelectedRun.error}
                  </pre>
                </div>
              ) : null}

              {selectedRunLiveText ? (
                <div className="flex flex-col gap-2">
                  <span className="text-xs font-semibold text-foreground">
                    {t("automations.studio.liveOutput")}
                  </span>
                  <pre className="max-h-96 overflow-y-auto whitespace-pre-wrap break-words rounded-xl border border-subtle bg-muted/40 p-3 font-mono text-[11.5px] leading-relaxed text-foreground/85">
                    {selectedRunLiveText}
                  </pre>
                </div>
              ) : null}
            </>
          )}
        </div>

        {/* Sticky Footer */}
        {effectiveSelectedRun ? (
          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-subtle bg-background/80 px-4 py-3">
            {effectiveSelectedRun.status === "running" ? (
              <Button
                variant="secondary"
                size="sm"
                icon={<Square className="size-3.5" />}
                onClick={() => void handleCancelRun(effectiveSelectedRun.id)}
              >
                {t("automations.actions.stopRun")}
              </Button>
            ) : selectedRunTask ? (
              <Button
                variant="secondary"
                size="sm"
                icon={<Play className="size-3.5" />}
                onClick={() => void handleRunTask(selectedRunTask)}
              >
                {t("automations.studio.rerunTask")}
              </Button>
            ) : (
              <span />
            )}
            {effectiveSelectedRun.projectId && effectiveSelectedRun.sessionId ? (
              <Button
                variant="primary"
                size="sm"
                icon={<ExternalLink className="size-3.5" />}
                onClick={() =>
                  openRunConversation(
                    effectiveSelectedRun.projectId!,
                    effectiveSelectedRun.sessionId!,
                  )
                }
              >
                {t("automations.community.openConversation")}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    )
  }

  const renderFoldersSidePanel = () => (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-subtle px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[13px] font-semibold text-foreground">
            {t("automations.studio.foldersInspectorTitle")}
          </span>
          {folders.length > 0 ? <Badge tone="neutral">{folders.length}</Badge> : null}
        </div>
      </div>
      <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4">
        <Card>
          <CardContent className="flex flex-col gap-3 py-3.5">
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t("automations.studio.foldersInspectorDesc")}
            </p>
            <div className="flex flex-col gap-1.5">
              {LOCAL_MEDIA_CAPABILITIES.map((cap) => (
                <div
                  key={cap}
                  className="rounded-lg border border-subtle/80 bg-muted/30 px-2.5 py-1.5 font-mono text-[11.5px] text-foreground/85"
                >
                  {cap}
                </div>
              ))}
            </div>
          </CardContent>
        </Card>

        <Button
          variant="primary"
          size="sm"
          icon={<FolderOpen className="size-3.5" />}
          onClick={() => void handlePickFolder()}
        >
          {t("automations.actions.addFolder")}
        </Button>
      </div>
    </div>
  )

  return (
    <div className="rookie-semantic-badges flex h-full min-h-0 w-full flex-col overflow-hidden bg-background">
      {/* Sleek 52px Top Command Bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-subtle px-5 py-2.5">
        <SegmentedControl<AutomationsTab>
          size="sm"
          variant="tray"
          kind="tabs"
          aria-label={t("automations.schedulerTitle")}
          value={activeTab}
          onChange={(next) => {
            setActiveTab(next)
            if (next !== "tasks") setCreatingNew(false)
          }}
          options={[
            {
              value: "tasks",
              label: t("automations.studio.tabTasks"),
              badge: automations.length > 0 ? automations.length : undefined,
            },
            {
              value: "runs",
              label: t("automations.studio.tabRuns"),
              badge:
                activeRuns.length > 0
                  ? activeRuns.length
                  : runs.length > 0
                    ? runs.length
                    : undefined,
            },
            {
              value: "folders",
              label: t("automations.studio.tabFolders"),
              badge: folders.length > 0 ? folders.length : undefined,
            },
          ]}
        />

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" onClick={goToOps}>
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className={cn(
                  "size-1.5 rounded-full",
                  extConnected ? "bg-emerald-500" : "bg-muted-foreground/50",
                )}
              />
              <span>
                {extConnected
                  ? t("automations.studio.chromeReady")
                  : t("automations.studio.chromeOffline")}
              </span>
            </span>
          </Button>

          <Button
            variant="ghost"
            size="sm"
            icon={<ArrowRight className="size-3.5" />}
            onClick={goToOpsLeads}
          >
            {t("automations.actions.viewLeadsInOps")}
          </Button>

          <Button
            variant="primary"
            size="sm"
            icon={<Plus className="size-3.5" />}
            onClick={handleStartNewTask}
          >
            {t("automations.actions.newTask")}
          </Button>

          {sidePanel?.hasContent ? (
            <IconButton
              variant={sidePanel.isOpen ? "secondary" : "ghost"}
              size="sm"
              icon={<PanelRight className="size-3.5" />}
              label={t("automations.studio.inspectorTitle")}
              aria-pressed={sidePanel.isOpen}
              onClick={() => sidePanel.toggleOpen()}
            />
          ) : null}
        </div>
      </div>

      {/* Center Main Canvas */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {/* Live Active Runs Strip */}
        {activeRuns.length > 0 ? (
          <div className="flex shrink-0 flex-col gap-2 border-b border-subtle bg-muted/20 px-5 py-2.5">
            {activeRuns.map((run) => {
              const task = automations.find((a) => a.id === run.taskId)
              const log = liveLogs[run.id]
              const phaseLabel = log?.lastTool
                ? t("automations.task.liveToolStep", { tool: log.lastTool })
                : t("automations.task.liveStreamTitle")
              return (
                <Card
                  key={run.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => handleSelectRun(run)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault()
                      handleSelectRun(run)
                    }
                  }}
                  className="cursor-pointer flex-row items-center justify-between gap-3 px-3.5 py-2 transition-colors hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-offset-1"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <ThinkingLoader
                      size="sm"
                      variant="plain"
                      phases={[phaseLabel]}
                      phase={0}
                    />
                    <Badge tone="info" live className="shrink-0">
                      {t("automations.task.statusRunning")}
                    </Badge>
                    <span className="truncate text-[12.5px] font-semibold text-foreground">
                      {task?.name ?? run.taskId}
                    </span>
                    {log?.lastTool ? (
                      <span className="hidden truncate font-mono text-[11px] text-muted-foreground sm:inline">
                        {log.lastTool}
                      </span>
                    ) : null}
                  </div>
                  <div
                    className="shrink-0"
                    onClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => e.stopPropagation()}
                  >
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<Square className="size-3" />}
                      onClick={() => void handleCancelRun(run.id)}
                    >
                      {t("automations.actions.stopRun")}
                    </Button>
                  </div>
                </Card>
              )
            })}
          </div>
        ) : null}

        {/* Tab: Scheduled Tasks */}
        {activeTab === "tasks" ? (
          <div className="flex flex-1 flex-col gap-2.5 overflow-y-auto p-5">
            {!loading && automations.length === 0 ? (
              <div className="flex flex-1 items-center justify-center py-8">
                <EmptyState
                  icon={<Clock className="size-6" />}
                  title={t("automations.task.emptyTitle")}
                  text={t("automations.task.emptyText")}
                  action={
                    <Button
                      variant="primary"
                      size="sm"
                      icon={<Plus className="size-3.5" />}
                      onClick={handleStartNewTask}
                    >
                      {t("automations.actions.newTask")}
                    </Button>
                  }
                />
              </div>
            ) : (
              automations.map((task) => {
                const running = runningRunByTask.get(task.id)
                const latestRun = latestRunByTask.get(task.id)
                const latestMeta = latestRun ? runStatusMeta(latestRun.status) : null
                const isBuiltin = BUILTIN_IDS.has(task.id)
                const isSelected =
                  !creatingNew && effectiveSelectedTask?.id === task.id
                const isScheduledEnabled = Boolean(task.cronExpr && task.enabled)

                return (
                  <div
                    key={task.id}
                    role="button"
                    tabIndex={0}
                    aria-pressed={isSelected}
                    onClick={() => handleSelectTask(task)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault()
                        handleSelectTask(task)
                      }
                    }}
                    className={cn(
                      "flex cursor-pointer items-start justify-between gap-4 rounded-xl border px-4 py-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-1",
                      isSelected
                        ? "border-foreground/35 bg-card shadow-sm ring-1 ring-foreground/10"
                        : "border-subtle/80 bg-card/40 hover:border-subtle hover:bg-muted/35",
                    )}
                  >
                    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                      {/* Top row */}
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex items-center gap-1.5">
                          <span
                            aria-hidden="true"
                            className={cn(
                              "size-2 shrink-0 rounded-full",
                              running
                                ? "bg-sky-500"
                                : isScheduledEnabled
                                  ? "bg-emerald-500"
                                  : "bg-muted-foreground/40",
                            )}
                          />
                          <Clock className="size-3.5 shrink-0 text-muted-foreground" />
                          <span className="truncate text-[13.5px] font-semibold text-foreground">
                            {task.name}
                          </span>
                        </span>
                        {isBuiltin ? (
                          <Badge tone="neutral">
                            {t("automations.task.builtinBadge")}
                          </Badge>
                        ) : null}
                        <Badge tone="neutral">{platformLabel(task.platform)}</Badge>
                        <Badge tone="neutral">{kindLabel(task.kind)}</Badge>
                        <Badge tone="neutral">
                          <span className="inline-flex items-center gap-1.5">
                            <ModelBrandIcon
                              model={
                                task.model ??
                                composerModels.model ??
                                composerModels.catalog?.default_model ??
                                "DeepSeek-Flash"
                              }
                              provider={
                                task.providerId === "rookie"
                                  ? undefined
                                  : task.providerId
                              }
                              className="size-3"
                            />
                            <span>
                              {shortModelLabel(
                                task.model,
                                t("automations.task.modelComposerDefaultBadge"),
                              )}
                            </span>
                          </span>
                        </Badge>
                        <Badge
                          tone={isScheduledEnabled ? "info" : "neutral"}
                          dot={isScheduledEnabled}
                        >
                          {formatHumanSchedule(task.cronExpr, t)}
                        </Badge>
                      </div>

                      {/* Middle row: 1-line truncated prompt */}
                      <p className="line-clamp-1 text-xs leading-relaxed text-muted-foreground">
                        {task.prompt}
                      </p>

                      {/* Bottom meta row: latest run status + next run */}
                      {(latestRun && latestMeta) || (task.enabled && task.nextRunAt) ? (
                        <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11.5px] text-muted-foreground">
                          {latestRun && latestMeta ? (
                            <span className="inline-flex min-w-0 items-center gap-1.5">
                              <Badge
                                tone={latestMeta.tone}
                                live={latestRun.status === "running"}
                                dot={latestRun.status !== "running"}
                              >
                                {t(latestMeta.labelKey)}
                              </Badge>
                              {latestRun.error ? (
                                <span className="max-w-sm truncate text-destructive">
                                  {latestRun.error}
                                </span>
                              ) : null}
                            </span>
                          ) : null}
                          {task.enabled && task.nextRunAt ? (
                            <span className="tabular-nums">
                              {t("automations.task.nextRun", {
                                time: formatShortTime(task.nextRunAt),
                              })}
                            </span>
                          ) : null}
                        </div>
                      ) : null}
                    </div>

                    {/* Right controls */}
                    <div
                      className="flex shrink-0 items-center gap-2 pt-0.5"
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => e.stopPropagation()}
                    >
                      {task.cronExpr ? (
                        <Switch
                          size="sm"
                          checked={task.enabled}
                          aria-label={t("automations.task.enabledLabel")}
                          onChange={(e) =>
                            void handleToggleTaskEnabled(task, e.target.checked)
                          }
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
                    </div>
                  </div>
                )
              })
            )}
          </div>
        ) : null}

        {/* Tab: Run History */}
        {activeTab === "runs" ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-subtle px-5 py-2.5">
              <SegmentedControl<RunFilter>
                size="sm"
                variant="tray"
                aria-label={t("automations.studio.tabRuns")}
                value={runFilter}
                onChange={setRunFilter}
                options={[
                  {
                    value: "all",
                    label: t("automations.studio.filterAll"),
                    count: runCounts.all > 0 ? runCounts.all : undefined,
                  },
                  {
                    value: "running",
                    label: t("automations.studio.filterRunning"),
                    count: runCounts.running > 0 ? runCounts.running : undefined,
                  },
                  {
                    value: "succeeded",
                    label: t("automations.studio.filterSucceeded"),
                    count: runCounts.succeeded > 0 ? runCounts.succeeded : undefined,
                  },
                  {
                    value: "failed",
                    label: t("automations.studio.filterFailed"),
                    count: runCounts.failed > 0 ? runCounts.failed : undefined,
                  },
                ]}
              />
            </div>

            <div className="flex flex-1 flex-col gap-2 overflow-y-auto p-5">
              {filteredRuns.length === 0 ? (
                <div className="flex flex-1 items-center justify-center py-8">
                  <EmptyState
                    icon={<History className="size-6" />}
                    title={t("automations.task.noRuns")}
                    text={t("automations.studio.selectRunHint")}
                  />
                </div>
              ) : (
                filteredRuns.map((run) => {
                  const task = automations.find((a) => a.id === run.taskId)
                  const meta = runStatusMeta(run.status)
                  const isSelected = effectiveSelectedRun?.id === run.id
                  return (
                    <div
                      key={run.id}
                      role="button"
                      tabIndex={0}
                      aria-pressed={isSelected}
                      onClick={() => handleSelectRun(run)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault()
                          handleSelectRun(run)
                        }
                      }}
                      className={cn(
                        "flex cursor-pointer flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-left text-xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-1",
                        isSelected
                          ? "border-foreground/35 bg-card shadow-sm ring-1 ring-foreground/10"
                          : "border-subtle/80 bg-card/40 hover:border-subtle hover:bg-muted/35",
                      )}
                    >
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                        <Badge
                          tone={meta.tone}
                          live={run.status === "running"}
                          dot={run.status !== "running"}
                        >
                          {t(meta.labelKey)}
                        </Badge>
                        <span className="truncate font-semibold text-foreground">
                          {task?.name ?? run.taskId}
                        </span>
                        <Badge tone="neutral">
                          {t(runTriggerLabelKey(run.trigger))}
                        </Badge>
                        {run.leadCount > 0 ? (
                          <span className="text-muted-foreground tabular-nums">
                            {t("automations.task.runLeadsCount", {
                              count: run.leadCount,
                            })}
                          </span>
                        ) : null}
                        {run.error ? (
                          <span className="max-w-md truncate text-destructive">
                            {run.error}
                          </span>
                        ) : null}
                      </div>

                      <div
                        className="flex shrink-0 items-center gap-2"
                        onClick={(e) => e.stopPropagation()}
                        onKeyDown={(e) => e.stopPropagation()}
                      >
                        {run.projectId && run.sessionId ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            icon={<ExternalLink className="size-3" />}
                            onClick={() =>
                              openRunConversation(run.projectId!, run.sessionId!)
                            }
                          >
                            {t("automations.community.openConversation")}
                          </Button>
                        ) : null}
                        <span className="text-muted-foreground tabular-nums">
                          {formatShortTime(run.startedAt)}
                        </span>
                      </div>
                    </div>
                  )
                })
              )}
            </div>
          </div>
        ) : null}

        {/* Tab: Authorized Local Media Folders */}
        {activeTab === "folders" ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-subtle px-5 py-3">
              <div className="flex min-w-0 items-center gap-2">
                <FolderOpen className="size-4 shrink-0 text-muted-foreground" />
                <span className="truncate text-[13px] font-semibold text-foreground">
                  {t("automations.folders.title")}
                </span>
                {folders.length > 0 ? (
                  <Badge tone="neutral">{folders.length}</Badge>
                ) : null}
              </div>
              <Button
                variant="primary"
                size="sm"
                icon={<FolderOpen className="size-3.5" />}
                onClick={() => void handlePickFolder()}
              >
                {t("automations.actions.addFolder")}
              </Button>
            </div>

            <div className="flex flex-1 flex-col gap-2 overflow-y-auto p-5">
              {folders.length === 0 ? (
                <div className="flex flex-1 items-center justify-center py-8">
                  <EmptyState
                    icon={<FolderOpen className="size-6" />}
                    title={t("automations.folders.title")}
                    text={t("automations.folders.empty")}
                    action={
                      <Button
                        variant="primary"
                        size="sm"
                        icon={<FolderOpen className="size-3.5" />}
                        onClick={() => void handlePickFolder()}
                      >
                        {t("automations.actions.addFolder")}
                      </Button>
                    }
                  />
                </div>
              ) : (
                folders.map((folder) => (
                  <div
                    key={folder}
                    className="flex items-center justify-between gap-3 rounded-xl border border-subtle/80 bg-card/40 px-4 py-2.5 text-xs"
                  >
                    <span className="truncate font-mono text-foreground/90">
                      {folder}
                    </span>
                    <IconButton
                      variant="ghost"
                      size="sm"
                      icon={<X className="size-3.5" />}
                      label={t("common.remove")}
                      onClick={() => void handleRemoveFolder(folder)}
                    />
                  </div>
                ))
              )}
            </div>
          </div>
        ) : null}
      </div>

      {/* Native Floating Right Sidebar (matches /ops and Chat WorkbenchPane) */}
      <StudioSidePanelPortal fallbackClassName="lg:w-[420px] xl:w-[440px]">
        {activeTab === "tasks" || creatingNew
          ? renderTaskSidePanel()
          : activeTab === "runs"
            ? renderRunSidePanel()
            : renderFoldersSidePanel()}
      </StudioSidePanelPortal>
    </div>
  )
}
