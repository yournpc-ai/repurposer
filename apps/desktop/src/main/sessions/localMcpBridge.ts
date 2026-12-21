import { randomBytes } from "node:crypto"
import { chmodSync, mkdirSync, writeFileSync } from "node:fs"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { join } from "node:path"

import type { ProjectMcpKeyStore } from "./projectKeys"
import type { WorkbenchVersionRef } from "./types"

interface BridgeSessionRoute {
  projectId: string
  framesDir: string
  onVersionUpdated?: (ref: WorkbenchVersionRef) => void
}

const MUTATING_OR_PREVIEW_TOOLS = new Set([
  "rookie_write_timeline",
  "rookie_preview_timeline",
  "rookie_replace_recording",
  "rookie_preview_recording",
  "rookie_create_draft",
  "rookie_revise_draft",
])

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
  fetchImpl?: typeof fetch
}

/**
 * Loopback-only HTTP MCP bridge for local CLI sessions (`agy acp`, `claude-code`).
 *
 * 1. Isolates real project MCP keys inside Desktop main process (CLI only sees a per-session ephemeral token).
 * 2. Intercepts `version_ref` receipts on timeline edits/previews to trigger instant Studio hot-reload.
 * 3. Spills MCP base64 image blocks (preview frames, sticker sheets) into the session's private `0700`
 *    frames directory while keeping native MCP image blocks intact so every CLI sees full visual evidence.
 */
export class LocalMcpBridge {
  private readonly apiOrigin: string
  private readonly keyStore: ProjectMcpKeyStore
  private readonly fetchImpl: typeof fetch
  private readonly routes = new Map<string, BridgeSessionRoute>()
  private server: Server | null = null
  private port = 0
  private frameSeq = 0

  constructor(options: LocalMcpBridgeOptions) {
    this.apiOrigin = options.apiOrigin.replace(/\/+$/, "")
    this.keyStore = options.keyStore
    this.fetchImpl = options.fetchImpl ?? fetch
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

  async registerSession(route: BridgeSessionRoute): Promise<{ url: string; token: string }> {
    const url = await this.ensureStarted()
    mkdirSync(route.framesDir, { recursive: true, mode: 0o700 })
    const token = randomBytes(24).toString("hex")
    this.routes.set(token, route)
    return { url, token }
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

    const toolName =
      method === "tools/call" && parsedReq.params && typeof parsedReq.params === "object"
        ? String((parsedReq.params as Record<string, unknown>).name || "")
        : ""

    try {
      let apiKey = await this.keyStore.ensureKey(route.projectId)
      let upstream = await this.forward(rawBody, apiKey)
      if (upstream.status === 401) {
        this.keyStore.invalidate(route.projectId)
        apiKey = await this.keyStore.ensureKey(route.projectId)
        upstream = await this.forward(rawBody, apiKey)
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
        method === "tools/call"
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
    return this.fetchImpl(`${this.apiOrigin}/api/v1/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body,
    })
  }

  private processToolCallResponse(raw: string, toolName: string, route: BridgeSessionRoute): string {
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
      if (block.type === "text" && typeof block.text === "string" && MUTATING_OR_PREVIEW_TOOLS.has(toolName)) {
        try {
          const data = JSON.parse(block.text) as Record<string, unknown>
          const ref = (data.version_ref ?? data.base_ref) as WorkbenchVersionRef | undefined
          if (ref && typeof ref === "object" && typeof ref.composition_version_id === "string") {
            route.onVersionUpdated?.(ref)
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
