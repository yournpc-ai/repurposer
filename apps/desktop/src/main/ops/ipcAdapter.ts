import type { NextTopicSuggestion } from "./ai"
import type { ProjectOutputSummary, StagedCloudOutput } from "./cloudStaging"
import {
  ALL_SOCIAL_PLATFORMS,
  getSocialPlatformSpec,
  isSocialPlatformId,
  type SocialPlatformId,
} from "./platforms"
import type { OpsService, WeeklyDigest } from "./service"
import {
  DEFAULT_CREATOR_GUARDRAILS,
  type CreatorGuardrailConfig,
  type CreatorProfile,
  type GuardrailPolicyMode,
  type MetricSnapshot,
  type MetricWindowTag,
  type PublicationRecord,
  type PublicationStatus,
  type PublishDeliveryMode,
  type ViralItem,
  type ViralItemStatus,
  type WatchlistAccount,
} from "./store"

/**
 * Renderer-facing Creator Ops DTOs matching `apps/web/src/lib/opsTypes.ts` 1:1.
 * Keeps the domain layer (`OpsStore` / `OpsService`) clean while guaranteeing
 * validated, strictly shaped payloads across the Electron IPC boundary.
 */
export type RendererGuardrailPolicyMode = GuardrailPolicyMode
export type RendererCreatorGuardrailConfig = CreatorGuardrailConfig
export type RendererProjectOutputSummary = ProjectOutputSummary
export type RendererStagedCloudOutput = StagedCloudOutput
export type RendererNextTopicSuggestion = NextTopicSuggestion

export interface RendererAiReviewResult {
  summaryText: string
  suggestions: RendererNextTopicSuggestion[]
  updatedAt: string
}

export interface RendererBatchPrefillResult {
  total: number
  openedCount: number
  blockedCount: number
  results: RendererPublishPrefillResult[]
}

export interface RendererSyncAllMetricsResult {
  syncedCount: number
  promotedCount: number
  checkedPlatforms: SocialPlatformId[]
}

export interface RendererCreatorProfile {
  id: string
  name: string
  niche: string
  targetAudience: string
  toneRules: string
  ctaGoal: string
  playbookMarkdown: string
  linkedDocIds: string[]
  keywords: string[]
  bannedWords: string[]
  guardrails: RendererCreatorGuardrailConfig
  primaryPlatforms: SocialPlatformId[]
  isDefault: boolean
  isBuiltin?: boolean
  createdAt: string
  updatedAt: string
}

export interface RendererCreatorProfileInput {
  id?: string
  name: string
  niche?: string
  targetAudience?: string
  toneRules?: string
  ctaGoal?: string
  playbookMarkdown?: string
  linkedDocIds?: string[]
  keywords?: string[]
  bannedWords?: string[]
  guardrails?: Partial<RendererCreatorGuardrailConfig>
  primaryPlatforms?: SocialPlatformId[]
  isDefault?: boolean
}

export interface RendererWatchlistAccount {
  id: string
  profileId: string | null
  platform: SocialPlatformId
  handle: string
  displayName: string
  profileUrl: string
  followerCount: number | null
  category: string | null
  enabled: boolean
  cronExpr: string | null
  nextRunAt: string | null
  lastScannedAt: string | null
  lastError: string | null
  createdAt: string
  updatedAt: string
}

export interface RendererWatchlistAccountInput {
  id?: string
  profileId?: string | null
  platform: SocialPlatformId
  handle: string
  displayName?: string
  profileUrl: string
  followerCount?: number | null
  category?: string | null
  enabled?: boolean
  cronExpr?: string | null
  nextRunAt?: string | null
}

export interface RendererViralHookBreakdown {
  openingHook: string
  pacingStructure: string
  takeaway: string
}

export type RendererViralItemStatus = "new" | "saved" | "filmed" | "dismissed"

export interface RendererViralItem {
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
  hookBreakdown: RendererViralHookBreakdown | null
  composerPrompt: string
  status: RendererViralItemStatus
  projectId: string | null
  createdAt: string
  updatedAt: string
}

export type RendererPublishDeliveryMode = "extension_prefill" | "manual_upload" | "external"

export interface RendererMetricSnapshot {
  id: string
  publicationId: string
  platform: SocialPlatformId
  windowTag: MetricWindowTag
  views: number | null
  likes: number | null
  bookmarks: number | null
  comments: number | null
  shares: number | null
  completionRate: number | null
  notes: string | null
  capturedAt: string
}

export interface RendererMetricSnapshotInput {
  publicationId: string
  platform?: SocialPlatformId
  windowTag: MetricWindowTag
  views?: number | null
  likes?: number | null
  bookmarks?: number | null
  comments?: number | null
  shares?: number | null
  completionRate?: number | null
  notes?: string | null
}

