// Local agent runner contracts. Pure types: no Electron, no Node built-ins.

export type ProviderId = "agy" | "claude-code"

/** Least-privilege profile for a run. `research` = web search/read only; `chat` = pure text reasoning, no local tools. */
export type AccessProfile = "research" | "chat"

export interface AgentRunRequest {
  provider: ProviderId
  prompt: string
  cwd: string
  access: AccessProfile
  /** JSON Schema the final answer must satisfy (both CLIs validate it in print mode). */
  jsonSchema?: Record<string, unknown>
  model?: string
  effort?: string
  timeoutSec: number
}

export type AgentEvent =
  | { kind: "started"; conversationId?: string }
  | { kind: "text"; text: string }
  | { kind: "tool"; name: string; state: "running" | "done" | "failed" }

export interface AgentUsage {
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  totalTokens?: number
}

export type AgentRunStatus = "succeeded" | "failed" | "cancelled" | "timed_out"

export interface AgentResult {
  status: AgentRunStatus
  text: string
  structured?: unknown
  usage?: AgentUsage
  conversationId?: string
  error?: string
}

/** What a provider's stream amounts to once the process has exited. */
export interface ParsedOutcome {
  ok: boolean
  text: string
  structured?: unknown
  usage?: AgentUsage
  conversationId?: string
  error?: string
}

export interface StreamParser {
  /** Feed one stdout line; returns UI events derived from it. */
  push(line: string): AgentEvent[]
  finish(exitCode: number | null): ParsedOutcome
}

export interface ProviderAdapter {
  id: ProviderId
  label: string
  binary: string
  versionArgs: string[]
  /** Env var prefixes the provider legitimately needs (credentials, config). */
  envPrefixes: string[]
  buildArgs(req: AgentRunRequest): string[]
  createParser(): StreamParser
}

export interface ProviderStatus {
  id: ProviderId
  label: string
  installed: boolean
  path?: string
  version?: string
  error?: string
}
