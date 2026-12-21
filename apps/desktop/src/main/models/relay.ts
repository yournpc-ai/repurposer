import { mkdirSync } from "node:fs"

import type { AgentRunner, RunHandle } from "../agents/runner"
import type { ProviderId } from "../agents/types"
import { buildProviderAuthHeaders, isAllowedProviderUrl, type LocalLlmProviderId } from "./catalog"
import type { LocalCliModelStore } from "./cliStore"
import type { LocalProviderStore } from "./store"

export interface RelayStatus {
  state: "disconnected" | "connecting" | "connected" | "error"
  error?: string
}

interface RelayRequestMessage {
  type: "llm_request"
  requestId: string
  provider: LocalLlmProviderId
  url: string
  method: string
  headers?: Record<string, string>
  body?: string | null
}

interface RelayCliRequestMessage {
  type: "cli_request"
  requestId: string
  cli: ProviderId
  model?: string
  effort?: string
  prompt: string
  jsonSchema?: Record<string, unknown> | null
}

interface RelayCancelMessage {
  type: "llm_cancel" | "cli_cancel"
  requestId: string
}

const FORWARDED_REQ_HEADERS = new Set([
  "content-type",
  "accept",
  "x-stainless-lang",
  "user-agent",
  "anthropic-version",
  "anthropic-beta",
])
const FORWARDED_RES_HEADERS = new Set(["content-type", "cache-control", "x-request-id", "retry-after"])

function wsUrlFromApiOrigin(apiOrigin: string): string {
  const url = new URL(apiOrigin)
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
  url.pathname = "/api/v1/desktop/llm-relay"
  url.search = ""
  return url.toString()
}

export interface LocalModelRelayOptions {
  apiOrigin: string
  store: LocalProviderStore
  cliStore?: LocalCliModelStore
  runner?: AgentRunner
  workRoot?: string
  fetchImpl?: typeof fetch
  onStatus?: (status: RelayStatus) => void
}

/**
 * Plan A + CLI reverse WebSocket tunnel: Rookie API sends key-free LLM requests or local
 * CLI subscription turns; Desktop runs them locally using the OS Keychain or installed CLI
 * and streams deltas back. Credentials never leave this machine.
 */
export class LocalModelRelay {
  private readonly apiOrigin: string
  private readonly store: LocalProviderStore
  private readonly cliStore?: LocalCliModelStore
  private readonly runner?: AgentRunner
  private readonly workRoot?: string
  private readonly fetchImpl: typeof fetch
  private readonly onStatus?: (status: RelayStatus) => void

  private token: string | null = null
  private ws: WebSocket | null = null
  private reconnectTimer: NodeJS.Timeout | null = null
  private reconnectDelayMs = 1500
  private disposed = false
  private status: RelayStatus = { state: "disconnected" }
  private readonly inFlight = new Map<string, AbortController>()
  private readonly inFlightCli = new Map<string, RunHandle>()

  constructor(options: LocalModelRelayOptions) {
    this.apiOrigin = options.apiOrigin
    this.store = options.store
    this.cliStore = options.cliStore
    this.runner = options.runner
    this.workRoot = options.workRoot
    this.fetchImpl = options.fetchImpl ?? fetch
    this.onStatus = options.onStatus
  }

  private async hasLocalCapability(): Promise<boolean> {
    if (this.store.hasAnyConfiguredKey()) return true
    if (this.cliStore) return await this.cliStore.hasAnyEnabledCliModel()
    return false
  }

  getStatus(): RelayStatus {
    return this.status
  }

  private setStatus(next: RelayStatus): void {
    this.status = next
    this.onStatus?.(next)
  }

  /** Called when the user signs in/out or updates local provider keys / CLI models. */
  syncAuth(token: string | null): void {
    const normalized = token?.trim() || null
    const changed = normalized !== this.token
    this.token = normalized
    void this.hasLocalCapability().then((hasCap) => {
      if (this.disposed) return
      if (!this.token || !hasCap) {
        this.disconnect()
        return
      }
      if (changed || !this.ws || this.ws.readyState === WebSocket.CLOSED) {
        this.reconnectDelayMs = 1500
        this.connect()
      }
    })
  }

