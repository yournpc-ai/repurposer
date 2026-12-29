import { randomUUID } from "node:crypto"
import type { DatabaseSync } from "node:sqlite"

import type { PublishDeliveryMode, SocialPlatformId } from "./platforms"
import { isSocialPlatformId } from "./platforms"

export type { PublishDeliveryMode }

export type ViralItemStatus = "new" | "saved" | "produced" | "dismissed"
export type PublicationStatus = "draft" | "prefilled" | "awaiting_user" | "published" | "failed"
export type MetricWindowTag = "24h" | "72h" | "7d" | "manual"
export type GuardrailPolicyMode = "enforce" | "monitor" | "off"

export interface CreatorGuardrailConfig {
  aiDisclosure: GuardrailPolicyMode
  lengthLimit: GuardrailPolicyMode
  noHype: GuardrailPolicyMode
}

export const DEFAULT_CREATOR_GUARDRAILS: CreatorGuardrailConfig = {
  aiDisclosure: "enforce",
  lengthLimit: "enforce",
  noHype: "enforce",
}

export interface CreatorProfile {
  id: string
  name: string
  niche: string
  audience: string
  toneGuidelines: string
  ctaGoal: string
  playbookMarkdown: string
  linkedDocIds: string[]
  keywords: string[]
  bannedWords: string[]
  guardrails: CreatorGuardrailConfig
  platforms: SocialPlatformId[]
  isDefault: boolean
  createdAt: string
  updatedAt: string
}

export interface CreatorProfileInput {
  id?: string
  name: string
  niche: string
  audience: string
  toneGuidelines: string
  ctaGoal: string
  playbookMarkdown?: string
  linkedDocIds?: string[]
  keywords?: string[]
  bannedWords?: string[]
  guardrails?: Partial<CreatorGuardrailConfig>
  platforms?: SocialPlatformId[]
  isDefault?: boolean
}

