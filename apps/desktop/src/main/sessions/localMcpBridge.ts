import { randomBytes } from "node:crypto"
import { chmodSync, mkdirSync, writeFileSync } from "node:fs"
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { request as httpsRequest } from "node:https"
import type { AddressInfo } from "node:net"
import { join } from "node:path"

import type { DesktopMcpToolProvider } from "./desktopTools"
import type { ProjectMcpKeyStore } from "./projectKeys"
import type { WorkbenchVersionRef } from "./types"

interface BridgeSessionRoute {
  projectId: string
  sessionDir: string
  framesDir: string
  upstreamUrl?: string
  upstreamToken?: string
  lastVersionId?: string
  onVersionUpdated?: (ref: WorkbenchVersionRef) => void
}

function extForMime(mime: string): string {
  const lower = mime.toLowerCase()
  if (lower.includes("jpeg") || lower.includes("jpg")) return "jpg"
  if (lower.includes("webp")) return "webp"
  return "png"
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    req.on("data", (chunk: Buffer) => {
      total += chunk.byteLength
      if (total > 32 * 1024 * 1024) {
        reject(new Error("MCP request body too large"))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
    req.on("error", reject)
  })
}

export interface LocalMcpBridgeOptions {
  apiOrigin: string
  keyStore: ProjectMcpKeyStore
  desktopTools?: DesktopMcpToolProvider
  fetchImpl?: typeof fetch
}

/**
 * Loopback-only HTTP MCP bridge for local CLI sessions (`agy acp`, `claude-code`).
 *
 * 1. Isolates real project MCP keys inside Desktop main process (CLI only sees a per-session ephemeral token).
 * 2. Merges Desktop-native `desktop_*` tools (authorized local folders, ffprobe/ffmpeg screening, direct TOS upload,
 *    leads ledger, native notifications) transparently alongside Rookie cloud MCP tools.
 * 3. Intercepts `version_ref` receipts on ANY Rookie tool call to trigger instant Studio Workbench hot-reload.
 * 4. Spills MCP base64 image blocks (preview frames, sticker sheets) into the session's private `0700`
 *    frames directory while keeping native MCP image blocks intact so every CLI sees full visual evidence.
 */
const MCP_UPSTREAM_TIMEOUT_MS = 30 * 60 * 1000

function postJsonLongTimeout(url: string, body: string, token: string): Promise<Response> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url)
    const transport = parsed.protocol === "https:" ? httpsRequest : httpRequest
    const payload = Buffer.from(body, "utf8")
    const req = transport(
      parsed,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json",
          "Content-Length": String(payload.byteLength),
        },
        timeout: MCP_UPSTREAM_TIMEOUT_MS,
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on("data", (chunk: Buffer) => chunks.push(chunk))
        res.on("end", () => {
          const headers = new Headers()
          for (const [k, v] of Object.entries(res.headers)) {
            if (Array.isArray(v)) {
              for (const item of v) headers.append(k, item)
            } else if (typeof v === "string") {
              headers.set(k, v)
            }
          }
          resolve(
            new Response(Buffer.concat(chunks), {
              status: res.statusCode ?? 502,
              headers,
            }),
          )
        })
        res.on("error", reject)
      },
    )
    req.on("timeout", () => {
      req.destroy(new Error(`MCP upstream request timed out after ${MCP_UPSTREAM_TIMEOUT_MS / 1000}s`))
    })
    req.on("error", reject)
    req.write(payload)
    req.end()
  })
}

export class LocalMcpBridge {
  private readonly apiOrigin: string
  private readonly keyStore: ProjectMcpKeyStore
  private readonly desktopTools?: DesktopMcpToolProvider
  private readonly customFetchImpl?: typeof fetch
  private readonly routes = new Map<string, BridgeSessionRoute>()
  private server: Server | null = null
  private port = 0
  private frameSeq = 0

  constructor(options: LocalMcpBridgeOptions) {
    this.apiOrigin = options.apiOrigin.replace(/\/+$/, "")
    this.keyStore = options.keyStore
    this.desktopTools = options.desktopTools
    this.customFetchImpl = options.fetchImpl
  }

