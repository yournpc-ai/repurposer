import { createHash, randomBytes } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { dirname, join } from "node:path"

import type { SecretCipher } from "../models/store"

const GMAIL_SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/gmail.compose",
].join(" ")

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
const GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo"
const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke"
const GMAIL_SEND_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send"
const GMAIL_DRAFTS_URL = "https://gmail.googleapis.com/gmail/v1/users/me/drafts"

const CONNECT_TIMEOUT_MS = 10 * 60 * 1000
const REFRESH_SKEW_MS = 5 * 60 * 1000
const EMAIL_RE = /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/

export type GmailOAuthMode = "broker" | "custom"

export interface GmailStatus {
  connected: boolean
  email: string | null
  name: string | null
  mode: GmailOAuthMode | null
  connectedAt: string | null
  hasCustomClient: boolean
  customClientId: string | null
  lastError: string | null
}

export interface GmailSendInput {
  to?: string | null
  subject: string
  markdown: string
}

export interface GmailSendResult {
  id: string
  threadId?: string
  to: string
  mode: "send" | "draft"
}

export interface SaveCustomGmailClientInput {
  clientId: string | null
  clientSecret?: string | null
}

interface StoredGmailConfig {
  email?: string | null
  name?: string | null
  mode?: GmailOAuthMode | null
  connectedAt?: string | null
  customClientId?: string | null
  lastError?: string | null
}

interface StoredGmailSecrets {
  tokenBundle?: string
  customClientSecret?: string
}

interface DecryptedTokenBundle {
  accessToken: string
  refreshToken: string | null
  expiresAt: number
  scopes: string[]
  mode: GmailOAuthMode
}

export interface GmailServiceOptions {
  dataDir: string
  apiOrigin: string
  cipher: SecretCipher
  openExternal: (url: string) => Promise<void> | void
  onFocusWindow?: () => void
  onChanged?: (status: GmailStatus) => void
  fetchImpl?: typeof fetch
  now?: () => number
  envClientId?: string
  envClientSecret?: string
}

function base64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

function createPkce(): { verifier: string; challenge: string } {
  const verifier = base64url(randomBytes(32))
  return { verifier, challenge: base64url(createHash("sha256").update(verifier).digest()) }
}

function writePrivateJson(filePath: string, payload: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 })
  writeFileSync(filePath, JSON.stringify(payload, null, 2), { mode: 0o600 })
  try {
    chmodSync(filePath, 0o600)
  } catch {
    // Best-effort on non-POSIX filesystems.
  }
}

