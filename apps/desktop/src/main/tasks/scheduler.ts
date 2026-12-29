import type { Automation, Ledger, RunTrigger } from "../ledger/store"
import type { OpsService } from "../ops/service"
import type { OpsStore, WatchlistAccount } from "../ops/store"
import { TaskBusyError, type TaskService } from "./service"

interface ParsedCron {
  minutes: Set<number>
  hours: Set<number>
  daysOfMonth: Set<number>
  months: Set<number>
  daysOfWeek: Set<number>
  domWild: boolean
  dowWild: boolean
}

function parseField(raw: string, min: number, max: number, normalizeDow = false): Set<number> | null {
  const out = new Set<number>()
  for (const part of raw.split(",")) {
    const trimmed = part.trim()
    if (!trimmed) return null
    const [rangePart = "", stepPart] = trimmed.split("/")
    if (!rangePart) return null
    const step = stepPart === undefined ? 1 : Number(stepPart)
    if (!Number.isInteger(step) || step <= 0) return null

    let start = min
    let end = max
    if (rangePart !== "*") {
      if (rangePart.includes("-")) {
        const [a, b] = rangePart.split("-").map(Number)
        if (!Number.isInteger(a) || !Number.isInteger(b)) return null
        start = a!
        end = b!
      } else {
        const single = Number(rangePart)
        if (!Number.isInteger(single)) return null
        start = single
        end = stepPart === undefined ? single : max
      }
    }
    if (normalizeDow) {
      if (start === 7) start = 0
      if (end === 7) end = 6
    }
    if (start < min || end > max || start > end) return null
    for (let v = start; v <= end; v += step) {
      out.add(normalizeDow && v === 7 ? 0 : v)
    }
  }
  return out.size > 0 ? out : null
}

/** Parse a standard 5-field local cron expression: `min hour dom month dow`. */
export function parseCronExpr(expr: string): ParsedCron | null {
  const parts = expr.trim().split(/\s+/)
  if (parts.length !== 5) return null
  const [mRaw, hRaw, domRaw, monRaw, dowRaw] = parts
  const minutes = parseField(mRaw!, 0, 59)
  const hours = parseField(hRaw!, 0, 23)
  const daysOfMonth = parseField(domRaw!, 1, 31)
  const months = parseField(monRaw!, 1, 12)
  const daysOfWeek = parseField(dowRaw!, 0, 7, true)
  if (!minutes || !hours || !daysOfMonth || !months || !daysOfWeek) return null
  return {
    minutes,
    hours,
    daysOfMonth,
    months,
    daysOfWeek,
    domWild: domRaw === "*",
    dowWild: dowRaw === "*",
  }
}

/**
 * Compute the next local wall-clock trigger strictly after `afterDate`.
 * Returns `null` if `cronExpr` is invalid or has no match within 366 days.
 */
export function nextCronDate(cronExpr: string, afterDate: Date): Date | null {
  const parsed = parseCronExpr(cronExpr)
  if (!parsed) return null

  // Start at the next whole minute strictly after afterDate
  const cursor = new Date(afterDate.getTime())
  cursor.setSeconds(0, 0)
  cursor.setMinutes(cursor.getMinutes() + 1)

  const maxDate = new Date(afterDate.getTime() + 366 * 24 * 60 * 60 * 1000)

  while (cursor <= maxDate) {
    const month = cursor.getMonth() + 1
    if (!parsed.months.has(month)) {
      cursor.setMonth(cursor.getMonth() + 1, 1)
      cursor.setHours(0, 0, 0, 0)
      continue
    }

    const domMatch = parsed.daysOfMonth.has(cursor.getDate())
    const dowMatch = parsed.daysOfWeek.has(cursor.getDay())
    const dayMatches =
      parsed.domWild && parsed.dowWild
        ? true
        : parsed.domWild
          ? dowMatch
          : parsed.dowWild
            ? domMatch
            : domMatch || dowMatch

    if (!dayMatches) {
      cursor.setDate(cursor.getDate() + 1)
      cursor.setHours(0, 0, 0, 0)
      continue
    }

    if (!parsed.hours.has(cursor.getHours())) {
      cursor.setHours(cursor.getHours() + 1, 0, 0, 0)
      continue
    }

    if (!parsed.minutes.has(cursor.getMinutes())) {
      cursor.setMinutes(cursor.getMinutes() + 1, 0, 0)
      continue
    }

    return new Date(cursor.getTime())
  }
  return null
}

export interface AutomationSchedulerOptions {
  ledger: Ledger
  tasks: Pick<TaskService, "runNow">
  opsStore?: OpsStore
  ops?: Pick<OpsService, "scanWatchlistAccount">
  now?: () => Date
  tickIntervalMs?: number
}

/**
 * Local Cron scheduler + macOS sleep/wake single catch-up engine.
 *
 * Guarantees:
 * - Persists `next_run_at` in SQLite so missed runs across sleep or app restart are detected accurately.
 * - If macOS sleeps through 1 or more missed triggers, catches up AT MOST ONCE (`trigger: "wake_catchup"`),
 *   and advances `next_run_at` strictly past `now` so a multi-day lid close never causes a burst of runs.
 * - Respects `enabled` and `catchUpOnWake` per automation, and relies on TaskService's per-task lock.
 */
