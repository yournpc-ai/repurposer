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
import { EmptyState } from "@/components/ui/empty-state-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import {
  AlertCircle,
  ArrowRight,
  Clock,
  ExternalLink,
  FolderOpen,
  Globe,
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

const ROW_DIVIDER_CLASS =
  "relative rounded-[10px] transition-colors [&:not(:first-child)]:before:pointer-events-none [&:not(:first-child)]:before:absolute [&:not(:first-child)]:before:top-0 [&:not(:first-child)]:before:right-2.5 [&:not(:first-child)]:before:left-2.5 [&:not(:first-child)]:before:h-px [&:not(:first-child)]:before:bg-border/45 [&:not(:first-child)]:before:transition-opacity [&:hover]:before:opacity-0 [&[data-open=true]]:before:opacity-0 [&:hover+*]:before:opacity-0 [&[data-open=true]+*]:before:opacity-0"

const ICON_TILE_CLASS =
  "grid size-[22px] shrink-0 place-items-center rounded-[6px] bg-background text-muted-foreground shadow-[0_0_0_0.5px_rgba(0,0,0,0.09),0_1px_1.5px_rgba(0,0,0,0.06)] dark:shadow-[0_0_0_0.5px_rgba(255,255,255,0.12),0_1px_1.5px_rgba(0,0,0,0.35)]"

