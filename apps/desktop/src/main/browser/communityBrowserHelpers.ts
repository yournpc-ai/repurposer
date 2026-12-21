export type CommunityPlatform = "youtube" | "x"

export interface PlatformSessionStatus {
  signedIn: boolean
  checkedAt: string
}

export interface CommunityBrowserStatus {
  youtube: PlatformSessionStatus
  x: PlatformSessionStatus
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
  error?: string
}

export interface OpenReplyInput {
  platform: CommunityPlatform
  url: string
  commentDraft: string
}

export const COMMUNITY_PARTITION = "persist:rookie-community"

const YOUTUBE_LOGIN_COOKIES = new Set(["SID", "SAPISID", "__Secure-3PSID", "LOGIN_INFO"])
const X_LOGIN_COOKIES = new Set(["auth_token"])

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