export interface RendererPublicationRecord {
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
  deliveryMode: RendererPublishDeliveryMode
  status: PublicationStatus
  publishedUrl: string | null
  publishedAt: string | null
  notes: string | null
  latestMetrics?: RendererMetricSnapshot | null
  createdAt: string
  updatedAt: string
}

export interface RendererPublicationPatch {
  title?: string
  body?: string
  tags?: string[]
  aiLabeled?: boolean
  localVideoPath?: string | null
  coverPath?: string | null
  deliveryMode?: RendererPublishDeliveryMode
  status?: PublicationStatus
  publishedUrl?: string | null
  publishedAt?: string | null
  notes?: string | null
}

export interface RendererOpsOverview {
  watchlistCount: number
  pendingViralCount: number
  publishedCount: number
  draftCount: number
  totalViews: number
  activeProfileId: string | null
  weeklyDigest: string
  platformBreakdown: Array<{
    platform: SocialPlatformId
    published: number
    views: number
    likes: number
  }>
}

export interface RendererGeneratedPlatformCopy {
  platform: SocialPlatformId
  title: string
  body: string
  tags: string[]
  aiLabeled: boolean
  aspectRatioHint?: string
}

export interface RendererPublishPrefillResult {
  ok: boolean
  publication: RendererPublicationRecord | null
  via: "extension" | "external" | "clipboard"
  uploadUrl?: string
  fileAttached?: boolean
  fieldsFilled?: string[]
  needsLogin?: boolean
  captchaDetected?: boolean
  error?: string
}

export interface RendererScanWatchlistResult {
  accountId: string
  foundCount: number
  insertedCount: number
  needsLogin?: boolean
  captchaDetected?: boolean
  error?: string
}

export interface RendererSyncMetricsResult {
  syncedCount: number
  promotedCount?: number
  needsLogin?: boolean
  captchaDetected?: boolean
  error?: string
}

export interface OpsIpcBridge {
  getOverview(lang?: unknown): RendererOpsOverview
  listProfiles(): RendererCreatorProfile[]
  upsertProfile(raw: unknown): RendererCreatorProfile
  setDefaultProfile(id: unknown): RendererCreatorProfile | null
  removeProfile(id: unknown): void
  listWatchlist(profileId?: unknown): RendererWatchlistAccount[]
  upsertWatchlist(raw: unknown): RendererWatchlistAccount
  removeWatchlist(id: unknown): void
  scanWatchlistAccount(id: unknown, opts?: unknown): Promise<RendererScanWatchlistResult>
  listViralItems(opts?: unknown): RendererViralItem[]
  updateViralItemStatus(id: unknown, status: unknown): RendererViralItem | null
  patchViralItem(id: unknown, rawPatch: unknown): RendererViralItem | null
  listProjectOutputs(projectId: unknown): Promise<RendererProjectOutputSummary[]>
  stageCloudOutput(raw: unknown): Promise<RendererStagedCloudOutput>
  generatePlatformCopies(raw: unknown): Promise<RendererGeneratedPlatformCopy[]>
  refinePlatformCopy(raw: unknown): Promise<RendererGeneratedPlatformCopy>
  listPublications(opts?: unknown): RendererPublicationRecord[]
  createPublishBatch(raw: unknown): RendererPublicationRecord[]
  updatePublication(id: unknown, rawPatch: unknown): RendererPublicationRecord | null
  removePublication(id: unknown): void
  launchPublishPrefill(id: unknown): Promise<RendererPublishPrefillResult>
  launchBatchPrefill(raw: unknown): Promise<RendererBatchPrefillResult>
  listMetricSnapshots(publicationId?: unknown, limit?: unknown): RendererMetricSnapshot[]
  recordMetricSnapshot(raw: unknown): RendererMetricSnapshot
  syncCreatorMetrics(platform: unknown): Promise<RendererSyncMetricsResult>
  syncAllCreatorMetrics(): Promise<RendererSyncAllMetricsResult>
  generateAiReview(raw?: unknown): Promise<RendererAiReviewResult>
}

const VALID_WINDOWS: readonly MetricWindowTag[] = ["24h", "72h", "7d", "manual"]
const VALID_PUB_STATUSES: readonly PublicationStatus[] = [
  "draft",
  "prefilled",
  "awaiting_user",
  "published",
  "failed",
]

function fail(msg: string): never {
  throw new Error(msg)
}

function reqStr(v: unknown, name: string, maxLen = 4000): string {
  if (typeof v !== "string") fail(`Invalid ${name}`)
  const trimmed = v.trim()
  if (!trimmed || trimmed.length > maxLen) fail(`Invalid ${name}`)
  return trimmed
}

