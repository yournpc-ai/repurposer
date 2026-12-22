export type SocialPlatformId =
  | "youtube"
  | "x"
  | "tiktok"
  | "instagram"
  | "xiaohongshu"
  | "douyin"
  | "bilibili"
  | "channels"

export interface SocialPlatformCatalogItem {
  id: SocialPlatformId
  name: string
  nameZh: string
  region: "global" | "cn"
  supportsScout: boolean
  supportsReply: boolean
  aspectRatioHint: string
  uploadUrl: string
}

export const SOCIAL_PLATFORM_CATALOG: readonly SocialPlatformCatalogItem[] = [
  {
    id: "youtube",
    name: "YouTube",
    nameZh: "YouTube",
    region: "global",
    supportsScout: true,
    supportsReply: true,
    aspectRatioHint: "16:9 / 9:16",
    uploadUrl: "https://www.youtube.com/upload",
  },
  {
    id: "x",
    name: "X",
    nameZh: "X",
    region: "global",
    supportsScout: true,
    supportsReply: true,
    aspectRatioHint: "16:9 / 1:1",
    uploadUrl: "https://x.com/compose/post",
  },
  {
    id: "tiktok",
    name: "TikTok",
    nameZh: "TikTok",
    region: "global",
    supportsScout: true,
    supportsReply: false,
    aspectRatioHint: "9:16",
    uploadUrl: "https://www.tiktok.com/tiktokstudio/upload",
  },
  {
    id: "instagram",
    name: "Instagram",
    nameZh: "Instagram",
    region: "global",
    supportsScout: true,
    supportsReply: false,
    aspectRatioHint: "9:16 / 4:5",
    uploadUrl: "https://www.instagram.com/",
  },
  {
    id: "xiaohongshu",
    name: "Xiaohongshu",
    nameZh: "小红书",
    region: "cn",
    supportsScout: true,
    supportsReply: false,
    aspectRatioHint: "3:4 / 9:16",
    uploadUrl: "https://creator.xiaohongshu.com/publish/publish",
  },
  {
    id: "douyin",
    name: "Douyin",
    nameZh: "抖音",
    region: "cn",
    supportsScout: true,
    supportsReply: false,
    aspectRatioHint: "9:16",
    uploadUrl: "https://creator.douyin.com/creator-micro/content/upload",
  },
  {
    id: "bilibili",
    name: "Bilibili",
    nameZh: "B站",
    region: "cn",
    supportsScout: true,
    supportsReply: false,
    aspectRatioHint: "16:9",
    uploadUrl: "https://member.bilibili.com/platform/upload/video/frame",
  },
  {
    id: "channels",
    name: "WeChat Channels",
    nameZh: "视频号",
    region: "cn",
    supportsScout: false,
    supportsReply: false,
    aspectRatioHint: "9:16 / 16:9",
    uploadUrl: "https://channels.weixin.qq.com/platform/post/create",
  },
] as const

export interface DesktopCreatorProfile {
  id: string
  name: string
  niche: string
  targetAudience: string
  toneRules: string
  ctaGoal: string
  keywords: string[]
  primaryPlatforms: SocialPlatformId[]
  isDefault: boolean
  isBuiltin?: boolean
  createdAt: string
  updatedAt: string
}

export interface DesktopCreatorProfileInput {
  id?: string
  name: string
  niche?: string
  targetAudience?: string
  toneRules?: string
  ctaGoal?: string
  keywords?: string[]
  primaryPlatforms?: SocialPlatformId[]
  isDefault?: boolean
}

export interface DesktopWatchlistAccount {
  id: string
  profileId: string | null
  platform: SocialPlatformId
  handle: string
  displayName: string
  profileUrl: string
  followerCount: number | null
  category: string | null
  enabled: boolean
  lastScannedAt: string | null
  lastError: string | null
  createdAt: string
  updatedAt: string
}

export interface DesktopWatchlistAccountInput {
  id?: string
  profileId?: string | null
  platform: SocialPlatformId
  handle: string
  displayName?: string
  profileUrl: string
  followerCount?: number | null
  category?: string | null
  enabled?: boolean
}

