import { useState, useSyncExternalStore } from "react"

import { Tooltip } from "@/components/ui/tooltip-clean"
import {
  formatContextRatio,
  modelContextCapacity,
  remainingContext,
  subscribeContext,
} from "@/lib/contextUsage"

export function ContextRing({
  conversationId,
  newConversation,
  modelId,
}: {
  conversationId: string | null
  newConversation: boolean
  modelId?: string | null
}) {
  const [open, setOpen] = useState(false)
  const measured = useSyncExternalStore(subscribeContext, () => remainingContext(conversationId), () => null)
  if (!measured && !newConversation) return <span aria-hidden="true" className="composer-control aspect-square shrink-0" />
  const inputTokens = measured?.inputTokens ?? 0
  const capacity = measured?.capacity ?? modelContextCapacity(modelId)
  const usedPercent = Math.max(0, Math.min(100, Math.round((100 * inputTokens) / capacity)))
  const label = formatContextRatio(inputTokens, capacity)
  return (
    <Tooltip className="composer-tip tabular-nums" content={label} side="top" open={open} onOpenChange={setOpen}>
      <button type="button" onClick={event => { event.preventDefault(); event.stopPropagation(); setOpen(true) }} aria-label={label} className="composer-control inline-grid aspect-square shrink-0 place-items-center text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
        <span aria-hidden="true" className="size-3.5 rounded-full" style={{
          background: `conic-gradient(currentColor ${usedPercent}%, var(--border) 0)`,
          maskImage: "radial-gradient(farthest-side, transparent calc(100% - 2px), black 0)",
        }} />
      </button>
    </Tooltip>
  )
}
