import { useCallback, useEffect, useMemo, useState } from "react"
import { createFileRoute, useNavigate } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { useStudioHeader } from "@/components/StudioHeaderContext"
import { ModelBrandIcon } from "@/components/composer/ModelBrandIcons"
import { Badge } from "@/components/ui/badge-clean"
import { Button } from "@/components/ui/button-clean"
import { Card, CardContent, CardHeader } from "@/components/ui/card-clean"
import { Dialog } from "@/components/ui/dialog-clean"
import { EmptyState } from "@/components/ui/empty-state-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import {
  ArrowRight,
  Clock,
  ExternalLink,
  FolderOpen,
  Globe,
  History,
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

  // Automation edit / create dialog state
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

  const primaryTask = useMemo(
    () =>
      automations.find((a) => a.id === BUILTIN_PRIMARY_ID) ??
      automations.find((a) => a.kind === "leads") ??
      automations[0] ??
      null,
    [automations],
  )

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
        return exists
          ? prev.map((a) => (a.id === saved.id ? saved : a))
          : [...prev, saved]
      })
      toast.success(t("automations.task.saved"))
      setEditingTask(null)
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

  const primaryRunning = primaryTask ? runningRunByTask.get(primaryTask.id) : undefined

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
            {t("automations.schedulerTitle")}
          </h1>
          <p className="mt-1 text-[13px] text-muted-foreground">
            {t("automations.schedulerSubtitle")}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            icon={<ArrowRight className="size-3.5" />}
            onClick={goToOpsLeads}
          >
            {t("automations.actions.viewLeadsInOps")}
          </Button>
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
                variant="secondary"
                size="sm"
                icon={<Play className="size-3.5" />}
                onClick={() => void handleRunTask(primaryTask)}
              >
                {t("automations.actions.runNow")}
              </Button>
            )
          ) : null}
          <Button
            variant="primary"
            size="sm"
            icon={<Plus className="size-3.5" />}
            onClick={() => openTaskModal("new")}
          >
            {t("automations.actions.newTask")}
          </Button>
        </div>
      </div>

      {/* Compact single-line browser extension notice */}
      {bridge.browser && !browserStatus?.extensionConnected ? (
        <Card className="flex-row items-center justify-between gap-3 px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
            <Globe className="size-3.5 shrink-0" />
            <span className="truncate">{t("automations.browserNotice")}</span>
          </div>
          <Button
            variant="ghost"
            size="sm"
            icon={<ArrowRight className="size-3.5" />}
            onClick={goToOpsLeads}
          >
            {t("automations.actions.goConnectChrome")}
          </Button>
        </Card>
      ) : null}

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

      {/* Section 1: Scheduled Tasks List */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-[15px] font-semibold tracking-tight text-foreground">
                {t("automations.task.listTitle")}
              </h2>
              <Badge tone="neutral">{automations.length}</Badge>
            </div>
            <p className="mt-0.5 text-[13px] text-muted-foreground">
              {t("automations.task.listSubtitle")}
            </p>
          </div>
        </div>

        {!loading && automations.length === 0 ? (
          <EmptyState
            icon={<Clock className="size-6" />}
            title={t("automations.task.emptyTitle")}
            text={t("automations.task.emptyText")}
            action={
              <Button
                variant="primary"
                size="sm"
                icon={<Plus className="size-3.5" />}
                onClick={() => openTaskModal("new")}
              >
                {t("automations.actions.newTask")}
              </Button>
            }
          />
        ) : (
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
                              model={
                                task.model ??
                                composerModels.model ??
                                composerModels.catalog?.default_model ??
                                "DeepSeek-Flash"
                              }
                              provider={
                                task.providerId === "rookie" ? undefined : task.providerId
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
                          tone={task.cronExpr && task.enabled ? "info" : "neutral"}
                          dot={Boolean(task.cronExpr && task.enabled)}
                        >
                          {formatHumanSchedule(task.cronExpr, t)}
                        </Badge>
                      </span>
                    }
                    description={
                      task.enabled && task.nextRunAt
                        ? t("automations.task.nextRun", {
                            time: formatShortTime(task.nextRunAt),
                          })
                        : undefined
                    }
                    action={
                      <div className="flex items-center gap-1.5">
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
        )}
      </div>

      {/* Section 2: Recent Runs */}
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
                        <span className="max-w-md truncate text-destructive">
                          {run.error}
                        </span>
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

      {/* Section 3: Authorized Local Media Folders */}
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
            <p className="text-xs text-muted-foreground">
              {t("automations.folders.empty")}
            </p>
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
