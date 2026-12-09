"use client"

import { useContext } from "react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button-clean"
import { AuthContext } from "@/lib/auth-context"
import { SettingsDialogContext } from "@/components/settings/settings-dialog-context"

/** Compact topbar entry placed beside CreditsPill to jump straight into
 * Settings → API Keys (Documentation tab) for Skill & MCP agent setup. */
export function AgentConnectPill() {
  const { t } = useTranslation()
  const auth = useContext(AuthContext)
  const settingsDialog = useContext(SettingsDialogContext)

  if (!auth?.isAuthenticated || !settingsDialog) return null

  return (
    <Button
      variant="secondary"
      size="sm"
      className="font-normal"
      onClick={() => settingsDialog.openSettings("apiKeys", { apiKeysTab: "docs" })}
    >
      <span className="inline-flex items-center gap-2 whitespace-nowrap">
        <span>{t("apiKeys.pillLabel")}</span>
        <span className="inline-flex shrink-0 items-center gap-1.5 opacity-80" aria-hidden="true">
          <svg viewBox="0 0 16 16" className="size-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.25">
            <circle cx="8" cy="8" r="2.2" />
            <path d="M8 2.2a3.2 3.2 0 0 1 3.1 2.4 3.2 3.2 0 0 1 1.6 4.7 3.2 3.2 0 0 1-3.1 4.5A3.2 3.2 0 0 1 4.9 12a3.2 3.2 0 0 1-1.6-4.7A3.2 3.2 0 0 1 8 2.2Z" />
          </svg>
          <svg viewBox="0 0 16 16" className="size-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
            <path d="M8 2v12M2 8h12M3.75 3.75l8.5 8.5M12.25 3.75l-8.5 8.5" />
          </svg>
          <svg viewBox="0 0 16 16" className="size-3.5 shrink-0" fill="currentColor">
            <circle cx="8" cy="8" r="5" />
            <circle cx="9.8" cy="6.6" r="1.3" className="fill-card" />
          </svg>
        </span>
      </span>
    </Button>
  )
}
