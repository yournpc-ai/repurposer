import { apiFetch, API_URL } from "@/lib/api"
import type { DirectorScriptBlock } from "@/components/chat/domainTypes"
import type { SkillOption } from "@/lib/skills"
import type { CompositionTemplateSummary } from "@/lib/templates"

export type StepPlanStatus = "pending" | "in_progress" | "done" | "skipped" | "failed" | "stopped"

export interface StepPlanItem {
  title: string
  status: StepPlanStatus
}

export type MessageFeedbackRating = "good" | "bad"

export const FEEDBACK_TAGS = [
  "visual_quality",
  "pacing",
  "copy",
  "misunderstood",
  "tool_error",
] as const

export type FeedbackTag = (typeof FEEDBACK_TAGS)[number]

export interface MessageFeedbackSummary {
  rating: MessageFeedbackRating
  reason?: string | null
  tags: string[]
  updated_at?: string | null
}

export interface CompactSummary {
  summary: string
  key_decisions: string[]
  compacted_through_seq: number
  compacted_at: string
  message_count: number
}

export interface CompactConversationResponse extends CompactSummary {
  conversation_id: string
}

export interface ProjectConversationSummary {
  id: string
  project_id: string
  title: string
  created_at: string
  updated_at: string | null
  message_count: number
  has_active_job: boolean
  has_pending_question?: boolean
  session_state?: "working" | "awaiting_approval" | "awaiting_input" | "failed" | "idle"
  compacted: boolean
  compacted_at: string | null
}

/** Immutable preview projection published with a version by the package service. */
export interface HtmlRuntimePreview {
  opening_frame: number
  entry_url: string
  manifest: {
    contract_version: 1
    mode: "preview_live"
    entry: string
    provenance: { composition_id: string; version_id: string; content_digest: string; runtime_digest: string }
    output: { width: number; height: number; timebase: number; fps: { num: number; den: number } }
    duration_frames: number
    assets: { path: string; sha256: string }[]
    scenes: {
      scene_id: string
      scene_digest: string
      start_frame: number
      end_frame: number
      heavy_3d: boolean
      program?: { asset_path: string; sha256: string; kind: "html" | "canvas2d" | "svg" | "webgl"; frame_offset?: number; params: Record<string, unknown> }
    }[]
    audio_buses: unknown
  }
  audio_events?: unknown
}

export interface WorkbenchVersion {
  supports_html_runtime?: boolean
  width?: number | null
  height?: number | null
  script_id?: string | null

  content_digest: string
  version_id: string
  version: number
  duration_seconds: number
  video_clip_ids?: string[]
  is_head: boolean
  created_at: string | null
}

export interface WorkbenchComposition {
  composition_id: string
  name: string | null
  current_version_id: string | null
  versions: WorkbenchVersion[]
}

export interface WorkbenchOutput {
  id: string
  type: string
  status: string
  files: Record<string, string | null | undefined>
  composition_id: string | null
  composition_version_id: string | null
  created_at: string | null
}

export interface WorkbenchAsset {
  id: string
  type: string
  title: string | null
  file_url: string | null
  processing_status: string
  meta: Record<string, unknown>
  created_at: string | null
}

export type WorkbenchActiveJobKind =
  | "export"
  | "image"
  | "voice"
  | "music"
  | "asset_processing"
  | string

export interface WorkbenchActiveJob {
  job_id: string
  kind: WorkbenchActiveJobKind
  status: "queued" | "running" | string
  label_key?: string
  conversation_id: string | null
  receipt_id: string | null
  target_version_id: string | null
  created_at: string | null
}

export interface WorkbenchData {
  documents?: DirectorScriptBlock[]
  project: {
    id: string
    title: string
    language: string | null
    status: string
    updated_at: string | null
  }
  compositions: WorkbenchComposition[]
  outputs: WorkbenchOutput[]
  assets: WorkbenchAsset[]
  active_jobs: WorkbenchActiveJob[]
  templates?: CompositionTemplateSummary[]
  skills: SkillOption[]
}