function optStr(v: unknown, maxLen = 8000): string | undefined {
  if (v === undefined || v === null) return undefined
  if (typeof v !== "string") fail("Expected string")
  return v.trim().slice(0, maxLen)
}

function optNullableStr(v: unknown, maxLen = 8000): string | null | undefined {
  if (v === undefined) return undefined
  if (v === null) return null
  if (typeof v !== "string") fail("Expected string or null")
  const trimmed = v.trim()
  return trimmed ? trimmed.slice(0, maxLen) : null
}

function optInt(v: unknown): number | null | undefined {
  if (v === undefined) return undefined
  if (v === null || v === "") return null
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) fail("Expected non-negative number")
  return Math.round(v)
}

function optFloat(v: unknown): number | null | undefined {
  if (v === undefined) return undefined
  if (v === null || v === "") return null
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) fail("Expected non-negative number")
  return v
}

function parsePlatform(v: unknown): SocialPlatformId {
  if (!isSocialPlatformId(v)) fail(`Invalid platform: ${String(v)}`)
  return v
}

function mapProfile(p: CreatorProfile): RendererCreatorProfile {
  return {
    id: p.id,
    name: p.name,
    niche: p.niche,
    targetAudience: p.audience,
    toneRules: p.toneGuidelines,
    ctaGoal: p.ctaGoal,
    playbookMarkdown: p.playbookMarkdown ?? "",
    linkedDocIds: p.linkedDocIds ?? [],
    keywords: p.keywords,
    bannedWords: p.bannedWords,
    guardrails: p.guardrails ?? DEFAULT_CREATOR_GUARDRAILS,
    primaryPlatforms: p.platforms,
    isDefault: p.isDefault,
    isBuiltin: p.id === "preset-rookie-growth",
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  }
}

function mapWatchlist(w: WatchlistAccount, lastError: string | null = null): RendererWatchlistAccount {
  return {
    id: w.id,
    profileId: w.profileId,
    platform: w.platform,
    handle: w.handle,
    displayName: w.displayName,
    profileUrl: w.profileUrl,
    followerCount: w.followerCount,
    category: w.category || null,
    enabled: w.enabled,
    cronExpr: w.cronExpr,
    nextRunAt: w.nextRunAt,
    lastScannedAt: w.lastCheckedAt,
    lastError,
    createdAt: w.createdAt,
    updatedAt: w.updatedAt,
  }
}

function toRendererViralStatus(s: ViralItemStatus): RendererViralItemStatus {
  return s === "produced" ? "filmed" : s
}

function toStoreViralStatus(s: unknown): ViralItemStatus {
  if (s === "filmed" || s === "produced") return "produced"
  if (s === "new" || s === "saved" || s === "dismissed") return s
  fail(`Invalid viral status: ${String(s)}`)
}

function mapViralItem(v: ViralItem, profileId: string | null): RendererViralItem {
  const hb = v.hookBreakdown
  const hookBreakdown: RendererViralHookBreakdown | null = hb
    ? {
        openingHook: [hb.hookType, hb.openingLine].filter(Boolean).join(" · ") || v.title,
        pacingStructure: [hb.coreValue, hb.ctaPattern].filter(Boolean).join(" → "),
        takeaway: hb.whyItWorked || "",
      }
    : null
  return {
    id: v.id,
    watchlistAccountId: v.watchlistId,
    profileId,
    platform: v.platform,
    externalId: null,
    authorHandle: v.author,
    authorName: v.author || null,
    title: v.title,
    sourceUrl: v.postUrl,
    thumbnailUrl: null,
    publishedAt: v.publishedAt,
    views: v.views,
    likes: v.likes,
    bookmarks: v.bookmarks,
    comments: v.comments,
    velocityScore: v.velocityScore,
    hookBreakdown,
    composerPrompt: v.composerPrompt,
    status: toRendererViralStatus(v.status),
    projectId: v.projectId,
    createdAt: v.createdAt,
    updatedAt: v.updatedAt,
  }
}

function toRendererDeliveryMode(mode: PublishDeliveryMode): RendererPublishDeliveryMode {
  if (mode === "extension_prefill") return "extension_prefill"
  return "external"
}

function toStoreDeliveryMode(mode: unknown): PublishDeliveryMode | undefined {
  if (mode === undefined) return undefined
  if (mode === "extension_prefill" || mode === "official_api" || mode === "qr_handoff") return mode
  if (mode === "manual_upload" || mode === "external") return "extension_prefill"
  fail(`Invalid deliveryMode: ${String(mode)}`)
}

