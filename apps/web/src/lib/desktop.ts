import { createContext, createElement, useContext, type ReactNode } from "react"
import type { AuthUser } from "@/lib/auth"
import type { DesktopOpsBridge } from "@/lib/opsTypes"

/**
 * Rookie Desktop bridge, exposed by apps/desktop's preload as `window.rookieDesktop`.
 * Present only inside the desktop app on the trusted Rookie origin; always undefined in browsers.
 * Mirrors apps/desktop/src/shared/protocol.ts (the source of truth).
 */
export type DesktopPlatform = "darwin" | "win32" | "linux"
export type DesktopOAuthProvider = "google" | "github"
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
export type DesktopProviderId = "agy" | "claude-code"
export type DesktopLocalLlmProviderId = "minimax" | "deepseek" | "gemini" | "openai" | "anthropic"

export interface DesktopLocalModelSpec {
  id: string
  name: string
  description: string
  speed: number
  quality: number
}

export interface DesktopProviderTestResult {
  ok: boolean
  latencyMs: number
  checkedAt: string
  error?: string
}

export interface DesktopLocalProviderView {
  id: DesktopLocalLlmProviderId
  name: string
  baseUrl: string
  keyPlaceholder: string
  hasKey: boolean
  keyHint: string | null
  enabledModels: string[]
  availableModels: readonly DesktopLocalModelSpec[]
  lastTest: DesktopProviderTestResult | null
}

export interface DesktopCliModelOption {
  id: string
  name: string
  description: string
  speed: number
  quality: number
  efforts?: Array<"low" | "medium" | "high" | "xhigh" | "max">
}

export interface DesktopCliQuotaWindow {
  label: string
  remainingPct: number
  resetsAt?: string
}

export interface DesktopCliQuotaBucket {
  group: string
  windows: DesktopCliQuotaWindow[]
}

export interface DesktopCliProviderView {
  id: DesktopProviderId
  name: string
  scanned?: boolean
  installed: boolean
  path?: string
  version?: string
  enabledModels: string[]
  availableModels: DesktopCliModelOption[]
  quotas?: DesktopCliQuotaBucket[]
  lastTest: DesktopProviderTestResult | null
  loginCommand: string
  installUrl: string
}

export interface DesktopEnabledLocalModel {
  id: string
  kind?: "api_key" | "cli"
  provider: DesktopLocalLlmProviderId | DesktopProviderId
  providerName: string
  model: string
  name: string
  description: string
  speed: number
  quality: number
  efforts?: Array<"low" | "medium" | "high" | "xhigh" | "max">
  quota?: DesktopCliQuotaBucket
}

export interface DesktopRelayStatus {
  state: "disconnected" | "connecting" | "connected" | "error"
  error?: string
}

export interface DesktopAuthSession {
  token: string
  user: AuthUser
}

export interface DesktopProviderStatus {
  id: DesktopProviderId
  installed: boolean
  path?: string
  version?: string
}

export type DesktopTaskKind = "leads" | "general"
export type DesktopAutomationPlatform = "youtube" | "x" | "web"
export type DesktopCommunityPlatform = "youtube" | "x"
export type DesktopAutomationProviderId = DesktopProviderId | "rookie"
export type DesktopPlatformAccessMode = "extension" | "builtin" | "public" | "none"

export interface DesktopPlatformSessionStatus {
  signedIn: boolean
  mode: DesktopPlatformAccessMode
  checkedAt: string
}

export interface DesktopCommunityBrowserStatus {
  extensionConnected: boolean
  extensionPath: string
  youtube: DesktopPlatformSessionStatus
  x: DesktopPlatformSessionStatus
  platforms?: Partial<Record<string, DesktopPlatformSessionStatus>>
}

export interface DesktopOpenReplyResult {
  opened: true
  copiedToClipboard: boolean
  via: "extension" | "builtin" | "external"
}

export interface DesktopExtensionInstallResult {
  mode: "store" | "guided"
  target: string
  path: string
  copiedUrl: boolean
}

