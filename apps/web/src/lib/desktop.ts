import { createContext, createElement, useContext, type ReactNode } from "react"
import type { AuthUser } from "@/lib/auth"

/**
 * Rookie Desktop bridge, exposed by apps/desktop's preload as `window.rookieDesktop`.
 * Present only inside the desktop app on the trusted Rookie origin; always undefined in browsers.
 * Mirrors apps/desktop/src/shared/protocol.ts (the source of truth).
 */
export type DesktopPlatform = "darwin" | "win32" | "linux"
export type DesktopOAuthProvider = "google" | "github"
export type DesktopAppAction =
  | "new-project"
  | "open-settings"
  | "open-search"
  | "toggle-sidebar"
  | "go-back"
  | "go-forward"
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

export interface DesktopAutomation {
  id: string
  name: string
  kind: "leads" | "research"
  provider: DesktopProviderId
  prompt: string
  enabled: boolean
  scheduleCron: string | null
  createdAt: string
  updatedAt: string
}

export interface DesktopAutomationInput {
  id?: string
  name: string
  kind?: "leads" | "research"
  provider: DesktopProviderId
  prompt: string
  enabled?: boolean
  scheduleCron?: string | null
}

export interface DesktopAutomationRun {
  id: string
  automationId: string
  provider: DesktopProviderId
  status: "running" | "succeeded" | "failed" | "cancelled"
  startedAt: string
  finishedAt: string | null
  durationMs: number | null
  tokens: number | null
  summary: string | null
  error: string | null
}

export interface DesktopAutomationRunEvent {
  runId: string
  automationId: string
  type: "started" | "text" | "tool" | "finished"
  text?: string
  tool?: string
  status?: DesktopAutomationRun["status"]
  summary?: string
  error?: string
}

export interface DesktopLeadRecord {
  id: string
  day: string
  automationId: string | null
  runId: string | null
  platform: string
  productName: string
  title: string
  postUrl: string
  author: string | null
  productUrl: string | null
  summary: string
  commentDraft: string
  videoPrompt: string
  commentStatus: "pending" | "commented" | "skipped"
  commentUrl: string | null
  commentedAt: string | null
  projectId: string | null
  videoCreated: boolean
  notes: string | null
  createdAt: string
  updatedAt: string
}

export interface DesktopLeadPatch {
  commentDraft?: string
  videoPrompt?: string
  commentStatus?: "pending" | "commented" | "skipped"
  commentUrl?: string | null
  projectId?: string | null
  videoCreated?: boolean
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

export interface RookieDesktopBridge {
  readonly env: { isDesktop: true; appVersion: string; platform: DesktopPlatform }
  readonly app?: {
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
    onRunEvent(listener: (event: DesktopAutomationRunEvent) => void): () => void
  }
  readonly leads?: {
    list(day?: string): Promise<DesktopLeadRecord[]>
    update(id: string, patch: DesktopLeadPatch): Promise<DesktopLeadRecord | null>
    summary(day?: string): Promise<DesktopDaySummary>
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
