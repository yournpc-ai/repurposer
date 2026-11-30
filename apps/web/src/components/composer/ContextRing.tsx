import { useState, useSyncExternalStore } from "react"
import { useTranslation } from "react-i18next"

import { Tooltip } from "@/components/ui/tooltip-clean"
import { remainingContext, subscribeContext } from "@/lib/contextUsage"

export function ContextRing({ conversationId, newConversation }: { conversationId: string | null; newConversation: boolean }) {
  const [open, setOpen] = useState(false)
  const { t } = useTranslation()
  const measured = useSyncExternalStore(subscribeContext, () => remainingContext(conversationId), () => null)
  if (!measured && !newConversation) return <span aria-hidden="true" className="composer-control aspect-square shrink-0" />
  const percent = measured?.percent ?? 100
  const label = t(measured?.estimated ? "composer.contextEstimated" : "composer.contextRemaining", { percent })
  return (
    <Tooltip className="composer-tip" content={label} side="top" open={open} onOpenChange={setOpen}>
      <button type="button" onClick={event => { event.preventDefault(); event.stopPropagation(); setOpen(true) }} aria-label={label} className="composer-control inline-grid aspect-square shrink-0 place-items-center text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
        <span aria-hidden="true" className="size-3.5 rounded-full" style={{
          background: `conic-gradient(currentColor ${100 - percent}%, var(--border) 0)`,
          maskImage: "radial-gradient(farthest-side, transparent calc(100% - 2px), black 0)",
        }} />
      </button>
    </Tooltip>
  )
}
