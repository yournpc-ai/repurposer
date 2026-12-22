export type SocialPlatformId =
  | "youtube"
  | "x"
  | "tiktok"
  | "instagram"
  | "xiaohongshu"
  | "douyin"
  | "bilibili"
  | "channels"

export type PublishDeliveryMode = "extension_prefill" | "official_api" | "qr_handoff"

export const ALL_SOCIAL_PLATFORMS: readonly SocialPlatformId[] = [
  "youtube",
  "x",
  "tiktok",
  "instagram",
  "xiaohongshu",
  "douyin",
  "bilibili",
  "channels",
] as const

export interface SocialPlatformSpec {
  id: SocialPlatformId
  name: string
  nameZh: string
  region: "global" | "cn"
  uploadUrl: string
  analyticsUrl: string
  homeUrl: string
  supportsScout: boolean
  supportsReply: boolean
  supportsPublishPrefill: boolean
  titleMaxLen: number
  bodyMaxLen: number
  maxTags: number
  aspectRatioHint: string
  aiDisclosureField: string | null
  allowedHosts: readonly string[]
  defaultDeliveryMode: PublishDeliveryMode
}

export const SOCIAL_PLATFORMS: readonly SocialPlatformSpec[] = [
  {
    id: "youtube",
    name: "YouTube",
    nameZh: "YouTube",
    region: "global",
    uploadUrl: "https://www.youtube.com/upload",
    analyticsUrl: "https://studio.youtube.com/",
    homeUrl: "https://www.youtube.com/",
    supportsScout: true,
    supportsReply: true,
    supportsPublishPrefill: true,
    titleMaxLen: 100,
    bodyMaxLen: 5000,
    maxTags: 15,
    aspectRatioHint: "16:9 / 9:16",
    aiDisclosureField: "containsSyntheticMedia",
    allowedHosts: ["youtube.com", "studio.youtube.com", "youtu.be"],
    defaultDeliveryMode: "extension_prefill",
  },
  {
    id: "x",
    name: "X",
    nameZh: "X",
    region: "global",
    uploadUrl: "https://x.com/compose/post",
    analyticsUrl: "https://x.com/i/account_analytics",
    homeUrl: "https://x.com/home",
    supportsScout: true,
    supportsReply: true,
    supportsPublishPrefill: true,
    titleMaxLen: 100,
    bodyMaxLen: 280,
    maxTags: 3,
    aspectRatioHint: "16:9 / 1:1 / 9:16",
    aiDisclosureField: null,
    allowedHosts: ["x.com", "twitter.com"],
    defaultDeliveryMode: "extension_prefill",
  },
  {
    id: "tiktok",
    name: "TikTok",
    nameZh: "TikTok",
    region: "global",
    uploadUrl: "https://www.tiktok.com/tiktokstudio/upload",
    analyticsUrl: "https://www.tiktok.com/tiktokstudio/analytics",
    homeUrl: "https://www.tiktok.com/",
    supportsScout: true,
    supportsReply: true,
    supportsPublishPrefill: true,
    titleMaxLen: 100,
    bodyMaxLen: 2200,
    maxTags: 5,
    aspectRatioHint: "9:16",
    aiDisclosureField: "ai_generated_content",
    allowedHosts: ["tiktok.com", "vm.tiktok.com"],
    defaultDeliveryMode: "extension_prefill",
  },
  {
    id: "instagram",
    name: "Instagram",
    nameZh: "Instagram",
    region: "global",
    uploadUrl: "https://www.instagram.com/",
    analyticsUrl: "https://www.instagram.com/accounts/insights/",
    homeUrl: "https://www.instagram.com/",
    supportsScout: true,
    supportsReply: true,
    supportsPublishPrefill: true,
    titleMaxLen: 100,
    bodyMaxLen: 2200,
    maxTags: 10,
    aspectRatioHint: "9:16 / 4:5",
    aiDisclosureField: "made_with_ai",
    allowedHosts: ["instagram.com"],
    defaultDeliveryMode: "extension_prefill",
  },
  {
    id: "xiaohongshu",
    name: "Xiaohongshu",
    nameZh: "小红书",
    region: "cn",
    uploadUrl: "https://creator.xiaohongshu.com/publish/publish",
    analyticsUrl: "https://creator.xiaohongshu.com/new/note-manager",
    homeUrl: "https://www.xiaohongshu.com/",
    supportsScout: true,
    supportsReply: true,
    supportsPublishPrefill: true,
    titleMaxLen: 20,
    bodyMaxLen: 1000,
    maxTags: 8,
    aspectRatioHint: "3:4 / 9:16",
    aiDisclosureField: "ai_declaration",
    allowedHosts: ["xiaohongshu.com", "creator.xiaohongshu.com", "xhslink.com"],
    defaultDeliveryMode: "extension_prefill",
  },
  {
    id: "douyin",
    name: "Douyin",
    nameZh: "抖音",
    region: "cn",
    uploadUrl: "https://creator.douyin.com/creator-micro/content/upload",
    analyticsUrl: "https://creator.douyin.com/creator-micro/content/manage",
    homeUrl: "https://www.douyin.com/",
    supportsScout: true,
    supportsReply: true,
    supportsPublishPrefill: true,
    titleMaxLen: 30,
    bodyMaxLen: 1000,
    maxTags: 5,
    aspectRatioHint: "9:16",
    aiDisclosureField: "ai_generated",
    allowedHosts: ["douyin.com", "creator.douyin.com", "v.douyin.com"],
    defaultDeliveryMode: "extension_prefill",
  },
  {
    id: "bilibili",
    name: "Bilibili",
    nameZh: "B站",
    region: "cn",
    uploadUrl: "https://member.bilibili.com/platform/upload/video/frame",
    analyticsUrl: "https://member.bilibili.com/platform/upload-manager/article",
    homeUrl: "https://www.bilibili.com/",
    supportsScout: true,
    supportsReply: true,
    supportsPublishPrefill: true,
    titleMaxLen: 80,
    bodyMaxLen: 2000,
    maxTags: 10,
    aspectRatioHint: "16:9 / 9:16",
    aiDisclosureField: "is_ai_generated",
    allowedHosts: ["bilibili.com", "member.bilibili.com", "b23.tv"],
    defaultDeliveryMode: "extension_prefill",
  },
  {
    id: "channels",
    name: "WeChat Channels",
    nameZh: "视频号",
    region: "cn",
    uploadUrl: "https://channels.weixin.qq.com/platform/post/create",
    analyticsUrl: "https://channels.weixin.qq.com/platform/post/list",
    homeUrl: "https://channels.weixin.qq.com/platform",
    supportsScout: false,
    supportsReply: false,
    supportsPublishPrefill: true,
    titleMaxLen: 16,
    bodyMaxLen: 1000,
    maxTags: 6,
    aspectRatioHint: "9:16 / 16:9",
    aiDisclosureField: "ai_label",
    allowedHosts: ["channels.weixin.qq.com"],
    defaultDeliveryMode: "extension_prefill",
  },
] as const

