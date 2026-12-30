import { mkdtemp, rm } from "node:fs/promises"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

import type { AgentRunner } from "../agents/runner"
import type { ProviderId } from "../agents/types"
import {
  getSocialPlatformSpec,
  normalizeHashtags,
  type SocialPlatformId,
} from "./platforms"
import type {
  CreatorProfile,
  PublicationRecord,
  ViralHookBreakdown,
  MetricSnapshot,
} from "./store"

export interface NextTopicSuggestion {
  title: string
  platform: SocialPlatformId
  rationale: string
  composerPrompt: string
}

export interface OpsAiGeneratedCopy {
  platform: SocialPlatformId
  title: string
  body: string
  tags: string[]
  aiLabeled: boolean
}

export interface OpsAiViralAnalysis {
  postUrl: string
  hookBreakdown: ViralHookBreakdown
  composerPrompt: string
}

export interface OpsAiReviewOutput {
  summaryText: string
  suggestions: NextTopicSuggestion[]
}

export interface OpsAiRunnerLike {
  generatePlatformCopies(input: {
    sourceTitle: string
    sourceSummary: string
    platforms: SocialPlatformId[]
    profile: CreatorProfile | null
    baseTags: string[]
    language: "zh" | "en"
  }): Promise<OpsAiGeneratedCopy[] | null>

  refinePlatformCopy(input: {
    platform: SocialPlatformId
    title: string
    body: string
    tags: string[]
    profile: CreatorProfile | null
    mode: "shorten" | "polish"
    language: "zh" | "en"
  }): Promise<OpsAiGeneratedCopy | null>

  analyzeViralBatch(input: {
    platform: SocialPlatformId
    profile: CreatorProfile | null
    language: "zh" | "en"
    items: Array<{
      postUrl: string
      title: string
      author: string
      snippet?: string
      views: number
      likes: number
      bookmarks: number
    }>
  }): Promise<OpsAiViralAnalysis[] | null>

  generateWeeklyReview(input: {
    profile: CreatorProfile | null
    language: "zh" | "en"
    publications: PublicationRecord[]
    latestMetrics: Record<string, MetricSnapshot>
  }): Promise<OpsAiReviewOutput | null>
}

export interface OpsAiServiceOptions {
  apiOrigin: string
  workRoot: string
  dataDir?: string
  runner: AgentRunner
  fetchImpl?: typeof fetch
  getEnabledModels?: () => Promise<Array<{ id: string; kind: "cli" | "api_key" }>>
}

function parseCliModel(model: string | null | undefined): { provider: ProviderId; innerModel: string } | null {
  if (!model) return null
  const m = /^cli:(agy|claude-code):(.+)$/.exec(model.trim())
  if (!m) return null
  return { provider: m[1] as ProviderId, innerModel: m[2]! }
}

export function extractJsonObject<T>(rawText: string): T | null {
  const trimmed = rawText.trim()
  if (!trimmed) return null

  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  const candidates = [
    fenced?.[1]?.trim(),
    trimmed,
  ].filter((s): s is string => Boolean(s))

  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate) as T
    } catch {
      const firstBrace = candidate.indexOf("{")
      const lastBrace = candidate.lastIndexOf("}")
      if (firstBrace >= 0 && lastBrace > firstBrace) {
        try {
          return JSON.parse(candidate.slice(firstBrace, lastBrace + 1)) as T
        } catch {
          // try array bounds
        }
      }
      const firstBracket = candidate.indexOf("[")
      const lastBracket = candidate.lastIndexOf("]")
      if (firstBracket >= 0 && lastBracket > firstBracket) {
        try {
          return JSON.parse(candidate.slice(firstBracket, lastBracket + 1)) as T
        } catch {
          // continue
        }
      }
    }
  }
  return null
}

export class OpsAiService implements OpsAiRunnerLike {
  private readonly apiOrigin: string
  private readonly workRoot: string
  private readonly defaultModelPath?: string
  private readonly runner: AgentRunner
  private readonly fetchImpl: typeof fetch
  private readonly getEnabledModels?: () => Promise<Array<{ id: string; kind: "cli" | "api_key" }>>
  private authToken: string | null = null

  constructor(opts: OpsAiServiceOptions) {
    this.apiOrigin = opts.apiOrigin.replace(/\/+$/, "")
    this.workRoot = opts.workRoot
    this.runner = opts.runner
    this.fetchImpl = opts.fetchImpl ?? fetch
    this.getEnabledModels = opts.getEnabledModels
    if (opts.dataDir) {
      this.defaultModelPath = join(opts.dataDir, "composer-default-model.json")
    }
  }

