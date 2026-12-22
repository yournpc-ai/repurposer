import { existsSync } from "node:fs"
import { extname } from "node:path"

import {
  adaptCopyForPlatform,
  ALL_SOCIAL_PLATFORMS,
  computeSaveRatio,
  computeVelocityScore,
  getSocialPlatformSpec,
  normalizeHashtags,
  SOCIAL_PLATFORMS,
  type SocialPlatformId,
} from "./platforms"
import type {
  CreatorProfile,
  CreatorProfileInput,
  MetricSnapshot,
  MetricSnapshotInput,
  OpsStore,
  PublicationInput,
  PublicationPatch,
  PublicationRecord,
  PublicationStatus,
  ViralHookBreakdown,
  ViralItem,
  ViralItemStatus,
  WatchlistAccount,
  WatchlistAccountInput,
} from "./store"

export interface OpsExtensionBridgeLike {
  isConnected(): boolean
  getPlatformStatuses?(): Record<string, boolean>
  registerOneTimeMedia?(
    filePath: string,
    mimeType: string,
  ): { token: string; url: string; filename: string; mimeType: string; sizeBytes: number } | null
  openPublishPrefill?(params: {
    platform: SocialPlatformId
    uploadUrl: string
    title: string
    body: string
    tags: string[]
    aiLabeled: boolean
    mediaUrl?: string
    mediaFilename?: string
    mediaMimeType?: string
    coverUrl?: string
    coverFilename?: string
    coverMimeType?: string
  }): Promise<{
    opened: boolean
    fileAttached?: boolean
    fieldsFilled?: string[]
    needsLogin?: boolean
    captchaDetected?: boolean
    diagnostic?: string
    error?: string
  }>
  scoutProfile?(params: {
    platform: SocialPlatformId
    profileUrl: string
    maxResults?: number
  }): Promise<{
    needsLogin?: boolean
    captchaDetected?: boolean
    followerCount?: number | null
    items: Array<{
      title: string
      postUrl: string
      author?: string
      publishedAt?: string
      views?: number
      likes?: number
      bookmarks?: number
      comments?: number
      snippet?: string
    }>
  }>
  readCreatorMetrics?(params: {
    platform: SocialPlatformId
    analyticsUrl: string
  }): Promise<{
    needsLogin?: boolean
    captchaDetected?: boolean
    items: Array<{
      postUrl?: string
      title?: string
      views?: number
      likes?: number
      bookmarks?: number
      comments?: number
      shares?: number
    }>
    diagnostic?: string
  }>
}

export interface OpsServiceDeps {
  store: OpsStore
  bridge: OpsExtensionBridgeLike
  copyText?: (text: string) => void
  openExternal?: (url: string) => void
  revealInFinder?: (filePath: string) => void
  fileExists?: (filePath: string) => boolean
}

export interface GeneratePlatformCopiesInput {
  sourceTitle: string
  sourceSummary: string
  platforms: SocialPlatformId[]
  profileId?: string
  baseTags?: string[]
  language?: "zh" | "en"
}

export interface GeneratedPlatformCopy {
  platform: SocialPlatformId
  title: string
  body: string
  tags: string[]
  aiLabeled: boolean
  profileId: string | null
}

export interface CreatePublishBatchInput {
  profileId?: string | null
  projectId?: string | null
  outputId?: string | null
  localVideoPath?: string | null
  coverPath?: string | null
  copies: Array<{
    platform: SocialPlatformId
    title: string
    body: string
    tags?: string[]
    aiLabeled?: boolean
  }>
}

export interface ScanWatchlistResult {
  accountId: string
  platform: SocialPlatformId
  scannedCount: number
  newItems: ViralItem[]
  needsLogin: boolean
  captchaDetected: boolean
  error?: string
}

export interface PublishPrefillResult {
  ok: boolean
  publicationId: string
  platform: SocialPlatformId | null
  via: "extension" | "external" | "none"
  status: PublicationStatus | null
  uploadUrl: string | null
  copiedToClipboard: boolean
  revealedFile: boolean
  fileAttached: boolean
  fieldsFilled: string[]
  needsLogin?: boolean
  captchaDetected?: boolean
  error?: string
}

