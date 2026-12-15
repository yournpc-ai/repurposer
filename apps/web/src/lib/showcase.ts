import { apiFetch } from "@/lib/api"
import type { ExternalSkillReference } from "@/lib/skills"

export interface Demo {
  slug: string
  styleTag: string
  styleTagZh: string
  id?: string
  src: string
  poster?: string
  title: string
  titleZh?: string | null
  prompt: string
  promptZh: string
  section: string
  aspect?: "16:9" | "9:16" | "1:1" | "4:5"
  featured?: boolean
  category?: string | null
  templateId?: string
  templateReference?: ExternalSkillReference
}

export function isTemplateDemo(demo: Demo): boolean {
  return Boolean(demo.templateId || demo.templateReference)
}

// Preserve the trailing space so the next paste follows the prompt naturally.
export function demoPrompt(demo: Demo, isZh: boolean): string {
  return isZh ? demo.promptZh || demo.prompt : demo.prompt
}

interface ShowcaseDemoApiItem {
  id: string
  slug: string
  section: string
  aspect?: "16:9" | "9:16" | "1:1" | "4:5"
  style_tag?: string | null
  style_tag_zh?: string | null
  video_url: string
  poster_url?: string | null
  title: string
  title_zh?: string | null
  prompt: string
  prompt_zh?: string | null
  featured?: boolean
  sort_order?: number
  category?: string | null
  template_id?: string | null
  template_reference?: ExternalSkillReference | null
}

function mapApiItem(item: ShowcaseDemoApiItem): Demo {
  const styleTag = item.style_tag?.trim() || item.style_tag_zh?.trim() || item.title
  return {
    id: item.id,
    slug: item.slug,
    styleTag,
    styleTagZh: item.style_tag_zh?.trim() || item.title_zh || styleTag,
    section: item.section,
    category: item.category,
    aspect: item.aspect ?? "16:9",
    src: item.video_url,
    poster: item.poster_url ?? undefined,
    title: item.title,
    titleZh: item.title_zh ?? null,
    prompt: item.prompt,
    promptZh: item.prompt_zh ?? item.prompt,
    featured: item.featured ?? true,
    templateId: item.template_id ?? undefined,
    templateReference: item.template_reference ?? undefined,
  }
}

export async function fetchShowcaseDemo(slug: string, signal?: AbortSignal): Promise<Demo | null> {
  const res = await apiFetch(`/api/v1/catalog/showcase-demos/${encodeURIComponent(slug)}`, { signal, toast: false })
  if (res.status === 404) return null
  if (!res.ok) throw new Error("Could not load showcase video")
  return mapApiItem(await res.json())
}

export async function fetchShowcaseDemos(signal: AbortSignal): Promise<Demo[]> {
  const res = await apiFetch("/api/v1/catalog/showcase-demos", { signal, toast: false })
  if (!res.ok) throw new Error("Could not load showcase videos")
  const { items }: { items: ShowcaseDemoApiItem[] } = await res.json()
  return items.map(mapApiItem)
}
