/**
 * Pure domain helpers shared across Rookie Mobile screens (also unit-tested offline via tsx).
 * Covers dual-account presets, compliance banned-word guardrails, platform caption limits,
 * deep-link handoff targets, and teleprompter scroll timing math.
 */

export type MobilePlatformId =
  | "instagram"
  | "xiaohongshu"
  | "douyin"
  | "tiktok"
  | "channels"
  | "youtube"
  | "x"

export interface MobilePlatformSpec {
  id: MobilePlatformId
  label: string
  titleMaxLen: number
  bodyMaxLen: number
  maxTags: number
  hasSeparateTitleField: boolean
  appSchemeUrl: string
  fallbackWebUrl: string
  androidPackage: string
  handoffHint: string
}

export const MOBILE_PLATFORMS: readonly MobilePlatformSpec[] = [
  {
    id: "instagram",
    label: "Instagram",
    titleMaxLen: 100,
    bodyMaxLen: 2200,
    maxTags: 10,
    hasSeparateTitleField: false,
    appSchemeUrl: "instagram://camera",
    fallbackWebUrl: "https://www.instagram.com/",
    androidPackage: "com.instagram.android",
    handoffHint: "Instagram 为单一说明框，默认合并复制；点击主按钮后直达 Reels 编辑页粘贴即可。",
  },
  {
    id: "xiaohongshu",
    label: "小红书",
    titleMaxLen: 20,
    bodyMaxLen: 1000,
    maxTags: 8,
    hasSeparateTitleField: true,
    appSchemeUrl: "xhsdiscover://post_note",
    fallbackWebUrl: "https://creator.xiaohongshu.com/",
    androidPackage: "com.xingin.xhs",
    handoffHint: "已分 2 次写入剪贴板：① 标题框直接粘贴 ② 正文框从键盘剪贴板历史点第 2 条。",
  },
  {
    id: "douyin",
    label: "抖音",
    titleMaxLen: 30,
    bodyMaxLen: 1000,
    maxTags: 5,
    hasSeparateTitleField: true,
    appSchemeUrl: "snssdk1128://openRecord",
    fallbackWebUrl: "https://creator.douyin.com/",
    androidPackage: "com.ss.android.ugc.aweme",
    handoffHint: "已分 2 次写入剪贴板：① 标题框直接粘贴 ② 描述框从键盘剪贴板历史点第 2 条。",
  },
  {
    id: "tiktok",
    label: "TikTok",
    titleMaxLen: 100,
    bodyMaxLen: 2200,
    maxTags: 5,
    hasSeparateTitleField: false,
    appSchemeUrl: "snssdk1233://",
    fallbackWebUrl: "https://www.tiktok.com/upload",
    androidPackage: "com.zhiliaoapp.musically",
    handoffHint: "TikTok 为单一文案框，默认合并复制；点击主按钮直达编辑发布页粘贴即可。",
  },
  {
    id: "channels",
    label: "视频号",
    titleMaxLen: 16,
    bodyMaxLen: 1000,
    maxTags: 6,
    hasSeparateTitleField: true,
    appSchemeUrl: "weixin://",
    fallbackWebUrl: "https://channels.weixin.qq.com/platform/post/create",
    androidPackage: "com.tencent.mm",
    handoffHint: "微信不开放外部直跳视频号：已存相册并分 2 次写入剪贴板，进微信→发现→视频号分别粘贴标题与描述。",
  },
  {
    id: "youtube",
    label: "YouTube",
    titleMaxLen: 100,
    bodyMaxLen: 5000,
    maxTags: 15,
    hasSeparateTitleField: true,
    appSchemeUrl: "https://www.youtube.com/upload",
    fallbackWebUrl: "https://www.youtube.com/upload",
    androidPackage: "com.google.android.youtube",
    handoffHint: "独立 APK 会直达 YouTube 上传页并自动带入标题/简介，同时分 2 次写入剪贴板备用。",
  },
  {
    id: "x",
    label: "X",
    titleMaxLen: 100,
    bodyMaxLen: 280,
    maxTags: 3,
    hasSeparateTitleField: false,
    appSchemeUrl: "twitter://post",
    fallbackWebUrl: "https://x.com/compose/post",
    androidPackage: "com.twitter.android",
    handoffHint: "X 为单条推文框，默认合并复制并直达发帖页。",
  },
] as const

