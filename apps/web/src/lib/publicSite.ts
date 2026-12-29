export const ROOKIE_ORIGIN = "https://rookie.neuronworks.co.uk"

export function siteOrigin(value?: string): string {
  const raw = value?.trim()
  if (!raw) return ROOKIE_ORIGIN
  try {
    const url = new URL(raw.includes("://") ? raw : `https://${raw}`)
    if (url.username || url.password) return ROOKIE_ORIGIN
    if (url.protocol === "https:") return url.origin
    if (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)) return url.origin
  } catch {
    // A malformed deployment setting must never generate relative canonical URLs.
  }
  return ROOKIE_ORIGIN
}

export const SITE_URL = siteOrigin(import.meta.env.VITE_PUBLIC_DOMAIN)

/**
 * Public routes that must remain readable without authentication (for visitors
 * and JS-rendering search crawlers alike). Keep aligned with buildSitemapXml().
 */
export function isPublicPathname(pathname: string): boolean {
  return (
    pathname === "/" ||
    /^\/(engine|studio|desktop|mcp|gallery|terms|privacy)\/?$/.test(pathname) ||
    /^\/compare\/[^/]+\/?$/.test(pathname) ||
    /^\/use-cases\/[^/]+\/?$/.test(pathname) ||
    /^\/s\/[^/]+\/?$/.test(pathname) ||
    /^\/v\/[^/]+\/?$/.test(pathname) ||
    /^\/desktop\/auth-complete\/?$/.test(pathname)
  )
}
