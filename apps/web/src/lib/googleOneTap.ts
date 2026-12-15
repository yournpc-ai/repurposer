import { apiGet } from "@/lib/api"

export interface OAuthProviders {
  google: boolean
  github: boolean
  googleClientId: string | null
}

export interface GoogleCredentialResponse {
  credential?: string
  select_by?: string
}

export interface GoogleAccountsId {
  initialize: (config: {
    client_id: string
    callback: (response: GoogleCredentialResponse) => void
    auto_select?: boolean
    cancel_on_tap_outside?: boolean
    context?: "signin" | "signup" | "use"
    use_fedcm_for_prompt?: boolean
    itp_support?: boolean
  }) => void
  prompt: () => void
  cancel: () => void
  disableAutoSelect: () => void
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: GoogleAccountsId
      }
    }
  }
}

const GSI_SCRIPT_SRC = "https://accounts.google.com/gsi/client"
const ONE_TAP_SUPPRESSED_KEY = "repurposer-one-tap-suppressed"
export const ONE_TAP_DELAY_MS = 1200

const DEFAULT_PROVIDERS: OAuthProviders = {
  google: false,
  github: false,
  googleClientId: null,
}

let cachedProviders: OAuthProviders | null = null
let providersPromise: Promise<OAuthProviders> | null = null
let scriptPromise: Promise<GoogleAccountsId | null> | null = null

export function getCachedOAuthProviders(): OAuthProviders | null {
  return cachedProviders
}

export function resetGoogleOneTapStateForTest(): void {
  cachedProviders = null
  providersPromise = null
  scriptPromise = null
}

export async function fetchOAuthProviders(): Promise<OAuthProviders> {
  if (cachedProviders) return cachedProviders
  if (providersPromise) return providersPromise

  providersPromise = (async () => {
    try {
      const res = await apiGet("/api/v1/auth/providers", { toast: false })
      if (!res.ok) return DEFAULT_PROVIDERS
      const data = (await res.json()) as {
        google?: unknown
        github?: unknown
        google_client_id?: unknown
      }
      const google = Boolean(data.google)
      const googleClientId =
        google && typeof data.google_client_id === "string" && data.google_client_id.trim()
          ? data.google_client_id.trim()
          : null
      const resolved: OAuthProviders = {
        google,
        github: Boolean(data.github),
        googleClientId,
      }
      cachedProviders = resolved
      return resolved
    } catch {
      return DEFAULT_PROVIDERS
    } finally {
      providersPromise = null
    }
  })()

  return providersPromise
}

export function shouldShowGoogleOneTap(pathname: string): boolean {
  return pathname === "/" || /^\/s\/[^/]+\/?$/.test(pathname)
}

export function isGoogleOneTapSuppressed(): boolean {
  if (typeof window === "undefined") return true
  try {
    return window.sessionStorage.getItem(ONE_TAP_SUPPRESSED_KEY) === "1"
  } catch {
    return false
  }
}

export function clearGoogleOneTapSuppression(): void {
  if (typeof window === "undefined") return
  try {
    window.sessionStorage.removeItem(ONE_TAP_SUPPRESSED_KEY)
  } catch {
    // ignore storage restrictions
  }
}

export function disableGoogleAutoSelect(): void {
  if (typeof window === "undefined") return
  try {
    window.sessionStorage.setItem(ONE_TAP_SUPPRESSED_KEY, "1")
  } catch {
    // ignore storage restrictions
  }
  try {
    window.google?.accounts?.id?.disableAutoSelect?.()
    window.google?.accounts?.id?.cancel?.()
  } catch {
    // ignore third-party SDK errors
  }
}

export function cancelGoogleOneTap(): void {
  if (typeof window === "undefined") return
  try {
    window.google?.accounts?.id?.cancel?.()
  } catch {
    // ignore third-party SDK errors
  }
}

export function loadGoogleIdentityScript(timeoutMs = 8000): Promise<GoogleAccountsId | null> {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return Promise.resolve(null)
  }
  const existing = window.google?.accounts?.id
  if (existing) return Promise.resolve(existing)
  if (scriptPromise) return scriptPromise

  scriptPromise = new Promise<GoogleAccountsId | null>((resolve) => {
    let settled = false
    const finish = (api: GoogleAccountsId | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (!api) scriptPromise = null
      resolve(api)
    }

    const timer = window.setTimeout(() => finish(null), timeoutMs)

    let script = document.querySelector<HTMLScriptElement>(`script[src="${GSI_SCRIPT_SRC}"]`)
    if (!script) {
      script = document.createElement("script")
      script.src = GSI_SCRIPT_SRC
      script.async = true
      script.defer = true
      document.head.appendChild(script)
    }

    script.addEventListener("load", () => finish(window.google?.accounts?.id ?? null), {
      once: true,
    })
    script.addEventListener("error", () => finish(null), { once: true })
  })

  return scriptPromise
}
