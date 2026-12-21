// Contract between apps/web (renderer) and apps/desktop (main) over window.rookieDesktop.
// apps/web mirrors these types with a local copy; there is no runtime coupling.

export type { AgentEvent, ProviderId, ProviderStatus } from "../main/agents/types"
export type { AuthSession, OAuthProvider } from "../main/auth/desktopAuth"
export type {
  GmailOAuthMode,
  GmailSendResult,
  GmailStatus,
  SaveCustomGmailClientInput,
} from "../main/integrations/gmail"
export type {
  Automation,
  AutomationDeliveryConfig,
  AutomationInput,
  AutomationProviderId,
  AutomationRun,
  DaySummary,
  LeadPatch,
  LeadRecord,
  ReportRecord,
  TaskKind,
} from "../main/ledger/store"
export type { LocalLlmProviderId, LocalModelSpec } from "../main/models/catalog"
export type { CliModelOption, CliProviderView, EnabledCliModel } from "../main/models/cliStore"
export type { RelayStatus } from "../main/models/relay"
export type { EnabledLocalModel, LocalProviderView, ProviderTestResult } from "../main/models/store"
export type {
  DesktopAgentStreamEvent,
  LocalContextUsage,
  LocalSessionSummary,
  LocalTurnImageInput,
  StartLocalTurnInput,
  WorkbenchVersionRef,
} from "../main/sessions/types"
export type { AutomationRunEvent } from "../main/tasks/service"

import type { ProviderId, ProviderStatus } from "../main/agents/types"
import type { AuthSession, OAuthProvider } from "../main/auth/desktopAuth"
import type {
  GmailSendResult,
  GmailStatus,
  SaveCustomGmailClientInput,
} from "../main/integrations/gmail"
import type {
  Automation,
  AutomationDeliveryConfig,
  AutomationInput,
  AutomationRun,
  DaySummary,
  LeadPatch,
  LeadRecord,
  ReportRecord,
} from "../main/ledger/store"
import type { LocalLlmProviderId } from "../main/models/catalog"
import type { CliProviderView, EnabledCliModel } from "../main/models/cliStore"
import type { RelayStatus } from "../main/models/relay"
import type { EnabledLocalModel, LocalProviderView, ProviderTestResult } from "../main/models/store"
import type {
  DesktopAgentStreamEvent,
  LocalSessionSummary,
  StartLocalTurnInput,
} from "../main/sessions/types"
import type { AutomationRunEvent } from "../main/tasks/service"

export const IPC = {
  env: "rookie:env",
  providers: "rookie:agents.providers",
  agentsListSessions: "rookie:agents.listSessions",
  agentsGetSessionTurns: "rookie:agents.getSessionTurns",
  agentsStartTurn: "rookie:agents.startTurn",
  agentsCancelTurn: "rookie:agents.cancelTurn",
  agentsDeleteSession: "rookie:agents.deleteSession",
  agentsEvent: "rookie:agents.event",
  automationsList: "rookie:automations.list",
  automationsUpsert: "rookie:automations.upsert",
  automationsRemove: "rookie:automations.remove",
  automationsRun: "rookie:automations.run",
  automationsCancel: "rookie:automations.cancel",
  automationsRuns: "rookie:automations.runs",
  automationsReports: "rookie:automations.reports",
  automationsDeleteReport: "rookie:automations.deleteReport",
  automationsDeliverReport: "rookie:automations.deliverReport",
  automationsSyncDefaultModel: "rookie:automations.syncDefaultModel",
  automationsEvent: "rookie:automations.event",
  leadsList: "rookie:leads.list",
  leadsUpdate: "rookie:leads.update",
  leadsSummary: "rookie:leads.summary",
  authStart: "rookie:auth.start",
  authSession: "rookie:auth.session",
  authError: "rookie:auth.error",
  appAction: "rookie:app.action",
  modelsListProviders: "rookie:models.listProviders",
  modelsSaveProvider: "rookie:models.saveProvider",
  modelsTestProvider: "rookie:models.testProvider",
  modelsListCliProviders: "rookie:models.listCliProviders",
  modelsSaveCliProvider: "rookie:models.saveCliProvider",
  modelsTestCliProvider: "rookie:models.testCliProvider",
  modelsLaunchCliLogin: "rookie:models.launchCliLogin",
  modelsListEnabled: "rookie:models.listEnabled",
  modelsRelayStatus: "rookie:models.relayStatus",
  modelsSyncAuth: "rookie:models.syncAuth",
  modelsChanged: "rookie:models.changed",
  filesListFolders: "rookie:files.listFolders",
  filesPickFolder: "rookie:files.pickFolder",
  filesRemoveFolder: "rookie:files.removeFolder",
  gmailStatus: "rookie:gmail.status",
  gmailConnect: "rookie:gmail.connect",
  gmailDisconnect: "rookie:gmail.disconnect",
  gmailTest: "rookie:gmail.test",
  gmailSaveCustomClient: "rookie:gmail.saveCustomClient",
  gmailChanged: "rookie:gmail.changed",
} as const