export const CONVERSATIONS_CHANGED_EVENT = "repurposer:conversations-changed"
export const CONVERSATION_ACTIVITY_EVENT = "repurposer:conversation-activity"

const BACKGROUND_HANDOFF_GRACE_MS = 8_000

const busyConversationKeys = new Set<string>()
const busyProjectByKey = new Map<string, string>()
const backgroundBusyDeadlines = new Map<string, number>()
const completedConversationKeys = new Set<string>()
const pendingQuestionKeys = new Map<string, boolean>()
const seenConversationUpdates = new Map<string, number>()

function emitConversationActivity(projectId: string) {
  if (typeof window === "undefined") return
  window.dispatchEvent(
    new CustomEvent(CONVERSATION_ACTIVITY_EVENT, { detail: { projectId } }),
  )
}

export function setConversationBusy(
  projectId: string,
  conversationId: string | null | undefined,
  busy: boolean,
  options?: { markCompleted?: boolean },
) {
  const key = conversationId || `${projectId}:__active__`
  const wasBusy = busyConversationKeys.has(key)
  backgroundBusyDeadlines.delete(key)
  if (busy) {
    busyConversationKeys.add(key)
    busyProjectByKey.set(key, projectId)
    completedConversationKeys.delete(key)
    if (!wasBusy) emitConversationActivity(projectId)
  } else {
    busyConversationKeys.delete(key)
    busyProjectByKey.delete(key)
    if (wasBusy) {
      if (options?.markCompleted !== false) {
        completedConversationKeys.add(key)
      }
      emitConversationActivity(projectId)
    }
  }
}

/** Atomically transfer a local busy key (e.g. `${projectId}:__active__` -> assigned `conversationId`)
 * so the sidebar never observes a zero-busy gap between key reassignment and the conversations fetch. */
export function transferConversationBusy(
  projectId: string,
  fromConversationId: string | null | undefined,
  toConversationId: string | null | undefined,
) {
  const fromKey = fromConversationId || `${projectId}:__active__`
  const toKey = toConversationId || `${projectId}:__active__`
  if (fromKey === toKey) return
  if (!busyConversationKeys.has(fromKey)) return
  busyConversationKeys.add(toKey)
  busyProjectByKey.set(toKey, projectId)
  busyConversationKeys.delete(fromKey)
  busyProjectByKey.delete(fromKey)
  backgroundBusyDeadlines.delete(fromKey)
  completedConversationKeys.delete(toKey)
  emitConversationActivity(projectId)
}

/** Keep a running conversation pinned under Running while the sidebar fetches
 * its server-backed `working` state after the user switches chats. */
export function handoffConversationBusy(
  projectId: string,
  conversationId: string,
) {
  busyConversationKeys.add(conversationId)
  busyProjectByKey.set(conversationId, projectId)
  backgroundBusyDeadlines.set(conversationId, Date.now() + BACKGROUND_HANDOFF_GRACE_MS)
  completedConversationKeys.delete(conversationId)
  emitConversationActivity(projectId)
  notifyConversationsChanged(projectId)
}

/** Release handed-off local busy markers once the server snapshot confirms
 * `working` (so server truth + background polling own the Running state) or
 * once the brief POST-commit grace window expires. */
export function settleBackgroundBusyConversations(
  projectId: string,
  conversations: Iterable<
    string | Pick<ProjectConversationSummary, "id" | "session_state" | "has_active_job">
  >,
) {
  const now = Date.now()
  let changed = false
  for (const item of conversations) {
    const id = typeof item === "string" ? item : item.id
    const deadline = backgroundBusyDeadlines.get(id)
    if (deadline === undefined) continue
    if (typeof item !== "string") {
      const serverWorking = item.session_state === "working" || Boolean(item.has_active_job)
      if (!serverWorking && now < deadline) continue
    }
    backgroundBusyDeadlines.delete(id)
    busyProjectByKey.delete(id)
    if (busyConversationKeys.delete(id)) changed = true
  }
  if (changed) emitConversationActivity(projectId)
}