function mapSnapshot(s: MetricSnapshot, platform: SocialPlatformId): RendererMetricSnapshot {
  return {
    id: s.id,
    publicationId: s.publicationId,
    platform,
    windowTag: s.windowTag,
    views: s.views,
    likes: s.likes,
    bookmarks: s.bookmarks,
    comments: s.comments,
    shares: s.shares,
    completionRate: s.completionRate,
    notes: s.notes,
    capturedAt: s.capturedAt,
  }
}

function mapPublication(
  p: PublicationRecord,
  latestMetric: MetricSnapshot | undefined,
): RendererPublicationRecord {
  return {
    id: p.id,
    batchId: p.batchId,
    profileId: p.profileId,
    projectId: p.projectId,
    outputId: p.outputId,
    platform: p.platform,
    title: p.title,
    body: p.body,
    tags: p.tags,
    aiLabeled: p.aiLabeled,
    localVideoPath: p.localVideoPath,
    coverPath: p.coverPath,
    deliveryMode: toRendererDeliveryMode(p.deliveryMode),
    status: p.status,
    publishedUrl: p.publishedUrl,
    publishedAt: p.publishedAt,
    notes: p.notes,
    latestMetrics: latestMetric ? mapSnapshot(latestMetric, p.platform) : null,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  }
}

export function formatWeeklyDigestText(digest: WeeklyDigest): string {
  const lines: string[] = []
  lines.push(
    `已发布 ${digest.publishedCount} 条作品（${digest.measuredCount} 条已有指标），累计播放 ${digest.totalViews.toLocaleString()} · 点赞 ${digest.totalLikes.toLocaleString()} · 收藏 ${digest.totalBookmarks.toLocaleString()} · 评论 ${digest.totalComments.toLocaleString()}。`,
  )
  if (digest.bestPlatform) {
    const spec = getSocialPlatformSpec(digest.bestPlatform)
    lines.push(`表现最佳平台：${spec?.nameZh ?? digest.bestPlatform}（平均收藏点赞比 ${digest.avgSaveRatio}）。`)
  }
  if (digest.topPublications.length > 0) {
    lines.push("")
    lines.push("高表现作品：")
    for (const item of digest.topPublications.slice(0, 3)) {
      const spec = getSocialPlatformSpec(item.platform)
      lines.push(
        `- [${spec?.nameZh ?? item.platform}] ${item.title}（播放 ${item.views.toLocaleString()} · 收藏 ${item.bookmarks.toLocaleString()}）`,
      )
    }
  }
  if (digest.tips.length > 0) {
    lines.push("")
    lines.push("下轮选题建议：")
    for (const tip of digest.tips) {
      lines.push(`- ${tip}`)
    }
  }
  return lines.join("\n")
}

