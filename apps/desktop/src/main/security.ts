// Pure trust checks. No Electron imports so they stay unit-testable.

export const PRODUCTION_ORIGIN = "https://rookie.neuronworks.co.uk"
export const DEV_ORIGIN = "http://localhost:3000"

export interface ShellConfig {
  /** Page the window loads first. */
  startUrl: string
  /** Origins allowed to host the shell and call window.rookieDesktop. */
  trustedOrigins: readonly string[]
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
 * `ROOKIE_DESKTOP_URL` overrides the start page. Plain HTTP is accepted only on loopback.
 */
export function resolveShellConfig(env: Record<string, string | undefined>, packaged: boolean): ShellConfig {
  const fallback = packaged ? PRODUCTION_ORIGIN : DEV_ORIGIN
  const requested = env.ROOKIE_DESKTOP_URL?.trim()
  const origin = requested ? originOf(requested) : null
  const usable = origin && (origin.startsWith("https:") || isLoopback(origin)) ? origin : null
  const startOrigin = usable ?? fallback
  const startUrl = usable && requested ? requested : `${startOrigin}/home`
  const trusted = new Set([startOrigin])
  if (!packaged) trusted.add(DEV_ORIGIN)
  return { startUrl, trustedOrigins: [...trusted] }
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
