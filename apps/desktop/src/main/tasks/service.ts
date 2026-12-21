import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"

import type { AgentRunner } from "../agents/runner"
import type { AgentEvent, AgentUsage, ProviderId } from "../agents/types"
import type { GmailService } from "../integrations/gmail"
import {
  localDay,
  type Automation,
  type AutomationDeliveryConfig,
  type AutomationProviderId,
  type AutomationRun,
  type Ledger,
  type ReportRecord,
  type RunTrigger,
} from "../ledger/store"
import type { AuthorizedFoldersStore } from "../sessions/desktopTools"
import { collectLocalGitCommits, deliverReport } from "./delivery"
import { LEADS_SCHEMA, normalizeLeads } from "./leads"

export type AutomationRunEvent =
  | { type: "started"; run: AutomationRun }
  | { type: "progress"; runId: string; event: AgentEvent }
  | { type: "finished"; run: AutomationRun; report?: ReportRecord }

export class TaskBusyError extends Error {
  constructor() {
    super("This task is already running")
  }
}

export interface TaskServiceOptions {
  apiOrigin?: string
  dataDir?: string
  folders?: AuthorizedFoldersStore
  gmail?: GmailService
  fetchImpl?: typeof fetch
  today?: () => string
}

function parseCliModel(model: string | null | undefined): { provider: ProviderId; innerModel: string } | null {
  if (!model) return null
  const m = /^cli:(agy|claude-code):(.+)$/.exec(model.trim())
  if (!m) return null
  return { provider: m[1] as ProviderId, innerModel: m[2]! }
}

/**
 * Unified Rookie Automation Runner.
 *
 * Supports ALL 3 model quotas transparently with zero CLI lock-in:
 * 1. Rookie Cloud models (`DeepSeek-Flash`, `MiniMax-M4`, etc.) -> `/api/v1/automations/run` (Rookie credits)
 * 2. Desktop BYOK models (`local:anthropic:*`, `local:openai:*`, `local:gemini:*`, ...) -> `/api/v1/automations/run` via Keychain WS Relay (0 Rookie credits)
 * 3. Host CLI models (`cli:agy:*`, `cli:claude-code:*`) -> local `AgentRunner` (host CLI subscription quota)
 *
 * When a task's `model` is null, it automatically follows the user's Home Composer selected model!
 */
export class TaskService {
  private readonly handles = new Map<string, { cancel: () => void; done: Promise<void> }>()
  private readonly apiOrigin: string
  private readonly fetchImpl: typeof fetch
  private readonly folders?: AuthorizedFoldersStore
  private readonly gmail?: GmailService
  private readonly today: () => string
  private readonly defaultModelPath?: string
  private authToken: string | null = null
  private composerDefaultModel: string | null = null

  constructor(
    private readonly ledger: Ledger,
    private readonly runner: AgentRunner,
    private readonly workRoot: string,
    private readonly emit: (event: AutomationRunEvent) => void,
    optionsOrToday: TaskServiceOptions | (() => string) = {},
  ) {
    const opts: TaskServiceOptions =
      typeof optionsOrToday === "function" ? { today: optionsOrToday } : optionsOrToday
    this.apiOrigin = (opts.apiOrigin ?? "http://127.0.0.1:8018").replace(/\/+$/, "")
    this.fetchImpl = opts.fetchImpl ?? fetch
    this.folders = opts.folders
    this.gmail = opts.gmail
    this.today = opts.today ?? (() => localDay())
    if (opts.dataDir) {
      this.defaultModelPath = join(opts.dataDir, "composer-default-model.json")
      this.loadComposerDefaultModel()
    }
  }

  syncAuth(token: string | null): void {
    this.authToken = token
  }

