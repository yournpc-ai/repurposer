import { getLandingV2Copy, type ShowcaseFilm } from "@/components/landing/v2/copy"
import { SITE_URL } from "@/lib/publicSite"
import { fetchShowcaseDemos, isTemplateDemo, type Demo } from "@/lib/showcase"

export interface PublicShowcaseEntry {
  slug: string
  title: string
  titleZh?: string | null
  styleTag: string
  styleTagZh: string
  src: string
  poster?: string
  aspect: "16:9" | "9:16" | "1:1" | "4:5"
  isTemplate: boolean
}

function normalizeAspect(value?: string): "16:9" | "9:16" | "1:1" | "4:5" {
  if (value === "9:16" || value === "1:1" || value === "4:5") return value
  return "16:9"
}

function fromDemo(demo: Demo): PublicShowcaseEntry {
  return {
    slug: demo.slug,
    title: demo.title.trim(),
    titleZh: demo.titleZh?.trim() || null,
    styleTag: demo.styleTag.trim(),
    styleTagZh: (demo.styleTagZh || demo.styleTag).trim(),
    src: demo.src,
    poster: demo.poster,
    aspect: normalizeAspect(demo.aspect),
    isTemplate: isTemplateDemo(demo),
  }
}

export function fallbackShowcaseEntries(): PublicShowcaseEntry[] {
  const enItems = getLandingV2Copy("en").films.items
  const zhBySlug = new Map<string, ShowcaseFilm>(
    getLandingV2Copy("zh").films.items.map((item) => [item.slug, item]),
  )
  return enItems.map((item) => {
    const zh = zhBySlug.get(item.slug)
    return {
      slug: item.slug,
      title: item.title,
      titleZh: zh?.title ?? null,
      styleTag: item.category,
      styleTagZh: zh?.category ?? item.category,
      src: item.videoUrl,
      poster: item.posterUrl,
      aspect: item.aspect,
      isTemplate: Boolean(item.isTemplate),
    }
  })
}

/**
 * Fetch published showcase demos with a short timeout and fallback to the static
 * curated list so public SSR routes and /sitemap.xml never block or fail empty.
 */
export async function fetchPublicShowcaseList(
  signal?: AbortSignal,
  timeoutMs = 3500,
): Promise<PublicShowcaseEntry[]> {
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  signal?.addEventListener("abort", onAbort, { once: true })
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const demos = await fetchShowcaseDemos(controller.signal)
    if (demos.length > 0) {
      const seen = new Set<string>()
      const entries: PublicShowcaseEntry[] = []
      for (const demo of demos) {
        if (!demo.slug || seen.has(demo.slug)) continue
        seen.add(demo.slug)
        entries.push(fromDemo(demo))
      }
      if (entries.length > 0) return entries
    }
  } catch {
    // Fall through to static showcase items.
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener("abort", onAbort)
  }
  return fallbackShowcaseEntries()
}

export function selectRelatedShowcases(
  all: PublicShowcaseEntry[],
  currentSlug: string,
  limit = 6,
): PublicShowcaseEntry[] {
  return all.filter((item) => item.slug !== currentSlug).slice(0, limit)
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
}

function resolveAbsoluteUrl(href: string, origin: string): string {
  try {
    return new URL(href, origin).href
  } catch {
    return `${origin}/og.png`
  }
}

export function buildSitemapXml(
  demos: readonly PublicShowcaseEntry[],
  origin: string = SITE_URL,
): string {
  const base = origin.replace(/\/+$/, "")
  const staticEntries = [
    { loc: `${base}/`, changefreq: "weekly", priority: "1.0" },
    { loc: `${base}/engine`, changefreq: "weekly", priority: "0.9" },
    { loc: `${base}/studio`, changefreq: "weekly", priority: "0.9" },
    { loc: `${base}/desktop`, changefreq: "weekly", priority: "0.9" },
    { loc: `${base}/use-cases/product-launch`, changefreq: "weekly", priority: "0.9" },
    { loc: `${base}/use-cases/talking-head`, changefreq: "weekly", priority: "0.9" },
    { loc: `${base}/use-cases/explainers`, changefreq: "weekly", priority: "0.9" },
    { loc: `${base}/use-cases/saas-demos`, changefreq: "weekly", priority: "0.9" },
    { loc: `${base}/gallery`, changefreq: "weekly", priority: "0.9" },
    { loc: `${base}/compare/ai-native-vs-editor-plugins`, changefreq: "weekly", priority: "0.9" },
    { loc: `${base}/mcp`, changefreq: "weekly", priority: "0.9" },
    { loc: `${base}/llms.txt`, changefreq: "weekly", priority: "0.8" },
    { loc: `${base}/api/v1/agent/skill.md`, changefreq: "weekly", priority: "0.8" },
    { loc: `${base}/terms`, changefreq: "monthly", priority: "0.3" },
    { loc: `${base}/privacy`, changefreq: "monthly", priority: "0.3" },
  ]

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:video="http://www.google.com/schemas/sitemap-video/1.1">',
  ]

  for (const entry of staticEntries) {
    lines.push(
      "  <url>",
      `    <loc>${escapeXml(entry.loc)}</loc>`,
      `    <changefreq>${entry.changefreq}</changefreq>`,
      `    <priority>${entry.priority}</priority>`,
      "  </url>",
    )
  }

  const seenSlugs = new Set<string>()
  for (const demo of demos) {
    if (!demo.slug || seenSlugs.has(demo.slug)) continue
    seenSlugs.add(demo.slug)
    const loc = `${base}/s/${encodeURIComponent(demo.slug)}`
    const title = demo.title || demo.slug
    const description = demo.styleTag
      ? `${title} — ${demo.styleTag}, edited with Rookie AI Video Editor.`
      : `${title} — edited with Rookie AI Video Editor.`
    const thumbnail = resolveAbsoluteUrl(demo.poster || "/og.png", base)
    const contentLoc = resolveAbsoluteUrl(demo.src, base)

    lines.push(
      "  <url>",
      `    <loc>${escapeXml(loc)}</loc>`,
      "    <changefreq>weekly</changefreq>",
      "    <priority>0.7</priority>",
      "    <video:video>",
      `      <video:thumbnail_loc>${escapeXml(thumbnail)}</video:thumbnail_loc>`,
      `      <video:title>${escapeXml(title)}</video:title>`,
      `      <video:description>${escapeXml(description)}</video:description>`,
      `      <video:content_loc>${escapeXml(contentLoc)}</video:content_loc>`,
      "    </video:video>",
      "  </url>",
    )
  }

  lines.push("</urlset>")
  return `${lines.join("\n")}\n`
}