export interface WatchlistAccount {
  id: string
  profileId: string | null
  platform: SocialPlatformId
  handle: string
  displayName: string
  profileUrl: string
  followerCount: number | null
  category: string
  enabled: boolean
  cronExpr: string | null
  nextRunAt: string | null
  lastCheckedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface WatchlistAccountInput {
  id?: string
  profileId?: string | null
  platform: SocialPlatformId
  handle: string
  displayName: string
  profileUrl: string
  followerCount?: number | null
  category?: string
  enabled?: boolean
  cronExpr?: string | null
  nextRunAt?: string | null
}

export interface ViralHookBreakdown {
  hookType: string
  openingLine: string
  coreValue: string
  ctaPattern: string
  whyItWorked: string
}

export interface ViralItem {
  id: string
  watchlistId: string | null
  platform: SocialPlatformId
  postUrl: string
  author: string
  title: string
  publishedAt: string | null
  views: number
  likes: number
  bookmarks: number
  comments: number
  velocityScore: number
  hookBreakdown: ViralHookBreakdown | null
  composerPrompt: string
  status: ViralItemStatus
  projectId: string | null
  createdAt: string
  updatedAt: string
}

export interface ViralItemInput {
  id?: string
  watchlistId?: string | null
  platform: SocialPlatformId
  postUrl: string
  author: string
  title: string
  publishedAt?: string | null
  views?: number
  likes?: number
  bookmarks?: number
  comments?: number
  velocityScore?: number
  hookBreakdown?: ViralHookBreakdown | null
  composerPrompt?: string
  status?: ViralItemStatus
  projectId?: string | null
}

export interface PublicationRecord {
  id: string
  batchId: string | null
  profileId: string | null
  projectId: string | null
  outputId: string | null
  localVideoPath: string | null
  coverPath: string | null
  platform: SocialPlatformId
  deliveryMode: PublishDeliveryMode
  title: string
  body: string
  tags: string[]
  aiLabeled: boolean
  status: PublicationStatus
  publishedUrl: string | null
  remoteWorkId: string | null
  notes: string | null
  publishedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface PublicationInput {
  id?: string
  batchId?: string | null
  profileId?: string | null
  projectId?: string | null
  outputId?: string | null
  localVideoPath?: string | null
  coverPath?: string | null
  platform: SocialPlatformId
  deliveryMode?: PublishDeliveryMode
  title: string
  body: string
  tags?: string[]
  aiLabeled?: boolean
  status?: PublicationStatus
  publishedUrl?: string | null
  remoteWorkId?: string | null
  notes?: string | null
  publishedAt?: string | null
}

export interface PublicationPatch {
  batchId?: string | null
  profileId?: string | null
  projectId?: string | null
  outputId?: string | null
  localVideoPath?: string | null
  coverPath?: string | null
  deliveryMode?: PublishDeliveryMode
  title?: string
  body?: string
  tags?: string[]
  aiLabeled?: boolean
  status?: PublicationStatus
  publishedUrl?: string | null
  remoteWorkId?: string | null
  notes?: string | null
  publishedAt?: string | null
}

export interface MetricSnapshot {
  id: string
  publicationId: string
  capturedAt: string
  windowTag: MetricWindowTag
  views: number
  likes: number
  bookmarks: number
  comments: number
  shares: number
  avgWatchSec: number | null
  completionRate: number | null
  notes: string | null
  rawJson: string | null
}

export interface MetricSnapshotInput {
  id?: string
  publicationId: string
  capturedAt?: string
  windowTag?: MetricWindowTag
  views?: number
  likes?: number
  bookmarks?: number
  comments?: number
  shares?: number
  avgWatchSec?: number | null
  completionRate?: number | null
  notes?: string | null
  rawJson?: string | null
}

export interface StoredAiReview {
  digestKey: string
  language: "zh" | "en"
  summaryText: string
  suggestionsJson: string
  updatedAt: string
}

const OPS_SCHEMA = `
CREATE TABLE IF NOT EXISTS creator_profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  niche TEXT NOT NULL,
  audience TEXT NOT NULL,
  tone_guidelines TEXT NOT NULL,
  cta_goal TEXT NOT NULL,
  keywords_json TEXT NOT NULL,
  platforms_json TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS watchlist_accounts (
  id TEXT PRIMARY KEY,
  profile_id TEXT REFERENCES creator_profiles(id) ON DELETE SET NULL,
  platform TEXT NOT NULL,
  handle TEXT NOT NULL,
  display_name TEXT NOT NULL,
  profile_url TEXT NOT NULL,
  follower_count INTEGER,
  category TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  last_checked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS watchlist_accounts_profile ON watchlist_accounts(profile_id);
CREATE INDEX IF NOT EXISTS watchlist_accounts_platform ON watchlist_accounts(platform);

CREATE TABLE IF NOT EXISTS viral_items (
  id TEXT PRIMARY KEY,
  watchlist_id TEXT REFERENCES watchlist_accounts(id) ON DELETE SET NULL,
  platform TEXT NOT NULL,
  post_url TEXT NOT NULL UNIQUE,
  author TEXT NOT NULL,
  title TEXT NOT NULL,
  published_at TEXT,
  views INTEGER NOT NULL DEFAULT 0,
  likes INTEGER NOT NULL DEFAULT 0,
  bookmarks INTEGER NOT NULL DEFAULT 0,
  comments INTEGER NOT NULL DEFAULT 0,
  velocity_score REAL NOT NULL DEFAULT 0,
  hook_breakdown_json TEXT,
  composer_prompt TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'new',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS viral_items_platform_status ON viral_items(platform, status, velocity_score DESC);

CREATE TABLE IF NOT EXISTS publications (
  id TEXT PRIMARY KEY,
  profile_id TEXT REFERENCES creator_profiles(id) ON DELETE SET NULL,
  project_id TEXT,
  output_id TEXT,
  local_video_path TEXT,
  cover_path TEXT,
  platform TEXT NOT NULL,
  delivery_mode TEXT NOT NULL DEFAULT 'extension_prefill',
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  ai_labeled INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'draft',
  published_url TEXT,
  remote_work_id TEXT,
  notes TEXT,
  published_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS publications_platform_status ON publications(platform, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS publications_project ON publications(project_id);

CREATE TABLE IF NOT EXISTS metric_snapshots (
  id TEXT PRIMARY KEY,
  publication_id TEXT NOT NULL REFERENCES publications(id) ON DELETE CASCADE,
  captured_at TEXT NOT NULL,
  window_tag TEXT NOT NULL DEFAULT 'manual',
  views INTEGER NOT NULL DEFAULT 0,
  likes INTEGER NOT NULL DEFAULT 0,
  bookmarks INTEGER NOT NULL DEFAULT 0,
  comments INTEGER NOT NULL DEFAULT 0,
  shares INTEGER NOT NULL DEFAULT 0,
  avg_watch_sec REAL,
  completion_rate REAL,
  raw_json TEXT
);
CREATE TABLE IF NOT EXISTS ops_ai_reviews (
  cache_key TEXT PRIMARY KEY,
  digest_key TEXT NOT NULL,
  language TEXT NOT NULL,
  summary_text TEXT NOT NULL,
  suggestions_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);
`

type Row = Record<string, unknown>
const str = (v: unknown) => (typeof v === "string" ? v : null)
const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "bigint" ? Number(v) : 0)
const optNum = (v: unknown) => (typeof v === "number" ? v : typeof v === "bigint" ? Number(v) : null)

function parseStringArray(raw: unknown): string[] {
  if (typeof raw !== "string" || !raw.trim()) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : []
  } catch {
    return []
  }
}

function parsePlatformArray(raw: unknown): SocialPlatformId[] {
  return parseStringArray(raw).filter((item): item is SocialPlatformId => isSocialPlatformId(item))
}

function parseHookBreakdown(raw: unknown): ViralHookBreakdown | null {
  if (typeof raw !== "string" || !raw.trim()) return null
  try {
    const parsed = JSON.parse(raw) as Partial<ViralHookBreakdown>
    if (!parsed || typeof parsed !== "object") return null
    return {
      hookType: typeof parsed.hookType === "string" ? parsed.hookType : "",
      openingLine: typeof parsed.openingLine === "string" ? parsed.openingLine : "",
      coreValue: typeof parsed.coreValue === "string" ? parsed.coreValue : "",
      ctaPattern: typeof parsed.ctaPattern === "string" ? parsed.ctaPattern : "",
      whyItWorked: typeof parsed.whyItWorked === "string" ? parsed.whyItWorked : "",
    }
  } catch {
    return null
  }
}

