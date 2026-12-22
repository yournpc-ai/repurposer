export type CommunityPlatform = "youtube" | "x"
export type PlatformAccessMode = "extension" | "builtin" | "public" | "none"

export interface PlatformSessionStatus {
  signedIn: boolean
  mode: PlatformAccessMode
  checkedAt: string
}

export interface CommunityBrowserStatus {
  extensionConnected: boolean
  extensionPath: string
  youtube: PlatformSessionStatus
  x: PlatformSessionStatus
  platforms?: Record<string, PlatformSessionStatus>
}

export interface BrowserScoutItem {
  platform: CommunityPlatform
  title: string
  author: string
  url: string
  snippet: string
  publishedText?: string
  metricsText?: string
}

export interface BrowserScoutResult {
  platform: CommunityPlatform
  query: string
  needsLogin: boolean
  items: BrowserScoutItem[]
  via?: "extension" | "public_http" | "builtin"
  error?: string
}

export interface OpenReplyInput {
  platform: CommunityPlatform
  url: string
  commentDraft: string
}

export interface OpenReplyResult {
  opened: true
  copiedToClipboard: boolean
  via: "extension" | "builtin" | "external"
}

export interface ExtensionInstallResult {
  mode: "store" | "guided"
  target: string
  path: string
  copiedUrl: boolean
}

export const COMMUNITY_PARTITION = "persist:rookie-community"

const YOUTUBE_LOGIN_COOKIES = new Set(["SID", "SAPISID", "__Secure-3PSID", "LOGIN_INFO"])
const X_LOGIN_COOKIES = new Set(["auth_token", "twid"])

export function hasPlatformLoginCookie(
  platform: CommunityPlatform,
  cookies: readonly { name: string; value: string }[],
): boolean {
  const wanted = platform === "youtube" ? YOUTUBE_LOGIN_COOKIES : X_LOGIN_COOKIES
  return cookies.some((c) => wanted.has(c.name) && Boolean(c.value && c.value.trim().length > 4))
}

export function buildPlatformSearchUrl(platform: CommunityPlatform, query: string): string {
  const q = query.trim() || (platform === "youtube" ? "AI video editing tools" : "AI video editor")
  if (platform === "youtube") {
    const params = new URLSearchParams({ search_query: q, sp: "CAI%3D" })
    return `https://www.youtube.com/results?${params.toString()}`
  }
  const params = new URLSearchParams({ q, src: "typed_query", f: "live" })
  return `https://x.com/search?${params.toString()}`
}

export function isAllowedCommunityUrl(raw: string): boolean {
  try {
    const u = new URL(raw)
    if (u.protocol !== "https:") return false
    const h = u.hostname.toLowerCase()
    return (
      h === "youtube.com" ||
      h.endsWith(".youtube.com") ||
      h === "youtu.be" ||
      h === "x.com" ||
      h.endsWith(".x.com") ||
      h === "twitter.com" ||
      h.endsWith(".twitter.com")
    )
  } catch {
    return false
  }
}

function readYtText(node: unknown): string {
  if (!node || typeof node !== "object") return ""
  const obj = node as { simpleText?: unknown; runs?: Array<{ text?: unknown }> }
  if (typeof obj.simpleText === "string") return obj.simpleText.trim()
  if (Array.isArray(obj.runs)) {
    return obj.runs
      .map((r) => (typeof r?.text === "string" ? r.text : ""))
      .join("")
      .trim()
  }
  return ""
}

/**
 * Pure parser for public YouTube search HTML (`ytInitialData`).
 * Lets Rookie scout YouTube fast in <1s without needing login or a heavy browser window.
 */
export function parseYouTubeSearchHtml(html: string, maxResults = 8): BrowserScoutItem[] {
  const marker = "var ytInitialData = "
  const altMarker = 'window["ytInitialData"] = '
  let start = html.indexOf(marker)
  let offset = marker.length
  if (start === -1) {
    start = html.indexOf(altMarker)
    offset = altMarker.length
  }
  if (start === -1) return []

  const jsonStart = html.indexOf("{", start + offset)
  if (jsonStart === -1) return []
  const scriptEnd = html.indexOf(";</script>", jsonStart)
  const raw = scriptEnd > jsonStart ? html.slice(jsonStart, scriptEnd) : ""
  if (!raw) return []

  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return []
  }

  const out: BrowserScoutItem[] = []
  const seen = new Set<string>()

  const walk = (node: unknown, depth: number) => {
    if (out.length >= maxResults || depth > 14 || !node || typeof node !== "object") return
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1)
      return
    }
    const rec = node as Record<string, unknown>
    if (rec.videoRenderer && typeof rec.videoRenderer === "object") {
      const vr = rec.videoRenderer as Record<string, unknown>
      const videoId = typeof vr.videoId === "string" ? vr.videoId.trim() : ""
      if (videoId) {
        const url = `https://www.youtube.com/watch?v=${videoId}`
        if (!seen.has(url)) {
          seen.add(url)
          const title = readYtText(vr.title)
          const author = readYtText(vr.ownerText) || readYtText(vr.longBylineText)
          const publishedText = readYtText(vr.publishedTimeText)
          const metricsText = readYtText(vr.shortViewCountText) || readYtText(vr.viewCountText)
          const snippets = Array.isArray(vr.detailedMetadataSnippets)
            ? vr.detailedMetadataSnippets
                .map((s) => readYtText((s as Record<string, unknown>)?.snippetText))
                .filter(Boolean)
                .join(" ")
            : ""
          if (title) {
            out.push({
              platform: "youtube",
              title: title.slice(0, 200),
              author: author.slice(0, 100),
              url,
              snippet: snippets.slice(0, 320),
              publishedText,
              metricsText,
            })
          }
        }
      }
      return
    }
    for (const val of Object.values(rec)) {
      if (val && typeof val === "object") walk(val, depth + 1)
    }
  }

  walk(data, 0)
  return out
}