function readJson<T>(filePath: string, fallback: T): T {
  if (!existsSync(filePath)) return fallback
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as T
  } catch {
    return fallback
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

/** Minimal safe Markdown-to-HTML renderer for Gmail emails (escapes all raw HTML). */
export function markdownToEmailHtml(md: string): string {
  const lines = md.split(/\r?\n/)
  const out: string[] = []
  let inList = false

  const formatInline = (raw: string): string => {
    let esc = escapeHtml(raw)
    esc = esc.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    esc = esc.replace(
      /`([^`]+)`/g,
      "<code style='background:#f3f4f6;padding:1px 4px;border-radius:3px;font-family:ui-monospace,SFMono-Regular,monospace'>$1</code>",
    )
    esc = esc.replace(
      /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,
      "<a href='$2' style='color:#111827;text-decoration:underline'>$1</a>",
    )
    return esc
  }

  for (const raw of lines) {
    const line = raw.trimEnd()
    if (!line.trim()) {
      if (inList) {
        out.push("</ul>")
        inList = false
      }
      continue
    }
    if (line.startsWith("### ")) {
      if (inList) {
        out.push("</ul>")
        inList = false
      }
      out.push(`<h3 style='margin:16px 0 6px;font-size:15px'>${formatInline(line.slice(4))}</h3>`)
    } else if (line.startsWith("## ")) {
      if (inList) {
        out.push("</ul>")
        inList = false
      }
      out.push(
        `<h2 style='margin:20px 0 8px;font-size:17px;border-bottom:1px solid #e5e7eb;padding-bottom:4px'>${formatInline(line.slice(3))}</h2>`,
      )
    } else if (line.startsWith("# ")) {
      if (inList) {
        out.push("</ul>")
        inList = false
      }
      out.push(`<h1 style='margin:0 0 12px;font-size:20px'>${formatInline(line.slice(2))}</h1>`)
    } else if (/^\s*[-*]\s+/.test(line)) {
      if (!inList) {
        out.push("<ul style='margin:6px 0 12px;padding-left:20px'>")
        inList = true
      }
      const itemText = line.replace(/^\s*[-*]\s+/, "")
      out.push(`<li style='margin:4px 0;line-height:1.5'>${formatInline(itemText)}</li>`)
    } else {
      if (inList) {
        out.push("</ul>")
        inList = false
      }
      out.push(`<p style='margin:6px 0;line-height:1.6'>${formatInline(line)}</p>`)
    }
  }
  if (inList) out.push("</ul>")

  return (
    "<div style='font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;" +
    "max-width:680px;margin:0 auto;color:#111827;font-size:14px'>" +
    out.join("\n") +
    "</div>"
  )
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim()
}

export function encodeHeaderUtf8(value: string): string {
  const clean = sanitizeHeaderValue(value)
  if (/^[\x20-\x7E]*$/.test(clean)) return clean
  return `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`
}

/** Build an RFC 2822 multipart/alternative MIME message encoded as base64url for Gmail API. */
export function buildRawMimeMessage(params: {
  from: string
  to: string
  subject: string
  markdown: string
}): string {
  const boundary = `rookie_${randomBytes(12).toString("hex")}`
  const html = markdownToEmailHtml(params.markdown)
  const plainB64 = Buffer.from(params.markdown, "utf8").toString("base64")
  const htmlB64 = Buffer.from(html, "utf8").toString("base64")

  const mime = [
    `From: ${sanitizeHeaderValue(params.from)}`,
    `To: ${sanitizeHeaderValue(params.to)}`,
    `Subject: ${encodeHeaderUtf8(params.subject)}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    plainB64,
    "",
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    htmlB64,
    "",
    `--${boundary}--`,
    "",
  ].join("\r\n")

  return base64url(Buffer.from(mime, "utf8"))
}

