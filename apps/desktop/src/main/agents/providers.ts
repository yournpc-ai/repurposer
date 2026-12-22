import type { AgentEvent, AgentRunRequest, ParsedOutcome, ProviderAdapter, StreamParser } from "./types"

/** Keeps a prompt from being read as a flag by CLI argument parsers. */
export function safePrompt(prompt: string): string {
  const text = prompt.trim()
  return text.startsWith("-") ? `\n${text}` : text
}

export function parseJsonLine(line: string): Record<string, unknown> | null {
  const trimmed = line.trim()
  if (!trimmed.startsWith("{")) return null
  try {
    const value = JSON.parse(trimmed)
    return value && typeof value === "object" ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

const asRecord = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {})
const asString = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined)
const asNumber = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined)

/** Non-JSON stdout lines, kept (bounded) to explain failures. */
class Noise {
  private lines: string[] = []
  add(line: string): void {
    const t = line.trim()
    if (t) this.lines = [...this.lines, t].slice(-20)
  }
  get text(): string {
    return this.lines.join("\n")
  }
}

// ---------------------------------------------------------------------------
// Antigravity CLI (`agy -p --output-format stream-json`)
// Events: {event:"init"}, {event:"step_update", step_update:{step_type,state,text_delta?}}, {event:"result"}.

const AGY_RESEARCH_SETTINGS = {
  toolPermission: "request-review",
  agentMode: "",
  artifactReviewPolicy: "always-proceed",
  permissions: {
    allow: ["read_url(*)"],
    deny: ["command(*)", "write_file(*)", "execute_url(*)", "download_url(*)"],
  },
}

const AGY_CHAT_SETTINGS = {
  toolPermission: "request-review",
  agentMode: "",
  artifactReviewPolicy: "always-proceed",
  permissions: {
    allow: [],
    deny: ["command(*)", "write_file(*)", "read_file(*)", "read_url(*)", "execute_url(*)", "download_url(*)"],
  },
}

const AGY_SILENT_STEPS = new Set(["user_input", "finish", "agent_response"])

export function createAgyParser(): StreamParser {
  const noise = new Noise()
  let conversationId: string | undefined
  let text = ""
  let outcome: ParsedOutcome | undefined

  return {
    push(line) {
      const msg = parseJsonLine(line)
      if (!msg) {
        noise.add(line)
        return []
      }
      const event = asString(msg.event)
      if (event === "init") {
        conversationId = asString(msg.conversation_id) ?? asString(asRecord(msg.init).conversation_id)
        return [{ kind: "started", conversationId }]
      }
      if (event === "step_update") {
        const step = asRecord(msg.step_update)
        const type = asString(step.step_type) ?? "step"
        const delta = asString(step.text_delta)
        const events: AgentEvent[] = []
        if (type === "agent_response" && delta) {
          text += delta
          events.push({ kind: "text", text: delta })
        }
        if (!AGY_SILENT_STEPS.has(type)) {
          const state = asString(step.state) ?? ""
          const name = asString(step.tool_name) ?? asString(asRecord(step.tool_info).name) ?? type
          events.push({ kind: "tool", name, state: state === "DONE" ? "done" : /ERROR|FAIL|CANCEL/.test(state) ? "failed" : "running" })
        }
        return events
      }
      if (event === "result") {
        const r = asRecord(msg.result)
        const usage = asRecord(r.usage)
        const ok = asString(r.status) === "SUCCESS"
        outcome = {
          ok,
          text: asString(r.response) ?? text,
          structured: r.structured_output,
          conversationId: asString(r.conversation_id) ?? conversationId,
          usage: {
            inputTokens: asNumber(usage.input_tokens),
            outputTokens: asNumber(usage.output_tokens),
            cacheReadTokens: asNumber(usage.cache_read_tokens),
            totalTokens: asNumber(usage.total_tokens),
          },
          error: ok ? undefined : asString(r.error) ?? asString(r.status) ?? "agy run failed",
        }
      }
      return []
    },
    finish(exitCode) {
      if (outcome) return outcome
      return { ok: false, text, conversationId, error: noise.text || `agy exited with code ${exitCode} before a result` }
    },
  }
}

const AGY_ALLOWED_EFFORTS = new Set(["none", "low", "medium", "high", "xhigh", "max"])

