import { randomUUID } from "node:crypto"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"

import type {
  BrowserScoutResult,
  CommunityPlatform,
  OpenReplyInput,
} from "./communityBrowserHelpers"

export const EXTENSION_BRIDGE_PORT = 47318

export interface ExtensionLiveSnapshot {
  connected: boolean
  youtubeSignedIn: boolean
  xSignedIn: boolean
  lastSeenAt: string | null
}

interface QueuedRpc {
  id: string
  method: string
  params: Record<string, unknown>
}

interface PendingReply {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer: NodeJS.Timeout
}

interface WaitingPoll {
  res: ServerResponse
  timer: NodeJS.Timeout
  corsHeaders: Record<string, string>
}

function isAllowedExtensionRequest(req: IncomingMessage): boolean {
  if (req.headers["x-rookie-extension"] !== "1") return false
  const origin = req.headers.origin
  if (origin && !origin.startsWith("chrome-extension://") && !origin.startsWith("moz-extension://")) {
    return false
  }
  return true
}

async function readJsonBody(req: IncomingMessage, maxBytes = 2 * 1024 * 1024): Promise<unknown> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.byteLength
    if (total > maxBytes) throw new Error("Request body too large")
    chunks.push(buf)
  }
  const text = Buffer.concat(chunks).toString("utf8").trim()
  return text ? JSON.parse(text) : {}
}

/**
 * Pure zero-dependency loopback HTTP long-poll RPC bridge for Rookie Browser Companion (MV3).
 *
 * - Binds strictly to `127.0.0.1:<port>` (default 47318) and validates `X-Rookie-Extension` +
 *   `chrome-extension://` Origin so arbitrary web pages can never talk to it.
 * - Cookies never leave Chrome; the extension only reports login booleans and executes
 *   tab-scoped `scout` / `open_reply` actions inside the user's real Chrome session.
 */
export class ExtensionBridgeServer {
  private server: Server | null = null
  private actualPort: number
  private readonly requestedPort: number
  private readonly onChanged?: (snap: ExtensionLiveSnapshot) => void
  private readonly queue: QueuedRpc[] = []
  private readonly pending = new Map<string, PendingReply>()
  private waitingPoll: WaitingPoll | null = null
  private lastSeenMs = 0
  private youtubeSignedIn = false
  private xSignedIn = false
  private staleTimer: NodeJS.Timeout | null = null
  private lastEmittedConnected = false
  private lastEmittedYt = false
  private lastEmittedX = false

  constructor(options: { port?: number; onChanged?: (snap: ExtensionLiveSnapshot) => void } = {}) {
    this.requestedPort = options.port ?? EXTENSION_BRIDGE_PORT
    this.actualPort = this.requestedPort
    this.onChanged = options.onChanged
  }

  get port(): number {
    return this.actualPort
  }

  getSnapshot(): ExtensionLiveSnapshot {
    const connected = this.isConnected()
    return {
      connected,
      youtubeSignedIn: connected ? this.youtubeSignedIn : false,
      xSignedIn: connected ? this.xSignedIn : false,
      lastSeenAt: this.lastSeenMs > 0 ? new Date(this.lastSeenMs).toISOString() : null,
    }
  }

  isConnected(): boolean {
    if (this.waitingPoll) return true
    return this.lastSeenMs > 0 && Date.now() - this.lastSeenMs < 45_000
  }

  private maybeNotifyChange(): void {
    const snap = this.getSnapshot()
    if (
      snap.connected !== this.lastEmittedConnected ||
      snap.youtubeSignedIn !== this.lastEmittedYt ||
      snap.xSignedIn !== this.lastEmittedX
    ) {
      this.lastEmittedConnected = snap.connected
      this.lastEmittedYt = snap.youtubeSignedIn
      this.lastEmittedX = snap.xSignedIn
      this.onChanged?.(snap)
    }
  }

  async start(): Promise<number> {
    if (this.server) return this.actualPort
    const server = createServer((req, res) => {
      void this.handleHttp(req, res)
    })
    this.server = server

    await new Promise<void>((resolve, reject) => {
      const onErr = (err: Error) => {
        server.off("listening", onListen)
        reject(err)
      }
      const onListen = () => {
        server.off("error", onErr)
        const addr = server.address() as AddressInfo | null
        if (addr && typeof addr !== "string") this.actualPort = addr.port
        resolve()
      }
      server.once("error", onErr)
      server.once("listening", onListen)
      server.listen(this.requestedPort, "127.0.0.1")
    })

    this.staleTimer = setInterval(() => this.maybeNotifyChange(), 10_000)
    this.staleTimer.unref()
    return this.actualPort
  }

