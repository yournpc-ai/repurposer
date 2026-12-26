import { apiFetch } from "@/lib/api"
import type { Demo } from "@/lib/showcase"
import type { SlotPreviewResponse } from "@/lib/skills"

export type TemplateVisibility = "private" | "public"
export type TemplateAspect = "16:9" | "9:16" | "1:1" | "4:5"

export interface CompositionTemplateSummary {
  id: string
  slug: string | null
  name: string
  name_zh: string | null
  description: string | null
  category: string | null
  aspect: TemplateAspect | string
  duration_seconds: number
  duration_sync_slot: string | null
  include_public_sample_copy: boolean
  poster_url: string | null
  preview_video_url: string | null
  visibility: TemplateVisibility | string
  use_count: number
  slot_count: number
  unique_media_groups: number
  text_slot_count: number
  page_count: number
  video_slots: string[]
  owned: boolean
  source_composition_id: string | null
  source_composition_version_id: string | null
  source_project_id: string | null
  source_conversation_id: string | null
  created_at: string | null
  updated_at: string | null
}

export interface CreateTemplateInput {
  composition_version_id: string
  template_id?: string | null
  name?: string | null
  name_zh?: string | null
  description?: string | null
  slug?: string | null
  visibility?: TemplateVisibility | null
  include_public_sample_copy?: boolean | null
  duration_sync_slot?: string | null
}

export interface TemplateBlockingIssue {
  clip_id: string
  category: string
  reason: string
  asset_id?: string
  slot_code?: string
}

export class TemplatePublishError extends Error {
  readonly blockingIssues: TemplateBlockingIssue[]
  readonly status: number

  constructor(message: string, status: number, blockingIssues: TemplateBlockingIssue[] = []) {
    super(message)
    this.name = "TemplatePublishError"
    this.status = status
    this.blockingIssues = blockingIssues
  }
}

export async function fetchTemplates(opts?: {
  includePublic?: boolean
  signal?: AbortSignal
}): Promise<CompositionTemplateSummary[]> {
  const params = new URLSearchParams()
  if (opts?.includePublic === false) params.set("include_public", "false")
  const qs = params.toString()
  const res = await apiFetch(`/api/v1/templates${qs ? `?${qs}` : ""}`, {
    signal: opts?.signal,
    toast: false,
  })
  if (!res.ok) throw new Error("Failed to load templates")
  return (await res.json()) as CompositionTemplateSummary[]
}

export async function createOrUpdateTemplate(
  input: CreateTemplateInput,
): Promise<CompositionTemplateSummary> {
  const body: Record<string, unknown> = {
    composition_version_id: input.composition_version_id,
  }
  if (input.template_id) body.template_id = input.template_id
  if (input.name !== undefined && input.name !== null && input.name.trim()) {
    body.name = input.name.trim()
  }
  if (input.name_zh !== undefined) body.name_zh = input.name_zh?.trim() || null
  if (input.description !== undefined) body.description = input.description?.trim() || null
  if (input.slug !== undefined && input.slug !== null && input.slug.trim()) {
    body.slug = input.slug.trim()
  }
  if (input.visibility !== undefined && input.visibility !== null) {
    body.visibility = input.visibility
  }
  if (input.include_public_sample_copy !== undefined && input.include_public_sample_copy !== null) {
    body.include_public_sample_copy = input.include_public_sample_copy
  }
  if (input.duration_sync_slot !== undefined && input.duration_sync_slot !== null) {
    body.duration_sync_slot = input.duration_sync_slot
  }

  const res = await apiFetch("/api/v1/templates", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    toast: false,
  })
  if (!res.ok) {
    let message = `HTTP ${res.status}`
    let blockingIssues: TemplateBlockingIssue[] = []
    try {
      const payload = (await res.json()) as {
        detail?: string | { blocking_issues?: TemplateBlockingIssue[]; message?: string }
      }
      if (typeof payload.detail === "string" && payload.detail.trim()) {
        message = payload.detail
      } else if (payload.detail && typeof payload.detail === "object") {
        if (Array.isArray(payload.detail.blocking_issues)) {
          blockingIssues = payload.detail.blocking_issues
          message =
            blockingIssues[0]?.reason ||
            payload.detail.message ||
            "Template contains unverified assets."
        } else if (payload.detail.message) {
          message = payload.detail.message
        }
      }
    } catch {
      // Fall back to status message.
    }
    throw new TemplatePublishError(message, res.status, blockingIssues)
  }
  return (await res.json()) as CompositionTemplateSummary
}

export async function fetchTemplateSlotPreview(
  templateId: string,
  options?: { locale?: "zh" | "en" },
  signal?: AbortSignal,
): Promise<SlotPreviewResponse> {
  const params = new URLSearchParams()
  if (options?.locale) params.set("locale", options.locale)
  const qs = params.toString()
  const res = await apiFetch(
    `/api/v1/templates/${encodeURIComponent(templateId)}/slot-preview${qs ? `?${qs}` : ""}`,
    { signal, toast: false },
  )
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return (await res.json()) as SlotPreviewResponse
}

export function templateToDemo(tpl: CompositionTemplateSummary): Demo {
  const aspect: Demo["aspect"] =
    tpl.aspect === "9:16" || tpl.aspect === "16:9" || tpl.aspect === "1:1" || tpl.aspect === "4:5"
      ? tpl.aspect
      : "16:9"
  const titleZh = tpl.name_zh?.trim() || tpl.name
  return {
    id: tpl.id,
    slug: tpl.slug || `template-${tpl.id.slice(0, 8)}`,
    title: tpl.name,
    titleZh,
    styleTag: tpl.name,
    styleTagZh: titleZh,
    section: "templates",
    category: null,
    aspect,
    src: tpl.preview_video_url || "",
    poster: tpl.poster_url || undefined,
    prompt: `Apply template "${tpl.name}" with my uploaded media: `,
    promptZh: `套用模板「${titleZh}」，帮我替换成我的素材和文案：`,
    templateId: tpl.id,
  }
}
