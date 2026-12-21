import { spawn, type ChildProcess } from "node:child_process"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline"

import { agentEnv, resolveBinary } from "../agents/shellEnv"

export interface AcpUsage {
  inputTokens?: number
  outputTokens?: number
  cachedReadTokens?: number
  totalTokens?: number
}

export interface AcpSessionUpdate {
  sessionId: string
  update: Record<string, unknown>
}

export interface AcpPromptContentBlock {
  type: "text" | "image"
  text?: string
  data?: string
  mimeType?: string
}

interface PendingRpc {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
}

export interface AgyAcpClientOptions {
  shellEnv: () => Promise<Record<string, string>>
  appEnv?: Record<string, string | undefined>
}

const SAFE_MCP_SCHEMA_ROOT = resolve(join(homedir(), ".gemini", "antigravity-cli", "mcp", "rookie"))

/**
 * Persistent JSON-RPC 2.0 Agent Client Protocol (ACP) client for Antigravity (`agy acp --stdio`).
 *
 * - Keeps ONE warm `agy acp` process across turns and sessions (zero cold-start penalty, KV cache reuse).
 * - Connects directly to Rookie's loopback HTTP MCP bridge (`mcpServers`).
 * - Passes native multimodal image blocks in `session/prompt`.
 * - Acts as the ACP trusted broker on `session/request_permission`: auto-approves Rookie MCP tools
 *   and reads inside the session sandbox / Rookie MCP schema cache, while rejecting shell/write escapes.
 */
export class AgyAcpClient {
  private proc: ChildProcess | null = null
  private readyPromise: Promise<void> | null = null
  private nextId = 1
  private readonly pending = new Map<number, PendingRpc>()
  private readonly updateListeners = new Map<string, (update: Record<string, unknown>) => void>()
  private readonly sessionWorkDirs = new Map<string, string>()

  constructor(private readonly options: AgyAcpClientOptions) {}

  async ensureReady(): Promise<void> {
    if (this.proc && !this.proc.killed && this.proc.exitCode === null && this.readyPromise) {
      return this.readyPromise
    }
    this.readyPromise = this.startProcess().catch((err) => {
      this.readyPromise = null
      throw err
    })
    return this.readyPromise
  }