  syncComposerDefaultModel(model: string | null): void {
    const clean = model && model.trim() ? model.trim() : null
    this.composerDefaultModel = clean
    if (this.defaultModelPath) {
      try {
        mkdirSync(join(this.defaultModelPath, ".."), { recursive: true, mode: 0o700 })
        writeFileSync(this.defaultModelPath, JSON.stringify({ model: clean }), { mode: 0o600 })
      } catch {
        // Best-effort persistence
      }
    }
  }

  getComposerDefaultModel(): string | null {
    return this.composerDefaultModel
  }

  private loadComposerDefaultModel(): void {
    if (!this.defaultModelPath || !existsSync(this.defaultModelPath)) return
    try {
      const parsed = JSON.parse(readFileSync(this.defaultModelPath, "utf8")) as { model?: unknown }
      if (typeof parsed.model === "string" && parsed.model.trim()) {
        this.composerDefaultModel = parsed.model.trim()
      }
    } catch {
      // Ignore corrupt file
    }
  }

  async deliverExistingReport(
    reportId: string,
    deliveryOverride?: AutomationDeliveryConfig,
  ): Promise<ReportRecord> {
    const report = this.ledger.getReport(reportId)
    if (!report) throw new Error("Report not found")
    const task = report.taskId ? this.ledger.getAutomation(report.taskId) : null
    const delivery = deliveryOverride ?? task?.delivery ?? { emailEnabled: true }
    const outcome = await deliverReport({
      report,
      delivery,
      gmail: this.gmail,
      fetchImpl: this.fetchImpl,
    })
    return (
      this.ledger.updateReportDelivery(report.id, {
        deliveredEmail: outcome.deliveredEmail || report.deliveredEmail,
        deliveredWebhook: outcome.deliveredWebhook || report.deliveredWebhook,
        deliveryError: outcome.deliveryError,
      }) ?? report
    )
  }

  private resolveExecutionTarget(task: Automation): {
    mode: "cli" | "rookie_api"
    providerId: AutomationProviderId
    model: string
    cliProvider?: ProviderId
    cliInnerModel?: string
  } {
    const chosen = (task.model && task.model.trim()) || this.composerDefaultModel || null
    const cliFromModel = parseCliModel(chosen)
    if (cliFromModel) {
      return {
        mode: "cli",
        providerId: cliFromModel.provider,
        model: chosen!,
        cliProvider: cliFromModel.provider,
        cliInnerModel: cliFromModel.innerModel,
      }
    }
    // Legacy tasks explicitly pinned to a CLI provider without a cloud/BYOK model string
    if (!chosen && (task.providerId === "agy" || task.providerId === "claude-code")) {
      return {
        mode: "cli",
        providerId: task.providerId,
        model: `cli:${task.providerId}:default`,
        cliProvider: task.providerId,
      }
    }
    return {
      mode: "rookie_api",
      providerId: "rookie",
      model: chosen || "DeepSeek-Flash",
    }
  }