  private handleHttp(req: IncomingMessage, res: ServerResponse): void {
    const origin = req.headers.origin
    const corsHeaders: Record<string, string> =
      origin && (origin.startsWith("chrome-extension://") || origin.startsWith("moz-extension://"))
        ? {
            "Access-Control-Allow-Origin": origin,
            "Access-Control-Allow-Headers": "Content-Type, X-Rookie-Extension",
            "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          }
        : {}

    if (req.method === "OPTIONS") {
      res.writeHead(204, corsHeaders)
      res.end()
      return
    }

    if (!isAllowedExtensionRequest(req)) {
      res.writeHead(403, { "Content-Type": "application/json", ...corsHeaders })
      res.end(JSON.stringify({ error: "Forbidden" }))
      return
    }

    const url = new URL(req.url ?? "/", `http://127.0.0.1:${this.actualPort}`)

    if (req.method === "GET" && url.pathname === "/poll") {
      this.lastSeenMs = Date.now()
      const yt = url.searchParams.get("yt")
      const x = url.searchParams.get("x")
      if (yt === "1" || yt === "0") this.youtubeSignedIn = yt === "1"
      if (x === "1" || x === "0") this.xSignedIn = x === "1"

      // Release any previous hanging poll cleanly
      if (this.waitingPoll) {
        clearTimeout(this.waitingPoll.timer)
        if (!this.waitingPoll.res.writableEnded) {
          this.waitingPoll.res.writeHead(204, corsHeaders)
          this.waitingPoll.res.end()
        }
        this.waitingPoll = null
      }

      if (this.queue.length > 0) {
        const next = this.queue.shift()!
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store", ...corsHeaders })
        res.end(JSON.stringify(next))
        this.maybeNotifyChange()
        return
      }

      const timer = setTimeout(() => {
        if (this.waitingPoll?.res === res) {
          this.waitingPoll = null
        }
        if (!res.writableEnded) {
          res.writeHead(204, corsHeaders)
          res.end()
        }
      }, 20_000)
      timer.unref()

      this.waitingPoll = { res, timer, corsHeaders }
      req.on("close", () => {
        if (this.waitingPoll?.res === res) {
          clearTimeout(this.waitingPoll.timer)
          this.waitingPoll = null
        }
      })
      this.maybeNotifyChange()
      return
    }

    if (req.method === "POST" && url.pathname === "/reply") {
      this.lastSeenMs = Date.now()
      void readJsonBody(req)
        .then((body) => {
          const msg = (body ?? {}) as { id?: string; ok?: boolean; result?: unknown; error?: string }
          const entry = msg.id ? this.pending.get(msg.id) : undefined
          if (entry && msg.id) {
            this.pending.delete(msg.id)
            clearTimeout(entry.timer)
            if (msg.ok) entry.resolve(msg.result)
            else entry.reject(new Error(msg.error || "Extension RPC failed"))
          }
          res.writeHead(200, { "Content-Type": "application/json", ...corsHeaders })
          res.end(JSON.stringify({ ok: true }))
        })
        .catch(() => {
          res.writeHead(400, { "Content-Type": "application/json", ...corsHeaders })
          res.end(JSON.stringify({ error: "Invalid JSON" }))
        })
      return
    }

    res.writeHead(404, { "Content-Type": "application/json", ...corsHeaders })
    res.end(JSON.stringify({ error: "Not found" }))
  }

  request<T>(
    method: string,
    params: Record<string, unknown>,
    options: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<T> {
    if (!this.isConnected()) {
      return Promise.reject(new Error("Rookie Chrome extension is not connected."))
    }
    if (options.signal?.aborted) {
      return Promise.reject(new Error("Aborted"))
    }
    const id = randomUUID()
    const timeoutMs = options.timeoutMs ?? 30_000

    return new Promise<T>((resolve, reject) => {
      const cleanupAbort = () => {
        options.signal?.removeEventListener("abort", onAbort)
      }
      const onAbort = () => {
        const entry = this.pending.get(id)
        if (!entry) return
        this.pending.delete(id)
        clearTimeout(entry.timer)
        cleanupAbort()
        reject(new Error("Aborted"))
      }
      options.signal?.addEventListener("abort", onAbort, { once: true })

      const timer = setTimeout(() => {
        this.pending.delete(id)
        cleanupAbort()
        reject(new Error(`Extension RPC '${method}' timed out`))
      }, timeoutMs)
      timer.unref()

      this.pending.set(id, {
        resolve: (val) => {
          cleanupAbort()
          resolve(val as T)
        },
        reject: (err) => {
          cleanupAbort()
          reject(err)
        },
        timer,
      })

      const rpc: QueuedRpc = { id, method, params }
      if (this.waitingPoll && !this.waitingPoll.res.writableEnded) {
        const wp = this.waitingPoll
        this.waitingPoll = null
        clearTimeout(wp.timer)
        wp.res.writeHead(200, {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
          ...wp.corsHeaders,
        })
        wp.res.end(JSON.stringify(rpc))
      } else {
        this.queue.push(rpc)
      }
    })
  }

  async scout(
    platform: CommunityPlatform,
    query: string,
    maxResults = 8,
    signal?: AbortSignal,
  ): Promise<BrowserScoutResult> {
    return this.request<BrowserScoutResult>(
      "scout",
      { platform, query, maxResults },
      { timeoutMs: 32_000, signal },
    )
  }

  async openReply(input: OpenReplyInput): Promise<{ opened: true; browser: "chrome" }> {
    return this.request<{ opened: true; browser: "chrome" }>(
      "open_reply",
      { ...input },
      { timeoutMs: 20_000 },
    )
  }

  dispose(): void {
    if (this.staleTimer) {
      clearInterval(this.staleTimer)
      this.staleTimer = null
    }
    if (this.waitingPoll) {
      clearTimeout(this.waitingPoll.timer)
      if (!this.waitingPoll.res.writableEnded) this.waitingPoll.res.end()
      this.waitingPoll = null
    }
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer)
      entry.reject(new Error("Extension bridge shutting down"))
      this.pending.delete(id)
    }
    if (this.server) {
      try {
        this.server.close()
      } catch {
        // ignore
      }
      this.server = null
    }
  }
}
