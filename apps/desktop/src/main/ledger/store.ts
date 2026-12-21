import { randomUUID } from "node:crypto"
import { DatabaseSync } from "node:sqlite"

import type { AgentRunStatus, AgentUsage, ProviderId } from "../agents/types"
import type { Lead } from "../tasks/leads"

// The desktop's own ledger. The main process is its only writer: tasks return structured
// leads to main, so no other process opens this file.

export type TaskKind = "leads" | "daily_report" | "general"
export type AutomationProviderId = ProviderId | "rookie"
export type RunTrigger = "manual" | "cron" | "wake_catchup"
export type RunStatus = "running" | AgentRunStatus

export interface AutomationDeliveryConfig {
  emailEnabled?: boolean
  emailTo?: string | null
  emailMode?: "send" | "draft"
  webhookUrl?: string | null
}

export interface Automation {
  id: string
  name: string
  kind: TaskKind
  providerId: AutomationProviderId
  prompt: string
  model: string | null
  timeoutSec: number
  enabled: boolean
  cronExpr: string | null
  timezone: string | null
  catchUpOnWake: boolean
  includeGit: boolean
  delivery: AutomationDeliveryConfig | null
  nextRunAt: string | null
  createdAt: string
  updatedAt: string
}

export interface AutomationInput {
  id?: string
  name: string
  kind: TaskKind
  providerId?: AutomationProviderId
  prompt: string
  model?: string | null
  timeoutSec?: number
  enabled?: boolean
  cronExpr?: string | null
  timezone?: string | null
  catchUpOnWake?: boolean
  includeGit?: boolean
  delivery?: AutomationDeliveryConfig | null
}

export interface AutomationRun {
  id: string
  taskId: string
  trigger: RunTrigger
  status: RunStatus
  providerId: AutomationProviderId
  startedAt: string
  finishedAt: string | null
  outputText: string | null
  error: string | null
  usage: AgentUsage | null
  leadCount: number
}

export interface ReportRecord {
  id: string
  day: string
  taskId: string | null
  runId: string | null
  title: string
  markdown: string
  deliveredEmail: boolean
  deliveredWebhook: boolean
  deliveryError: string | null
  createdAt: string
  updatedAt: string
}

export interface LeadRecord extends Lead {
  id: string
  day: string
  runId: string | null
  videoCreated: boolean
  commented: boolean
  skipped: boolean
  actualComment: string | null
  commentUrl: string | null
  projectId: string | null
  notes: string | null
  createdAt: string
  updatedAt: string
}

export interface LeadPatch {
  videoCreated?: boolean
  commented?: boolean
  skipped?: boolean
  actualComment?: string | null
  commentUrl?: string | null
  projectId?: string | null
  notes?: string | null
}