export interface DesktopAutomation {
  id: string
  name: string
  kind: DesktopTaskKind
  platform: DesktopAutomationPlatform
  searchQuery: string | null
  providerId: DesktopAutomationProviderId
  prompt: string
  model: string | null
  timeoutSec: number
  enabled: boolean
  cronExpr: string | null
  timezone: string | null
  catchUpOnWake: boolean
  nextRunAt: string | null
  createdAt: string
  updatedAt: string
}

export interface DesktopAutomationInput {
  id?: string
  name: string
  kind: DesktopTaskKind
  platform?: DesktopAutomationPlatform
  searchQuery?: string | null
  providerId?: DesktopAutomationProviderId
  prompt: string
  model?: string | null
  timeoutSec?: number
  enabled?: boolean
  cronExpr?: string | null
  timezone?: string | null
  catchUpOnWake?: boolean
}

export interface DesktopAgentUsage {
  inputTokens?: number
  outputTokens?: number
  costUsd?: number
}

export interface DesktopAutomationRun {
  id: string
  taskId: string
  trigger: "manual" | "cron" | "wake_catchup"
  status: "running" | "succeeded" | "failed" | "cancelled" | "timed_out"
  providerId: DesktopAutomationProviderId
  startedAt: string
  finishedAt: string | null
  outputText: string | null
  error: string | null
  usage: DesktopAgentUsage | null
  leadCount: number
  projectId: string | null
  sessionId: string | null
}

export type DesktopAgentProgressEvent =
  | { type: "start"; provider: DesktopProviderId; sessionId?: string }
  | { type: "text"; delta: string }
  | { type: "tool"; name: string; input?: unknown }
  | { type: "result"; text: string; structured?: unknown; usage?: DesktopAgentUsage }
  | { type: "error"; message: string }

export type DesktopAutomationRunEvent =
  | { type: "started"; run: DesktopAutomationRun }
  | { type: "progress"; runId: string; event: DesktopAgentProgressEvent }
  | { type: "finished"; run: DesktopAutomationRun; needsLoginPlatform?: DesktopCommunityPlatform }

export interface DesktopLeadRecord {
  id: string
  day: string
  runId: string | null
  productName: string
  postUrl: string
  platform?: string
  websiteUrl?: string
  publishedAt?: string
  commentCount?: number
  visualAngle?: string
  commentDraft: string
  composerPrompt: string
  videoCreated: boolean
  commented: boolean
  skipped: boolean
  actualComment: string | null
  commentUrl: string | null
  projectId: string | null
  notes: string | null
  createdAt: string
  updatedAt: string
}

export interface DesktopLeadPatch {
  videoCreated?: boolean
  commented?: boolean
  skipped?: boolean
  actualComment?: string | null
  commentUrl?: string | null
  projectId?: string | null
  notes?: string | null
}

export interface DesktopDaySummary {
  day: string
  leads: number
  videos: number
  comments: number
  skipped: number
}

export interface DesktopLocalSessionSummary {
  id: string
  projectId: string
  providerId: DesktopProviderId
  model: string
  title: string
  createdAt: string
  updatedAt: string
  running: boolean
}

export interface DesktopLocalTurnImageInput {
  name?: string
  mimeType: string
  dataBase64: string
}

export interface DesktopStartLocalTurnInput {
  projectId: string
  sessionId?: string
  providerId: DesktopProviderId
  model: string
  effort?: string
  prompt: string
  images?: DesktopLocalTurnImageInput[]
  userAssets?: unknown[]
  selectionContext?: Record<string, unknown>
}

export type DesktopAgentStreamEvent =
  | {
      type: "frame"
      sessionId: string
      projectId: string
      frame: Record<string, unknown>
    }
  | {
      type: "context_usage"
      sessionId: string
      projectId: string
      usage: {
        conversation_id: string
        input_tokens: number
        capacity: number
        estimated: boolean
        observed_at: number
      }
    }
  | {
      type: "workbench_version_updated"
      projectId: string
      versionRef: {
        composition_id?: string
        composition_version_id: string
        version?: number
        content_digest?: string
      }
    }
  | {
      type: "sessions_changed"
      projectId: string
    }

export function isLocalSessionId(id: string | null | undefined): id is string {
  return typeof id === "string" && id.startsWith("local:")
}