export interface DesktopViralHookBreakdown {
  openingHook: string
  pacingStructure: string
  takeaway: string
}

export type DesktopViralItemStatus = "new" | "saved" | "filmed" | "dismissed"

export interface DesktopViralItem {
  id: string
  watchlistAccountId: string | null
  profileId: string | null
  platform: SocialPlatformId
  externalId: string | null
  authorHandle: string
  authorName: string | null
  title: string
  sourceUrl: string
  thumbnailUrl: string | null
  publishedAt: string | null
  views: number | null
  likes: number | null
  bookmarks: number | null
  comments: number | null
  velocityScore: number | null
  hookBreakdown: DesktopViralHookBreakdown | null
  composerPrompt: string
  status: DesktopViralItemStatus
  projectId: string | null
  createdAt: string
  updatedAt: string
}

export type DesktopPublishDeliveryMode = "extension_prefill" | "manual_upload" | "external"
export type DesktopPublicationStatus =
  | "draft"
  | "prefilled"
  | "awaiting_user"
  | "published"
  | "failed"

export interface DesktopPublicationRecord {
  id: string
  batchId: string | null
  profileId: string | null
  projectId: string | null
  outputId: string | null
  platform: SocialPlatformId
  title: string
  body: string
  tags: string[]
  aiLabeled: boolean
  localVideoPath: string | null
  coverPath: string | null
  deliveryMode: DesktopPublishDeliveryMode
  status: DesktopPublicationStatus
  publishedUrl: string | null
  publishedAt: string | null
  notes: string | null
  latestMetrics?: DesktopMetricSnapshot | null
  createdAt: string
  updatedAt: string
}

export interface DesktopPublicationInput {
  profileId?: string | null
  projectId?: string | null
  outputId?: string | null
  platform: SocialPlatformId
  title: string
  body: string
  tags?: string[]
  aiLabeled?: boolean
  localVideoPath?: string | null
  coverPath?: string | null
  deliveryMode?: DesktopPublishDeliveryMode
  status?: DesktopPublicationStatus
  notes?: string | null
}

export interface DesktopPublicationPatch {
  title?: string
  body?: string
  tags?: string[]
  aiLabeled?: boolean
  localVideoPath?: string | null
  coverPath?: string | null
  deliveryMode?: DesktopPublishDeliveryMode
  status?: DesktopPublicationStatus
  publishedUrl?: string | null
  publishedAt?: string | null
  notes?: string | null
}

export type DesktopMetricWindowTag = "24h" | "72h" | "7d" | "manual"

export interface DesktopMetricSnapshot {
  id: string
  publicationId: string
  platform: SocialPlatformId
  windowTag: DesktopMetricWindowTag
  views: number | null
  likes: number | null
  bookmarks: number | null
  comments: number | null
  shares: number | null
  completionRate: number | null
  notes: string | null
  capturedAt: string
}

export interface DesktopMetricSnapshotInput {
  publicationId: string
  platform?: SocialPlatformId
  windowTag: DesktopMetricWindowTag
  views?: number | null
  likes?: number | null
  bookmarks?: number | null
  comments?: number | null
  shares?: number | null
  completionRate?: number | null
  notes?: string | null
}

export interface DesktopOpsOverview {
  watchlistCount: number
  pendingViralCount: number
  publishedCount: number
  draftCount: number
  totalViews: number
  activeProfileId: string | null
  weeklyDigest: string
  platformBreakdown?: Array<{
    platform: SocialPlatformId
    published: number
    views: number
    likes: number
  }>
}

export interface DesktopGeneratedPlatformCopy {
  platform: SocialPlatformId
  title: string
  body: string
  tags: string[]
  aiLabeled: boolean
  aspectRatioHint?: string
}

export interface DesktopPublishPrefillResult {
  ok: boolean
  publication: DesktopPublicationRecord | null
  via: "extension" | "external" | "clipboard"
  uploadUrl?: string
  fileAttached?: boolean
  fieldsFilled?: string[]
  needsLogin?: boolean
  captchaDetected?: boolean
  error?: string
}