const ICON_TILE_LG_CLASS =
  "grid size-[26px] shrink-0 place-items-center rounded-[7px] bg-background text-muted-foreground shadow-[0_0_0_0.5px_rgba(0,0,0,0.09),0_1px_1.5px_rgba(0,0,0,0.06)] dark:shadow-[0_0_0_0.5px_rgba(255,255,255,0.12),0_1px_1.5px_rgba(0,0,0,0.35)]"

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
  const { t, i18n } = useTranslation()
  const isZh = i18n.language.startsWith("zh")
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

  const summary = useMemo(() => {
    let activeScheduled = 0
    let manual = 0
    let running = 0
    let failed = 0
    let firstFailedTask: DesktopAutomation | null = null

    for (const task of automations) {
      const isRunning = runningRunByTask.has(task.id)
      const latest = latestRunByTask.get(task.id)
      const isFailed =
        latest != null && (latest.status === "failed" || latest.status === "timed_out")

      if (isFailed && !firstFailedTask) {
        firstFailedTask = task
      }

      if (isRunning) {
        running += 1
      } else if (isFailed) {
        failed += 1
      } else if (task.cronExpr && task.enabled) {
        activeScheduled += 1
      } else {
        manual += 1
      }
    }

    return {
      total: automations.length,
      activeScheduled,
      manual,
      running,
      failed,
      firstFailedTask,
    }
  }, [automations, latestRunByTask, runningRunByTask])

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

  const renderStatusPill = (run: DesktopAutomationRun | undefined) => {
    if (!run) {
      return <span className="text-[12px] text-muted-foreground/60 tabular-nums">--</span>
    }
    const meta = runStatusMeta(run.status)
    if (run.status === "running") {
      return (
        <span className="inline-flex h-5 items-center gap-1.5 rounded-[6px] bg-sky-500/12 px-1.5 text-[11.5px] font-medium whitespace-nowrap text-sky-700 dark:text-sky-300">
          <span className="size-1.5 rounded-full bg-sky-500" aria-hidden="true" />
          <span>{t(meta.labelKey)}</span>
        </span>
      )
    }
    if (run.status === "failed" || run.status === "timed_out") {
      return (
        <span className="inline-flex h-5 items-center rounded-[6px] bg-red-500/10 px-1.5 text-[11.5px] font-medium whitespace-nowrap text-red-700 dark:text-red-400">
          {t(meta.labelKey)}
        </span>
      )
    }
    if (run.status === "succeeded") {
      return (
        <span className="inline-flex h-5 items-center rounded-[6px] bg-emerald-500/10 px-1.5 text-[11.5px] font-medium whitespace-nowrap text-emerald-700 dark:text-emerald-400">
          {t(meta.labelKey)}
        </span>
      )
    }
    return (
      <span className="inline-flex h-5 items-center rounded-[6px] bg-foreground/[0.055] px-1.5 text-[11.5px] font-medium whitespace-nowrap text-muted-foreground">
        {t(meta.labelKey)}
      </span>
    )
  }

  const renderTaskSidePanel = () => {
    if (!creatingNew && !effectiveSelectedTask) {
      return (
        <div className="flex h-full min-h-0 flex-col">
          <div className="flex shrink-0 items-center gap-2.5 border-b border-border/45 px-5 py-3.5">
            <span className={ICON_TILE_LG_CLASS}>
              <Clock className="size-3.5" />
            </span>
            <span className="text-[13px] font-medium text-foreground">
              {t("automations.studio.inspectorTitle")}
            </span>
          </div>
          <div className="flex flex-1 items-center justify-center px-5 py-8">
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

    const activePlatform = creatingNew
      ? taskPlatform
      : effectiveSelectedTask!.platform ?? "web"

    return (
      <div className="flex h-full min-h-0 flex-col">
        {/* Sticky flat header */}
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border/45 px-5 py-3.5">
          <div className="flex min-w-0 items-start gap-2.5">
            <span className={cn(ICON_TILE_LG_CLASS, "mt-0.5")}>
              {activePlatform === "web" ? (
                <Globe className="size-3.5" />
              ) : (
                <Clock className="size-3.5" />
              )}
            </span>
            <div className="grid min-w-0 gap-0.5">
              <div className="flex min-w-0 items-center gap-2">
                <h2 className="truncate text-[13px] font-medium leading-5 text-foreground">
                  {creatingNew
                    ? t("automations.task.dialogCreateTitle")
                    : effectiveSelectedTask!.name}
                </h2>
                {!creatingNew && selectedTaskIsBuiltin ? (
                  <Badge tone="neutral" className="shrink-0">
                    {t("automations.task.builtinBadge")}
                  </Badge>
                ) : null}
              </div>
              <span className="truncate text-[12px] leading-4 text-muted-foreground">
                {creatingNew
                  ? `${platformLabel(taskPlatform)} · ${kindLabel(taskKind)}`
                  : `${platformLabel(effectiveSelectedTask!.platform)} · ${formatHumanSchedule(effectiveSelectedTask!.cronExpr, t)}`}
              </span>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {creatingNew ? (
              <Button variant="ghost" size="sm" onClick={handleCancelNewTask}>
                {t("common.cancel")}
              </Button>
            ) : (
              <>
                {selectedTaskRunning ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<Square className="size-3" />}
                    onClick={() => void handleCancelRun(selectedTaskRunning.id)}
                  >
                    {t("automations.actions.stopRun")}
                  </Button>
                ) : (
                  <Button
                    variant="ghost"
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

        {/* Scrollable flat body */}
        <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-5 py-4">
          {latestRunFailed && selectedTaskLatestRun ? (
            <div className="flex flex-col gap-2 rounded-[10px] bg-red-500/[0.07] px-3.5 py-3">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-red-700 dark:text-red-300">
                  <AlertCircle className="size-3.5 shrink-0" />
                  <span>{t("automations.studio.latestRunFailedTitle")}</span>
                </span>
                <span className="text-[11px] text-red-700/75 tabular-nums dark:text-red-300/75">
                  {formatShortTime(selectedTaskLatestRun.startedAt)}
                </span>
              </div>
              {selectedTaskLatestRun.error ? (
                <pre className="whitespace-pre-wrap break-words font-mono text-[11.5px] leading-relaxed text-red-800 dark:text-red-200">
                  {selectedTaskLatestRun.error}
                </pre>
              ) : null}
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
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

          {/* Section 1: Identity & Source */}
          <div className="flex flex-col gap-3.5">
            <TextField
              label={t("automations.task.nameLabel")}
              value={taskName}
              onChange={(e) => setTaskName(e.target.value)}
              placeholder={t("automations.task.namePlaceholder")}
            />

            <div className="flex flex-col gap-1.5">
              <span className="text-[12px] font-medium text-muted-foreground">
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
              <span className="text-[12px] font-medium text-muted-foreground">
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
          </div>

          {/* Section 2: Model & Schedule */}
          <div className="flex flex-col gap-3.5 border-t border-border/45 pt-4">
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
              <div className="flex flex-col gap-3 pt-1">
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
          </div>

          {/* Section 3: Prompt */}
          <div className="border-t border-border/45 pt-4">
            <TextArea
              label={t("automations.task.promptLabel")}
              minRows={4}
              maxRows={10}
              value={taskPrompt}
              onChange={(e) => setTaskPrompt(e.target.value)}
              placeholder={t("automations.task.promptPlaceholder")}
            />
          </div>

          {/* Recent Runs for this Task */}
          {!creatingNew && selectedTaskRecentRuns.length > 0 ? (
            <div className="flex flex-col gap-2 border-t border-border/45 pt-4">
              <span className="text-[12px] font-medium text-muted-foreground">
                {t("automations.studio.taskRecentRuns")}
              </span>
              <div className="flex flex-col">
                {selectedTaskRecentRuns.map((run) => (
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
                    className={cn(
                      ROW_DIVIDER_CLASS,
                      "flex cursor-pointer flex-col gap-1 px-2.5 py-2 text-left hover:bg-foreground/[0.03] focus-visible:outline-2 focus-visible:outline-offset-[-2px]",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      {renderStatusPill(run)}
                      <span className="text-[11px] text-muted-foreground tabular-nums">
                        {formatShortTime(run.startedAt)}
                      </span>
                    </div>
                    {run.error ? (
                      <p className="line-clamp-1 text-[11.5px] text-red-700 dark:text-red-400">
                        {run.error}
                      </p>
                    ) : run.leadCount > 0 ? (
                      <span className="text-[11.5px] text-muted-foreground tabular-nums">
                        {t("automations.task.runLeadsCount", { count: run.leadCount })}
                      </span>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>

        {/* Sticky flat footer */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border/45 px-5 py-3">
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

  const renderRunSidePanel = () => (
    <div className="flex h-full min-h-0 flex-col">
      {/* Sticky flat header */}
      <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border/45 px-5 py-3.5">
        <div className="flex min-w-0 items-start gap-2.5">
          <span
            className={cn(
              ICON_TILE_LG_CLASS,
              "mt-0.5",
              effectiveSelectedRun &&
                (effectiveSelectedRun.status === "failed" ||
                  effectiveSelectedRun.status === "timed_out") &&
                "text-red-600 dark:text-red-400",
            )}
          >
            {effectiveSelectedRun &&
            (effectiveSelectedRun.status === "failed" ||
              effectiveSelectedRun.status === "timed_out") ? (
              <AlertCircle className="size-3.5" />
            ) : (
              <History className="size-3.5" />
            )}
          </span>
          <div className="grid min-w-0 gap-0.5">
            <span className="truncate text-[13px] font-medium leading-5 text-foreground">
              {effectiveSelectedRun
                ? selectedRunTask?.name ?? effectiveSelectedRun.taskId
                : t("automations.studio.runInspectorTitle")}
            </span>
            {effectiveSelectedRun ? (
              <span className="text-[12px] text-muted-foreground tabular-nums">
                {formatShortTime(effectiveSelectedRun.startedAt)}
              </span>
            ) : null}
          </div>
        </div>
        {effectiveSelectedRun ? (
          <div className="shrink-0 pt-0.5">{renderStatusPill(effectiveSelectedRun)}</div>
        ) : null}
      </div>

      {/* Scrollable flat body */}
      <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-5 py-4">
        {!effectiveSelectedRun ? (
          <div className="flex flex-1 items-center justify-center py-8">
            <EmptyState
              bare
              icon={<History className="size-5" />}
              title={t("automations.studio.runInspectorTitle")}
              text={t("automations.studio.selectRunHint")}
            />
          </div>
        ) : (
          <>
            <dl className="grid grid-cols-[76px_minmax(0,1fr)] items-start gap-y-2 text-[12.5px] leading-5">
              <dt className="text-muted-foreground">{isZh ? "触发" : "Trigger"}</dt>
              <dd className="text-foreground">
                {t(runTriggerLabelKey(effectiveSelectedRun.trigger))}
              </dd>

              <dt className="text-muted-foreground">{isZh ? "时间" : "Window"}</dt>
              <dd className="text-foreground tabular-nums">
                {formatShortTime(effectiveSelectedRun.startedAt)}
                {effectiveSelectedRun.finishedAt
                  ? ` → ${formatShortTime(effectiveSelectedRun.finishedAt)}`
                  : ""}
              </dd>

              <dt className="text-muted-foreground">{t("automations.stats.leads")}</dt>
              <dd className="font-medium text-foreground tabular-nums">
                {effectiveSelectedRun.leadCount}
              </dd>
            </dl>

            {effectiveSelectedRun.error ? (
              <div className="flex flex-col gap-2 rounded-[10px] bg-red-500/[0.07] px-3.5 py-3">
                <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-red-700 dark:text-red-300">
                  <AlertCircle className="size-3.5 shrink-0" />
                  <span>{t("automations.studio.errorDetails")}</span>
                </span>
                <pre className="whitespace-pre-wrap break-words font-mono text-[11.5px] leading-relaxed text-red-800 dark:text-red-200">
                  {effectiveSelectedRun.error}
                </pre>
              </div>
            ) : null}

            {selectedRunLiveText ? (
              <div className="flex flex-col gap-2 border-t border-border/45 pt-4">
                <span className="text-[12px] font-medium text-muted-foreground">
                  {t("automations.studio.liveOutput")}
                </span>
                <pre className="max-h-96 overflow-y-auto whitespace-pre-wrap break-words rounded-[10px] bg-foreground/[0.03] px-3.5 py-3 font-mono text-[11.5px] leading-relaxed text-foreground/85">
                  {selectedRunLiveText}
                </pre>
              </div>
            ) : null}
          </>
        )}
      </div>

      {/* Sticky flat footer */}
      {effectiveSelectedRun ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border/45 px-5 py-3">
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

  const renderFoldersSidePanel = () => (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2.5 border-b border-border/45 px-5 py-3.5">
        <span className={ICON_TILE_LG_CLASS}>
          <FolderOpen className="size-3.5" />
        </span>
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[13px] font-medium text-foreground">
            {t("automations.studio.foldersInspectorTitle")}
          </span>
          {folders.length > 0 ? (
            <span className="text-[12px] text-muted-foreground tabular-nums">
              {folders.length}
            </span>
          ) : null}
        </div>
      </div>

      <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-5 py-4">
        <p className="text-[12.5px] leading-relaxed text-muted-foreground">
          {t("automations.studio.foldersInspectorDesc")}
        </p>

        <div className="flex flex-col border-t border-border/45 pt-3">
          {LOCAL_MEDIA_CAPABILITIES.map((cap) => (
            <div
              key={cap}
              className="flex min-h-[38px] items-center border-b border-border/40 px-1 font-mono text-[11.5px] text-foreground/85 last:border-b-0"
            >
              {cap}
            </div>
          ))}
        </div>

        <div>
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
    </div>
  )

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-background">
      {/* Top Command Bar */}
      <div className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-border/40 px-5">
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

        <div className="flex items-center gap-1.5">
          <Button variant="ghost" size="sm" onClick={goToOps}>
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className={cn(
                  "size-1.5 rounded-full",
                  extConnected ? "bg-emerald-500" : "bg-muted-foreground/45",
                )}
              />
              <span className="hidden sm:inline">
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

          {sidePanel?.hasContent && !sidePanel.isOpen ? (
            <IconButton
              variant="ghost"
              size="sm"
              icon={<PanelRight className="size-3.5" />}
              label={t("automations.studio.inspectorTitle")}
              aria-pressed={false}
              onClick={() => sidePanel.setIsOpen(true)}
            />
          ) : null}
        </div>
      </div>

      {/* Center Main Scroll Area */}
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 pt-3.5 pb-10">
        {/* Top 6px Segmented Summary Bar (agent-guardrails .ui-agd-sum aesthetic) */}
        <section className="grid gap-2.5 px-2.5">
          <div className="flex items-center gap-2 text-[13px] leading-5 text-muted-foreground">
            <span className="min-w-0 truncate">
              <strong className="font-medium text-foreground tabular-nums">
                {summary.total}
              </strong>{" "}
              {t("automations.studio.tabTasks").toLowerCase()}
              <span className="mx-1.5 text-muted-foreground/45">·</span>
              <strong className="font-medium text-foreground tabular-nums">
                {summary.activeScheduled}
              </strong>{" "}
              {isZh ? "启用定时" : "scheduled"}
              {runCounts.all > 0 ? (
                <>
                  <span className="mx-1.5 text-muted-foreground/45">·</span>
                  <strong className="font-medium text-foreground tabular-nums">
                    {runCounts.succeeded}
                  </strong>{" "}
                  {isZh ? "近期成功" : "succeeded"}
                </>
              ) : null}
            </span>

            {summary.failed > 0 && summary.firstFailedTask ? (
              <Button
                variant="ghost"
                size="sm"
                className="ml-auto h-5! shrink-0 rounded-[6px]! bg-red-500/10! px-2! text-[11.5px]! font-medium! text-red-700! hover:bg-red-500/16! dark:text-red-400!"
                onClick={() => handleSelectTask(summary.firstFailedTask!)}
              >
                {t("automations.studio.latestRunFailedTitle")}
              </Button>
            ) : null}
          </div>

          <div
            className="flex h-1.5 gap-[2px] overflow-hidden rounded-[3px] bg-foreground/[0.04]"
            aria-hidden="true"
          >
            {summary.activeScheduled > 0 ? (
              <span
                className="min-w-[2px] rounded-[1.5px] bg-emerald-600/80 transition-all duration-500 dark:bg-emerald-400/85"
                style={{ flexGrow: summary.activeScheduled, flexBasis: 0 }}
              />
            ) : null}
            {summary.manual > 0 ? (
              <span
                className="min-w-[2px] rounded-[1.5px] bg-foreground/[0.13] transition-all duration-500"
                style={{ flexGrow: summary.manual, flexBasis: 0 }}
              />
            ) : null}
            {summary.running > 0 ? (
              <span
                className="min-w-[2px] rounded-[1.5px] bg-sky-500 transition-all duration-500"
                style={{ flexGrow: summary.running, flexBasis: 0 }}
              />
            ) : null}
            {summary.failed > 0 ? (
              <span
                className="min-w-[2px] rounded-[1.5px] bg-red-500 transition-all duration-500"
                style={{ flexGrow: summary.failed, flexBasis: 0 }}
              />
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-muted-foreground">
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span
                aria-hidden="true"
                className="size-1.5 rounded-[2px] bg-emerald-600/80 dark:bg-emerald-400/85"
              />
              <span className="text-foreground tabular-nums">
                {summary.activeScheduled}
              </span>
              <span>{isZh ? "定时启用" : "Active scheduled"}</span>
            </span>
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span
                aria-hidden="true"
                className="size-1.5 rounded-[2px] bg-foreground/[0.18]"
              />
              <span className="text-foreground tabular-nums">{summary.manual}</span>
              <span>{isZh ? "手动 / 暂停" : "Manual"}</span>
            </span>
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span aria-hidden="true" className="size-1.5 rounded-[2px] bg-sky-500" />
              <span className="text-foreground tabular-nums">{summary.running}</span>
              <span>{t("automations.task.statusRunning")}</span>
            </span>
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span aria-hidden="true" className="size-1.5 rounded-[2px] bg-red-500" />
              <span className="text-foreground tabular-nums">{summary.failed}</span>
              <span>{isZh ? "最近失败" : "Failed last run"}</span>
            </span>
          </div>
        </section>

        {/* Live Active Runs Strip (flat tinted strip, zero card box) */}
        {activeRuns.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            {activeRuns.map((run) => {
              const task = automations.find((a) => a.id === run.taskId)
              const log = liveLogs[run.id]
              const phaseLabel = log?.lastTool
                ? t("automations.task.liveToolStep", { tool: log.lastTool })
                : t("automations.task.liveStreamTitle")
              return (
                <div
                  key={run.id}
                  className="flex items-center justify-between gap-3 rounded-[10px] bg-foreground/[0.03] px-3 py-2 transition-colors hover:bg-foreground/[0.045]"
                >
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => handleSelectRun(run)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault()
                        handleSelectRun(run)
                      }
                    }}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 focus-visible:outline-2 focus-visible:outline-offset-2"
                  >
                    <ThinkingLoader
                      size="sm"
                      variant="plain"
                      phases={[phaseLabel]}
                      phase={0}
                    />
                    <span className="truncate text-[12.5px] font-medium text-foreground">
                      {task?.name ?? run.taskId}
                    </span>
                    {log?.lastTool ? (
                      <span className="hidden truncate font-mono text-[11px] text-muted-foreground sm:inline">
                        {log.lastTool}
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
              )
            })}
          </div>
        ) : null}

        {/* Tab: Scheduled Tasks */}
        {activeTab === "tasks" ? (
          <section className="flex flex-col">
            {!loading && automations.length === 0 ? (
              <div className="flex flex-1 items-center justify-center py-12">
                <EmptyState
                  bare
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
              <>
                <div
                  aria-hidden="true"
                  className="grid h-7 grid-cols-[minmax(0,1fr)_120px_130px_100px_112px] items-center gap-3 px-2.5 text-[11.5px] text-muted-foreground/70"
                >
                  <span>{isZh ? "任务" : "Task"}</span>
                  <span>{isZh ? "来源与模型" : "Source & Model"}</span>
                  <span>{isZh ? "计划" : "Schedule"}</span>
                  <span>{isZh ? "最近运行" : "Latest run"}</span>
                  <span className="text-right">{isZh ? "操作 / 启用" : "Actions & On"}</span>
                </div>

                <div className="flex flex-col">
                  {automations.map((task) => {
                    const running = runningRunByTask.get(task.id)
                    const latestRun = latestRunByTask.get(task.id)
                    const isBuiltin = BUILTIN_IDS.has(task.id)
                    const isSelected =
                      !creatingNew && effectiveSelectedTask?.id === task.id
                    const isDisabledScheduled = Boolean(task.cronExpr && !task.enabled)

                    return (
                      <div
                        key={task.id}
                        role="button"
                        tabIndex={0}
                        data-open={isSelected || undefined}
                        aria-pressed={isSelected}
                        onClick={() => handleSelectTask(task)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault()
                            handleSelectTask(task)
                          }
                        }}
                        className={cn(
                          ROW_DIVIDER_CLASS,
                          "grid min-h-[56px] cursor-pointer grid-cols-[minmax(0,1fr)_120px_130px_100px_112px] items-center gap-3 px-2.5 py-2 text-left focus-visible:outline-2 focus-visible:outline-offset-[-2px]",
                          isSelected
                            ? "bg-foreground/[0.05]"
                            : "hover:bg-foreground/[0.03]",
                        )}
                      >
                        {/* Col 1: Icon tile + Name + 1-line prompt */}
                        <div
                          className={cn(
                            "flex min-w-0 items-center gap-2.5 transition-opacity",
                            isDisabledScheduled && "opacity-45",
                          )}
                        >
                          <span className={ICON_TILE_CLASS}>
                            {task.platform === "web" ? (
                              <Globe className="size-3.5" />
                            ) : (
                              <Clock className="size-3.5" />
                            )}
                          </span>
                          <div className="grid min-w-0 gap-[1px]">
                            <div className="flex min-w-0 items-center gap-1.5">
                              <span className="truncate text-[13px] font-medium leading-[18px] text-foreground">
                                {task.name}
                              </span>
                              {isBuiltin ? (
                                <span className="shrink-0 text-[11px] text-muted-foreground/75">
                                  · {t("automations.task.builtinBadge")}
                                </span>
                              ) : null}
                            </div>
                            <span className="truncate text-[12px] leading-4 text-muted-foreground">
                              {task.prompt}
                            </span>
                          </div>
                        </div>

                        {/* Col 2: Source & Model */}
                        <div
                          className={cn(
                            "grid min-w-0 gap-[1px] transition-opacity",
                            isDisabledScheduled && "opacity-45",
                          )}
                        >
                          <div className="flex min-w-0 items-center gap-1.5 text-[12px] text-foreground/90">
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
                              className="size-3 shrink-0"
                            />
                            <span className="truncate">
                              {shortModelLabel(
                                task.model,
                                t("automations.task.modelComposerDefaultBadge"),
                              )}
                            </span>
                          </div>
                          <span className="truncate text-[11px] text-muted-foreground">
                            {platformLabel(task.platform)}
                          </span>
                        </div>

                        {/* Col 3: Human-readable schedule */}
                        <div
                          className={cn(
                            "grid min-w-0 gap-[1px] transition-opacity",
                            isDisabledScheduled && "opacity-45",
                          )}
                        >
                          <span className="truncate text-[12px] text-foreground/90">
                            {formatHumanSchedule(task.cronExpr, t)}
                          </span>
                          {task.enabled && task.nextRunAt ? (
                            <span className="truncate text-[11px] text-muted-foreground tabular-nums">
                              {formatShortTime(task.nextRunAt)}
                            </span>
                          ) : null}
                        </div>

                        {/* Col 4: Latest run status */}
                        <div
                          className={cn(
                            "flex min-w-0 items-center transition-opacity",
                            isDisabledScheduled && "opacity-45",
                          )}
                        >
                          {renderStatusPill(latestRun)}
                        </div>

                        {/* Col 5: Actions & Switch */}
                        <div
                          className="flex shrink-0 items-center justify-end gap-2"
                          onClick={(e) => e.stopPropagation()}
                          onKeyDown={(e) => e.stopPropagation()}
                        >
                          {running ? (
                            <IconButton
                              variant="ghost"
                              size="sm"
                              icon={<Square className="size-3" />}
                              label={t("automations.actions.stopRun")}
                              onClick={() => void handleCancelRun(running.id)}
                            />
                          ) : (
                            <IconButton
                              variant="ghost"
                              size="sm"
                              icon={<Play className="size-3.5" />}
                              label={t("automations.actions.runNow")}
                              onClick={() => void handleRunTask(task)}
                            />
                          )}
                          <div className="flex w-[30px] justify-end">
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
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </>
            )}
          </section>
        ) : null}

        {/* Tab: Run History */}
        {activeTab === "runs" ? (
          <section className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2 px-2.5">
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

            {filteredRuns.length === 0 ? (
              <div className="flex items-center justify-center py-12">
                <EmptyState
                  bare
                  icon={<History className="size-6" />}
                  title={t("automations.task.noRuns")}
                  text={t("automations.studio.selectRunHint")}
                />
              </div>
            ) : (
              <div className="flex flex-col">
                <div
                  aria-hidden="true"
                  className="grid h-7 grid-cols-[minmax(0,1fr)_96px_80px_132px] items-center gap-3 px-2.5 text-[11.5px] text-muted-foreground/70"
                >
                  <span>{isZh ? "运行" : "Run"}</span>
                  <span>{isZh ? "状态" : "Status"}</span>
                  <span className="text-right">{t("automations.stats.leads")}</span>
                  <span className="text-right">{isZh ? "时间" : "Started"}</span>
                </div>

                {filteredRuns.map((run) => {
                  const task = automations.find((a) => a.id === run.taskId)
                  const isSelected = effectiveSelectedRun?.id === run.id
                  const isFailed =
                    run.status === "failed" || run.status === "timed_out"
                  return (
                    <div
                      key={run.id}
                      role="button"
                      tabIndex={0}
                      data-open={isSelected || undefined}
                      aria-pressed={isSelected}
                      onClick={() => handleSelectRun(run)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault()
                          handleSelectRun(run)
                        }
                      }}
                      className={cn(
                        ROW_DIVIDER_CLASS,
                        "grid min-h-[56px] cursor-pointer grid-cols-[minmax(0,1fr)_96px_80px_132px] items-center gap-3 px-2.5 py-2 text-left focus-visible:outline-2 focus-visible:outline-offset-[-2px]",
                        isSelected
                          ? "bg-foreground/[0.05]"
                          : "hover:bg-foreground/[0.03]",
                      )}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          className={cn(
                            ICON_TILE_CLASS,
                            isFailed && "text-red-600 dark:text-red-400",
                          )}
                        >
                          {isFailed ? (
                            <AlertCircle className="size-3.5" />
                          ) : (
                            <History className="size-3.5" />
                          )}
                        </span>
                        <div className="grid min-w-0 gap-[1px]">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span className="truncate text-[13px] font-medium text-foreground">
                              {task?.name ?? run.taskId}
                            </span>
                            <span className="shrink-0 text-[11px] text-muted-foreground">
                              · {t(runTriggerLabelKey(run.trigger))}
                            </span>
                          </div>
                          {run.error ? (
                            <span className="truncate text-[12px] text-red-700 dark:text-red-400">
                              {run.error}
                            </span>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex items-center">{renderStatusPill(run)}</div>

                      <span className="text-right text-[12.5px] text-foreground tabular-nums">
                        {run.leadCount > 0 ? run.leadCount : "--"}
                      </span>

                      <div
                        className="flex items-center justify-end gap-1.5"
                        onClick={(e) => e.stopPropagation()}
                        onKeyDown={(e) => e.stopPropagation()}
                      >
                        <span className="truncate text-[11.5px] text-muted-foreground tabular-nums">
                          {formatShortTime(run.startedAt)}
                        </span>
                        {run.projectId && run.sessionId ? (
                          <IconButton
                            variant="ghost"
                            size="sm"
                            icon={<ExternalLink className="size-3.5" />}
                            label={t("automations.community.openConversation")}
                            onClick={() =>
                              openRunConversation(run.projectId!, run.sessionId!)
                            }
                          />
                        ) : null}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </section>
        ) : null}

        {/* Tab: Authorized Local Media Folders */}
        {activeTab === "folders" ? (
          <section className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-3 px-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <span className="text-[13px] font-medium text-foreground">
                  {t("automations.folders.title")}
                </span>
                <span className="text-[12px] text-muted-foreground tabular-nums">
                  {folders.length}
                </span>
              </div>
              <Button
                variant="secondary"
                size="sm"
                icon={<Plus className="size-3.5" />}
                onClick={() => void handlePickFolder()}
              >
                {t("automations.actions.addFolder")}
              </Button>
            </div>

            {folders.length === 0 ? (
              <div className="flex items-center justify-center py-12">
                <EmptyState
                  bare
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
              <div className="flex flex-col">
                {folders.map((folder) => (
                  <div
                    key={folder}
                    className={cn(
                      ROW_DIVIDER_CLASS,
                      "flex min-h-[48px] items-center justify-between gap-3 px-2.5 hover:bg-foreground/[0.03]",
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className={ICON_TILE_CLASS}>
                        <FolderOpen className="size-3.5" />
                      </span>
                      <span className="truncate font-mono text-[12px] text-foreground/90">
                        {folder}
                      </span>
                    </div>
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
          </section>
        ) : null}
      </div>

      {/* Native Floating Right Sidebar */}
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
