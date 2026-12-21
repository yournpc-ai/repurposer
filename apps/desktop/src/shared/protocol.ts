// Contract between apps/web (renderer) and apps/desktop (main) over window.rookieDesktop.
// apps/web mirrors these types with a local copy; there is no runtime coupling.

export type { AgentEvent, ProviderId, ProviderStatus } from "../main/agents/types"
export type { AuthSession, OAuthProvider } from "../main/auth/desktopAuth"
export type { Automation, AutomationInput, AutomationRun, DaySummary, LeadPatch, LeadRecord } from "../main/ledger/store"
export type { AutomationRunEvent } from "../main/tasks/service"

import type { ProviderStatus } from "../main/agents/types"
import type { AuthSession, OAuthProvider } from "../main/auth/desktopAuth"
import type { Automation, AutomationInput, AutomationRun, DaySummary, LeadPatch, LeadRecord } from "../main/ledger/store"
import type { AutomationRunEvent } from "../main/tasks/service"

export const IPC = {
  env: "rookie:env",
  providers: "rookie:agents.providers",
  automationsList: "rookie:automations.list",
  automationsUpsert: "rookie:automations.upsert",
  automationsRemove: "rookie:automations.remove",
  automationsRun: "rookie:automations.run",
  automationsCancel: "rookie:automations.cancel",
  automationsRuns: "rookie:automations.runs",
  automationsEvent: "rookie:automations.event",
  leadsList: "rookie:leads.list",
  leadsUpdate: "rookie:leads.update",
  leadsSummary: "rookie:leads.summary",
  authStart: "rookie:auth.start",
  authSession: "rookie:auth.session",
  authError: "rookie:auth.error",
  appAction: "rookie:app.action",
} as const

export type DesktopAppAction = "new-project" | "open-settings" | "toggle-sidebar" | "go-back" | "go-forward"

export interface DesktopEnv {
  isDesktop: true
  appVersion: string
  platform: "darwin" | "win32" | "linux"
}

export interface RookieDesktopBridge {
  readonly env: DesktopEnv
  readonly app: {
    onAction(listener: (action: DesktopAppAction) => void): () => void
  }
  readonly auth: {
    /** Opens OAuth in the system browser; the session returns through `onSession`. */
    startBrowserLogin(provider: OAuthProvider): Promise<void>
    onSession(listener: (session: AuthSession) => void): () => void
    onError(listener: (reason: string) => void): () => void
  }
  readonly agents: {
    listProviders(): Promise<ProviderStatus[]>
  }
  readonly automations: {
    list(): Promise<Automation[]>
    upsert(input: AutomationInput): Promise<Automation>
    remove(taskId: string): Promise<void>
    runNow(taskId: string): Promise<AutomationRun>
    cancelRun(runId: string): Promise<boolean>
    listRuns(taskId?: string, limit?: number): Promise<AutomationRun[]>
    onRunEvent(listener: (event: AutomationRunEvent) => void): () => void
  }
  readonly leads: {
    list(day?: string): Promise<LeadRecord[]>
    update(id: string, patch: LeadPatch): Promise<LeadRecord | null>
    summary(day?: string): Promise<DaySummary>
  }
}
