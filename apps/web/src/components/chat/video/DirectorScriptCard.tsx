import { useEffect, useRef } from "react"

import { scriptDocument, useOptionalWorkbench } from "@/components/workbench/WorkbenchContext"
import type { DirectorScriptBlock } from "../domainTypes"

/**
 * Headless side-pane sync for a persisted `director_script` block.
 * Keeps chat strictly clean (inline `#workbench:document/<id>` link only, no extra dock or buttons):
 * - Registers the document in WorkbenchContext so inline prose links resolve in both live & history views.
 * - Auto-opens the full Markdown script in the right side pane once on desktop for newly delivered live turns.
 */
export function DirectorScriptCard({
  block,
  hydrated,
}: {
  block: DirectorScriptBlock
  hydrated: boolean
  canApprove?: boolean
  onApprove?: (message: string) => void
}) {
  const workbench = useOptionalWorkbench()
  const autoOpenedRef = useRef(false)

  useEffect(() => {
    const doc = scriptDocument(block)
    workbench?.registerDocument?.(doc)
    if (hydrated || !workbench || autoOpenedRef.current || block.review_scope === "style") return
    // A newly mounted delivery runs this effect before useIsMobile settles.
    if (window.matchMedia?.("(max-width: 767px)").matches) return
    autoOpenedRef.current = true
    workbench.openArtifact({ key: `document:${doc.id}`, kind: "markdown", ...doc })
  }, [workbench, block, hydrated])

  return null
}
