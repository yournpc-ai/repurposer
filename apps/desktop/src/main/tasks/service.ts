import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"

import type { AgentRunner } from "../agents/runner"
import type { AgentEvent, AgentUsage, ProviderId } from "../agents/types"
import type { BrowserScoutResult, CommunityPlatform } from "../browser/communityBrowserHelpers"
import {
  localDay,
  type Automation,
  type AutomationProviderId,
  type AutomationRun,
  type Ledger,
  type RunTrigger,
} from "../ledger/store"
import type { DesktopAgentStreamEvent } from "../sessions/types"
import { LEADS_SCHEMA, normalizeLeads, type Lead } from "./leads"

export type AutomationRunEvent =
  | { type: "started"; run: AutomationRun }
  | { type: "progress"; runId: string; event: AgentEvent }
  | { type: "finished"; run: AutomationRun; needsLoginPlatform?: CommunityPlatform }

export class TaskBusyError extends Error {
  constructor() {
    super("This task is already running")
  }
}

export interface BrowserScouter {
  scout(
    platform: CommunityPlatform,
    query: string,
    maxResults?: number,
    signal?: AbortSignal,
  ): Promise<BrowserScoutResult>
}

export interface TaskServiceOptions {
  apiOrigin?: string
  dataDir?: string
  browser?: BrowserScouter
  emitAgentEvent?: (ev: DesktopAgentStreamEvent) => void
  fetchImpl?: typeof fetch
  today?: () => string
}

function parseCliModel(model: string | null | undefined): { provider: ProviderId; innerModel: string } | null {
  if (!model) return null
  const m = /^cli:(agy|claude-code):(.+)$/.exec(model.trim())
  if (!m) return null
  return { provider: m[1] as ProviderId, innerModel: m[2]! }
}

function buildLeadsMarkdownBrief(task: Automation, day: string, leads: Lead[], summaryText?: string): string {
  const lines: string[] = [
    `## ${task.name} · ${day}`,
    "",
  ]
  if (summaryText && summaryText.trim()) {
    lines.push(summaryText.trim(), "")
  }
  if (leads.length === 0) {
    lines.push("本次巡检暂未筛选到符合条件的新动态。你可以直接在下方追问调整关键词，或稍后再试。")
    return lines.join("\n")
  }
  lines.push(`共筛选出 **${leads.length} 条** 高价值社区线索（右侧「社区线索」边栏已同步打开，可直接一键跳转预填评论或填入输入框开拍）：`, "")
  leads.forEach((lead, idx) => {
    const badge = lead.platform ? ` \`${lead.platform}\`` : ""
    lines.push(`### ${idx + 1}. [${lead.productName}](${lead.postUrl})${badge}`)
    if (lead.visualAngle) lines.push(`- **视频切入点**：${lead.visualAngle}`)
    lines.push(`- **建议回复**：${lead.commentDraft}`)
    lines.push("")
  })
  lines.push("你可以直接回复「帮我按第 1 条拍一条 20 秒回应短片」，或在右侧边栏点击 **在浏览器打开并预填评论** / **填入输入框开拍**。")
  return lines.join("\n")
}

/**
 * Unified Rookie Automation Runner.
 *
 * - Supports ALL 3 model quotas (Rookie Cloud credits / Desktop BYOK / Host CLI) and follows
 *   the user's Home Composer selected model when `task.model` is null.
 * - For YouTube & X tasks, runs Rookie Desktop's silent background Chromium browser first
 *   (using persistent cookies) to fetch live posts/videos. If login is required, cleanly asks
 *   the user inside the generated Sidebar conversation without intrusive popups.
 * - Every run automatically opens a real Rookie Project + Sidebar conversation so the user can
 *   review Markdown output, interact with the Right Workbench Community Tab, or shoot a response
 *   video directly inside the same conversation.
 */