export interface DaySummary {
  day: string
  leads: number
  videos: number
  comments: number
  skipped: number
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS automations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  prompt TEXT NOT NULL,
  model TEXT,
  timeout_sec INTEGER NOT NULL DEFAULT 900,
  enabled INTEGER NOT NULL DEFAULT 1,
  cron_expr TEXT,
  timezone TEXT,
  catch_up_on_wake INTEGER NOT NULL DEFAULT 1,
  include_git INTEGER NOT NULL DEFAULT 0,
  delivery_json TEXT,
  next_run_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS automation_runs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  trigger TEXT NOT NULL,
  status TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  output_text TEXT,
  error TEXT,
  usage_json TEXT,
  conversation_id TEXT
);
CREATE INDEX IF NOT EXISTS automation_runs_task ON automation_runs(task_id, started_at DESC);
CREATE TABLE IF NOT EXISTS leads (
  id TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  post_url TEXT NOT NULL,
  run_id TEXT REFERENCES automation_runs(id) ON DELETE SET NULL,
  product_name TEXT NOT NULL,
  platform TEXT,
  website_url TEXT,
  published_at TEXT,
  comment_count INTEGER,
  visual_angle TEXT,
  comment_draft TEXT NOT NULL,
  composer_prompt TEXT NOT NULL,
  video_created INTEGER NOT NULL DEFAULT 0,
  commented INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  actual_comment TEXT,
  comment_url TEXT,
  project_id TEXT,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(day, post_url)
);
CREATE TABLE IF NOT EXISTS local_sessions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  model TEXT NOT NULL,
  title TEXT NOT NULL,
  remote_session_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS local_sessions_project ON local_sessions(project_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS local_turns (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES local_sessions(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL DEFAULT 0,
  turn_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS local_turns_session ON local_turns(session_id, created_at ASC);
CREATE TABLE IF NOT EXISTS daily_reports (
  id TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  task_id TEXT REFERENCES automations(id) ON DELETE SET NULL,
  run_id TEXT REFERENCES automation_runs(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  markdown TEXT NOT NULL,
  delivered_email INTEGER NOT NULL DEFAULT 0,
  delivered_webhook INTEGER NOT NULL DEFAULT 0,
  delivery_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS daily_reports_day ON daily_reports(day DESC, created_at DESC);
`

type Row = Record<string, unknown>
const str = (v: unknown) => (typeof v === "string" ? v : null)
const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "bigint" ? Number(v) : 0)
const opt = <T>(v: T | null | undefined) => (v === null || v === undefined ? undefined : v)

/** Calendar day in the machine's timezone, e.g. 2026-12-21. */
export function localDay(date = new Date()): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, "0")
  const d = String(date.getDate()).padStart(2, "0")
  return `${y}-${m}-${d}`
}

export class Ledger {
  private readonly db: DatabaseSync

  constructor(path: string, private readonly now: () => Date = () => new Date()) {
    this.db = new DatabaseSync(path)
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;")
    this.db.exec(SCHEMA)
    this.migrateColumns()
  }

  private migrateColumns(): void {
    const cols = (this.db.prepare("PRAGMA table_info(automations)").all() as Row[]).map((r) => String(r.name))
    if (!cols.includes("include_git")) {
      this.db.exec("ALTER TABLE automations ADD COLUMN include_git INTEGER NOT NULL DEFAULT 0")
    }
    if (!cols.includes("delivery_json")) {
      this.db.exec("ALTER TABLE automations ADD COLUMN delivery_json TEXT")
    }
  }

  close(): void {
    this.db.close()
  }

  private stamp(): string {
    return this.now().toISOString()
  }

  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE")
    try {
      const out = fn()
      this.db.exec("COMMIT")
      return out
    } catch (err) {
      this.db.exec("ROLLBACK")
      throw err
    }
  }

  // --- automations -------------------------------------------------------

  listAutomations(): Automation[] {
    return (this.db.prepare("SELECT * FROM automations ORDER BY created_at").all() as Row[]).map(toAutomation)
  }

  getAutomation(id: string): Automation | null {
    const row = this.db.prepare("SELECT * FROM automations WHERE id = ?").get(id) as Row | undefined
    return row ? toAutomation(row) : null
  }

  upsertAutomation(input: AutomationInput): Automation {
    const now = this.stamp()
    const id = input.id ?? randomUUID()
    const existing = input.id ? this.getAutomation(input.id) : null
    const providerId: AutomationProviderId =
      input.providerId ??
      (input.model?.startsWith("cli:agy:")
        ? "agy"
        : input.model?.startsWith("cli:claude-code:")
          ? "claude-code"
          : existing?.providerId ?? "rookie")
    const enabled = input.enabled ?? existing?.enabled ?? true
    const cronExpr = input.cronExpr !== undefined ? input.cronExpr : (existing?.cronExpr ?? null)
    const timezone = input.timezone !== undefined ? input.timezone : (existing?.timezone ?? null)
    const catchUpOnWake = input.catchUpOnWake ?? existing?.catchUpOnWake ?? true
    const includeGit = input.includeGit ?? existing?.includeGit ?? false
    const delivery = input.delivery !== undefined ? input.delivery : (existing?.delivery ?? null)
    const cronChanged = existing !== null && (existing.cronExpr !== cronExpr || existing.enabled !== enabled)
    const nextRunAt = cronChanged ? null : (existing?.nextRunAt ?? null)
    this.db
      .prepare(
        `INSERT INTO automations (
           id, name, kind, provider_id, prompt, model, timeout_sec,
           enabled, cron_expr, timezone, catch_up_on_wake, include_git, delivery_json, next_run_at, created_at, updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           kind = excluded.kind,
           provider_id = excluded.provider_id,
           prompt = excluded.prompt,
           model = excluded.model,
           timeout_sec = excluded.timeout_sec,
           enabled = excluded.enabled,
           cron_expr = excluded.cron_expr,
           timezone = excluded.timezone,
           catch_up_on_wake = excluded.catch_up_on_wake,
           include_git = excluded.include_git,
           delivery_json = excluded.delivery_json,
           next_run_at = excluded.next_run_at,
           updated_at = excluded.updated_at`,
      )
      .run(
        id,
        input.name,
        input.kind,
        providerId,
        input.prompt,
        input.model ?? null,
        input.timeoutSec ?? 900,
        enabled ? 1 : 0,
        cronExpr,
        timezone,
        catchUpOnWake ? 1 : 0,
        includeGit ? 1 : 0,
        delivery ? JSON.stringify(delivery) : null,
        nextRunAt,
        now,
        now,
      )
    return this.getAutomation(id)!
  }

  setAutomationNextRun(id: string, nextRunAt: string | null): void {
    this.db.prepare("UPDATE automations SET next_run_at = ? WHERE id = ?").run(nextRunAt, id)
  }

  removeAutomation(id: string): void {
    this.db.prepare("DELETE FROM automations WHERE id = ?").run(id)
  }

  /** Insert built-in templates once, never overwriting user edits. */
  seed(templates: AutomationInput[]): void {
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO automations (
         id, name, kind, provider_id, prompt, model, timeout_sec,
         enabled, cron_expr, timezone, catch_up_on_wake, include_git, delivery_json, created_at, updated_at
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    const now = this.stamp()
    for (const t of templates) {
      insert.run(
        t.id!,
        t.name,
        t.kind,
        t.providerId ?? "rookie",
        t.prompt,
        t.model ?? null,
        t.timeoutSec ?? 900,
        (t.enabled ?? true) ? 1 : 0,
        t.cronExpr ?? null,
        t.timezone ?? null,
        (t.catchUpOnWake ?? true) ? 1 : 0,
        (t.includeGit ?? false) ? 1 : 0,
        t.delivery ? JSON.stringify(t.delivery) : null,
        now,
        now,
      )
    }
  }

  // --- runs --------------------------------------------------------------

  /** Returns null when the task already has a running run (one at a time per task). */
  startRun(taskId: string, providerId: AutomationProviderId, trigger: RunTrigger): AutomationRun | null {
    return this.tx(() => {
      const busy = this.db.prepare("SELECT 1 FROM automation_runs WHERE task_id = ? AND status = 'running'").get(taskId)
      if (busy) return null
      const id = randomUUID()
      this.db
        .prepare("INSERT INTO automation_runs (id, task_id, trigger, status, provider_id, started_at) VALUES (?, ?, ?, 'running', ?, ?)")
        .run(id, taskId, trigger, providerId, this.stamp())
      return this.getRun(id)
    })
  }

  finishRun(id: string, result: { status: AgentRunStatus; text?: string; error?: string; usage?: AgentUsage; conversationId?: string }): void {
    this.db
      .prepare(
        `UPDATE automation_runs SET status = ?, finished_at = ?, output_text = ?, error = ?, usage_json = ?, conversation_id = ?
         WHERE id = ? AND status = 'running'`,
      )
      .run(result.status, this.stamp(), result.text ?? null, result.error ?? null, result.usage ? JSON.stringify(result.usage) : null, result.conversationId ?? null, id)
  }

  /** After a crash or forced quit, nothing is still running. */
  recoverStaleRuns(): number {
    const out = this.db
      .prepare("UPDATE automation_runs SET status = 'failed', finished_at = ?, error = 'app_restarted' WHERE status = 'running'")
      .run(this.stamp())
    return num(out.changes)
  }

  getRun(id: string): AutomationRun | null {
    const row = this.db.prepare(`${RUN_SELECT} WHERE r.id = ?`).get(id) as Row | undefined
    return row ? toRun(row) : null
  }

  listRuns(taskId?: string, limit = 20): AutomationRun[] {
    const rows = taskId
      ? this.db.prepare(`${RUN_SELECT} WHERE r.task_id = ? ORDER BY r.started_at DESC LIMIT ?`).all(taskId, limit)
      : this.db.prepare(`${RUN_SELECT} ORDER BY r.started_at DESC LIMIT ?`).all(limit)
    return (rows as Row[]).map(toRun)
  }

  // --- leads -------------------------------------------------------------

  /** Upsert by (day, postUrl). Refreshes drafts but keeps every action already taken. */
  saveLeads(runId: string | null, leads: Lead[], day = localDay(this.now())): number {
    const now = this.stamp()
    const stmt = this.db.prepare(
      `INSERT INTO leads (id, day, post_url, run_id, product_name, platform, website_url, published_at, comment_count,
         visual_angle, comment_draft, composer_prompt, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(day, post_url) DO UPDATE SET run_id = excluded.run_id, product_name = excluded.product_name,
         platform = excluded.platform, website_url = excluded.website_url, published_at = excluded.published_at,
         comment_count = excluded.comment_count, visual_angle = excluded.visual_angle,
         comment_draft = excluded.comment_draft, composer_prompt = excluded.composer_prompt, updated_at = excluded.updated_at`,
    )
    return this.tx(() => {
      for (const l of leads) {
        stmt.run(randomUUID(), day, l.postUrl, runId, l.productName, l.platform ?? null, l.websiteUrl ?? null, l.publishedAt ?? null,
          l.commentCount ?? null, l.visualAngle ?? null, l.commentDraft, l.composerPrompt, now, now)
      }
      return leads.length
    })
  }

  listLeads(day = localDay(this.now())): LeadRecord[] {
    return (this.db.prepare("SELECT * FROM leads WHERE day = ? ORDER BY created_at, product_name").all(day) as Row[]).map(toLead)
  }

  updateLead(id: string, patch: LeadPatch): LeadRecord | null {
    const fields: Array<[string, unknown]> = []
    if (patch.videoCreated !== undefined) fields.push(["video_created", patch.videoCreated ? 1 : 0])
    if (patch.commented !== undefined) fields.push(["commented", patch.commented ? 1 : 0])
    if (patch.skipped !== undefined) fields.push(["skipped", patch.skipped ? 1 : 0])
    if (patch.actualComment !== undefined) fields.push(["actual_comment", patch.actualComment])
    if (patch.commentUrl !== undefined) fields.push(["comment_url", patch.commentUrl])
    if (patch.projectId !== undefined) fields.push(["project_id", patch.projectId])
    if (patch.notes !== undefined) fields.push(["notes", patch.notes])
    if (fields.length) {
      const sets = fields.map(([col]) => `${col} = ?`).join(", ")
      this.db.prepare(`UPDATE leads SET ${sets}, updated_at = ? WHERE id = ?`).run(...fields.map(([, v]) => v as never), this.stamp(), id)
    }
    const row = this.db.prepare("SELECT * FROM leads WHERE id = ?").get(id) as Row | undefined
    return row ? toLead(row) : null
  }

  summary(day = localDay(this.now())): DaySummary {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS leads, COALESCE(SUM(video_created), 0) AS videos, COALESCE(SUM(commented), 0) AS comments,
           COALESCE(SUM(skipped), 0) AS skipped FROM leads WHERE day = ?`,
      )
      .get(day) as Row
    return { day, leads: num(row.leads), videos: num(row.videos), comments: num(row.comments), skipped: num(row.skipped) }
  }

  // ---- Local CLI Chat Sessions (Path B: ACP / MCP) -------------------------

  listLocalSessions(projectId?: string): Array<{
    id: string
    projectId: string
    providerId: ProviderId
    model: string
    title: string
    remoteSessionId: string | null
    createdAt: string
    updatedAt: string
  }> {
    const rows = (
      projectId
        ? this.db
            .prepare("SELECT * FROM local_sessions WHERE project_id = ? ORDER BY updated_at DESC LIMIT 50")
            .all(projectId)
        : this.db
            .prepare("SELECT * FROM local_sessions ORDER BY updated_at DESC LIMIT 50")
            .all()
    ) as Row[]
    return rows.map((r) => ({
      id: String(r.id),
      projectId: String(r.project_id),
      providerId: r.provider_id as ProviderId,
      model: String(r.model),
      title: String(r.title),
      remoteSessionId: str(r.remote_session_id),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }))
  }

  getLocalSession(sessionId: string) {
    const r = this.db.prepare("SELECT * FROM local_sessions WHERE id = ?").get(sessionId) as Row | undefined
    if (!r) return null
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      providerId: r.provider_id as ProviderId,
      model: String(r.model),
      title: String(r.title),
      remoteSessionId: str(r.remote_session_id),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }
  }

  createLocalSession(input: {
    id?: string
    projectId: string
    providerId: ProviderId
    model: string
    title: string
    remoteSessionId?: string | null
  }) {
    const id = input.id ?? `local:${randomUUID()}`
    const t = this.stamp()
    this.db
      .prepare(
        `INSERT INTO local_sessions (id, project_id, provider_id, model, title, remote_session_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.projectId, input.providerId, input.model, input.title, input.remoteSessionId ?? null, t, t)
    return this.getLocalSession(id)!
  }

  updateLocalSession(
    sessionId: string,
    patch: { title?: string; model?: string; remoteSessionId?: string | null },
  ): void {
    const existing = this.getLocalSession(sessionId)
    if (!existing) return
    this.db
      .prepare(
        `UPDATE local_sessions SET title = ?, model = ?, remote_session_id = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        patch.title ?? existing.title,
        patch.model ?? existing.model,
        patch.remoteSessionId === undefined ? existing.remoteSessionId : patch.remoteSessionId,
        this.stamp(),
        sessionId,
      )
  }

  deleteLocalSession(sessionId: string): void {
    this.db.prepare("DELETE FROM local_sessions WHERE id = ?").run(sessionId)
  }

  listLocalTurns(sessionId: string): Array<Record<string, unknown>> {
    const rows = this.db
      .prepare("SELECT turn_json FROM local_turns WHERE session_id = ? ORDER BY created_at ASC")
      .all(sessionId) as Row[]
    const out: Array<Record<string, unknown>> = []
    for (const r of rows) {
      try {
        const parsed = JSON.parse(String(r.turn_json)) as Record<string, unknown>
        out.push(parsed)
      } catch {
        // Skip corrupted row
      }
    }
    return out
  }

  upsertLocalTurn(sessionId: string, turnId: string, seq: number, turn: Record<string, unknown>): void {
    const t = this.stamp()
    const payload = JSON.stringify(turn)
    this.db
      .prepare(
        `INSERT INTO local_turns (id, session_id, seq, turn_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET seq = excluded.seq, turn_json = excluded.turn_json, updated_at = excluded.updated_at`,
      )
      .run(turnId, sessionId, seq, payload, t, t)
    this.db.prepare("UPDATE local_sessions SET updated_at = ? WHERE id = ?").run(t, sessionId)
  }

  // ---- Daily Reports & General Task Artifacts ------------------------------

  saveReport(input: {
    id?: string
    day?: string
    taskId?: string | null
    runId?: string | null
    title: string
    markdown: string
  }): ReportRecord {
    const id = input.id ?? randomUUID()
    const day = input.day ?? localDay(this.now())
    const now = this.stamp()
    this.db
      .prepare(
        `INSERT INTO daily_reports (id, day, task_id, run_id, title, markdown, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, day, input.taskId ?? null, input.runId ?? null, input.title, input.markdown, now, now)
    return this.getReport(id)!
  }

  getReport(id: string): ReportRecord | null {
    const row = this.db.prepare("SELECT * FROM daily_reports WHERE id = ?").get(id) as Row | undefined
    return row ? toReport(row) : null
  }

  listReports(limit = 30): ReportRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM daily_reports ORDER BY day DESC, created_at DESC LIMIT ?")
      .all(limit) as Row[]
    return rows.map(toReport)
  }

  updateReportDelivery(
    id: string,
    patch: { deliveredEmail?: boolean; deliveredWebhook?: boolean; deliveryError?: string | null },
  ): ReportRecord | null {
    const existing = this.getReport(id)
    if (!existing) return null
    this.db
      .prepare(
        `UPDATE daily_reports
         SET delivered_email = ?, delivered_webhook = ?, delivery_error = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        (patch.deliveredEmail ?? existing.deliveredEmail) ? 1 : 0,
        (patch.deliveredWebhook ?? existing.deliveredWebhook) ? 1 : 0,
        patch.deliveryError !== undefined ? patch.deliveryError : existing.deliveryError,
        this.stamp(),
        id,
      )
    return this.getReport(id)
  }

  deleteReport(id: string): void {
    this.db.prepare("DELETE FROM daily_reports WHERE id = ?").run(id)
  }
}

const RUN_SELECT = `SELECT r.*, (SELECT COUNT(*) FROM leads l WHERE l.run_id = r.id) AS lead_count FROM automation_runs r`

function toAutomation(r: Row): Automation {
  const deliveryRaw = str(r.delivery_json)
  let delivery: AutomationDeliveryConfig | null = null
  if (deliveryRaw) {
    try {
      delivery = JSON.parse(deliveryRaw) as AutomationDeliveryConfig
    } catch {
      delivery = null
    }
  }
  return {
    id: String(r.id),
    name: String(r.name),
    kind: r.kind as TaskKind,
    providerId: r.provider_id as AutomationProviderId,
    prompt: String(r.prompt),
    model: str(r.model),
    timeoutSec: num(r.timeout_sec),
    enabled: num(r.enabled) !== 0,
    cronExpr: str(r.cron_expr),
    timezone: str(r.timezone),
    catchUpOnWake: num(r.catch_up_on_wake) !== 0,
    includeGit: num(r.include_git) !== 0,
    delivery,
    nextRunAt: str(r.next_run_at),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  }
}

function toRun(r: Row): AutomationRun {
  const usage = str(r.usage_json)
  return {
    id: String(r.id),
    taskId: String(r.task_id),
    trigger: r.trigger as RunTrigger,
    status: r.status as RunStatus,
    providerId: r.provider_id as AutomationProviderId,
    startedAt: String(r.started_at),
    finishedAt: str(r.finished_at),
    outputText: str(r.output_text),
    error: str(r.error),
    usage: usage ? (JSON.parse(usage) as AgentUsage) : null,
    leadCount: num(r.lead_count),
  }
}

function toReport(r: Row): ReportRecord {
  return {
    id: String(r.id),
    day: String(r.day),
    taskId: str(r.task_id),
    runId: str(r.run_id),
    title: String(r.title),
    markdown: String(r.markdown),
    deliveredEmail: num(r.delivered_email) === 1,
    deliveredWebhook: num(r.delivered_webhook) === 1,
    deliveryError: str(r.delivery_error),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  }
}

function toLead(r: Row): LeadRecord {
  return {
    id: String(r.id),
    day: String(r.day),
    runId: str(r.run_id),
    productName: String(r.product_name),
    postUrl: String(r.post_url),
    platform: opt(str(r.platform)),
    websiteUrl: opt(str(r.website_url)),
    publishedAt: opt(str(r.published_at)),
    commentCount: r.comment_count === null ? undefined : num(r.comment_count),
    visualAngle: opt(str(r.visual_angle)),
    commentDraft: String(r.comment_draft),
    composerPrompt: String(r.composer_prompt),
    videoCreated: num(r.video_created) === 1,
    commented: num(r.commented) === 1,
    skipped: num(r.skipped) === 1,
    actualComment: str(r.actual_comment),
    commentUrl: str(r.comment_url),
    projectId: str(r.project_id),
    notes: str(r.notes),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  }
}