const PLATFORM_MAP = new Map<string, SocialPlatformSpec>(SOCIAL_PLATFORMS.map((p) => [p.id, p]))
const PLATFORM_SET = new Set<string>(ALL_SOCIAL_PLATFORMS)

export function isSocialPlatformId(v: unknown): v is SocialPlatformId {
  return typeof v === "string" && PLATFORM_SET.has(v)
}

export function getSocialPlatformSpec(id: string): SocialPlatformSpec | null {
  return PLATFORM_MAP.get(id) ?? null
}

function parseSafeHttpsUrl(raw: string): URL | null {
  if (typeof raw !== "string") return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== "https:") return null
    if (parsed.username || parsed.password) return null
    if (!parsed.hostname) return null
    return parsed
  } catch {
    return null
  }
}

function hostMatches(hostname: string, allowedHost: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "")
  const allowed = allowedHost.toLowerCase().replace(/\.$/, "")
  return host === allowed || host.endsWith(`.${allowed}`)
}

export function detectPlatformFromUrl(raw: string): SocialPlatformId | null {
  const parsed = parseSafeHttpsUrl(raw)
  if (!parsed) return null
  const host = parsed.hostname
  for (const spec of SOCIAL_PLATFORMS) {
    if (spec.allowedHosts.some((allowed) => hostMatches(host, allowed))) {
      return spec.id
    }
  }
  return null
}

export function isAllowedSocialUrl(raw: string): boolean {
  return detectPlatformFromUrl(raw) !== null
}

