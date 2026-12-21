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

interface ExtensionClient {
  id: string
  lastSeenMs: number
  youtubeSignedIn: boolean
  xSignedIn: boolean
  waitingPoll: WaitingPoll | null
  queue: QueuedRpc[]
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
 * - Supports multiple simultaneous Chrome profiles / extension workers keyed by `cid` without
 *   kicking each other's long-polls (eliminating multi-profile 204 ping-pong flickering).
 * - Aggregates platform login booleans across active clients and routes `scout` / `open_reply`
 *   to a client signed into the requested platform.
 * - Binds strictly to `127.0.0.1:<port>` (default 47318) and validates `X-Rookie-Extension` +
 *   `chrome-extension://` Origin so arbitrary web pages can never talk to it.
 */
export class ExtensionBridgeServer {
  private server: Server | null = null
  private actualPort: number
  private readonly requestedPort: number
  private readonly onChanged?: (snap: ExtensionLiveSnapshot) => void
  private readonly clients = new Map<string, ExtensionClient>()
  private readonly pending = new Map<string, PendingReply>()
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

  private activeClients(now = Date.now()): ExtensionClient[] {
    const active: ExtensionClient[] = []
    for (const [id, client] of this.clients.entries()) {
      const alive = Boolean(client.waitingPoll) || (client.lastSeenMs > 0 && now - client.lastSeenMs < 45_000)
      if (alive) {
        active.push(client)
      } else {
        this.clients.delete(id)
      }
    }
    return active
  }

  getSnapshot(): ExtensionLiveSnapshot {
    const active = this.activeClients()
    if (active.length === 0) {
      return {
        connected: false,
        youtubeSignedIn: false,
        xSignedIn: false,
        lastSeenAt: null,
      }
    }
    let latestMs = 0
    let yt = false
    let x = false
    for (const c of active) {
      if (c.lastSeenMs > latestMs) latestMs = c.lastSeenMs
      if (c.youtubeSignedIn) yt = true
      if (c.xSignedIn) x = true
    }
    return {
      connected: true,
      youtubeSignedIn: yt,
      xSignedIn: x,
      lastSeenAt: latestMs > 0 ? new Date(latestMs).toISOString() : null,
    }
  }

  isConnected(): boolean {
    return this.activeClients().length > 0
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

  private pickTargetClient(platform?: CommunityPlatform): ExtensionClient | null {
    const active = this.activeClients()
    if (active.length === 0) return null
    const score = (c: ExtensionClient) => {
      let s = 0
      if (platform === "x" && c.xSignedIn) s += 10
      if (platform === "youtube" && c.youtubeSignedIn) s += 10
      if (c.waitingPoll) s += 4
      return s
    }
    active.sort((a, b) => score(b) - score(a) || b.lastSeenMs - a.lastSeenMs)
    return active[0] ?? null
  }

  private getOrCreateClient(clientId: string): ExtensionClient {
    let client = this.clients.get(clientId)
    if (!client) {
      client = {
        id: clientId,
        lastSeenMs: Date.now(),
        youtubeSignedIn: false,
        xSignedIn: false,
        waitingPoll: null,
        queue: [],
      }
      this.clients.set(clientId, client)
    }
    return client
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
      const explicitCid = url.searchParams.get("cid")?.trim()
      const clientId = (
        explicitCid || `sock-${req.socket.remotePort ?? randomUUID()}`
      ).slice(0, 128)
      const client = this.getOrCreateClient(clientId)
      client.lastSeenMs = Date.now()
      const yt = url.searchParams.get("yt")
      const x = url.searchParams.get("x")
      if (yt === "1" || yt === "0") client.youtubeSignedIn = yt === "1"
      if (x === "1" || x === "0") client.xSignedIn = x === "1"

      // Release any previous hanging poll ONLY for this same clientId, after a brief cooldown
      // so a misbehaving or un-reloaded client can never enter a tight 204 spin loop.
      if (client.waitingPoll) {
        const stale = client.waitingPoll
        client.waitingPoll = null
        clearTimeout(stale.timer)
        const closeTimer = setTimeout(() => {
          if (!stale.res.writableEnded) {
            stale.res.writeHead(204, stale.corsHeaders)
            stale.res.end()
          }
        }, 1500)
        closeTimer.unref()
      }

      if (client.queue.length > 0) {
        const next = client.queue.shift()!
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store", ...corsHeaders })
        res.end(JSON.stringify(next))
        this.maybeNotifyChange()
        return
      }

      const timer = setTimeout(() => {
        if (client.waitingPoll?.res === res) {
          client.waitingPoll = null
        }
        if (!res.writableEnded) {
          res.writeHead(204, corsHeaders)
          res.end()
        }
      }, 20_000)
      timer.unref()

      client.waitingPoll = { res, timer, corsHeaders }
      req.on("close", () => {
        if (client.waitingPoll?.res === res) {
          clearTimeout(client.waitingPoll.timer)
          client.waitingPoll = null
        }
      })
      this.maybeNotifyChange()
      return
    }

    if (req.method === "POST" && url.pathname === "/reply") {
      void readJsonBody(req)
        .then((body) => {
          const msg = (body ?? {}) as { id?: string; cid?: string; ok?: boolean; result?: unknown; error?: string }
          if (msg.cid && this.clients.has(msg.cid)) {
            this.clients.get(msg.cid)!.lastSeenMs = Date.now()
          }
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
    options: { timeoutMs?: number; signal?: AbortSignal; platform?: CommunityPlatform } = {},
  ): Promise<T> {
    const client = this.pickTargetClient(options.platform)
    if (!client) {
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
      if (client.waitingPoll && !client.waitingPoll.res.writableEnded) {
        const wp = client.waitingPoll
        client.waitingPoll = null
        clearTimeout(wp.timer)
        wp.res.writeHead(200, {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
          ...wp.corsHeaders,
        })
        wp.res.end(JSON.stringify(rpc))
      } else {
        client.queue.push(rpc)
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
      { timeoutMs: 32_000, signal, platform },
    )
  }

  async openReply(input: OpenReplyInput): Promise<{ opened: true; browser: "chrome" }> {
    return this.request<{ opened: true; browser: "chrome" }>(
      "open_reply",
      { ...input },
      { timeoutMs: 20_000, platform: input.platform },
    )
  }

  dispose(): void {
    if (this.staleTimer) {
      clearInterval(this.staleTimer)
      this.staleTimer = null
    }
    for (const client of this.clients.values()) {
      if (client.waitingPoll) {
        clearTimeout(client.waitingPoll.timer)
        if (!client.waitingPoll.res.writableEnded) client.waitingPoll.res.end()
        client.waitingPoll = null
      }
    }
    this.clients.clear()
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
