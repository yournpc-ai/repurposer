import { apiFetch } from "@/lib/api"
import type { DesktopLeadRecord } from "@/lib/desktop"
import type { DesktopViralItem } from "@/lib/opsTypes"

export type LibraryDocKind = "note" | "playbook" | "intel" | "topics"

export interface LibraryDocRecord {
  id: string
  title: string
  content: string
  tags: string[]
  doc_kind: LibraryDocKind
  source_url: string | null
  created_at: string | null
  updated_at: string | null
}

export async function listLibraryDocs(docKind?: LibraryDocKind): Promise<LibraryDocRecord[]> {
  const qs = docKind ? `?doc_kind=${encodeURIComponent(docKind)}` : ""
  const res = await apiFetch(`/api/v1/assets/library/docs${qs}`, { toast: false })
  if (!res.ok) return []
  const data = (await res.json()) as unknown
  return Array.isArray(data) ? (data as LibraryDocRecord[]) : []
}

export async function getLibraryDoc(assetId: string): Promise<LibraryDocRecord | null> {
  const res = await apiFetch(`/api/v1/assets/library/docs/${assetId}`, { toast: false })
  if (!res.ok) return null
  return (await res.json()) as LibraryDocRecord
}

export async function createLibraryDoc(input: {
  title: string
  content: string
  tags?: string[]
  doc_kind?: LibraryDocKind
  source_url?: string | null
}): Promise<LibraryDocRecord> {
  const res = await apiFetch("/api/v1/assets/library/docs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title: input.title,
      content: input.content,
      tags: input.tags ?? [],
      doc_kind: input.doc_kind ?? "note",
      ...(input.source_url ? { source_url: input.source_url } : {}),
    }),
  })
  if (!res.ok) throw new Error("Failed to create document")
  return (await res.json()) as LibraryDocRecord
}

export async function updateLibraryDoc(
  assetId: string,
  input: {
    title?: string
    content?: string
    tags?: string[]
    doc_kind?: LibraryDocKind
    mode?: "replace" | "append"
  },
): Promise<LibraryDocRecord> {
  const res = await apiFetch(`/api/v1/assets/library/docs/${assetId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  })
  if (!res.ok) throw new Error("Failed to update document")
  return (await res.json()) as LibraryDocRecord
}

function todayStamp(): string {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, "0")
  const day = String(d.getDate()).padStart(2, "0")
  return `${y}-${m}-${day}`
}

export function formatViralToMarkdown(item: DesktopViralItem): {
  title: string
  content: string
  tags: string[]
  sourceUrl: string
} {
  const lines: string[] = [
    `## ${item.title}`,
    "",
    `- **采集日期**：${todayStamp()}`,
    `- **平台 / 作者**：${item.platform} · ${item.authorName || item.authorHandle}`,
    `- **原帖链接**：${item.sourceUrl}`,
    `- **互动数据**：播放 ${item.views} · 点赞 ${item.likes} · 收藏 ${item.bookmarks} · 评论 ${item.comments}`,
  ]
  if (item.hookBreakdown) {
    lines.push("", "### 爆款拆解")
    if (item.hookBreakdown.openingHook) {
      lines.push(`- **前 3 秒钩子**：${item.hookBreakdown.openingHook}`)
    }
    if (item.hookBreakdown.pacingStructure) {
      lines.push(`- **结构节奏**：${item.hookBreakdown.pacingStructure}`)
    }
    if (item.hookBreakdown.takeaway) {
      lines.push(`- **为什么火 / 可复用点**：${item.hookBreakdown.takeaway}`)
    }
  }
  if (item.composerPrompt?.trim()) {
    lines.push("", "### 开拍参考 Prompt", "", item.composerPrompt.trim())
  }
  return {
    title: item.title.slice(0, 80) || "爆款拆解笔记",
    content: lines.join("\n"),
    tags: [item.platform, "爆款拆解"],
    sourceUrl: item.sourceUrl,
  }
}

