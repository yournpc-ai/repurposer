"use client"

import { resolveMentionVisual, type ChatMention, type MentionVisualKind } from "@/lib/mentions"
import { cn } from "@/lib/utils"

export const MENTION_CHIP_CLASS_NAME = "wb-mention-chip"
export const REGION_CHIP_CLASS_NAME = "wb-mention-chip"
export const REGION_META_CLASS_NAME = "wb-mention-chip__badge"

/** Minimal crisp monochrome SVG markup shared by DOM-built editor chips and React MentionChip. */
export function mentionGlyphSvg(kind: MentionVisualKind): string {
  switch (kind) {
    case "audio":
      return `<svg viewBox="0 0 16 16" width="12" height="12" fill="currentColor" aria-hidden="true"><rect x="2" y="6" width="1.8" height="4" rx="0.9"/><rect x="5.2" y="3" width="1.8" height="10" rx="0.9"/><rect x="8.4" y="5" width="1.8" height="6" rx="0.9"/><rect x="11.6" y="2" width="1.8" height="12" rx="0.9"/></svg>`
    case "video":
    case "output":
      return `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><rect x="2" y="3.5" width="12" height="9" rx="1.6"/><polygon points="6.6,6 10.6,8 6.6,10" fill="currentColor" stroke="none"/></svg>`
    case "image":
      return `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><rect x="2" y="3" width="12" height="10" rx="1.6"/><circle cx="6" cy="6.5" r="1.1" fill="currentColor" stroke="none"/><path d="M2.8 11.6 6.2 8.4l2.4 2.2 1.8-1.6 2.8 2.6"/></svg>`
    case "pdf":
    case "document":
      return `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="M4 2.5h5.5L12.5 5.5v8h-8.5z"/><path d="M9.5 2.5v3h3"/></svg>`
    case "web":
      return `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.35" aria-hidden="true"><circle cx="8" cy="8" r="5.5"/><path d="M2.5 8h11M8 2.5c1.8 2 1.8 9 0 11M8 2.5c-1.8 2-1.8 9 0 11"/></svg>`
    case "model3d":
      return `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.35" aria-hidden="true"><polygon points="8,2 13.5,5 13.5,11 8,14 2.5,11 2.5,5"/><path d="M8 8l5.5-3M8 8L2.5 5M8 8v6"/></svg>`
    case "region":
      return `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M3 6V3.5A.5.5 0 0 1 3.5 3H6M10 3h2.5a.5.5 0 0 1 .5.5V6M13 10v2.5a.5.5 0 0 1-.5.5H10M6 13H3.5a.5.5 0 0 1-.5-.5V10"/></svg>`
    case "script":
      return `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="M3 4.5h10M3 8h7.5M3 11.5h5.5"/></svg>`
    case "beat":
      return `<svg viewBox="0 0 16 16" width="12" height="12" fill="currentColor" aria-hidden="true"><path d="M8 2.2 9.4 6.6 13.8 8 9.4 9.4 8 13.8 6.6 9.4 2.2 8 6.6 6.6z"/></svg>`
  }
}

/** One @-entity as a unified 24px single-line monochrome inline token. */
export function MentionChip({ mention, className }: { mention: ChatMention; className?: string }) {
  const visual = resolveMentionVisual(mention)
  const isWarm = visual.kind === "region" || visual.kind === "script"
  return (
    <span className={cn(MENTION_CHIP_CLASS_NAME, className)} title={visual.tooltip}>
      <span className="wb-mention-chip__media" data-accent={isWarm ? "warm" : undefined}>
        {visual.thumbUrl ? (
          <img src={visual.thumbUrl} alt="" className="h-full w-full object-cover" />
        ) : (
          <span dangerouslySetInnerHTML={{ __html: mentionGlyphSvg(visual.kind) }} />
        )}
      </span>
      <span className="wb-mention-chip__label">{visual.shortLabel}</span>
      {visual.badge ? <span className="wb-mention-chip__badge">{visual.badge}</span> : null}
    </span>
  )
}