export function parseCliModelId(
  model: string | null | undefined,
): { providerId: DesktopProviderId; model: string } | null {
  if (typeof model !== "string") return null
  const m = /^cli:(agy|claude-code):(.+)$/.exec(model)
  if (!m) return null
  return { providerId: m[1] as DesktopProviderId, model: m[2]! }
}

export interface DesktopLocalRecording {
  id: string
  filename: string
  title: string
  mediaKind?: "video" | "image"
  filePath: string
  streamUrl: string
  posterUrl: string | null
  sizeBytes: number
  durationSeconds: number | null
  width: number | null
  height: number | null
  createdAt: string
}

export interface DesktopScreenshotResult {
  ok: boolean
  filePath?: string
  filename?: string
  width?: number
  height?: number
  copiedToClipboard?: boolean
  error?: string
}

export interface DesktopRecorderState {
  status: "idle" | "selecting" | "countdown" | "recording" | "processing"
  mode: "region" | "fullscreen"
  startedAt: number | null
  elapsedSeconds: number
  countdownRemaining: number
  outputDir: string
  lastRecordingPath: string | null
  lastRecordingDurationSeconds: number | null
  lastError: string | null
  supported: boolean
}

export interface RookieDesktopBridge {
  readonly env: { isDesktop: true; appVersion: string; platform: DesktopPlatform }
  readonly app?: {
    setLocale?(locale: "zh" | "en"): Promise<void>
    onAction(listener: (action: DesktopAppAction) => void): () => void
  }
  readonly auth?: {
    /** Opens the system browser for OAuth; the result arrives through `onSession`. */
    startBrowserLogin(provider: DesktopOAuthProvider): Promise<void>
    onSession(listener: (session: DesktopAuthSession) => void): () => void
    onError(listener: (reason: string) => void): () => void
  }
  readonly agents?: {
    listProviders(): Promise<DesktopProviderStatus[]>
    listSessions?(projectId?: string): Promise<DesktopLocalSessionSummary[]>
    getSessionTurns?(sessionId: string): Promise<Array<Record<string, unknown>>>
    startTurn?(input: DesktopStartLocalTurnInput): Promise<{ sessionId: string; turnId: string }>
    cancelTurn?(sessionId: string, turnId?: string): Promise<boolean>
    deleteSession?(sessionId: string): Promise<void>
    onEvent?(listener: (event: DesktopAgentStreamEvent) => void): () => void
  }
  readonly models?: {
    listProviders(): Promise<DesktopLocalProviderView[]>
    saveProvider(input: {
      provider: DesktopLocalLlmProviderId
      apiKey?: string | null
      enabledModels?: string[]
    }): Promise<DesktopLocalProviderView>
    testProvider(provider: DesktopLocalLlmProviderId): Promise<DesktopProviderTestResult>
    listCliProviders(forceRefresh?: boolean): Promise<DesktopCliProviderView[]>
    saveCliProvider(input: { provider: DesktopProviderId; enabledModels: string[] }): Promise<DesktopCliProviderView>
    testCliProvider(provider: DesktopProviderId, model?: string): Promise<DesktopProviderTestResult>
    launchCliLogin(provider: DesktopProviderId): Promise<void>
    listEnabled(): Promise<DesktopEnabledLocalModel[]>
    relayStatus(): Promise<DesktopRelayStatus>
    syncAuth(token: string | null): Promise<void>
    onChanged(listener: (payload: { relay: DesktopRelayStatus }) => void): () => void
  }
  readonly automations?: {
    list(): Promise<DesktopAutomation[]>
    upsert(input: DesktopAutomationInput): Promise<DesktopAutomation>
    remove(taskId: string): Promise<void>
    runNow(taskId: string): Promise<DesktopAutomationRun>
    cancelRun(runId: string): Promise<boolean>
    listRuns(taskId?: string, limit?: number): Promise<DesktopAutomationRun[]>
    syncDefaultModel?(model: string | null): Promise<void>
    onRunEvent(listener: (event: DesktopAutomationRunEvent) => void): () => void
  }
  readonly leads?: {
    list(day?: string): Promise<DesktopLeadRecord[]>
    listByRun?(runId: string): Promise<DesktopLeadRecord[]>
    update(id: string, patch: DesktopLeadPatch): Promise<DesktopLeadRecord | null>
    summary(day?: string): Promise<DesktopDaySummary>
  }
  readonly files?: {
    listAuthorizedFolders(): Promise<string[]>
    pickAuthorizedFolder(): Promise<string[]>
    removeAuthorizedFolder(folder: string): Promise<string[]>
  }
  readonly browser?: {
    getStatus(): Promise<DesktopCommunityBrowserStatus>
    openLogin(platform: DesktopCommunityPlatform): Promise<DesktopCommunityBrowserStatus>
    logout(platform: DesktopCommunityPlatform): Promise<DesktopCommunityBrowserStatus>
    openReply(input: {
      platform: DesktopCommunityPlatform
      url: string
      commentDraft: string
    }): Promise<DesktopOpenReplyResult>
    installExtension?(): Promise<DesktopExtensionInstallResult>
    onChanged(listener: (status: DesktopCommunityBrowserStatus) => void): () => void
  }
  readonly ops?: DesktopOpsBridge
  readonly recorder?: {
    getState(): Promise<DesktopRecorderState>
    openOverlay(opts?: { snapRookieWindow?: boolean }): Promise<DesktopRecorderState>
    captureScreenshot?(opts?: {
      target?: "rookie-window" | "fullscreen" | "region"
      rounded?: boolean
      cornerRadiusPt?: number
    }): Promise<DesktopScreenshotResult>
    stop(): Promise<string | null>
    cancel(): Promise<void>
    openFolder(): Promise<void>
    revealLast(): Promise<boolean>
    listRecordings(): Promise<DesktopLocalRecording[]>
    deleteRecording(filename: string): Promise<boolean>
    revealRecording(filename: string): Promise<boolean>
    onChanged(listener: (state: DesktopRecorderState) => void): () => void
  }
}

