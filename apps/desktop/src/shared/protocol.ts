// Contract between apps/web (renderer) and apps/desktop (main) over window.rookieDesktop.
// apps/web mirrors these types with a local copy; there is no runtime coupling.

export type { AgentEvent, ProviderId, ProviderStatus } from "../main/agents/types"
export type { AuthSession, OAuthProvider } from "../main/auth/desktopAuth"
export type {
  CommunityBrowserStatus,
  CommunityPlatform,
  ExtensionInstallResult,
  OpenReplyInput,
  OpenReplyResult,
  PlatformAccessMode,
  PlatformSessionStatus,
} from "../main/browser/communityBrowserHelpers"
export type {
  Automation,
  AutomationInput,
  AutomationPlatform,
  AutomationProviderId,
  AutomationRun,
  DaySummary,
  LeadPatch,
  LeadRecord,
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
export type {
  OpsIpcBridge,
  RendererAiReviewResult,
  RendererBatchPrefillResult,
  RendererCreatorGuardrailConfig,
  RendererCreatorProfile,
  RendererCreatorProfileInput,
  RendererGeneratedPlatformCopy,
  RendererGuardrailPolicyMode,
  RendererMetricSnapshot,
  RendererMetricSnapshotInput,
  RendererNextTopicSuggestion,
  RendererOpsOverview,
  RendererProjectOutputSummary,
  RendererPublicationPatch,
  RendererPublicationRecord,
  RendererPublishDeliveryMode,
  RendererPublishPrefillResult,
  RendererScanWatchlistResult,
  RendererStagedCloudOutput,
  RendererSyncAllMetricsResult,
  RendererSyncMetricsResult,
  RendererViralHookBreakdown,
  RendererViralItem,
  RendererViralItemStatus,
  RendererWatchlistAccount,
  RendererWatchlistAccountInput,
} from "../main/ops/ipcAdapter"
export type {
  DesktopLocalRenderStatus,
  DesktopRenderCapabilities,
  DesktopVideoEncoderId,
} from "../main/render/localRender"
export type {
  ScreenRecorderCountdownSeconds,
  ScreenRecorderMode,
  ScreenRecorderState,
  ScreenRecorderStatus,
  ScreenRect,
} from "../main/recorder/helpers"
export type { LocalRecordingItem } from "../main/recorder/localLibrary"
export type { DesktopLocale } from "../main/i18n"
export type { SocialPlatformId } from "../main/ops/platforms"
export type { AutomationRunEvent } from "../main/tasks/service"

import type { ProviderId, ProviderStatus } from "../main/agents/types"
import type { AuthSession, OAuthProvider } from "../main/auth/desktopAuth"
import type {
  CommunityBrowserStatus,
  CommunityPlatform,
  ExtensionInstallResult,
  OpenReplyInput,
  OpenReplyResult,
} from "../main/browser/communityBrowserHelpers"
import type {
  Automation,
  AutomationInput,
  AutomationRun,
  DaySummary,
  LeadPatch,
  LeadRecord,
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
import type {
  RendererAiReviewResult,
  RendererBatchPrefillResult,
  RendererCreatorProfile,
  RendererCreatorProfileInput,
  RendererGeneratedPlatformCopy,
  RendererMetricSnapshot,
  RendererMetricSnapshotInput,
  RendererOpsOverview,
  RendererProjectOutputSummary,
  RendererPublicationPatch,
  RendererPublicationRecord,
  RendererPublishPrefillResult,
  RendererScanWatchlistResult,
  RendererStagedCloudOutput,
  RendererSyncAllMetricsResult,
  RendererSyncMetricsResult,
  RendererViralItem,
  RendererViralItemStatus,
  RendererWatchlistAccount,
  RendererWatchlistAccountInput,
} from "../main/ops/ipcAdapter"
import type {
  DesktopLocalRenderStatus,
  DesktopRenderCapabilities,
} from "../main/render/localRender"
import type {
  ScreenRecorderState,
  ScreenshotCaptureRequest,
  ScreenshotCaptureResult,
} from "../main/recorder/helpers"
import type { LocalRecordingItem } from "../main/recorder/localLibrary"
import type { DesktopLocale } from "../main/i18n"
import type { SocialPlatformId } from "../main/ops/platforms"
import type { PublicationStatus } from "../main/ops/store"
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
  automationsSyncDefaultModel: "rookie:automations.syncDefaultModel",
  automationsEvent: "rookie:automations.event",
  leadsList: "rookie:leads.list",
  leadsListByRun: "rookie:leads.listByRun",
  leadsUpdate: "rookie:leads.update",
  leadsSummary: "rookie:leads.summary",
  authStart: "rookie:auth.start",
  authSession: "rookie:auth.session",
  authError: "rookie:auth.error",
  appAction: "rookie:app.action",
  appSetLocale: "rookie:app.setLocale",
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
  browserStatus: "rookie:browser.status",
  browserOpenLogin: "rookie:browser.openLogin",
  browserLogout: "rookie:browser.logout",
  browserOpenReply: "rookie:browser.openReply",
  browserInstallExtension: "rookie:browser.installExtension",
  browserChanged: "rookie:browser.changed",
  opsGetOverview: "rookie:ops.getOverview",
  opsListProfiles: "rookie:ops.listProfiles",
  opsUpsertProfile: "rookie:ops.upsertProfile",
  opsSetDefaultProfile: "rookie:ops.setDefaultProfile",
  opsRemoveProfile: "rookie:ops.removeProfile",
  opsListWatchlist: "rookie:ops.listWatchlist",
  opsUpsertWatchlist: "rookie:ops.upsertWatchlist",
  opsRemoveWatchlist: "rookie:ops.removeWatchlist",
  opsScanWatchlistAccount: "rookie:ops.scanWatchlistAccount",
  opsListViralItems: "rookie:ops.listViralItems",
  opsUpdateViralItemStatus: "rookie:ops.updateViralItemStatus",
  opsPatchViralItem: "rookie:ops.patchViralItem",
  opsListProjectOutputs: "rookie:ops.listProjectOutputs",
  opsStageCloudOutput: "rookie:ops.stageCloudOutput",
  opsGeneratePlatformCopies: "rookie:ops.generatePlatformCopies",
  opsRefinePlatformCopy: "rookie:ops.refinePlatformCopy",
  opsListPublications: "rookie:ops.listPublications",
  opsCreatePublishBatch: "rookie:ops.createPublishBatch",
  opsUpdatePublication: "rookie:ops.updatePublication",
  opsRemovePublication: "rookie:ops.removePublication",
  opsLaunchPublishPrefill: "rookie:ops.launchPublishPrefill",
  opsLaunchBatchPrefill: "rookie:ops.launchBatchPrefill",
  opsPickMediaFile: "rookie:ops.pickMediaFile",
  opsListMetricSnapshots: "rookie:ops.listMetricSnapshots",
  opsRecordMetricSnapshot: "rookie:ops.recordMetricSnapshot",
  opsSyncCreatorMetrics: "rookie:ops.syncCreatorMetrics",
  opsSyncAllCreatorMetrics: "rookie:ops.syncAllCreatorMetrics",
  opsGenerateAiReview: "rookie:ops.generateAiReview",
  renderGetCapabilities: "rookie:render.getCapabilities",
  renderGetStatus: "rookie:render.getStatus",
  renderEnsureLocal: "rookie:render.ensureLocal",
  renderStopLocal: "rookie:render.stopLocal",
  recorderGetState: "rookie:recorder.getState",
  recorderOpenOverlay: "rookie:recorder.openOverlay",
  recorderCaptureScreenshot: "rookie:recorder.captureScreenshot",
  recorderStop: "rookie:recorder.stop",
  recorderCancel: "rookie:recorder.cancel",
  recorderOpenFolder: "rookie:recorder.openFolder",
  recorderRevealLast: "rookie:recorder.revealLast",
  recorderListRecordings: "rookie:recorder.listRecordings",
  recorderDeleteRecording: "rookie:recorder.deleteRecording",
  recorderRevealRecording: "rookie:recorder.revealRecording",
  recorderChanged: "rookie:recorder.changed",
} as const

export type DesktopAppAction =
  | "new-project"
  | "open-automations"
  | "open-ops"
  | "open-assets-local"
  | "open-settings"
  | "open-search"
  | "toggle-sidebar"
  | "go-back"
  | "go-forward"
  | { type: "open-conversation"; projectId: string; sessionId: string }

export interface DesktopEnv {
  isDesktop: true
  appVersion: string
  platform: "darwin" | "win32" | "linux"
}

export interface RookieDesktopBridge {
  readonly env: DesktopEnv
  readonly app: {
    setLocale(locale: DesktopLocale): Promise<void>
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
    syncDefaultModel(model: string | null): Promise<void>
    onRunEvent(listener: (event: AutomationRunEvent) => void): () => void
  }
  readonly leads: {
    list(day?: string): Promise<LeadRecord[]>
    listByRun(runId: string): Promise<LeadRecord[]>
    update(id: string, patch: LeadPatch): Promise<LeadRecord | null>
    summary(day?: string): Promise<DaySummary>
  }
  readonly files: {
    listAuthorizedFolders(): Promise<string[]>
    pickAuthorizedFolder(): Promise<string[]>
    removeAuthorizedFolder(folder: string): Promise<string[]>
  }
  readonly browser: {
    getStatus(): Promise<CommunityBrowserStatus>
    openLogin(platform: CommunityPlatform): Promise<CommunityBrowserStatus>
    logout(platform: CommunityPlatform): Promise<CommunityBrowserStatus>
    openReply(input: OpenReplyInput): Promise<OpenReplyResult>
    installExtension(): Promise<ExtensionInstallResult>
    onChanged(listener: (status: CommunityBrowserStatus) => void): () => void
  }
  readonly ops: {
    getOverview(lang?: "zh" | "en"): Promise<RendererOpsOverview>
    listProfiles(): Promise<RendererCreatorProfile[]>
    upsertProfile(input: RendererCreatorProfileInput): Promise<RendererCreatorProfile>
    setDefaultProfile(id: string): Promise<RendererCreatorProfile | null>
    removeProfile(id: string): Promise<void>
    listWatchlist(profileId?: string): Promise<RendererWatchlistAccount[]>
    upsertWatchlist(input: RendererWatchlistAccountInput): Promise<RendererWatchlistAccount>
    removeWatchlist(id: string): Promise<void>
    scanWatchlistAccount(id: string, opts?: { language?: "zh" | "en" }): Promise<RendererScanWatchlistResult>
    listViralItems(opts?: {
      platform?: SocialPlatformId
      status?: RendererViralItemStatus
      limit?: number
    }): Promise<RendererViralItem[]>
    updateViralItemStatus(id: string, status: RendererViralItemStatus): Promise<RendererViralItem | null>
    patchViralItem(
      id: string,
      patch: { status?: RendererViralItemStatus; projectId?: string | null },
    ): Promise<RendererViralItem | null>
    listProjectOutputs(projectId: string): Promise<RendererProjectOutputSummary[]>
    stageCloudOutput(input: {
      projectId: string
      outputId?: string | null
    }): Promise<RendererStagedCloudOutput>
    generatePlatformCopies(input: {
      sourceTitle: string
      sourceSummary: string
      platforms: SocialPlatformId[]
      profileId?: string | null
      baseTags?: string[]
      language?: "zh" | "en"
    }): Promise<RendererGeneratedPlatformCopy[]>
    refinePlatformCopy(input: {
      platform: SocialPlatformId
      title: string
      body: string
      tags?: string[]
      profileId?: string | null
      mode?: "shorten" | "polish"
      language?: "zh" | "en"
    }): Promise<RendererGeneratedPlatformCopy>
    listPublications(opts?: {
      platform?: SocialPlatformId
      status?: PublicationStatus
      limit?: number
    }): Promise<RendererPublicationRecord[]>
    createPublishBatch(input: {
      batchId?: string | null
      profileId?: string | null
      projectId?: string | null
      outputId?: string | null
      localVideoPath?: string | null
      coverPath?: string | null
      copies: Array<{
        platform: SocialPlatformId
        title: string
        body: string
        tags: string[]
        aiLabeled?: boolean
      }>
    }): Promise<RendererPublicationRecord[]>
    updatePublication(id: string, patch: RendererPublicationPatch): Promise<RendererPublicationRecord | null>
    removePublication(id: string): Promise<void>
    launchPublishPrefill(publicationId: string): Promise<RendererPublishPrefillResult>
    launchBatchPrefill(input: {
      batchId?: string | null
      publicationIds?: string[]
    }): Promise<RendererBatchPrefillResult>
    pickMediaFile(kind: "video" | "image"): Promise<string | null>
    listMetricSnapshots(publicationId?: string, limit?: number): Promise<RendererMetricSnapshot[]>
    recordMetricSnapshot(input: RendererMetricSnapshotInput): Promise<RendererMetricSnapshot>
    syncCreatorMetrics(platform: SocialPlatformId): Promise<RendererSyncMetricsResult>
    syncAllCreatorMetrics(): Promise<RendererSyncAllMetricsResult>
    generateAiReview(opts?: { language?: "zh" | "en"; force?: boolean }): Promise<RendererAiReviewResult>
  }
  readonly render: {
    getCapabilities(forceRefresh?: boolean): Promise<DesktopRenderCapabilities>
    getStatus(): Promise<DesktopLocalRenderStatus>
    ensureLocal(): Promise<DesktopLocalRenderStatus>
    stopLocal(): Promise<DesktopLocalRenderStatus>
  }
  readonly recorder: {
    getState(): Promise<ScreenRecorderState>
    openOverlay(opts?: { snapRookieWindow?: boolean }): Promise<ScreenRecorderState>
    captureScreenshot(opts?: ScreenshotCaptureRequest): Promise<ScreenshotCaptureResult>
    stop(): Promise<string | null>
    cancel(): Promise<void>
    openFolder(): Promise<void>
    revealLast(): Promise<boolean>
    listRecordings(): Promise<LocalRecordingItem[]>
    deleteRecording(filename: string): Promise<boolean>
    revealRecording(filename: string): Promise<boolean>
    onChanged(listener: (state: ScreenRecorderState) => void): () => void
  }
}