export const agyAdapter: ProviderAdapter = {
  id: "agy",
  label: "Antigravity (agy)",
  binary: "agy",
  versionArgs: ["-version"],
  envPrefixes: ["AGY_", "GEMINI_", "GOOGLE_"],
  buildArgs(req: AgentRunRequest) {
    const settingsObj = req.access === "chat" ? AGY_CHAT_SETTINGS : AGY_RESEARCH_SETTINGS
    const args = [
      "-p", safePrompt(req.prompt),
      "--output-format", "stream-json",
      "--print-timeout", `${Math.max(1, Math.floor(req.timeoutSec))}s`,
      "--settings", JSON.stringify(settingsObj),
    ]
    if (req.jsonSchema) args.push("--json-schema", JSON.stringify(req.jsonSchema))
    if (req.model) args.push("--model", req.model)
    if (req.effort && AGY_ALLOWED_EFFORTS.has(req.effort)) args.push("--effort", req.effort)
    return args
  },
  createParser: createAgyParser,
}

// ---------------------------------------------------------------------------
// Claude Code (`claude -p --output-format stream-json --verbose`)
// Events: {type:"system",subtype:"init"}, {type:"assistant",message:{content:[...]}}, {type:"user"}, {type:"result"}.

export function createClaudeParser(): StreamParser {
  const noise = new Noise()
  let conversationId: string | undefined
  let text = ""
  let outcome: ParsedOutcome | undefined

  return {
    push(line) {
      const msg = parseJsonLine(line)
      if (!msg) {
        noise.add(line)
        return []
      }
      const type = asString(msg.type)
      if (type === "system" && asString(msg.subtype) === "init") {
        conversationId = asString(msg.session_id)
        return [{ kind: "started", conversationId }]
      }
      const content = Array.isArray(asRecord(msg.message).content) ? (asRecord(msg.message).content as unknown[]) : []
      if (type === "assistant") {
        const events: AgentEvent[] = []
        for (const block of content.map(asRecord)) {
          if (block.type === "text" && typeof block.text === "string") {
            text += block.text
            events.push({ kind: "text", text: block.text })
          } else if (block.type === "tool_use") {
            events.push({ kind: "tool", name: asString(block.name) ?? "tool", state: "running" })
          }
        }
        return events
      }
      if (type === "user") {
        return content
          .map(asRecord)
          .filter((b) => b.type === "tool_result")
          .map((b) => ({ kind: "tool", name: "tool_result", state: b.is_error ? "failed" : "done" }) as AgentEvent)
      }
      if (type === "result") {
        const usage = asRecord(msg.usage)
        const ok = asString(msg.subtype) === "success" && msg.is_error !== true
        const input = asNumber(usage.input_tokens)
        const output = asNumber(usage.output_tokens)
        outcome = {
          ok,
          text: asString(msg.result) ?? text,
          structured: msg.structured_output,
          conversationId: asString(msg.session_id) ?? conversationId,
          usage: { inputTokens: input, outputTokens: output, totalTokens: input !== undefined && output !== undefined ? input + output : undefined },
          error: ok ? undefined : [asString(msg.subtype), noise.text].filter(Boolean).join(": ") || "claude run failed",
        }
      }
      return []
    },
    finish(exitCode) {
      if (outcome) return outcome
      return { ok: false, text, conversationId, error: noise.text || `claude exited with code ${exitCode} before a result` }
    },
  }
}

export const claudeAdapter: ProviderAdapter = {
  id: "claude-code",
  label: "Claude Code",
  binary: "claude",
  versionArgs: ["--version"],
  envPrefixes: ["ANTHROPIC_", "CLAUDE_"],
  buildArgs(req: AgentRunRequest) {
    const args = [
      "-p", safePrompt(req.prompt),
      "--output-format", "stream-json",
      "--verbose",
      "--strict-mcp-config",
      "--permission-mode", "default",
      "--allowedTools", "WebSearch", "WebFetch",
      "--disallowedTools", "Bash", "Write", "Edit", "NotebookEdit",
    ]
    if (req.jsonSchema) args.push("--json-schema", JSON.stringify(req.jsonSchema))
    if (req.model) args.push("--model", req.model)
    return args
  },
  createParser: createClaudeParser,
}

export const ADAPTERS: Record<ProviderAdapter["id"], ProviderAdapter> = {
  agy: agyAdapter,
  "claude-code": claudeAdapter,
}
