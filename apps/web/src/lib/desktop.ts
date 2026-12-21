import type { AuthUser } from "@/lib/auth"

/**
 * Rookie Desktop bridge, exposed by apps/desktop's preload as `window.rookieDesktop`.
 * Present only inside the desktop app on the trusted Rookie origin; always undefined in browsers.
 * Mirrors apps/desktop/src/shared/protocol.ts (the source of truth).
 */
export type DesktopOAuthProvider = "google" | "github"

export interface DesktopAuthSession {
  token: string
  user: AuthUser
}

export interface RookieDesktopBridge {
  readonly env: { isDesktop: true; appVersion: string; platform: "darwin" | "win32" | "linux" }
  readonly auth?: {
    /** Opens the system browser for OAuth; the result arrives through `onSession`. */
    startBrowserLogin(provider: DesktopOAuthProvider): Promise<void>
    onSession(listener: (session: DesktopAuthSession) => void): () => void
    onError(listener: (reason: string) => void): () => void
  }
}

declare global {
  interface Window {
    rookieDesktop?: RookieDesktopBridge
  }
}

export function desktopBridge(): RookieDesktopBridge | null {
  return typeof window === "undefined" ? null : (window.rookieDesktop ?? null)
}

export const DESKTOP_AUTH_CALLBACK = "rookie://auth/callback"

/** Builds the deep link handed back to the desktop app; only known params are forwarded. */
export function desktopCallbackUrl(search: string): string {
  const source = new URLSearchParams(search)
  const forward = new URLSearchParams()
  for (const key of ["code", "state", "error"]) {
    const value = source.get(key)
    if (value) forward.set(key, value)
  }
  return `${DESKTOP_AUTH_CALLBACK}?${forward.toString()}`
}