export class AutomationScheduler {
  private readonly nowFn: () => Date
  private readonly tickIntervalMs: number
  private timer: NodeJS.Timeout | null = null

  private opsStore?: OpsStore
  private ops?: Pick<OpsService, "scanWatchlistAccount">

  constructor(private readonly options: AutomationSchedulerOptions) {
    this.nowFn = options.now ?? (() => new Date())
    this.tickIntervalMs = options.tickIntervalMs ?? 30_000
    this.opsStore = options.opsStore
    this.ops = options.ops
  }

  attachOps(opsStore: OpsStore, ops: Pick<OpsService, "scanWatchlistAccount">): void {
    this.opsStore = opsStore
    this.ops = ops
    this.syncSchedules()
  }

  start(): void {
    this.syncSchedules()
    // Cold start checks whether a scheduled run was missed while the app was closed.
    this.checkDue("wake_catchup")
    if (this.timer) clearInterval(this.timer)
    this.timer = setInterval(() => {
      this.checkDue("cron")
    }, this.tickIntervalMs)
    this.timer.unref()
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  /** Recompute missing `next_run_at` values after an automation is created or edited. */
  syncSchedules(): void {
    const now = this.nowFn()
    for (const task of this.options.ledger.listAutomations()) {
      this.ensureNextRun(task, now)
    }
    if (this.opsStore) {
      for (const account of this.opsStore.listWatchlist()) {
        this.ensureWatchlistNextRun(account, now)
      }
    }
  }

  /** Called on `powerMonitor.on("resume")` / `"unlock-screen"`. */
  handleWake(): string[] {
    return this.checkDue("wake_catchup")
  }

  /** Check all enabled scheduled automations and trigger any whose `nextRunAt <= now` once. */
  checkDue(trigger: Extract<RunTrigger, "cron" | "wake_catchup">): string[] {
    const now = this.nowFn()
    const triggered: string[] = []
    for (const task of this.options.ledger.listAutomations()) {
      if (!task.enabled || !task.cronExpr) {
        if (task.nextRunAt !== null) {
          this.options.ledger.setAutomationNextRun(task.id, null)
        }
        continue
      }

      const nextIso = this.ensureNextRun(task, now)
      if (!nextIso) continue
      const dueAt = new Date(nextIso)
      if (Number.isNaN(dueAt.getTime()) || dueAt > now) continue

      // Always advance next_run_at strictly beyond `now` FIRST so multi-day sleep only catches up once.
      const following = nextCronDate(task.cronExpr, now)
      this.options.ledger.setAutomationNextRun(task.id, following ? following.toISOString() : null)

      if (trigger === "wake_catchup" && !task.catchUpOnWake) {
        continue
      }

      try {
        this.options.tasks.runNow(task.id, trigger)
        triggered.push(task.id)
      } catch (err) {
        if (err instanceof TaskBusyError) continue
        // Other errors are non-fatal for sibling scheduled tasks.
      }
    }

    if (this.opsStore && this.ops) {
      for (const account of this.opsStore.listWatchlist()) {
        if (!account.enabled || !account.cronExpr) {
          if (account.nextRunAt !== null) {
            this.opsStore.setWatchlistNextRun(account.id, null)
          }
          continue
        }
        const nextIso = this.ensureWatchlistNextRun(account, now)
        if (!nextIso) continue
        const dueAt = new Date(nextIso)
        if (Number.isNaN(dueAt.getTime()) || dueAt > now) continue

        const following = nextCronDate(account.cronExpr, now)
        this.opsStore.setWatchlistNextRun(account.id, following ? following.toISOString() : null)
        void this.ops.scanWatchlistAccount(account.id).catch(() => {})
        triggered.push(`watchlist:${account.id}`)
      }
    }

    return triggered
  }

  private ensureWatchlistNextRun(account: WatchlistAccount, now: Date): string | null {
    if (!this.opsStore) return null
    if (!account.enabled || !account.cronExpr) {
      if (account.nextRunAt !== null) this.opsStore.setWatchlistNextRun(account.id, null)
      return null
    }
    if (account.nextRunAt && !Number.isNaN(new Date(account.nextRunAt).getTime())) {
      return account.nextRunAt
    }
    const next = nextCronDate(account.cronExpr, now)
    const iso = next ? next.toISOString() : null
    this.opsStore.setWatchlistNextRun(account.id, iso)
    return iso
  }

  private ensureNextRun(task: Automation, now: Date): string | null {
    if (!task.enabled || !task.cronExpr) {
      if (task.nextRunAt !== null) this.options.ledger.setAutomationNextRun(task.id, null)
      return null
    }
    if (task.nextRunAt && !Number.isNaN(new Date(task.nextRunAt).getTime())) {
      return task.nextRunAt
    }
    const next = nextCronDate(task.cronExpr, now)
    const iso = next ? next.toISOString() : null
    this.options.ledger.setAutomationNextRun(task.id, iso)
    return iso
  }
}
