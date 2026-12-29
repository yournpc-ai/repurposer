import { existsSync, mkdirSync, renameSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import type { SocialPlatformId } from "./platforms"

export interface ProjectOutputSummary {
  id: string
  projectId: string
  projectTitle: string
  title: string
  versionId: string | null
  versionNumber: number | null
  width: number | null
  height: number | null
  aspectRatio: string
  durationSeconds: number | null
  hasPoster: boolean
  createdAt: string | null
  recommendedPlatforms: SocialPlatformId[]
}

export interface StagedCloudOutput {
  projectId: string
  projectTitle: string
  outputId: string
  title: string
  summary: string
  transcript: string
  tags: string[]
  aspectRatio: string
  durationSeconds: number | null
  localVideoPath: string | null
  coverPath: string | null
  recommendedPlatforms: SocialPlatformId[]
}

export interface CloudOutputStagerOptions {
  apiOrigin: string
  cacheRoot: string
  fetchImpl?: typeof fetch
}

interface RawWorkbenchVersion {
  version_id?: string
  version?: number
  width?: number | null
  height?: number | null
  duration_seconds?: number | null
}

interface RawWorkbenchComposition {
  composition_id?: string
  name?: string | null
  versions?: RawWorkbenchVersion[]
}

interface RawWorkbenchOutput {
  id?: string
  status?: string
  files?: Record<string, string | null | undefined>
  composition_id?: string | null
  composition_version_id?: string | null
  created_at?: string | null
}

interface RawWorkbenchDocument {
  title?: string | null
  summary?: string | null
  markdown?: string | null
  scenes?: Array<{ title?: string; summary?: string; narration?: string }>
}

interface RawWorkbenchPayload {
  project?: {
    id?: string
    title?: string
  }
  compositions?: RawWorkbenchComposition[]
  outputs?: RawWorkbenchOutput[]
  documents?: RawWorkbenchDocument[]
}

function sanitizePathSegment(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 96) || "output"
}

export function classifyAspectRatio(width?: number | null, height?: number | null): string {
  if (!width || !height || width <= 0 || height <= 0) return "16:9"
  const ratio = width / height
  if (ratio < 0.65) return "9:16"
  if (ratio < 0.85) return "3:4"
  if (ratio < 1.15) return "1:1"
  return "16:9"
}

export function recommendPlatformsForAspect(aspect: string): SocialPlatformId[] {
  if (aspect === "9:16" || aspect === "3:4") {
    return ["xiaohongshu", "douyin", "channels", "tiktok", "instagram", "youtube"]
  }
  if (aspect === "1:1") {
    return ["x", "instagram", "xiaohongshu", "channels"]
  }
  return ["youtube", "bilibili", "x", "channels"]
}

function extractTranscriptAndScenes(rawStoryboard: unknown): {
  transcript: string
  sceneNotes: string[]
} {
  if (!rawStoryboard || typeof rawStoryboard !== "object") {
    return { transcript: "", sceneNotes: [] }
  }
  const sb = rawStoryboard as Record<string, unknown>

  const cueLines: string[] = []
  const subtitleCues =
    (Array.isArray(sb.subtitle_cues) ? sb.subtitle_cues : null) ??
    (Array.isArray(sb.subtitles) ? sb.subtitles : null)
  if (subtitleCues) {
    for (const cue of subtitleCues) {
      if (cue && typeof cue === "object") {
        const text =
          (cue as { text?: unknown; primary?: unknown }).text ??
          (cue as { primary?: unknown }).primary
        if (typeof text === "string" && text.trim()) {
          cueLines.push(text.replace(/\*\*/g, "").trim())
        }
      }
    }
  }

  let transcript = cueLines.join(" ")
  if (!transcript && Array.isArray(sb.words)) {
    const words = sb.words
      .map((w) => (w && typeof w === "object" && typeof (w as { text?: unknown }).text === "string" ? (w as { text: string }).text.trim() : ""))
      .filter(Boolean)
    transcript = words.join(" ")
  }

  const sceneNotes: string[] = []
  if (Array.isArray(sb.scenes)) {
    for (const sc of sb.scenes.slice(0, 8)) {
      if (!sc || typeof sc !== "object") continue
      const obj = sc as Record<string, unknown>
      const parts = [obj.label, obj.intent, obj.summary, obj.emotion]
        .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        .map((v) => v.trim())
      if (parts.length > 0) {
        sceneNotes.push(parts.join(" · "))
      }
    }
  }

  return {
    transcript: transcript.slice(0, 2400).trim(),
    sceneNotes,
  }
}