export function createOpsIpcAdapter(ops: OpsService): OpsIpcBridge {
  const lastScanErrors = new Map<string, string | null>()

  const getPubPlatformMap = () => {
    const pubs = ops.listPublications({ limit: 500 })
    const map = new Map<string, SocialPlatformId>()
    for (const p of pubs) map.set(p.id, p.platform)
    return { pubs, map }
  }

  return {
    getOverview(lang?: unknown): RendererOpsOverview {
      const resolvedLang: "zh" | "en" = lang === "en" ? "en" : "zh"
      const ov = ops.getOverview()
      const pubs = ops.listPublications({ limit: 500 })
      const latestMap = ops.store.latestMetricByPublication()

      const breakdownMap = new Map<
        SocialPlatformId,
        { platform: SocialPlatformId; published: number; views: number; likes: number }
      >()
      for (const pub of pubs) {
        if (pub.status !== "published") continue
        const bucket = breakdownMap.get(pub.platform) ?? {
          platform: pub.platform,
          published: 0,
          views: 0,
          likes: 0,
        }
        bucket.published += 1
        const snap = latestMap[pub.id]
        if (snap) {
          bucket.views += snap.views
          bucket.likes += snap.likes
        }
        breakdownMap.set(pub.platform, bucket)
      }

      const cachedAi = ops.store.getAiReview(resolvedLang)
      const weeklyDigest = cachedAi?.summaryText || ops.formatLocalizedDigest(ov.weeklyDigest, resolvedLang)

      return {
        watchlistCount: ov.counts.watchlist,
        pendingViralCount: ov.counts.viralNew + ov.counts.viralSaved,
        publishedCount: ov.counts.published,
        draftCount: ov.counts.draft + ov.counts.prefilled + ov.counts.awaitingUser,
        totalViews: ov.weeklyDigest.totalViews,
        activeProfileId: ov.defaultProfile?.id ?? null,
        weeklyDigest,
        platformBreakdown: Array.from(breakdownMap.values()),
      }
    },

    listProfiles(): RendererCreatorProfile[] {
      return ops.listProfiles().map(mapProfile)
    },

    upsertProfile(raw: unknown): RendererCreatorProfile {
      const v = (raw ?? {}) as Record<string, unknown>
      const name = reqStr(v.name, "name", 120)
      const keywords = Array.isArray(v.keywords)
        ? v.keywords.filter((k): k is string => typeof k === "string" && k.trim().length > 0).slice(0, 30)
        : undefined
      const bannedWords = Array.isArray(v.bannedWords)
        ? v.bannedWords.filter((k): k is string => typeof k === "string" && k.trim().length > 0).slice(0, 50)
        : undefined
      let guardrails: Partial<CreatorGuardrailConfig> | undefined
      if (v.guardrails && typeof v.guardrails === "object") {
        const g = v.guardrails as Record<string, unknown>
        const validMode = (m: unknown): GuardrailPolicyMode | undefined =>
          m === "enforce" || m === "monitor" || m === "off" ? m : undefined
        guardrails = {
          ...(validMode(g.aiDisclosure) ? { aiDisclosure: validMode(g.aiDisclosure) } : {}),
          ...(validMode(g.lengthLimit) ? { lengthLimit: validMode(g.lengthLimit) } : {}),
          ...(validMode(g.noHype) ? { noHype: validMode(g.noHype) } : {}),
        }
      }
      const rawPlatforms = Array.isArray(v.primaryPlatforms)
        ? v.primaryPlatforms
        : Array.isArray(v.platforms)
          ? v.platforms
          : undefined
      const platforms = rawPlatforms
        ? rawPlatforms.filter((p): p is SocialPlatformId => isSocialPlatformId(p))
        : undefined

      const linkedDocIds = Array.isArray(v.linkedDocIds)
        ? v.linkedDocIds
            .filter((k): k is string => typeof k === "string" && k.trim().length > 0)
            .map((k) => k.trim())
            .slice(0, 20)
        : undefined
      const playbookMarkdown =
        v.playbookMarkdown !== undefined ? optStr(v.playbookMarkdown, 50_000) ?? "" : undefined

      const saved = ops.upsertProfile({
        id: optStr(v.id, 128),
        name,
        niche: optStr(v.niche, 300) ?? "",
        audience: optStr(v.targetAudience ?? v.audience, 300) ?? "",
        toneGuidelines: optStr(v.toneRules ?? v.toneGuidelines, 1000) ?? "",
        ctaGoal: optStr(v.ctaGoal, 300) ?? "",
        ...(playbookMarkdown !== undefined ? { playbookMarkdown } : {}),
        ...(linkedDocIds !== undefined ? { linkedDocIds } : {}),
        keywords,
        bannedWords,
        guardrails,
        platforms: platforms && platforms.length > 0 ? platforms : undefined,
        isDefault: typeof v.isDefault === "boolean" ? v.isDefault : undefined,
      })
      return mapProfile(saved)
    },

    setDefaultProfile(id: unknown): RendererCreatorProfile | null {
      const saved = ops.setDefaultProfile(reqStr(id, "id", 128))
      return saved ? mapProfile(saved) : null
    },

    removeProfile(id: unknown): void {
      const targetId = reqStr(id, "id", 128)
      if (targetId === "preset-rookie-growth") {
        fail("Built-in profile cannot be deleted")
      }
      ops.removeProfile(targetId)
    },

    listWatchlist(profileId?: unknown): RendererWatchlistAccount[] {
      const pid = optStr(profileId, 128)
      return ops
        .listWatchlist(pid)
        .map((w) => mapWatchlist(w, lastScanErrors.get(w.id) ?? null))
    },

    upsertWatchlist(raw: unknown): RendererWatchlistAccount {
      const v = (raw ?? {}) as Record<string, unknown>
      const platform = parsePlatform(v.platform)
      const handle = reqStr(v.handle, "handle", 128)
      const profileUrl = reqStr(v.profileUrl, "profileUrl", 1024)
      const saved = ops.upsertWatchlist({
        id: optStr(v.id, 128),
        profileId: optNullableStr(v.profileId, 128) ?? null,
        platform,
        handle,
        displayName: optStr(v.displayName, 160) || handle,
        profileUrl,
        followerCount: optInt(v.followerCount) ?? null,
        category: optStr(v.category, 80) ?? "",
        enabled: typeof v.enabled === "boolean" ? v.enabled : true,
        ...(v.cronExpr !== undefined ? { cronExpr: optNullableStr(v.cronExpr, 64) ?? null } : {}),
        ...(v.nextRunAt !== undefined ? { nextRunAt: optNullableStr(v.nextRunAt, 64) ?? null } : {}),
      })
      return mapWatchlist(saved, lastScanErrors.get(saved.id) ?? null)
    },

    removeWatchlist(id: unknown): void {
      const targetId = reqStr(id, "id", 128)
      lastScanErrors.delete(targetId)
      ops.removeWatchlist(targetId)
    },

    async scanWatchlistAccount(id: unknown, opts?: unknown): Promise<RendererScanWatchlistResult> {
      const targetId = reqStr(id, "id", 128)
      const lang: "zh" | "en" =
        opts && typeof opts === "object" && (opts as { language?: unknown }).language === "en"
          ? "en"
          : "zh"
      const res = await ops.scanWatchlistAccount(targetId, { language: lang })
      lastScanErrors.set(targetId, res.error ?? null)
      return {
        accountId: res.accountId,
        foundCount: res.scannedCount,
        insertedCount: res.newItems.length,
        needsLogin: res.needsLogin || undefined,
        captchaDetected: res.captchaDetected || undefined,
        error: res.error,
      }
    },

    listViralItems(opts?: unknown): RendererViralItem[] {
      const v = (opts ?? {}) as Record<string, unknown>
      const platform = v.platform !== undefined && v.platform !== null ? parsePlatform(v.platform) : undefined
      const status =
        v.status !== undefined && v.status !== null ? toStoreViralStatus(v.status) : undefined
      const limit =
        typeof v.limit === "number" && Number.isFinite(v.limit)
          ? Math.max(1, Math.min(200, Math.round(v.limit)))
          : 100
      const wlById = new Map(ops.listWatchlist().map((w) => [w.id, w.profileId]))
      return ops
        .listViralItems({ platform, status, limit })
        .map((item) => mapViralItem(item, item.watchlistId ? (wlById.get(item.watchlistId) ?? null) : null))
    },

    updateViralItemStatus(id: unknown, status: unknown): RendererViralItem | null {
      const updated = ops.updateViralItemStatus(reqStr(id, "id", 128), toStoreViralStatus(status))
      if (!updated) return null
      const wl = updated.watchlistId ? ops.store.getWatchlistAccount(updated.watchlistId) : null
      return mapViralItem(updated, wl?.profileId ?? null)
    },

    patchViralItem(id: unknown, rawPatch: unknown): RendererViralItem | null {
      const targetId = reqStr(id, "id", 128)
      const v = (rawPatch ?? {}) as Record<string, unknown>
      const status = v.status !== undefined ? toStoreViralStatus(v.status) : undefined
      const projectId = v.projectId !== undefined ? optNullableStr(v.projectId, 128) : undefined
      const updated = ops.patchViralItem(targetId, { status, projectId })
      if (!updated) return null
      const wl = updated.watchlistId ? ops.store.getWatchlistAccount(updated.watchlistId) : null
      return mapViralItem(updated, wl?.profileId ?? null)
    },

    async listProjectOutputs(projectId: unknown): Promise<RendererProjectOutputSummary[]> {
      return ops.listProjectOutputs(reqStr(projectId, "projectId", 128))
    },

    async stageCloudOutput(raw: unknown): Promise<RendererStagedCloudOutput> {
      const v = (raw ?? {}) as Record<string, unknown>
      return ops.stageCloudOutput({
        projectId: reqStr(v.projectId, "projectId", 128),
        outputId: optNullableStr(v.outputId, 128) ?? null,
      })
    },

    async generatePlatformCopies(raw: unknown): Promise<RendererGeneratedPlatformCopy[]> {
      const v = (raw ?? {}) as Record<string, unknown>
      const sourceTitle = reqStr(v.sourceTitle, "sourceTitle", 400)
      const sourceSummary = optStr(v.sourceSummary, 8000) ?? ""
      const platforms = Array.isArray(v.platforms)
        ? v.platforms.filter((p): p is SocialPlatformId => isSocialPlatformId(p))
        : []
      if (platforms.length === 0) fail("Select at least one platform")
      const baseTags = Array.isArray(v.baseTags)
        ? v.baseTags.filter((t): t is string => typeof t === "string" && t.trim().length > 0).slice(0, 30)
        : undefined
      const language = v.language === "en" ? "en" : "zh"

      const copies = await ops.generatePlatformCopies({
        sourceTitle,
        sourceSummary,
        platforms,
        profileId: optStr(v.profileId, 128),
        baseTags,
        language,
      })
      return copies.map((c) => ({
        platform: c.platform,
        title: c.title,
        body: c.body,
        tags: c.tags,
        aiLabeled: c.aiLabeled,
        aspectRatioHint: getSocialPlatformSpec(c.platform)?.aspectRatioHint,
      }))
    },

    async refinePlatformCopy(raw: unknown): Promise<RendererGeneratedPlatformCopy> {
      const v = (raw ?? {}) as Record<string, unknown>
      const platform = parsePlatform(v.platform)
      const title = optStr(v.title, 400) ?? ""
      const body = optStr(v.body, 8000) ?? ""
      const tags = Array.isArray(v.tags)
        ? v.tags.filter((t): t is string => typeof t === "string" && t.trim().length > 0).slice(0, 30)
        : []
      const mode: "shorten" | "polish" = v.mode === "polish" ? "polish" : "shorten"
      const language: "zh" | "en" = v.language === "en" ? "en" : "zh"
      const c = await ops.refinePlatformCopy({
        platform,
        title,
        body,
        tags,
        profileId: optNullableStr(v.profileId, 128) ?? null,
        mode,
        language,
      })
      return {
        platform: c.platform,
        title: c.title,
        body: c.body,
        tags: c.tags,
        aiLabeled: c.aiLabeled,
        aspectRatioHint: getSocialPlatformSpec(c.platform)?.aspectRatioHint,
      }
    },

    listPublications(opts?: unknown): RendererPublicationRecord[] {
      const v = (opts ?? {}) as Record<string, unknown>
      const platform = v.platform !== undefined && v.platform !== null ? parsePlatform(v.platform) : undefined
      const status =
        v.status !== undefined && v.status !== null
          ? VALID_PUB_STATUSES.includes(v.status as PublicationStatus)
            ? (v.status as PublicationStatus)
            : fail("Invalid publication status")
          : undefined
      const limit =
        typeof v.limit === "number" && Number.isFinite(v.limit)
          ? Math.max(1, Math.min(200, Math.round(v.limit)))
          : 100
      const latestMap = ops.store.latestMetricByPublication()
      return ops
        .listPublications({ platform, status, limit })
        .map((p) => mapPublication(p, latestMap[p.id]))
    },

    createPublishBatch(raw: unknown): RendererPublicationRecord[] {
      const v = (raw ?? {}) as Record<string, unknown>
      if (!Array.isArray(v.copies) || v.copies.length === 0 || v.copies.length > ALL_SOCIAL_PLATFORMS.length) {
        fail("Invalid copies array")
      }
      const copies = v.copies.map((item) => {
        const c = (item ?? {}) as Record<string, unknown>
        return {
          platform: parsePlatform(c.platform),
          title: optStr(c.title, 400) ?? "",
          body: optStr(c.body, 8000) ?? "",
          tags: Array.isArray(c.tags)
            ? c.tags.filter((t): t is string => typeof t === "string" && t.trim().length > 0).slice(0, 30)
            : [],
          aiLabeled: typeof c.aiLabeled === "boolean" ? c.aiLabeled : true,
        }
      })
      const created = ops.createPublishBatch({
        batchId: optNullableStr(v.batchId, 128) ?? null,
        profileId: optNullableStr(v.profileId, 128) ?? null,
        projectId: optNullableStr(v.projectId, 128) ?? null,
        outputId: optNullableStr(v.outputId, 128) ?? null,
        localVideoPath: optNullableStr(v.localVideoPath, 2048) ?? null,
        coverPath: optNullableStr(v.coverPath, 2048) ?? null,
        copies,
      })
      return created.map((p) => mapPublication(p, undefined))
    },

    updatePublication(id: unknown, rawPatch: unknown): RendererPublicationRecord | null {
      const targetId = reqStr(id, "id", 128)
      const v = (rawPatch ?? {}) as Record<string, unknown>
      const status =
        v.status !== undefined
          ? VALID_PUB_STATUSES.includes(v.status as PublicationStatus)
            ? (v.status as PublicationStatus)
            : fail("Invalid status")
          : undefined
      const tags = Array.isArray(v.tags)
        ? v.tags.filter((t): t is string => typeof t === "string" && t.trim().length > 0).slice(0, 30)
        : undefined
      const updated = ops.patchPublication(targetId, {
        title: optStr(v.title, 400),
        body: optStr(v.body, 8000),
        tags,
        aiLabeled: typeof v.aiLabeled === "boolean" ? v.aiLabeled : undefined,
        localVideoPath: optNullableStr(v.localVideoPath, 2048),
        coverPath: optNullableStr(v.coverPath, 2048),
        deliveryMode: toStoreDeliveryMode(v.deliveryMode),
        status,
        publishedUrl: optNullableStr(v.publishedUrl, 2048),
        publishedAt: optNullableStr(v.publishedAt, 64),
        notes: optNullableStr(v.notes, 2000),
      })
      if (!updated) return null
      const latestMap = ops.store.latestMetricByPublication()
      return mapPublication(updated, latestMap[updated.id])
    },

    removePublication(id: unknown): void {
      ops.removePublication(reqStr(id, "id", 128))
    },

    async launchPublishPrefill(id: unknown): Promise<RendererPublishPrefillResult> {
      const targetId = reqStr(id, "id", 128)
      const res = await ops.launchPublishPrefill(targetId)
      const pub = ops.store.getPublication(targetId)
      const latestMap = ops.store.latestMetricByPublication()
      return {
        ok: res.ok,
        publication: pub ? mapPublication(pub, latestMap[pub.id]) : null,
        via: res.via === "none" ? "clipboard" : res.via,
        uploadUrl: res.uploadUrl ?? undefined,
        fileAttached: res.fileAttached,
        fieldsFilled: res.fieldsFilled,
        needsLogin: res.needsLogin,
        captchaDetected: res.captchaDetected,
        error: res.error,
      }
    },

    async launchBatchPrefill(raw: unknown): Promise<RendererBatchPrefillResult> {
      const v = (raw ?? {}) as Record<string, unknown>
      const batchId = optNullableStr(v.batchId, 128) ?? null
      const publicationIds = Array.isArray(v.publicationIds)
        ? v.publicationIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0).slice(0, 32)
        : undefined
      const res = await ops.launchBatchPrefill({ batchId, publicationIds })
      const latestMap = ops.store.latestMetricByPublication()
      return {
        total: res.total,
        openedCount: res.openedCount,
        blockedCount: res.blockedCount,
        results: res.results.map((r) => {
          const pub = ops.store.getPublication(r.publicationId)
          return {
            ok: r.ok,
            publication: pub ? mapPublication(pub, latestMap[pub.id]) : null,
            via: r.via === "none" ? "clipboard" : r.via,
            uploadUrl: r.uploadUrl ?? undefined,
            fileAttached: r.fileAttached,
            fieldsFilled: r.fieldsFilled,
            needsLogin: r.needsLogin,
            captchaDetected: r.captchaDetected,
            error: r.error,
          }
        }),
      }
    },

    listMetricSnapshots(publicationId?: unknown, limit?: unknown): RendererMetricSnapshot[] {
      const pid = optStr(publicationId, 128)
      const cap =
        typeof limit === "number" && Number.isFinite(limit)
          ? Math.max(1, Math.min(500, Math.round(limit)))
          : 200
      const { map } = getPubPlatformMap()
      return ops
        .listMetricSnapshots(pid, cap)
        .map((s) => mapSnapshot(s, map.get(s.publicationId) ?? "youtube"))
    },

    recordMetricSnapshot(raw: unknown): RendererMetricSnapshot {
      const v = (raw ?? {}) as Record<string, unknown>
      const publicationId = reqStr(v.publicationId, "publicationId", 128)
      const windowTag: MetricWindowTag = VALID_WINDOWS.includes(v.windowTag as MetricWindowTag)
        ? (v.windowTag as MetricWindowTag)
        : "manual"
      const snap = ops.recordMetricSnapshot({
        publicationId,
        windowTag,
        views: optInt(v.views) ?? 0,
        likes: optInt(v.likes) ?? 0,
        bookmarks: optInt(v.bookmarks) ?? 0,
        comments: optInt(v.comments) ?? 0,
        shares: optInt(v.shares) ?? 0,
        completionRate: optFloat(v.completionRate) ?? null,
        notes: optNullableStr(v.notes, 2000) ?? null,
      })
      const pub = ops.store.getPublication(publicationId)
      return mapSnapshot(snap, pub?.platform ?? (isSocialPlatformId(v.platform) ? v.platform : "youtube"))
    },

    async syncCreatorMetrics(platform: unknown): Promise<RendererSyncMetricsResult> {
      const res = await ops.syncCreatorMetrics(parsePlatform(platform))
      return {
        syncedCount: res.matchedCount,
        promotedCount: res.promotedCount,
        needsLogin: res.needsLogin || undefined,
        captchaDetected: res.captchaDetected || undefined,
        error: res.error,
      }
    },

    async syncAllCreatorMetrics(): Promise<RendererSyncAllMetricsResult> {
      return ops.syncAllCreatorMetrics()
    },

    async generateAiReview(raw?: unknown): Promise<RendererAiReviewResult> {
      const v = (raw ?? {}) as Record<string, unknown>
      const language: "zh" | "en" = v.language === "en" ? "en" : "zh"
      const force = v.force === true
      return ops.generateAiReview({ language, force })
    },
  }
}