  syncAuth(token: string | null): void {
    this.authToken = token && token.trim() ? token.trim() : null
  }

  private async resolvePlaybookContext(
    profile: CreatorProfile | null,
    maxChars: number,
  ): Promise<string> {
    if (!profile) return ""
    const sections: string[] = []
    const linkedIds = Array.isArray(profile.linkedDocIds)
      ? profile.linkedDocIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0).slice(0, 4)
      : []

    if (linkedIds.length > 0 && this.authToken) {
      const fetched = await Promise.all(
        linkedIds.map(async (docId) => {
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), 5000)
          timer.unref()
          try {
            const res = await this.fetchImpl(
              `${this.apiOrigin}/api/v1/assets/library/docs/${encodeURIComponent(docId)}`,
              {
                headers: { Authorization: `Bearer ${this.authToken}` },
                signal: controller.signal,
              },
            )
            if (!res.ok) return null
            const data = (await res.json()) as { title?: unknown; content?: unknown }
            const content = typeof data.content === "string" ? data.content.trim() : ""
            if (!content) return null
            const title = typeof data.title === "string" && data.title.trim() ? data.title.trim() : docId
            return `### ${title}\n${content}`
          } catch {
            return null
          } finally {
            clearTimeout(timer)
          }
        }),
      )
      for (const block of fetched) {
        if (block) sections.push(block)
      }
    }

    const localPlaybook = profile.playbookMarkdown?.trim() || ""
    if (localPlaybook) {
      // Avoid repeating local snapshot when identical content was just fetched live from cloud.
      const alreadyIncluded = sections.some((s) => s.includes(localPlaybook.slice(0, 120)))
      if (!alreadyIncluded) {
        sections.push(localPlaybook)
      }
    }
    return sections.join("\n\n").slice(0, maxChars).trim()
  }

  private readComposerDefaultModel(): string | null {
    if (!this.defaultModelPath || !existsSync(this.defaultModelPath)) return null
    try {
      const parsed = JSON.parse(readFileSync(this.defaultModelPath, "utf8")) as { model?: unknown }
      return typeof parsed.model === "string" && parsed.model.trim() ? parsed.model.trim() : null
    } catch {
      return null
    }
  }

  private async resolveModel(): Promise<string> {
    const chosen = this.readComposerDefaultModel()
    if (chosen) return chosen
    if (this.getEnabledModels) {
      try {
        const enabled = await this.getEnabledModels()
        if (enabled[0]?.id) return enabled[0].id
      } catch {
        // ignore
      }
    }
    return "DeepSeek-Flash"
  }

  private async runPrompt(prompt: string, timeoutSec = 90): Promise<string | null> {
    const model = await this.resolveModel()
    const cli = parseCliModel(model)
    if (cli) {
      const cwd = await mkdtemp(join(this.workRoot, "ops-ai-"))
      try {
        const handle = this.runner.run(
          {
            provider: cli.provider,
            cwd,
            access: "research",
            model: cli.innerModel,
            timeoutSec,
            prompt,
          },
          () => {},
        )
        const done = await handle.done
        if (done.status === "succeeded" && done.text?.trim()) {
          return done.text.trim()
        }
      } catch {
        // Fall back to cloud/BYOK API if CLI invocation fails and authToken is present
      } finally {
        await rm(cwd, { recursive: true, force: true }).catch(() => {})
      }
    }

    if (!this.authToken) return null
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutSec * 1000)
    timer.unref()
    try {
      const cloudOrByokModel = cli ? undefined : model
      const res = await this.fetchImpl(`${this.apiOrigin}/api/v1/automations/run`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.authToken}`,
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify({
          kind: "general",
          prompt,
          ...(cloudOrByokModel ? { model: cloudOrByokModel } : {}),
          max_iterations: 1,
        }),
        signal: controller.signal,
      })
      if (!res.ok || !res.body) return null
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ""
      let fullText = ""

      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const blocks = buffer.split("\n\n")
        buffer = blocks.pop() ?? ""
        for (const block of blocks) {
          let evName = ""
          let dataStr = ""
          for (const line of block.split("\n")) {
            if (line.startsWith("event:")) evName = line.slice(6).trim()
            else if (line.startsWith("data:")) dataStr += line.slice(5).trim()
          }
          if (!dataStr) continue
          try {
            const parsed = JSON.parse(dataStr) as Record<string, unknown>
            if (evName === "text" && typeof parsed.delta === "string") {
              fullText += parsed.delta
            } else if (evName === "result" && typeof parsed.text === "string" && parsed.text) {
              fullText = parsed.text
            }
          } catch {
            // ignore partial SSE
          }
        }
      }
      return fullText.trim() || null
    } catch {
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  async generatePlatformCopies(input: {
    sourceTitle: string
    sourceSummary: string
    platforms: SocialPlatformId[]
    profile: CreatorProfile | null
    baseTags: string[]
    language: "zh" | "en"
  }): Promise<OpsAiGeneratedCopy[] | null> {
    const specs = input.platforms
      .map((id) => getSocialPlatformSpec(id))
      .filter((s): s is NonNullable<ReturnType<typeof getSocialPlatformSpec>> => Boolean(s))
    if (specs.length === 0) return null

    const langInstruction =
      input.language === "zh"
        ? "Write native, high-retention Simplified Chinese social copy tailored to each platform's real creator culture (no stiff AI clichés, no fake hype)."
        : "Write native, high-retention English social copy tailored to each platform's creator culture (no stiff AI clichés, no fake hype)."

    const bannedList = [
      ...(input.profile?.bannedWords ?? []),
      "100%",
      "绝对第一",
      "全网最强",
      "必火",
      "guaranteed",
      "best ever",
    ]
    const defaultAiLabel = input.profile?.guardrails.aiDisclosure !== "off"

    const platformRules = specs
      .map(
        (s) =>
          `- ${s.id} (${input.language === "zh" ? s.nameZh : s.name}): title <= ${s.titleMaxLen} chars, body <= ${s.bodyMaxLen} chars, up to ${s.maxTags} tags`,
      )
      .join("\n")

    const livePlaybook = await this.resolvePlaybookContext(input.profile, 3200)
    const prompt = [
      "You are an expert multi-platform social video copywriter.",
      langInstruction,
      "",
      `Video working title: ${input.sourceTitle}`,
      input.sourceSummary ? `Video transcript & storyboard context:\n${input.sourceSummary.slice(0, 2600)}` : "",
      input.profile
        ? [
            `Creator profile: ${input.profile.name}`,
            `Niche: ${input.profile.niche}`,
            `Target audience: ${input.profile.audience}`,
            `Tone & style rules: ${input.profile.toneGuidelines}`,
            `CTA goal: ${input.profile.ctaGoal}`,
            livePlaybook ? `Channel Playbook & Strategy:\n${livePlaybook}` : "",
          ]
            .filter(Boolean)
            .join("\n")
        : "",
      input.baseTags.length > 0 ? `Seed keywords/tags: ${input.baseTags.join(", ")}` : "",
      `Strictly forbidden phrases (never output any of these): ${bannedList.join(", ")}`,
      "",
      "Platform constraints (NEVER exceed titleMaxLen or bodyMaxLen):",
      platformRules,
      "",
      'Return ONLY valid JSON with shape: {"copies":[{"platform":"xiaohongshu","title":"...","body":"...","tags":["tag1","tag2"]}]}',
    ]
      .filter(Boolean)
      .join("\n")

    const raw = await this.runPrompt(prompt, 75)
    if (!raw) return null
    const parsed = extractJsonObject<{ copies?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>>(raw)
    const rows = Array.isArray(parsed) ? parsed : parsed?.copies
    if (!Array.isArray(rows) || rows.length === 0) return null

    const byPlatform = new Map<SocialPlatformId, OpsAiGeneratedCopy>()
    for (const row of rows) {
      if (!row || typeof row !== "object") continue
      const p = String(row.platform ?? "").trim() as SocialPlatformId
      const spec = getSocialPlatformSpec(p)
      if (!spec || !input.platforms.includes(p)) continue
      const title = typeof row.title === "string" ? row.title.trim().slice(0, spec.titleMaxLen) : ""
      const body = typeof row.body === "string" ? row.body.trim().slice(0, spec.bodyMaxLen) : ""
      if (!title && !body) continue
      const rawTags = Array.isArray(row.tags)
        ? row.tags.filter((t): t is string => typeof t === "string")
        : input.baseTags
      byPlatform.set(p, {
        platform: p,
        title: title || input.sourceTitle.slice(0, spec.titleMaxLen),
        body,
        tags: normalizeHashtags(rawTags, spec.maxTags),
        aiLabeled: defaultAiLabel,
      })
    }

    if (byPlatform.size === 0) return null
    return input.platforms
      .map((p) => byPlatform.get(p))
      .filter((item): item is OpsAiGeneratedCopy => Boolean(item))
  }

  async refinePlatformCopy(input: {
    platform: SocialPlatformId
    title: string
    body: string
    tags: string[]
    profile: CreatorProfile | null
    mode: "shorten" | "polish"
    language: "zh" | "en"
  }): Promise<OpsAiGeneratedCopy | null> {
    const spec = getSocialPlatformSpec(input.platform)
    if (!spec) return null
    const bannedList = [
      ...(input.profile?.bannedWords ?? []),
      "100%",
      "绝对第一",
      "全网最强",
      "必火",
      "guaranteed",
      "best ever",
    ]
    const livePlaybook = await this.resolvePlaybookContext(input.profile, 1600)
    const prompt = [
      `Rewrite and tighten this ${spec.name} video post so it strictly obeys every platform cap and brand rule.`,
      `Language: ${input.language === "zh" ? "Simplified Chinese" : "English"}.`,
      `Hard limits: title MUST be <= ${spec.titleMaxLen} characters; body MUST be <= ${spec.bodyMaxLen} characters; max ${spec.maxTags} tags.`,
      `Remove any exaggerated or banned terms: ${bannedList.join(", ")}.`,
      input.profile?.toneGuidelines ? `Tone rules: ${input.profile.toneGuidelines}` : "",
      livePlaybook ? `Channel Playbook:\n${livePlaybook}` : "",
      "",
      `Current title (${input.title.length} chars): ${input.title}`,
      `Current body (${input.body.length} chars):\n${input.body}`,
      `Current tags: ${input.tags.join(", ")}`,
      "",
      'Return ONLY valid JSON: {"title":"...","body":"...","tags":["..."]}',
    ]
      .filter(Boolean)
      .join("\n")

    const raw = await this.runPrompt(prompt, 45)
    if (!raw) return null
    const parsed = extractJsonObject<{ title?: unknown; body?: unknown; tags?: unknown }>(raw)
    if (!parsed || typeof parsed !== "object") return null
    const title = typeof parsed.title === "string" ? parsed.title.trim().slice(0, spec.titleMaxLen) : ""
    const body = typeof parsed.body === "string" ? parsed.body.trim().slice(0, spec.bodyMaxLen) : ""
    if (!title && !body) return null
    const rawTags = Array.isArray(parsed.tags)
      ? parsed.tags.filter((t): t is string => typeof t === "string")
      : input.tags
    return {
      platform: input.platform,
      title: title || input.title.slice(0, spec.titleMaxLen),
      body: body || input.body.slice(0, spec.bodyMaxLen),
      tags: normalizeHashtags(rawTags, spec.maxTags),
      aiLabeled: input.profile?.guardrails.aiDisclosure !== "off",
    }
  }

  async analyzeViralBatch(input: {
    platform: SocialPlatformId
    profile: CreatorProfile | null
    language: "zh" | "en"
    items: Array<{
      postUrl: string
      title: string
      author: string
      snippet?: string
      views: number
      likes: number
      bookmarks: number
    }>
  }): Promise<OpsAiViralAnalysis[] | null> {
    const slice = input.items.slice(0, 10)
    if (slice.length === 0) return []
    const spec = getSocialPlatformSpec(input.platform)
    const langName = input.language === "zh" ? "Simplified Chinese" : "English"

    const livePlaybook = await this.resolvePlaybookContext(input.profile, 2600)
    const prompt = [
      `Analyze these ${slice.length} high-performing ${spec?.name ?? input.platform} videos for a video creator.`,
      `Write all analysis fields and the ready-to-shoot Rookie video director prompt in ${langName}.`,
      input.profile
        ? [
            `Creator niche: ${input.profile.niche} | Audience: ${input.profile.audience} | Tone: ${input.profile.toneGuidelines} | CTA: ${input.profile.ctaGoal}`,
            livePlaybook
              ? `Channel Playbook (apply this lens when breaking down hooks and writing composerPrompt):\n${livePlaybook}`
              : "",
          ]
            .filter(Boolean)
            .join("\n")
        : "",
      `Recommended aspect ratio: ${spec?.aspectRatioHint ?? "9:16"}.`,
      "",
      "Input items JSON:",
      JSON.stringify(slice),
      "",
      'Return ONLY valid JSON: {"analyses":[{"postUrl":"...","hookType":"...","openingLine":"...","coreValue":"...","ctaPattern":"...","whyItWorked":"...","composerPrompt":"..."}]}',
    ]
      .filter(Boolean)
      .join("\n")

    const raw = await this.runPrompt(prompt, 75)
    if (!raw) return null
    const parsed = extractJsonObject<{ analyses?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>>(raw)
    const rows = Array.isArray(parsed) ? parsed : parsed?.analyses
    if (!Array.isArray(rows) || rows.length === 0) return null

    const out: OpsAiViralAnalysis[] = []
    for (const row of rows) {
      if (!row || typeof row !== "object" || typeof row.postUrl !== "string") continue
      out.push({
        postUrl: row.postUrl,
        hookBreakdown: {
          hookType: typeof row.hookType === "string" ? row.hookType.trim() : "high_retention",
          openingLine: typeof row.openingLine === "string" ? row.openingLine.trim() : "",
          coreValue: typeof row.coreValue === "string" ? row.coreValue.trim() : "",
          ctaPattern: typeof row.ctaPattern === "string" ? row.ctaPattern.trim() : "",
          whyItWorked: typeof row.whyItWorked === "string" ? row.whyItWorked.trim() : "",
        },
        composerPrompt: typeof row.composerPrompt === "string" ? row.composerPrompt.trim() : "",
      })
    }
    return out.length > 0 ? out : null
  }

  async generateWeeklyReview(input: {
    profile: CreatorProfile | null
    language: "zh" | "en"
    publications: PublicationRecord[]
    latestMetrics: Record<string, MetricSnapshot>
  }): Promise<OpsAiReviewOutput | null> {
    const published = input.publications.filter((p) => p.status === "published")
    if (published.length === 0) return null

    const dataset = published.slice(0, 25).map((p) => {
      const m = input.latestMetrics[p.id]
      return {
        platform: p.platform,
        title: p.title,
        views: m?.views ?? 0,
        likes: m?.likes ?? 0,
        bookmarks: m?.bookmarks ?? 0,
        comments: m?.comments ?? 0,
        completionRate: m?.completionRate ?? null,
        notes: m?.notes ?? p.notes ?? null,
      }
    })

    const langName = input.language === "zh" ? "Simplified Chinese" : "English"
    const livePlaybook = await this.resolvePlaybookContext(input.profile, 2600)
    const prompt = [
      "You are a data-driven short-form video growth strategist.",
      `Analyze the creator's published video metrics below and write everything in ${langName}.`,
      input.profile
        ? [
            `Creator profile: ${input.profile.name} | Niche: ${input.profile.niche} | Audience: ${input.profile.audience} | Tone: ${input.profile.toneGuidelines}`,
            livePlaybook ? `Channel Playbook & Content Rules:\n${livePlaybook}` : "",
          ]
            .filter(Boolean)
            .join("\n")
        : "",
      "",
      "Published performance data:",
      JSON.stringify(dataset),
      "",
      "Tasks:",
      "1. Write a concise, insightful 3-5 bullet summaryText diagnosing which platform, hook style, and save-to-like patterns worked best and where retention dropped.",
      "2. Propose 2 or 3 concrete next-video topic cards (`suggestions`), each with `title`, `platform` (one of youtube/x/tiktok/instagram/xiaohongshu/douyin/bilibili/channels), `rationale` (1 sentence), and `composerPrompt` (a complete, ready-to-shoot brief for Rookie's AI video director).",
      "",
      'Return ONLY valid JSON: {"summaryText":"...","suggestions":[{"title":"...","platform":"xiaohongshu","rationale":"...","composerPrompt":"..."}]}',
    ]
      .filter(Boolean)
      .join("\n")

    const raw = await this.runPrompt(prompt, 75)
    if (!raw) return null
    const parsed = extractJsonObject<{ summaryText?: unknown; suggestions?: unknown }>(raw)
    if (!parsed || typeof parsed !== "object" || typeof parsed.summaryText !== "string") return null
    const rawSuggestions = Array.isArray(parsed.suggestions) ? parsed.suggestions : []
    const suggestions: NextTopicSuggestion[] = []
    for (const item of rawSuggestions.slice(0, 3)) {
      if (!item || typeof item !== "object") continue
      const rec = item as Record<string, unknown>
      const platRaw = String(rec.platform ?? "xiaohongshu") as SocialPlatformId
      const spec = getSocialPlatformSpec(platRaw)
      const platform: SocialPlatformId = spec ? spec.id : "xiaohongshu"
      const title = typeof rec.title === "string" ? rec.title.trim() : ""
      const composerPrompt = typeof rec.composerPrompt === "string" ? rec.composerPrompt.trim() : ""
      if (!title || !composerPrompt) continue
      suggestions.push({
        title,
        platform,
        rationale: typeof rec.rationale === "string" ? rec.rationale.trim() : "",
        composerPrompt,
      })
    }
    return {
      summaryText: parsed.summaryText.trim(),
      suggestions,
    }
  }
}
