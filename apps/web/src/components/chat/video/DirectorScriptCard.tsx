import { useEffect, useRef } from "react"

import { useOptionalWorkbench } from "@/components/workbench/WorkbenchContext"
import { useIsMobile } from "@/hooks/use-mobile"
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
  const mobile = useIsMobile()
  const autoOpenedRef = useRef(false)

  useEffect(() => {
    workbench?.registerDocument?.({
      id: block.id,
      title: block.title,
      subtitle: block.subtitle ?? undefined,
      content: block.content,
    })
  }, [workbench, block.id, block.title, block.subtitle, block.content])

  useEffect(() => {
    if (hydrated || mobile || !workbench || autoOpenedRef.current) return
    autoOpenedRef.current = true
    workbench.openArtifact({
      key: `document:${block.id}`,
      kind: "markdown",
      id: block.id,
      title: block.title,
      subtitle: block.subtitle ?? undefined,
      content: block.content,
    })
  }, [hydrated, mobile, workbench, block.id, block.title, block.subtitle, block.content])

  return null
}