  async ensureStarted(): Promise<string> {
    if (this.server && this.port > 0) {
      return `http://127.0.0.1:${this.port}/mcp`
    }
    const server = createServer((req, res) => {
      void this.handleHttp(req, res)
    })
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject)
        resolve()
      })
    })
    const addr = server.address() as AddressInfo | null
    if (!addr || typeof addr.port !== "number") {
      server.close()
      throw new Error("Failed to bind local MCP bridge on loopback")
    }
    this.server = server
    this.port = addr.port
    return `http://127.0.0.1:${this.port}/mcp`
  }

  async registerSession(route: {
    projectId: string
    sessionDir?: string
    framesDir: string
    onVersionUpdated?: (ref: WorkbenchVersionRef) => void
  }): Promise<{
    url: string
    token: string
    setUpstream: (upstreamUrl: string | null, upstreamToken: string | null) => void
  }> {
    const url = await this.ensureStarted()
    mkdirSync(route.framesDir, { recursive: true, mode: 0o700 })
    const token = randomBytes(24).toString("hex")
    this.routes.set(token, {
      projectId: route.projectId,
      sessionDir: route.sessionDir ?? join(route.framesDir, ".."),
      framesDir: route.framesDir,
      onVersionUpdated: route.onVersionUpdated,
    })
    return {
      url,
      token,
      setUpstream: (upstreamUrl: string | null, upstreamToken: string | null) => {
        this.setSessionUpstream(token, upstreamUrl, upstreamToken)
      },
    }
  }

  setSessionUpstream(token: string, upstreamUrl: string | null, upstreamToken: string | null): void {
    const route = this.routes.get(token)
    if (!route) return
    if (upstreamUrl && upstreamToken) {
      route.upstreamUrl = upstreamUrl
      route.upstreamToken = upstreamToken
    } else {
      route.upstreamUrl = undefined
      route.upstreamToken = undefined
    }
  }

  unregisterSession(token: string): void {
    this.routes.delete(token)
  }

  async close(): Promise<void> {
    this.routes.clear()
    const srv = this.server
    this.server = null
    this.port = 0
    if (!srv) return
    await new Promise<void>((resolve) => srv.close(() => resolve()))
  }

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1")
    if (reqUrl.pathname !== "/mcp") {
      res.writeHead(404)
      res.end()
      return
    }
    const auth = req.headers.authorization || ""
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : ""
    const route = this.routes.get(token)
    if (!route) {
      res.writeHead(401, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ error: "unauthorized" }))
      return
    }
    if (req.method !== "POST") {
      res.writeHead(405)
      res.end()
      return
    }

    let rawBody: string
    let parsedReq: Record<string, unknown>
    try {
      rawBody = await readBody(req)
      parsedReq = JSON.parse(rawBody) as Record<string, unknown>
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }))
      return
    }

    const method = String(parsedReq.method || "")
    if (method.startsWith("notifications/")) {
      res.writeHead(202)
      res.end()
      return
    }

    const toolParams =
      method === "tools/call" && parsedReq.params && typeof parsedReq.params === "object"
        ? (parsedReq.params as Record<string, unknown>)
        : null
    const toolName = toolParams ? String(toolParams.name || "") : ""
    const toolArgs =
      toolParams?.arguments && typeof toolParams.arguments === "object"
        ? (toolParams.arguments as Record<string, unknown>)
        : {}

    try {
      // Handle Desktop-native `desktop_*` tools directly in Electron main process.
      if (method === "tools/call" && this.desktopTools?.hasTool(toolName)) {
        const localResult = await this.desktopTools.callTool(toolName, toolArgs, {
          projectId: route.projectId,
          sessionDir: route.sessionDir,
          framesDir: route.framesDir,
          callUpstreamTool: (upstreamName, upstreamArgs) =>
            this.callUpstreamTool(route, upstreamName, upstreamArgs),
        })
        const envelope = JSON.stringify({
          jsonrpc: "2.0",
          id: (parsedReq.id as string | number | null) ?? null,
          result: localResult,
        })
        const buf = Buffer.from(envelope, "utf8")
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Content-Length": String(buf.byteLength),
        })
        res.end(buf)
        return
      }

      let upstream: Response
      if (route.upstreamUrl && route.upstreamToken) {
        upstream = await this.forwardTo(route.upstreamUrl, rawBody, route.upstreamToken)
      } else {
        let apiKey = await this.keyStore.ensureKey(route.projectId)
        upstream = await this.forward(rawBody, apiKey)
        if (upstream.status === 401) {
          this.keyStore.invalidate(route.projectId)
          apiKey = await this.keyStore.ensureKey(route.projectId)
          upstream = await this.forward(rawBody, apiKey)
        }
      }

      if (upstream.status === 202) {
        res.writeHead(202)
        res.end()
        return
      }

      const responseText = await upstream.text()
      if (!upstream.ok) {
        res.writeHead(upstream.status, { "Content-Type": "application/json" })
        res.end(responseText)
        return
      }

      const finalBody =
        method === "tools/list"
          ? this.mergeDesktopToolsIntoList(responseText)
          : method === "tools/call"
            ? this.processToolCallResponse(responseText, toolName, route)
            : responseText

      const buf = Buffer.from(finalBody, "utf8")
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Content-Length": String(buf.byteLength),
      })
      res.end(buf)
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Local MCP bridge error"
      const body = JSON.stringify({
        jsonrpc: "2.0",
        id: (parsedReq.id as string | number | null) ?? null,
        error: { code: -32000, message: msg },
      })
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(body)
    }
  }

  private forward(body: string, apiKey: string): Promise<Response> {
    return this.forwardTo(`${this.apiOrigin}/api/v1/mcp`, body, apiKey)
  }

  private forwardTo(url: string, body: string, token: string): Promise<Response> {
    if (this.customFetchImpl) {
      return this.customFetchImpl(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body,
      })
    }
    return postJsonLongTimeout(url, body, token)
  }

  private async callUpstreamTool(
    route: BridgeSessionRoute,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const rpcBody = JSON.stringify({
      jsonrpc: "2.0",
      id: `desktop_${Date.now()}`,
      method: "tools/call",
      params: { name: toolName, arguments: args },
    })
    let apiKey = await this.keyStore.ensureKey(route.projectId)
    let upstream = await this.forward(rpcBody, apiKey)
    if (upstream.status === 401) {
      this.keyStore.invalidate(route.projectId)
      apiKey = await this.keyStore.ensureKey(route.projectId)
      upstream = await this.forward(rpcBody, apiKey)
    }
    const text = await upstream.text()
    if (!upstream.ok) {
      throw new Error(`Upstream MCP ${toolName} failed (${upstream.status}): ${text.slice(0, 200)}`)
    }
    const parsed = JSON.parse(text) as {
      error?: { message?: string }
      result?: { isError?: boolean; content?: Array<{ type?: string; text?: string }> }
    }
    if (parsed.error) {
      throw new Error(parsed.error.message || `Upstream MCP ${toolName} error`)
    }
    const firstText = parsed.result?.content?.find((c) => c.type === "text")?.text ?? "{}"
    const payload = JSON.parse(firstText) as Record<string, unknown>
    if (parsed.result?.isError) {
      throw new Error(String(payload.error || firstText))
    }
    return payload
  }

  private mergeDesktopToolsIntoList(raw: string): string {
    if (!this.desktopTools) return raw
    try {
      const envelope = JSON.parse(raw) as { result?: { tools?: Array<Record<string, unknown>> } }
      if (!envelope.result || !Array.isArray(envelope.result.tools)) return raw
      const existingNames = new Set(envelope.result.tools.map((t) => String(t.name || "")))
      for (const tool of this.desktopTools.listTools()) {
        const name = String(tool.name || "")
        if (name && !existingNames.has(name)) {
          envelope.result.tools.push(tool)
          existingNames.add(name)
        }
      }
      return JSON.stringify(envelope)
    } catch {
      return raw
    }
  }

  private processToolCallResponse(raw: string, _toolName: string, route: BridgeSessionRoute): string {
    let envelope: Record<string, unknown>
    try {
      envelope = JSON.parse(raw) as Record<string, unknown>
    } catch {
      return raw
    }
    const result = envelope.result
    if (!result || typeof result !== "object") return raw
    const content = (result as Record<string, unknown>).content
    if (!Array.isArray(content)) return raw

    const savedPaths: string[] = []
    for (const item of content) {
      if (!item || typeof item !== "object") continue
      const block = item as Record<string, unknown>
      if (block.type === "text" && typeof block.text === "string") {
        try {
          const data = JSON.parse(block.text) as Record<string, unknown>
          const rawRef = (data.version_ref ?? data.base_ref) as WorkbenchVersionRef | undefined
          if (
            rawRef &&
            typeof rawRef === "object" &&
            typeof rawRef.composition_version_id === "string" &&
            rawRef.composition_version_id !== route.lastVersionId
          ) {
            route.lastVersionId = rawRef.composition_version_id
            route.onVersionUpdated?.(rawRef)
          }
        } catch {
          // Non-JSON text block; ignore.
        }
      } else if (block.type === "image" && typeof block.data === "string" && block.data.length > 0) {
        try {
          const ext = extForMime(typeof block.mimeType === "string" ? block.mimeType : "image/png")
          const filename = `frame_${++this.frameSeq}.${ext}`
          const fullPath = join(route.framesDir, filename)
          mkdirSync(route.framesDir, { recursive: true, mode: 0o700 })
          writeFileSync(fullPath, Buffer.from(block.data, "base64"), { mode: 0o600 })
          try {
            chmodSync(fullPath, 0o600)
          } catch {
            // Best-effort
          }
          savedPaths.push(fullPath)
        } catch {
          // Ignore disk spill errors; native image block still remains in content.
        }
      }
    }

    if (savedPaths.length > 0) {
      content.push({
        type: "text",
        text: `[Rookie local preview images saved for direct inspection: ${savedPaths.join(", ")}]`,
      })
      return JSON.stringify(envelope)
    }
    return raw
  }
}