export type DesktopAppAction =
  | "new-project"
  | "open-automations"
  | "open-settings"
  | "open-search"
  | "toggle-sidebar"
  | "go-back"
  | "go-forward"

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
    listSessions(projectId?: string): Promise<LocalSessionSummary[]>
    getSessionTurns(sessionId: string): Promise<Array<Record<string, unknown>>>
    startTurn(input: StartLocalTurnInput): Promise<{ sessionId: string; turnId: string }>
    cancelTurn(sessionId: string, turnId?: string): Promise<boolean>
    deleteSession(sessionId: string): Promise<void>
    onEvent(listener: (event: DesktopAgentStreamEvent) => void): () => void
  }
  readonly models: {
    listProviders(): Promise<LocalProviderView[]>
    saveProvider(input: {
      provider: LocalLlmProviderId
      apiKey?: string | null
      enabledModels?: string[]
    }): Promise<LocalProviderView>
    testProvider(provider: LocalLlmProviderId): Promise<ProviderTestResult>
    listCliProviders(forceRefresh?: boolean): Promise<CliProviderView[]>
    saveCliProvider(input: { provider: ProviderId; enabledModels: string[] }): Promise<CliProviderView>
    testCliProvider(provider: ProviderId, model?: string): Promise<ProviderTestResult>
    launchCliLogin(provider: ProviderId): Promise<void>
    listEnabled(): Promise<Array<(EnabledLocalModel & { kind: "api_key" }) | (EnabledCliModel & { kind: "cli" })>>
    relayStatus(): Promise<RelayStatus>
    syncAuth(token: string | null): Promise<void>
    onChanged(listener: (payload: { relay: RelayStatus }) => void): () => void
  }
  readonly automations: {
    list(): Promise<Automation[]>
    upsert(input: AutomationInput): Promise<Automation>
    remove(taskId: string): Promise<void>
    runNow(taskId: string): Promise<AutomationRun>
    cancelRun(runId: string): Promise<boolean>
    listRuns(taskId?: string, limit?: number): Promise<AutomationRun[]>
    listReports(limit?: number): Promise<ReportRecord[]>
    deleteReport(reportId: string): Promise<void>
    deliverReport(reportId: string, override?: AutomationDeliveryConfig): Promise<ReportRecord>
    syncDefaultModel(model: string | null): Promise<void>
    onRunEvent(listener: (event: AutomationRunEvent) => void): () => void
  }
  readonly leads: {
    list(day?: string): Promise<LeadRecord[]>
    update(id: string, patch: LeadPatch): Promise<LeadRecord | null>
    summary(day?: string): Promise<DaySummary>
  }
  readonly files: {
    listAuthorizedFolders(): Promise<string[]>
    pickAuthorizedFolder(): Promise<string[]>
    removeAuthorizedFolder(folder: string): Promise<string[]>
  }
  readonly gmail: {
    getStatus(): Promise<GmailStatus>
    connect(): Promise<GmailStatus>
    disconnect(): Promise<GmailStatus>
    sendTestEmail(): Promise<GmailSendResult>
    saveCustomClient(input: SaveCustomGmailClientInput): Promise<GmailStatus>
    onChanged(listener: (status: GmailStatus) => void): () => void
  }
}
