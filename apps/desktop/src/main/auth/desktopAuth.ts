import { createHash, randomBytes } from "node:crypto"

// Desktop sign-in through the system browser (RFC 8252) with PKCE (RFC 7636, S256).
// The verifier never leaves this process; the browser only ever sees the challenge.

export type OAuthProvider = "google" | "github"
export const AUTH_PROTOCOL = "rookie"
const CALLBACK_HOST = "auth"
const CALLBACK_PATH = "/callback"
const PENDING_TTL_MS = 10 * 60 * 1000
const MAX_PENDING = 5

export interface AuthSession {
  token: string
  user: { id: string; email: string; name: string | null }
}

export type CallbackOutcome =
  | { ok: true; session: AuthSession }
  | { ok: false; reason: string; matched: boolean }

interface Pending {
  verifier: string
  provider: OAuthProvider
  createdAt: number
}

const base64url = (buf: Buffer) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")

export function createPkce(): { verifier: string; challenge: string } {
  const verifier = base64url(randomBytes(32))
  return { verifier, challenge: base64url(createHash("sha256").update(verifier).digest()) }
}

/** Parses rookie://auth/callback?code&state | ?error. Anything else is not ours. */
export function parseCallback(raw: string): { code?: string; state?: string; error?: string } | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== `${AUTH_PROTOCOL}:` || url.host !== CALLBACK_HOST || url.pathname !== CALLBACK_PATH) return null
  const pick = (k: string) => url.searchParams.get(k)?.slice(0, 4096) || undefined
  return { code: pick("code"), state: pick("state"), error: pick("error") }
}

function isSession(value: unknown): value is AuthSession {
  const v = value as AuthSession | null
  return Boolean(v && typeof v.token === "string" && v.token && v.user && typeof v.user.id === "string" && typeof v.user.email === "string")
}

export interface DesktopAuthOptions {
  apiOrigin: string
  openExternal: (url: string) => Promise<void> | void
  fetchImpl?: typeof fetch
  now?: () => number
}

export class DesktopAuth {
  private readonly pending = new Map<string, Pending>()

  constructor(private readonly options: DesktopAuthOptions) {}

  private now(): number {
    return this.options.now?.() ?? Date.now()
  }

  private prune(): void {
    const cutoff = this.now() - PENDING_TTL_MS
    for (const [state, p] of this.pending) if (p.createdAt < cutoff) this.pending.delete(state)
    while (this.pending.size >= MAX_PENDING) this.pending.delete(this.pending.keys().next().value!)
  }

  /** Opens the provider's sign-in in the system browser and returns the URL used. */
  async start(provider: OAuthProvider): Promise<string> {
    this.prune()
    const { verifier, challenge } = createPkce()
    const state = base64url(randomBytes(24))
    this.pending.set(state, { verifier, provider, createdAt: this.now() })
    const query = new URLSearchParams({ client: "desktop", code_challenge: challenge, desktop_state: state, next: "/home" })
    const url = `${this.options.apiOrigin}/api/v1/auth/oauth/${provider}/start?${query}`
    await this.options.openExternal(url)
    return url
  }

  get hasPending(): boolean {
    this.prune()
    return this.pending.size > 0
  }

  /** Completes a rookie:// callback. Unknown or replayed states are rejected without a request. */
  async handleCallback(raw: string): Promise<CallbackOutcome> {
    const params = parseCallback(raw)
    if (!params) return { ok: false, reason: "not_a_callback", matched: false }
    this.prune()
    if (params.error) {
      // The browser page cannot carry our state on provider errors; settle every pending login.
      const matched = this.pending.size > 0
      this.pending.clear()
      return { ok: false, reason: params.error === "cancelled" ? "cancelled" : "oauth_failed", matched }
    }
    const entry = params.state ? this.pending.get(params.state) : undefined
    if (!entry || !params.code) return { ok: false, reason: "unknown_state", matched: false }
    this.pending.delete(params.state!)

    try {
      const res = await (this.options.fetchImpl ?? fetch)(`${this.options.apiOrigin}/api/v1/auth/oauth/exchange`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: params.code, code_verifier: entry.verifier }),
      })
      if (!res.ok) return { ok: false, reason: "exchange_failed", matched: true }
      const body = (await res.json()) as unknown
      if (!isSession(body)) return { ok: false, reason: "exchange_failed", matched: true }
      return { ok: true, session: { token: body.token, user: { id: body.user.id, email: body.user.email, name: body.user.name ?? null } } }
    } catch {
      return { ok: false, reason: "network", matched: true }
    }
  }
}