export class TaskService {
  private readonly handles = new Map<string, { cancel: () => void; done: Promise<void> }>()
  private readonly runningSessions = new Set<string>()
  private readonly apiOrigin: string
  private readonly fetchImpl: typeof fetch
  private readonly browser?: BrowserScouter
  private readonly emitAgentEvent?: (ev: DesktopAgentStreamEvent) => void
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
    this.browser = opts.browser
    this.emitAgentEvent = opts.emitAgentEvent
    this.today = opts.today ?? (() => localDay())
    if (opts.dataDir) {
      this.defaultModelPath = join(opts.dataDir, "composer-default-model.json")
      this.loadComposerDefaultModel()
    }
  }

  syncAuth(token: string | null): void {
    this.authToken = token
  }

  isSessionRunning(sessionId: string): boolean {
    return this.runningSessions.has(sessionId)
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

  private async createProjectForRun(title: string): Promise<string | null> {
    if (!this.authToken) return null
    try {
      const res = await this.fetchImpl(`${this.apiOrigin}/api/v1/projects`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.authToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ title: title.slice(0, 120) }),
      })
      if (!res.ok) return null
      const json = (await res.json()) as { id?: string }
      return typeof json.id === "string" && json.id ? json.id : null
    } catch {
      return null
    }
  }

  runNow(taskId: string, trigger: RunTrigger = "manual"): AutomationRun {
    const task = this.ledger.getAutomation(taskId)
    if (!task) throw new Error("Unknown task")
    const target = this.resolveExecutionTarget(task)
    const run = this.ledger.startRun(task.id, target.providerId, trigger)
    if (!run) throw new TaskBusyError()
    this.emit({ type: "started", run })

    let runCancelled = false
    let cancelActive = () => {
      runCancelled = true
    }
    const entry = {
      cancel: () => {
        runCancelled = true
        cancelActive()
      },
      done: Promise.resolve(),
    }

    entry.done = (async () => {
      const day = /^\d{4}-\d{2}-\d{2}$/.test(this.today()) ? this.today() : localDay()
      const shortDate = day.slice(5)
      const sessionTitle = `⏰ ${task.name} · ${shortDate}`
      const startedAtMs = Date.now()
      const turnId = `turn_${randomUUID()}`

      // 1. Create a real Rookie Project + Sidebar local conversation for this run
      let projectId: string | null = null
      let sessionId: string | null = null
      let seq = 0

      const workItems: Array<Record<string, unknown>> = []
      const buildTurn = (
        status: "working" | "completed" | "failed" | "stopped",
        finalText?: string,
        needsLoginPlatform?: CommunityPlatform,
      ): Record<string, unknown> => ({
        turn_id: turnId,
        run_id: run.id,
        seq,
        status,
        automation_meta: {
          run_id: run.id,
          task_id: task.id,
          task_name: task.name,
          platform: task.platform,
          ...(needsLoginPlatform ? { needs_login_platform: needsLoginPlatform } : {}),
        },
        user: {
          text: task.searchQuery
            ? `[定时任务] ${task.name} · 关键词：${task.searchQuery}`
            : `[定时任务] ${task.name}`,
          at: startedAtMs,
        },
        work: {
          collapsed: status !== "working",
          started_at_ms: startedAtMs,
          elapsed_ms: Math.max(0, Date.now() - startedAtMs),
          items: workItems,
        },
        ...(finalText !== undefined
          ? { final_reply: { text: finalText, streaming: status === "working" } }
          : {}),
      })

      const syncTurn = (
        status: "working" | "completed" | "failed" | "stopped",
        finalText?: string,
        needsLoginPlatform?: CommunityPlatform,
      ) => {
        if (!projectId || !sessionId) return
        seq += 1
        const turn = buildTurn(status, finalText, needsLoginPlatform)
        this.ledger.upsertLocalTurn(sessionId, turnId, seq, turn)
        this.emitAgentEvent?.({
          type: "frame",
          sessionId,
          projectId,
          frame: {
            kind: "turn",
            conversation_id: sessionId,
            turn_id: turnId,
            seq,
            turn,
          },
        })
      }

      const pushToolStep = (label: string, status: "active" | "done" | "failed" = "done") => {
        const callId = `call_${randomUUID().slice(0, 8)}`
        workItems.push({
          id: `run_${callId}`,
          kind: "action_run",
          status: status === "active" ? "running" : "done",
          summary: label,
          active_label: label,
          started_at_ms: Date.now(),
          elapsed_ms: 0,
          calls: [{ id: callId, label, status }],
        })
        syncTurn("working")
        return callId
      }

      let needsLoginPlatform: CommunityPlatform | undefined

      try {
        projectId = await this.createProjectForRun(sessionTitle)
        if (projectId) {
          const createdSession = this.ledger.createLocalSession({
            projectId,
            providerId: target.cliProvider ?? "agy",
            model: target.model,
            title: sessionTitle,
          })
          sessionId = createdSession.id
          this.runningSessions.add(sessionId)
          this.ledger.setRunConversation(run.id, projectId, sessionId)
          syncTurn("working")
          this.emitAgentEvent?.({ type: "sessions_changed", projectId })
        }

        if (runCancelled) {
          syncTurn("stopped", "已手动停止本次巡检。")
          this.ledger.finishRun(run.id, { status: "cancelled" })
          return
        }

        // 2. For YouTube & X tasks, run silent background browser scouting first
        let localContext: Record<string, unknown> | null = null
        if ((task.platform === "youtube" || task.platform === "x") && this.browser) {
          const query = task.searchQuery?.trim() || task.name
          const platformLabel = task.platform === "youtube" ? "YouTube" : "X"
          pushToolStep(`后台浏览器巡检 ${platformLabel}：${query}`, "active")
          this.emit({
            type: "progress",
            runId: run.id,
            event: { type: "tool", name: `browser_scout_${task.platform}`, input: { query } },
          })
          const scoutAbort = new AbortController()
          cancelActive = () => {
            runCancelled = true
            scoutAbort.abort()
          }
          const scout = await this.browser.scout(task.platform, query, 8, scoutAbort.signal)

          if (runCancelled) {
            syncTurn("stopped", "已手动停止本次巡检。")
            this.ledger.finishRun(run.id, { status: "cancelled" })
            return
          }

          if (scout.needsLogin) {
            needsLoginPlatform = task.platform
            const loginMarkdown = [
              `## 需要连接已登录的 ${platformLabel} 浏览器`,
              "",
              `当前尚未检测到可用的 **${platformLabel}** 登录态，已暂停本次巡检以避免弹窗打扰。`,
              "",
              `- **推荐（直接复用你主 Chrome 的登录状态）**：在右侧「**社区线索**」边栏点击 **打开 Chrome 扩展目录**，到 \`chrome://extensions\` 开启开发者模式并加载该文件夹，即可零重复登录直接联动主浏览器。`,
              `- **备选（独立隔离环境）**：点击右侧边栏的 **内置窗口登录 ${platformLabel}**，完成后点击 **重新运行**。`,
            ].join("\n")
            syncTurn("completed", loginMarkdown, task.platform)
            this.ledger.finishRun(run.id, { status: "succeeded", text: loginMarkdown })
            return
          }

          localContext = {
            platform: task.platform,
            query: scout.query,
            browser_via: scout.via ?? "builtin",
            browser_items: scout.items,
            ...(scout.error ? { browser_error: scout.error } : {}),
          }
          const viaLabel =
            scout.via === "extension"
              ? "（Chrome 扩展）"
              : scout.via === "public_http"
                ? "（公开直连）"
                : "（内置浏览器）"
          pushToolStep(`已从 ${platformLabel} 抓取 ${scout.items.length} 条最新动态${viaLabel}`, "done")
        }

        if (runCancelled) {
          syncTurn("stopped", "已手动停止本次巡检。")
          this.ledger.finishRun(run.id, { status: "cancelled" })
          return
        }

        // 3. Execute analysis & draft generation via Rookie Cloud / BYOK / Host CLI
        const outcome =
          target.mode === "cli"
            ? await this.runViaCli(
                task,
                run.id,
                day,
                target.cliProvider!,
                target.cliInnerModel,
                localContext,
                (ev) => {
                  if (ev.type === "tool") pushToolStep(`调用工具 ${ev.name}`, "done")
                },
                (fn) => {
                  cancelActive = fn
                },
              )
            : await this.runViaRookieApi(
                task,
                run.id,
                day,
                target.model,
                localContext,
                (ev) => {
                  if (ev.type === "tool") pushToolStep(`调用工具 ${ev.name}`, "done")
                },
                (fn) => {
                  cancelActive = fn
                },
              )

        let finalMarkdown = outcome.text?.trim() || ""
        if (outcome.status === "succeeded" && task.kind === "leads") {
          const leads = normalizeLeads(outcome.structured)
          this.ledger.saveLeads(run.id, leads, day)
          finalMarkdown = buildLeadsMarkdownBrief(task, day, leads, outcome.text)
        }

        syncTurn(
          outcome.status === "succeeded"
            ? "completed"
            : outcome.status === "cancelled"
              ? "stopped"
              : "failed",
          finalMarkdown || outcome.error || "任务已完成。",
        )
        this.ledger.finishRun(run.id, { ...outcome, text: finalMarkdown || outcome.text })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        syncTurn("failed", `任务执行失败：${msg}`)
        this.ledger.finishRun(run.id, { status: "failed", error: msg })
      } finally {
        this.handles.delete(run.id)
        if (sessionId) {
          this.runningSessions.delete(sessionId)
          if (projectId) this.emitAgentEvent?.({ type: "sessions_changed", projectId })
        }
        const settled = this.ledger.getRun(run.id)
        if (settled) {
          this.emit({
            type: "finished",
            run: settled,
            ...(needsLoginPlatform ? { needsLoginPlatform } : {}),
          })
        }
      }
    })()

    this.handles.set(run.id, entry)
    return run
  }

  private async runViaCli(
    task: Automation,
    runId: string,
    day: string,
    cliProvider: ProviderId,
    cliInnerModel: string | undefined,
    localContext: Record<string, unknown> | null,
    onProgress: (ev: AgentEvent) => void,
    registerCancel: (fn: () => void) => void,
  ): Promise<{
    status: "succeeded" | "failed" | "cancelled" | "timed_out"
    text?: string
    structured?: unknown
    error?: string
    usage?: AgentUsage
    conversationId?: string
  }> {
    const cwd = await mkdtemp(join(this.workRoot, "run-"))
    try {
      const ctxBlock = localContext
        ? `\n\n[Live Community Browser Context for ${day}]\n\`\`\`json\n${JSON.stringify(localContext, null, 2).slice(0, 32_000)}\n\`\`\``
        : ""
      const schemaInstruction =
        task.kind === "leads"
          ? `\n\nToday is ${day}. Return the final answer as JSON matching the provided schema.`
          : `\n\nToday is ${day}. Return a clear Markdown summary of your findings.`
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
        (event) => {
          onProgress(event)
          this.emit({ type: "progress", runId, event })
        },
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
    onProgress: (ev: AgentEvent) => void,
    registerCancel: (fn: () => void) => void,
  ): Promise<{
    status: "succeeded" | "failed" | "cancelled" | "timed_out"
    text?: string
    structured?: unknown
    error?: string
    usage?: AgentUsage
  }> {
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
          const ev: AgentEvent = { type: "tool", name: data.name, input: data.input }
          onProgress(ev)
          this.emit({ type: "progress", runId, event: ev })
        } else if (evName === "text" && typeof data.delta === "string") {
          fullText += data.delta
          const ev: AgentEvent = { type: "text", delta: data.delta }
          onProgress(ev)
          this.emit({ type: "progress", runId, event: ev })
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
          const ev: AgentEvent = { type: "result", text: fullText, structured, usage }
          onProgress(ev)
          this.emit({ type: "progress", runId, event: ev })
        } else if (evName === "error") {
          errorMsg = typeof data.message === "string" ? data.message : "Automation failed"
          const ev: AgentEvent = { type: "error", message: errorMsg }
          onProgress(ev)
          this.emit({ type: "progress", runId, event: ev })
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
