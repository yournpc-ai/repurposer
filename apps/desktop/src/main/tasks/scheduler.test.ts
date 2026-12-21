import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

import { Ledger, type RunTrigger } from "../ledger/store"
import { AutomationScheduler, nextCronDate } from "./scheduler"
import { TaskBusyError } from "./service"

test("nextCronDate computes daily, weekday, and interval triggers in local time", () => {
  // 2026-12-21 is a Monday
  const mondayMorning = new Date(2026, 11, 21, 8, 30, 0)
  const daily = nextCronDate("0 9 * * *", mondayMorning)!
  assert.equal(daily.getFullYear(), 2026)
  assert.equal(daily.getMonth(), 11)
  assert.equal(daily.getDate(), 21)
  assert.equal(daily.getHours(), 9)
  assert.equal(daily.getMinutes(), 0)

  // After 09:00 rolls to Tuesday 09:00
  const afterNine = new Date(2026, 11, 21, 9, 0, 0)
  const nextDay = nextCronDate("0 9 * * *", afterNine)!
  assert.equal(nextDay.getDate(), 22)
  assert.equal(nextDay.getHours(), 9)

  // Friday evening on weekday schedule skips weekend to Monday
  const fridayEvening = new Date(2026, 11, 25, 18, 0, 0) // Friday Dec 25, 2026
  const nextWeekday = nextCronDate("0 9 * * 1-5", fridayEvening)!
  assert.equal(nextWeekday.getDate(), 28) // Monday Dec 28, 2026
  assert.equal(nextWeekday.getDay(), 1)

  // Every 6 hours
  const interval = nextCronDate("0 */6 * * *", new Date(2026, 11, 21, 7, 15, 0))!
  assert.equal(interval.getHours(), 12)
  assert.equal(interval.getMinutes(), 0)

  // Invalid expression returns null
  assert.equal(nextCronDate("invalid cron", mondayMorning), null)
})

test("AutomationScheduler catches up AT MOST ONCE after multi-day sleep and respects catchUpOnWake & busy guard", () => {
  const dir = mkdtempSync(join(tmpdir(), "rookie-sched-"))
  let now = new Date(2026, 11, 21, 8, 0, 0)
  const ledger = new Ledger(join(dir, "desktop.db"), () => now)
  const runs: Array<{ taskId: string; trigger: RunTrigger }> = []
  let busy = false

  const scheduler = new AutomationScheduler({
    ledger,
    now: () => now,
    tasks: {
      runNow: (taskId, trigger = "manual") => {
        if (busy) throw new TaskBusyError()
        runs.push({ taskId, trigger })
        return ledger.startRun(taskId, "agy", trigger)!
      },
    },
  })

  try {
    const taskA = ledger.upsertAutomation({
      id: "task-a",
      name: "Daily Leads",
      kind: "leads",
      providerId: "agy",
      prompt: "Find leads",
      enabled: true,
      cronExpr: "0 9 * * *",
      catchUpOnWake: true,
    })
    const taskB = ledger.upsertAutomation({
      id: "task-b",
      name: "No Catchup",
      kind: "leads",
      providerId: "agy",
      prompt: "Find leads B",
      enabled: true,
      cronExpr: "0 9 * * *",
      catchUpOnWake: false,
    })

    scheduler.syncSchedules()
    assert.ok(ledger.getAutomation(taskA.id)?.nextRunAt)

    // Simulate Mac lid closed for 3 days -> wakes up Dec 24 at 14:30
    now = new Date(2026, 11, 24, 14, 30, 0)
    const triggered = scheduler.handleWake()
    assert.deepEqual(triggered, ["task-a"])
    assert.deepEqual(runs, [{ taskId: "task-a", trigger: "wake_catchup" }])

    // Calling handleWake again immediately must NOT re-trigger (single catch-up!)
    const secondWake = scheduler.handleWake()
    assert.deepEqual(secondWake, [])
    assert.equal(runs.length, 1)

    // Next run for both tasks is now Dec 25 at 09:00
    const nextA = new Date(ledger.getAutomation(taskA.id)!.nextRunAt!)
    const nextB = new Date(ledger.getAutomation(taskB.id)!.nextRunAt!)
    assert.equal(nextA.getDate(), 25)
    assert.equal(nextA.getHours(), 9)
    assert.equal(nextB.getDate(), 25)

    // Busy task is skipped without crashing sibling tasks
    now = new Date(2026, 11, 25, 9, 1, 0)
    busy = true
    assert.deepEqual(scheduler.checkDue("cron"), [])
  } finally {
    scheduler.stop()
    ledger.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
