import { spawn, type ChildProcess } from "node:child_process"
import { chmodSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"

import { parseJsonLine, safePrompt } from "../agents/providers"
import { agentEnv, resolveBinary } from "../agents/shellEnv"
import { buildClaudeToolPolicy } from "./capabilities"

export interface ClaudeTurnCallbacks {
  onTextDelta: (delta: string) => void
  onToolStart: (toolCallId: string, name: string) => void
  onToolDone: (toolCallId: string, failed: boolean) => void
  onUsage?: (usage: { inputTokens: number; outputTokens: number; cachedTokens?: number }) => void
}

export interface ClaudeTurnHandle {
  cancel: () => void
  done: Promise<{ sessionId?: string; text: string; cancelled?: boolean; error?: string }>
}

export interface ClaudeSessionRunnerOptions {
  shellEnv: () => Promise<Record<string, string>>
  appEnv?: Record<string, string | undefined>
}

const KILL_GRACE_MS = 4000

function killGroup(child: ChildProcess): void {
  const pid = child.pid
  if (!pid) return
  const signal = (sig: NodeJS.Signals) => {
    try {
      process.kill(-pid, sig)
    } catch {
      child.kill(sig)
    }
  }
  signal("SIGTERM")
  setTimeout(() => {
    if (child.exitCode === null) signal("SIGKILL")
  }, KILL_GRACE_MS).unref()
}

/**
 * Drives Claude Code CLI with native Rookie MCP server access (`--mcp-config` + `--resume`).
 * Keeps conversation state & KV cache across turns inside Claude Code while restricting tools
 * strictly to Rookie MCP (`mcp__rookie__*`) and `Read` (for local uploaded/preview frame images).
 */
export class ClaudeSessionRunner {
  constructor(private readonly options: ClaudeSessionRunnerOptions) {}

  async runTurn(
    input: {
      cwd: string
      mcpUrl: string
      mcpToken: string
      model?: string
      remoteSessionId?: string | null
      systemPromptAppend: string
      prompt: string
    },
    callbacks: ClaudeTurnCallbacks,
  ): Promise<ClaudeTurnHandle> {
    const env = agentEnv(await this.options.shellEnv(), this.options.appEnv ?? process.env, ["ANTHROPIC_", "CLAUDE_"])
    const binary = await resolveBinary("claude", env.PATH ?? "")
    if (!binary) {
      throw new Error('Claude Code CLI ("claude") is not installed on PATH.')
    }

    mkdirSync(input.cwd, { recursive: true, mode: 0o700 })
    const mcpConfigPath = join(input.cwd, "rookie-mcp.json")
    writeFileSync(
      mcpConfigPath,
      JSON.stringify(
        {
          mcpServers: {
            rookie: {
              type: "http",
              url: input.mcpUrl,
              headers: {
                Authorization: `Bearer ${input.mcpToken}`,
              },
            },
          },
        },
        null,
        2,
      ),
      { mode: 0o600 },
    )
    try {
      chmodSync(mcpConfigPath, 0o600)
    } catch {
      // Best-effort
    }

    const policy = buildClaudeToolPolicy()
    const args = [
      "-p",
      safePrompt(input.prompt),
      "--output-format",
      "stream-json",
      "--verbose",
      "--mcp-config",
      mcpConfigPath,
      "--strict-mcp-config",
      "--permission-mode",
      "default",
      "--allowedTools",
      ...policy.allowedTools,
      "--disallowedTools",
      ...policy.disallowedTools,
      "--append-system-prompt",
      input.systemPromptAppend,
    ]
    if (input.remoteSessionId) {
      args.push("--resume", input.remoteSessionId)
    }
    if (input.model) {
      args.push("--model", input.model)
    }

    const child = spawn(binary, args, {
      cwd: input.cwd,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    })

    let cancelled = false
    let stderr = ""
    let fullText = ""
    let sessionId: string | undefined = input.remoteSessionId ?? undefined
    let resultError: string | undefined

    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-8192)
    })

    const rl = createInterface({ input: child.stdout! })
    rl.on("line", (line) => {
      const msg = parseJsonLine(line)
      if (!msg) return
      const type = typeof msg.type === "string" ? msg.type : ""
      if (type === "system" && msg.subtype === "init" && typeof msg.session_id === "string") {
        sessionId = msg.session_id
        return
      }
      if (type === "assistant") {
        const messageObj = (msg.message && typeof msg.message === "object" ? msg.message : {}) as Record<string, unknown>
        const content = Array.isArray(messageObj.content) ? messageObj.content : []
        for (const rawBlock of content) {
          if (!rawBlock || typeof rawBlock !== "object") continue
          const block = rawBlock as Record<string, unknown>
          if (block.type === "text" && typeof block.text === "string" && block.text) {
            fullText += block.text
            callbacks.onTextDelta(block.text)
          } else if (block.type === "tool_use" && typeof block.name === "string") {
            const callId = typeof block.id === "string" ? block.id : `claude_${Date.now()}`
            callbacks.onToolStart(callId, block.name)
          }
        }
        return
      }
      if (type === "user") {
        const messageObj = (msg.message && typeof msg.message === "object" ? msg.message : {}) as Record<string, unknown>
        const content = Array.isArray(messageObj.content) ? messageObj.content : []
        for (const rawBlock of content) {
          if (!rawBlock || typeof rawBlock !== "object") continue
          const block = rawBlock as Record<string, unknown>
          if (block.type === "tool_result" && typeof block.tool_use_id === "string") {
            callbacks.onToolDone(block.tool_use_id, block.is_error === true)
          }
        }
        return
      }
      if (type === "result") {
        if (typeof msg.session_id === "string") sessionId = msg.session_id
        if (typeof msg.result === "string" && !fullText) {
          fullText = msg.result
          callbacks.onTextDelta(msg.result)
        }
        const usage = (msg.usage && typeof msg.usage === "object" ? msg.usage : {}) as Record<string, unknown>
        const inputTokens = typeof usage.input_tokens === "number" ? usage.input_tokens : 0
        const outputTokens = typeof usage.output_tokens === "number" ? usage.output_tokens : 0
        const cachedTokens =
          typeof usage.cache_read_input_tokens === "number" ? usage.cache_read_input_tokens : undefined
        if (inputTokens || outputTokens) {
          callbacks.onUsage?.({ inputTokens, outputTokens, ...(cachedTokens !== undefined ? { cachedTokens } : {}) })
        }
        if (msg.is_error === true || msg.subtype !== "success") {
          resultError = typeof msg.result === "string" && msg.result ? msg.result : String(msg.subtype || "Claude run failed")
        }
      }
    })

    const done = new Promise<{ sessionId?: string; text: string; cancelled?: boolean; error?: string }>((resolve) => {
      child.once("error", (err) => {
        rl.close()
        resolve({ sessionId, text: fullText, error: err.message })
      })
      child.once("close", (code) => {
        rl.close()
        if (cancelled) {
          resolve({ sessionId, text: fullText, cancelled: true })
          return
        }
        if (resultError || (code !== null && code !== 0 && !fullText)) {
          resolve({
            sessionId,
            text: fullText,
            error: resultError || stderr.trim() || `Claude Code exited with code ${code}`,
          })
          return
        }
        resolve({ sessionId, text: fullText })
      })
    })

    return {
      cancel: () => {
        cancelled = true
        killGroup(child)
      },
      done,
    }
  }
}