export interface DesktopScanWatchlistResult {
  accountId: string
  foundCount: number
  insertedCount: number
  needsLogin?: boolean
  captchaDetected?: boolean
  error?: string
}

export interface DesktopOpsBridge {
  getOverview(): Promise<DesktopOpsOverview>
  listProfiles(): Promise<DesktopCreatorProfile[]>
  upsertProfile(input: DesktopCreatorProfileInput): Promise<DesktopCreatorProfile>
  setDefaultProfile(id: string): Promise<DesktopCreatorProfile | null>
  removeProfile(id: string): Promise<void>
  listWatchlist(profileId?: string): Promise<DesktopWatchlistAccount[]>
  upsertWatchlist(input: DesktopWatchlistAccountInput): Promise<DesktopWatchlistAccount>
  removeWatchlist(id: string): Promise<void>
  scanWatchlistAccount(id: string): Promise<DesktopScanWatchlistResult>
  listViralItems(opts?: {
    platform?: SocialPlatformId
    status?: DesktopViralItemStatus
    limit?: number
  }): Promise<DesktopViralItem[]>
  updateViralItemStatus(
    id: string,
    status: DesktopViralItemStatus,
  ): Promise<DesktopViralItem | null>
  generatePlatformCopies(input: {
    sourceTitle: string
    sourceSummary: string
    platforms: SocialPlatformId[]
    profileId?: string | null
    baseTags?: string[]
    language?: "zh" | "en"
  }): Promise<DesktopGeneratedPlatformCopy[]>
  listPublications(opts?: {
    platform?: SocialPlatformId
    status?: DesktopPublicationStatus
    limit?: number
  }): Promise<DesktopPublicationRecord[]>
  createPublishBatch(input: {
    profileId?: string | null
    projectId?: string | null
    outputId?: string | null
    localVideoPath?: string | null
    coverPath?: string | null
    copies: Array<{
      platform: SocialPlatformId
      title: string
      body: string
      tags: string[]
      aiLabeled?: boolean
    }>
  }): Promise<DesktopPublicationRecord[]>
  updatePublication(
    id: string,
    patch: DesktopPublicationPatch,
  ): Promise<DesktopPublicationRecord | null>
  removePublication(id: string): Promise<void>
  launchPublishPrefill(publicationId: string): Promise<DesktopPublishPrefillResult>
  pickMediaFile(kind: "video" | "image"): Promise<string | null>
  listMetricSnapshots(
    publicationId?: string,
    limit?: number,
  ): Promise<DesktopMetricSnapshot[]>
  recordMetricSnapshot(
    input: DesktopMetricSnapshotInput,
  ): Promise<DesktopMetricSnapshot>
  syncCreatorMetrics(platform: SocialPlatformId): Promise<{
    syncedCount: number
    needsLogin?: boolean
    captchaDetected?: boolean
    error?: string
  }>
}

/**
 * Safely reads the optional Creator Ops desktop bridge injected by preload.
 * Always returns null during SSR or in plain browser sessions.
 */
export function getDesktopOpsBridge(): DesktopOpsBridge | null {
  if (typeof window === "undefined") return null
  return (
    (window as unknown as { rookieDesktop?: { ops?: DesktopOpsBridge } })
      .rookieDesktop?.ops ?? null
  )
}

export function getSocialPlatformMeta(id: SocialPlatformId): SocialPlatformCatalogItem {
  return (
    SOCIAL_PLATFORM_CATALOG.find((item) => item.id === id) ??
    SOCIAL_PLATFORM_CATALOG[0]!
  )
}

export function formatCompactMetric(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "--"
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, "")}K`
  return new Intl.NumberFormat().format(Math.round(value))
}

export function parseTagsInput(raw: string): string[] {
  return raw
    .split(/[,，\n\s]+/)
    .map((part) => part.trim().replace(/^#+/, ""))
    .filter(Boolean)
}