  runNow(taskId: string, trigger: RunTrigger = "manual"): AutomationRun {
    const task = this.ledger.getAutomation(taskId)
    if (!task) throw new Error("Unknown task")
    const target = this.resolveExecutionTarget(task)
    const run = this.ledger.startRun(task.id, target.providerId, trigger)
    if (!run) throw new TaskBusyError()
    this.emit({ type: "started", run })

    let cancelActive = () => {}
    const entry = {
      cancel: () => cancelActive(),
      done: Promise.resolve(),
    }

    entry.done = (async () => {
      const day = /^\d{4}-\d{2}-\d{2}$/.test(this.today()) ? this.today() : localDay()
      let savedReport: ReportRecord | undefined
      try {
        const localContext = await this.buildLocalContext(task, day)
        const outcome =
          target.mode === "cli"
            ? await this.runViaCli(task, run.id, day, target.cliProvider!, target.cliInnerModel, localContext, (fn) => {
                cancelActive = fn
              })
            : await this.runViaRookieApi(task, run.id, day, target.model, localContext, (fn) => {
                cancelActive = fn
              })

        if (outcome.status === "succeeded") {
          if (task.kind === "leads") {
            const leads = normalizeLeads(outcome.structured)
            this.ledger.saveLeads(run.id, leads, day)
          } else if (outcome.text && outcome.text.trim()) {
            savedReport = this.ledger.saveReport({
              day,
              taskId: task.id,
              runId: run.id,
              title: task.name,
              markdown: outcome.text.trim(),
            })
            if (task.delivery && (task.delivery.emailEnabled || task.delivery.webhookUrl)) {
              const deliveryOutcome = await deliverReport({
                report: savedReport,
                delivery: task.delivery,
                gmail: this.gmail,
                fetchImpl: this.fetchImpl,
              })
              savedReport =
                this.ledger.updateReportDelivery(savedReport.id, deliveryOutcome) ?? savedReport
            }
          }
        }
        this.ledger.finishRun(run.id, outcome)
      } catch (err) {
        this.ledger.finishRun(run.id, {
          status: "failed",
          error: err instanceof Error ? err.message : String(err),
        })
      } finally {
        this.handles.delete(run.id)
        const settled = this.ledger.getRun(run.id)
        if (settled) this.emit({ type: "finished", run: settled, ...(savedReport ? { report: savedReport } : {}) })
      }
    })()

    this.handles.set(run.id, entry)
    return run
  }

  private async buildLocalContext(task: Automation, day: string): Promise<Record<string, unknown> | null> {
    if (task.kind === "leads" && !task.includeGit) return null
    const ctx: Record<string, unknown> = { day }
    if (task.kind === "daily_report") {
      ctx.summary = this.ledger.summary(day)
      ctx.leads = this.ledger.listLeads(day)
    }
    if (task.includeGit && this.folders) {
      const repos = await collectLocalGitCommits(this.folders.list(), day)
      if (repos.length > 0) ctx.git_commits = repos
    }
    return ctx
  }

