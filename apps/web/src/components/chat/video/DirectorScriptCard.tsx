import { useEffect } from "react"

import { scriptDocument, useOptionalWorkbench } from "@/components/workbench/WorkbenchContext"
import type { DirectorScriptBlock } from "../domainTypes"

/**
 * Headless side-pane sync for a persisted `director_script` block.
 * Keeps chat strictly clean (inline `#workbench:document/<id>` link only, no extra dock or buttons):
 * - Registers the document in WorkbenchContext so inline prose links resolve in both live & history views.
 * - Never auto-opens the side pane (user opens the script explicitly via the inline link or Studio panel).
 */
export function DirectorScriptCard({
  block,
}: {
  block: DirectorScriptBlock
  hydrated: boolean
  canApprove?: boolean
  onApprove?: (message: string) => void
}) {
  const workbench = useOptionalWorkbench()

  useEffect(() => {
    const doc = scriptDocument(block)
    workbench?.registerDocument?.(doc)
  }, [workbench, block])

  return null
}
