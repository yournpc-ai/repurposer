import { chmodSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import type { LocalCliModelStore } from "../models/cliStore"
import type { CliTurnStartMessage } from "../models/relay"
import type { AcpPromptContentBlock, AcpUsage, AgyAcpClient } from "./acpClient"
import { buildDesktopCliAddendum, type CliCapabilityRegistry } from "./capabilities"
import type { ClaudeSessionRunner } from "./claudeRunner"
import type { AuthorizedFoldersStore } from "./desktopTools"
import type { LocalMcpBridge } from "./localMcpBridge"
import type { WorkbenchVersionRef } from "./types"

function capacityForModel(model: string): number {
  const lower = model.toLowerCase()
  if (/claude|opus|sonnet|haiku/.test(lower)) return 200_000
  return 1_000_000
}

function extForMime(mime: string): string {
  const lower = mime.toLowerCase()
  if (lower.includes("jpeg") || lower.includes("jpg")) return "jpg"
  if (lower.includes("webp")) return "webp"
  return "png"
}

function safeConversationDirName(conversationId: string): string {
  return `conv_${conversationId.replace(/[^A-Za-z0-9_-]/g, "_")}`
}

function normalizeStreamToolName(rawName: string, rawInput?: Record<string, unknown>): string | null {
  const trimmed = rawName.trim()
  if (!trimmed) return null
  if (trimmed === "call_mcp_tool") {
    const inner = typeof rawInput?.ToolName === "string" ? rawInput.ToolName.trim() : ""
    return inner || null
  }
  if (trimmed.startsWith("mcp__rookie__")) {
    return trimmed.slice("mcp__rookie__".length) || null
  }
  if (trimmed === "read_file" || trimmed === "view_file" || trimmed === "Read") {
    return null
  }
  return trimmed
}

interface ConversationCliRuntime {
  conversationId: string
  projectId: string
  workDir: string
  framesDir: string
  mcpUrl: string
  mcpToken: string
  remoteSessionId: string | null
  provider: "agy" | "claude-code" | null
  lastModel?: string
}

interface ActiveCliRequest {
  requestId: string
  conversationId: string
  cancel: () => void
}

export interface RelayCliExecutorOptions {
  apiOrigin: string
  cliStore: Pick<LocalCliModelStore, "resolveModelForEffort" | "invalidateQuotas">
  mcpBridge: Pick<LocalMcpBridge, "registerSession" | "unregisterSession" | "setSessionUpstream">
  acpClient: Pick<AgyAcpClient, "createSession" | "setModel" | "prompt" | "cancel" | "closeSession"> & {
    setAllowedMcpTools?: (sessionId: string, allowedMcpTools: ReadonlySet<string>) => void
  }
  claudeRunner: Pick<ClaudeSessionRunner, "runTurn">
  capabilities?: Pick<CliCapabilityRegistry, "getCached">
  folders?: Pick<AuthorizedFoldersStore, "list">
  sessionsRoot: string
  onVersionUpdated?: (projectId: string, ref: WorkbenchVersionRef) => void
}

/**
 * Bridges `LocalModelRelay` `cli_turn_start` / `cli_turn_cancel` messages to persistent
 * `AgyAcpClient` and `ClaudeSessionRunner` runtimes sharing one stable `LocalMcpBridge`
 * route per Rookie `conversationId` (full KV cache reuse across turns).
 */
export class RelayCliExecutor {
  private readonly apiOrigin: string
  private readonly runtimes = new Map<string, ConversationCliRuntime>()
  private readonly runtimePromises = new Map<string, Promise<ConversationCliRuntime>>()
  private readonly activeRequests = new Map<string, ActiveCliRequest>()

  constructor(private readonly options: RelayCliExecutorOptions) {
    this.apiOrigin = options.apiOrigin.replace(/\/+$/, "")
  }

  async handleStart(
    req: CliTurnStartMessage,
    send: (payload: Record<string, unknown>) => void,
  ): Promise<void> {
    let cancelled = false
    let ended = false
    let runtime: ConversationCliRuntime | null = null

    const sendEnd = (stopReason: string, error?: string) => {
      if (ended) return
      ended = true
      send({
        type: "cli_turn_end",
        requestId: req.requestId,
        stopReason,
        ...(error ? { error } : {}),
      })
    }

    const active: ActiveCliRequest = {
      requestId: req.requestId,
      conversationId: req.conversationId,
      cancel: () => {
        cancelled = true
      },
    }
    this.activeRequests.set(req.requestId, active)

    try {
      const resolved = this.options.cliStore.resolveModelForEffort(
        req.provider,
        req.model,
        req.effort ?? req.reasoningEffort ?? undefined,
      )
      const effectiveModel = resolved.model ?? req.model

      runtime = await this.ensureRuntime(req.conversationId, req.projectId)
      if (cancelled) {
        sendEnd("cancelled")
        return
      }

      // If provider switched within the same conversation, tear down the old remote session.
      if (runtime.provider && runtime.provider !== req.provider) {
        if (runtime.provider === "agy" && runtime.remoteSessionId) {
          this.options.acpClient.closeSession(runtime.remoteSessionId)
        }
        runtime.remoteSessionId = null
        runtime.lastModel = undefined
      }
      runtime.provider = req.provider

      const mcpPath = req.mcpPath.startsWith("/") ? req.mcpPath : `/${req.mcpPath}`
      this.options.mcpBridge.setSessionUpstream(
        runtime.mcpToken,
        `${this.apiOrigin}${mcpPath}`,
        req.mcpToken,
      )

      const nativeTools = this.options.capabilities?.getCached(req.provider)?.tools ?? []
      const authorizedFolders = this.options.folders?.list() ?? []
      const addendum = buildDesktopCliAddendum({
        provider: req.provider,
        nativeTools,
        authorizedFolders,
      })
      const fullSystemPrompt = req.systemPrompt
        ? `${req.systemPrompt}\n\n${addendum}`
        : addendum

      if (req.provider === "agy") {
        const allowedMcpTools = req.toolNames?.length ? new Set(req.toolNames) : undefined
        const blocks: AcpPromptContentBlock[] = [{ type: "text", text: req.userPrompt }]
        for (const img of req.images ?? []) {
          if (img.dataBase64 && img.mimeType) {
            blocks.push({ type: "image", data: img.dataBase64, mimeType: img.mimeType })
          }
        }

        const runAgyAttempt = async (allowRetry: boolean): Promise<{ stopReason: string; usage?: AcpUsage }> => {
          const reused = Boolean(runtime!.remoteSessionId)
          let remoteId = runtime!.remoteSessionId
          if (!remoteId) {
            remoteId = await this.options.acpClient.createSession({
              cwd: runtime!.workDir,
              mcpUrl: runtime!.mcpUrl,
              mcpToken: runtime!.mcpToken,
              systemPromptAppend: fullSystemPrompt,
              ...(allowedMcpTools ? { allowedMcpTools } : {}),
            })
            runtime!.remoteSessionId = remoteId
          } else if (allowedMcpTools) {
            this.options.acpClient.setAllowedMcpTools?.(remoteId, allowedMcpTools)
          }
          active.cancel = () => {
            cancelled = true
            this.options.acpClient.cancel(remoteId!)
          }
          if (cancelled) return { stopReason: "cancelled" }

          let emittedAny = false
          try {
            if (effectiveModel && runtime!.lastModel !== effectiveModel) {
              await this.options.acpClient.setModel(remoteId, effectiveModel)
              runtime!.lastModel = effectiveModel
            }
            if (cancelled) return { stopReason: "cancelled" }

            return await this.options.acpClient.prompt(remoteId, blocks, (update) => {
              if (cancelled) return
              const kind = String(update.sessionUpdate || "")
              if (kind === "agent_message_chunk") {
                const content = update.content as Record<string, unknown> | undefined
                if (content?.type === "text" && typeof content.text === "string" && content.text) {
                  emittedAny = true
                  send({ type: "cli_text_delta", requestId: req.requestId, text: content.text })
                }
              } else if (kind === "tool_call") {
                const rawName = String(update.name || update.title || "")
                const rawInput = (update.rawInput ?? update.args) as Record<string, unknown> | undefined
                const toolName = normalizeStreamToolName(rawName, rawInput)
                if (toolName) {
                  send({ type: "cli_tool_event", requestId: req.requestId, phase: "start", name: toolName })
                }
              } else if (kind === "usage_update") {
                const used = typeof update.used === "number" ? update.used : 0
                const outputTokens = typeof update.outputTokens === "number" ? update.outputTokens : undefined
                const cachedTokens =
                  typeof update.cachedReadTokens === "number"
                    ? update.cachedReadTokens
                    : typeof update.cachedTokens === "number"
                      ? update.cachedTokens
                      : undefined
                const size =
                  typeof update.size === "number" && update.size > 0
                    ? update.size
                    : capacityForModel(effectiveModel)
                if (used > 0 || (outputTokens !== undefined && outputTokens > 0)) {
                  send({
                    type: "cli_usage",
                    requestId: req.requestId,
                    contextTokens: used,
                    inputTokens: used,
                    ...(outputTokens !== undefined ? { outputTokens } : {}),
                    ...(cachedTokens !== undefined ? { cachedTokens } : {}),
                    capacity: size,
                  })
                }
              }
            })
          } catch (err) {
            if (reused && allowRetry && !cancelled && !emittedAny) {
              runtime!.remoteSessionId = null
              runtime!.lastModel = undefined
              return await runAgyAttempt(false)
            }
            throw err
          }
        }

        const res = await runAgyAttempt(true)

        if (
          !cancelled &&
          res.usage &&
          ((res.usage.inputTokens ?? 0) > 0 ||
            (res.usage.cachedReadTokens ?? 0) > 0 ||
            (res.usage.outputTokens ?? 0) > 0)
        ) {
          // Antigravity ACP `session/prompt` usage reports cumulative turn totals where
          // `inputTokens` is uncached input and `cachedReadTokens` is separate cache hits.
          // Normalize to total prompt tokens (matching OpenAI/MiniMax/DeepSeek) and omit
          // `contextTokens` so the API keeps the live `usage_update` window watermark.
          const uncachedInput = res.usage.inputTokens ?? 0
          const cachedRead = res.usage.cachedReadTokens ?? 0
          const totalInput = uncachedInput + cachedRead
          send({
            type: "cli_usage",
            requestId: req.requestId,
            inputTokens: totalInput,
            ...(res.usage.outputTokens !== undefined ? { outputTokens: res.usage.outputTokens } : {}),
            ...(res.usage.cachedReadTokens !== undefined ? { cachedTokens: res.usage.cachedReadTokens } : {}),
            capacity: capacityForModel(effectiveModel),
            final: true,
          })
        }
        sendEnd(cancelled ? "cancelled" : res.stopReason)
        this.options.cliStore.invalidateQuotas("agy")
        return
      }

      // Claude Code path (native MCP + --resume + local uploaded images via Read)
      let promptWithUploads = req.userPrompt
      if (req.images?.length) {
        const uploadsDir = join(runtime.workDir, "uploads")
        mkdirSync(uploadsDir, { recursive: true, mode: 0o700 })
        const paths: string[] = []
        for (let i = 0; i < req.images.length; i++) {
          const img = req.images[i]!
          if (!img.dataBase64 || !img.mimeType) continue
          const ext = extForMime(img.mimeType)
          const filePath = join(uploadsDir, `upload_${Date.now()}_${i}.${ext}`)
          writeFileSync(filePath, Buffer.from(img.dataBase64, "base64"), { mode: 0o600 })
          try {
            chmodSync(filePath, 0o600)
          } catch {
            // Best-effort
          }
          paths.push(filePath)
        }
        if (paths.length > 0) {
          promptWithUploads += `\n\n[User attached images saved locally — use Read to inspect them visually: ${paths.join(", ")}]`
        }
      }

      const handle = await this.options.claudeRunner.runTurn(
        {
          cwd: runtime.workDir,
          mcpUrl: runtime.mcpUrl,
          mcpToken: runtime.mcpToken,
          model: effectiveModel,
          remoteSessionId: runtime.remoteSessionId,
          systemPromptAppend: fullSystemPrompt,
          prompt: promptWithUploads,
        },
        {
          onTextDelta: (text) => {
            if (!cancelled && text) {
              send({ type: "cli_text_delta", requestId: req.requestId, text })
            }
          },
          onToolStart: (_callId, rawName) => {
            if (cancelled) return
            const toolName = normalizeStreamToolName(rawName)
            if (toolName) {
              send({ type: "cli_tool_event", requestId: req.requestId, phase: "start", name: toolName })
            }
          },
          onToolDone: () => undefined,
          onUsage: ({ inputTokens, outputTokens, cachedTokens }) => {
            if (inputTokens > 0 || outputTokens > 0) {
              send({
                type: "cli_usage",
                requestId: req.requestId,
                inputTokens,
                outputTokens,
                ...(cachedTokens !== undefined ? { cachedTokens } : {}),
                capacity: capacityForModel(effectiveModel),
                final: true,
              })
            }
          },
        },
      )
      active.cancel = () => {
        cancelled = true
        handle.cancel()
      }
      if (cancelled) {
        handle.cancel()
      }

      const outcome = await handle.done
      if (outcome.sessionId && outcome.sessionId !== runtime.remoteSessionId) {
        runtime.remoteSessionId = outcome.sessionId
      }
      if (cancelled || outcome.cancelled) {
        sendEnd("cancelled")
      } else if (outcome.error) {
        sendEnd("error", outcome.error)
      } else {
        sendEnd("end_turn")
      }
    } catch (err) {
      if (cancelled) {
        sendEnd("cancelled")
      } else {
        sendEnd("error", err instanceof Error ? err.message : "Local CLI turn failed.")
      }
    } finally {
      if (runtime) {
        this.options.mcpBridge.setSessionUpstream(runtime.mcpToken, null, null)
      }
      this.activeRequests.delete(req.requestId)
    }
  }

  handleCancel(requestId: string): void {
    const active = this.activeRequests.get(requestId)
    if (!active) return
    active.cancel()
  }

  cancelAll(): void {
    for (const active of [...this.activeRequests.values()]) {
      active.cancel()
    }
  }

  dispose(): void {
    this.cancelAll()
    for (const rt of this.runtimes.values()) {
      if (rt.provider === "agy" && rt.remoteSessionId) {
        this.options.acpClient.closeSession(rt.remoteSessionId)
      }
      this.options.mcpBridge.unregisterSession(rt.mcpToken)
    }
    this.runtimes.clear()
    this.runtimePromises.clear()
  }

  private async ensureRuntime(
    conversationId: string,
    projectId: string,
  ): Promise<ConversationCliRuntime> {
    const existing = this.runtimes.get(conversationId)
    if (existing) return existing

    const inflight = this.runtimePromises.get(conversationId)
    if (inflight) return inflight

    const task = (async () => {
      const workDir = join(this.options.sessionsRoot, safeConversationDirName(conversationId))
      const framesDir = join(workDir, "frames")
      mkdirSync(framesDir, { recursive: true, mode: 0o700 })
      const { url, token } = await this.options.mcpBridge.registerSession({
        projectId,
        sessionDir: workDir,
        framesDir,
        onVersionUpdated: (ref) => {
          this.options.onVersionUpdated?.(projectId, ref)
        },
      })
      const runtime: ConversationCliRuntime = {
        conversationId,
        projectId,
        workDir,
        framesDir,
        mcpUrl: url,
        mcpToken: token,
        remoteSessionId: null,
        provider: null,
      }
      this.runtimes.set(conversationId, runtime)
      return runtime
    })().finally(() => {
      this.runtimePromises.delete(conversationId)
    })

    this.runtimePromises.set(conversationId, task)
    return task
  }
}
