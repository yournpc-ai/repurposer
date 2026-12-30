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
import type { CreatorProfile } from "../ops/store"
import type { DesktopAgentStreamEvent } from "../sessions/types"
import { LEADS_SCHEMA, normalizeLeads, type Lead } from "./leads"
import { scoutOverseasDemand } from "./overseasScout"
import { SEARCH_DEMAND_SCOUT_ID } from "./templates"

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
  getDefaultProfile?: () => CreatorProfile | null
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
  private readonly getDefaultProfile?: () => CreatorProfile | null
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
    this.getDefaultProfile = opts.getDefaultProfile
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

  private async fetchLivePlaybook(profile: CreatorProfile): Promise<string> {
    const sections: string[] = []
    const linkedIds = Array.isArray(profile.linkedDocIds)
      ? profile.linkedDocIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0).slice(0, 4)
      : []

    if (linkedIds.length > 0 && this.authToken) {
      const fetched = await Promise.all(
        linkedIds.map(async (docId) => {
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), 5000)
          timer.unref()
          try {
            const res = await this.fetchImpl(
              `${this.apiOrigin}/api/v1/assets/library/docs/${encodeURIComponent(docId)}`,
              {
                headers: { Authorization: `Bearer ${this.authToken}` },
                signal: controller.signal,
              },
            )
            if (!res.ok) return null
            const data = (await res.json()) as { title?: unknown; content?: unknown }
            const content = typeof data.content === "string" ? data.content.trim() : ""
            if (!content) return null
            const title = typeof data.title === "string" && data.title.trim() ? data.title.trim() : docId
            return `### ${title}\n${content}`
          } catch {
            return null
          } finally {
            clearTimeout(timer)
          }
        }),
      )
      for (const block of fetched) {
        if (block) sections.push(block)
      }
    }

    const localPlaybook = profile.playbookMarkdown?.trim() || ""
    if (localPlaybook) {
      const alreadyIncluded = sections.some((s) => s.includes(localPlaybook.slice(0, 120)))
      if (!alreadyIncluded) sections.push(localPlaybook)
    }
    return sections.join("\n\n").slice(0, 3200).trim()
  }

  private async buildEffectivePrompt(task: Automation): Promise<string> {
    const profile = this.getDefaultProfile?.() ?? null
    if (!profile) return task.prompt
    const hasLinkedDocs = Array.isArray(profile.linkedDocIds) && profile.linkedDocIds.length > 0
    if (
      profile.id === "preset-rookie-growth" &&
      task.id !== SEARCH_DEMAND_SCOUT_ID &&
      !profile.playbookMarkdown?.trim() &&
      !hasLinkedDocs
    ) {
      return task.prompt
    }
    const lines = [
      `[Active Creator Brand Profile: ${profile.name}]`,
      `Niche: ${profile.niche}`,
      `Target Audience: ${profile.audience}`,
      `Tone & Rules: ${profile.toneGuidelines}`,
      `CTA Goal: ${profile.ctaGoal}`,
    ]
    if (profile.keywords.length > 0) {
      lines.push(`User Search Keywords / Topics: ${profile.keywords.join(", ")}`)
    }
    if (profile.bannedWords.length > 0) {
      lines.push(`Forbidden Words (NEVER use): ${profile.bannedWords.join(", ")}`)
    }
    const livePlaybook = await this.fetchLivePlaybook(profile)
    if (livePlaybook) {
      lines.push(`Channel Operating Playbook:\n${livePlaybook}`)
    }
    lines.push("")
    return `${lines.join("\n")}${task.prompt}`
  }

  runNow(taskId: string, trigger: RunTrigger = "manual"): AutomationRun {
    const baseTask = this.ledger.getAutomation(taskId)
    if (!baseTask) throw new Error("Unknown task")
    const task: Automation = { ...baseTask }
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
      let needsLoginPlatform: CommunityPlatform | undefined

      try {
        task.prompt = await this.buildEffectivePrompt(baseTask)
        if (runCancelled) {
          this.ledger.finishRun(run.id, { status: "cancelled" })
          return
        }

        // 1. For YouTube & X tasks, run silent background browser scouting first (zero empty Cloud Project creation!)
        let localContext: Record<string, unknown> | null = null
        if ((task.platform === "youtube" || task.platform === "x") && this.browser) {
          const query = task.searchQuery?.trim() || task.name
          const platformLabel = task.platform === "youtube" ? "YouTube" : "X"
          this.emit({
            type: "progress",
            runId: run.id,
            event: { kind: "tool", name: `browser_scout_${task.platform}`, state: "running" },
          })
          const scoutAbort = new AbortController()
          cancelActive = () => {
            runCancelled = true
            scoutAbort.abort()
          }
          const scout = await this.browser.scout(task.platform, query, 8, scoutAbort.signal)

          if (runCancelled) {
            this.ledger.finishRun(run.id, { status: "cancelled" })
            return
          }

          if (scout.needsLogin) {
            needsLoginPlatform = task.platform
            const loginMarkdown = `Sign in to ${platformLabel} in Chrome (or built-in browser) to continue scouting.`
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
        }

        // 1b. For search-demand scout, pre-fetch zero-login overseas signals (YouTube autocomplete + Shorts/videos + Reddit debates + HN)
        if (!localContext && task.id === SEARCH_DEMAND_SCOUT_ID) {
          const profile = this.getDefaultProfile?.() ?? null
          const queries = [
            ...(task.searchQuery?.trim() ? [task.searchQuery.trim()] : []),
            ...(profile?.keywords ?? []).slice(0, 3),
            ...(profile?.niche ? [profile.niche] : []),
          ].filter(Boolean)
          this.emit({
            type: "progress",
            runId: run.id,
            event: { kind: "tool", name: "overseas_public_scout", state: "running" },
          })
          const scoutAbort = new AbortController()
          cancelActive = () => {
            runCancelled = true
            scoutAbort.abort()
          }
          const overseas = await scoutOverseasDemand({
            queries,
            fetchImpl: this.fetchImpl,
            signal: scoutAbort.signal,
          })
          if (runCancelled) {
            this.ledger.finishRun(run.id, { status: "cancelled" })
            return
          }
          localContext = {
            platform: "overseas_public",
            overseas_scout: overseas,
          }
        }

        if (runCancelled) {
          this.ledger.finishRun(run.id, { status: "cancelled" })
          return
        }

        // 2. Execute analysis & draft generation via Rookie Cloud / BYOK / Host CLI
        const outcome =
          target.mode === "cli"
            ? await this.runViaCli(
                task,
                run.id,
                day,
                target.cliProvider!,
                target.cliInnerModel,
                localContext,
                () => {},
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
                () => {},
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

        this.ledger.finishRun(run.id, { ...outcome, text: finalMarkdown || outcome.text })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        this.ledger.finishRun(run.id, { status: "failed", error: msg })
      } finally {
        this.handles.delete(run.id)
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
          const ev: AgentEvent = { kind: "tool", name: data.name, state: "running" }
          onProgress(ev)
          this.emit({ type: "progress", runId, event: ev })
        } else if (evName === "text" && typeof data.delta === "string") {
          fullText += data.delta
          const ev: AgentEvent = { kind: "text", text: data.delta }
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
            }
          }
        } else if (evName === "error") {
          errorMsg = typeof data.message === "string" ? data.message : "Automation failed"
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