  private async startProcess(): Promise<void> {
    const env = agentEnv(await this.options.shellEnv(), this.options.appEnv ?? process.env, [
      "AGY_",
      "GEMINI_",
      "GOOGLE_",
    ])
    const binary = await resolveBinary("agy", env.PATH ?? "")
    if (!binary) {
      throw new Error('Antigravity CLI ("agy") is not installed on PATH.')
    }

    const child = spawn(binary, ["acp", "--stdio"], {
      cwd: homedir(),
      env,
      stdio: ["pipe", "pipe", "pipe"],
    })
    this.proc = child

    const rl = createInterface({ input: child.stdout! })
    rl.on("line", (line) => this.handleLine(line))

    child.once("exit", (code, signal) => {
      if (this.proc === child) {
        this.proc = null
        this.readyPromise = null
      }
      const err = new Error(`Antigravity ACP server exited (${signal ?? code ?? "unknown"})`)
      for (const p of this.pending.values()) p.reject(err)
      this.pending.clear()
      rl.close()
    })

    child.once("error", (err) => {
      if (this.proc === child) {
        this.proc = null
        this.readyPromise = null
      }
      for (const p of this.pending.values()) p.reject(err)
      this.pending.clear()
    })

    await this.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: "rookie-desktop", version: "0.1.0" },
    })
  }

  private sendRaw(payload: Record<string, unknown>): void {
    if (!this.proc?.stdin?.writable) {
      throw new Error("Antigravity ACP process is not running.")
    }
    this.proc.stdin.write(`${JSON.stringify(payload)}\n`)
  }

  private request<T = Record<string, unknown>>(method: string, params?: Record<string, unknown>): Promise<T> {
    const id = this.nextId++
    return new Promise<T>((resolvePromise, rejectPromise) => {
      this.pending.set(id, {
        resolve: (val) => resolvePromise(val as T),
        reject: rejectPromise,
      })
      try {
        this.sendRaw({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) })
      } catch (err) {
        this.pending.delete(id)
        rejectPromise(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  private notify(method: string, params?: Record<string, unknown>): void {
    this.sendRaw({ jsonrpc: "2.0", method, ...(params ? { params } : {}) })
  }

  private handleLine(rawLine: string): void {
    const trimmed = rawLine.trim()
    if (!trimmed.startsWith("{")) return
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(trimmed) as Record<string, unknown>
    } catch {
      return
    }

    // 1. Response to a client -> agent request
    if (typeof msg.id === "number" && !("method" in msg)) {
      const slot = this.pending.get(msg.id)
      if (!slot) return
      this.pending.delete(msg.id)
      if (msg.error && typeof msg.error === "object") {
        const errObj = msg.error as Record<string, unknown>
        slot.reject(new Error(String(errObj.message || "ACP request error")))
      } else {
        slot.resolve(msg.result)
      }
      return
    }

    // 2. Agent -> client JSON-RPC request (permission broker!)
    if (msg.method === "session/request_permission" && msg.id !== undefined) {
      this.handlePermissionRequest(msg.id, (msg.params as Record<string, unknown>) ?? {})
      return
    }

    // 3. Agent -> client session/update notification
    if (msg.method === "session/update" && msg.params && typeof msg.params === "object") {
      const params = msg.params as Record<string, unknown>
      const sid = typeof params.sessionId === "string" ? params.sessionId : ""
      const update = params.update && typeof params.update === "object" ? (params.update as Record<string, unknown>) : null
      if (sid && update) {
        this.updateListeners.get(sid)?.(update)
      }
    }
  }

  private isApprovedToolCall(sessionId: string, toolCall: Record<string, unknown>): boolean {
    const name = String(toolCall.name || toolCall.title || "")
    const args =
      (toolCall.rawInput && typeof toolCall.rawInput === "object"
        ? (toolCall.rawInput as Record<string, unknown>)
        : toolCall.args && typeof toolCall.args === "object"
          ? (toolCall.args as Record<string, unknown>)
          : {})

    if (name === "call_mcp_tool") {
      return String(args.ServerName || "").toLowerCase() === "rookie"
    }
    if (name.startsWith("rookie_")) {
      return true
    }
    if (name === "read_file" || name === "view_file") {
      const rawPath = String(args.Path || args.AbsolutePath || args.path || "")
      if (!rawPath) return false
      const normalized = resolve(rawPath)
      const sessionDir = this.sessionWorkDirs.get(sessionId)
      if (normalized.startsWith(SAFE_MCP_SCHEMA_ROOT)) return true
      if (sessionDir && normalized.startsWith(resolve(sessionDir))) return true
      return false
    }
    return false
  }

  private handlePermissionRequest(id: unknown, params: Record<string, unknown>): void {
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : ""
    const toolCall =
      params.toolCall && typeof params.toolCall === "object" ? (params.toolCall as Record<string, unknown>) : {}
    const options = Array.isArray(params.options) ? (params.options as Array<Record<string, unknown>>) : []

    const approved = this.isApprovedToolCall(sessionId, toolCall)
    const desiredKinds = approved ? ["allow_once", "allow_always"] : ["reject_once", "reject_always"]
    const chosen =
      options.find((o) => desiredKinds.includes(String(o.kind || ""))) ??
      options[approved ? 0 : options.length - 1]
    const optionId = chosen && typeof chosen.optionId === "string" ? chosen.optionId : approved ? "allow_once" : "reject_once"

    try {
      this.sendRaw({
        jsonrpc: "2.0",
        id,
        result: {
          outcome: {
            outcome: "selected",
            optionId,
          },
        },
      })
    } catch {
      // Process may have closed.
    }
  }

  async createSession(input: {
    cwd: string
    mcpUrl: string
    mcpToken: string
    systemPromptAppend: string
  }): Promise<string> {
    await this.ensureReady()
    const res = await this.request<{ sessionId?: string }>("session/new", {
      cwd: input.cwd,
      mcpServers: [
        {
          type: "http",
          name: "rookie",
          url: input.mcpUrl,
          headers: [{ name: "Authorization", value: `Bearer ${input.mcpToken}` }],
        },
      ],
      _meta: {
        antigravity: {
          systemPrompt: {
            append: input.systemPromptAppend,
          },
        },
      },
    })
    if (!res?.sessionId) {
      throw new Error("Antigravity ACP did not return a sessionId.")
    }
    this.sessionWorkDirs.set(res.sessionId, input.cwd)
    return res.sessionId
  }

  async setModel(sessionId: string, modelId: string): Promise<void> {
    await this.ensureReady()
    await this.request("session/set_model", { sessionId, modelId })
  }

  async prompt(
    sessionId: string,
    blocks: AcpPromptContentBlock[],
    onUpdate: (update: Record<string, unknown>) => void,
  ): Promise<{ stopReason: string; usage?: AcpUsage }> {
    await this.ensureReady()
    this.updateListeners.set(sessionId, onUpdate)
    try {
      const res = await this.request<{ stopReason?: string; usage?: AcpUsage }>("session/prompt", {
        sessionId,
        prompt: blocks,
      })
      return {
        stopReason: String(res?.stopReason || "end_turn"),
        usage: res?.usage,
      }
    } finally {
      this.updateListeners.delete(sessionId)
    }
  }

  cancel(sessionId: string): void {
    if (!this.proc?.stdin?.writable) return
    try {
      this.notify("session/cancel", { sessionId })
    } catch {
      // Best-effort cancellation.
    }
  }

  closeSession(sessionId: string): void {
    this.sessionWorkDirs.delete(sessionId)
    this.updateListeners.delete(sessionId)
    if (!this.proc?.stdin?.writable) return
    void this.request("session/close", { sessionId }).catch(() => {})
  }

  dispose(): void {
    const child = this.proc
    this.proc = null
    this.readyPromise = null
    this.updateListeners.clear()
    this.sessionWorkDirs.clear()
    for (const p of this.pending.values()) p.reject(new Error("ACP client disposed"))
    this.pending.clear()
    if (child && !child.killed) {
      try {
        child.kill("SIGTERM")
      } catch {
        // Ignore
      }
    }
  }
}