function extractDocumentSummary(docs?: RawWorkbenchDocument[]): string {
  if (!Array.isArray(docs) || docs.length === 0) return ""
  const doc = docs[0]
  if (!doc) return ""
  const parts: string[] = []
  if (typeof doc.summary === "string" && doc.summary.trim()) {
    parts.push(doc.summary.trim())
  }
  if (Array.isArray(doc.scenes)) {
    const lines = doc.scenes
      .slice(0, 6)
      .map((s) => [s.title, s.summary, s.narration].filter(Boolean).join(": "))
      .filter(Boolean)
    if (lines.length > 0) parts.push(lines.join("\n"))
  } else if (typeof doc.markdown === "string" && doc.markdown.trim()) {
    parts.push(doc.markdown.replace(/[#*_>`-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 600))
  }
  return parts.join("\n").slice(0, 1200).trim()
}

export class CloudOutputStager {
  private readonly apiOrigin: string
  private readonly cacheRoot: string
  private readonly fetchImpl: typeof fetch
  private authToken: string | null = null

  constructor(opts: CloudOutputStagerOptions) {
    this.apiOrigin = opts.apiOrigin.replace(/\/+$/, "")
    this.cacheRoot = opts.cacheRoot
    this.fetchImpl = opts.fetchImpl ?? fetch
  }

  syncAuth(token: string | null): void {
    this.authToken = token && token.trim() ? token.trim() : null
  }

  private authHeaders(): Record<string, string> {
    if (!this.authToken) return {}
    return { Authorization: `Bearer ${this.authToken}` }
  }

  private resolveApiUrl(rawUrl: string): string {
    if (/^https?:\/\//i.test(rawUrl)) return rawUrl
    return `${this.apiOrigin}${rawUrl.startsWith("/") ? "" : "/"}${rawUrl}`
  }

  private async fetchJson<T>(path: string): Promise<T> {
    if (!this.authToken) {
      throw new Error("Sign in to Rookie to load cloud project outputs.")
    }
    const res = await this.fetchImpl(this.resolveApiUrl(path), {
      headers: {
        ...this.authHeaders(),
        Accept: "application/json",
      },
    })
    if (!res.ok) {
      throw new Error(`Failed to load project output (HTTP ${res.status})`)
    }
    return (await res.json()) as T
  }

  private async resolveSignedDownloadUrl(endpointPath: string, fallbackUrl?: string | null): Promise<string | null> {
    try {
      const res = await this.fetchImpl(this.resolveApiUrl(endpointPath), {
        headers: this.authHeaders(),
        redirect: "manual",
      })
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location")
        if (loc) return this.resolveApiUrl(loc)
      }
      if (res.ok) {
        const ct = (res.headers.get("content-type") ?? "").toLowerCase()
        if (ct.includes("application/json")) {
          const data = (await res.json()) as { url?: string }
          if (typeof data.url === "string" && data.url.trim()) {
            return this.resolveApiUrl(data.url.trim())
          }
        } else {
          return this.resolveApiUrl(endpointPath)
        }
      }
    } catch {
      // fall through to fallbackUrl
    }
    return fallbackUrl && fallbackUrl.trim() ? this.resolveApiUrl(fallbackUrl.trim()) : null
  }

  private async downloadToCache(url: string, targetPath: string): Promise<string | null> {
    try {
      if (existsSync(targetPath) && statSync(targetPath).size > 0) {
        return targetPath
      }
    } catch {
      // re-download
    }

    const needAuth = url.startsWith(this.apiOrigin)
    const res = await this.fetchImpl(url, {
      headers: needAuth ? this.authHeaders() : {},
    })
    if (!res.ok) return null
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.byteLength === 0) return null

    const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}`
    writeFileSync(tmpPath, buf, { mode: 0o600 })
    renameSync(tmpPath, targetPath)
    return targetPath
  }

  async listProjectOutputs(projectId: string): Promise<ProjectOutputSummary[]> {
    const cleanProjectId = projectId.trim()
    if (!cleanProjectId) return []
    const wb = await this.fetchJson<RawWorkbenchPayload>(`/api/v1/projects/${encodeURIComponent(cleanProjectId)}/workbench`)
    const projectTitle = wb.project?.title?.trim() || "Untitled"

    const compById = new Map<string, RawWorkbenchComposition>()
    const verById = new Map<string, RawWorkbenchVersion>()
    for (const comp of wb.compositions ?? []) {
      if (comp.composition_id) compById.set(comp.composition_id, comp)
      for (const ver of comp.versions ?? []) {
        if (ver.version_id) verById.set(ver.version_id, ver)
      }
    }

    const items: ProjectOutputSummary[] = []
    for (const out of wb.outputs ?? []) {
      if (!out.id) continue
      const hasVideo = Boolean(out.files?.video || out.status === "ready" || out.status === "completed")
      if (!hasVideo) continue
      const comp = out.composition_id ? compById.get(out.composition_id) : undefined
      const ver = out.composition_version_id ? verById.get(out.composition_version_id) : comp?.versions?.[0]
      const aspectRatio = classifyAspectRatio(ver?.width, ver?.height)
      const baseName = comp?.name?.trim() || projectTitle
      const versionNumber = typeof ver?.version === "number" ? ver.version : null
      items.push({
        id: out.id,
        projectId: cleanProjectId,
        projectTitle,
        title: versionNumber ? `${baseName} (v${versionNumber})` : baseName,
        versionId: ver?.version_id ?? out.composition_version_id ?? null,
        versionNumber,
        width: ver?.width ?? null,
        height: ver?.height ?? null,
        aspectRatio,
        durationSeconds: typeof ver?.duration_seconds === "number" ? ver.duration_seconds : null,
        hasPoster: Boolean(out.files?.poster),
        createdAt: out.created_at ?? null,
        recommendedPlatforms: recommendPlatformsForAspect(aspectRatio),
      })
    }

    return items.sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""))
  }

  async stageCloudOutput(input: { projectId: string; outputId?: string | null }): Promise<StagedCloudOutput> {
    const cleanProjectId = input.projectId.trim()
    if (!cleanProjectId) throw new Error("Missing projectId")
    const wb = await this.fetchJson<RawWorkbenchPayload>(`/api/v1/projects/${encodeURIComponent(cleanProjectId)}/workbench`)
    const projectTitle = wb.project?.title?.trim() || "Untitled"

    const outputs = (wb.outputs ?? []).filter((o): o is RawWorkbenchOutput & { id: string } =>
      Boolean(o && typeof o.id === "string" && o.id.trim()),
    )
    if (outputs.length === 0) {
      throw new Error("This project does not have an exported MP4 output yet.")
    }

    const chosen =
      (input.outputId ? outputs.find((o) => o.id === input.outputId) : undefined) ??
      outputs[outputs.length - 1]!

    const comp = (wb.compositions ?? []).find((c) => c.composition_id === chosen.composition_id)
    const ver =
      comp?.versions?.find((v) => v.version_id === chosen.composition_version_id) ??
      comp?.versions?.[0]

    const aspectRatio = classifyAspectRatio(ver?.width, ver?.height)
    const recommendedPlatforms = recommendPlatformsForAspect(aspectRatio)
    const title = comp?.name?.trim() || projectTitle

    // Fetch storyboard transcript & scenes (best-effort)
    let transcript = ""
    let sceneNotes: string[] = []
    const versionId = ver?.version_id ?? chosen.composition_version_id
    if (versionId) {
      try {
        const sb = await this.fetchJson<unknown>(
          `/api/v1/chat/video/versions/${encodeURIComponent(versionId)}/storyboard?output_id=${encodeURIComponent(chosen.id)}`,
        )
        const extracted = extractTranscriptAndScenes(sb)
        transcript = extracted.transcript
        sceneNotes = extracted.sceneNotes
      } catch {
        // non-fatal
      }
    }

    const docSummary = extractDocumentSummary(wb.documents)
    const summaryParts = [
      transcript ? `Transcript: ${transcript}` : "",
      sceneNotes.length > 0 ? `Scenes: ${sceneNotes.join(" | ")}` : "",
      docSummary ? `Notes: ${docSummary}` : "",
    ].filter(Boolean)

    const outputDir = join(this.cacheRoot, sanitizePathSegment(chosen.id))
    mkdirSync(outputDir, { recursive: true, mode: 0o700 })

    const videoDownloadUrl = await this.resolveSignedDownloadUrl(
      `/api/v1/outputs/${encodeURIComponent(chosen.id)}/playback?download=true`,
      chosen.files?.video ?? null,
    )
    const localVideoPath = videoDownloadUrl
      ? await this.downloadToCache(videoDownloadUrl, join(outputDir, "video.mp4")).catch(() => null)
      : null

    let coverPath: string | null = null
    if (chosen.files?.poster) {
      const posterDownloadUrl = await this.resolveSignedDownloadUrl(
        `/api/v1/outputs/${encodeURIComponent(chosen.id)}/poster/download`,
        chosen.files.poster,
      )
      if (posterDownloadUrl) {
        coverPath = await this.downloadToCache(posterDownloadUrl, join(outputDir, "poster.png")).catch(() => null)
      }
    }

    return {
      projectId: cleanProjectId,
      projectTitle,
      outputId: chosen.id,
      title,
      summary: summaryParts.join("\n\n").slice(0, 3200),
      transcript,
      tags: [],
      aspectRatio,
      durationSeconds: typeof ver?.duration_seconds === "number" ? ver.duration_seconds : null,
      localVideoPath,
      coverPath,
      recommendedPlatforms,
    }
  }
}