export interface MobileAccountPreset {
  id: string
  name: string
  niche: string
  defaultTags: string[]
  bannedWords: string[]
  ctaSuffix: string
}

export const DEFAULT_ACCOUNT_PRESETS: MobileAccountPreset[] = [
  {
    id: "acct-rookie-edits",
    name: "账号 1 · Rookie 剪辑对比",
    niche: "AI 视频剪辑前后对比与创作流展示",
    defaultTags: ["视频剪辑", "AI剪辑", "前后对比", "自媒体效率", "Rookie"],
    bannedWords: ["100%", "绝对第一", "全网最强", "必火"],
    ctaSuffix: "评论「原片」看完整剪辑拆解。",
  },
  {
    id: "acct-four-lens-psych",
    name: "账号 2 · 四维人格（星座×MBTI×依恋×色彩）",
    niche: "星座×MBTI×依恋型×性格色彩交叉心理拆解",
    defaultTags: ["星座心理", "MBTI", "依恋类型", "性格色彩", "亲密关系"],
    bannedWords: [
      "算命",
      "八字",
      "塔罗预测",
      "占卜",
      "看相",
      "转运",
      "开光",
      "化太岁",
      "招财",
      "旺夫",
      "法事",
      "命中注定",
      "100%准",
      "神准",
      "加V",
      "V信",
      "vx",
      "私信算命",
    ],
    ctaSuffix: "评论区报你的「星座 + MBTI + 依恋型/颜色」，高赞组合下期拆解。",
  },
]

export function getPlatformSpec(id: MobilePlatformId): MobilePlatformSpec {
  return MOBILE_PLATFORMS.find((p) => p.id === id) ?? MOBILE_PLATFORMS[0]!
}

export interface GuardrailIssue {
  kind: "title_cap" | "body_cap" | "banned_word"
  detail: string
  word?: string
}

export function checkCopyGuardrails(input: {
  platform: MobilePlatformId
  title: string
  body: string
  bannedWords: string[]
}): GuardrailIssue[] {
  const spec = getPlatformSpec(input.platform)
  const issues: GuardrailIssue[] = []
  const title = input.title.trim()
  const body = input.body.trim()

  if (title.length > spec.titleMaxLen) {
    issues.push({
      kind: "title_cap",
      detail: `${spec.label} 标题超限 (${title.length}/${spec.titleMaxLen})`,
    })
  }
  if (body.length > spec.bodyMaxLen) {
    issues.push({
      kind: "body_cap",
      detail: `${spec.label} 正文超限 (${body.length}/${spec.bodyMaxLen})`,
    })
  }
  const combined = `${title}\n${body}`.toLowerCase()
  const seen = new Set<string>()
  for (const raw of input.bannedWords) {
    const w = raw.trim()
    if (!w) continue
    const key = w.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    if (combined.includes(key)) {
      issues.push({
        kind: "banned_word",
        word: w,
        detail: `命中禁词：「${w}」`,
      })
    }
  }
  return issues
}

