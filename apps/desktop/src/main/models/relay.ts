import { buildProviderAuthHeaders, isAllowedProviderUrl, type LocalLlmProviderId } from "./catalog"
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

interface RelayCancelMessage {
  type: "llm_cancel"
  requestId: string
}

export interface CliTurnStartMessage {
  type: "cli_turn_start"
  requestId: string
  provider: "agy" | "claude-code"
  model: string
  effort?: string | null
  reasoningEffort?: string | null
  conversationId: string
  projectId: string
  systemPrompt: string
  userPrompt: string
  images?: Array<{ dataBase64: string; mimeType: string }>
  toolNames?: string[]
  mcpPath: string
  mcpToken: string
}

export interface CliTurnCancelMessage {
  type: "cli_turn_cancel"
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
  fetchImpl?: typeof fetch
  onStatus?: (status: RelayStatus) => void
  hasLocalCliEnabled?: () => Promise<boolean> | boolean
  onCliTurnStart?: (req: CliTurnStartMessage, send: (payload: Record<string, unknown>) => void) => Promise<void>
  onCliTurnCancel?: (requestId: string) => void
  onDisconnect?: () => void
}

/**
 * Plan A reverse WebSocket tunnel: Rookie API sends key-free HTTP LLM requests; Desktop attaches
 * the user's Keychain API key strictly to allowlisted vendor hosts and streams bytes back.
 * Also relays unified local CLI turns (`cli_turn_start` / `cli_turn_cancel`) for `agy` and `claude-code`.
 */
export class LocalModelRelay {
  private readonly apiOrigin: string
  private readonly store: LocalProviderStore
  private readonly fetchImpl: typeof fetch
  private readonly onStatus?: (status: RelayStatus) => void
  private readonly hasLocalCliEnabled?: () => Promise<boolean> | boolean
  private readonly onCliTurnStart?: (
    req: CliTurnStartMessage,
    send: (payload: Record<string, unknown>) => void,
  ) => Promise<void>
  private readonly onCliTurnCancel?: (requestId: string) => void
  private readonly onDisconnect?: () => void

  private token: string | null = null
  private ws: WebSocket | null = null
  private reconnectTimer: NodeJS.Timeout | null = null
  private reconnectDelayMs = 1500
  private disposed = false
  private syncSeq = 0
  private status: RelayStatus = { state: "disconnected" }
  private readonly inFlight = new Map<string, AbortController>()
  private readonly activeCliRequests = new Set<string>()

  constructor(options: LocalModelRelayOptions) {
    this.apiOrigin = options.apiOrigin
    this.store = options.store
    this.fetchImpl = options.fetchImpl ?? fetch
    this.onStatus = options.onStatus
    this.hasLocalCliEnabled = options.hasLocalCliEnabled
    this.onCliTurnStart = options.onCliTurnStart
    this.onCliTurnCancel = options.onCliTurnCancel
    this.onDisconnect = options.onDisconnect
  }

  getStatus(): RelayStatus {
    return this.status
  }

  private setStatus(next: RelayStatus): void {
    this.status = next
    this.onStatus?.(next)
  }

  /** Called when the user signs in/out or updates local provider API keys or CLI models. */
  syncAuth(token: string | null): void {
    const normalized = token?.trim() || null
    const changed = normalized !== this.token
    this.token = normalized
    const seq = ++this.syncSeq
    if (this.disposed) return
    if (!this.token) {
      this.disconnect()
      return
    }
    if (this.store.hasAnyConfiguredKey()) {
      this.ensureConnected(changed)
      return
    }
    if (!this.hasLocalCliEnabled) {
      this.disconnect()
      return
    }
    let result: Promise<boolean> | boolean
    try {
      result = this.hasLocalCliEnabled()
    } catch {
      this.disconnect()
      return
    }
    if (typeof result === "boolean") {
      if (result) {
        this.ensureConnected(changed)
      } else {
        this.disconnect()
      }
      return
    }
    void Promise.resolve(result)
      .then((enabled) => {
        if (this.disposed || seq !== this.syncSeq || !this.token) return
        if (enabled) {
          this.ensureConnected(changed)
        } else {
          this.disconnect()
        }
      })
      .catch(() => {
        if (this.disposed || seq !== this.syncSeq) return
        this.disconnect()
      })
  }

  private ensureConnected(changed: boolean): void {
    if (changed || !this.ws || this.ws.readyState === WebSocket.CLOSED) {
      this.reconnectDelayMs = 1500
      this.connect()
    }
  }

  refreshConnection(): void {
    this.syncAuth(this.token)
  }

  dispose(): void {
    this.disposed = true
    this.syncSeq += 1
    this.disconnect()
  }

  private cancelActiveCliTurns(): void {
    const pending = [...this.activeCliRequests]
    this.activeCliRequests.clear()
    for (const requestId of pending) {
      this.onCliTurnCancel?.(requestId)
    }
    this.onDisconnect?.()
  }

  private disconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    for (const ac of this.inFlight.values()) ac.abort()
    this.inFlight.clear()
    const hadActiveCli = this.activeCliRequests.size > 0
    const hadWs = this.ws !== null
    if (this.ws) {
      const sock = this.ws
      this.ws = null
      try {
        sock.close(1000, "client_disconnect")
      } catch {
        // Ignore close errors.
      }
    }
    if (hadActiveCli || hadWs) {
      this.cancelActiveCliTurns()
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
      const prev = this.ws
      this.ws = null
      try {
        prev.close()
      } catch {
        // Ignore
      }
      this.cancelActiveCliTurns()
    }

    this.setStatus({ state: "connecting" })
    const sock = new WebSocket(wsUrlFromApiOrigin(this.apiOrigin))
    this.ws = sock

    sock.addEventListener("open", () => {
      if (this.ws !== sock || !this.token) return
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
      } else if (msg.type === "llm_cancel") {
        const cancel = msg as unknown as RelayCancelMessage
        this.inFlight.get(cancel.requestId)?.abort()
        this.inFlight.delete(cancel.requestId)
      } else if (msg.type === "cli_turn_start") {
        const cliReq = msg as unknown as CliTurnStartMessage
        if (cliReq.requestId) {
          this.activeCliRequests.add(cliReq.requestId)
        }
        const send = (payload: Record<string, unknown>) => {
          if (payload.type === "cli_turn_end" && typeof payload.requestId === "string") {
            this.activeCliRequests.delete(payload.requestId)
          }
          this.sendJson(payload)
        }
        if (this.onCliTurnStart) {
          void this.onCliTurnStart(cliReq, send)
            .catch((err) => {
              const message = err instanceof Error ? err.message : "Local CLI turn failed"
              send({
                type: "cli_turn_end",
                requestId: cliReq.requestId,
                stopReason: "error",
                error: message,
              })
            })
            .finally(() => {
              if (cliReq.requestId) {
                this.activeCliRequests.delete(cliReq.requestId)
              }
            })
        } else if (cliReq.requestId) {
          this.activeCliRequests.delete(cliReq.requestId)
        }
      } else if (msg.type === "cli_turn_cancel") {
        const requestId = String(msg.requestId || "")
        if (requestId) {
          this.activeCliRequests.delete(requestId)
          this.onCliTurnCancel?.(requestId)
        }
      }
    })

    sock.addEventListener("close", (ev) => {
      if (this.ws !== sock) return
      this.ws = null
      for (const ac of this.inFlight.values()) ac.abort()
      this.inFlight.clear()
      this.cancelActiveCliTurns()
      if (this.disposed || !this.token) {
        this.setStatus({ state: "disconnected" })
        return
      }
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
}