function asDeliveryMode(raw: unknown): PublishDeliveryMode {
  return raw === "official_api" || raw === "qr_handoff" ? raw : "extension_prefill"
}

function asPublicationStatus(raw: unknown): PublicationStatus {
  if (raw === "prefilled" || raw === "awaiting_user" || raw === "published" || raw === "failed") return raw
  return "draft"
}

function asViralStatus(raw: unknown): ViralItemStatus {
  if (raw === "saved" || raw === "produced" || raw === "dismissed") return raw
  return "new"
}

function asWindowTag(raw: unknown): MetricWindowTag {
  if (raw === "24h" || raw === "72h" || raw === "7d") return raw
  return "manual"
}

function parseGuardrailMode(raw: unknown, fallback: GuardrailPolicyMode): GuardrailPolicyMode {
  if (raw === "enforce" || raw === "monitor" || raw === "off") return raw
  return fallback
}

function parseGuardrailConfig(raw: unknown): CreatorGuardrailConfig {
  if (typeof raw !== "string" || !raw.trim()) return { ...DEFAULT_CREATOR_GUARDRAILS }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    return {
      aiDisclosure: parseGuardrailMode(parsed.aiDisclosure, DEFAULT_CREATOR_GUARDRAILS.aiDisclosure),
      lengthLimit: parseGuardrailMode(parsed.lengthLimit, DEFAULT_CREATOR_GUARDRAILS.lengthLimit),
      noHype: parseGuardrailMode(parsed.noHype, DEFAULT_CREATOR_GUARDRAILS.noHype),
    }
  } catch {
    return { ...DEFAULT_CREATOR_GUARDRAILS }
  }
}

function toCreatorProfile(r: Row): CreatorProfile {
  return {
    id: String(r.id),
    name: String(r.name),
    niche: String(r.niche),
    audience: String(r.audience),
    toneGuidelines: String(r.tone_guidelines),
    ctaGoal: String(r.cta_goal),
    playbookMarkdown: typeof r.playbook_markdown === "string" ? r.playbook_markdown : "",
    linkedDocIds: parseStringArray(r.linked_doc_ids_json),
    keywords: parseStringArray(r.keywords_json),
    bannedWords: parseStringArray(r.banned_words_json),
    guardrails: parseGuardrailConfig(r.guardrails_json),
    platforms: parsePlatformArray(r.platforms_json),
    isDefault: num(r.is_default) === 1,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  }
}

function toWatchlistAccount(r: Row): WatchlistAccount {
  return {
    id: String(r.id),
    profileId: str(r.profile_id),
    platform: String(r.platform) as SocialPlatformId,
    handle: String(r.handle),
    displayName: String(r.display_name),
    profileUrl: String(r.profile_url),
    followerCount: optNum(r.follower_count),
    category: String(r.category ?? ""),
    enabled: num(r.enabled) !== 0,
    cronExpr: str(r.cron_expr),
    nextRunAt: str(r.next_run_at),
    lastCheckedAt: str(r.last_checked_at),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  }
}

function toViralItem(r: Row): ViralItem {
  return {
    id: String(r.id),
    watchlistId: str(r.watchlist_id),
    platform: String(r.platform) as SocialPlatformId,
    postUrl: String(r.post_url),
    author: String(r.author),
    title: String(r.title),
    publishedAt: str(r.published_at),
    views: num(r.views),
    likes: num(r.likes),
    bookmarks: num(r.bookmarks),
    comments: num(r.comments),
    velocityScore: num(r.velocity_score),
    hookBreakdown: parseHookBreakdown(r.hook_breakdown_json),
    composerPrompt: String(r.composer_prompt ?? ""),
    status: asViralStatus(r.status),
    projectId: str(r.project_id),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  }
}

function toPublication(r: Row): PublicationRecord {
  return {
    id: String(r.id),
    batchId: str(r.batch_id),
    profileId: str(r.profile_id),
    projectId: str(r.project_id),
    outputId: str(r.output_id),
    localVideoPath: str(r.local_video_path),
    coverPath: str(r.cover_path),
    platform: String(r.platform) as SocialPlatformId,
    deliveryMode: asDeliveryMode(r.delivery_mode),
    title: String(r.title),
    body: String(r.body),
    tags: parseStringArray(r.tags_json),
    aiLabeled: num(r.ai_labeled) === 1,
    status: asPublicationStatus(r.status),
    publishedUrl: str(r.published_url),
    remoteWorkId: str(r.remote_work_id),
    notes: str(r.notes),
    publishedAt: str(r.published_at),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  }
}