export function normalizeHashtags(tags: readonly string[], maxTags: number): string[] {
  if (maxTags <= 0) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of tags) {
    if (typeof raw !== "string") continue
    const cleaned = raw.trim().replace(/^#+/, "").replace(/\s+/g, "").trim()
    if (!cleaned) continue
    const key = cleaned.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(cleaned)
    if (out.length >= maxTags) break
  }
  return out
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

export function computeVelocityScore(
  views: number,
  followerCount: number | null | undefined,
  likes = 0,
  bookmarks = 0,
): number {
  const safeViews = Number.isFinite(views) ? Math.max(0, views) : 0
  const safeLikes = Number.isFinite(likes) ? Math.max(0, likes) : 0
  const safeBookmarks = Number.isFinite(bookmarks) ? Math.max(0, bookmarks) : 0
  if (typeof followerCount === "number" && Number.isFinite(followerCount) && followerCount > 0) {
    return round2(safeViews / followerCount)
  }
  const weighted = safeViews + safeLikes * 12 + safeBookmarks * 24
  if (weighted <= 0) return 0
  return round2(Math.log10(weighted + 1))
}

export function computeSaveRatio(bookmarks: number, likes: number): number {
  const safeBookmarks = Number.isFinite(bookmarks) ? Math.max(0, bookmarks) : 0
  const safeLikes = Number.isFinite(likes) ? Math.max(0, likes) : 0
  if (safeLikes <= 0) return 0
  return round2(safeBookmarks / safeLikes)
}

export interface AdaptCopyInput {
  platform: SocialPlatformId
  sourceTitle: string
  sourceSummary: string
  tags?: string[]
  toneGuidelines?: string
  ctaGoal?: string
  language?: "zh" | "en"
}

export interface AdaptedPlatformCopy {
  title: string
  body: string
  tags: string[]
  aiLabeled: boolean
}

function detectLanguage(text: string): "zh" | "en" {
  return /[\u4e00-\u9fff]/.test(text) ? "zh" : "en"
}

function clampText(text: string, maxLen: number): string {
  const trimmed = text.trim()
  if (maxLen <= 0) return ""
  if (trimmed.length <= maxLen) return trimmed
  if (maxLen <= 1) return trimmed.slice(0, maxLen)
  return `${trimmed.slice(0, maxLen - 1).trimEnd()}…`
}

function splitPoints(summary: string): string[] {
  const normalized = summary.replace(/\r\n/g, "\n").trim()
  if (!normalized) return []
  const lineParts = normalized
    .split(/\n+/)
    .map((s) => s.replace(/^[-•*\d.)、\s]+/, "").trim())
    .filter(Boolean)
  if (lineParts.length >= 2) return lineParts.slice(0, 4)
  const sentences = normalized
    .split(/(?<=[。！？.!?])\s*|\s*;\s*|\s*；\s*/)
    .map((s) => s.trim())
    .filter(Boolean)
  return sentences.slice(0, 4)
}

function formatTagLine(tags: readonly string[]): string {
  return tags.map((t) => `#${t}`).join(" ")
}

function assembleWithLimit(parts: string[], maxLen: number): string {
  const filtered = parts.map((p) => p.trim()).filter(Boolean)
  const full = filtered.join("\n\n")
  if (full.length <= maxLen) return full
  return clampText(full, maxLen)
}

function defaultTagsFor(platform: SocialPlatformId, lang: "zh" | "en"): string[] {
  if (lang === "zh") {
    switch (platform) {
      case "xiaohongshu":
        return ["效率工具", "AI视频", "干货分享"]
      case "douyin":
        return ["AI创作", "实用技巧", "视频剪辑"]
      case "bilibili":
        return ["AI", "效率工具", "创作分享"]
      case "channels":
        return ["AI应用", "内容创作", "实用干货"]
      default:
        return ["AI", "Creator", "Video"]
    }
  }
  return ["AI", "Video", "CreatorWorkflow"]
}

