import type { ProviderId } from "../agents/types"

export interface LocalSessionSummary {
  id: string
  projectId: string
  providerId: ProviderId
  model: string
  title: string
  createdAt: string
  updatedAt: string
  running: boolean
}

export interface LocalSessionRecord extends LocalSessionSummary {
  remoteSessionId: string | null
}

export interface LocalTurnImageInput {
  name?: string
  mimeType: string
  dataBase64: string
}

export interface StartLocalTurnInput {
  projectId: string
  sessionId?: string
  providerId: ProviderId
  model: string
  effort?: string
  prompt: string
  images?: LocalTurnImageInput[]
  userAssets?: unknown[]
  selectionContext?: Record<string, unknown>
}

export interface WorkbenchVersionRef {
  composition_id?: string
  composition_version_id: string
  version?: number
  content_digest?: string
}

export interface LocalContextUsage {
  conversation_id: string
  input_tokens: number
  capacity: number
  estimated: boolean
  observed_at: number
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
      usage: LocalContextUsage
    }
  | {
      type: "workbench_version_updated"
      projectId: string
      versionRef: WorkbenchVersionRef
    }
  | {
      type: "sessions_changed"
      projectId: string
    }