export function formatLeadToMarkdown(lead: DesktopLeadRecord): {
  title: string
  content: string
  tags: string[]
  sourceUrl: string
} {
  const lines: string[] = [
    `## ${lead.productName}`,
    "",
    `- **采集日期**：${lead.day || todayStamp()}`,
    `- **来源平台**：${lead.platform || "Web"}`,
    `- **原帖链接**：${lead.postUrl}`,
  ]
  if (lead.websiteUrl) {
    lines.push(`- **相关链接**：${lead.websiteUrl}`)
  }
  if (lead.visualAngle?.trim()) {
    lines.push("", "### 切入点与争议钩子", "", lead.visualAngle.trim())
  }
  if (lead.commentDraft?.trim()) {
    lines.push("", "### 评论区互动引子", "", `> ${lead.commentDraft.trim()}`)
  }
  if (lead.composerPrompt?.trim()) {
    lines.push("", "### 可开拍脚本 / 导演指令", "", lead.composerPrompt.trim())
  }
  return {
    title: lead.productName.slice(0, 80) || "搜索趋势选题",
    content: lines.join("\n"),
    tags: [lead.platform || "web", "选题资料"],
    sourceUrl: lead.postUrl,
  }
}


export interface WatchUrlVideoMeta {
  url: string
  title: string
  creator: string | null
  duration_seconds: number | null
  view_count: number | null
  watched_video_stream: boolean
  used_storyboard: boolean
  has_transcript: boolean
}

export interface WatchUrlResult {
  mode: "video" | "profile"
  platform: string
  title: string
  creator: string | null
  source_url: string
  watched_videos: WatchUrlVideoMeta[]
  summary_markdown: string
  tags: string[]
  warnings: string[]
  saved_doc: LibraryDocRecord | null
}

export async function watchUrlAndSummarize(input: {
  url: string
  focus_prompt?: string
  max_videos?: number
  save_to_library?: boolean
}): Promise<WatchUrlResult> {
  const res = await apiFetch("/api/v1/assets/library/watch-url", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      url: input.url,
      focus_prompt: input.focus_prompt || undefined,
      max_videos: input.max_videos ?? 3,
      save_to_library: input.save_to_library ?? true,
    }),
  })
  if (!res.ok) {
    let detail = "Failed to watch and summarize URL"
    try {
      const err = (await res.json()) as { detail?: string }
      if (err.detail) detail = err.detail
    } catch {
      // ignore
    }
    throw new Error(detail)
  }
  return (await res.json()) as WatchUrlResult
}

export type VariantPlatformId =
  | "douyin"
  | "xiaohongshu"
  | "channels"
  | "bilibili"
  | "youtube_shorts"
  | "youtube"
  | "instagram_reels"
  | "tiktok"
  | "x"

export type VariantAdaptMode = "exact" | "subtle_dedup" | "reframe_pad" | "reframe_crop"

export interface ExportedVariantRecord {
  output_id: string
  platform: VariantPlatformId
  platform_label: string
  mode: VariantAdaptMode
  aspect: string
  width: number
  height: number
  duration_seconds: number | null
  title: string
  video_url: string | null
  poster_url: string | null
  sha256: string
}

export async function exportPlatformVariants(
  outputId: string,
  targets: Array<{
    platform: VariantPlatformId
    mode?: VariantAdaptMode
    target_aspect?: "source" | "9:16" | "16:9" | "3:4" | "1:1"
  }>,
): Promise<{ source_output_id: string; variants: ExportedVariantRecord[] }> {
  const res = await apiFetch(`/api/v1/outputs/${outputId}/platform-variants`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ targets }),
  })
  if (!res.ok) {
    let detail = "Failed to export platform variants"
    try {
      const err = (await res.json()) as { detail?: string }
      if (err.detail) detail = err.detail
    } catch {
      // ignore
    }
    throw new Error(detail)
  }
  return (await res.json()) as { source_output_id: string; variants: ExportedVariantRecord[] }
}
