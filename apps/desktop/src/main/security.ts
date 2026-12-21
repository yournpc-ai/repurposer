// Pure trust checks. No Electron imports so they stay unit-testable.

export const PRODUCTION_ORIGIN = "https://rookie.neuronworks.co.uk"
export const DEV_ORIGIN = "http://localhost:3000"
export const DEV_API_ORIGIN = "http://localhost:8000"

export interface ShellConfig {
  /** Page the window loads first. */
  startUrl: string
  /** Origins allowed to host the shell and call window.rookieDesktop. */
  trustedOrigins: readonly string[]
  /** Rookie API origin used by the main process (desktop sign-in exchange). */
  apiOrigin: string
}

function originOf(raw: string): string | null {
  try {
    const url = new URL(raw)
    if (url.protocol !== "https:" && url.protocol !== "http:") return null
    if (url.username || url.password) return null
    return url.origin
  } catch {
    return null
  }
}

function isLoopback(origin: string): boolean {
  const { hostname } = new URL(origin)
  return hostname === "localhost" || hostname === "127.0.0.1"
}

/**
 * Resolve the shell target from the environment.
 * `ROOKIE_DESKTOP_URL` overrides the start page and `ROOKIE_DESKTOP_API_URL` the API origin.
 * Plain HTTP is accepted only on loopback. Deployed sites serve the API on the same origin;
 * the local web dev server talks to the API on :8000.
 */
export function resolveShellConfig(env: Record<string, string | undefined>, packaged: boolean): ShellConfig {
  const usable = (raw: string | undefined) => {
    const origin = raw?.trim() ? originOf(raw.trim()) : null
    return origin && (origin.startsWith("https:") || isLoopback(origin)) ? origin : null
  }
  const fallback = packaged ? PRODUCTION_ORIGIN : DEV_ORIGIN
  const requested = env.ROOKIE_DESKTOP_URL?.trim()
  const startOrigin = usable(requested) ?? fallback
  const startUrl = usable(requested) && requested ? requested : `${startOrigin}/home`
  const trusted = new Set([startOrigin])
  if (!packaged) trusted.add(DEV_ORIGIN)
  const apiOrigin = usable(env.ROOKIE_DESKTOP_API_URL) ?? (isLoopback(startOrigin) ? DEV_API_ORIGIN : startOrigin)
  return { startUrl, trustedOrigins: [...trusted], apiOrigin }
}

export function isTrustedUrl(raw: string | undefined | null, config: ShellConfig): boolean {
  if (!raw) return false
  const origin = originOf(raw)
  return origin !== null && config.trustedOrigins.includes(origin)
}

/** Links that may leave the app for the system browser. */
export function isExternalWebUrl(raw: string): boolean {
  const origin = originOf(raw)
  return origin !== null && origin.startsWith("https:")
}