function renderCallbackHtml(ok: boolean, title: string, detail: string): string {
  const accent = ok ? "#111827" : "#b91c1c"
  const badge = ok ? "Connected" : "Connection Failed"
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Rookie · Gmail</title>
  <style>
    body{margin:0;min-height:100vh;display:grid;place-items:center;background:#fafafa;color:#111827;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;padding:24px}
    .card{max-width:400px;width:100%;background:#fff;border:1px solid #e5e7eb;border-radius:16px;padding:28px;text-align:center;box-shadow:0 8px 30px rgba(0,0,0,.04)}
    .pill{display:inline-block;padding:4px 10px;border-radius:999px;font-size:12px;font-weight:600;color:#fff;background:${accent};margin-bottom:14px}
    h1{margin:0 0 8px;font-size:18px;font-weight:600}
    p{margin:0;font-size:13px;line-height:1.6;color:#4b5563}
  </style>
</head>
<body>
  <div class="card">
    <div class="pill">${escapeHtml(badge)}</div>
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(detail)}</p>
  </div>
</body>
</html>`
}

/**
 * Rookie Desktop Native Gmail OAuth Connector.
 *
 * - Runs RFC 8252 loopback OAuth (`127.0.0.1:<ephemeral-port>`) + PKCE S256 in the system browser.
 * - Supports both Rookie's backend OAuth broker (zero user GCP setup) and custom Google Desktop
 *   OAuth Client IDs (100% direct local-to-Google OAuth with zero backend involvement).
 * - Encrypts access/refresh tokens in OS Keychain via Electron `safeStorage`; tokens never leave
 *   the main process.
 * - Sends emails and creates Gmail drafts directly via `gmail.googleapis.com`.
 */
export class GmailService {
  private readonly configPath: string
  private readonly secretsPath: string
  private readonly apiOrigin: string
  private readonly cipher: SecretCipher
  private readonly openExternal: (url: string) => Promise<void> | void
  private readonly onFocusWindow?: () => void
  private readonly onChanged?: (status: GmailStatus) => void
  private readonly fetchImpl: typeof fetch
  private readonly now: () => number
  private readonly envClientId: string | null
  private readonly envClientSecret: string | null
  private authToken: string | null = null
  private activeServer: Server | null = null
  private activeReject: ((err: Error) => void) | null = null

  constructor(options: GmailServiceOptions) {
    this.configPath = join(options.dataDir, "gmail-config.json")
    this.secretsPath = join(options.dataDir, "gmail-secrets.json")
    this.apiOrigin = options.apiOrigin.replace(/\/+$/, "")
    this.cipher = options.cipher
    this.openExternal = options.openExternal
    this.onFocusWindow = options.onFocusWindow
    this.onChanged = options.onChanged
    this.fetchImpl = options.fetchImpl ?? fetch
    this.now = options.now ?? (() => Date.now())
    this.envClientId = options.envClientId?.trim() || null
    this.envClientSecret = options.envClientSecret?.trim() || null
  }

  syncAuth(token: string | null): void {
    this.authToken = token
  }

  private loadConfig(): StoredGmailConfig {
    return readJson<StoredGmailConfig>(this.configPath, {})
  }

  private saveConfig(cfg: StoredGmailConfig): void {
    writePrivateJson(this.configPath, cfg)
  }

  private loadSecrets(): StoredGmailSecrets {
    return readJson<StoredGmailSecrets>(this.secretsPath, {})
  }

  private saveSecrets(secrets: StoredGmailSecrets): void {
    writePrivateJson(this.secretsPath, secrets)
  }

  private requireCipher(): void {
    if (!this.cipher.isAvailable()) {
      throw new Error("OS Keychain encryption is unavailable on this machine.")
    }
  }

  private readTokenBundle(): DecryptedTokenBundle | null {
    const enc = this.loadSecrets().tokenBundle
    if (!enc || !this.cipher.isAvailable()) return null
    try {
      const raw = JSON.parse(this.cipher.decrypt(enc)) as DecryptedTokenBundle
      if (!raw || typeof raw.accessToken !== "string" || !raw.accessToken) return null
      return raw
    } catch {
      return null
    }
  }

  private writeTokenBundle(bundle: DecryptedTokenBundle | null): void {
    const secrets = this.loadSecrets()
    if (!bundle) {
      delete secrets.tokenBundle
    } else {
      this.requireCipher()
      secrets.tokenBundle = this.cipher.encrypt(JSON.stringify(bundle))
    }
    this.saveSecrets(secrets)
  }

  private resolveCustomClient(): { clientId: string; clientSecret: string | null } | null {
    const cfg = this.loadConfig()
    const clientId = cfg.customClientId?.trim() || this.envClientId
    if (!clientId) return null
    const secrets = this.loadSecrets()
    let clientSecret = this.envClientSecret
    if (secrets.customClientSecret && this.cipher.isAvailable()) {
      try {
        clientSecret = this.cipher.decrypt(secrets.customClientSecret)
      } catch {
        // Ignore undecryptable secret
      }
    }
    return { clientId, clientSecret }
  }

  getStatus(): GmailStatus {
    const cfg = this.loadConfig()
    const bundle = this.readTokenBundle()
    const custom = this.resolveCustomClient()
    const connected = Boolean(bundle && cfg.email)
    return {
      connected,
      email: connected ? (cfg.email ?? null) : null,
      name: connected ? (cfg.name ?? null) : null,
      mode: connected ? (bundle?.mode ?? cfg.mode ?? null) : null,
      connectedAt: connected ? (cfg.connectedAt ?? null) : null,
      hasCustomClient: Boolean(custom),
      customClientId: custom?.clientId ?? null,
      lastError: cfg.lastError ?? null,
    }
  }

  saveCustomClient(input: SaveCustomGmailClientInput): GmailStatus {
    const cfg = this.loadConfig()
    const secrets = this.loadSecrets()
    const cleanId = input.clientId?.trim() || null
    if (!cleanId) {
      delete cfg.customClientId
      delete secrets.customClientSecret
    } else {
      cfg.customClientId = cleanId
      if (input.clientSecret !== undefined) {
        const cleanSecret = input.clientSecret?.trim() || null
        if (!cleanSecret) {
          delete secrets.customClientSecret
        } else {
          this.requireCipher()
          secrets.customClientSecret = this.cipher.encrypt(cleanSecret)
        }
      }
    }
    cfg.lastError = null
    this.saveConfig(cfg)
    this.saveSecrets(secrets)
    const status = this.getStatus()
    this.onChanged?.(status)
    return status
  }

  private cancelPendingConnect(reason = "Cancelled"): void {
    if (this.activeServer) {
      try {
        this.activeServer.close()
      } catch {
        // Ignore close errors
      }
      this.activeServer = null
    }
    if (this.activeReject) {
      const reject = this.activeReject
      this.activeReject = null
      reject(new Error(reason))
    }
  }

  /**
   * Starts RFC 8252 loopback OAuth in the system browser and resolves once Gmail is connected
   * (or rejects on cancellation/timeout/error).
   */
  async connect(): Promise<GmailStatus> {
    this.requireCipher()
    this.cancelPendingConnect("Superseded by a new Gmail connection attempt.")

    const { verifier, challenge } = createPkce()
    const state = base64url(randomBytes(24))
    const customClient = this.resolveCustomClient()
    const mode: GmailOAuthMode = customClient ? "custom" : "broker"

    return await new Promise<GmailStatus>((resolvePromise, rejectPromise) => {
      let settled = false
      const finish = (fn: () => void) => {
        if (settled) return
        settled = true
        clearTimeout(timeout)
        this.activeReject = null
        if (this.activeServer) {
          try {
            this.activeServer.close()
          } catch {
            // ignore
          }
          this.activeServer = null
        }
        fn()
      }

      this.activeReject = (err) => finish(() => rejectPromise(err))

      const timeout = setTimeout(() => {
        finish(() => rejectPromise(new Error("Gmail OAuth timed out after 10 minutes.")))
      }, CONNECT_TIMEOUT_MS)
      timeout.unref()

      const server = createServer((req: IncomingMessage, res: ServerResponse) => {
        void this.handleLoopbackRequest({
          req,
          res,
          expectedState: state,
          verifier,
          mode,
          customClient,
          port: (server.address() as AddressInfo).port,
        })
          .then((status) => {
            if (!status) return // Unrelated path (e.g. /favicon.ico)
            this.onFocusWindow?.()
            this.onChanged?.(status)
            finish(() => resolvePromise(status))
          })
          .catch((err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err)
            const cfg = this.loadConfig()
            cfg.lastError = msg
            this.saveConfig(cfg)
            this.onFocusWindow?.()
            this.onChanged?.(this.getStatus())
            finish(() => rejectPromise(err instanceof Error ? err : new Error(msg)))
          })
      })

      this.activeServer = server
      server.on("error", (err) => {
        finish(() => rejectPromise(err))
      })

      server.listen(0, "127.0.0.1", () => {
        const addr = server.address() as AddressInfo | null
        if (!addr || typeof addr === "string") {
          finish(() => rejectPromise(new Error("Failed to bind loopback OAuth callback server.")))
          return
        }
        const port = addr.port
        const authUrl =
          mode === "custom" && customClient
            ? this.buildDirectGoogleAuthUrl(customClient.clientId, port, challenge, state)
            : this.buildBrokerAuthUrl(port, challenge, state)

        Promise.resolve(this.openExternal(authUrl)).catch((err: unknown) => {
          finish(() => rejectPromise(err instanceof Error ? err : new Error(String(err))))
        })
      })
    })
  }

  private buildDirectGoogleAuthUrl(clientId: string, port: number, challenge: string, state: string): string {
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: `http://127.0.0.1:${port}/gmail/callback`,
      response_type: "code",
      scope: GMAIL_SCOPES,
      access_type: "offline",
      include_granted_scopes: "true",
      prompt: "consent select_account",
      code_challenge: challenge,
      code_challenge_method: "S256",
      state,
    })
    return `${GOOGLE_AUTH_URL}?${params.toString()}`
  }

  private buildBrokerAuthUrl(port: number, challenge: string, state: string): string {
    const params = new URLSearchParams({
      code_challenge: challenge,
      desktop_state: state,
      loopback_port: String(port),
    })
    return `${this.apiOrigin}/api/v1/auth/oauth/gmail/start?${params.toString()}`
  }

  private async handleLoopbackRequest(ctx: {
    req: IncomingMessage
    res: ServerResponse
    expectedState: string
    verifier: string
    mode: GmailOAuthMode
    customClient: { clientId: string; clientSecret: string | null } | null
    port: number
  }): Promise<GmailStatus | null> {
    const url = new URL(ctx.req.url ?? "/", `http://127.0.0.1:${ctx.port}`)
    if (url.pathname !== "/gmail/callback") {
      ctx.res.writeHead(404, { "Content-Type": "text/plain" })
      ctx.res.end("Not found")
      return null
    }

    const sendHtml = (statusCode: number, ok: boolean, title: string, detail: string) => {
      ctx.res.writeHead(statusCode, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" })
      ctx.res.end(renderCallbackHtml(ok, title, detail))
    }

    const returnedState = url.searchParams.get("state")
    const error = url.searchParams.get("error")
    const code = url.searchParams.get("code")

    if (returnedState !== ctx.expectedState) {
      sendHtml(400, false, "Invalid OAuth state", "Please start Gmail connection again from Rookie Desktop.")
      throw new Error("Invalid OAuth state returned from callback.")
    }

    if (error) {
      const msg = error === "cancelled" || error === "access_denied" ? "Gmail connection was cancelled." : `Google returned error: ${error}`
      sendHtml(200, false, "Gmail not connected", msg)
      throw new Error(msg)
    }

    if (!code) {
      sendHtml(400, false, "Missing authorization code", "Please try connecting Gmail again from Rookie Desktop.")
      throw new Error("Missing OAuth authorization code.")
    }

    let exchanged: {
      email: string
      name: string | null
      accessToken: string
      refreshToken: string | null
      expiresIn: number
      scopes: string[]
    }

    try {
      exchanged =
        ctx.mode === "custom" && ctx.customClient
          ? await this.exchangeDirectGoogleCode({
              code,
              verifier: ctx.verifier,
              redirectUri: `http://127.0.0.1:${ctx.port}/gmail/callback`,
              clientId: ctx.customClient.clientId,
              clientSecret: ctx.customClient.clientSecret,
            })
          : await this.exchangeBrokerCode(code, ctx.verifier)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      sendHtml(502, false, "Could not complete Gmail connection", msg)
      throw err
    }

    const existingBundle = this.readTokenBundle()
    const refreshToken = exchanged.refreshToken || existingBundle?.refreshToken || null
    this.writeTokenBundle({
      accessToken: exchanged.accessToken,
      refreshToken,
      expiresAt: this.now() + Math.max(60, exchanged.expiresIn) * 1000,
      scopes: exchanged.scopes,
      mode: ctx.mode,
    })

    const cfg = this.loadConfig()
    cfg.email = exchanged.email
    cfg.name = exchanged.name
    cfg.mode = ctx.mode
    cfg.connectedAt = new Date(this.now()).toISOString()
    cfg.lastError = null
    this.saveConfig(cfg)

    sendHtml(
      200,
      true,
      `Connected ${exchanged.email}`,
      "Your Gmail OAuth token is saved securely in your OS Keychain. You can close this tab and return to Rookie.",
    )
    return this.getStatus()
  }

  private async exchangeDirectGoogleCode(params: {
    code: string
    verifier: string
    redirectUri: string
    clientId: string
    clientSecret: string | null
  }): Promise<{
    email: string
    name: string | null
    accessToken: string
    refreshToken: string | null
    expiresIn: number
    scopes: string[]
  }> {
    const form = new URLSearchParams({
      code: params.code,
      client_id: params.clientId,
      redirect_uri: params.redirectUri,
      code_verifier: params.verifier,
      grant_type: "authorization_code",
    })
    if (params.clientSecret) form.set("client_secret", params.clientSecret)

    const tokenRes = await this.fetchImpl(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    })
    if (!tokenRes.ok) {
      const txt = await tokenRes.text().catch(() => "")
      throw new Error(`Google token exchange failed (${tokenRes.status}): ${txt.slice(0, 180)}`)
    }
    const tokenJson = (await tokenRes.json()) as {
      access_token?: string
      refresh_token?: string
      expires_in?: number
      scope?: string
    }
    const accessToken = tokenJson.access_token?.trim()
    if (!accessToken) throw new Error("Google did not return an access token.")

    const infoRes = await this.fetchImpl(GOOGLE_USERINFO_URL, {
      headers: { Authorization: `Bearer ${accessToken}` },
    })
    if (!infoRes.ok) throw new Error(`Failed to fetch Google profile (${infoRes.status})`)
    const info = (await infoRes.json()) as { email?: string; email_verified?: boolean; name?: string }
    const email = info.email?.trim().toLowerCase()
    if (!email || info.email_verified === false) {
      throw new Error("Connected Google account does not have a verified email.")
    }

    return {
      email,
      name: info.name?.trim() || null,
      accessToken,
      refreshToken: tokenJson.refresh_token?.trim() || null,
      expiresIn: typeof tokenJson.expires_in === "number" ? tokenJson.expires_in : 3600,
      scopes: typeof tokenJson.scope === "string" ? tokenJson.scope.split(/\s+/).filter(Boolean) : [],
    }
  }

  private async exchangeBrokerCode(
    code: string,
    verifier: string,
  ): Promise<{
    email: string
    name: string | null
    accessToken: string
    refreshToken: string | null
    expiresIn: number
    scopes: string[]
  }> {
    const res = await this.fetchImpl(`${this.apiOrigin}/api/v1/auth/oauth/gmail/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, code_verifier: verifier }),
    })
    if (!res.ok) {
      const txt = await res.text().catch(() => "")
      throw new Error(`Gmail exchange failed (${res.status}): ${txt.slice(0, 180)}`)
    }
    const data = (await res.json()) as {
      email: string
      name?: string | null
      access_token: string
      refresh_token?: string | null
      expires_in?: number
      scopes?: string[]
    }
    if (!data.email || !data.access_token) throw new Error("Invalid Gmail token payload from broker.")
    return {
      email: data.email.trim().toLowerCase(),
      name: data.name?.trim() || null,
      accessToken: data.access_token,
      refreshToken: data.refresh_token?.trim() || null,
      expiresIn: typeof data.expires_in === "number" ? data.expires_in : 3600,
      scopes: Array.isArray(data.scopes) ? data.scopes : [],
    }
  }

  private async refreshAccessToken(bundle: DecryptedTokenBundle): Promise<string> {
    if (!bundle.refreshToken) {
      throw new Error("Gmail access token expired and no refresh token is stored. Please reconnect Gmail.")
    }

    let nextToken: string
    let expiresIn = 3600
    let scopes = bundle.scopes

    if (bundle.mode === "custom") {
      const custom = this.resolveCustomClient()
      if (!custom) throw new Error("Custom Google Desktop Client ID is missing. Please reconnect Gmail.")
      const form = new URLSearchParams({
        client_id: custom.clientId,
        refresh_token: bundle.refreshToken,
        grant_type: "refresh_token",
      })
      if (custom.clientSecret) form.set("client_secret", custom.clientSecret)
      const res = await this.fetchImpl(GOOGLE_TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString(),
      })
      if (!res.ok) {
        throw new Error(`Gmail token refresh failed (${res.status}). Please reconnect Gmail.`)
      }
      const data = (await res.json()) as { access_token?: string; expires_in?: number; scope?: string }
      if (!data.access_token) throw new Error("Google refresh response missing access_token.")
      nextToken = data.access_token
      if (typeof data.expires_in === "number") expiresIn = data.expires_in
      if (typeof data.scope === "string" && data.scope.trim()) scopes = data.scope.split(/\s+/).filter(Boolean)
    } else {
      if (!this.authToken) {
        throw new Error("Sign in to Rookie to refresh your Gmail token, or configure a custom Desktop OAuth Client.")
      }
      const res = await this.fetchImpl(`${this.apiOrigin}/api/v1/auth/oauth/gmail/refresh`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.authToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ refresh_token: bundle.refreshToken }),
      })
      if (!res.ok) {
        throw new Error(`Gmail token refresh failed (${res.status}). Please reconnect Gmail.`)
      }
      const data = (await res.json()) as { access_token?: string; expires_in?: number; scopes?: string[] }
      if (!data.access_token) throw new Error("Gmail refresh response missing access_token.")
      nextToken = data.access_token
      if (typeof data.expires_in === "number") expiresIn = data.expires_in
      if (Array.isArray(data.scopes) && data.scopes.length > 0) scopes = data.scopes
    }

    this.writeTokenBundle({
      ...bundle,
      accessToken: nextToken,
      expiresAt: this.now() + Math.max(60, expiresIn) * 1000,
      scopes,
    })
    return nextToken
  }

  private async getValidAccessToken(forceRefresh = false): Promise<{ token: string; email: string }> {
    const cfg = this.loadConfig()
    const bundle = this.readTokenBundle()
    if (!bundle || !cfg.email) {
      throw new Error("Gmail is not connected. Connect Gmail in Settings or Automations first.")
    }
    if (!forceRefresh && bundle.expiresAt - this.now() > REFRESH_SKEW_MS) {
      return { token: bundle.accessToken, email: cfg.email }
    }
    const token = await this.refreshAccessToken(bundle)
    return { token, email: cfg.email }
  }

  private async postGmail(
    mode: "send" | "draft",
    input: GmailSendInput,
  ): Promise<GmailSendResult> {
    const subject = sanitizeHeaderValue(input.subject)
    if (!subject) throw new Error("Email subject is required.")
    if (!input.markdown.trim()) throw new Error("Email body is required.")

    const auth = await this.getValidAccessToken(false)
    const recipient = (input.to?.trim() || auth.email).trim()
    if (!EMAIL_RE.test(recipient)) {
      throw new Error(`Invalid recipient email address: ${recipient}`)
    }

    const raw = buildRawMimeMessage({
      from: auth.email,
      to: recipient,
      subject,
      markdown: input.markdown,
    })
    const url = mode === "draft" ? GMAIL_DRAFTS_URL : GMAIL_SEND_URL
    const body = mode === "draft" ? JSON.stringify({ message: { raw } }) : JSON.stringify({ raw })

    const attempt = async (accessToken: string) =>
      this.fetchImpl(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body,
      })

    let res = await attempt(auth.token)
    if (res.status === 401) {
      const refreshed = await this.getValidAccessToken(true)
      res = await attempt(refreshed.token)
    }

    if (!res.ok) {
      const detail = await res.text().catch(() => "")
      throw new Error(`Gmail API error (${res.status}): ${detail.slice(0, 220)}`)
    }

    const json = (await res.json()) as {
      id?: string
      threadId?: string
      message?: { id?: string; threadId?: string }
    }
    const id = json.id || json.message?.id || ""
    const threadId = json.threadId || json.message?.threadId
    return { id, threadId, to: recipient, mode }
  }

  async sendEmail(input: GmailSendInput): Promise<GmailSendResult> {
    return this.postGmail("send", input)
  }

  async createDraft(input: GmailSendInput): Promise<GmailSendResult> {
    return this.postGmail("draft", input)
  }

  async sendTestEmail(): Promise<GmailSendResult> {
    const status = this.getStatus()
    if (!status.connected || !status.email) {
      throw new Error("Gmail is not connected.")
    }
    return this.sendEmail({
      to: status.email,
      subject: "[Rookie Desktop] Gmail 连接测试成功",
      markdown: [
        "# Rookie Desktop · Gmail 连接已就绪",
        "",
        `此测试邮件由 **Rookie Desktop** 直接通过你的 Gmail OAuth 账号（\`${status.email}\`）发出。`,
        "",
        "- 凭据存储在系统 Keychain 中，未上传至第三方邮件代发服务。",
        "- 你的定时日报与自动化任务现在可以直接通过 Gmail 发送或保存为草稿。",
      ].join("\n"),
    })
  }

  async disconnect(): Promise<GmailStatus> {
    this.cancelPendingConnect("Disconnected")
    const bundle = this.readTokenBundle()
    const tokenToRevoke = bundle?.refreshToken || bundle?.accessToken
    if (tokenToRevoke) {
      try {
        await this.fetchImpl(GOOGLE_REVOKE_URL, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token: tokenToRevoke }).toString(),
        })
      } catch {
        // Best-effort remote revocation; always clear local Keychain state.
      }
    }
    this.writeTokenBundle(null)
    const cfg = this.loadConfig()
    delete cfg.email
    delete cfg.name
    delete cfg.mode
    delete cfg.connectedAt
    cfg.lastError = null
    this.saveConfig(cfg)
    const status = this.getStatus()
    this.onChanged?.(status)
    return status
  }

  dispose(): void {
    this.cancelPendingConnect("Application shutting down")
  }
}
