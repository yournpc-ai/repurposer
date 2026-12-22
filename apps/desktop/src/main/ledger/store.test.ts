import assert from "node:assert/strict"
import { test } from "node:test"

import type { Lead } from "../tasks/leads"
import { Ledger, localDay } from "./store"

const lead = (n: number, extra: Partial<Lead> = {}): Lead => ({
  productName: `Product ${n}`,
  postUrl: `https://news.ycombinator.com/item?id=${n}`,
  commentDraft: `draft ${n}`,
  composerPrompt: `prompt ${n}`,
  ...extra,
})

function fresh(now = new Date("2026-12-21T09:00:00+08:00")) {
  return new Ledger(":memory:", () => now)
}

const TASK = { id: "t1", name: "Daily leads", kind: "leads" as const, providerId: "agy" as const, prompt: "find" }

test("seed inserts templates once and never overwrites user edits", () => {
  const db = fresh()
  db.seed([TASK])
  db.upsertAutomation({ ...TASK, prompt: "edited by user" })
  db.seed([TASK])
  assert.equal(db.listAutomations().length, 1)
  assert.equal(db.getAutomation("t1")?.prompt, "edited by user")
})

test("only one running run per task", () => {
  const db = fresh()
  db.seed([TASK])
  const first = db.startRun("t1", "agy", "manual")
  assert.ok(first)
  assert.equal(db.startRun("t1", "agy", "manual"), null)
  db.finishRun(first.id, { status: "succeeded", text: "ok", usage: { totalTokens: 5 } })
  assert.ok(db.startRun("t1", "agy", "manual"))
})

test("finishRun only settles a running run", () => {
  const db = fresh()
  db.seed([TASK])
  const run = db.startRun("t1", "agy", "manual")!
  db.finishRun(run.id, { status: "cancelled" })
  db.finishRun(run.id, { status: "succeeded", text: "late" })
  const settled = db.getRun(run.id)!
  assert.equal(settled.status, "cancelled")
  assert.equal(settled.outputText, null)
})

test("stale running runs are failed after a restart", () => {
  const db = fresh()
  db.seed([TASK])
  db.startRun("t1", "agy", "manual")
  assert.equal(db.recoverStaleRuns(), 1)
  assert.equal(db.listRuns("t1")[0]?.error, "app_restarted")
})

test("re-saving leads refreshes drafts but keeps actions taken", () => {
  const db = fresh()
  db.seed([TASK])
  const run = db.startRun("t1", "agy", "manual")!
  db.saveLeads(run.id, [lead(1), lead(2)])
  const [first] = db.listLeads()
  db.updateLead(first!.id, { commented: true, actualComment: "posted", commentUrl: "https://x/c", projectId: "p-1", videoCreated: true })

  db.saveLeads(run.id, [lead(1, { commentDraft: "better draft" }), lead(3)])
  const leads = db.listLeads()
  assert.equal(leads.length, 3)
  const again = leads.find((l) => l.postUrl === first!.postUrl)!
  assert.equal(again.commentDraft, "better draft")
  assert.equal(again.commented, true)
  assert.equal(again.actualComment, "posted")
  assert.equal(again.projectId, "p-1")
  assert.equal(db.getRun(run.id)?.leadCount, 3)
})

test("daily summary counts actions for that day only", () => {
  const db = fresh()
  db.saveLeads(null, [lead(1), lead(2), lead(3)])
  db.saveLeads(null, [lead(9)], "2026-12-20")
  const [a, b, c] = db.listLeads()
  db.updateLead(a!.id, { commented: true })
  db.updateLead(b!.id, { videoCreated: true, commented: true })
  db.updateLead(c!.id, { skipped: true })
  assert.deepEqual(db.summary(), { day: "2026-12-21", leads: 3, videos: 1, comments: 2, skipped: 1 })
  assert.equal(db.summary("2026-12-20").leads, 1)
})

test("removing a task cascades to its runs and detaches leads", () => {
  const db = fresh()
  db.seed([TASK])
  const run = db.startRun("t1", "agy", "manual")!
  db.saveLeads(run.id, [lead(1)])
  db.removeAutomation("t1")
  assert.equal(db.listRuns().length, 0)
  assert.equal(db.listLeads()[0]?.runId, null)
})

test("localDay uses the local calendar date", () => {
  assert.match(localDay(), /^\d{4}-\d{2}-\d{2}$/)
})