export function setConversationPendingQuestion(
  projectId: string,
  conversationId: string | null | undefined,
  pending: boolean,
) {
  const key = conversationId || `${projectId}:__active__`
  const prev = pendingQuestionKeys.get(key)
  if (prev === pending) return
  pendingQuestionKeys.set(key, pending)
  if (pending) {
    completedConversationKeys.delete(key)
  }
  emitConversationActivity(projectId)
}

export function markConversationCompleted(
  projectId: string,
  conversationId: string | null | undefined,
) {
  if (!conversationId) return
  busyConversationKeys.delete(conversationId)
  busyProjectByKey.delete(conversationId)
  backgroundBusyDeadlines.delete(conversationId)
  if (!completedConversationKeys.has(conversationId)) {
    completedConversationKeys.add(conversationId)
    emitConversationActivity(projectId)
  }
}

export function markConversationSeen(
  projectId: string,
  conversationId: string | null | undefined,
  updatedAt?: string | null,
) {
  const key = conversationId || `${projectId}:__active__`
  const activeKey = `${projectId}:__active__`
  let changed = false
  // Compare server timestamps only, independent of the browser clock.
  const timestamp = updatedAt ? Date.parse(updatedAt) : NaN
  if (timestamp > (seenConversationUpdates.get(key) ?? 0)) {
    seenConversationUpdates.set(key, timestamp)
    changed = true
  }
  if (completedConversationKeys.delete(key)) changed = true
  if (completedConversationKeys.delete(activeKey)) changed = true
  if (changed) emitConversationActivity(projectId)
}

export function getConversationActivitySnapshot(): {
  busy: ReadonlySet<string>
  busyByProject: ReadonlyMap<string, ReadonlySet<string>>
  backgroundBusy: ReadonlySet<string>
  completed: ReadonlySet<string>
  pendingQuestion: ReadonlyMap<string, boolean>
  seenUpdates: ReadonlyMap<string, number>
} {
  const busyByProject = new Map<string, Set<string>>()
  for (const key of busyConversationKeys) {
    const pid = busyProjectByKey.get(key)
    if (!pid) continue
    let set = busyByProject.get(pid)
    if (!set) {
      set = new Set<string>()
      busyByProject.set(pid, set)
    }
    set.add(key)
  }
  return {
    busy: new Set(busyConversationKeys),
    busyByProject,
    backgroundBusy: new Set(backgroundBusyDeadlines.keys()),
    completed: new Set(completedConversationKeys),
    pendingQuestion: new Map(pendingQuestionKeys),
    seenUpdates: new Map(seenConversationUpdates),
  }
}

export function notifyConversationsChanged(projectId?: string) {
  if (typeof window === "undefined") return
  window.dispatchEvent(
    new CustomEvent(CONVERSATIONS_CHANGED_EVENT, { detail: { projectId } }),
  )
}

export async function listProjectConversations(
  projectId: string,
  signal?: AbortSignal,
): Promise<ProjectConversationSummary[]> {
  const res = await apiFetch(`/api/v1/projects/${projectId}/conversations`, {
    toast: false,
    signal,
  })
  if (!res.ok) throw new Error("Failed to load conversations")
  return (await res.json()) as ProjectConversationSummary[]
}

export async function createProjectConversation(
  projectId: string,
  title?: string,
): Promise<ProjectConversationSummary> {
  const res = await apiFetch(`/api/v1/projects/${projectId}/conversations`, {
    method: "POST",
    body: title ? { title } : {},
  })
  if (!res.ok) throw new Error("Failed to create conversation")
  const created = (await res.json()) as ProjectConversationSummary
  notifyConversationsChanged(projectId)
  return created
}

