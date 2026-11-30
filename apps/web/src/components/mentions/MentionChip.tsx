"use client"

import { useTranslation } from "react-i18next"

import { mentionTypeDef, type ChatMention } from "@/lib/mentions"
import { formatMediaTimeMs } from "@/lib/mediaRegionSelection"
import { cn } from "@/lib/utils"

export const MENTION_CHIP_CLASS_NAME =
  "mx-0.5 inline-flex max-w-full items-baseline gap-1 rounded-md bg-[var(--aui-info-soft)] px-1.5 py-0.5 text-[var(--aui-info)]"

export const REGION_CHIP_CLASS_NAME =
  "mx-0.5 inline-flex max-w-full flex-wrap items-baseline gap-x-1.5 rounded-md border border-dashed border-foreground/40 bg-[var(--aui-info-soft)] px-1.5 align-baseline text-[var(--aui-info)]"

export const REGION_META_CLASS_NAME = "whitespace-nowrap text-xs font-medium tabular-nums"

/** One @-entity as a visible inline chip: registry icon + label, with no
 * separate close chrome. In the editor it is deleted as message content. */
export function MentionChip({ mention }: { mention: ChatMention }) {
  const { t } = useTranslation()
  const Icon = mentionTypeDef(mention.type)?.icon
  return (
    <span className={cn(mention.region ? REGION_CHIP_CLASS_NAME : MENTION_CHIP_CLASS_NAME, "items-center gap-1 px-1.5 py-0.5 text-xs")}>
      {Icon ? <Icon className="size-3 text-muted-foreground" /> : null}
      <span className="max-w-[160px] truncate" title={mention.label}>{mention.label}</span>
      {/* 选区引用: the pinned passage shows as a muted snippet — the chip
          says WHICH PART, not just which product (display-truncated only). */}
      {mention.quote ? (
        <span className="max-w-[140px] truncate text-muted-foreground">
          “{mention.quote.replace(/\s+/g, " ").trim()}”
        </span>
      ) : null}
      {mention.region ? (
        <span className={REGION_META_CLASS_NAME}>
          {t("mentions.regionChip", {
            time: formatMediaTimeMs(mention.region.mediaTimeMs),
            width: mention.region.sourceRect.width,
            height: mention.region.sourceRect.height,
          })}
        </span>
      ) : null}
    </span>
  )
}