export function buildPlatformCaption(input: {
  platform: MobilePlatformId
  title: string
  body: string
  tags: string[]
  ctaSuffix?: string
}): string {
  const spec = getPlatformSpec(input.platform)
  const cleanTags = input.tags
    .map((t) => t.trim().replace(/^#+/, "").replace(/\s+/g, ""))
    .filter(Boolean)
    .slice(0, spec.maxTags)
    .map((t) => `#${t}`)
    .join(" ")

  const parts = [
    input.title.trim(),
    input.body.trim(),
    input.ctaSuffix?.trim() || "",
    cleanTags,
  ].filter(Boolean)

  const merged = parts.join("\n\n")
  if (merged.length <= spec.bodyMaxLen) return merged
  return `${merged.slice(0, Math.max(1, spec.bodyMaxLen - 1)).trimEnd()}…`
}

export interface SplitClipboardPayload {
  titleText: string
  bodyText: string
  combinedText: string
}

/**
 * Splits title vs body+CTA+hashtags so Android / Samsung Clipboard History stores
 * entry #1 = Title (ready for direct paste) and entry #2 = Body + Tags.
 */
export function buildSplitPlatformClipboard(input: {
  platform: MobilePlatformId
  title: string
  body: string
  tags: string[]
  ctaSuffix?: string
}): SplitClipboardPayload {
  const spec = getPlatformSpec(input.platform)
  const cleanTags = input.tags
    .map((t) => t.trim().replace(/^#+/, "").replace(/\s+/g, ""))
    .filter(Boolean)
    .slice(0, spec.maxTags)
    .map((t) => `#${t}`)
    .join(" ")

  const rawTitle = input.title.trim()
  const titleText =
    rawTitle.length <= spec.titleMaxLen
      ? rawTitle
      : `${rawTitle.slice(0, Math.max(1, spec.titleMaxLen - 1)).trimEnd()}…`

  const rawBody = [input.body.trim(), input.ctaSuffix?.trim() || "", cleanTags]
    .filter(Boolean)
    .join("\n\n")
  const bodyText =
    rawBody.length <= spec.bodyMaxLen
      ? rawBody
      : `${rawBody.slice(0, Math.max(1, spec.bodyMaxLen - 1)).trimEnd()}…`

  const combinedText = buildPlatformCaption(input)
  return { titleText, bodyText, combinedText }
}

export interface ParsedSharedInboxLink {
  url: string | null
  platformLabel: string
  suggestedTitle: string
  markdownBody: string
  tags: string[]
}

/** Parse raw text shared from YouTube / Instagram / TikTok / X / Reddit / B站 / 小红书 / 抖音. */
export function parseSharedInboxPayload(rawText: string, rawSubject?: string | null): ParsedSharedInboxLink {
  const cleaned = rawText.trim()
  const urlMatch = cleaned.match(/https?:\/\/[^\s"'<>]+/i)
  const url = urlMatch ? urlMatch[0].replace(/[),.;!?]+$/, "") : null
  const withoutUrl = (url ? cleaned.replace(url, "") : cleaned).replace(/\s+/g, " ").trim()

  let platformLabel = "海外/全网参考"
  const lowerUrl = (url || cleaned).toLowerCase()
  if (lowerUrl.includes("youtube.com") || lowerUrl.includes("youtu.be")) platformLabel = "YouTube"
  else if (lowerUrl.includes("instagram.com") || lowerUrl.includes("instagr.am")) platformLabel = "Instagram"
  else if (lowerUrl.includes("tiktok.com")) platformLabel = "TikTok"
  else if (lowerUrl.includes("x.com") || lowerUrl.includes("twitter.com")) platformLabel = "X"
  else if (lowerUrl.includes("reddit.com")) platformLabel = "Reddit"
  else if (lowerUrl.includes("bilibili.com") || lowerUrl.includes("b23.tv")) platformLabel = "B站"
  else if (lowerUrl.includes("xiaohongshu.com") || lowerUrl.includes("xhslink.com")) platformLabel = "小红书"
  else if (lowerUrl.includes("douyin.com")) platformLabel = "抖音"

  const baseTitle = (rawSubject?.trim() || withoutUrl || url || "手机收藏情报").slice(0, 60)
  const suggestedTitle = `${platformLabel} 灵感 · ${baseTitle}`
  const lines = [
    `# ${suggestedTitle}`,
    "",
    `- **来源平台**：${platformLabel}`,
    ...(url ? [`- **原始链接**：${url}`] : []),
    "",
    "## 原始分享摘要",
    withoutUrl || cleaned || "（无正文摘要）",
    "",
    "## 待拆解要点（可直接在 Rookie 对话里 @ 引用）",
    "- 前 3 秒视觉/文案钩子：",
    "- 评论区争议点：",
    "- 迁移到我方账号的切入点：",
  ]

  return {
    url,
    platformLabel,
    suggestedTitle,
    markdownBody: lines.join("\n"),
    tags: ["手机收藏", platformLabel, "爆款参考"],
  }
}

export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "")
  if (!trimmed) return "http://127.0.0.1:8000"
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  return `https://${trimmed}`
}

/** Estimate reading duration (seconds) for a Chinese/English teleprompter script. */
export function estimateTeleprompterDurationSec(script: string, charsPerSec = 4.6): number {
  const cleaned = script.replace(/\s+/g, "").trim()
  if (!cleaned) return 0
  const safeSpeed = Math.max(1.5, Math.min(10, charsPerSec))
  return Math.max(3, Math.round(cleaned.length / safeSpeed))
}