export interface SyncCreatorMetricsResult {
  ok: boolean
  platform: SocialPlatformId
  fetchedCount: number
  matchedCount: number
  snapshots: MetricSnapshot[]
  needsLogin: boolean
  captchaDetected: boolean
  error?: string
}

export interface WeeklyDigestTopItem {
  publicationId: string
  platform: SocialPlatformId
  title: string
  views: number
  likes: number
  bookmarks: number
  saveRatio: number
  velocityHint: number
}

export interface WeeklyDigest {
  publishedCount: number
  measuredCount: number
  totalViews: number
  totalLikes: number
  totalBookmarks: number
  totalComments: number
  avgSaveRatio: number
  bestPlatform: SocialPlatformId | null
  topPublications: WeeklyDigestTopItem[]
  tips: string[]
}

export interface OpsOverview {
  extensionConnected: boolean
  platformStatuses: Record<SocialPlatformId, boolean>
  counts: {
    profiles: number
    watchlist: number
    viralItems: number
    viralNew: number
    viralSaved: number
    publications: number
    draft: number
    prefilled: number
    awaitingUser: number
    published: number
    failed: number
  }
  defaultProfile: CreatorProfile | null
  platforms: typeof SOCIAL_PLATFORMS
  weeklyDigest: WeeklyDigest
}

function guessVideoMimeType(filePath: string): string {
  switch (extname(filePath).toLowerCase()) {
    case ".mov":
      return "video/quicktime"
    case ".webm":
      return "video/webm"
    case ".mkv":
      return "video/x-matroska"
    case ".m4v":
      return "video/x-m4v"
    default:
      return "video/mp4"
  }
}

function guessImageMimeType(filePath: string): string {
  switch (extname(filePath).toLowerCase()) {
    case ".png":
      return "image/png"
    case ".webp":
      return "image/webp"
    case ".gif":
      return "image/gif"
    default:
      return "image/jpeg"
  }
}

function normalizeUrlForMatch(raw: string | null | undefined): string {
  if (!raw) return ""
  const trimmed = raw.trim()
  if (!trimmed) return ""
  try {
    const u = new URL(trimmed)
    const host = u.hostname.toLowerCase().replace(/^www\./, "")
    const path = u.pathname.replace(/\/+$/, "")
    if ((host === "youtube.com" || host === "m.youtube.com") && path === "/watch") {
      const videoId = u.searchParams.get("v")
      if (videoId) return `youtube.com/watch?v=${videoId}`
    }
    return `${host}${path}`
  } catch {
    return trimmed.toLowerCase().replace(/\/+$/, "")
  }
}

