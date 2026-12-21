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

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
}

function renderInstallGuideHtml(extensionPath: string): string {
  const safePath = escapeHtml(extensionPath || "apps/browser-extension")
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>安装 Rookie 浏览器伴侣扩展</title>
  <style>
    :root { color-scheme: light dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif;
      background: #fafafa;
      color: #111113;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 28px 18px;
    }
    @media (prefers-color-scheme: dark) {
      body { background: #0c0c0e; color: #f4f4f5; }
      .card { background: #141417 !important; border-color: rgba(255,255,255,0.1) !important; }
      .step { background: rgba(255,255,255,0.03) !important; border-color: rgba(255,255,255,0.08) !important; }
      .code-box { background: rgba(255,255,255,0.06) !important; color: #e4e4e7 !important; }
      .muted { color: #a1a1aa !important; }
      .btn-sec { background: rgba(255,255,255,0.08) !important; color: #f4f4f5 !important; border-color: rgba(255,255,255,0.12) !important; }
    }
    .card {
      width: 100%;
      max-width: 580px;
      background: #ffffff;
      border: 1px solid rgba(17,17,19,0.09);
      border-radius: 18px;
      padding: 28px;
      box-shadow: 0 12px 36px rgba(0,0,0,0.06);
    }
    .header { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    h1 { margin: 0; font-size: 20px; font-weight: 650; letter-spacing: -0.02em; }
    .muted { color: #52525b; font-size: 13.5px; line-height: 1.55; margin: 8px 0 0; }
    .pill {
      display: inline-flex; align-items: center; gap: 7px;
      padding: 5px 11px; border-radius: 999px; font-size: 12px; font-weight: 550;
      background: rgba(113,113,122,0.12); color: #52525b; white-space: nowrap;
    }
    .pill.ok { background: rgba(22,163,74,0.14); color: #15803d; }
    .dot { width: 7px; height: 7px; border-radius: 999px; background: currentColor; }
    .steps { display: flex; flex-direction: column; gap: 12px; margin-top: 22px; }
    .step {
      display: flex; gap: 13px; align-items: flex-start;
      padding: 14px 16px; border-radius: 13px;
      border: 1px solid rgba(17,17,19,0.08);
      background: rgba(17,17,19,0.015);
    }
    .num {
      flex: 0 0 24px; height: 24px; border-radius: 999px;
      background: #111113; color: #fff;
      font-size: 12px; font-weight: 650;
      display: inline-flex; align-items: center; justify-content: center;
      margin-top: 1px;
    }
    @media (prefers-color-scheme: dark) {
      .num { background: #f4f4f5; color: #0c0c0e; }
    }
    .step-title { font-size: 14px; font-weight: 600; margin: 0; }
    .step-desc { font-size: 13px; color: #52525b; margin: 4px 0 0; line-height: 1.5; }
    .row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 10px; }
    .code-box {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px; padding: 6px 10px; border-radius: 8px;
      background: rgba(17,17,19,0.06); color: #18181b;
      word-break: break-all;
    }
    button {
      cursor: pointer; border: 1px solid transparent; border-radius: 8px;
      padding: 6px 12px; font-size: 12.5px; font-weight: 550;
      transition: opacity 0.15s ease;
    }
    button:hover { opacity: 0.88; }
    .btn-primary { background: #111113; color: #fff; }
    @media (prefers-color-scheme: dark) {
      .btn-primary { background: #f4f4f5; color: #0c0c0e; }
    }
    .btn-sec { background: #fff; color: #18181b; border-color: rgba(17,17,19,0.14); }
    .success-box {
      display: none; margin-top: 22px; padding: 18px; border-radius: 14px;
      background: rgba(22,163,74,0.09); border: 1px solid rgba(22,163,74,0.28);
    }
    .success-box.visible { display: block; }
    .platforms { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
    .footer-note { margin-top: 18px; font-size: 12px; color: #71717a; }
  </style>
</head>
<body>
  <main class="card">
    <div class="header">
      <h1>连接你的主 Chrome 浏览器</h1>
      <span id="status-pill" class="pill"><span class="dot"></span><span id="status-text">等待扩展连接…</span></span>
    </div>
    <p class="muted">
      加载 <strong>Rookie 浏览器伴侣</strong> 后，定时任务可直接复用你主 Chrome 已登录的 YouTube 与 X，无需二次登录。Cookie 仅保留在 Chrome 本地。
    </p>

    <div id="success-box" class="success-box">
      <div style="font-size:15px;font-weight:650;color:#15803d;">已成功连接到 Rookie Desktop</div>
      <p class="muted" style="margin-top:6px;">
        你可以直接关闭此标签页，回到 Rookie Desktop 立即运行 YouTube / X 巡检。
      </p>
      <div class="platforms">
        <span id="yt-pill" class="pill"><span class="dot"></span><span>YouTube：检测中</span></span>
        <span id="x-pill" class="pill"><span class="dot"></span><span>X：检测中</span></span>
      </div>
    </div>

    <section id="steps-box" class="steps">
      <div class="step">
        <span class="num">1</span>
        <div>
          <p class="step-title">新建标签页并打开 Chrome 扩展管理页</p>
          <p class="step-desc">我们已帮你把地址复制到剪贴板。按 <strong>⌘T</strong> 新建标签页 → <strong>⌘V</strong> 粘贴 → 回车。</p>
          <div class="row">
            <span class="code-box">chrome://extensions</span>
            <button id="copy-ext-url" class="btn-primary" type="button">复制地址</button>
          </div>
        </div>
      </div>

      <div class="step">
        <span class="num">2</span>
        <div>
          <p class="step-title">开启右上角「开发者模式」</p>
          <p class="step-desc">在 <code>chrome://extensions</code> 页面右上角打开「开发者模式（Developer mode）」开关。</p>
        </div>
      </div>

      <div class="step">
        <span class="num">3</span>
        <div>
          <p class="step-title">把 Finder 中选中的文件夹直接拖进扩展页</p>
          <p class="step-desc">Rookie 已在访达中为你高亮选中 <strong>browser-extension</strong> 文件夹，直接拖入 Chrome 页面（或点击「加载已解压的扩展程序」选择该目录）即可完成。</p>
          <div class="row">
            <span class="code-box">${safePath}</span>
            <button id="copy-ext-path" class="btn-sec" type="button">复制路径</button>
          </div>
        </div>
      </div>
    </section>

    <p class="footer-note">本页由本机 Rookie Desktop 提供（127.0.0.1），加载成功后会自动切换为绿色已连接状态。</p>
  </main>

  <script>
    const copyBtn = document.getElementById("copy-ext-url");
    copyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText("chrome://extensions");
        copyBtn.textContent = "已复制";
        setTimeout(() => { copyBtn.textContent = "复制地址"; }, 1800);
      } catch {}
    });
    const pathBtn = document.getElementById("copy-ext-path");
    pathBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(${JSON.stringify(extensionPath || "")});
        pathBtn.textContent = "已复制路径";
        setTimeout(() => { pathBtn.textContent = "复制路径"; }, 1800);
      } catch {}
    });
    async function pollStatus() {
      try {
        const res = await fetch("/status", { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        const pill = document.getElementById("status-pill");
        const text = document.getElementById("status-text");
        const okBox = document.getElementById("success-box");
        const stepsBox = document.getElementById("steps-box");
        const ytPill = document.getElementById("yt-pill");
        const xPill = document.getElementById("x-pill");
        if (data.connected) {
          pill.classList.add("ok");
          text.textContent = "已连接主 Chrome";
          okBox.classList.add("visible");
          stepsBox.style.display = "none";
          ytPill.classList.toggle("ok", Boolean(data.youtubeSignedIn));
          ytPill.lastElementChild.textContent = data.youtubeSignedIn ? "YouTube：Chrome 已登录" : "YouTube：公开模式可用";
          xPill.classList.toggle("ok", Boolean(data.xSignedIn));
          xPill.lastElementChild.textContent = data.xSignedIn ? "X：Chrome 已登录" : "X：请在 Chrome 登录 x.com";
        } else {
          pill.classList.remove("ok");
          text.textContent = "等待扩展连接…";
          okBox.classList.remove("visible");
          stepsBox.style.display = "flex";
        }
      } catch {}
    }
    pollStatus();
    setInterval(pollStatus, 1500);
  </script>
</body>
</html>`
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
  private readonly extensionPath: string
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

  constructor(
    options: {
      port?: number
      extensionPath?: string
      onChanged?: (snap: ExtensionLiveSnapshot) => void
    } = {},
  ) {
    this.requestedPort = options.port ?? EXTENSION_BRIDGE_PORT
    this.actualPort = this.requestedPort
    this.extensionPath = options.extensionPath ?? ""
    this.onChanged = options.onChanged
  }

  get installGuideUrl(): string {
    return `http://127.0.0.1:${this.actualPort}/install`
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

    const url = new URL(req.url ?? "/", `http://127.0.0.1:${this.actualPort}`)

    // Local guided install page & read-only connection status (same-origin loopback browser only).
    if (req.method === "GET" && (url.pathname === "/install" || url.pathname === "/")) {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      })
      res.end(renderInstallGuideHtml(this.extensionPath))
      return
    }

    if (req.method === "GET" && url.pathname === "/status") {
      const snap = this.getSnapshot()
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      })
      res.end(
        JSON.stringify({
          connected: snap.connected,
          youtubeSignedIn: snap.youtubeSignedIn,
          xSignedIn: snap.xSignedIn,
        }),
      )
      return
    }

    if (!isAllowedExtensionRequest(req)) {
      res.writeHead(403, { "Content-Type": "application/json", ...corsHeaders })
      res.end(JSON.stringify({ error: "Forbidden" }))
      return
    }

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