export async function renameConversation(
  conversationId: string,
  title: string,
): Promise<ProjectConversationSummary> {
  const res = await apiFetch(`/api/v1/chat/conversations/${conversationId}`, {
    method: "PATCH",
    body: { title },
  })
  if (!res.ok) throw new Error("Failed to rename conversation")
  const updated = (await res.json()) as ProjectConversationSummary
  notifyConversationsChanged(updated.project_id)
  return updated
}

export const CONVERSATION_DELETED_EVENT = "repurposer:conversation-deleted"

export async function deleteConversation(
  conversationId: string,
  projectId?: string,
): Promise<void> {
  const res = await apiFetch(`/api/v1/chat/conversations/${conversationId}`, {
    method: "DELETE",
  })
  if (!res.ok) throw new Error("Failed to delete conversation")
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent(CONVERSATION_DELETED_EVENT, {
        detail: { conversationId, projectId },
      }),
    )
  }
  if (projectId) notifyConversationsChanged(projectId)
}

export async function compactConversation(
  conversationId: string,
  projectId?: string,
): Promise<CompactConversationResponse> {
  const res = await apiFetch(`/api/v1/chat/conversations/${conversationId}/compact`, {
    method: "POST",
  })
  if (!res.ok) throw new Error("Failed to compact conversation")
  const data = (await res.json()) as CompactConversationResponse
  if (projectId) notifyConversationsChanged(projectId)
  return data
}

export async function submitMessageFeedback(
  messageId: string,
  payload: {
    rating: MessageFeedbackRating | null
    reason?: string | null
    tags?: string[]
  },
): Promise<{ message_id: string; feedback: MessageFeedbackSummary | null }> {
  const res = await apiFetch(`/api/v1/chat/messages/${messageId}/feedback`, {
    method: "POST",
    body: payload,
    toast: false,
  })
  if (!res.ok) throw new Error("Failed to submit feedback")
  return (await res.json()) as {
    message_id: string
    feedback: MessageFeedbackSummary | null
  }
}

export async function fetchProjectWorkbench(
  projectId: string,
  signal?: AbortSignal,
): Promise<WorkbenchData> {
  const res = await apiFetch(`/api/v1/projects/${projectId}/workbench`, {
    toast: false,
    signal,
  })
  if (!res.ok) throw new Error("Failed to load workbench")
  return (await res.json()) as WorkbenchData
}

export async function fetchRuntimeBundle(
  projectId: string, versionId: string, signal: AbortSignal,
): Promise<HtmlRuntimePreview> {
  const path = `/api/v1/projects/${projectId}/compositions/${versionId}/runtime-bundle`
  const res = await apiFetch(path, { method: "POST", credentials: "include", redirect: "error", toast: false, signal })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const preview: HtmlRuntimePreview = await res.json()
  const base = new URL(API_URL + path + "/", window.location.href)
  if (typeof preview.entry_url !== "string" || !preview.entry_url.startsWith(path + "/")) {
    throw new Error("Invalid runtime bundle entry")
  }
  const entry = new URL(API_URL + preview.entry_url, window.location.href)
  if (!entry.href.startsWith(base.href)) {
    throw new Error("Invalid runtime bundle entry")
  }
  return { ...preview, entry_url: entry.href }
}

/** Concise relative timestamp shared by message action bars and conversation rows. */
export function formatRelativeTime(
  iso: string | null | undefined,
  t: (key: string, options?: Record<string, unknown>) => string,
  nowMs: number = Date.now(),
): string {
  if (!iso) return ""
  const parsed = Date.parse(iso)
  if (Number.isNaN(parsed)) return ""
  const diffSec = Math.max(0, Math.floor((nowMs - parsed) / 1000))
  if (diffSec < 60) return t("notifications.justNow")
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return t("notifications.minutesAgo", { count: diffMin })
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return t("notifications.hoursAgo", { count: diffHr })
  const diffDays = Math.floor(diffHr / 24)
  return t("notifications.daysAgo", { count: diffDays })
}