function formatClipboardText(pub: Pick<PublicationRecord, "title" | "body" | "tags">): string {
  const title = pub.title.trim()
  const body = pub.body.trim()
  const missingTags = pub.tags
    .map((t) => t.replace(/^#+/, "").trim())
    .filter((t) => t && !body.toLowerCase().includes(`#${t.toLowerCase()}`))
    .map((t) => `#${t}`)
  const parts: string[] = []
  if (title && !body.startsWith(title)) {
    parts.push(title)
  }
  if (body) {
    parts.push(body)
  }
  if (missingTags.length > 0) {
    parts.push(missingTags.join(" "))
  }
  return parts.join("\n\n").trim()
}

function inferHookType(title: string): string {
  if (/[？?]|为什么|怎么|如何|what|why|how/i.test(title)) return "question_hook"
  if (/\d+\s*(个|步|招|天|小时|tips|ways|steps|mins)/i.test(title)) return "listicle_hook"
  if (/别再|千万别|stop|avoid|踩坑|避坑/i.test(title)) return "contrarian_hook"
  if (/实测|测评|对比|vs|tested|review/i.test(title)) return "proof_hook"
  return "direct_value"
}

function buildHookBreakdown(item: {
  title: string
  snippet?: string
  views: number
  likes: number
  bookmarks: number
}): ViralHookBreakdown {
  const saveRatio = computeSaveRatio(item.bookmarks, item.likes)
  const hookType = inferHookType(item.title)
  const openingLine = (item.snippet?.split(/\n|[。！？.!?]/)[0] || item.title).trim().slice(0, 120)
  const coreValue = item.snippet?.trim().slice(0, 180) || item.title
  const whyItWorked =
    saveRatio >= 0.4
      ? `高收藏比（${saveRatio}），说明内容具备强工具性与复看价值。`
      : item.views > 0
        ? `播放与互动动能突出，标题采用 ${hookType} 结构直击痛点。`
        : `结构清晰的 ${hookType} 切入点，适合快速二创验证。`
  return {
    hookType,
    openingLine,
    coreValue,
    ctaPattern: saveRatio >= 0.4 ? "收藏备用 + 评论区索取模板" : "关注获取后续拆解",
    whyItWorked,
  }
}

function buildComposerPrompt(params: {
  platform: SocialPlatformId
  title: string
  author: string
  hook: ViralHookBreakdown
  profile: CreatorProfile | null
}): string {
  const spec = getSocialPlatformSpec(params.platform)
  const platformName = spec?.nameZh ?? params.platform
  const niche = params.profile?.niche ?? "AI 视频创作与增长"
  const audience = params.profile?.audience ?? "内容创作者与独立产品团队"
  const tone = params.profile?.toneGuidelines ?? "直接干货、节奏紧凑"
  const cta = params.profile?.ctaGoal ?? "引导收藏和关注"
  return [
    `参考 ${platformName} 高热作品《${params.title}》（作者：${params.author}）制作一条原创短视频。`,
    `切入钩子：${params.hook.hookType} — 「${params.hook.openingLine}」。`,
    `核心价值：围绕「${niche}」领域重构内容，面向「${audience}」。`,
    `表达风格：${tone}。`,
    `画幅建议：${spec?.aspectRatioHint ?? "9:16"}，结尾目标：${cta}。`,
    `要求：禁止照搬原文，必须给出自己的案例或实操步骤。`,
  ].join("\n")
}

export class OpsService {
  private readonly store: OpsStore
  private readonly bridge: OpsExtensionBridgeLike
  private readonly copyText?: (text: string) => void
  private readonly openExternal?: (url: string) => void
  private readonly revealInFinder?: (filePath: string) => void
  private readonly fileExists: (filePath: string) => boolean

  constructor(deps: OpsServiceDeps) {
    this.store = deps.store
    this.bridge = deps.bridge
    this.copyText = deps.copyText
    this.openExternal = deps.openExternal
    this.revealInFinder = deps.revealInFinder
    this.fileExists = deps.fileExists ?? existsSync
  }

  // --- Creator Profiles --------------------------------------------------

  listProfiles(): CreatorProfile[] {
    return this.store.listProfiles()
  }

  getProfile(id: string): CreatorProfile | null {
    return this.store.getProfile(id)
  }

  getDefaultProfile(): CreatorProfile | null {
    return this.store.getDefaultProfile()
  }

  upsertProfile(input: CreatorProfileInput): CreatorProfile {
    return this.store.upsertProfile(input)
  }

  setDefaultProfile(id: string): CreatorProfile | null {
    return this.store.setDefaultProfile(id)
  }

  removeProfile(id: string): void {
    this.store.removeProfile(id)
  }

  // --- Watchlist & Viral Scout -------------------------------------------

  listWatchlist(profileId?: string): WatchlistAccount[] {
    return this.store.listWatchlist(profileId)
  }

  getWatchlistAccount(id: string): WatchlistAccount | null {
    return this.store.getWatchlistAccount(id)
  }

  upsertWatchlist(input: WatchlistAccountInput): WatchlistAccount {
    return this.store.upsertWatchlist(input)
  }

  removeWatchlist(id: string): void {
    this.store.removeWatchlist(id)
  }

  async scanWatchlistAccount(accountId: string): Promise<ScanWatchlistResult> {
    const account = this.store.getWatchlistAccount(accountId)
    if (!account) {
      return {
        accountId,
        platform: "youtube",
        scannedCount: 0,
        newItems: [],
        needsLogin: false,
        captchaDetected: false,
        error: "Watchlist account not found",
      }
    }

    const spec = getSocialPlatformSpec(account.platform)
    if (!spec || !spec.supportsScout) {
      return {
        accountId,
        platform: account.platform,
        scannedCount: 0,
        newItems: [],
        needsLogin: false,
        captchaDetected: false,
        error: `Platform ${account.platform} does not support scouting`,
      }
    }

    if (!this.bridge.isConnected() || !this.bridge.scoutProfile) {
      return {
        accountId,
        platform: account.platform,
        scannedCount: 0,
        newItems: [],
        needsLogin: false,
        captchaDetected: false,
        error: "Browser extension is not connected",
      }
    }

    let scoutResult: Awaited<ReturnType<NonNullable<OpsExtensionBridgeLike["scoutProfile"]>>>
    try {
      scoutResult = await this.bridge.scoutProfile({
        platform: account.platform,
        profileUrl: account.profileUrl,
        maxResults: 15,
      })
    } catch (err) {
      return {
        accountId,
        platform: account.platform,
        scannedCount: 0,
        newItems: [],
        needsLogin: false,
        captchaDetected: false,
        error: err instanceof Error ? err.message : String(err),
      }
    }

    if (scoutResult.needsLogin || scoutResult.captchaDetected) {
      return {
        accountId,
        platform: account.platform,
        scannedCount: 0,
        newItems: [],
        needsLogin: Boolean(scoutResult.needsLogin),
        captchaDetected: Boolean(scoutResult.captchaDetected),
      }
    }

    const effectiveFollowers =
      typeof scoutResult.followerCount === "number" && scoutResult.followerCount > 0
        ? scoutResult.followerCount
        : account.followerCount

    if (typeof scoutResult.followerCount === "number" && scoutResult.followerCount > 0) {
      this.store.upsertWatchlist({
        id: account.id,
        profileId: account.profileId,
        platform: account.platform,
        handle: account.handle,
        displayName: account.displayName,
        profileUrl: account.profileUrl,
        followerCount: scoutResult.followerCount,
        category: account.category,
        enabled: account.enabled,
      })
    }

    const profile =
      (account.profileId ? this.store.getProfile(account.profileId) : null) ?? this.store.getDefaultProfile()
    const existingUrls = new Set(this.store.listViralItems({ platform: account.platform, limit: 500 }).map((i) => i.postUrl))
    const newItems: ViralItem[] = []

    for (const rawItem of scoutResult.items) {
      if (!rawItem.postUrl || !rawItem.title) continue
      const views = rawItem.views ?? 0
      const likes = rawItem.likes ?? 0
      const bookmarks = rawItem.bookmarks ?? 0
      const comments = rawItem.comments ?? 0
      const velocityScore = computeVelocityScore(views, effectiveFollowers, likes, bookmarks)
      const hookBreakdown = buildHookBreakdown({
        title: rawItem.title,
        snippet: rawItem.snippet,
        views,
        likes,
        bookmarks,
      })
      const author = rawItem.author || account.displayName || account.handle
      const composerPrompt = buildComposerPrompt({
        platform: account.platform,
        title: rawItem.title,
        author,
        hook: hookBreakdown,
        profile,
      })

      const wasExisting = existingUrls.has(rawItem.postUrl)
      const saved = this.store.upsertViralItem({
        watchlistId: account.id,
        platform: account.platform,
        postUrl: rawItem.postUrl,
        author,
        title: rawItem.title,
        publishedAt: rawItem.publishedAt ?? null,
        views,
        likes,
        bookmarks,
        comments,
        velocityScore,
        hookBreakdown,
        composerPrompt,
      })
      if (!wasExisting) {
        existingUrls.add(rawItem.postUrl)
        newItems.push(saved)
      }
    }

    this.store.touchWatchlistChecked(account.id)

    return {
      accountId,
      platform: account.platform,
      scannedCount: scoutResult.items.length,
      newItems,
      needsLogin: false,
      captchaDetected: false,
    }
  }

  listViralItems(opts?: { platform?: SocialPlatformId; status?: ViralItemStatus; limit?: number }): ViralItem[] {
    return this.store.listViralItems(opts)
  }

  updateViralItemStatus(id: string, status: ViralItemStatus): ViralItem | null {
    return this.store.updateViralItemStatus(id, status)
  }

  // --- Copy Adaptation & Publications ------------------------------------

  generatePlatformCopies(input: GeneratePlatformCopiesInput): GeneratedPlatformCopy[] {
    const profile = (input.profileId ? this.store.getProfile(input.profileId) : null) ?? this.store.getDefaultProfile()
    const mergedTags = normalizeHashtags(
      [...(input.baseTags ?? []), ...(profile?.keywords ?? [])],
      20,
    )

    return input.platforms.map((platform) => {
      const adapted = adaptCopyForPlatform({
        platform,
        sourceTitle: input.sourceTitle,
        sourceSummary: input.sourceSummary,
        tags: mergedTags,
        toneGuidelines: profile?.toneGuidelines,
        ctaGoal: profile?.ctaGoal,
        language: input.language,
      })
      return {
        platform,
        title: adapted.title,
        body: adapted.body,
        tags: adapted.tags,
        aiLabeled: adapted.aiLabeled,
        profileId: profile?.id ?? null,
      }
    })
  }

  listPublications(opts?: {
    platform?: SocialPlatformId
    status?: PublicationStatus
    projectId?: string
    limit?: number
  }): PublicationRecord[] {
    return this.store.listPublications(opts)
  }

  getPublication(id: string): PublicationRecord | null {
    return this.store.getPublication(id)
  }

  upsertPublication(input: PublicationInput): PublicationRecord {
    return this.store.upsertPublication(input)
  }

  patchPublication(id: string, patch: PublicationPatch): PublicationRecord | null {
    return this.store.patchPublication(id, patch)
  }

  removePublication(id: string): void {
    this.store.removePublication(id)
  }

  createPublishBatch(input: CreatePublishBatchInput): PublicationRecord[] {
    return input.copies.map((copy) => {
      const spec = getSocialPlatformSpec(copy.platform)
      return this.store.upsertPublication({
        profileId: input.profileId ?? null,
        projectId: input.projectId ?? null,
        outputId: input.outputId ?? null,
        localVideoPath: input.localVideoPath ?? null,
        coverPath: input.coverPath ?? null,
        platform: copy.platform,
        deliveryMode: spec?.defaultDeliveryMode ?? "extension_prefill",
        title: copy.title,
        body: copy.body,
        tags: copy.tags ?? [],
        aiLabeled: copy.aiLabeled ?? true,
        status: "draft",
      })
    })
  }

  async launchPublishPrefill(publicationId: string): Promise<PublishPrefillResult> {
    const pub = this.store.getPublication(publicationId)
    if (!pub) {
      return {
        ok: false,
        publicationId,
        platform: null,
        via: "none",
        status: null,
        uploadUrl: null,
        copiedToClipboard: false,
        revealedFile: false,
        fileAttached: false,
        fieldsFilled: [],
        error: "Publication not found",
      }
    }

    const spec = getSocialPlatformSpec(pub.platform)
    if (!spec) {
      return {
        ok: false,
        publicationId,
        platform: pub.platform,
        via: "none",
        status: pub.status,
        uploadUrl: null,
        copiedToClipboard: false,
        revealedFile: false,
        fileAttached: false,
        fieldsFilled: [],
        error: `Unsupported platform: ${pub.platform}`,
      }
    }

    const clipboardText = formatClipboardText(pub)
    let copiedToClipboard = false
    if (this.copyText) {
      try {
        this.copyText(clipboardText)
        copiedToClipboard = true
      } catch {
        copiedToClipboard = false
      }
    }

    const hasVideo = Boolean(pub.localVideoPath && this.fileExists(pub.localVideoPath))
    const hasCover = Boolean(pub.coverPath && this.fileExists(pub.coverPath))
    const effectiveUploadUrl =
      pub.platform === "x" && clipboardText
        ? `https://x.com/intent/post?text=${encodeURIComponent(clipboardText.slice(0, 1800))}`
        : spec.uploadUrl

    if (this.bridge.isConnected() && this.bridge.openPublishPrefill) {
      const videoMedia =
        hasVideo && pub.localVideoPath && this.bridge.registerOneTimeMedia
          ? this.bridge.registerOneTimeMedia(pub.localVideoPath, guessVideoMimeType(pub.localVideoPath))
          : null
      const coverMedia =
        hasCover && pub.coverPath && this.bridge.registerOneTimeMedia
          ? this.bridge.registerOneTimeMedia(pub.coverPath, guessImageMimeType(pub.coverPath))
          : null

      try {
        const res = await this.bridge.openPublishPrefill({
          platform: pub.platform,
          uploadUrl: effectiveUploadUrl,
          title: pub.title,
          body: pub.body,
          tags: pub.tags,
          aiLabeled: pub.aiLabeled,
          mediaUrl: videoMedia?.url,
          mediaFilename: videoMedia?.filename,
          mediaMimeType: videoMedia?.mimeType,
          coverUrl: coverMedia?.url,
          coverFilename: coverMedia?.filename,
          coverMimeType: coverMedia?.mimeType,
        })

        if (res.needsLogin || res.captchaDetected) {
          this.store.patchPublication(pub.id, { status: "prefilled" })
          return {
            ok: false,
            publicationId: pub.id,
            platform: pub.platform,
            via: "extension",
            status: "prefilled",
            uploadUrl: effectiveUploadUrl,
            copiedToClipboard,
            revealedFile: false,
            fileAttached: false,
            fieldsFilled: res.fieldsFilled ?? [],
            needsLogin: Boolean(res.needsLogin),
            captchaDetected: Boolean(res.captchaDetected),
            error: res.error,
          }
        }

        if (res.opened) {
          // Compliance: NEVER mark as "published" automatically. User must confirm after manual submit.
          this.store.patchPublication(pub.id, { status: "awaiting_user" })
          const reportedFields = Array.isArray(res.fieldsFilled) ? res.fieldsFilled : []
          if (reportedFields.length === 0) {
            console.info(
              `[ops:prefill:${pub.platform}] ${res.diagnostic || `attached=${Boolean(res.fileAttached)}; filled=none`}`,
            )
          }
          const effectiveFields =
            reportedFields.length > 0
              ? reportedFields
              : pub.platform === "x" && clipboardText
                ? ["body"]
                : []
          return {
            ok: true,
            publicationId: pub.id,
            platform: pub.platform,
            via: "extension",
            status: "awaiting_user",
            uploadUrl: effectiveUploadUrl,
            copiedToClipboard,
            revealedFile: false,
            fileAttached: Boolean(res.fileAttached),
            fieldsFilled: effectiveFields,
          }
        }
      } catch {
        // Fall through to external browser fallback.
      }
    }

    this.openExternal?.(effectiveUploadUrl)
    let revealedFile = false
    if (hasVideo && pub.localVideoPath && this.revealInFinder) {
      this.revealInFinder(pub.localVideoPath)
      revealedFile = true
    }

    this.store.patchPublication(pub.id, { status: "prefilled" })

    return {
      ok: true,
      publicationId: pub.id,
      platform: pub.platform,
      via: "external",
      status: "prefilled",
      uploadUrl: effectiveUploadUrl,
      copiedToClipboard,
      revealedFile,
      fileAttached: false,
      fieldsFilled: pub.platform === "x" && clipboardText ? ["body"] : [],
    }
  }

  // --- Metrics & Weekly Digest -------------------------------------------

  recordMetricSnapshot(input: MetricSnapshotInput): MetricSnapshot {
    return this.store.recordMetricSnapshot(input)
  }

  listMetricSnapshots(publicationId?: string, limit?: number): MetricSnapshot[] {
    return this.store.listMetricSnapshots(publicationId, limit)
  }

  async syncCreatorMetrics(platform: SocialPlatformId): Promise<SyncCreatorMetricsResult> {
    const spec = getSocialPlatformSpec(platform)
    if (!spec) {
      return {
        ok: false,
        platform,
        fetchedCount: 0,
        matchedCount: 0,
        snapshots: [],
        needsLogin: false,
        captchaDetected: false,
        error: `Unsupported platform: ${platform}`,
      }
    }

    if (!this.bridge.isConnected() || !this.bridge.readCreatorMetrics) {
      return {
        ok: false,
        platform,
        fetchedCount: 0,
        matchedCount: 0,
        snapshots: [],
        needsLogin: false,
        captchaDetected: false,
        error: "Browser extension is not connected",
      }
    }

    let result: Awaited<ReturnType<NonNullable<OpsExtensionBridgeLike["readCreatorMetrics"]>>>
    try {
      result = await this.bridge.readCreatorMetrics({
        platform,
        analyticsUrl: spec.analyticsUrl,
      })
    } catch (err) {
      return {
        ok: false,
        platform,
        fetchedCount: 0,
        matchedCount: 0,
        snapshots: [],
        needsLogin: false,
        captchaDetected: false,
        error: err instanceof Error ? err.message : String(err),
      }
    }

    if (result.needsLogin || result.captchaDetected) {
      return {
        ok: false,
        platform,
        fetchedCount: 0,
        matchedCount: 0,
        snapshots: [],
        needsLogin: Boolean(result.needsLogin),
        captchaDetected: Boolean(result.captchaDetected),
      }
    }

    if (result.items.length === 0 && result.diagnostic) {
      // Log non-sensitive page/API diagnostic to desktop main stdout for live DOM tuning.
      console.info(`[ops:syncCreatorMetrics:${platform}] 0 items (${result.diagnostic})`)
    }

    const pubs = this.store.listPublications({ platform, limit: 500 })
    const byUrl = new Map<string, PublicationRecord>()
    const byTitle = new Map<string, PublicationRecord>()
    for (const p of pubs) {
      const normalizedUrl = normalizeUrlForMatch(p.publishedUrl)
      if (normalizedUrl) byUrl.set(normalizedUrl, p)
      const normalizedTitle = p.title.trim().toLowerCase()
      if (normalizedTitle) byTitle.set(normalizedTitle, p)
    }

    const snapshots: MetricSnapshot[] = []
    const defaultProfileId = this.store.getDefaultProfile()?.id ?? null
    for (const item of result.items) {
      const rawTitle = (item.title ?? "").trim()
      const rawUrl = (item.postUrl ?? "").trim()
      if (!rawTitle && !rawUrl) continue

      const normalizedUrl = normalizeUrlForMatch(rawUrl)
      const normalizedTitle = rawTitle.toLowerCase()
      let matched =
        (normalizedUrl ? byUrl.get(normalizedUrl) : undefined) ??
        (normalizedTitle ? byTitle.get(normalizedTitle) : undefined)

      if (!matched) {
        matched = this.store.upsertPublication({
          profileId: defaultProfileId,
          platform,
          title: (rawTitle || rawUrl || "Untitled").slice(0, 300),
          body: "",
          status: "published",
          publishedUrl: rawUrl || null,
          notes: "Imported from creator studio",
          deliveryMode: spec.defaultDeliveryMode,
        })
        if (normalizedUrl) byUrl.set(normalizedUrl, matched)
        const importedTitle = matched.title.trim().toLowerCase()
        if (importedTitle) byTitle.set(importedTitle, matched)
      }

      snapshots.push(
        this.store.recordMetricSnapshot({
          publicationId: matched.id,
          windowTag: "manual",
          views: item.views ?? 0,
          likes: item.likes ?? 0,
          bookmarks: item.bookmarks ?? 0,
          comments: item.comments ?? 0,
          shares: item.shares ?? 0,
          rawJson: JSON.stringify(item),
        }),
      )
    }

    return {
      ok: true,
      platform,
      fetchedCount: result.items.length,
      matchedCount: snapshots.length,
      snapshots,
      needsLogin: false,
      captchaDetected: false,
    }
  }

  getOverview(): OpsOverview {
    const profiles = this.store.listProfiles()
    const watchlist = this.store.listWatchlist()
    const viralItems = this.store.listViralItems({ limit: 500 })
    const publications = this.store.listPublications({ limit: 500 })
    const latestMetrics = this.store.latestMetricByPublication()
    const rawStatuses = this.bridge.getPlatformStatuses?.() ?? {}

    const platformStatuses = {} as Record<SocialPlatformId, boolean>
    for (const id of ALL_SOCIAL_PLATFORMS) {
      platformStatuses[id] = Boolean(rawStatuses[id])
    }

    const statusCounts = {
      draft: 0,
      prefilled: 0,
      awaitingUser: 0,
      published: 0,
      failed: 0,
    }
    for (const pub of publications) {
      if (pub.status === "draft") statusCounts.draft++
      else if (pub.status === "prefilled") statusCounts.prefilled++
      else if (pub.status === "awaiting_user") statusCounts.awaitingUser++
      else if (pub.status === "published") statusCounts.published++
      else if (pub.status === "failed") statusCounts.failed++
    }

    const viralNew = viralItems.filter((v) => v.status === "new").length
    const viralSaved = viralItems.filter((v) => v.status === "saved").length

    const weeklyDigest = this.buildWeeklyDigest(publications, latestMetrics)

    return {
      extensionConnected: this.bridge.isConnected(),
      platformStatuses,
      counts: {
        profiles: profiles.length,
        watchlist: watchlist.length,
        viralItems: viralItems.length,
        viralNew,
        viralSaved,
        publications: publications.length,
        ...statusCounts,
      },
      defaultProfile: this.store.getDefaultProfile(),
      platforms: SOCIAL_PLATFORMS,
      weeklyDigest,
    }
  }

  private buildWeeklyDigest(
    publications: PublicationRecord[],
    latestMetrics: Record<string, MetricSnapshot>,
  ): WeeklyDigest {
    let totalViews = 0
    let totalLikes = 0
    let totalBookmarks = 0
    let totalComments = 0
    let measuredCount = 0
    let saveRatioSum = 0
    const viewsByPlatform = new Map<SocialPlatformId, number>()
    const topCandidates: WeeklyDigestTopItem[] = []

    for (const pub of publications) {
      const snap = latestMetrics[pub.id]
      if (!snap) continue
      measuredCount++
      totalViews += snap.views
      totalLikes += snap.likes
      totalBookmarks += snap.bookmarks
      totalComments += snap.comments
      const saveRatio = computeSaveRatio(snap.bookmarks, snap.likes)
      saveRatioSum += saveRatio
      viewsByPlatform.set(pub.platform, (viewsByPlatform.get(pub.platform) ?? 0) + snap.views)
      topCandidates.push({
        publicationId: pub.id,
        platform: pub.platform,
        title: pub.title,
        views: snap.views,
        likes: snap.likes,
        bookmarks: snap.bookmarks,
        saveRatio,
        velocityHint: computeVelocityScore(snap.views, null, snap.likes, snap.bookmarks),
      })
    }

    topCandidates.sort((a, b) => b.views - a.views || b.saveRatio - a.saveRatio)

    let bestPlatform: SocialPlatformId | null = null
    let bestPlatformViews = -1
    for (const [plat, views] of viewsByPlatform.entries()) {
      if (views > bestPlatformViews) {
        bestPlatformViews = views
        bestPlatform = plat
      }
    }

    const avgSaveRatio = measuredCount > 0 ? Math.round((saveRatioSum / measuredCount) * 100) / 100 : 0
    const tips: string[] = []
    if (measuredCount === 0) {
      tips.push("发布后记得回填链接并记录 24h / 72h 数据快照，系统才能给出复盘建议。")
    } else {
      if (bestPlatform) {
        const spec = getSocialPlatformSpec(bestPlatform)
        tips.push(`当前播放表现最优平台是 ${spec?.nameZh ?? bestPlatform}，建议下一轮优先复用该平台的开头钩子。`)
      }
      if (avgSaveRatio >= 0.35) {
        tips.push(`平均藏赞比达 ${avgSaveRatio}，清单/工作流类内容认可度高，适合继续产出系列化模板。`)
      } else if (totalViews > 0) {
        tips.push("藏赞比偏低，可在前 3 秒明确可复用的收获点，并在结尾加入收藏引导。")
      }
      const top = topCandidates[0]
      if (top && top.views > 0) {
        tips.push(`表现最佳作品：《${top.title}》（${top.views} 播放 / ${top.bookmarks} 收藏），建议衍生 1-2 个姊妹选题。`)
      }
    }

    return {
      publishedCount: publications.filter((p) => p.status === "published").length,
      measuredCount,
      totalViews,
      totalLikes,
      totalBookmarks,
      totalComments,
      avgSaveRatio,
      bestPlatform,
      topPublications: topCandidates.slice(0, 5),
      tips,
    }
  }
}
