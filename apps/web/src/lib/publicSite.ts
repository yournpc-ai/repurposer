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