  private async runViaCli(
    task: Automation,
    runId: string,
    day: string,
    cliProvider: ProviderId,
    cliInnerModel: string | undefined,
    localContext: Record<string, unknown> | null,
    registerCancel: (fn: () => void) => void,
  ): Promise<{ status: "succeeded" | "failed" | "cancelled" | "timed_out"; text?: string; structured?: unknown; error?: string; usage?: AgentUsage; conversationId?: string }> {
    const cwd = await mkdtemp(join(this.workRoot, "run-"))
    try {
      const ctxBlock = localContext
        ? `\n\n[Local Desktop Ledger & Context for ${day}]\n\`\`\`json\n${JSON.stringify(localContext, null, 2).slice(0, 32_000)}\n\`\`\``
        : ""
      const schemaInstruction =
        task.kind === "leads"
          ? `\n\nToday is ${day}. Return the final answer as JSON matching the provided schema.`
          : `\n\nTarget date: ${day}. Return the complete Markdown report directly.`
      const handle = this.runner.run(
        {
          provider: cliProvider,
          cwd,
          access: "research",
          model: cliInnerModel,
          timeoutSec: task.timeoutSec,
          ...(task.kind === "leads" ? { jsonSchema: LEADS_SCHEMA as unknown as Record<string, unknown> } : {}),
          prompt: `${task.prompt}${ctxBlock}${schemaInstruction}`,
        },
        (event) => this.emit({ type: "progress", runId, event }),
      )
      registerCancel(() => {
        this.runner.cancel(handle.runId)
      })
      return await handle.done
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  }

  private async runViaRookieApi(
    task: Automation,
    runId: string,
    day: string,
    model: string,
    localContext: Record<string, unknown> | null,
    registerCancel: (fn: () => void) => void,
  ): Promise<{ status: "succeeded" | "failed" | "cancelled" | "timed_out"; text?: string; structured?: unknown; error?: string; usage?: AgentUsage }> {
    if (!this.authToken) {
      return { status: "failed", error: "Sign in to Rookie to run cloud or BYOK automations." }
    }
    const controller = new AbortController()
    let cancelled = false
    registerCancel(() => {
      cancelled = true
      controller.abort()
    })

    const timeoutTimer = setTimeout(() => controller.abort(), Math.max(60, task.timeoutSec) * 1000)
    timeoutTimer.unref()

    try {
      const res = await this.fetchImpl(`${this.apiOrigin}/api/v1/automations/run`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.authToken}`,
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify({
          kind: task.kind,
          prompt: task.prompt,
          model,
          day,
          local_context: localContext,
          run_id: runId,
        }),
        signal: controller.signal,
      })

      if (!res.ok) {
        let detail = `HTTP ${res.status}`
        try {
          const errJson = (await res.json()) as { detail?: string }
          if (errJson.detail) detail = errJson.detail
        } catch {
          // ignore
        }
        return { status: "failed", error: detail }
      }

      if (!res.body) {
        return { status: "failed", error: "Empty response stream from Rookie automation server." }
      }

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ""
      let fullText = ""
      let structured: unknown
      let usage: AgentUsage | undefined
      let errorMsg: string | undefined

      const handleEvent = (evName: string, dataStr: string) => {
        let data: Record<string, unknown>
        try {
          data = JSON.parse(dataStr) as Record<string, unknown>
        } catch {
          return
        }
        if (evName === "tool" && typeof data.name === "string") {
          this.emit({ type: "progress", runId, event: { type: "tool", name: data.name, input: data.input } })
        } else if (evName === "text" && typeof data.delta === "string") {
          fullText += data.delta
          this.emit({ type: "progress", runId, event: { type: "text", delta: data.delta } })
        } else if (evName === "result") {
          if (typeof data.text === "string" && data.text) fullText = data.text
          if (data.structured !== undefined) structured = data.structured
          if (data.usage && typeof data.usage === "object") {
            const u = data.usage as Record<string, unknown>
            usage = {
              inputTokens: typeof u.inputTokens === "number" ? u.inputTokens : undefined,
              outputTokens: typeof u.outputTokens === "number" ? u.outputTokens : undefined,
              costUsd: typeof u.costUsd === "number" ? u.costUsd : undefined,
            }
          }
          this.emit({
            type: "progress",
            runId,
            event: { type: "result", text: fullText, structured, usage },
          })
        } else if (evName === "error") {
          errorMsg = typeof data.message === "string" ? data.message : "Automation failed"
          this.emit({ type: "progress", runId, event: { type: "error", message: errorMsg } })
        }
      }

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let idx: number
        while ((idx = buffer.indexOf("\n\n")) !== -1) {
          const block = buffer.slice(0, idx)
          buffer = buffer.slice(idx + 2)
          let evName = "message"
          const dataLines: string[] = []
          for (const line of block.split(/\r?\n/)) {
            if (line.startsWith("event:")) evName = line.slice(6).trim()
            else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim())
          }
          if (dataLines.length > 0) handleEvent(evName, dataLines.join("\n"))
        }
      }

      if (cancelled) return { status: "cancelled", text: fullText }
      if (errorMsg) return { status: "failed", text: fullText, error: errorMsg }
      return { status: "succeeded", text: fullText, structured, usage }
    } catch (err) {
      if (cancelled) return { status: "cancelled" }
      if (err instanceof Error && err.name === "AbortError") {
        return { status: "timed_out", error: "Automation timed out" }
      }
      return { status: "failed", error: err instanceof Error ? err.message : String(err) }
    } finally {
      clearTimeout(timeoutTimer)
    }
  }

  cancel(runId: string): boolean {
    const entry = this.handles.get(runId)
    if (!entry) return false
    entry.cancel()
    return true
  }

  /** Cancel everything and wait until each run is settled in the ledger. */
  async dispose(): Promise<void> {
    for (const h of this.handles.values()) h.cancel()
    const pending = [...this.handles.values()].map((h) => h.done)
    await this.runner.disposeAll()
    await Promise.all(pending)
  }
}