declare global {
  interface Window {
    rookieDesktop?: RookieDesktopBridge
  }
}

export function desktopBridge(): RookieDesktopBridge | null {
  return typeof window === "undefined" ? null : (window.rookieDesktop ?? null)
}

export function isDesktopUserAgent(ua: string | null | undefined): boolean {
  return /\bRookieDesktop\//.test(ua ?? "")
}

export function desktopPlatformFromUserAgent(ua: string | null | undefined): DesktopPlatform {
  const s = ua ?? ""
  if (/Macintosh|Mac OS X/i.test(s)) return "darwin"
  if (/Windows/i.test(s)) return "win32"
  return "linux"
}

export interface DesktopShellInfo {
  isDesktop: boolean
  platform: DesktopPlatform | null
}

export function detectDesktopOnClient(): DesktopShellInfo {
  if (typeof window === "undefined") return { isDesktop: false, platform: null }
  const bridge = desktopBridge()
  if (bridge) return { isDesktop: true, platform: bridge.env.platform }
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : ""
  if (isDesktopUserAgent(ua)) return { isDesktop: true, platform: desktopPlatformFromUserAgent(ua) }
  if (typeof document !== "undefined" && document.documentElement.dataset.desktop === "true") {
    const raw = document.documentElement.dataset.desktopPlatform
    const platform: DesktopPlatform = raw === "darwin" || raw === "win32" || raw === "linux" ? raw : "darwin"
    return { isDesktop: true, platform }
  }
  return { isDesktop: false, platform: null }
}

const DesktopShellContext = createContext<DesktopShellInfo | null>(null)

export function DesktopShellProvider({
  value,
  children,
}: {
  value: DesktopShellInfo
  children: ReactNode
}) {
  return createElement(DesktopShellContext.Provider, { value }, children)
}

export function useDesktopShell(): DesktopShellInfo {
  const ctx = useContext(DesktopShellContext)
  if (ctx) return ctx
  return detectDesktopOnClient()
}

export const DESKTOP_AUTH_CALLBACK = "rookie://auth/callback"

/** Builds the deep link handed back to the desktop app; only known params are forwarded. */
export function desktopCallbackUrl(search: string): string {
  const source = new URLSearchParams(search)
  const forward = new URLSearchParams()
  for (const key of ["code", "state", "error"]) {
    const value = source.get(key)
    if (value) forward.set(key, value)
  }
  return `${DESKTOP_AUTH_CALLBACK}?${forward.toString()}`
}
