// Lead shape shared by tasks, the desktop ledger and the Automations page.
// Field names match the rookie-ops tracker so data can be exported or merged later.

export interface Lead {
  productName: string
  platform?: string
  postUrl: string
  websiteUrl?: string
  publishedAt?: string
  commentCount?: number
  visualAngle?: string
  commentDraft: string
  composerPrompt: string
}

export const LEADS_SCHEMA = {
  type: "object",
  properties: {
    leads: {
      type: "array",
      items: {
        type: "object",
        properties: {
          productName: { type: "string" },
          platform: { type: "string" },
          postUrl: { type: "string" },
          websiteUrl: { type: "string" },
          publishedAt: { type: "string" },
          commentCount: { type: "number" },
          visualAngle: { type: "string" },
          commentDraft: { type: "string" },
          composerPrompt: { type: "string" },
        },
        required: ["productName", "postUrl", "commentDraft", "composerPrompt"],
        additionalProperties: false,
      },
    },
  },
  required: ["leads"],
  additionalProperties: false,
} as const

const MAX_LEADS = 30
const MAX_TEXT = 2000

function text(v: unknown, max = MAX_TEXT): string | undefined {
  if (typeof v !== "string") return undefined
  const t = v.trim()
  return t ? t.slice(0, max) : undefined
}

function httpUrl(v: unknown): string | undefined {
  const t = text(v, 2048)
  if (!t) return undefined
  try {
    const url = new URL(t)
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined
  } catch {
    return undefined
  }
}

/**
 * Normalize model output defensively even though the CLI validated the schema:
 * drop entries without a usable post URL or drafts, dedupe by post URL, cap the count.
 */
export function normalizeLeads(structured: unknown): Lead[] {
  const raw = (structured as { leads?: unknown })?.leads
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const leads: Lead[] = []
  for (const item of raw) {
    const r = (item ?? {}) as Record<string, unknown>
    const productName = text(r.productName, 200)
    const postUrl = httpUrl(r.postUrl)
    const commentDraft = text(r.commentDraft)
    const composerPrompt = text(r.composerPrompt)
    if (!productName || !postUrl || !commentDraft || !composerPrompt || seen.has(postUrl)) continue
    seen.add(postUrl)
    const commentCount = typeof r.commentCount === "number" && Number.isFinite(r.commentCount) ? Math.max(0, Math.round(r.commentCount)) : undefined
    leads.push({
      productName,
      postUrl,
      commentDraft,
      composerPrompt,
      platform: text(r.platform, 80),
      websiteUrl: httpUrl(r.websiteUrl),
      publishedAt: text(r.publishedAt, 40),
      commentCount,
      visualAngle: text(r.visualAngle, 500),
    })
    if (leads.length >= MAX_LEADS) break
  }
  return leads
}