export function adaptCopyForPlatform(input: AdaptCopyInput): AdaptedPlatformCopy {
  const spec = getSocialPlatformSpec(input.platform)!
  const lang = input.language ?? detectLanguage(`${input.sourceTitle} ${input.sourceSummary}`)
  const rawTitle = input.sourceTitle.trim() || (lang === "zh" ? "精选内容分享" : "New Creator Update")
  const rawSummary = input.sourceSummary.trim()
  const points = splitPoints(rawSummary)
  const cta = input.ctaGoal?.trim() || ""
  const baseTags = input.tags && input.tags.length > 0 ? input.tags : defaultTagsFor(input.platform, lang)
  const tags = normalizeHashtags(baseTags, spec.maxTags)
  const tagLine = formatTagLine(tags)

  let title = clampText(rawTitle, spec.titleMaxLen)
  let body = ""

  switch (input.platform) {
    case "xiaohongshu": {
      const punchPrefix = lang === "zh" ? "实测｜" : "Tested | "
      const candidateTitle = rawTitle.length + punchPrefix.length <= spec.titleMaxLen ? `${punchPrefix}${rawTitle}` : rawTitle
      title = clampText(candidateTitle, spec.titleMaxLen)
      const bullets = (points.length > 0 ? points : [rawSummary]).filter(Boolean).map((p) => `• ${p}`).join("\n")
      const ctaLine = cta || (lang === "zh" ? "先收藏起来，下次做内容直接照着用～" : "Save this for your next video workflow.")
      body = assembleWithLimit([
        lang === "zh" ? `${rawTitle}，核心重点整理好了：` : `Key takeaways from ${rawTitle}:`,
        bullets,
        ctaLine,
        tagLine,
      ], spec.bodyMaxLen)
      break
    }

    case "douyin": {
      const hook = points[0] ?? rawSummary
      const hookLine = lang === "zh" ? `先看重点：${hook || rawTitle}` : `Watch this first: ${hook || rawTitle}`
      const detail = points.slice(1).join("；")
      const ctaLine = cta || (lang === "zh" ? "觉得有用点个赞，评论区聊聊你的做法。" : "Follow for more fast breakdowns.")
      body = assembleWithLimit([hookLine, detail, ctaLine, tagLine], spec.bodyMaxLen)
      break
    }

    case "bilibili": {
      const introHeader = lang === "zh" ? "【本期简介】" : "[Overview]"
      const highlightsHeader = lang === "zh" ? "【核心看点】" : "[Key Moments]"
      const highlights = points.map((p, i) => `${i + 1}. ${p}`).join("\n")
      const ctaLine = cta || (lang === "zh" ? "如果对你有帮助，欢迎一键三连支持一下！" : "Like and subscribe if this helped!")
      body = assembleWithLimit([
        `${introHeader}\n${rawSummary || rawTitle}`,
        highlights ? `${highlightsHeader}\n${highlights}` : "",
        ctaLine,
        tagLine,
      ], spec.bodyMaxLen)
      break
    }

    case "youtube": {
      const descLead = rawSummary || rawTitle
      const takeaways =
        points.length > 1
          ? `${lang === "zh" ? "核心内容：" : "In this video:"}\n${points.map((p) => `- ${p}`).join("\n")}`
          : ""
      const ctaLine = cta || (lang === "zh" ? "订阅频道获取更多实战内容。" : "Subscribe for more practical creator workflows.")
      const seoHint =
        lang === "zh" ? "AI 提示：本视频包含 AI 辅助制作内容。" : "Note: Contains AI-assisted production elements."
      body = assembleWithLimit([descLead, takeaways, ctaLine, seoHint, tagLine], spec.bodyMaxLen)
      break
    }

    case "x": {
      const firstPoint = (points[0] ?? rawSummary).trim()
      const duplicateSummary =
        !firstPoint || firstPoint.toLowerCase() === rawTitle.toLowerCase()
      const core = duplicateSummary ? rawTitle : `${rawTitle} — ${firstPoint}`
      const coreLower = core.toLowerCase()
      const ctaLower = cta.toLowerCase()
      const compactTagLine = tags
        .slice(0, 2)
        .filter((t) => {
          const hash = `#${t.toLowerCase()}`
          return !coreLower.includes(hash) && !ctaLower.includes(hash)
        })
        .map((t) => `#${t}`)
        .join(" ")
      const tailParts = [cta, compactTagLine].filter(Boolean)
      const tail = tailParts.length > 0 ? `\n\n${tailParts.join(" ")}` : ""
      if (core.length + tail.length <= spec.bodyMaxLen) {
        body = `${core}${tail}`.trim()
      } else if (tail.length < spec.bodyMaxLen - 20) {
        const available = spec.bodyMaxLen - tail.length
        body = `${clampText(core, available)}${tail}`.trim()
      } else {
        body = clampText(`${core}${compactTagLine ? ` ${compactTagLine}` : ""}`, spec.bodyMaxLen)
      }
      title = clampText(rawTitle, spec.titleMaxLen)
      break
    }

    case "tiktok": {
      const hook = lang === "zh" ? `${rawTitle}｜${points[0] ?? rawSummary}` : `${rawTitle}: ${points[0] ?? rawSummary}`
      const rest = points.slice(1).join(" ")
      const ctaLine = cta || (lang === "zh" ? "收藏备用，评论区告诉我你想看什么。" : "Save this for later and drop a comment.")
      body = assembleWithLimit([hook, rest, ctaLine, tagLine], spec.bodyMaxLen)
      break
    }

    case "instagram": {
      const bullets = points.map((p) => `— ${p}`).join("\n")
      const ctaLine = cta || (lang === "zh" ? "收藏这条 Reel，做下一个视频时直接用。" : "Save this Reel for your next project.")
      body = assembleWithLimit([rawTitle, bullets || rawSummary, ctaLine, tagLine], spec.bodyMaxLen)
      break
    }

    case "channels": {
      const ctaLine = cta || (lang === "zh" ? "觉得有启发欢迎点赞收藏转发。" : "Share this with someone who needs it.")
      const lead = points.length > 0 ? points.join("\n") : rawSummary
      body = assembleWithLimit([rawTitle, lead, ctaLine, tagLine], spec.bodyMaxLen)
      break
    }
  }

  return {
    title,
    body,
    tags,
    aiLabeled: true,
  }
}