  refreshConnection(): void {
    this.syncAuth(this.token)
  }

  dispose(): void {
    this.disposed = true
    this.disconnect()
  }

  private disconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    for (const ac of this.inFlight.values()) ac.abort()
    this.inFlight.clear()
    for (const run of this.inFlightCli.values()) void this.runner?.cancel(run.runId)
    this.inFlightCli.clear()
    if (this.ws) {
      const sock = this.ws
      this.ws = null
      try {
        sock.close(1000, "client_disconnect")
      } catch {
        // Ignore close errors.
      }
    }
    this.setStatus({ state: "disconnected" })
  }

  private connect(): void {
    if (this.disposed || !this.token) return
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.ws) {
      try {
        this.ws.close()
      } catch {
        // Ignore
      }
      this.ws = null
    }

    this.setStatus({ state: "connecting" })
    const sock = new WebSocket(wsUrlFromApiOrigin(this.apiOrigin))
    this.ws = sock

    sock.addEventListener("open", () => {
      if (this.ws !== sock || !this.token) return
      // Authenticate via first frame — never place Bearer tokens in URL query strings.
      sock.send(JSON.stringify({ type: "auth", token: this.token }))
    })

    sock.addEventListener("message", (event) => {
      if (this.ws !== sock) return
      let msg: Record<string, unknown>
      try {
        msg = JSON.parse(String(event.data)) as Record<string, unknown>
      } catch {
        return
      }
      if (msg.type === "auth_ok") {
        this.reconnectDelayMs = 1500
        this.setStatus({ state: "connected" })
      } else if (msg.type === "ping") {
        this.sendJson({ type: "pong" })
      } else if (msg.type === "llm_request") {
        void this.handleRequest(msg as unknown as RelayRequestMessage)
      } else if (msg.type === "cli_request") {
        void this.handleCliRequest(msg as unknown as RelayCliRequestMessage)
      } else if (msg.type === "llm_cancel" || msg.type === "cli_cancel") {
        const cancel = msg as unknown as RelayCancelMessage
        this.inFlight.get(cancel.requestId)?.abort()
        this.inFlight.delete(cancel.requestId)
        const cliRun = this.inFlightCli.get(cancel.requestId)
        if (cliRun) void this.runner?.cancel(cliRun.runId)
        this.inFlightCli.delete(cancel.requestId)
      }
    })

    sock.addEventListener("close", (ev) => {
      if (this.ws !== sock) return
      this.ws = null
      for (const ac of this.inFlight.values()) ac.abort()
      this.inFlight.clear()
      for (const run of this.inFlightCli.values()) void this.runner?.cancel(run.runId)
      this.inFlightCli.clear()
      if (this.disposed || !this.token) {
        this.setStatus({ state: "disconnected" })
        return
      }
      // 4401 = rejected/expired token; don't hammer reconnect until page refreshes auth.
      if (ev.code === 4401) {
        this.setStatus({ state: "error", error: "Session expired" })
        return
      }
      this.setStatus({ state: "connecting" })
      const delay = this.reconnectDelayMs
      this.reconnectDelayMs = Math.min(20_000, Math.round(this.reconnectDelayMs * 1.6))
      this.reconnectTimer = setTimeout(() => this.connect(), delay)
    })

    sock.addEventListener("error", () => {
      // Close event handles cleanup & retry.
    })
  }

  private sendJson(payload: unknown): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload))
    }
  }

  private async handleRequest(req: RelayRequestMessage): Promise<void> {
    const { requestId, provider, url, method, headers, body } = req
    if (!isAllowedProviderUrl(provider, url)) {
      this.sendJson({ type: "llm_response_error", requestId, error: "Blocked non-allowlisted provider host" })
      return
    }
    const apiKey = this.store.getSecretKey(provider)
    if (!apiKey) {
      this.sendJson({ type: "llm_response_error", requestId, error: `No local API key configured for ${provider}` })
      return
    }

    const controller = new AbortController()
    this.inFlight.set(requestId, controller)
    try {
      const cleanHeaders: Record<string, string> = {}
      if (headers && typeof headers === "object") {
        for (const [k, v] of Object.entries(headers)) {
          if (FORWARDED_REQ_HEADERS.has(k.toLowerCase()) && typeof v === "string") {
            cleanHeaders[k] = v
          }
        }
      }
      for (const [authKey, authVal] of Object.entries(buildProviderAuthHeaders(provider, apiKey))) {
        const lower = authKey.toLowerCase()
        // Never let upstream headers override the key; preserve explicit anthropic-version if sent.
        if (lower === "anthropic-version" && Object.keys(cleanHeaders).some((k) => k.toLowerCase() === lower)) {
          continue
        }
        cleanHeaders[authKey] = authVal
      }

      const res = await this.fetchImpl(url, {
        method: method === "GET" ? "GET" : "POST",
        headers: cleanHeaders,
        body: method === "GET" ? undefined : (body ?? undefined),
        signal: controller.signal,
      })

      const resHeaders: Record<string, string> = {}
      res.headers.forEach((v, k) => {
        if (FORWARDED_RES_HEADERS.has(k.toLowerCase())) resHeaders[k] = v
      })
      this.sendJson({ type: "llm_response_head", requestId, status: res.status, headers: resHeaders })

      if (res.body) {
        const reader = res.body.getReader()
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          if (value && value.byteLength > 0) {
            this.sendJson({
              type: "llm_response_chunk",
              requestId,
              dataBase64: Buffer.from(value).toString("base64"),
            })
          }
        }
      }
      this.sendJson({ type: "llm_response_end", requestId })
    } catch (err) {
      if (!controller.signal.aborted) {
        this.sendJson({
          type: "llm_response_error",
          requestId,
          error: err instanceof Error ? err.message : "Local forwarder network error",
        })
      }
    } finally {
      this.inFlight.delete(requestId)
    }
  }

  private async handleCliRequest(req: RelayCliRequestMessage): Promise<void> {
    const { requestId, cli, model, effort, prompt, jsonSchema } = req
    if (!this.runner || !this.workRoot) {
      this.sendJson({ type: "cli_error", requestId, error: "Local CLI runner is unavailable" })
      return
    }
    if (cli !== "agy" && cli !== "claude-code") {
      this.sendJson({ type: "cli_error", requestId, error: `Unsupported local CLI: ${String(cli)}` })
      return
    }
    mkdirSync(this.workRoot, { recursive: true, mode: 0o700 })
    const resolved = this.cliStore?.resolveModelForEffort(
      cli,
      model || undefined,
      typeof effort === "string" && effort ? effort : undefined,
    ) ?? {
      model: model || undefined,
      effort: typeof effort === "string" && effort ? effort : undefined,
    }
    const handle = this.runner.run(
      {
        provider: cli,
        prompt,
        cwd: this.workRoot,
        access: "chat",
        model: resolved.model,
        effort: resolved.effort,
        jsonSchema: jsonSchema && typeof jsonSchema === "object" ? jsonSchema : undefined,
        timeoutSec: 300,
      },
      (ev) => {
        if (ev.kind === "text" && ev.text) {
          this.sendJson({ type: "cli_delta", requestId, text: ev.text })
        }
      },
    )
    this.inFlightCli.set(requestId, handle)
    try {
      const outcome = await handle.done
      if (outcome.status === "succeeded") {
        this.sendJson({
          type: "cli_end",
          requestId,
          text: outcome.text,
          structured: outcome.structured ?? null,
          usage: outcome.usage ?? null,
        })
      } else {
        this.sendJson({
          type: "cli_error",
          requestId,
          error: outcome.error || `Local CLI ${cli} failed (${outcome.status})`,
        })
      }
    } catch (err) {
      this.sendJson({
        type: "cli_error",
        requestId,
        error: err instanceof Error ? err.message : "Local CLI run failed",
      })
    } finally {
      this.inFlightCli.delete(requestId)
      if (cli === "agy") this.cliStore?.invalidateQuotas("agy")
    }
  }
}