function toMetricSnapshot(r: Row): MetricSnapshot {
  return {
    id: String(r.id),
    publicationId: String(r.publication_id),
    capturedAt: String(r.captured_at),
    windowTag: asWindowTag(r.window_tag),
    views: num(r.views),
    likes: num(r.likes),
    bookmarks: num(r.bookmarks),
    comments: num(r.comments),
    shares: num(r.shares),
    avgWatchSec: optNum(r.avg_watch_sec),
    completionRate: optNum(r.completion_rate),
    notes: str(r.notes),
    rawJson: str(r.raw_json),
  }
}

export class OpsStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.db.exec("PRAGMA foreign_keys = ON;")
    this.db.exec(OPS_SCHEMA)
    this.db.exec("CREATE INDEX IF NOT EXISTS metric_snapshots_pub_time ON metric_snapshots(publication_id, captured_at DESC);")
    this.migrateColumns()
  }

  private migrateColumns(): void {
    const hasCol = (table: string, col: string) =>
      (this.db.prepare(`PRAGMA table_info(${table})`).all() as Row[]).some((r) => String(r.name) === col)

    if (!hasCol("creator_profiles", "banned_words_json")) {
      this.db.exec("ALTER TABLE creator_profiles ADD COLUMN banned_words_json TEXT NOT NULL DEFAULT '[]'")
    }
    if (!hasCol("creator_profiles", "guardrails_json")) {
      this.db.exec(
        `ALTER TABLE creator_profiles ADD COLUMN guardrails_json TEXT NOT NULL DEFAULT '${JSON.stringify(DEFAULT_CREATOR_GUARDRAILS)}'`,
      )
    }
    if (!hasCol("creator_profiles", "playbook_markdown")) {
      this.db.exec("ALTER TABLE creator_profiles ADD COLUMN playbook_markdown TEXT NOT NULL DEFAULT ''")
    }
    if (!hasCol("creator_profiles", "linked_doc_ids_json")) {
      this.db.exec("ALTER TABLE creator_profiles ADD COLUMN linked_doc_ids_json TEXT NOT NULL DEFAULT '[]'")
    }
    if (!hasCol("watchlist_accounts", "cron_expr")) {
      this.db.exec("ALTER TABLE watchlist_accounts ADD COLUMN cron_expr TEXT")
    }
    if (!hasCol("watchlist_accounts", "next_run_at")) {
      this.db.exec("ALTER TABLE watchlist_accounts ADD COLUMN next_run_at TEXT")
    }
    if (!hasCol("viral_items", "project_id")) {
      this.db.exec("ALTER TABLE viral_items ADD COLUMN project_id TEXT")
    }
    if (!hasCol("publications", "batch_id")) {
      this.db.exec("ALTER TABLE publications ADD COLUMN batch_id TEXT")
    }
    this.db.exec("CREATE INDEX IF NOT EXISTS publications_batch ON publications(batch_id)")
    if (!hasCol("metric_snapshots", "notes")) {
      this.db.exec("ALTER TABLE metric_snapshots ADD COLUMN notes TEXT")
    }
  }

  private stamp(): string {
    return this.now().toISOString()
  }

  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE")
    try {
      const out = fn()
      this.db.exec("COMMIT")
      return out
    } catch (err) {
      this.db.exec("ROLLBACK")
      throw err
    }
  }

  /** Idempotently insert the default Rookie Growth profile when creator_profiles is empty. */
  seedDefaults(): void {
    const countRow = this.db.prepare("SELECT COUNT(*) AS cnt FROM creator_profiles").get() as Row
    if (num(countRow.cnt) > 0) return
    const now = this.stamp()
    this.db
      .prepare(
        `INSERT OR IGNORE INTO creator_profiles (
           id, name, niche, audience, tone_guidelines, cta_goal,
           keywords_json, platforms_json, is_default, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "preset-rookie-growth",
        "Rookie 官方增长",
        "AI 视频剪辑与独立产品增长",
        "独立开发者、AI 工具玩家、内容创作者与增长团队",
        "直接干货、节奏紧凑、少废话，用真实案例和可复用的工作流说话",
        "引导收藏工作流并关注获取更多 AI 视频增长拆解",
        JSON.stringify(["AI视频", "视频剪辑", "独立开发者", "内容增长", "工作流"]),
        JSON.stringify(["youtube", "x", "xiaohongshu", "douyin"]),
        1,
        now,
        now,
      )
  }

  // --- Creator Profiles --------------------------------------------------

  listProfiles(): CreatorProfile[] {
    return (
      this.db.prepare("SELECT * FROM creator_profiles ORDER BY is_default DESC, created_at ASC").all() as Row[]
    ).map(toCreatorProfile)
  }

  getProfile(id: string): CreatorProfile | null {
    const row = this.db.prepare("SELECT * FROM creator_profiles WHERE id = ?").get(id) as Row | undefined
    return row ? toCreatorProfile(row) : null
  }

  getDefaultProfile(): CreatorProfile | null {
    const row =
      (this.db.prepare("SELECT * FROM creator_profiles WHERE is_default = 1 ORDER BY updated_at DESC LIMIT 1").get() as
        | Row
        | undefined) ??
      (this.db.prepare("SELECT * FROM creator_profiles ORDER BY created_at ASC LIMIT 1").get() as Row | undefined)
    return row ? toCreatorProfile(row) : null
  }

  upsertProfile(input: CreatorProfileInput): CreatorProfile {
    return this.tx(() => {
      const now = this.stamp()
      const id = input.id ?? randomUUID()
      const existing = input.id ? this.getProfile(input.id) : null
      const keywords = input.keywords ?? existing?.keywords ?? []
      const bannedWords = input.bannedWords ?? existing?.bannedWords ?? []
      const playbookMarkdown = input.playbookMarkdown ?? existing?.playbookMarkdown ?? ""
      const linkedDocIds = input.linkedDocIds ?? existing?.linkedDocIds ?? []
      const guardrails: CreatorGuardrailConfig = {
        ...(existing?.guardrails ?? DEFAULT_CREATOR_GUARDRAILS),
        ...(input.guardrails ?? {}),
      }
      const platforms = input.platforms ?? existing?.platforms ?? []
      const isDefault = input.isDefault ?? existing?.isDefault ?? false
      if (isDefault) {
        this.db.prepare("UPDATE creator_profiles SET is_default = 0 WHERE id != ?").run(id)
      }
      this.db
        .prepare(
          `INSERT INTO creator_profiles (
             id, name, niche, audience, tone_guidelines, cta_goal,
             playbook_markdown, linked_doc_ids_json,
             keywords_json, banned_words_json, guardrails_json, platforms_json,
             is_default, created_at, updated_at
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             niche = excluded.niche,
             audience = excluded.audience,
             tone_guidelines = excluded.tone_guidelines,
             cta_goal = excluded.cta_goal,
             playbook_markdown = excluded.playbook_markdown,
             linked_doc_ids_json = excluded.linked_doc_ids_json,
             keywords_json = excluded.keywords_json,
             banned_words_json = excluded.banned_words_json,
             guardrails_json = excluded.guardrails_json,
             platforms_json = excluded.platforms_json,
             is_default = excluded.is_default,
             updated_at = excluded.updated_at`,
        )
        .run(
          id,
          input.name,
          input.niche,
          input.audience,
          input.toneGuidelines,
          input.ctaGoal,
          playbookMarkdown,
          JSON.stringify(linkedDocIds),
          JSON.stringify(keywords),
          JSON.stringify(bannedWords),
          JSON.stringify(guardrails),
          JSON.stringify(platforms),
          isDefault ? 1 : 0,
          now,
          now,
        )
      return this.getProfile(id)!
    })
  }

  setDefaultProfile(id: string): CreatorProfile | null {
    return this.tx(() => {
      const existing = this.getProfile(id)
      if (!existing) return null
      this.db.prepare("UPDATE creator_profiles SET is_default = 0").run()
      this.db.prepare("UPDATE creator_profiles SET is_default = 1, updated_at = ? WHERE id = ?").run(this.stamp(), id)
      return this.getProfile(id)
    })
  }

  removeProfile(id: string): void {
    this.db.prepare("DELETE FROM creator_profiles WHERE id = ?").run(id)
  }

  // --- Watchlist Accounts ------------------------------------------------

  listWatchlist(profileId?: string): WatchlistAccount[] {
    const rows = profileId
      ? (this.db
          .prepare("SELECT * FROM watchlist_accounts WHERE profile_id = ? ORDER BY created_at DESC")
          .all(profileId) as Row[])
      : (this.db.prepare("SELECT * FROM watchlist_accounts ORDER BY created_at DESC").all() as Row[])
    return rows.map(toWatchlistAccount)
  }

  getWatchlistAccount(id: string): WatchlistAccount | null {
    const row = this.db.prepare("SELECT * FROM watchlist_accounts WHERE id = ?").get(id) as Row | undefined
    return row ? toWatchlistAccount(row) : null
  }

  upsertWatchlist(input: WatchlistAccountInput): WatchlistAccount {
    const now = this.stamp()
    const id = input.id ?? randomUUID()
    const existing = input.id ? this.getWatchlistAccount(input.id) : null
    const profileId = input.profileId !== undefined ? input.profileId : (existing?.profileId ?? null)
    const followerCount = input.followerCount !== undefined ? input.followerCount : (existing?.followerCount ?? null)
    const category = input.category !== undefined ? input.category : (existing?.category ?? "")
    const enabled = input.enabled ?? existing?.enabled ?? true
    const cronExpr = input.cronExpr !== undefined ? input.cronExpr : (existing?.cronExpr ?? null)
    const nextRunAt = input.nextRunAt !== undefined ? input.nextRunAt : (existing?.nextRunAt ?? null)
    this.db
      .prepare(
        `INSERT INTO watchlist_accounts (
           id, profile_id, platform, handle, display_name, profile_url,
           follower_count, category, enabled, cron_expr, next_run_at,
           last_checked_at, created_at, updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           profile_id = excluded.profile_id,
           platform = excluded.platform,
           handle = excluded.handle,
           display_name = excluded.display_name,
           profile_url = excluded.profile_url,
           follower_count = excluded.follower_count,
           category = excluded.category,
           enabled = excluded.enabled,
           cron_expr = excluded.cron_expr,
           next_run_at = excluded.next_run_at,
           updated_at = excluded.updated_at`,
      )
      .run(
        id,
        profileId,
        input.platform,
        input.handle,
        input.displayName,
        input.profileUrl,
        followerCount,
        category,
        enabled ? 1 : 0,
        cronExpr,
        nextRunAt,
        existing?.lastCheckedAt ?? null,
        now,
        now,
      )
    return this.getWatchlistAccount(id)!
  }

  setWatchlistNextRun(id: string, nextRunAt: string | null): void {
    this.db.prepare("UPDATE watchlist_accounts SET next_run_at = ? WHERE id = ?").run(nextRunAt, id)
  }

  removeWatchlist(id: string): void {
    this.db.prepare("DELETE FROM watchlist_accounts WHERE id = ?").run(id)
  }

  touchWatchlistChecked(id: string): WatchlistAccount | null {
    const now = this.stamp()
    this.db.prepare("UPDATE watchlist_accounts SET last_checked_at = ?, updated_at = ? WHERE id = ?").run(now, now, id)
    return this.getWatchlistAccount(id)
  }

  // --- Viral Items -------------------------------------------------------

  listViralItems(opts?: { platform?: SocialPlatformId; status?: ViralItemStatus; limit?: number }): ViralItem[] {
    const clauses: string[] = []
    const params: unknown[] = []
    if (opts?.platform) {
      clauses.push("platform = ?")
      params.push(opts.platform)
    }
    if (opts?.status) {
      clauses.push("status = ?")
      params.push(opts.status)
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : ""
    const limit = Math.max(1, Math.min(500, opts?.limit ?? 100))
    const rows = this.db
      .prepare(`SELECT * FROM viral_items ${where} ORDER BY velocity_score DESC, updated_at DESC LIMIT ?`)
      .all(...(params as never[]), limit) as Row[]
    return rows.map(toViralItem)
  }

  upsertViralItem(input: ViralItemInput): ViralItem {
    const now = this.stamp()
    const existingRow = this.db.prepare("SELECT * FROM viral_items WHERE post_url = ?").get(input.postUrl) as
      | Row
      | undefined
    const existing = existingRow ? toViralItem(existingRow) : null
    const id = existing?.id ?? input.id ?? randomUUID()
    const status = input.status ?? existing?.status ?? "new"
    const watchlistId = input.watchlistId !== undefined ? input.watchlistId : (existing?.watchlistId ?? null)
    const publishedAt = input.publishedAt !== undefined ? input.publishedAt : (existing?.publishedAt ?? null)
    const hookJson =
      input.hookBreakdown !== undefined
        ? input.hookBreakdown
          ? JSON.stringify(input.hookBreakdown)
          : null
        : existing?.hookBreakdown
          ? JSON.stringify(existing.hookBreakdown)
          : null
    const composerPrompt =
      input.composerPrompt !== undefined ? input.composerPrompt : (existing?.composerPrompt ?? "")
    const projectId = input.projectId !== undefined ? input.projectId : (existing?.projectId ?? null)

    this.db
      .prepare(
        `INSERT INTO viral_items (
           id, watchlist_id, platform, post_url, author, title, published_at,
           views, likes, bookmarks, comments, velocity_score,
           hook_breakdown_json, composer_prompt, status, project_id, created_at, updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(post_url) DO UPDATE SET
           watchlist_id = excluded.watchlist_id,
           platform = excluded.platform,
           author = excluded.author,
           title = excluded.title,
           published_at = excluded.published_at,
           views = excluded.views,
           likes = excluded.likes,
           bookmarks = excluded.bookmarks,
           comments = excluded.comments,
           velocity_score = excluded.velocity_score,
           hook_breakdown_json = excluded.hook_breakdown_json,
           composer_prompt = excluded.composer_prompt,
           status = excluded.status,
           project_id = excluded.project_id,
           updated_at = excluded.updated_at`,
      )
      .run(
        id,
        watchlistId,
        input.platform,
        input.postUrl,
        input.author,
        input.title,
        publishedAt,
        input.views ?? existing?.views ?? 0,
        input.likes ?? existing?.likes ?? 0,
        input.bookmarks ?? existing?.bookmarks ?? 0,
        input.comments ?? existing?.comments ?? 0,
        input.velocityScore ?? existing?.velocityScore ?? 0,
        hookJson,
        composerPrompt,
        status,
        projectId,
        now,
        now,
      )
    const row = this.db.prepare("SELECT * FROM viral_items WHERE post_url = ?").get(input.postUrl) as Row
    return toViralItem(row)
  }

  updateViralItemStatus(id: string, status: ViralItemStatus): ViralItem | null {
    return this.patchViralItem(id, { status })
  }

  patchViralItem(id: string, patch: { status?: ViralItemStatus; projectId?: string | null }): ViralItem | null {
    const fields: Array<[string, unknown]> = []
    if (patch.status !== undefined) fields.push(["status", patch.status])
    if (patch.projectId !== undefined) fields.push(["project_id", patch.projectId])
    if (fields.length > 0) {
      const sets = fields.map(([col]) => `${col} = ?`).join(", ")
      this.db
        .prepare(`UPDATE viral_items SET ${sets}, updated_at = ? WHERE id = ?`)
        .run(...fields.map(([, v]) => v as never), this.stamp(), id)
    }
    const row = this.db.prepare("SELECT * FROM viral_items WHERE id = ?").get(id) as Row | undefined
    return row ? toViralItem(row) : null
  }

  // --- Publications ------------------------------------------------------

  listPublications(opts?: {
    platform?: SocialPlatformId
    status?: PublicationStatus
    projectId?: string
    limit?: number
  }): PublicationRecord[] {
    const clauses: string[] = []
    const params: unknown[] = []
    if (opts?.platform) {
      clauses.push("platform = ?")
      params.push(opts.platform)
    }
    if (opts?.status) {
      clauses.push("status = ?")
      params.push(opts.status)
    }
    if (opts?.projectId) {
      clauses.push("project_id = ?")
      params.push(opts.projectId)
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : ""
    const limit = Math.max(1, Math.min(500, opts?.limit ?? 100))
    const rows = this.db
      .prepare(`SELECT * FROM publications ${where} ORDER BY updated_at DESC, created_at DESC LIMIT ?`)
      .all(...(params as never[]), limit) as Row[]
    return rows.map(toPublication)
  }

  getPublication(id: string): PublicationRecord | null {
    const row = this.db.prepare("SELECT * FROM publications WHERE id = ?").get(id) as Row | undefined
    return row ? toPublication(row) : null
  }

  upsertPublication(input: PublicationInput): PublicationRecord {
    const now = this.stamp()
    const id = input.id ?? randomUUID()
    const existing = input.id ? this.getPublication(input.id) : null
    const batchId = input.batchId !== undefined ? input.batchId : (existing?.batchId ?? null)
    const profileId = input.profileId !== undefined ? input.profileId : (existing?.profileId ?? null)
    const projectId = input.projectId !== undefined ? input.projectId : (existing?.projectId ?? null)
    const outputId = input.outputId !== undefined ? input.outputId : (existing?.outputId ?? null)
    const localVideoPath = input.localVideoPath !== undefined ? input.localVideoPath : (existing?.localVideoPath ?? null)
    const coverPath = input.coverPath !== undefined ? input.coverPath : (existing?.coverPath ?? null)
    const deliveryMode = input.deliveryMode ?? existing?.deliveryMode ?? "extension_prefill"
    const tags = input.tags ?? existing?.tags ?? []
    const aiLabeled = input.aiLabeled ?? existing?.aiLabeled ?? true
    const status = input.status ?? existing?.status ?? "draft"
    const publishedUrl = input.publishedUrl !== undefined ? input.publishedUrl : (existing?.publishedUrl ?? null)
    const remoteWorkId = input.remoteWorkId !== undefined ? input.remoteWorkId : (existing?.remoteWorkId ?? null)
    const notes = input.notes !== undefined ? input.notes : (existing?.notes ?? null)
    const publishedAt = input.publishedAt !== undefined ? input.publishedAt : (existing?.publishedAt ?? null)

    this.db
      .prepare(
        `INSERT INTO publications (
           id, batch_id, profile_id, project_id, output_id, local_video_path, cover_path,
           platform, delivery_mode, title, body, tags_json, ai_labeled, status,
           published_url, remote_work_id, notes, published_at, created_at, updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           batch_id = excluded.batch_id,
           profile_id = excluded.profile_id,
           project_id = excluded.project_id,
           output_id = excluded.output_id,
           local_video_path = excluded.local_video_path,
           cover_path = excluded.cover_path,
           platform = excluded.platform,
           delivery_mode = excluded.delivery_mode,
           title = excluded.title,
           body = excluded.body,
           tags_json = excluded.tags_json,
           ai_labeled = excluded.ai_labeled,
           status = excluded.status,
           published_url = excluded.published_url,
           remote_work_id = excluded.remote_work_id,
           notes = excluded.notes,
           published_at = excluded.published_at,
           updated_at = excluded.updated_at`,
      )
      .run(
        id,
        batchId,
        profileId,
        projectId,
        outputId,
        localVideoPath,
        coverPath,
        input.platform,
        deliveryMode,
        input.title,
        input.body,
        JSON.stringify(tags),
        aiLabeled ? 1 : 0,
        status,
        publishedUrl,
        remoteWorkId,
        notes,
        publishedAt,
        now,
        now,
      )
    return this.getPublication(id)!
  }

  patchPublication(id: string, patch: PublicationPatch): PublicationRecord | null {
    const fields: Array<[string, unknown]> = []
    if (patch.batchId !== undefined) fields.push(["batch_id", patch.batchId])
    if (patch.profileId !== undefined) fields.push(["profile_id", patch.profileId])
    if (patch.projectId !== undefined) fields.push(["project_id", patch.projectId])
    if (patch.outputId !== undefined) fields.push(["output_id", patch.outputId])
    if (patch.localVideoPath !== undefined) fields.push(["local_video_path", patch.localVideoPath])
    if (patch.coverPath !== undefined) fields.push(["cover_path", patch.coverPath])
    if (patch.deliveryMode !== undefined) fields.push(["delivery_mode", patch.deliveryMode])
    if (patch.title !== undefined) fields.push(["title", patch.title])
    if (patch.body !== undefined) fields.push(["body", patch.body])
    if (patch.tags !== undefined) fields.push(["tags_json", JSON.stringify(patch.tags)])
    if (patch.aiLabeled !== undefined) fields.push(["ai_labeled", patch.aiLabeled ? 1 : 0])
    if (patch.status !== undefined) fields.push(["status", patch.status])
    if (patch.publishedUrl !== undefined) fields.push(["published_url", patch.publishedUrl])
    if (patch.remoteWorkId !== undefined) fields.push(["remote_work_id", patch.remoteWorkId])
    if (patch.notes !== undefined) fields.push(["notes", patch.notes])
    if (patch.publishedAt !== undefined) fields.push(["published_at", patch.publishedAt])

    if (fields.length > 0) {
      const sets = fields.map(([col]) => `${col} = ?`).join(", ")
      this.db
        .prepare(`UPDATE publications SET ${sets}, updated_at = ? WHERE id = ?`)
        .run(...fields.map(([, v]) => v as never), this.stamp(), id)
    }
    return this.getPublication(id)
  }

  removePublication(id: string): void {
    this.db.prepare("DELETE FROM publications WHERE id = ?").run(id)
  }

  // --- Metrics -----------------------------------------------------------

  recordMetricSnapshot(input: MetricSnapshotInput): MetricSnapshot {
    const id = input.id ?? randomUUID()
    const capturedAt = input.capturedAt ?? this.stamp()
    const windowTag: MetricWindowTag = input.windowTag ?? "manual"
    this.db
      .prepare(
        `INSERT INTO metric_snapshots (
           id, publication_id, captured_at, window_tag,
           views, likes, bookmarks, comments, shares,
           avg_watch_sec, completion_rate, notes, raw_json
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.publicationId,
        capturedAt,
        windowTag,
        input.views ?? 0,
        input.likes ?? 0,
        input.bookmarks ?? 0,
        input.comments ?? 0,
        input.shares ?? 0,
        input.avgWatchSec ?? null,
        input.completionRate ?? null,
        input.notes ?? null,
        input.rawJson ?? null,
      )
    const row = this.db.prepare("SELECT * FROM metric_snapshots WHERE id = ?").get(id) as Row
    return toMetricSnapshot(row)
  }

  listMetricSnapshots(publicationId?: string, limit = 100): MetricSnapshot[] {
    const safeLimit = Math.max(1, Math.min(500, limit))
    const rows = publicationId
      ? (this.db
          .prepare("SELECT * FROM metric_snapshots WHERE publication_id = ? ORDER BY captured_at DESC, rowid DESC LIMIT ?")
          .all(publicationId, safeLimit) as Row[])
      : (this.db
          .prepare("SELECT * FROM metric_snapshots ORDER BY captured_at DESC, rowid DESC LIMIT ?")
          .all(safeLimit) as Row[])
    return rows.map(toMetricSnapshot)
  }

  latestMetricByPublication(): Record<string, MetricSnapshot> {
    const rows = this.db
      .prepare(
        `SELECT m.* FROM metric_snapshots m
         INNER JOIN (
           SELECT publication_id, MAX(captured_at) AS max_at
           FROM metric_snapshots
           GROUP BY publication_id
         ) latest
           ON m.publication_id = latest.publication_id AND m.captured_at = latest.max_at
         ORDER BY m.rowid ASC`,
      )
      .all() as Row[]
    const out: Record<string, MetricSnapshot> = {}
    for (const r of rows) {
      const snap = toMetricSnapshot(r)
      out[snap.publicationId] = snap
    }
    return out
  }

  getAiReview(language: "zh" | "en"): StoredAiReview | null {
    const row = this.db
      .prepare("SELECT * FROM ops_ai_reviews WHERE cache_key = ?")
      .get(`weekly:${language}`) as Row | undefined
    if (!row) return null
    return {
      digestKey: String(row.digest_key),
      language: row.language === "en" ? "en" : "zh",
      summaryText: String(row.summary_text),
      suggestionsJson: String(row.suggestions_json ?? "[]"),
      updatedAt: String(row.updated_at),
    }
  }

  saveAiReview(input: {
    digestKey: string
    language: "zh" | "en"
    summaryText: string
    suggestionsJson: string
  }): StoredAiReview {
    const now = this.stamp()
    const key = `weekly:${input.language}`
    this.db
      .prepare(
        `INSERT INTO ops_ai_reviews (cache_key, digest_key, language, summary_text, suggestions_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(cache_key) DO UPDATE SET
           digest_key = excluded.digest_key,
           language = excluded.language,
           summary_text = excluded.summary_text,
           suggestions_json = excluded.suggestions_json,
           updated_at = excluded.updated_at`,
      )
      .run(key, input.digestKey, input.language, input.summaryText, input.suggestionsJson, now)
    return this.getAiReview(input.language)!
  }
}
