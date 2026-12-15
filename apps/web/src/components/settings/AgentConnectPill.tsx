"use client"

import { useContext } from "react"
import { useRouterState } from "@tanstack/react-router"

import { AuthContext } from "@/lib/auth-context"
import { extractProjectId } from "@/lib/agentHandoff"
import { SettingsDialogContext } from "@/components/settings/settings-dialog-context"

import { OpenInAgentMenu } from "./OpenInAgentMenu"

export { OpenInAgentMenu, type OpenInAgentMenuProps } from "./OpenInAgentMenu"

/**
 * Topbar entry placed beside CreditsPill. Automatically detects the active
 * `/projects/:id` route so handoff prompts include the current project ID.
 */
export function AgentConnectPill() {
  const auth = useContext(AuthContext)
  const settingsDialog = useContext(SettingsDialogContext)
  const pathname = useRouterState({ select: (state) => state.location.pathname })

  if (!auth?.isAuthenticated || !settingsDialog) return null

  const projectId = extractProjectId(pathname)

  return (
    <OpenInAgentMenu
      projectId={projectId}
      align="end"
      onOpenDocs={() =>
        settingsDialog.openSettings("apiKeys", { apiKeysTab: "docs" })
      }
    />
  )
}
