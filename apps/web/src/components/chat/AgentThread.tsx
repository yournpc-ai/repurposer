"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import {
  Plus,
  Upload,
} from "@/components/ui/icons"

import { apiFetch } from "@/lib/api"
import {
  chatAttachmentFromAsset,
  messageAssetsFromAttachments,
  type FirstMessageHandoff,
} from "@/lib/chatAttachments"
import { armAnswerWatchdog } from "@/lib/answerWatchdog"
import { inferAssetType } from "@/lib/asset-type"
import { streamAnswer, streamChat, streamResume, StreamTurnError, questionSettledCode } from "@/lib/chat-stream"
import { useQuestionDockController } from "./hooks/useQuestionDockController"
import { useRunReattach } from "./hooks/useRunReattach"
import { StreamTransportError } from "@/lib/streamTransport"
import { sseProbe } from "@/lib/sse-probe" // TEMPORARY forensics — delete with the probe
import {
  fetchChatSkills,
  sameSkillReference,
  skillOptionForReference,
  type SkillOption,
} from "@/lib/skills"
import { rememberContextUsage } from "@/lib/contextUsage"
import type { ContextUsage } from "@/lib/chatStreamFrames"
import type { ActivityFramePayload } from "@/lib/chat-stream"
import {
  reduceCandidateFrame,
  releaseSettledCandidateRows,
  type ActivityRowFramePayload,
  type CandidateEventPayload,
  type RowAppendPayload,
} from "@/lib/chatStreamFrames"
import { buildConversationUnits, closeWorkSegment } from "./timeline/project"
import { foldActivityUnits, isAskUserRow, isCompletedAskUserRow } from "./timeline/activity"
import { selectChatLiveState } from "./timeline/liveState"
import {
  asCreditsInsufficient,
  type CreditsInsufficientDetail,
} from "@/lib/credits"
import { createTypewriter } from "@/lib/typewriter"
import { downloadOutput } from "@/components/results/downloadOutput"
import { cn } from "@/lib/utils"
import { useSettingsDialog } from "@/components/settings/settings-dialog-context"
import {
  assetTypeKind,
  outputMentionLabel,
  outputMentionName,
  type ChatMention,
  type MentionContext,
} from "@/lib/mentions"
import type { MediaRegionSelection } from "@/lib/mediaRegionSelection"
import { isChatVideoOutput } from "@/lib/anchorCards"
import {
  MentionEditor,
  type MentionEditorHandle,
} from "@/components/mentions/MentionEditor"
import { toast } from "sonner"

import { Button } from "@/components/ui/button-clean"
import { Card } from "@/components/ui/card-clean"
import { ChatOutputViewer } from "@/components/chat/ChatOutputViewer"
import { AsyncJobStrip } from "@/components/workbench/AsyncJobStrip"
import { useOptionalWorkbench } from "@/components/workbench/WorkbenchContext"
import {
  notifyConversationsChanged,
  getConversationActivitySnapshot,
  setConversationBusy,
  setConversationPendingQuestion,
  type CompactSummary,
  type MessageFeedbackSummary,
  type StepPlanItem,
} from "@/lib/workbench"
import { createSpeechSegments, isSpeechSegmentRow } from "./timeline/speech"
import { ContextRing } from "@/components/composer/ContextRing"
import { Tooltip as ComposerTooltip } from "@/components/ui/tooltip-clean"
import { ComposerIconButton } from "@/components/composer/ComposerIconButton"
import { ComposerSendButton } from "@/components/composer/ComposerSendButton"
import { ReasoningEffortPill } from "@/components/composer/ReasoningEffortPill"
import { useReasoningEffort } from "@/lib/reasoningEffort"
import {
  mapHistoryRows,
  parseStepsPlan,
  messageReceiptFacts,
  activityRowFrame,
  askActivityId,
  answeredQuestionIdFromIntent,
  isNonRenderIntent,
  deliveryOutputRefs,
  questionEcho,
  bareQuestion,
  type HistoryRow,
} from "./timeline/history"
import type {
  BriefAnswerItem,
  OverlayMessage,
  ProjectAsset,
  QuestionMessage,
  SuggestionPill,
} from "./timeline/types"
import type { VideoPresentationRecoveryFact } from "./timeline/reveal"
import {
  applyStoppedTurnFrontier,
  visibleFrontierForTurn,
  type ChatTurnVisibleFrontier,
} from "./timeline/visibility"
import type { RegisterStructureVisibility } from "./structureVisibility"
import {
  answerEnvelopeProse,
  planEnvelopePacing,
  spliceAnswerEnvelope,
} from "./answerSettlement"
import {
  buildRecoveredProseMessage,
  insertRecoveredMessage,
  isTurnOwner,
  prependMissingHistory,
  reconcilePersistedFailure,
  releaseTurnOwner,
  stampServerMessageId,
  stampMessagePresentation,
} from "./liveMessageReconcile"
import { matchOptionByText } from "./optionMatch"
import {
  resetActivities,
  sweepActivities,
  upsertActivityFrame,
} from "./activityReducer"
import {
  QuestionDock,
} from "@/components/chat/QuestionDock"
import { ChatConversation } from "./ChatConversation"
import { ThreadLoadingSkeleton } from "./ThreadLoadingSkeleton"
import { AssetChips } from "@/components/home/AssetChips"
import type { ChatAttachment, ChatOutputEntry, Output } from "@/lib/types"
import {
  acceptsStagedFile,
  probeMediaDims,
} from "@/lib/stagedFiles"
import { putWithProgress } from "@/lib/stagingUploads"
import { useFileDrop } from "@/lib/useFileDrop"

/** Dead-stream detection (2026-10-15, 4427f90f 事故取证): the server
 * guarantees ONE frame at least every 15s (the bare-{} thinking keepalive),
 * so a turn with 45s of total frame silence is a dead pipe by construction
 * — never a slow model. The watchdog aborts the zombie stream; the
 * reconcile then pulls the turn's landed rows from the archive (the answer
 * commits server-side regardless — the archive replay proved it). The same
 * trigger fires on visibility-resume: a page frozen mid-turn (background
 * tab throttles/suspends the typewriter's timers) wakes to a stream that
 * will never finish processing, and the archive is again the truth. */
const STREAM_SILENCE_DEAD_MS = 45_000
const STREAM_WATCHDOG_TICK_MS = 10_000
const RECONCILE_POLL_MS = 5_000
const RECONCILE_CAP_MS = 5 * 60_000

/** The answer turn's dead-stream watchdog (the chat turn's machinery twin,
 * minimal form — the timing machine is the extracted pure seam
 * lib/answerWatchdog.ts): the answer endpoint shares the server's keepalive
 * guarantee (the pump's bare-{} thinking frame at least every 15s), so 45s
 * of total frame silence is a dead pipe by construction — never a slow
 * model. Answer turns have NO user stop and no reconcile (the
 * archive-pacing machinery stays the chat turn's own): the abort routes
 * into the caller's ordinary catch, which rolls the optimistic block back,
 * restores the dock's beat and releases the composer — a retry self-heals
 * (an answer that did land server-side settles the re-click quietly via the
 * settled-question codes). Without it a silently dead pipe left chatBusy
 * stuck forever: the now-line shimmered and the composer stayed dead until
 * a manual refresh. */

/** A file staged in the input group, mid-lifecycle: picked → uploading
 * (direct-to-storage, same 3-step flow as the composer — XHR-backed so the
 * chip shows the REAL %, 2026-09-24 composer/recipe parity) → done (a real
 * project asset) / error (retry or remove). Nothing enters the flow until
 * the user presses send — the chips ride the next user bubble. */
interface StagedUpload {
  localId: string
  file: File
  status: "uploading" | "done" | "error"
  /** 0..1 while uploading (XHR progress events; fetch has none). */
  progress: number
  asset?: ProjectAsset
  /** Restored chips keep the original byte size; their File is metadata-only. */
  size?: number
}

interface ActiveChatStop {
  controller: AbortController
  turnIdPromise: Promise<string | null>
  resolveTurnId: (turnId: string | null) => void
  draft: string
  mentions: ChatMention[]
  skill: SkillOption | null
  staged: StagedUpload[]
  stopOutcome: "cancelled" | "retracted" | null
  frontier: ChatTurnVisibleFrontier | null
  stopRequested: boolean
  /** Set while the control request is in flight; a quiet SSE close awaits it. */
  stopPromise: Promise<void> | null
}

function restoredStagedUploads(attachments: readonly ChatAttachment[]): StagedUpload[] {
  return messageAssetsFromAttachments(attachments).map((asset, index) => {
    const attachment = attachments[index]
    const mime =
      attachment.type === "file"
        ? "application/octet-stream"
        : `${attachment.type}/*`
    return {
      localId: `restored-${attachment.id}`,
      // A restored chip never uploads again: status=done + asset is the real
      // already-persisted Asset. The empty File supplies chip metadata only.
      file: new File([], attachment.name, { type: mime }),
      status: "done",
      progress: 1,
      asset,
      size: attachment.size,
    }
  })
}

function isMediaApproval(message: QuestionMessage) {
  const intent = message.intent as { native_call_id?: unknown } | null
  const options = message.question?.options ?? []
  return typeof intent?.native_call_id === "string" && options.length === 2 &&
    options.some((option) => option.id === "approve") && options.some((option) => option.id === "decline")
}

/** 形态律 (ADR-053 R1): a TEXT question (options/items-empty) never docks —
 * it lives in the flow as a plain assistant message, so a refresh / revival
 * fetch keeps nothing for the pill. Task plans and questions with options or
 * grouped items dock as before. */
export function dockWorthyQuestion(q: QuestionMessage | null): QuestionMessage | null {
  return q &&
    (askActivityId(q) || (q.question?.options?.length ?? 0) > 0 ||
      (q.question?.items?.length ?? 0) > 0)
    ? q
    : null
}

/** Place a question's framing prose immediately BEFORE its sibling ask_user
 * activity row in array order (matching DB seq), so the preceding work fold
 * seals cleanly above the prose while ask_user opens/continues directly below. */
function placeRowBeforeTarget(
  rows: OverlayMessage[],
  rowId: string,
  beforeId: string | undefined,
): OverlayMessage[] {
  if (!beforeId || rowId === beforeId) return rows
  const rowIdx = rows.findIndex((m) => m.id === rowId || m.serverMessageId === rowId)
  const targetIdx = rows.findIndex(
    (m) => m.id === beforeId || m.serverMessageId === beforeId || m.activity?.activity_id === beforeId,
  )
  if (rowIdx < 0 || targetIdx < 0 || rowIdx < targetIdx) return rows
  const next = rows.slice()
  const [moved] = next.splice(rowIdx, 1)
  next.splice(targetIdx, 0, moved)
  return next
}

/** Collect the contiguous activity rowKeys of the active fold containing the
 * pending ask_user row so answering transitions in-place ("Waiting for your
 * answer…" -> "Thinking... Xs") without splitting into two rows prematurely.
 * Reports `standaloneAskRowId` when the ask_user sits directly under prose
 * (no prior non-ask_user tools), so submit can anchor its post-answer thinking
 * clock cleanly and later seal it into "Worked for XXs" once prose/steps/tools land. */
function continuingWorkRowKeysForAsk(
  rows: readonly OverlayMessage[],
  askId: string | undefined,
): { rowKeys: Set<string>; runId: string | null; standaloneAskRowId: string | null } {
  const rowKeys = new Set<string>()
  if (!askId) return { rowKeys, runId: null, standaloneAskRowId: null }
  const askIdx = rows.findIndex(
    (m) => m.id === askId || m.serverMessageId === askId || m.activity?.activity_id === askId,
  )
  if (askIdx < 0) return { rowKeys, runId: null, standaloneAskRowId: null }
  const anchor = rows[askIdx]
  const turnId = anchor.turnId
  const runId = anchor.runId ?? null
  let hasPriorNonAskActivity = false
  for (let i = askIdx; i >= 0; i -= 1) {
    const m = rows[i]
    if (!m.activity) {
      if (m.content.trim() || m.qa || m.role === "user") break
      continue
    }
    if (turnId && m.turnId && m.turnId !== turnId) break
    if (runId && m.runId && m.runId !== runId) break
    if (!isAskUserRow(m.activity)) {
      hasPriorNonAskActivity = true
    }
    rowKeys.add(m.birthKey ?? m.id)
  }
  return {
    rowKeys,
    runId,
    standaloneAskRowId: hasPriorNonAskActivity ? null : anchor.id,
  }
}

/** Seal a trailing live standalone ask_user fold into "Worked for XXs" the moment
 * post-answer steps or a non-ask_user tool lands without intervening prose. */
function sealStandaloneAskFold(
  rows: OverlayMessage[],
  currentRowKeys: Set<string>,
  endedAtMs: number,
): OverlayMessage[] {
  if (currentRowKeys.size === 0 || !Number.isFinite(endedAtMs)) return rows
  const units = foldActivityUnits(buildConversationUnits(rows))
  let targetKey: string | null = null
  for (let i = units.length - 1; i >= 0; i -= 1) {
    const unit = units[i]
    if (
      unit.kind === "activityFold" &&
      unit.openTail &&
      !unit.liveActivity &&
      unit.rows.length > 0 &&
      unit.rows.every(isCompletedAskUserRow) &&
      currentRowKeys.has(unit.rowKey)
    ) {
      targetKey = unit.rowKey
      break
    }
  }
  if (!targetKey) return rows
  const next = closeWorkSegment(rows, currentRowKeys, endedAtMs)
  currentRowKeys.delete(targetKey)
  return next
}

interface AgentThreadProps {
  projectId: string
  conversationId?: string
  prompt: string
  /** The composer's draft, handed over via router state: sent as the first
   * /chat message on mount (mentions + persona choice ride along). Null on
   * restored sessions — the conversation is already on the server. */
  firstMessage?: FirstMessageHandoff | null
  /** A zero-visible Stop retracted the handed-over first Turn. Clear the
   * router handoff so a refresh cannot auto-send the restored draft again. */
  onFirstMessageRetracted?: () => void
  onProjectChanged: () => void | Promise<void>
  onConversationResolved?: (conversationId: string) => void
  externalCompactSummary?: CompactSummary | null
}

export function AgentThread({
  projectId,
  conversationId,
  firstMessage,
  onFirstMessageRetracted,
  onProjectChanged,
  onConversationResolved,
  externalCompactSummary = null,
}: AgentThreadProps) {
  const { openCreditTopup } = useSettingsDialog()
  const { t } = useTranslation()
  const workbench = useOptionalWorkbench()
  const [resolvedConversationId, setResolvedConversationId] = useState<string | null>(
    conversationId ?? null,
  )
  const [compactSummary, setCompactSummary] = useState<CompactSummary | null>(null)
  const [liveSteps, setLiveSteps] = useState<StepPlanItem[] | null>(null)
  const [activeRunId, setActiveRunIdState] = useState<string | null>(null)
  const activeRunIdRef = useRef<string | null>(null)
  const setActiveRunId = useCallback((runId: string | null) => {
    activeRunIdRef.current = runId
    setActiveRunIdState(runId)
  }, [])
  const conversationResolvedRef = useRef(onConversationResolved)
  conversationResolvedRef.current = onConversationResolved
  const conversationQuery = conversationId
    ? `project_id=${projectId}&conversation_id=${encodeURIComponent(conversationId)}`
    : `project_id=${projectId}`
  const {
    pendingQuestion,
    setPendingQuestion,
    groupDraftAnswers,
    setGroupDraftAnswers,
    clearGroupDraftByDigest,
  } = useQuestionDockController(projectId)
  // Read projection of pending_brief.video_presentation. It can only unlock
  // the exact server-authorized delayed-start ACK; it never creates intent.
  const [presentationRecovery, setPresentationRecovery] =
    useState<VideoPresentationRecoveryFact | null>(null)
  const presentationRecoveryGenRef = useRef(0)
  const [answering, setAnswering] = useState(false)
  // System Status label (三概念分家, ADR-087 §1; Phase 3 Batch B): set
  // from the server's labelled assistant.thinking frames — the surviving
  // labels are the film design span's (capturing / storyboarding /
  // storyboard_revision, emitted at real transitions and cleared at the
  // span's exit); every other LLM window wears the base chat.thinking
  // word — a plain black-box window needs no alias, however long it runs.
  // Bare keepalive frames never touch the label.
  // Lifecycle (I-PFA-06 清除协议, 2026-09-18): a label dies two ways — the
  // server's explicit clear frame {phase: null} ends it (every call's
  // name-known moment, and the film span's own exit), or the terminal
  // envelope closes the turn (终帧律 —
  // both stream paths reset at envelope AND failure, never leaving a stale
  // label in state).
  const [thinkingPhase, setThinkingPhase] = useState<string | null>(null)
  const [liveFocus, setLiveFocus] = useState<string | null>(null)

  // The turn's Activity Stream (ADR-087 §3 Phase 2): the LIVE transient
  // channel — it feeds only the now-line (the active row's content). The
  // durable walk never reads this list: settled activity arrives as
  // persisted array rows (assistant.row.append/update → `messages`,
  // ADR-108), and draft/run spans are live-only by law (落定即退役).
  const [activities, setActivities] = useState<ActivityFramePayload[]>([])
  /** CURRENT-turn activity HOST ROW ids. This set is replaced at each turn
   * birth, so old segments cannot reopen or be sealed by a later turn. Each
   * turn keeps its own Set object for async terminal cleanup. */
  const currentActivityRowKeysRef = useRef<Set<string>>(new Set())
  /** Server structure ids whose actual open renderer committed for each Turn.
   * Written synchronously by layout effects, read synchronously by Stop. */
  const visibleStructureTurnsRef = useRef<Map<string, string>>(new Map())
  const registerStructureVisibility = useCallback<RegisterStructureVisibility>(
    (serverMessageId, turnId, visible) => {
      const registry = visibleStructureTurnsRef.current
      if (visible) {
        registry.set(serverMessageId, turnId)
      } else if (registry.get(serverMessageId) === turnId) {
        registry.delete(serverMessageId)
      }
    },
    [],
  )
  /** The live turn starts with its optimistic user/QA id and adopts the
   * server-stamped opening user id without changing any row/block key. */
  const currentTurnRef = useRef<{
    localId: string
    serverId: string | null
    adoptLocal: boolean
  } | null>(null)
  const adoptCurrentTurnId = useCallback((serverId?: string | null) => {
    const current = currentTurnRef.current
    if (current && serverId) current.serverId = serverId
    return current?.serverId ?? serverId ?? (current?.adoptLocal ? current.localId : undefined)
  }, [])
  const reconcileCurrentTurnRows = useCallback((rows: OverlayMessage[]) => {
    const current = currentTurnRef.current
    if (!current?.serverId || current.serverId === current.localId) return rows
    return rows.map((message) =>
      message.turnId === current.localId
        ? { ...message, turnId: current.serverId ?? message.turnId }
        : message
    )
  }, [])
  const activeStepTitleRef = useRef<string | null>(null)
  // The reducer pair is the extracted PURE seam (activityReducer.ts, Phase
  // 3 Batch A) — same upsert/sweep semantics, contract-tested.
  const handleActivityFrame = useCallback((frame: ActivityFramePayload) => {
    if (frame.kind === "focus") {
      setLiveFocus(frame.focus?.trim() || null)
      return
    }
    if (frame.kind === "steps") {
      const nextSteps = Array.isArray(frame.steps) && frame.steps.length > 0 ? frame.steps : null
      const nextActiveTitle =
        nextSteps?.find((step) => step.status === "in_progress")?.title?.trim() || null
      if (activeStepTitleRef.current !== null && nextActiveTitle !== activeStepTitleRef.current) {
        setLiveFocus(null)
      }
      activeStepTitleRef.current = nextActiveTitle
      if (nextSteps && nextSteps.length >= 2) {
        const sealedAt = Date.now()
        setMessages((prev) => sealStandaloneAskFold(prev, currentActivityRowKeysRef.current, sealedAt))
      }
      setLiveSteps(nextSteps)
      return
    }
    setActivities((prev) => upsertActivityFrame(prev, frame))
  }, [])

  // Conversation below the pinned regions (plan card / progress).
  const [messages, setMessages] = useState<OverlayMessage[]>([])
  const interimActivityGatesRef = useRef<Set<string>>(new Set())
  const [interimActivityGateCount, setInterimActivityGateCount] = useState(0)
  const releaseHeldActivityRows = useCallback(() => {
    setMessages((prev) => prev.map((message) =>
      message.activityDisplayHeld
        ? { ...message, activityDisplayHeld: undefined }
        : message
    ))
  }, [])
  const beginInterimActivityGate = useCallback((rowId: string) => {
    interimActivityGatesRef.current.add(rowId)
    setInterimActivityGateCount(interimActivityGatesRef.current.size)
  }, [])
  const settleInterimActivityGate = useCallback((rowId: string) => {
    interimActivityGatesRef.current.delete(rowId)
    const remaining = interimActivityGatesRef.current.size
    setInterimActivityGateCount(remaining)
    if (remaining === 0) releaseHeldActivityRows()
  }, [releaseHeldActivityRows])
  const resetInterimActivityGates = useCallback(() => {
    interimActivityGatesRef.current.clear()
    setInterimActivityGateCount(0)
    releaseHeldActivityRows()
  }, [releaseHeldActivityRows])
  /** Highest persisted transcript position observed from ANY server channel,
   * including non-render rows. Polling compares against the value from before
   * its response: a row merely unknown to this client is not automatically
   * new work for the live edge. */
  const observedSeqRef = useRef<number | null>(null)
  const noteObservedSeq = useCallback((seq?: number | null) => {
    if (seq != null && (observedSeqRef.current == null || seq > observedSeqRef.current)) {
      observedSeqRef.current = seq
    }
  }, [])
  // The defensive sweep (T16-B's client twin — the server sweeps before the
  // envelope, this catches whatever the stream lost): a settling turn never
  // leaves an activity spinning forever (假活跃禁令). Sweeps BOTH seats: the
  // transient now-line list and the array rows embedded in `messages`.
  const settleActivities = useCallback(
    (status: "completed" | "failed" | "cancelled") => {
      activeStepTitleRef.current = null
      setLiveFocus(null)
      if (status === "failed") {
        // Preserve StepsPlanCard on failure and stamp in-progress step red,
        // mirroring the server's persisted steps onto the opening user row.
        setLiveSteps((prev) => {
          if (!prev?.length) return prev
          const failedPlan: StepPlanItem[] = prev.map((item) =>
            item.status === "in_progress" ? { ...item, status: "failed" as const } : item,
          )
          const turnId = currentTurnRef.current?.serverId ?? currentTurnRef.current?.localId
          if (turnId) {
            setMessages((rows) =>
              rows.map((m) =>
                m.role === "user" && (m.id === turnId || m.serverMessageId === turnId || m.turnId === turnId)
                  ? { ...m, steps: failedPlan }
                  : m,
              ),
            )
          }
          return null
        })
      } else {
        setLiveSteps(null)
      }
      setActivities((prev) => sweepActivities(prev, status))
      setMessages((prev) =>
        prev.map((m) =>
          m.activity?.status === "active" && m.activity.call_state !== "awaiting_user" && !m.activity.call_id
            ? { ...m, activity: { ...m.activity, status } }
            : m
        ),
      )
    },
    [],
  )
  // Transcript array mirror (ADR-108 §3): a persisted row appends at its
  // birth (append fixes the position — arrival order IS the array order)
  // and settles in place (update by row id, the position never moves).
  // Rows persist even on a failed turn (诚实 transcript) — never rolled
  // back client-side. Two row families ride the channel: activity rows
  // (intent carries {type:"activity", frame}) and PLAIN assistant rows —
  // the design beat's published storyboard (ADR-129) is code-composed
  // markdown, so it lands atomically (never through the typewriter — the
  // law's atomic-landing twin), after its design activity's settle row.
  const handleRowAppend = useCallback((wire: RowAppendPayload) => {
    const row = wire
    noteObservedSeq(row.seq)
    const turnId = row.turn_id ? adoptCurrentTurnId(row.turn_id) : undefined
    const intentObj = row.intent && typeof row.intent === "object"
      ? (row.intent as Record<string, unknown>)
      : null
    const rowRunId =
      typeof row.run_id === "string" && row.run_id
        ? row.run_id
        : typeof intentObj?.run_id === "string" && intentObj.run_id
          ? intentObj.run_id
          : activeRunIdRef.current ?? undefined
    const frame = activityRowFrame(row.intent)
    if (!frame) {
      const facts = messageReceiptFacts(row.intent)
      const { jobReceipt } = facts
      if (isNonRenderIntent(row.intent, row.blocks)) {
        // When an earlier in-flight MediaJob progress row (e.g. "正在生成旁白。")
        // settles into a non-rendered completed receipt, update its jobReceipt
        // status in-place and clear the stale progress string so the activity
        // row settles cleanly without leaving orphan status text behind.
        if (jobReceipt) {
          setMessages((prev) =>
            prev.some((m) => m.id === row.id || m.serverMessageId === row.id)
              ? prev.map((m) =>
                  m.id === row.id || m.serverMessageId === row.id
                    ? { ...m, jobReceipt, content: "", blocks: undefined }
                    : m,
                )
              : prev,
          )
        }
        return
      }
      const outputRefs = deliveryOutputRefs(row.intent)
      if (outputRefs?.length && row.steps?.length) {
        setLiveSteps(row.steps)
        setLiveFocus(null)
      }
      if (row.role !== "assistant" || (!jobReceipt && !row.content && !row.blocks?.length && !outputRefs?.length)) return
      const isFailure = intentObj?.type === "turn_failed"
      const checkpoint =
        intentObj?.checkpoint && typeof intentObj.checkpoint === "object"
          ? (intentObj.checkpoint as OverlayMessage["failureCheckpoint"])
          : undefined
      setMessages((prev) => {
        const reconciled = reconcileCurrentTurnRows(prev)
        if (reconciled.some((m) => m.id === row.id || m.serverMessageId === row.id)) {
          if (!jobReceipt) return reconciled
          return reconciled.map((m) => m.id === row.id || m.serverMessageId === row.id
            ? { ...m, jobReceipt, content: row.content ?? m.content, blocks: row.blocks ?? m.blocks }
            : m)
        }
        return [
          ...reconciled,
          {
            id: row.id,
            serverMessageId: row.id,
            role: "assistant" as const,
            ...facts,
            content: row.content ?? "",
            ...(isFailure ? { meta: "error" as const, displayRole: "failure_checkpoint" as const } : {}),
            ...(checkpoint ? { failureCheckpoint: checkpoint } : {}),
            ...(row.display_role && !isFailure ? { displayRole: row.display_role } : {}),
            ...(intentObj?.type === "interim_prose" ? { interim: true, displayRole: "stage_note" as const } : {}),
            outputRefs,
            clientVisibleAtMs: row.content?.trim() ? Date.now() : undefined,
            proseDrainedAtMs:
              outputRefs?.length ||
              row.blocks?.some((block) => block.kind === "audio_playback" || block.kind === "image_preview")
                ? Date.now()
                : undefined,
            turnId,
            ...(rowRunId ? { runId: rowRunId } : {}),
            seq: row.seq ?? undefined,
            at: row.created_at ?? undefined,
            blocks: row.blocks?.length ? row.blocks : undefined,
          },
        ]
      })
      return
    }
    currentActivityRowKeysRef.current.add(row.id)
    const appendedAtMs = Date.now()
    setMessages((prev) => {
      const reconciled = reconcileCurrentTurnRows(prev)
      if (reconciled.some((m) => m.id === row.id)) return reconciled
      const base = isAskUserRow(frame)
        ? reconciled
        : sealStandaloneAskFold(reconciled, currentActivityRowKeysRef.current, appendedAtMs)
      return [
        ...base,
        {
          id: row.id,
          serverMessageId: row.id,
          role: "assistant" as const,
          content: "",
          turnId,
          ...(rowRunId ? { runId: rowRunId } : {}),
          seq: row.seq ?? undefined,
          at: row.created_at ?? undefined,
          activity: frame,
          blocks: row.blocks?.length ? row.blocks : undefined,
          outputRefs: deliveryOutputRefs(row.intent),
        },
      ]
    })
  }, [adoptCurrentTurnId, noteObservedSeq, reconcileCurrentTurnRows])
  const handleRowUpdate = useCallback(
    (id: string, frame: ActivityRowFramePayload) => {
      currentActivityRowKeysRef.current.add(id)
      setMessages((prev) =>
        prev.map((m) =>
          m.id === id && m.activity
            ? { ...m, activity: { ...m.activity, ...frame } }
            : m
        ),
      )
    },
    [],
  )

  /** Freeze the current segment without touching any tool's duration_ms.
   * The per-turn host-key Set is captured by the async turn that owns it. */
  const sealCurrentWorkSegment = useCallback(
    (rowKeys: ReadonlySet<string>, endedAtMs: number, startedAtMs?: number) => {
      setMessages((prev) => closeWorkSegment(prev, rowKeys, endedAtMs, startedAtMs))
    },
    [],
  )

  /** speechSegments' FIRST-VISIBLE callback. It runs BEFORE the fragment is
   * appended: the empty pinned row is still open, and `rowId` restricts the
   * seal to segments BEFORE this exact prose row. A preceding interim_prose can
   * therefore never seal a later activity segment; a server timestamp never
   * substitutes for this client display fact. */
  const noteSpeechVisible = useCallback(
    (rowId: string, atMs: number, rowKeys?: ReadonlySet<string>) => {
      setMessages((prev) => {
        const target = prev.find((m) => m.id === rowId)
        if (!target || target.clientVisibleAtMs != null) return prev
        const marked = prev.map((m) =>
          m.id === rowId ? { ...m, clientVisibleAtMs: atMs } : m,
        )
        return rowKeys
          ? closeWorkSegment(marked, rowKeys, atMs, undefined, rowId)
          : marked
      })
    },
    [],
  )
  // Candidate Surface (Workspace 合同 v4.2 C8-c): tool-time sets accumulate
  // outside the visible timeline. Only the final reply's actual prose drain
  // releases them, once, directly behind that reply; interim prose never
  // reveals a player. Idempotent set/selection frames still repaint an
  // existing card in place. Legacy frames without a turn keep their standalone
  // read tolerance. Live-born rows and pending sets roll back if their turn
  // fails; completed turns persist the same post-reply order in candidates_log.
  const liveCandidateRowsRef = useRef<Set<string>>(new Set())
  const pendingCandidateRowsRef = useRef<OverlayMessage[]>([])
  const candidateTurnSnapshotRef = useRef<Map<string, number[]>>(new Map())
  const handleCandidatesFrame = useCallback((event: CandidateEventPayload) => {
    const at = new Date().toISOString()
    if (
      event.kind === "set" ||
      event.kind === "sfx_set" ||
      event.kind === "music_set" ||
      event.kind === "video_preset_set" ||
      event.kind === "voice_set"
    ) {
      liveCandidateRowsRef.current.add(`live-cand-${event.candidate_set_id}`)
    }
    if (event.kind === "selection" || event.turn_id) {
      pendingCandidateRowsRef.current = reduceCandidateFrame(
        pendingCandidateRowsRef.current,
        event,
        at,
      )
    }
    setMessages((prev) => {
      const exists = prev.some(
        (message) => message.candidates?.candidateSetId === event.candidate_set_id,
      )
      if (!exists && (event.kind === "selection" || event.turn_id)) return prev
      return reduceCandidateFrame(prev, event, at)
    })
  }, [])
  // C8-c 失败回滚: drop the live candidate rows born by THIS turn (the
  // server rolled their door writes back with it; the committed earlier
  // turns' rows are immune — the ref clears at every turn's start).
  const rollbackCandidateRows = useCallback(() => {
    pendingCandidateRowsRef.current = []
    const doomed = liveCandidateRowsRef.current
    const selections = candidateTurnSnapshotRef.current
    setMessages((prev) => prev
      .filter((m) => !doomed.has(m.id))
      .map((m) => {
        if (!m.candidates) return m
        const selected = selections.get(m.candidates.candidateSetId)
        return selected && m.candidates.selected !== selected
          ? { ...m, candidates: { ...m.candidates, selected: [...selected] } }
          : m
      }))
    doomed.clear()
  }, [])
  const [input, setInput] = useState("")
  const [mentions, setMentions] = useState<ChatMention[]>([])
  const [selectedSkill, setSelectedSkill] = useState<SkillOption | null>(null)
  const [skillOptions, setSkillOptions] = useState<SkillOption[]>([])
  const rememberSkillOption = useCallback((option: SkillOption | null) => {
    if (!option) return
    setSkillOptions((current) =>
      current.some((item) => sameSkillReference(item.reference, option.reference))
        ? current
        : [...current, option],
    )
  }, [])
  const handleSkillChange = useCallback((option: SkillOption | null) => {
    setSelectedSkill(option)
    rememberSkillOption(option)
  }, [rememberSkillOption])
  const [chatBusy, setChatBusy] = useState(false)
  const [recoveredJobTurn, setRecoveredJobTurn] = useState<string | null>(null)
  const liveConversationKey = resolvedConversationId ?? conversationId ?? null
  const isTurnWorking = chatBusy || answering || recoveredJobTurn !== null
  useEffect(() => {
    setConversationBusy(projectId, liveConversationKey, isTurnWorking)
  }, [projectId, liveConversationKey, isTurnWorking])
  useEffect(() => {
    return () => {
      // Unmounting when navigating away (e.g. to /presets) must never stamp a
      // fake "Completed" badge; release the local override and let the sidebar
      // reflect the server's live has_active_job state.
      const wasWorking = getConversationActivitySnapshot().busy.has(liveConversationKey || `${projectId}:__active__`)
      setConversationBusy(projectId, liveConversationKey, false, { markCompleted: false })
      if (wasWorking) notifyConversationsChanged(projectId)
    }
  }, [projectId, liveConversationKey])
  const [stopPending, setStopPending] = useState(false)
  // Typewriter busy/idle edge. The bottom now seat also requires an actually
  // released non-whitespace fragment: buffered envelope text is not visible
  // prose. An existing current fold owns the live label in place and seals
  // on speechSegments' first-visible signal, not on this flag alone.
  const [proseActive, setProseActive] = useState(false)
  // The editor is DOM-owned (MentionEditor): `input`/`mentions` are its
  // onChange mirrors, kept only as the send payload; the live-text ref backs
  // the failed-turn rollback's "don't clobber fresh typing" guard.
  const editorRef = useRef<MentionEditorHandle>(null)
  const inputMirrorRef = useRef("")
  const handleEditorChange = useCallback(
    (text: string, ms: ChatMention[]) => {
      inputMirrorRef.current = text
      setInput(text)
      setMentions(ms)
    },
    [],
  )
  // Mid-conversation uploads (the chat input's attach button) STAGE inside
  // the input group as lifecycle chips (uploading → done/error) and ride the
  // next send — picking a file never sends anything by itself.
  const [staged, setStaged] = useState<StagedUpload[]>([])
  const [reasoningEffort, setReasoningEffort] = useReasoningEffort()
  const fileInputRef = useRef<HTMLInputElement>(null)
  // Source materials shown as attachments on the opening prompt.
  const [assets, setAssets] = useState<ProjectAsset[]>([])

  const firstMessageSentRef = useRef(false)
  const [openingHistory, setOpeningHistory] = useState<"loading" | "empty" | "occupied" | "failed">("loading")
  const [historyAttempt, setHistoryAttempt] = useState(0)
  const abortRef = useRef<AbortController | null>(null)
  const activeChatStopRef = useRef<ActiveChatStop | null>(null)
  const activeAnswerStopRef = useRef<{
    controller: AbortController
    turnId: string | null
    markStopped: () => void
  } | null>(null)
  /** The Turn owning the global pending flag; late old requests cannot clear
   * or retain a successor Turn's Stop control. */
  const stopPendingOwnerRef = useRef<ActiveChatStop | null>(null)
  /** Dead-stream machinery (see the module constants): the last frame's
   * receipt stamp (the watchdog's liveness read), the dead flag (set before
   * any machinery-triggered abort so the catch/continuation bail to the
   * reconcile), the reconcile's generation + running guards, and the server
   * row ids the reconcile already rendered (double-render guard vs a
   * hung continuation resuming late). */
  const lastFrameAtRef = useRef(0)
  const turnStartMsRef = useRef(0)
  const deadStreamRef = useRef(false)
  // 终帧落旗: set the moment the turn.completed envelope arrives — the pipe
  // is DONE then (no frame ever follows), so the dead-stream machinery's
  // whole domain ends there. The watchdog and the visibility trigger both
  // retire on this flag: post-terminal silence is expected, never death.
  const terminalReceivedRef = useRef(false)
  const reconcileGenRef = useRef(0)
  const reconcileRunningRef = useRef<number | null>(null)
  const reconciledIdsRef = useRef<Set<string>>(new Set())
  const projectChangedRef = useRef(onProjectChanged)
  projectChangedRef.current = onProjectChanged

  // The pending question is a plain DB row — fetching the project
  // conversation rebuilds the dock after refresh / on any device, whatever
  // the phase (task_book while confirming, question once the chat loop asks).
  const fetchPendingQuestion = useCallback(async (): Promise<QuestionMessage | null> => {
    try {
      const res = await apiFetch(`/api/v1/chat/conversation?${conversationQuery}`, {
        toast: false,
      })
      if (!res.ok) return null
      const data = (await res.json()) as { id?: string; pending_question?: QuestionMessage | null }
      if (data.id) {
        setResolvedConversationId(data.id)
        conversationResolvedRef.current?.(data.id)
      }
      return data.pending_question ?? null
    } catch {
      return null
    }
  }, [conversationQuery])

  /** One server-born speech path for trigger arrival and disconnect recovery.
   * The first actually released non-whitespace fragment marks the message
   * and seals ONLY the matching run-delivery segment. Buffered text, empty
   * fragments and unrelated assistant rows never close it. */
  const pacePersistedMessage = useCallback(
    async (
      wire: {
        id: string
        content?: string | null
        created_at?: string
        turn_id?: string | null
        intent?: unknown
        blocks?: QuestionMessage["blocks"]
        seq?: number | null
      },
      {
        suggestions,
        fresh = true,
      }: {
        suggestions?: SuggestionPill[]
        fresh?: boolean
      } = {},
    ) => {
      const row = wire
      noteObservedSeq(row.seq)
      const message = buildRecoveredProseMessage({
        id: row.id,
        seq: row.seq,
        createdAt: row.created_at,
        turnId: row.turn_id,
        blocks: row.blocks,
        outputRefs: deliveryOutputRefs(row.intent),
        intent: row.intent,
      })
      setMessages((prev) => insertRecoveredMessage(prev, message, { fresh }))
      const text = (row.content ?? "").trim()
      let visibleLength = 0
      let sawVisible = false
      const tw = createTypewriter((fragment) => {
        if (!sawVisible && fragment.trim().length > 0) {
          sawVisible = true
          const atMs = Date.now()
          noteSpeechVisible(row.id, atMs)
        }
        // Two reads can observe this server row before React commits the first.
        visibleLength += fragment.length
        const visibleText = text.slice(0, visibleLength)
        setMessages((prev) => prev.map((m) =>
          m.id === row.id && m.streaming && m.content.length < visibleText.length
            ? { ...m, content: visibleText } : m,
        ))
      }, setProseActive)
      // Server-born prose still paces out; never flush the whole row.
      tw.push(text)
      await tw.drain()
      tw.flush()
      setMessages((prev) =>
        prev.map((m) =>
          m.id === row.id
            ? {
                ...m,
                streaming: false,
                proseDrainedAtMs: m.proseDrainedAtMs ?? Date.now(),
                ...(suggestions === undefined ? {} : { suggestions }),
              }
            : m,
        ),
      )
    },
    [noteObservedSeq, noteSpeechVisible],
  )

  const refreshPresentationRecovery = useCallback(async () => {
    const generation = ++presentationRecoveryGenRef.current
    try {
      const response = await apiFetch(`/api/v1/projects/${projectId}/results`, { toast: false })
      if (!response.ok) return
      const data = await response.json() as {
        pending_brief?: { video_presentation?: VideoPresentationRecoveryFact | null } | null
      }
      if (generation === presentationRecoveryGenRef.current) {
        setPresentationRecovery(data.pending_brief?.video_presentation ?? null)
      }
    } catch {
      // A failed refresh leaves the last confirmed presentation visible.
    }
  }, [projectId])

  useEffect(() => {
    void refreshPresentationRecovery()
  }, [refreshPresentationRecovery])

  useEffect(() => {
    let cancelled = false
    fetchPendingQuestion().then((q) => {
      if (!cancelled) {
        setPendingQuestion(dockWorthyQuestion(q))
      }
    })
    return () => {
      cancelled = true
    }
  }, [fetchPendingQuestion])

  // Confirm-phase archive replay (B1): the conversation's message rows are
  // the durable record — on open, rebuild the flow from them so a refresh or
  // another device no longer loses capability answers / past refinements.
  // 归档单一源: every archived row renders, the opener included (no prop
  // lane, no skip predicate). 形态律 (ADR-053 R1): a still-pending
  // OPTIONS question docks above the input (the fetch effect holds it),
  // never in the flow; a TEXT question (options-empty) IS a plain flow
  // message, pending or answered. Best-effort: the live flow works without
  // it.
  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let watchingMedia = false
    const load = async () => {
      try {
        const convRes = await apiFetch(`/api/v1/chat/conversation?${conversationQuery}`, {
          toast: false,
        })
        if (convRes.status === 404) {
          if (!cancelled) setOpeningHistory("empty")
          return
        }
        if (!convRes.ok) throw new Error("Conversation unavailable")
        const conv = (await convRes.json()) as {
          id?: string
          active_run?: {
            run_id: string
            turn_id?: string | null
            status: string
            live_focus?: string | null
            steps?: StepPlanItem[] | null
          } | null
        }
        if (!conv.id) throw new Error("Conversation unavailable")
        if (!cancelled) {
          setResolvedConversationId(conv.id)
          conversationResolvedRef.current?.(conv.id)
          if (conv.active_run && conv.active_run.status === "running") {
            setActiveRunId(conv.active_run.run_id)
            if (conv.active_run.live_focus) setLiveFocus(conv.active_run.live_focus)
            if (conv.active_run.steps?.length) setLiveSteps(conv.active_run.steps)
          }
        }
        const res = await apiFetch(`/api/v1/chat/conversations/${conv.id}/messages`, {
          toast: false,
        })
        if (!res.ok) throw new Error("History unavailable")
        const data = (await res.json()) as { items?: HistoryRow[]; compact_summary?: CompactSummary | null; context_usage?: ContextUsage }
        // The row→flow mapping is the extracted PURE seam (timeline/history.ts,
        // Phase 3 Batch A) — same branches, zero lifecycle derivation: a
        // refresh reads the archive, readiness comes from the stamp alone.
        if (!Array.isArray(data.items)) throw new Error("Invalid history")
        if (!cancelled) {
          if (data.context_usage) rememberContextUsage(data.context_usage)
          setCompactSummary(data.compact_summary ?? null)
        }
        const rows = data.items
        if (!cancelled) setOpeningHistory(rows.some((row) => row.role === "user") ? "occupied" : "empty")
        const active = new Set(rows.filter((r) => r.turn_state === "in_flight").map((r) => r.id))
        const receipt = rows.slice().reverse().find((row) => {
          const intent = row.intent as { media_job?: string; export_job?: string } | null
          return row.turn_id && active.has(row.turn_id) && (intent?.media_job || intent?.export_job)
        })
        const pendingQ = rows.slice().reverse().find((row) => row.question && !row.answer)
        const dockPendingQ = dockWorthyQuestion(pendingQ ?? null)
        const recentInFlightRow =
          !dockPendingQ
            ? rows.slice().reverse().find((row) => {
                if (row.turn_state !== "in_flight") return false
                const ts = Date.parse(row.updated_at ?? row.created_at ?? "")
                return !Number.isNaN(ts) && Date.now() - ts < 15 * 60_000
              })
            : undefined
        const liveServerTurnId =
          conv.active_run && conv.active_run.status === "running"
            ? (conv.active_run.turn_id ?? conv.active_run.run_id)
            : null
        const activeTurnId = askActivityId(dockPendingQ) ? null : liveServerTurnId ?? receipt?.turn_id ?? recentInFlightRow?.id ?? null
        const previouslyWatching = watchingMedia
        watchingMedia = Boolean(activeTurnId)
        if (!cancelled) {
          setRecoveredJobTurn(activeTurnId)
          if (dockPendingQ || activeTurnId || previouslyWatching) {
            setPendingQuestion(dockPendingQ)
          }
        }
        const history = mapHistoryRows(rows, { t })
        // Fill missing archive rows at their persisted seq positions. Live
        // rows keep their identity and typing state; a recovered live tail
        // cannot pull the final archive reply ahead of its own activities.
        if (!cancelled) {
          for (const row of data.items ?? []) noteObservedSeq(row.seq)
          if (history.length > 0) {
            const receipts = new Map(history.map((row) => [row.id, row]))
            const persistedStoppedTurns = new Set(
              history
                .filter((row) => row.displayRole === "turn_stopped" && row.turnId)
                .map((row) => row.turnId as string),
            )
            setMessages((prev) =>
              prependMissingHistory(
                prev
                  .filter(
                    (m) =>
                      !(
                        m.id.startsWith("local-stopped:") &&
                        m.turnId &&
                        persistedStoppedTurns.has(m.turnId)
                      ),
                  )
                  .map((m) => {
                    const row = receipts.get(m.serverMessageId ?? m.id)
                    if (row?.jobReceipt && m.jobReceipt)
                      return { ...m, jobReceipt: row.jobReceipt, content: row.content, blocks: row.blocks }
                    if (row?.activity && m.activity?.status === "active")
                      return { ...m, activity: row.activity }
                    return m
                  }),
                history,
              ),
            )
          }
        }
      } catch {
        if (!cancelled) setOpeningHistory("failed")
      } finally {
        if (!cancelled && watchingMedia) timer = setTimeout(load, 2500)
      }
    }
    void load()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, conversationQuery, historyAttempt])

  useRunReattach({
    conversationId: resolvedConversationId ?? conversationId ?? null,
    enabled: Boolean(recoveredJobTurn && !chatBusy),
    getAfterSeq: () => observedSeqRef.current ?? 0,
    onSynced: ({ active, runId, liveFocus: syncedFocus, steps: syncedSteps }) => {
      if (active) {
        if (runId) setActiveRunId(runId)
        if (syncedFocus) setLiveFocus(syncedFocus)
        if (syncedSteps?.length) setLiveSteps(syncedSteps)
      } else {
        setActiveRunId(null)
        setLiveFocus(null)
        setHistoryAttempt((attempt) => attempt + 1)
      }
    },
    onActivity: (frame) => handleActivityFrame(frame),
    onRowAppend: (row) => handleRowAppend(row),
    onRowUpdate: (id, frame) => handleRowUpdate(id, frame),
    onTerminal: () => {
      setActiveRunId(null)
      setLiveFocus(null)
      setHistoryAttempt((attempt) => attempt + 1)
      void fetchAssets()
      void workbench?.refresh()
    },
  })

  const messagesRef = useRef<OverlayMessage[]>(messages)
  // Stop reads the latest committed render synchronously; an effect-deferred
  // mirror could miss the final visible typewriter frame.
  messagesRef.current = messages
  // Load the project's assets for the prompt attachments — once on mount,
  // and again after a chat turn when the project started empty: the plan
  // path promotes user-declared pasted text ("this is my transcript: …")
  // into a real transcript asset mid-turn, and it must show up. Declared
  // above the watch windows — their effects consume it in dependency arrays,
  // which evaluate at render (TDZ).
  const fetchAssets = useCallback(async () => {
    try {
      const res = await apiFetch(`/api/v1/projects/${projectId}/assets`, {
        toast: false,
      })
      if (res.ok) setAssets((await res.json()) as ProjectAsset[])
    } catch {
      /* attachment refresh is best-effort */
    }
  }, [projectId])

  useEffect(() => {
    void fetchAssets()
  }, [fetchAssets])

  /** Dead-stream reconcile (see the module constants): the stream was
   * declared dead (watchdog silence / visibility-resume with a stale pipe)
   * and aborted — but the turn commits server-side regardless, so the
   * archive is the truth. Poll the conversation for the turn's landed
   * assistant rows and pace them in through the typewriter (the trigger
   * channel's same law — server-born prose never blobs), dock a pending ask
   * if the turn left one, and release the composer. InterimProse / activity
   * rows are skipped: the live flow already showed them (or they replay on
   * refresh) — the ANSWER is the substance. Generation-guarded: a new turn
   * kills a running reconcile. On the cap the honest grey row says the
   * connection died — the turn may still land; a refresh catches it. */
  const reconcileTurn = useCallback(
    async (turnStartMs: number, gen: number) => {
      if (reconcileRunningRef.current !== null) return
      reconcileRunningRef.current = gen
      sseProbe("reconcile.start", { turnStartMs })
      const deadline = Date.now() + RECONCILE_CAP_MS
      try {
        while (gen === reconcileGenRef.current && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, RECONCILE_POLL_MS))
          if (gen !== reconcileGenRef.current) return
          let rows: (QuestionMessage & {
            role: string
            intent?: unknown
            created_at?: string
          })[]
          try {
            const convRes = await apiFetch(
              `/api/v1/chat/conversation?${conversationQuery}`,
              { toast: false },
            )
            if (!convRes.ok) continue
            const conv = (await convRes.json()) as { id?: string }
            if (!conv.id) continue
            const res = await apiFetch(
              `/api/v1/chat/conversations/${conv.id}/messages`,
              { toast: false },
            )
            if (!res.ok) continue
            rows = ((await res.json()) as { items?: typeof rows }).items ?? []
            for (const row of rows) noteObservedSeq(row.seq)
          } catch {
            continue
          }
          const fresh = rows.filter(
            (r) =>
              r.role === "assistant" &&
              Date.parse(r.created_at ?? "") > turnStartMs &&
              !isNonRenderIntent(r.intent) &&
              (r.intent as { type?: string } | undefined)?.type !==
                "interim_prose" &&
              activityRowFrame(r.intent) === undefined &&
              !reconciledIdsRef.current.has(r.id) &&
              !messagesRef.current.some((m) => m.id === r.id),
          )
          if (fresh.length === 0) continue
          sseProbe("reconcile.rows", { fresh: fresh.length })
          for (const row of fresh) {
            if (gen !== reconcileGenRef.current) return
            reconciledIdsRef.current.add(row.id)
            await pacePersistedMessage(row)
          }
          // The turn's terminal artifacts are in — dock a pending ask if the
          // turn left one, refresh attachments, settle the line, release the
          // composer.
          sseProbe("reconcile.done")
          const q = await fetchPendingQuestion()
          await refreshPresentationRecovery()
          setPendingQuestion((prev) => prev ?? dockWorthyQuestion(q))
          void fetchAssets()
          void workbench?.refresh()
          if (!askActivityId(q)) settleActivities("completed")
          setThinkingPhase(null)
          abortRef.current = null
          setChatBusy(false)
          return
        }
        if (gen !== reconcileGenRef.current) return
        sseProbe("reconcile.cap")
        setMessages((prev) => [
          ...prev,
          {
            id: crypto.randomUUID(),
            role: "assistant",
            content: t("chat.connectionLost"),
            turnId: adoptCurrentTurnId(),
            meta: "error",
            at: new Date().toISOString(),
          },
        ])
        // 假活跃禁令 (T16-B client twin — the cap's own seat): the turn is
        // declared lost and the composer releases, so no live label may keep
        // narrating work the client can no longer see. chatBusy gates the
        // label; this sweep also settles the durable active frames so a
        // later render cannot revive them. cancelled = the attempt was cut
        // off — the server may still land it; a refresh replays its truth.
        settleActivities("cancelled")
        setThinkingPhase(null)
        abortRef.current = null
        setChatBusy(false)
      } finally {
        if (reconcileRunningRef.current === gen) {
          reconcileRunningRef.current = null
        }
      }
    },
    [projectId, fetchPendingQuestion, refreshPresentationRecovery, fetchAssets, workbench, settleActivities, pacePersistedMessage, noteObservedSeq, t],
  )
  const reconcileTurnRef = useRef(reconcileTurn)
  useEffect(() => {
    reconcileTurnRef.current = reconcileTurn
  }, [reconcileTurn])

  // sse-probe: state flips (TEMPORARY forensics — delete with the probe)
  useEffect(() => {
    sseProbe("state.chatBusy", { value: chatBusy })
  }, [chatBusy])

  // Visibility recovery: switching tabs NEVER aborts backend execution.
  // When returning to a tab after a long hidden period, first grant a short
  // wake grace window so a merely throttled socket can resume delivering
  // frames without interruption. Only if the local socket stays completely
  // dead after waking do we quietly detach the stale reader and hand off to
  // RunEventBus reattach / history reconcile (zero error cards, zero aborts).
  useEffect(() => {
    let wakeTimer: ReturnType<typeof setTimeout> | null = null
    const onVisible = () => {
      sseProbe("visibility", {
        state: document.visibilityState,
        busy: abortRef.current !== null,
        silenceMs: Date.now() - lastFrameAtRef.current,
      })
      if (document.visibilityState !== "visible") {
        if (wakeTimer != null) {
          clearTimeout(wakeTimer)
          wakeTimer = null
        }
        return
      }
      if (abortRef.current === null) return
      if (terminalReceivedRef.current) return
      if (Date.now() - lastFrameAtRef.current <= STREAM_SILENCE_DEAD_MS) return
      const wakeAt = Date.now()
      if (wakeTimer != null) clearTimeout(wakeTimer)
      wakeTimer = setTimeout(() => {
        wakeTimer = null
        if (document.visibilityState !== "visible") return
        if (abortRef.current === null || terminalReceivedRef.current) return
        if (lastFrameAtRef.current >= wakeAt) return
        sseProbe("visibility.dead")
        deadStreamRef.current = true
        abortRef.current?.abort()
        void reconcileTurnRef.current(turnStartMsRef.current, reconcileGenRef.current)
      }, 3_500)
    }
    document.addEventListener("visibilitychange", onVisible)
    return () => {
      if (wakeTimer != null) clearTimeout(wakeTimer)
      document.removeEventListener("visibilitychange", onVisible)
    }
  }, [])

  // Refresh the project lifecycle when a staged asset finishes processing.
  const assetsSigRef = useRef<string | null>(null)
  useEffect(() => {
    const sig = assets
      .map((a) => `${a.id}:${a.processing_status ?? ""}`)
      .join("|")
    const prev = assetsSigRef.current
    assetsSigRef.current = sig
    if (prev !== null && prev !== sig) void projectChangedRef.current()
  }, [assets])

  // Send gate (2026-09-28 user ruling — 暂存 ≠ 交付): the conversation's
  // material activity reads ONLY assets a message has carried. `assets`
  // itself is the project's full list — a staged-but-unsent upload is real
  // project material (processing starts at upload; the canvas may show its
  // card) but it is not the agent's to narrate until the user sends it.
  const sentAssetIds = useMemo(
    () => new Set(messages.flatMap((m) => (m.assets ?? []).map((a) => a.id))),
    [messages],
  )
  /** Honest preprocess copy (chat-flow-sequencing 验收 5): with zero file
   * uploads the preprocess node validates material / admits the writer
   * lift — "Analyzing your uploads…" would be a lie. */

  // Processing watch: sent assets mid-processing — the tick refreshes the
  // asset rows (the chips' processing state and the now-line's reading rows
  // update on this cadence) and doubles as the trigger arrival channel while
  // the batch drains (ADR-102: the understanding beat/review is retired —
  // nothing proactive rides the settlement edge anymore).
  const assetsProcessing = assets.some(
    (a) =>
      sentAssetIds.has(a.id) &&
      (a.processing_status === "pending" ||
        a.processing_status === "processing"),
  )
  useEffect(() => {
    if (!assetsProcessing) return
    const id = setInterval(() => { void fetchAssets() }, 3000)
    return () => clearInterval(id)
  }, [assetsProcessing, fetchAssets])

  const [globalReferences, setGlobalReferences] = useState<{
    assets: { id: string; title: string; type: string }[]
    outputs: { id: string; name: string; type: string }[]
  }>({ assets: [], outputs: [] })
  const [chatOutputEntries, setChatOutputEntries] = useState<ChatOutputEntry[] | null>(null)
  const [viewerOutputId, setViewerOutputId] = useState<string | null>(null)
  const deliveryMessageKey = messages
    .filter((message) => message.outputRefs?.length)
    .map((message) => `${message.id}:${(message.outputRefs ?? []).join(",")}`)
    .join("|")
  useEffect(() => {
    let cancelled = false
    const refresh = () => apiFetch(`/api/v1/projects/${projectId}/chat/outputs`, { toast: false })
      .then(async (response) => {
        if (response.ok && !cancelled) {
          setChatOutputEntries((await response.json()) as ChatOutputEntry[])
        }
      })
      .catch(() => {})
    void refresh()
    // A delivery can finish in another tab while this viewer remains open.
    // Refresh its existing projection without changing the selected id.
    const interval = viewerOutputId ? setInterval(() => { void refresh() }, 5000) : null
    return () => {
      cancelled = true
      if (interval) clearInterval(interval)
    }
  }, [projectId, deliveryMessageKey, viewerOutputId])

  const chatOutputs = useMemo(() => (chatOutputEntries ?? []).flatMap(({ output }) =>
    output && isChatVideoOutput(output) ? [output] : []), [chatOutputEntries])

  // One Chat-hosted viewer: message rows supply only the exact Output id.
  // When inside the Studio Workbench shell, open delivered videos side-by-side
  // in the right Artifact pane instead of blocking the conversation with a modal.
  const viewerTriggerRef = useRef<HTMLElement | null>(null)
  const chatContainerRef = useRef<HTMLDivElement>(null)
  const openOutputViewer = useCallback((outputId: string) => {
    if (workbench) {
      const matched = chatOutputs.find((o) => o.id === outputId)
      const compName = workbench.workbench?.compositions.find(
        (c) => c.composition_id === matched?.composition_id,
      )?.name
      workbench.openArtifact({
        key: `output:${outputId}`,
        kind: "output",
        outputId,
        title: compName ?? undefined,
      })
      return
    }
    viewerTriggerRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
    setViewerOutputId(outputId)
  }, [workbench, chatOutputs])
  const closeOutputViewer = useCallback(() => {
    setViewerOutputId(null)
    requestAnimationFrame(() => {
      const trigger = viewerTriggerRef.current
      if (trigger?.isConnected) trigger.focus({ preventScroll: true })
      else chatContainerRef.current?.focus({ preventScroll: true })
    })
  }, [])
  const mentionViewerOutput = useCallback((output: Output, region?: MediaRegionSelection) => {
    editorRef.current?.insertMention({
      type: "output",
      id: output.id,
      label: outputMentionLabel(output, t(`chat.anchorCards.types.${output.type}`)),
      ...(region ? { region } : {}),
    })
    setViewerOutputId(null)
    requestAnimationFrame(() => editorRef.current?.focus())
  }, [t])

  // Register composer mention injection with the right-hand Studio Workbench so
  // Inspector region selections flow directly into this conversation's composer.
  useEffect(() => {
    if (!workbench) return
    workbench.registerMentionHandler((mention) => {
      editorRef.current?.insertMention(mention)
      requestAnimationFrame(() => editorRef.current?.focus())
    })
    workbench.registerTextHandler((text) => {
      editorRef.current?.insertText(text)
      requestAnimationFrame(() => editorRef.current?.focus())
    })
    return () => {
      workbench.registerMentionHandler(null)
      workbench.registerTextHandler(null)
    }
  }, [workbench])

  const handleFeedbackChange = useCallback(
    (messageId: string, next: MessageFeedbackSummary | null) => {
      setMessages((prev) =>
        prev.map((m) =>
          m.serverMessageId === messageId || m.id === messageId
            ? { ...m, feedback: next }
            : m,
        ),
      )
    },
    [],
  )

  useEffect(() => {
    let cancelled = false
    void apiFetch("/api/v1/chat/references", { toast: false }).then(async (res) => {
      if (res.ok) {
        const data = await res.json()
        if (!cancelled) setGlobalReferences(data)
      }
    }).catch(() => {})
    return () => { cancelled = true }
  }, [projectId, deliveryMessageKey])

  useEffect(() => {
    const controller = new AbortController()
    void fetchChatSkills(controller.signal)
      .then((response) => {
        setSkillOptions((current) => {
          const merged = [...current]
          for (const option of response.items) {
            const index = merged.findIndex((item) =>
              sameSkillReference(item.reference, option.reference),
            )
            if (index >= 0) merged[index] = option
            else merged.push(option)
          }
          return merged
        })
      })
      .catch(() => {})
    return () => controller.abort()
  }, [projectId])

  // Registry feeds handed to the editor's picker (memoized — the picker
  // reloads when the identity changes).
  const mentionContext = useMemo<MentionContext>(
    () => {
      // The owner-wide feed stays available for a future cross-project picker;
      // this project's @ surface admits only entities in its current results.
      const assetNames = new Map(globalReferences.assets.map((asset) => [asset.id, asset.title]))
      const currentOutputIds = new Set(chatOutputs.map((output) => output.id))
      return {
        assets: assets.map((asset) => {
          const kind = assetTypeKind(asset.type)
          const name = asset.title || assetNames.get(asset.id)
          return { id: asset.id, kind, name: name && name !== asset.id ? name : t(`mentions.fileType.${kind}`) }
        }),
        outputs: [...new Map([
          ...globalReferences.outputs.map((o) => ({
            id: o.id,
            label: o.name || t("chat.videoStoryboard.title"),
            chipLabel: o.name || t("chat.videoStoryboard.title"),
            kind: o.type,
          })),
          ...chatOutputs.map((o) => ({
            id: o.id,
            label: outputMentionName(o, t(`chat.anchorCards.types.${o.type}`)),
            chipLabel: outputMentionLabel(o, t(`chat.anchorCards.types.${o.type}`)),
            kind: o.type,
          })),
        ].map((o) => [o.id, o])).values()]
          .filter((o) => currentOutputIds.has(o.id) && ["clip", "film", "video"].includes(o.kind)),
      }
    },
    [assets, chatOutputs, globalReferences, t],
  )

  /** Land the user-level shortfall as the in-flow grey row (BILLING §7 — the
   * 422's typed form, never a toast): the meta:"error" seat turn.failed
   * already uses. The question stays docked (the server settled nothing and
   * committed nothing), so Start can be retried once the balance recovers. */
  const pushCreditsGreyRow = useCallback(
    (d: CreditsInsufficientDetail, turnId?: string | null) => {
      setMessages((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          role: "assistant",
          content: t("credits.insufficient", {
            balance: d.balance,
            required: d.required,
          }),
          turnId: turnId === undefined ? adoptCurrentTurnId() : turnId ?? undefined,
          meta: "error",
          creditTopup: { balance: d.balance, required: d.required },
          at: new Date().toISOString(),
        },
      ])
      openCreditTopup({ balance: d.balance, required: d.required })

    },
    [t, openCreditTopup],
  )

  const pushMessage = (message: Omit<OverlayMessage, "id">) => {
    // Live pushes anchor at "now"; the QA archive anchors at the question's
    // own created_at when the server row carries one (chronology, #5).
    setMessages((prev) => [
      ...prev,
      { ...message, turnId: message.turnId ?? adoptCurrentTurnId(), at: message.at ?? new Date().toISOString(), id: crypto.randomUUID() },
    ])
  }

  /** The chat input's attach button: picked files stage as chips INSIDE the
   * input group (each uploads immediately, direct-to-storage — the same
   * 3-step flow as the composer) and are only consumed by the send button.
   * Nothing lands in the flow on pick — the chips are the lifecycle. */
  const uploadStaged = async (localId: string, material: File) => {
    try {
      const urlRes = await apiFetch(
        `/api/v1/projects/${projectId}/assets/upload-url`,
        {
          method: "POST",
          body: {
            filename: material.name,
            content_type: material.type || undefined,
          },
          toast: false,
        }
      )
      if (!urlRes.ok) throw new Error("Failed to get upload URL")
      const { key, upload_url } = (await urlRes.json()) as {
        key: string
        upload_url: string
      }
      // The progress-reporting PUT (the shared XHR seat — composer/recipe
      // parity, the chip reads the ratio) and the pixel probe ride the same
      // beat — the asset row is born with its real dims so the canvas frame
      // law shapes its node from birth (产物卡跟源比例, 2026-09-13).
      const [, dims] = await Promise.all([
        putWithProgress(upload_url, material, (ratio) =>
          setStaged((prev) =>
            prev.map((s) => (s.localId === localId ? { ...s, progress: ratio } : s)),
          ),
        ),
        probeMediaDims(material),
      ])
      const assetRes = await apiFetch(`/api/v1/projects/${projectId}/assets`, {
        method: "POST",
        body: {
          type: inferAssetType(material),
          key,
          title: material.name,
          ...(dims ?? {}),
        },
        toast: false,
      })
      if (!assetRes.ok) throw new Error("Failed to create asset")
      const asset = (await assetRes.json()) as ProjectAsset
      setStaged((prev) =>
        prev.map((s) =>
          s.localId === localId ? { ...s, status: "done", progress: 1, asset } : s
        )
      )
    } catch (err) {
      // Diagnosability (2026-09-27 代理吞响应取证): same law as the
      // composer's staging hook — the failure reason survives in the console.
      console.error("[staged-upload] failed:", err)
      setStaged((prev) =>
        prev.map((s) => (s.localId === localId ? { ...s, status: "error" } : s))
      )
    }
  }

  const handleFilesPicked = (picked: FileList | File[] | null) => {
    const files = Array.from(picked ?? [])
    if (fileInputRef.current) fileInputRef.current.value = ""
    if (files.length === 0) return
    const additions: StagedUpload[] = files.map((file) => ({
      localId: crypto.randomUUID(),
      file,
      status: "uploading",
      progress: 0,
    }))
    setStaged((prev) => [...prev, ...additions])
    for (const s of additions) void uploadStaged(s.localId, s.file)
  }

  // Drag-drop upload (2026-09-24, user ruling — composer parity): the input
  // container is the drop target in every form (full / panel);
  // dropping is a second entry into handleFilesPicked — the staged-chips
  // lifecycle rides unchanged. The gesture machinery (depth counting,
  // files-only arming, the browser-default guard) is the shared
  // useFileDrop. Types are gated by ASSETS_ACCEPT (a dragged File's MIME
  // is not trustworthy); the drop stays live while a turn runs — chips
  // stage for the NEXT message.
  const { dragging: fileDragging, dropProps: fileDropProps } = useFileDrop(
    (files) => {
      const accepted = files.filter(acceptsStagedFile)
      if (accepted.length === 0) {
        if (files.length > 0) toast.error(t("composer.dropInvalid"))
        return
      }
      handleFilesPicked(accepted)
    },
  )

  /** A staged chip's × : drop it from the input group; an already-created
   * asset is deleted server-side too (staged ≠ sent — it must not linger as
   * project material). */
  const removeStaged = (item: StagedUpload) => {
    setStaged((prev) => prev.filter((s) => s.localId !== item.localId))
    if (item.asset) {
      const assetId = item.asset.id
      // A fetch can already know the row (mount / post-turn / tick) — drop
      // it from `assets` too, or it lingers there until the next refetch.
      setAssets((prev) => prev.filter((a) => a.id !== assetId))
      void apiFetch(`/api/v1/projects/${projectId}/assets/${assetId}`, {
        method: "DELETE",
        toast: false,
      }).catch(() => {})
    }
  }

  const retryStaged = (item: StagedUpload) => {
    setStaged((prev) =>
      prev.map((s) =>
        s.localId === item.localId
          ? { ...s, status: "uploading", progress: 0 }
          : s
      )
    )
    void uploadStaged(item.localId, item.file)
  }

  /** The chat loop's reply: a pending OPTIONS question docks (never enters
   * the flow, prohibited-behavior #2); a pending TEXT question (no options)
   * IS a plain conversation message (形态律 ADR-053 R1 — it stays in the
   * flow; the pending row lives server-side and later turns bring the
   * judged settlement / the reminder tail); anything else renders as prose
   * + an optional RunCard. A docked task plan also refetches the panel's
   * plan. Starting is ALWAYS the user's explicit Start press — no
   * auto-start.
   *
   * echo 实体化 (2026-09-04, chat-flow-sequencing A2): docking a task plan
   * first pushes the row's echo prose as a real flow message (its content
   * IS the echo since A1) — unless this turn's streamed bubble already
   * carries it (`echoCarried`, the sendChat streaming path) — so the
   * confirm beat reads chronologically in the flow and survives history
   * replay. The plan card's own echo line dedupes against the pushed
   * message by content. */
  const handleAssistantMessage = async (
    wire: QuestionMessage,
    opts?: { echoCarried?: boolean }
  ) => {
    const message = wire
    if (message.question && !message.answer) {
      const askId = askActivityId(message)
      if (askId) {
        const outputRefs = deliveryOutputRefs(message.intent)
        const echo = questionEcho(message)
        if (!opts?.echoCarried && (echo || message.blocks?.length || outputRefs.length)) {
          pushMessage({
            role: "assistant",
            content: echo ?? "",
            serverMessageId: message.id,
            questionEcho: Boolean(echo),
            displayRole: message.display_role ?? undefined,
            turnId: message.turn_id ?? undefined,
            runId: message.run_id ?? undefined,
            seq: message.seq ?? undefined,
            at: message.created_at,
            proseDrainedAtMs: Date.now(),
            blocks: message.blocks?.length ? message.blocks : undefined,
            outputRefs: outputRefs.length ? outputRefs : undefined,
          })
          setMessages((prev) => placeRowBeforeTarget(prev, message.id, askId))
        }
        setPendingQuestion(message)
        return
      }
      if (
        message.question.kind === "question" &&
        (message.question.options?.length ?? 0) === 0 &&
        (message.question.items?.length ?? 0) === 0
      ) {
        // 形态律 (ADR-053 R1): a text question never docks — render it as a
        // plain assistant message and leave the input live. echoCarried:
        // the turn's finalized preview bubble already IS that message.
        if (!opts?.echoCarried) {
          pushMessage({
            role: "assistant",
            outputRefs: deliveryOutputRefs(message.intent),
            proseDrainedAtMs: Date.now(),
            content: message.content ?? "",
            turnId: message.turn_id ?? undefined,
            seq: message.seq ?? undefined,
            blocks: message.blocks?.length ? message.blocks : undefined,
          })
        }
        return
      }
      if (!opts?.echoCarried) {
        // The framing prose (ask 三分解剖 ① — a task plan's echo, or an
        // options question's framing speech) lands ABOVE the docked pill,
        // anchored at the question row's own birth time (#5 chronology).
        // Rows whose content IS the bare question (code-composed, legacy)
        // carry no echo — the pill's title already says it.
        const echo = questionEcho(message)
        if (echo || message.blocks?.length || deliveryOutputRefs(message.intent).length > 0) {
          pushMessage({
            role: "assistant",
            serverMessageId: message.id,
            questionEcho: true,
            blocks: message.blocks?.length ? message.blocks : undefined,
            outputRefs: deliveryOutputRefs(message.intent),
            proseDrainedAtMs: Date.now(),
            content: echo ?? "",
            turnId: message.turn_id ?? undefined,
            seq: message.seq ?? undefined,
            at: message.created_at,
          })
        }
      }
      setPendingQuestion(message)

      return
    }
    // A plain prose reply. echoCarried: the turn's finalized preview bubble
    // already carries this prose (its runId was stamped at finalize time).
    if (!opts?.echoCarried) {
      pushMessage({
        role: "assistant",
        serverMessageId: message.id,
        seq: message.seq ?? undefined,
        turnId: message.turn_id ?? undefined,
        ...messageReceiptFacts(message.intent),
        steps: parseStepsPlan(message.steps, message.intent),
        outputRefs: deliveryOutputRefs(message.intent),
        proseDrainedAtMs: Date.now(),
        content: message.content ?? "",
        blocks: message.blocks?.length ? message.blocks : undefined,
      })
    }
  }

  /** One endpoint for every turn (intent-surface-unification W2): the server
   * routes plan-path turns (task-book build / refine / confirm) and
   * chat-loop turns itself. The panel's current chain rides confirm-beat
   * turns as prior_intent (the intent router re-emits the full revised chain —
   * chat revisions always win); mentions / the persona choice ride only the
   * composer's first message.
   *
   * Transport is SSE (streamChat): prose deltas feed a typewriter-paced
   * preview bubble (reasoning models emit a short echo in one burst — pacing
   * keeps the "written live" feel); the terminal turn.completed envelope is
   * authoritative and FINALIZES THE PREVIEW IN PLACE — same React key, no
   * remount — so a docking task plan never makes the text flicker. */
  const sendChat = async (
    text: string,
    opts?: {
      firstMessage?: boolean
      templateSlots?: FirstMessageHandoff["templateSlots"]
      mentions?: ChatMention[]
      skill?: SkillOption | null
      personaId?: string
      /** Files staged in the input group, sent with this turn — persisted on
       * the user message row so a refresh re-renders the chips. */
      attachments?: ChatAttachment[]
      /** Failure handling for a user-typed turn: roll the optimistic bubble
       * back out of the flow and restore the draft — ONLY when the message
       * never persisted (entry-cap rejections / pre-stream failures). A
       * persisted turn (交互完整性批 A) keeps the bubble; the grey error
       * row is its marker. */
      rollbackId?: string
      draft?: string
      /** The turn's mention chips return with the draft on failure. */
      rollbackMentions?: ChatMention[]
      /** Consumed attachment chips return to the input group on failure. */
      rollbackStaged?: StagedUpload[]
    }
  ) => {
    const ctrl = new AbortController()
    let resolveTurnId!: (turnId: string | null) => void
    const turnIdPromise = new Promise<string | null>((resolve) => {
      resolveTurnId = resolve
    })
    const stopContext: ActiveChatStop = {
      controller: ctrl,
      turnIdPromise,
      resolveTurnId,
      draft: opts?.draft ?? text,
      mentions: opts?.rollbackMentions ?? opts?.mentions ?? [],
      skill: opts?.skill ?? null,
      staged: opts?.rollbackStaged ?? restoredStagedUploads(opts?.attachments ?? []),
      stopOutcome: null,
      frontier: null,
      stopRequested: false,
      stopPromise: null,
    }
    activeChatStopRef.current = stopContext
    abortRef.current = ctrl
    setChatBusy(true)
    // Dead-stream machinery (module constants): a new turn owns the
    // reconcile generation (kills any running one), stamps the liveness
    // clock, and arms the watchdog — the server guarantees a frame ≤15s, so
    // 45s of silence declares the pipe dead and abandons the zombie stream.
    const reconcileGen = ++reconcileGenRef.current
    deadStreamRef.current = false
    terminalReceivedRef.current = false
    const turnStartMs = Date.now()
    turnStartMsRef.current = turnStartMs
    lastFrameAtRef.current = turnStartMs
    const poke = () => {
      lastFrameAtRef.current = Date.now()
    }
    sseProbe("turn.start", {})
    let watchdogWasHidden =
      typeof document !== "undefined" && document.visibilityState === "hidden"
    const watchdog = setInterval(() => {
      // Retired post-terminal (terminalReceivedRef): after turn.completed no
      // frame will ever arrive, so silence past the envelope is the drain's
      // own pacing (a hidden tab's throttled timers stretch it to minutes) —
      // never a dead pipe.
      if (terminalReceivedRef.current) return
      // Background tabs throttle network readers and timers; never abort an
      // active stream while hidden. Reset the grace clock when waking back up.
      const hidden =
        typeof document !== "undefined" && document.visibilityState === "hidden"
      if (hidden) {
        watchdogWasHidden = true
        return
      }
      if (watchdogWasHidden) {
        watchdogWasHidden = false
        lastFrameAtRef.current = Date.now()
        return
      }
      if (Date.now() - lastFrameAtRef.current > STREAM_SILENCE_DEAD_MS) {
        sseProbe("watchdog.dead", {
          silenceMs: Date.now() - lastFrameAtRef.current,
        })
        // One-shot: death is declared once (deadStreamRef sticks, the abort
        // is issued) — re-firing only re-aborts a corpse, and if the turn's
        // promise never settles the interval would leak-fire forever.
        clearInterval(watchdog)
        deadStreamRef.current = true
        ctrl.abort()
      }
    }, STREAM_WATCHDOG_TICK_MS)
    setProseActive(false)
    setThinkingPhase(null)
    setLiveFocus(null)
    resetInterimActivityGates()
    setActivities(resetActivities()) // the new turn's own now-line stream starts empty
    currentActivityRowKeysRef.current = new Set()
    const workRowKeys = currentActivityRowKeysRef.current
    let awaitingAnswer = false
    let terminalAtMs: number | null = null
    let speechStarted = false
    // C8-c: a new turn owns the candidate-rollback scope — rows committed
    // by earlier turns are no longer this turn's to roll back.
    liveCandidateRowsRef.current.clear()
    pendingCandidateRowsRef.current = []
    candidateTurnSnapshotRef.current = new Map(messagesRef.current.flatMap((message) =>
      message.candidates
        ? [[message.candidates.candidateSetId, [...message.candidates.selected]] as [string, number[]]]
        : [],
    ))
    const streamId = crypto.randomUUID()
    const localTurnId = opts?.rollbackId ?? streamId
    const turnOwner = { localId: localTurnId, serverId: null, adoptLocal: true }
    currentTurnRef.current = turnOwner
    const ownsTurn = () => isTurnOwner(currentTurnRef.current, turnOwner)
    const adoptTurnId = (serverId?: string | null) =>
      ownsTurn() ? adoptCurrentTurnId(serverId) : undefined
    const reconcileTurnRows = (rows: OverlayMessage[]) =>
      ownsTurn() ? reconcileCurrentTurnRows(rows) : rows
    const ownFrame = <Args extends unknown[]>(handler: (...args: Args) => void) =>
      (...args: Args) => {
        if (!ownsTurn()) return
        poke()
        handler(...args)
      }
    setMessages((prev) =>
      prev.map((message) =>
        message.id === localTurnId ? { ...message, turnId: localTurnId } : message
      )
    )
    // InterimProse segments (ADR-085 判词 5 — 一键一段): the ONE machine lives
    // in timeline/speech.ts (P1 — segment ownership pins at the input
    // event boundary; the typewriter's display progress never decides
    // which segment a fragment belongs to). The answer stream's
    // settleAnswerTurn rides the same module — one semantics, one seat.
    const segments = createSpeechSegments({
      baseId: streamId,
      apply: (update) => setMessages((prev) => (ownsTurn() ? update(prev) : prev)),
      setProseActive: (active) => {
        if (ownsTurn()) setProseActive(active)
      },
      onVisible: (rowId, atMs) => {
        if (ownsTurn()) noteSpeechVisible(rowId, atMs, workRowKeys)
      },
      onInterimStart: (rowId) => {
        if (ownsTurn()) beginInterimActivityGate(rowId)
      },
      onInterimSettled: (rowId) => {
        if (ownsTurn()) settleInterimActivityGate(rowId)
      },
      turnId: () => adoptTurnId(),
      runId: () => activeRunIdRef.current ?? undefined,
    })
    /** In-place finalize: the preview bubble becomes the settled message
     * under the SAME key (the envelope's content wins); never a remount.
     * 数组位置律 (ADR-108): the row's POSITION is its array index — the
     * envelope's created_at is never re-anchored (ordering never reads at). */
    const finalizePreview = (
      content?: string,
      seq?: number | null,
      serverMessageId?: string,
    ) => {
      if (!ownsTurn()) return
      // Ownership is a scheduling guard: React may execute this updater after
      // the turn's finally releases currentTurnRef. The id-scoped settlement
      // remains valid then; re-checking ownership here would discard it.
      const pendingCandidates = pendingCandidateRowsRef.current
      pendingCandidateRowsRef.current = []
      setMessages((prev) => {
        const aliased = serverMessageId
          ? stampServerMessageId(prev, streamId, serverMessageId)
          : prev
        return releaseSettledCandidateRows(aliased.map((m) =>
          m.id === streamId
            ? {
                ...m,
                content: content ?? m.content,
                turnId: turnOwner.serverId ?? turnOwner.localId ?? m.turnId,
                seq: seq == null ? m.seq : seq,
                streaming: false,
                proseDrainedAtMs: m.proseDrainedAtMs ?? Date.now(),
              }
            : m
        ), pendingCandidates, streamId)
      })
    }
    /** 打字机律最后闸门 (2026-09-08 用户拍板): a turn that streamed NO deltas
     * (the funnel's schema-repair round never streams; any non-streaming
     * fallback) must still never pop its prose in as one blob — the settled
     * content rides the typewriter under the SAME stream key, and any dock
     * waits for the release to drain, so the prose visibly LEADS and the
     * question follows, exactly like a streamed turn. */
    const paceSettledProse = async (
      content: string,
      seq?: number | null,
      serverMessageId?: string,
    ) => {
      if (!ownsTurn()) return
      // The machine pins the main row at push (出生钉位) and paces the
      // content in — same key, no blob, no erase.
      segments.push(content)
      if (serverMessageId) {
        setMessages((prev) => stampServerMessageId(prev, streamId, serverMessageId))
      }
      await segments.drain()
      finalizePreview(content, seq, serverMessageId)
    }
    /** 打字机律·工具线重述牙③ (T2b 感知族): the loop's accumulated speech may
     * EXTEND the streamed preview — words spoken before a kept read call are
     * the envelope's prefix, the quiet terminal speech its tail. When the
     * settled content continues what's on screen, only the unseen tail rides
     * the typewriter (same key, no blob, no erase). A non-prefix settled text
     * is replaced speech (a rejected call's flip) and settles as before. Call
     * AFTER the typewriter drains so previewText is the full streamed prefix. */
    const paceUnstreamedTail = async (content: string): Promise<void> => {
      if (!ownsTurn()) return
      if (
        segments.streamedAny &&
        segments.previewText &&
        content.length > segments.previewText.length &&
        content.startsWith(segments.previewText)
      ) {
        segments.push(content.slice(segments.previewText.length))
        await segments.drain()
      }
    }
    /** The presenting row's blocks and message-owned upload results: the
     * completed envelope's assistant_message carries the server-stamped
     * references; the VISIBLE row is the finalized preview bubble (same
     * key, streamId) — a pushed echo row instead carries them via
     * handleAssistantMessage's own threading. Stamps only after the prose
     * landed (散文永远在先 — the card follows the speech). */
    const stampEnvelopeBlocks = (message: QuestionMessage) => {
      if (!ownsTurn()) return
      setMessages((prev) => stampMessagePresentation(prev, streamId, message))
    }
    try {
      setLiveSteps(null)
      const data = await streamChat<{
        conversation_id?: string
        user_message: QuestionMessage
        assistant_message: QuestionMessage | null
        answered_question?: QuestionMessage | null
      }>(
        {
          project_id: projectId,
          ...(resolvedConversationId ?? conversationId
            ? { conversation_id: (resolvedConversationId ?? conversationId)! }
            : {}),
          message: text,
          first_message: opts?.firstMessage,
          template_slots: opts?.templateSlots,
          mentions: opts?.mentions ?? [],
          skill: opts?.skill?.reference,
          attachments: opts?.attachments ?? [],
          persona_id: opts?.personaId,
          reasoning_effort: reasoningEffort,
          // The sender's surface (2026-09-25 canvas↔chat 联动): panel form
          // = the plan's canvas lives beside this conversation — the reply
          // may name it; every other form stays surface-neutral.
        },
        {
          signal: ctrl.signal,
          onTurnStarted: ownFrame((turnId, runId) => {
            adoptTurnId(turnId)
            if (runId) setActiveRunId(runId)
            stopContext.resolveTurnId(turnId)
            setMessages((prev) => reconcileTurnRows(stampServerMessageId(prev, localTurnId, turnId)))
            notifyConversationsChanged(projectId)
          }),
          onDelta: ownFrame((delta, messageId) => {
            if (delta) speechStarted = true
            // 出生钉位 + 归属钉位 (P1): the machine pins the row at the
            // delta's RECEIPT and the segment at the same boundary — never
            // at the typewriter's released fragment (a hidden tab throttles
            // its timer while a read's activity row-append lands
            // synchronously and would claim the position first).
            segments.onDelta(delta, messageId)
          }),
          onThinking: ownFrame((payload) => {
            // System Status labels and the explicit clear (I-PFA-06 清除
            // 协议, 2026-09-18; Phase 3 Batch B): `"phase" in payload`
            // separates both from bare keepalives, which leave the label
            // as-is. A string phase hands the row over (the film design
            // span's labels are the sole survivors); `phase: null`
            // is the server's clear frame (every call's name-known
            // moment) — reset to the base label. Work evidence never rides
            // this channel (Activity owns it); a phase-only frame drops
            // the row back.
            if ("phase" in payload) {
              setThinkingPhase(payload.phase ?? null)
            }
          }),
          onInterimProse: ownFrame((text, at, turnId, messageId, seq, runId, displayRole) => {
            noteObservedSeq(seq)
            setLiveFocus(null)
            segments.onInterimProse(text, at, turnId, messageId, seq, runId, displayRole === "rail_note" ? "rail_note" : "stage_note")
          }),
          onActivity: ownFrame((frame) => {
            handleActivityFrame(frame)
          }),
          onCandidates: ownFrame((event) => {
            handleCandidatesFrame(event)
          }),
          onRowAppend: ownFrame((row) => {
            handleRowAppend(row)
          }),
          onRowUpdate: ownFrame((id, frame) => {
            handleRowUpdate(id, frame)
          }),
        }
      )
      if (!ownsTurn()) return
      // Slow initial history may already contain this Turn. Register real ids
      // before any pacing await so archive merge keeps the optimistic rows.
      setMessages((prev) => {
        let next = stampServerMessageId(prev, localTurnId, data.user_message.id)
        if (data.assistant_message) {
          next = stampServerMessageId(next, streamId, data.assistant_message.id)
        }
        return next
      })
      sseProbe("turn.envelope", { dead: deadStreamRef.current })
      terminalAtMs = Date.now()
      // 终帧缴械: the pipe is DONE — no frame ever follows turn.completed,
      // so the dead-stream machinery's domain ends here. Post-envelope the
      // only work left is the typewriter pacing data already in hand, and a
      // hidden tab's throttled timers must never again read as pipe death.
      terminalReceivedRef.current = true
      clearInterval(watchdog)
      // Dead-stream bail (watchdog / visibility fired): the reconcile owns
      // the turn now — the envelope's whole completion path is superseded,
      // never double-rendered.
      if (deadStreamRef.current) {
        sseProbe("turn.bail.pre-drain")
        return
      }
      // Envelope wins: any in-flight interim_prose delivery finishes FIRST
      // (its final writes ride the same release queue), then the buffered
      // prose PACES OUT before the turn lands.
      // 打字机律·G2 修律 (2026-10-04): the speech-commit protocol holds the
      // whole reply's deltas until adjudication, so they burst into this
      // queue right before the envelope — a flush() here would dump them
      // whole (整段瞬移, the exact shape the law bans). drain() paces the
      // burst at the typewriter's cadence (catch-up included) — prose
      // visibly LEADS, docks/receipts follow. flush() stays on the
      // failure/abort paths (rollback must not linger).
      await segments.drain()
      if (!ownsTurn()) return
      // Second dead-stream bail: a continuation that hung INSIDE the drains
      // (a frozen page's timers) resumes here — if the reconcile already
      // owned the turn meanwhile, everything below is superseded.
      if (deadStreamRef.current) {
        sseProbe("turn.bail.post-drain")
        return
      }
      // 收编即登记: the envelope owns these rows from here — but the live
      // bubble keeps its LOCAL streamId forever, so reconcile's id-dedup is
      // blind to what we are rendering unless the real row ids are
      // registered at the ownership handoff (symmetric to reconcile's own
      // registration). Any reconcile that still fires later skips them.
      noteObservedSeq(data.user_message.seq)
      noteObservedSeq(data.assistant_message?.seq)
      noteObservedSeq(data.answered_question?.seq)
      adoptTurnId(data.user_message.turn_id ?? data.user_message.id)
      setMessages((prev) => (ownsTurn() ? reconcileTurnRows(prev) : prev))
      const answeredQuestionId = answeredQuestionIdFromIntent(data.user_message.intent)
      setMessages((prev) =>
        prev.map((m) =>
          m.id === localTurnId
            ? {
                ...m,
                seq: data.user_message.seq ?? m.seq,
                at: data.user_message.created_at ?? m.at,
                skill: data.user_message.skill ?? m.skill,
                answeredQuestionId: answeredQuestionId ?? m.answeredQuestionId,
              }
            : m,
        ),
      )
      if (data.assistant_message != null) {
        reconciledIdsRef.current.add(data.assistant_message.id)
      }
      if (data.answered_question != null) {
        reconciledIdsRef.current.add(data.answered_question.id)
      }
      // 终帧律 (I-PFA-06 相位清除协议, 2026-09-18): the envelope closes every
      // phase — the landing awaits below (prose pacing drains, then the
      // docks/receipts land) run with chatBusy still true, so a stale label
      // would resurface in that tail window without this reset. (The answer
      // stream already cleared at the same seat; this is the parity gap.)
      setThinkingPhase(null)
      // Defensive sweep (T16-B): the server's terminal sweep already closed
      // every activity; this catches whatever the stream dropped — the
      // envelope leaves nothing spinning.
      awaitingAnswer = Boolean(askActivityId(data.assistant_message))
      if (awaitingAnswer) {
        setActivities(resetActivities())
        setChatBusy(false)
      } else {
        settleActivities("completed")
      }
      // A turn can create assets server-side (declared-material promotion —
      // reachable in ANY project, not just an empty one) — always refresh
      // the prompt attachments after a turn.
      void fetchAssets()
      void workbench?.refresh()
      if (data.conversation_id) {
        setResolvedConversationId(data.conversation_id)
        conversationResolvedRef.current?.(data.conversation_id)
      }
      notifyConversationsChanged(projectId)
      // This very text settled a pending question server-side — the
      // deterministic autoResume option hit, or the judged settlement
      // (插话支持 ADR-053 R2: the slot handshake / pending_disposition) —
      // archive its answered block before the assistant's continuation.
      if (data.answered_question) {
        setPendingQuestion(null)
        setHistoryAttempt(attempt => attempt + 1)
      }
      if (data.assistant_message == null) {
        // 素材待命承诺·落地压制: the understanding beat landed mid-turn, so
        // the server closed the turn silent (zero assistant row) — the
        // world-fired review turn is the answer and arrives on its own
        // channel. Drop the preview bubble (nothing was ever streamed into
        // it) and wait for the review.
        setMessages((prev) => prev.filter((m) => m.id !== streamId))
        return
      }
      const message = data.assistant_message
      if (message.question && !message.answer && dockWorthyQuestion(message)) {
        // An OPTIONS question / task plan docks (a TEXT question IS the
        // prose reply and lands below like one — 形态律 ADR-053 R1). The
        // streamed echo bubble
        // STAYS in place (same key — never a remount); the superseded plan
        // collapses into a version chip anchored after the echo bubble that
        // produced it — the same anchor the inline card occupied while the
        // turn was in flight — and the fresh card pins bottom-most.
        if (segments.streamedAny) {
          // The echo may extend the streamed prefix (read-tool turn) — pace
          // the tail, then the bubble carries the whole speech into the dock.
          // A non-prefix settled echo is REPLACED speech (a rejected
          // iteration streamed first): the envelope wins here exactly like
          // the prose path below — the rejected iteration's words never
          // survive as the settled bubble (2026-09-17 交互完整性批 ③: the
          // dock branch used to keep the streamed orphan AND suppress the
          // real echo via echoCarried — the live view diverged from the DB).
          await paceUnstreamedTail(message.content ?? "")
          if (!ownsTurn()) return
          finalizePreview(message.content || undefined, message.seq, message.id)
          stampEnvelopeBlocks(message)

        } else {
          // Zero-delta turn (the funnel's repair round never streams): the
          // echo rides the typewriter anyway — the dock waits for it to
          // drain, so the prose leads and the question follows (打字机律).
          const settledEcho = questionEcho(message)
          if (settledEcho) {
            await paceSettledProse(settledEcho, message.seq, message.id)
            if (!ownsTurn()) return
            stampEnvelopeBlocks(message)
          } else {
            setMessages((prev) => prev.filter((m) => m.id !== streamId))
          }
        }
        const askId = askActivityId(message)
        if (askId && segments.streamedAny) {
          const sealAt = terminalAtMs ?? Date.now()
          setMessages((prev) => {
            const ordered = placeRowBeforeTarget(prev, streamId, askId)
            return closeWorkSegment(ordered, workRowKeys, sealAt, undefined, streamId)
          })
        }
        // The streamed (or last-gate-paced) bubble already carries the echo —
        // the dock handler must not duplicate it as a second message.
        // echoCarried ≡ streamedAny (2026-09-09 单派生): every prose path —
        // model deltas AND paceSettledProse — rides the same typewriter
        // funnel whose append flips streamedAny, so at this point the var IS
        // the flag ("the preview bubble carries the echo"). The old
        // `streamedAny || !!questionEcho(message)` recomputed the same fact.
        await handleAssistantMessage(message, {
          echoCarried: segments.streamedAny,
        })
        if (!ownsTurn()) return
      } else if (segments.streamedAny) {
        // Prose reply: the preview bubble IS the settled message (same key;
        // the envelope content + run id are authoritative). A read-tool
        // turn's unstreamed tail paces out first (打字机律·工具线重述).
        await paceUnstreamedTail(message.content ?? "")
        if (!ownsTurn()) return
        finalizePreview(
          message.content ?? "",
          message.seq,
          message.id,
        )
        stampEnvelopeBlocks(message)
      } else {
        // Zero-delta prose reply: same last-gate pacing as the dock branch.
        const settled = (message.content ?? "").trim()
        if (settled) {
          await paceSettledProse(
            message.content ?? "",
            message.seq,
            message.id,
          )
          if (!ownsTurn()) return
          stampEnvelopeBlocks(message)
          await handleAssistantMessage(message, { echoCarried: segments.streamedAny })
        } else {
          setMessages((prev) => prev.filter((m) => m.id !== streamId))
          await handleAssistantMessage(message)
        }
      }
    } catch (e) {
      terminalAtMs ??= Date.now()
      const transportError = e instanceof StreamTransportError
      // Reuse dead-stream recovery only before any speech preview exists.
      // Once prose/interim prose rows are live, their settlement stays unchanged.
      const recoverTransport = transportError && !speechStarted
      const aborted = e instanceof DOMException && e.name === "AbortError"
      sseProbe("turn.error", {
        name: e instanceof Error ? e.name : "?",
        message: e instanceof Error ? e.message : String(e),
        dead: deadStreamRef.current,
        transport: transportError,
        recover: recoverTransport,
      })
      // If the server's quiet close arrives while Stop is still in flight,
      // wait for the control result before choosing drain/failure vs halt.
      // Resolving a missing turn id first avoids waiting on each other forever.
      stopContext.resolveTurnId(null)
      if (stopContext.stopPromise) await stopContext.stopPromise
      // The Stop control response is authoritative even if the server's quiet
      // close wins the race with our AbortError; neither is a grey failure.
      const stopped = stopContext.stopOutcome !== null && stopContext.frontier !== null
      if (stopped) segments.halt()
      else await segments.drain()
      if (!ownsTurn()) return
      rollbackCandidateRows()
      // 终帧律 (同上): a failed/aborted turn closes every phase too.
      setThinkingPhase(null)
      settleActivities(aborted || recoverTransport ? "cancelled" : "failed")
      if (stopped) {
        const outcome = stopContext.stopOutcome!
        const frontier = stopContext.frontier!
        const turnIds = new Set(
          [localTurnId, turnOwner.serverId].filter((id): id is string => Boolean(id)),
        )
        setMessages((prev) => applyStoppedTurnFrontier(prev, turnIds, outcome, frontier))
        for (const [serverMessageId, ownerTurnId] of visibleStructureTurnsRef.current) {
          if (turnIds.has(ownerTurnId)) visibleStructureTurnsRef.current.delete(serverMessageId)
        }
        if (outcome === "retracted") {
          if (!inputMirrorRef.current.trim()) {
            const editor = editorRef.current
            if (stopContext.draft) editor?.insertText(stopContext.draft)
            for (const mention of stopContext.mentions) editor?.insertMention(mention)
          }
          setSelectedSkill((current) => current ?? stopContext.skill)
          if (stopContext.staged.length > 0) {
            const chips = stopContext.staged
            setStaged((prev) => {
              const kept = new Set(prev.map((s) => s.localId))
              return [...prev, ...chips.filter((chip) => !kept.has(chip.localId))]
            })
          }
          onFirstMessageRetracted?.()
        }
        return
      }
      if (aborted || recoverTransport) {
        setMessages((prev) =>
          prev.map((m) =>
            isSpeechSegmentRow(m.id, streamId)
              ? { ...m, streaming: false }
              : m
          )
        )
        if (deadStreamRef.current || recoverTransport) {
          // Read the existing archive recovery; never repeat the user action.
          void reconcileTurn(turnStartMs, reconcileGen)
        }
        return
      }
      // Turn durability (交互完整性批 A): a persisted turn's user message
      // committed server-side BEFORE the failure — the bubble STAYS (a
      // refresh re-renders it from the DB), and the grey row below is its
      // in-flow marker. Only a pre-persistence rejection (entry caps) or a
      // pre-stream failure rolls the optimistic bubble back out and
      // restores the draft (nothing exists server-side to diverge from).
      if (opts?.firstMessage && e instanceof StreamTurnError &&
          (e.detail as { code?: string } | null)?.code === "chat.already_opened") {
        setMessages((rows) => rows.filter((row) => row.id !== opts.rollbackId && row.id !== streamId))
        setHistoryAttempt((attempt) => attempt + 1)
        return
      }
      const persisted = e instanceof StreamTurnError && e.persisted
      const persistedTurnId = persisted && e instanceof StreamTurnError ? e.turnId : null
      if (opts?.rollbackId && persistedTurnId) {
        const rollbackId = opts.rollbackId
        setMessages((prev) =>
          reconcilePersistedFailure(prev, rollbackId, persistedTurnId)
        )
      }
      // Interim prose rows and the emitted trailing partial are durable. Keep their
      // live rows static after the typewriter drains instead of deleting the
      // only visible speech when the main Turn transaction rolls back.
      setMessages((prev) =>
        prev.map((m) =>
          isSpeechSegmentRow(m.id, streamId) ? { ...m, streaming: false } : m
        )
      )
      if (opts?.rollbackId && !persisted) {
        const rollbackId = opts.rollbackId
        setMessages((prev) => prev.filter((m) => m.id !== rollbackId))
        // The editor is DOM-owned: restore imperatively, and only when the
        // user hasn't typed something new meanwhile (chips re-land at the
        // end — positions aren't kept).
        if (!inputMirrorRef.current.trim()) {
          const editor = editorRef.current
          if (opts.draft) editor?.insertText(opts.draft)
          for (const m of opts.rollbackMentions ?? []) editor?.insertMention(m)
        }
        setSelectedSkill((current) => current ?? opts.skill ?? null)
      }
      if (opts?.rollbackStaged?.length && !persisted) {
        const chips = opts.rollbackStaged
        setStaged((prev) => {
          const kept = new Set(prev.map((s) => s.localId))
          return [...prev, ...chips.filter((c) => !kept.has(c.localId))]
        })
      }
      // A durable failure keeps the same message identity in Live and history.
      // A structured credits shortfall (the judged-start 422 riding the
      // turn.failed frame) takes the shared grey-row seat — 双路同语义
      // with the typed Start.
      const credits =
        e instanceof StreamTurnError ? asCreditsInsufficient(e.detail) : null
      if (credits) {
        pushCreditsGreyRow(
          credits,
          e instanceof StreamTurnError ? e.turnId : undefined,
        )
      } else {
        const detail = e instanceof Error ? e.message : t("chat.failed")
        const checkpoint = e instanceof StreamTurnError ? e.checkpoint : undefined
        const failedRunId =
          e instanceof StreamTurnError && e.runId
            ? e.runId
            : activeRunIdRef.current ?? undefined
        setMessages((prev) => [
          ...prev,
          {
            id: (e instanceof StreamTurnError && e.messageId) || crypto.randomUUID(),
            role: "assistant",
            content: detail,
            turnId:
              e instanceof StreamTurnError
                ? e.turnId ?? undefined
                : adoptCurrentTurnId(),
            ...(failedRunId ? { runId: failedRunId } : {}),
            meta: "error",
            displayRole: "failure_checkpoint",
            ...(checkpoint ? { failureCheckpoint: checkpoint } : {}),
            at: new Date().toISOString(),
          },
        ])
      }
    } finally {
      sseProbe("turn.finally", { release: abortRef.current === ctrl })
      clearInterval(watchdog)
      stopContext.resolveTurnId(null)
      if (activeChatStopRef.current === stopContext) activeChatStopRef.current = null
      if (stopPendingOwnerRef.current === stopContext) {
        stopPendingOwnerRef.current = null
        setStopPending(false)
      }
      if (ownsTurn()) {
        if (!awaitingAnswer) sealCurrentWorkSegment(workRowKeys, terminalAtMs ?? Date.now())
        if (abortRef.current === ctrl) {
          abortRef.current = null
          setChatBusy(false)
          setActiveRunId(null)
        }
        currentTurnRef.current = releaseTurnOwner(currentTurnRef.current, turnOwner)
      }
    }
  }

  useEffect(() => {
    if (!firstMessage || openingHistory !== "empty" || firstMessageSentRef.current) return
    firstMessageSentRef.current = true
    void (async () => {
      const rollbackId = crypto.randomUUID()
      const handoffSkill = firstMessage.skill
        ? (firstMessage.skillOption ?? skillOptionForReference(firstMessage.skill))
        : null
      rememberSkillOption(handoffSkill)
      setMessages((prev) => [
        ...prev,
        {
          id: rollbackId,
          role: "user" as const,
          content: firstMessage.text,
          skill: firstMessage.skill,
          assets: messageAssetsFromAttachments(firstMessage.attachments ?? []),
          at: new Date().toISOString(),
        },
      ])
      await sendChat(firstMessage.text, {
        firstMessage: true,
        templateSlots: firstMessage.templateSlots,
        draft: firstMessage.text,
        mentions: firstMessage.mentions,
        skill: handoffSkill,
        personaId: firstMessage.personaId,
        attachments: firstMessage.attachments ?? [],
        rollbackId,
      })
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openingHistory, firstMessage])

  const handleGroupSubmit = async (
    answers: BriefAnswerItem[],
  ) => {
    const question = pendingQuestion
    const digest = question?.question?.group_digest
    if (!question || !digest || !(question.question?.items?.length)) return
    if (answering) return
    await settleAnswerTurn(
      question,
      { kind: "group", group_digest: digest, answers },
    )
  }

  /** An option click settles the durable question and resumes its opening. */
  const handleOptionAnswer = async (
    optionId: string,
  ) => {
    const question = pendingQuestion
    if (!question) return
    const option = question.question?.options?.find((o) => o.id === optionId)
    if (answering || !option) return
    await settleAnswerTurn(question, { kind: "option", option_id: optionId })
  }

  /** All dock answers share the same SSE continuation and activity receipt. */
  const settleAnswerTurn = async (
    question: QuestionMessage,
    body:
      | { kind: "option"; option_id: string }
      | { kind: "freeform"; text: string }
      | { kind: "group"; group_digest: string; answers: BriefAnswerItem[] }
      | { kind: "bail"; group_digest?: string; answers?: BriefAnswerItem[] },
  ) => {
    // C8-c: same rollback-scope handover as sendChat's turn start.
    liveCandidateRowsRef.current.clear()
    pendingCandidateRowsRef.current = []
    candidateTurnSnapshotRef.current = new Map(messagesRef.current.flatMap((message) =>
      message.candidates
        ? [[message.candidates.candidateSetId, [...message.candidates.selected]] as [string, number[]]]
        : [],
    ))
    const optimisticId = crypto.randomUUID()
    const previewId = `answer-preview-${optimisticId}`
    const turnOwner = {
      localId: optimisticId,
      serverId: question.turn_id ?? null,
      adoptLocal: false,
    }
    currentTurnRef.current = turnOwner
    const ownsTurn = () => isTurnOwner(currentTurnRef.current, turnOwner)
    const adoptTurnId = (serverId?: string | null) =>
      ownsTurn() ? adoptCurrentTurnId(serverId) : undefined
    const reconcileTurnRows = (rows: OverlayMessage[]) =>
      ownsTurn() ? reconcileCurrentTurnRows(rows) : rows
    const answerCtrl = new AbortController()
    let answerUserStopped = false
    abortRef.current = answerCtrl
    activeAnswerStopRef.current = {
      controller: answerCtrl,
      turnId: question.turn_id ?? null,
      markStopped: () => {
        answerUserStopped = true
      },
    }
    const answerTurnStartMs = Date.now()
    setAnswering(true)
    setChatBusy(true)
    setProseActive(false)
    setThinkingPhase(null)
    setLiveFocus(null)
    resetInterimActivityGates()
    const {
      rowKeys: workRowKeys,
      runId: inheritedRunId,
      standaloneAskRowId,
    } = continuingWorkRowKeysForAsk(
      messagesRef.current,
      askActivityId(question),
    )
    if (standaloneAskRowId) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === standaloneAskRowId ? { ...m, workStartedAtMs: answerTurnStartMs } : m,
        ),
      )
    }
    setActiveRunId(inheritedRunId)
    currentActivityRowKeysRef.current = workRowKeys
    let awaitingAnswer = false
    let terminalAtMs: number | null = null
    setPendingQuestion(null)

    scrollerSendRef.current?.() // an option click is the same live-edge intent
    // Typewriter pacing (same reason as sendChat — 2026-08-05 fix): the
    // reasoning model tends to deliver the echo in one coarse chunk right
    // before the terminal frame; raw appends read as "popped in at once",
    // which is the exact symptom this stream exists to kill. The interim_prose
    // segmentation machine is the extracted shared seat (speechSegments.ts)
    // — the answer continuation's pre-read speech and follow-up reply are
    // SEPARATE bubbles with the design beat's activity rows between them,
    // matching the persisted order (sendChat's inline law, one semantics).
    const segments = createSpeechSegments({
      baseId: previewId,
      apply: (update) => setMessages((prev) => (ownsTurn() ? update(prev) : prev)),
      setProseActive: (active) => {
        if (ownsTurn()) setProseActive(active)
      },
      onVisible: (rowId, atMs) => {
        if (ownsTurn()) noteSpeechVisible(rowId, atMs, workRowKeys)
      },
      onInterimStart: (rowId) => {
        if (ownsTurn()) beginInterimActivityGate(rowId)
      },
      onInterimSettled: (rowId) => {
        if (ownsTurn()) settleInterimActivityGate(rowId)
      },
      turnId: () => adoptTurnId(),
      runId: () => activeRunIdRef.current ?? undefined,
    })
    // Dead-stream watchdog (the chat turn's machinery twin): bridge watchdog
    // aborts into answerCtrl so both silence timeouts and explicit user Stop
    // share one AbortSignal while keeping distinct recovery semantics.
    const reconcileGen = ++reconcileGenRef.current
    deadStreamRef.current = false
    terminalReceivedRef.current = false
    turnStartMsRef.current = answerTurnStartMs
    lastFrameAtRef.current = answerTurnStartMs
    const answerWatchdog = armAnswerWatchdog(
      STREAM_SILENCE_DEAD_MS,
      STREAM_WATCHDOG_TICK_MS,
    )
    const onWatchdogAbort = () => {
      deadStreamRef.current = true
      answerCtrl.abort()
    }
    answerWatchdog.signal.addEventListener("abort", onWatchdogAbort, { once: true })
    let decisionCommitted = false
    const ownFrame = <Args extends unknown[]>(handler: (...args: Args) => void) =>
      (...args: Args) => {
        if (!ownsTurn()) return
        lastFrameAtRef.current = Date.now()
        answerWatchdog.poke()
        handler(...args)
      }
    try {
      const data = await streamAnswer<{
        answered_question: QuestionMessage
        follow_up: QuestionMessage | null
      }>(question.id, { ...body, reasoning_effort: reasoningEffort }, {
        signal: answerCtrl.signal,
        onDecisionCommitted: ownFrame(({ runId, answeredQuestion }) => {
          decisionCommitted = true
          if (runId) setActiveRunId(runId)
          if (body.kind === "group") {
            clearGroupDraftByDigest(body.group_digest)
          }
          noteObservedSeq(answeredQuestion.seq)
        }),
        onDelta: ownFrame((text) => {
          segments.onDelta(text)
        }),
        onThinking: ownFrame((payload) => {
          if ("phase" in payload) {
            setThinkingPhase(payload.phase ?? null)
          }
        }),
        onInterimProse: ownFrame((text, at, turnId, messageId, seq, runId, displayRole) => {
          noteObservedSeq(seq)
          setLiveFocus(null)
          segments.onInterimProse(text, at, turnId, messageId, seq, runId, displayRole === "rail_note" ? "rail_note" : "stage_note")
        }),
        onActivity: ownFrame((frame) => {
          handleActivityFrame(frame)
        }),
        onCandidates: ownFrame((event) => {
          handleCandidatesFrame(event)
        }),
        onRowAppend: ownFrame((row) => {
          handleRowAppend(row)
        }),
        onRowUpdate: ownFrame((id, frame) => {
          handleRowUpdate(id, frame)
        }),
      })
      if (!ownsTurn()) return
      terminalReceivedRef.current = true
      terminalAtMs = Date.now()
      if (body.kind === "group") {
        clearGroupDraftByDigest(body.group_digest)
      }
      // 打字机律·G2 修律 (sendChat 同款): the speech-commit protocol's flush
      // burst lands in this queue right before the envelope — flush() would
      // teleport it whole; drain() paces it out at cadence before the
      // archive splice (prose visibly leads, the settled rows follow). The
      // interim_prose chain drains FIRST (an in-flight interim_prose delivery
      // finishes before the envelope's prose paces).
      await segments.drain()
      if (!ownsTurn()) return
      setThinkingPhase(null)
      awaitingAnswer = Boolean(askActivityId(data.follow_up))
      if (awaitingAnswer) {
        setActivities(resetActivities())
        setChatBusy(false)
      } else {
        settleActivities("completed")
      }
      void fetchAssets()
      void workbench?.refresh()
      notifyConversationsChanged(projectId)
      noteObservedSeq(data.answered_question.seq)
      noteObservedSeq(data.follow_up?.seq)
      adoptTurnId(data.follow_up?.turn_id ?? data.answered_question.turn_id)
      setMessages((prev) => (ownsTurn() ? reconcileTurnRows(prev) : prev))
      const followUp = data.follow_up
      // 打字机律最后闸门 (sendChat 同款): a zero-delta follow-up (the
      // funnel's repair round never streams) paces its prose through the
      // preview bubble BEFORE the archive splice — the echo visibly leads,
      // the settled rows follow. T2b: a read-tool turn's follow-up EXTENDS
      // the streamed prefix — the unseen tail paces through the same
      // typewriter (never a blob, never an erase). The pacing decision and
      // the splice are the extracted pure seam (answerSettlement.ts,
      // ADR-093 §1 信封对账补全): the paced prose IS the stamped prose —
      // the preview never settles on a text the archive would not replay.
      if (followUp) {
        const pacing = planEnvelopePacing({
          envelopeProse: answerEnvelopeProse(followUp),
          previewStreamed: segments.streamedAny,
          previewText: segments.previewText,
        })
        if (pacing) {
          segments.push(pacing.paceText)
          await segments.drain()
          if (!ownsTurn()) return
        }
      }
      const pendingCandidates = pendingCandidateRowsRef.current
      pendingCandidateRowsRef.current = []
      // Validate ownership before queuing this terminal update. React may run
      // the updater after finally releases the turn. The splice targets only
      // the question and preview keys allocated for this answer.
      if (!ownsTurn()) return
      const dropEmptyAnswerPreview =
        awaitingAnswer &&
        !segments.streamedAny &&
        !(followUp && answerEnvelopeProse(followUp))
      const followUpAskId = followUp ? askActivityId(followUp) : undefined
      setMessages((prev) => {
        const spliced = spliceAnswerEnvelope(
          dropEmptyAnswerPreview ? prev.filter((row) => row.id !== previewId) : prev,
          {
            previewId,
            followUp,
            pendingCandidates,
          },
        )
        if (followUpAskId && !dropEmptyAnswerPreview) {
          const ordered = placeRowBeforeTarget(spliced, previewId, followUpAskId)
          return closeWorkSegment(ordered, workRowKeys, terminalAtMs ?? Date.now(), undefined, previewId)
        }
        return spliced
      })
      if (followUp) {
        // echoCarried ≡ the settled bubble carries streamed prose
        // (2026-09-09 单派生): a paced zero-delta follow-up rides the same
        // typewriter, whose callback flips the flag — `streamedAny ||
        // followUpPaced` was the same fact said twice.
        await handleAssistantMessage(followUp, {
          echoCarried: segments.streamedAny,
        })
        if (!ownsTurn()) return

      }
    } catch (e) {
      terminalAtMs ??= Date.now()
      // A machinery abort (the answer watchdog — this path has NO user
      // stop): the pipe went silently dead past the server's keepalive
      // guarantee. The answer may still have landed server-side — the
      // rollback + the restored dock below are the recovery, and a retry
      // settles quietly if so (the settled-question codes).
      const aborted = e instanceof DOMException && e.name === "AbortError"
      const transportError = e instanceof StreamTransportError
      // The stream helper rejects with the server's detail (the JSON path's
      // toast semantics — manual here, apiFetch is not in the loop). flush
      // stops the pacing clock — a lingering tick would re-create the
      // preview right after the rollback removed it. A structured credits
      // shortfall skips the toast and lands as the in-flow grey row instead
      // (双路同语义 with the typed Start).
      segments.flush()
      if (!ownsTurn()) return
      setThinkingPhase(null)
      rollbackCandidateRows()
      const committed =
        decisionCommitted ||
        (e instanceof StreamTurnError && e.decisionCommitted)
      const silentBackgroundDetach =
        !answerUserStopped && committed && (aborted || transportError || deadStreamRef.current)
      if (!silentBackgroundDetach) {
        settleActivities(aborted ? "cancelled" : "failed") // T16-B: the failed answer leaves nothing spinning
      }
      if (answerUserStopped) {
        // Explicit user Stop during post-QA continuation: the answer was
        // already submitted, so keep the QA block in place, drop any empty
        // preview shell, and reconcile quietly from history without an error
        // toast or re-docking the answered card.
        setMessages((prev) =>
          prev.filter(
            (m) => !isSpeechSegmentRow(m.id, previewId) || m.content.trim().length > 0,
          ),
        )
        setHistoryAttempt((attempt) => attempt + 1)
      } else if (silentBackgroundDetach) {
        // Client HTTP reader detached (tab switch / network blip) AFTER the
        // decision committed. The server keeps running uninterrupted on
        // RunEventBus — NEVER render "The operation was aborted." or kill
        // StepsPlanCard! Hand off quietly to useRunReattach + history sync.
        setMessages((prev) =>
          prev
            .filter(
              (m) => !isSpeechSegmentRow(m.id, previewId) || m.content.trim().length > 0,
            )
            .map((m) =>
              isSpeechSegmentRow(m.id, previewId) ? { ...m, streaming: false } : m,
            ),
        )
        const resumeTurnId = question.turn_id ?? adoptTurnId() ?? activeRunIdRef.current
        if (resumeTurnId) setRecoveredJobTurn(resumeTurnId)
        setHistoryAttempt((attempt) => attempt + 1)
        void reconcileTurn(answerTurnStartMs, reconcileGen)
      } else if (committed) {
        // Two-Phase Decision Commit: the user's QA decision IS committed in DB.
        // The durable receipt survives a continuation failure.
        // Keep stage notes static, drop only empty preview shells, and land a
        // durable FailureCheckpointCard in-flow for one-click resume.
        const credits =
          e instanceof StreamTurnError ? asCreditsInsufficient(e.detail) : null
        const detail = e instanceof Error ? e.message : t("chat.failed")
        const checkpoint =
          e instanceof StreamTurnError && e.checkpoint
            ? e.checkpoint
            : { retryable: true, decision_committed: true, user_message: detail }
        const failedRunId =
          e instanceof StreamTurnError && e.runId
            ? e.runId
            : activeRunIdRef.current ?? undefined
        setMessages((prev) => {
          const cleaned = prev
            .filter(
              (m) => !isSpeechSegmentRow(m.id, previewId) || m.content.trim().length > 0,
            )
            .map((m) =>
              isSpeechSegmentRow(m.id, previewId) ? { ...m, streaming: false } : m,
            )
          if (credits) return cleaned
          const failedMsgId =
            (e instanceof StreamTurnError && e.messageId) || crypto.randomUUID()
          if (cleaned.some((m) => m.id === failedMsgId || m.serverMessageId === failedMsgId)) {
            return cleaned
          }
          return [
            ...cleaned,
            {
              id: failedMsgId,
              serverMessageId:
                e instanceof StreamTurnError && e.messageId ? e.messageId : undefined,
              role: "assistant" as const,
              content: detail,
              turnId:
                (e instanceof StreamTurnError && e.turnId) ||
                question.turn_id ||
                adoptTurnId(),
              ...(failedRunId ? { runId: failedRunId } : {}),
              meta: "error" as const,
              displayRole: "failure_checkpoint" as const,
              failureCheckpoint: checkpoint,
              at: new Date().toISOString(),
            },
          ]
        })
        if (credits) {
          pushCreditsGreyRow(
            credits,
            e instanceof StreamTurnError ? e.turnId : question.turn_id,
          )
        }
      } else {
        setMessages((prev) =>
          prev.filter(
            (m) => m.id !== optimisticId && !isSpeechSegmentRow(m.id, previewId),
          ),
        )
        const settledCode =
          e instanceof StreamTurnError ? questionSettledCode(e.detail) : null
        if (settledCode) {
          setPendingQuestion(null)
          toast.info(
            t(
              settledCode === "question.superseded"
                ? "chat.questionOutdated"
                : "chat.questionAnswered",
            ),
          )
        } else {
          setPendingQuestion(question)
          const credits =
            e instanceof StreamTurnError ? asCreditsInsufficient(e.detail) : null
          if (credits) {
            pushCreditsGreyRow(
              credits,
              e instanceof StreamTurnError ? e.turnId : undefined,
            )
          } else {
            toast.error(
              aborted
                ? t("chat.failed")
                : e instanceof Error
                  ? e.message
                  : t("chat.failed"),
            )
          }
        }
      }
    } finally {
      answerWatchdog.signal.removeEventListener("abort", onWatchdogAbort)
      answerWatchdog.disarm()
      if (abortRef.current === answerCtrl) {
        abortRef.current = null
      }
      if (activeAnswerStopRef.current?.controller === answerCtrl) {
        activeAnswerStopRef.current = null
      }
      if (ownsTurn()) {
        if (!awaitingAnswer) sealCurrentWorkSegment(workRowKeys, terminalAtMs ?? Date.now())
        setAnswering(false)
        setChatBusy(false)
        setActiveRunId(null)
        currentTurnRef.current = releaseTurnOwner(currentTurnRef.current, turnOwner)
      }
    }
  }

  /** Question bail — the question line's × (ADR-051): a graceful exit, never
   * an error toast (#5). For an interrupt (a run parked on the answer) the
   * endpoint settles the node, skips the downstream and completes the run
   * synchronously — the dock keeps watching in place (the terminal snapshot
   * arrives over its own SSE); for a plain chat question it just records the
   * skip. */
  const handleBailQuestion = async () => {
    if (!pendingQuestion || answering) return
    const groupDigest = pendingQuestion.question?.group_digest ?? null
    const isGroup = (pendingQuestion.question?.items?.length ?? 0) > 0 && groupDigest !== null
    const body = isGroup
      ? {
          kind: "bail" as const,
          group_digest: groupDigest,
          answers: groupDraftAnswers(pendingQuestion),
        }
      : { kind: "bail" as const }
    await settleAnswerTurn(pendingQuestion, body)
  }

  /** Text supplied in the decision card is an explicit answer. */
  const handleFreeformAnswer = async (
    text: string,
  ) => {
    const question = pendingQuestion
    if (!question) return
    if (question.question?.kind !== "question" || answering) return
    const matched = matchOptionByText(text, question.question.options ?? [])
    if (matched) {
      await handleOptionAnswer(matched.id)
      return
    }
    await settleAnswerTurn(question, { kind: "freeform", text })
  }

  /** Stop either the attached active Run or the current assistant Turn. A
   * failed control request leaves the real work running and never fakes a stop. */
  const stopFrontier = (turnId: string) => {
    const structureIds = new Set<string>()
    for (const [id, owner] of visibleStructureTurnsRef.current) {
      if (owner === turnId) structureIds.add(id)
    }
    return visibleFrontierForTurn(messagesRef.current, turnId, structureIds)
  }

  const pauseInProgressSteps = (turnId?: string | null) => {
    const freeze = (items: StepPlanItem[]) =>
      items.some((item) => item.status === "in_progress")
        ? items.map((item) =>
            item.status === "in_progress" ? { ...item, status: "stopped" as const } : item,
          )
        : items
    const frozenLive = liveSteps && liveSteps.length >= 2 ? freeze(liveSteps) : null
    if (frozenLive) setLiveSteps(frozenLive)
    setMessages((prev) =>
      prev.map((m) => {
        const matchesTurn =
          !turnId || m.turnId === turnId || m.id === turnId || m.serverMessageId === turnId
        if (!matchesTurn) return m
        if (m.steps?.length) {
          const next = freeze(m.steps)
          return next === m.steps ? m : { ...m, steps: next }
        }
        if (m.role === "user" && frozenLive) {
          return { ...m, steps: frozenLive }
        }
        return m
      }),
    )
  }

  const appendLocalStoppedNotice = (turnId?: string | null) => {
    const resolvedTurnId = turnId ?? adoptCurrentTurnId() ?? undefined
    const nowMs = Date.now()
    const nowIso = new Date(nowMs).toISOString()
    setLiveFocus(null)
    setThinkingPhase(null)
    setActivities((prev) => sweepActivities(prev, "cancelled"))
    setMessages((prev) => {
      const settledActivities = prev.map((m) => {
        if (
          m.activity?.status === "active" &&
          (!resolvedTurnId || m.turnId === resolvedTurnId)
        ) {
          return {
            ...m,
            activity: {
              ...m.activity,
              status: "cancelled" as const,
              settled_at: nowIso,
            },
          }
        }
        return m
      })
      const sealed = closeWorkSegment(
        settledActivities,
        currentActivityRowKeysRef.current,
        nowMs,
      )
      const localId = `local-stopped:${resolvedTurnId ?? nowMs}`
      if (
        sealed.some(
          (m) =>
            m.id === localId ||
            (m.displayRole === "turn_stopped" && (!resolvedTurnId || m.turnId === resolvedTurnId)),
        )
      ) {
        return sealed
      }
      return [
        ...sealed,
        {
          id: localId,
          role: "assistant" as const,
          content: t("chat.turnStopped"),
          displayRole: "turn_stopped" as const,
          turnId: resolvedTurnId,
          at: nowIso,
        },
      ]
    })
  }

  const handleStop = async () => {
    if (stopPending) return
    const controller = abortRef.current
    if (!controller) {
      const stoppedTurn = recoveredJobTurn ?? (askActivityId(pendingQuestion) ? pendingQuestion?.turn_id : null)
      if (!stoppedTurn) return
      setStopPending(true)
      try {
        const response = await apiFetch(`/api/v1/chat/turns/${stoppedTurn}/stop`, {
          method: "POST", body: stopFrontier(stoppedTurn),
        })
        if (response.ok) {
          pauseInProgressSteps(stoppedTurn)
          appendLocalStoppedNotice(stoppedTurn)
          setPendingQuestion(null)
          setHistoryAttempt((attempt) => attempt + 1)
        }
      } catch {
        // History polling retains the server outcome if the request is interrupted.
      } finally {
        setStopPending(false)
      }
      return
    }
    const context = activeChatStopRef.current
    if (!context || context.controller !== controller) {
      // Answer streams keep their own cancellation settlement; cancel the
      // detached backend answer task too so Stop truly halts server work.
      const answerStop = activeAnswerStopRef.current
      if (answerStop && answerStop.controller === controller) {
        const resolvedTurnId = answerStop.turnId ?? adoptCurrentTurnId() ?? recoveredJobTurn
        answerStop.markStopped()
        pauseInProgressSteps(resolvedTurnId)
        appendLocalStoppedNotice(resolvedTurnId)
        if (resolvedTurnId) {
          const rollbackOptimisticStop = () => {
            const localId = `local-stopped:${resolvedTurnId}`
            setMessages((prev) => prev.filter((m) => m.id !== localId))
          }
          void apiFetch(`/api/v1/chat/turns/${resolvedTurnId}/stop`, {
            method: "POST",
            body: stopFrontier(resolvedTurnId),
          })
            .then((res) => {
              if (!res.ok) rollbackOptimisticStop()
            })
            .catch(() => {
              rollbackOptimisticStop()
            })
            .finally(() => {
              setHistoryAttempt((attempt) => attempt + 1)
            })
        }
      } else {
        pauseInProgressSteps()
        appendLocalStoppedNotice()
      }
      controller.abort()
      if (abortRef.current === controller) {
        abortRef.current = null
        setChatBusy(false)
      }
      requestAnimationFrame(() => editorRef.current?.focus())
      return
    }
    if (context.stopRequested) return
    let settleStop!: () => void
    context.stopPromise = new Promise<void>((resolve) => {
      settleStop = resolve
    })
    stopPendingOwnerRef.current = context
    setStopPending(true)
    try {
      const turnId = await context.turnIdPromise
      if (!turnId) return
      const frontier = stopFrontier(turnId)
      const res = await apiFetch(`/api/v1/chat/turns/${turnId}/stop`, {
        method: "POST",
        body: frontier,
      })
      if (!res.ok) return
      const outcome = (await res.json()) as { turn_state?: string | null }
      // A terminal Turn wins the race; Stop otherwise returns the one durable
      // outcome already committed by the server, never a second client guess.
      if (outcome.turn_state !== "cancelled" && outcome.turn_state !== "retracted") return
      pauseInProgressSteps(turnId)
      if (outcome.turn_state === "cancelled") {
        appendLocalStoppedNotice(turnId)
      }
      context.stopOutcome = outcome.turn_state
      context.frontier = frontier
      context.stopRequested = true
      controller.abort()
      if (outcome.turn_state === "cancelled") {
        setHistoryAttempt((attempt) => attempt + 1)
      }
      requestAnimationFrame(() => editorRef.current?.focus())
    } catch {
      // apiFetch already reported the failure; keep the assistant stream alive.
    } finally {
      settleStop()
      if (stopPendingOwnerRef.current === context) {
        stopPendingOwnerRef.current = null
        setStopPending(false)
      }
    }
  }

  // Send-time follow re-arm (see ScrollerSendBridge): filled by the bridge
  // inside the scroller Provider.
  const scrollerSendRef = useRef<(() => void) | null>(null)

  const handleSend = () => {
    const text = input.trim()
    const ready = staged.filter(
      (s): s is StagedUpload & { asset: ProjectAsset } =>
        s.status === "done" && !!s.asset
    )
    // An in-flight upload blocks send — the chips must settle first
    // (× removes one). answering: an option answer is mid-flight — its
    // optimistic archive + the follow-up LLM turn own the flow until they
    // land.
    if ((!text && ready.length === 0) || chatBusy || answering) return
    if (staged.some((s) => s.status === "uploading")) return
    const matched = pendingQuestion && !isMediaApproval(pendingQuestion)
      ? matchOptionByText(text, pendingQuestion.question?.options ?? []) : null
    if (matched && ready.length === 0 && !selectedSkill) {
      editorRef.current?.clear()
      void handleOptionAnswer(matched.id)
      return
    }
    const sentAssets = ready.map((s) => s.asset)
    // The assets state learns the upload at SEND, never at stage (the send
    // gate — 暂存 ≠ 交付, 2026-09-28). The merge arms the processing watch
    // from this beat instead of waiting for the post-turn refetch: a long
    // read shows its "Watching…" line right after the turn's prose. The
    // message below carries the ids, so the gate's sentAssetIds covers them
    // in the same batch.
    setAssets((prev) => {
      const known = new Set(prev.map((a) => a.id))
      const additions = sentAssets.filter((a) => !known.has(a.id))
      return additions.length > 0 ? [...prev, ...additions] : prev
    })
    const rollbackId = crypto.randomUUID()
    const sentSkill = selectedSkill
    setMessages((prev) => [
      ...prev,
      {
        id: rollbackId,
        role: "user",
        content: text,
        skill: sentSkill?.reference,
        assets: sentAssets,
        at: new Date().toISOString(),
      },
    ])
    // Consumed on send (chip law ②): the editor's clear funnels the emptied
    // {text, mentions} back through onChange; an error chip stays staged for
    // retry/removal — it never rides a message.
    editorRef.current?.clear()
    setStaged((prev) => prev.filter((s) => s.status !== "done"))
    // Your own send opens the flow — the reply lands there.

    // Sending = explicit "take me to the live edge" intent (2026-09-24):
    // re-arm the scroller's following-bottom mode AND jump — the library's
    // 8px stickiness otherwise
    // leaves the viewport stranded mid-flow with the ↓ pill showing.
    scrollerSendRef.current?.()
    void sendChat(text, {
      rollbackId,
      draft: text,
      mentions,
      skill: sentSkill,
      rollbackMentions: mentions,
      attachments: ready.map((s) =>
        chatAttachmentFromAsset(s.asset, {
          name: s.file.name,
          size: s.size ?? s.file.size,
        }),
      ),
      rollbackStaged: ready,
    })
  }

  // A settled tool receipt retires a stale pending-card response.
  const dockSettled = pendingQuestion
    ? messages.some(m => m.activity?.activity_id === pendingQuestion.id && m.activity.status !== "active")
    : false
  useEffect(() => {
    if (dockSettled) setPendingQuestion(null)
  }, [dockSettled])

  const pillQuestion =
    pendingQuestion &&
    !dockSettled &&
    pendingQuestion.question?.kind === "question" &&
    !pendingQuestion.answer &&
    dockWorthyQuestion(pendingQuestion)
      ? pendingQuestion
      : null

  useEffect(() => {
    if (openingHistory === "loading") return
    setConversationPendingQuestion(projectId, liveConversationKey, Boolean(pillQuestion))
  }, [openingHistory, projectId, liveConversationKey, pillQuestion])

  // The NON-run timeline (ADR-108): every transcript row renders at its array
  // position. Run anchors join this same unit stream in ChatConversation's
  // block projection; no timestamp-based insertion lives here.
  const liveTurnId = chatBusy ? adoptCurrentTurnId() : pendingQuestion?.turn_id ?? recoveredJobTurn
  const conversationUnits = useMemo(
    () => foldActivityUnits(buildConversationUnits(messages)),
    [messages],
  )

  const liveState = selectChatLiveState({
    chatBusy,
    proseActive,
    messages,
    conversationUnits,
    activities,
    thinkingPhase,
    liveFocus,
    assets,
    sentAssetIds,
    currentActivityRowKeys: currentActivityRowKeysRef.current,
    recoveredJobTurn,
    interimActivityGateCount,
  })
  const { nowRow, liveWorkFoldKey, bottomNowRow } = liveState

  /** 点值改 (B3): an inferred slot's inline-edit commit IS a normal chat
   * send — the composed statement (「受众：X」 / "Audience: X") rides the one
   * and only revision channel; the router merges it user-stated and the
   * re-docked plan carries the fresh brief. No slot-update endpoint —
   * prohibited-behavior: 禁第二修订通道. */
  /** Suggestion-pill clicks (T3 触发回合): "send" fires the pill's text as
   * the user's next message — verbatim, through the same sendChat every
   * typed turn takes (the chat surface stays the single intent door);
   * "download" one-taps the landed output via the cards' own channel. The
   * pills never carry a turn of their own. */
  const handleSuggestionClick = (s: SuggestionPill) => {
    if (s.action === "download") {
      const output = chatOutputs.find((o) => o.id === s.output_id)
      if (output) downloadOutput(output)
      return
    }
    const text = (s.text ?? "").trim()
    if (!text || chatBusy) return
    void sendChat(text)
  }

  /* The message flow — one JSX block, one host: the stage region (the
      fullscreen chat stage in full, the panel body in panel). The message
      machine itself is untouched — only the shell changes. */
  /** Step marker label — RunTaskList owns live summary → friendly stage copy →
   * kind fallback. */
  /** One conversation message with its anchors: superseded plan-version
   * chips sit right after the echo bubble whose turn produced them; an
   * in-flight live plan card anchors after its own echo bubble. */
  const handleSelectCandidate = (message: string) => {
    const text = message.trim()
    if (!text || chatBusy) return
    void sendChat(text)
  }

  const handleRetryCheckpoint = useCallback(async () => {
    const convId = resolvedConversationId ?? conversationId
    if (!convId || chatBusy || answering) return
    const ctrl = new AbortController()
    abortRef.current = ctrl
    const previewId = crypto.randomUUID()
    const turnOwner = {
      localId: previewId,
      serverId: null as string | null,
      adoptLocal: false,
    }
    currentTurnRef.current = turnOwner
    const ownsTurn = () => isTurnOwner(currentTurnRef.current, turnOwner)
    const adoptTurnId = (serverId?: string | null) => {
      if (serverId) turnOwner.serverId = serverId
      return turnOwner.serverId ?? serverId ?? undefined
    }
    setChatBusy(true)
    const reconcileGen = ++reconcileGenRef.current
    deadStreamRef.current = false
    terminalReceivedRef.current = false
    const resumeTurnStartMs = Date.now()
    turnStartMsRef.current = resumeTurnStartMs
    lastFrameAtRef.current = resumeTurnStartMs
    setProseActive(false)
    setThinkingPhase(null)
    setLiveFocus(null)
    resetInterimActivityGates()
    setActivities(resetActivities())
    currentActivityRowKeysRef.current = new Set()
    const workRowKeys = currentActivityRowKeysRef.current
    let awaitingAnswer = false
    let terminalAtMs: number | null = null
    const pokeResume = () => {
      lastFrameAtRef.current = Date.now()
    }
    setMessages((prev) => {
      const opening = [...prev].reverse().find((row) => row.role === "user")
      if (!opening?.steps?.some((step) => step.status === "failed")) return prev
      return prev.map((row) => row === opening ? {
        ...row,
        steps: row.steps?.map((step) =>
          step.status === "failed" ? { ...step, status: "in_progress" as const } : step),
      } : row)
    })
    const segments = createSpeechSegments({
      baseId: previewId,
      apply: (update) => setMessages((prev) => (ownsTurn() ? update(prev) : prev)),
      setProseActive: (active) => {
        if (ownsTurn()) setProseActive(active)
      },
      onVisible: (rowId, atMs) => {
        if (ownsTurn()) noteSpeechVisible(rowId, atMs, workRowKeys)
      },
      onInterimStart: (rowId) => {
        if (ownsTurn()) beginInterimActivityGate(rowId)
      },
      onInterimSettled: (rowId) => {
        if (ownsTurn()) settleInterimActivityGate(rowId)
      },
      turnId: () => adoptTurnId(),
      runId: () => activeRunIdRef.current ?? undefined,
    })
    try {
      const data = await streamResume<{
        conversation_id?: string
        user_message: QuestionMessage
        assistant_message: QuestionMessage | null
      }>(convId, {
        signal: ctrl.signal,
        onTurnStarted: (turnId, runId) => {
          if (!ownsTurn()) return
          pokeResume()
          adoptTurnId(turnId)
          if (runId) setActiveRunId(runId)
        },
        onDelta: (text, messageId) => {
          if (!ownsTurn()) return
          pokeResume()
          segments.onDelta(text, messageId)
        },
        onThinking: (payload) => {
          if (!ownsTurn()) return
          pokeResume()
          if ("phase" in payload) setThinkingPhase(payload.phase ?? null)
        },
        onInterimProse: (text, at, turnId, messageId, seq, runId, displayRole) => {
          if (!ownsTurn()) return
          pokeResume()
          noteObservedSeq(seq)
          setLiveFocus(null)
          segments.onInterimProse(text, at, turnId, messageId, seq, runId, displayRole === "rail_note" ? "rail_note" : "stage_note")
        },
        onActivity: (frame) => {
          if (!ownsTurn()) return
          pokeResume()
          handleActivityFrame(frame)
        },
        onCandidates: (event) => {
          if (!ownsTurn()) return
          pokeResume()
          handleCandidatesFrame(event)
        },
        onRowAppend: (row) => {
          if (!ownsTurn()) return
          pokeResume()
          handleRowAppend(row)
        },
        onRowUpdate: (id, frame) => {
          if (!ownsTurn()) return
          pokeResume()
          handleRowUpdate(id, frame)
        },
      })
      if (!ownsTurn()) return
      terminalReceivedRef.current = true
      terminalAtMs = Date.now()
      await segments.drain()
      if (!ownsTurn()) return
      setThinkingPhase(null)
      awaitingAnswer = Boolean(askActivityId(data.assistant_message))
      if (awaitingAnswer) {
        setActivities(resetActivities())
        setChatBusy(false)
      } else {
        settleActivities("completed")
      }
      void fetchAssets()
      void workbench?.refresh()
      notifyConversationsChanged(projectId)
      const message = data.assistant_message
      if (message && awaitingAnswer) {
        const settledEcho = questionEcho(message)
        if (!settledEcho) {
          setMessages(prev => prev.filter(row => row.id !== previewId))
          await handleAssistantMessage(message)
        } else {
          noteObservedSeq(message.seq)
          if (!segments.streamedAny) {
            segments.push(settledEcho)
            await segments.drain()
            if (!ownsTurn()) return
          }
          const retryAskId = askActivityId(message)
          setMessages((prev) => {
            const stamped = stampMessagePresentation(
              stampServerMessageId(
                prev.map((m) =>
                  m.id === previewId
                    ? {
                        ...m,
                        content: settledEcho,
                        questionEcho: true,
                        turnId: adoptTurnId(message.turn_id ?? data.user_message.id),
                        seq: message.seq ?? m.seq,
                        streaming: false,
                        proseDrainedAtMs: m.proseDrainedAtMs ?? Date.now(),
                      }
                    : m,
                ),
                previewId,
                message.id,
              ),
              previewId,
              message,
            )
            if (retryAskId) {
              const ordered = placeRowBeforeTarget(stamped, previewId, retryAskId)
              return closeWorkSegment(ordered, workRowKeys, terminalAtMs ?? Date.now(), undefined, previewId)
            }
            return stamped
          })
          await handleAssistantMessage(message, { echoCarried: true })
        }
      } else if (message) {
        noteObservedSeq(message.seq)
        if (!segments.streamedAny && (message.content ?? "").trim()) {
          segments.push(message.content ?? "")
          await segments.drain()
        }
        if (!ownsTurn()) return
        setMessages((prev) =>
          stampMessagePresentation(
            stampServerMessageId(
              prev.map((m) =>
                m.id === previewId
                  ? {
                      ...m,
                      content: message.content ?? m.content,
                      turnId: adoptTurnId(message.turn_id ?? data.user_message.id),
                      seq: message.seq ?? m.seq,
                      streaming: false,
                      proseDrainedAtMs: m.proseDrainedAtMs ?? Date.now(),
                    }
                  : m,
              ),
              previewId,
              message.id,
            ),
            previewId,
            message,
          ),
        )
        await handleAssistantMessage(message, { echoCarried: segments.streamedAny || Boolean((message.content ?? "").trim()) })
      } else {
        setMessages((prev) => prev.filter((m) => m.id !== previewId))
      }
    } catch (e) {
      terminalAtMs ??= Date.now()
      const aborted = e instanceof DOMException && e.name === "AbortError"
      const transportError = e instanceof StreamTransportError
      segments.flush()
      if (!ownsTurn()) return
      setThinkingPhase(null)
      if (aborted || transportError || deadStreamRef.current) {
        // Tab switch or transient disconnect while server keeps executing on
        // RunEventBus — never show "The operation was aborted."; hand off
        // silently to background reattach + history reconcile.
        setMessages((prev) =>
          prev
            .filter((m) => !isSpeechSegmentRow(m.id, previewId) || m.content.trim().length > 0)
            .map((m) => (isSpeechSegmentRow(m.id, previewId) ? { ...m, streaming: false } : m)),
        )
        const resumeTurnId = adoptTurnId() ?? activeRunIdRef.current
        if (resumeTurnId) setRecoveredJobTurn(resumeTurnId)
        setHistoryAttempt((attempt) => attempt + 1)
        void reconcileTurn(resumeTurnStartMs, reconcileGen)
        return
      }
      settleActivities("failed")
      const detail = e instanceof Error ? e.message : t("chat.failed")
      const checkpoint =
        e instanceof StreamTurnError && e.checkpoint
          ? e.checkpoint
          : { retryable: true, decision_committed: true, user_message: detail }
      setMessages((prev) => [
        ...prev
          .filter((m) => !isSpeechSegmentRow(m.id, previewId) || m.content.trim().length > 0)
          .map((m) => (isSpeechSegmentRow(m.id, previewId) ? { ...m, streaming: false } : m)),
        {
          id: (e instanceof StreamTurnError && e.messageId) || crypto.randomUUID(),
          role: "assistant" as const,
          content: detail,
          turnId: (e instanceof StreamTurnError && e.turnId) || adoptTurnId(),
          ...(activeRunIdRef.current ? { runId: activeRunIdRef.current } : {}),
          meta: "error" as const,
          displayRole: "failure_checkpoint" as const,
          failureCheckpoint: checkpoint,
          at: new Date().toISOString(),
        },
      ])
    } finally {
      if (abortRef.current === ctrl) abortRef.current = null
      if (ownsTurn()) {
        if (!awaitingAnswer) sealCurrentWorkSegment(workRowKeys, terminalAtMs ?? Date.now())
        setChatBusy(false)
        setActiveRunId(null)
        currentTurnRef.current = releaseTurnOwner(currentTurnRef.current, turnOwner)
      }
    }
  }, [
    answering,
    beginInterimActivityGate,
    chatBusy,
    conversationId,
    fetchAssets,
    handleActivityFrame,
    handleCandidatesFrame,
    handleRowAppend,
    handleRowUpdate,
    noteObservedSeq,
    noteSpeechVisible,
    projectId,
    resetInterimActivityGates,
    resolvedConversationId,
    sealCurrentWorkSegment,
    setActiveRunId,
    settleActivities,
    settleInterimActivityGate,
    t,
    workbench,
  ])

  const canStop = (chatBusy && abortRef.current !== null) || recoveredJobTurn !== null
    || Boolean(askActivityId(pendingQuestion) && !input.trim() && staged.length === 0)
  const chatScroller = (
    <ChatConversation
      conversationUnits={conversationUnits}
      chatOutputs={chatOutputs}
      skillOptions={skillOptions}
      openOutputViewer={openOutputViewer}
      chatBusy={chatBusy}
      onSuggestionClick={handleSuggestionClick}
      onSelectCandidate={handleSelectCandidate}
      onStructureVisible={registerStructureVisibility}
      presentationRecovery={presentationRecovery}
      currentActivityRowKeysRef={currentActivityRowKeysRef}
      liveWorkFoldKey={liveWorkFoldKey}
      liveMode={liveState.mode}
      liveFocus={liveState.liveFocus}
      liveSteps={liveSteps}
      compactSummary={externalCompactSummary ?? compactSummary}
      onFeedbackChange={handleFeedbackChange}
      postToolThinkingStartedAtMs={liveState.postToolThinkingStartedAtMs}
      nowRow={nowRow}
      bottomNowRow={bottomNowRow}
      activeTurnId={liveTurnId ?? null}
      activeRunId={activeRunId}
      onRetryCheckpoint={handleRetryCheckpoint}
      scrollerSendRef={scrollerSendRef}
    />
  )

  const pillDock =
    pillQuestion ? (
      <QuestionDock
        kind="question"
        plain
        question={bareQuestion(pillQuestion)}
        mediaApproval={isMediaApproval(pillQuestion)}
        options={pillQuestion.question?.options ?? []}
        items={pillQuestion.question?.items ?? []}
        groupDigest={pillQuestion.question?.group_digest ?? null}
        groupAnswers={groupDraftAnswers(pillQuestion)}
        onGroupAnswersChange={(answers) => {
          setGroupDraftAnswers(pillQuestion, answers)
        }}
        onGroupSubmit={handleGroupSubmit}
        recommendedId={pillQuestion.question?.recommended_id ?? null}
        onAnswer={handleOptionAnswer}
        answering={answering}
        onBail={handleBailQuestion}
        bailLabel={t("questionDock.skip")}
        onFreeform={!isMediaApproval(pillQuestion) && pillQuestion.question?.allow_freeform !== false ? handleFreeformAnswer : undefined}
        freeformDisabled={chatBusy}
      />
    ) : null
  // (canvas↔chat 联动 onPlanConfirmVisible retired 2026-09-26 — Workspace
  // 合同 v4.2 C5 封板翻案: the 2026-09-25「确认 pill 首现 = 整链 fitNow」
  // beat was reversed in favor of the sealed camera law — the camera never
  // auto-fits; the dock fires no camera beat at the confirm moment. The
  // confirm pill stays the confirm beat's ONLY seat, ADR-070 unchanged.)
  // (RunStatusRow retired 2026-09-08, user ruling: the message flow's
  // RunTaskList is always on screen — the stage's scroller is resident in
  // both forms — so the folded shimmer line docked above the input was a
  // pure duplicate of the narrative row. ONE progress surface: the in-flow
  // checklist.)
  const hideComposer = Boolean(pillDock && askActivityId(pillQuestion))
  const inputBody = (
    <>
      {/* Staged attachments — the upload lifecycle lives here (never
          auto-sent): uploading chips shimmer, done chips wait for the
          send button, error chips offer retry; × removes (and deletes
          the already-created asset). */}
      {staged.length > 0 && (
        <AssetChips
          items={staged}
          onRetry={retryStaged}
          onRemove={removeStaged}
          className="mb-0 px-1 pb-2"
        />
      )}
      {/* Two-band anatomy (2026-09-06 user ruling, ElevenLabs parity —
          FINAL): text band on top (FULL width, top-aligned) + control strip
          in-flow at the bottom — two stacked regions even at rest, exactly
          ElevenLabs' composer ([text zone][+ · permissions · autonomy ·
          send]). Journey: side-lane flex (text clamped to ~73%) → floating
          strip + reserved pb-10 band (rest read half-empty) → an adaptive
          width-flip (oscillated every frame, same-hour revert — width-
          changing flips are structurally unstable) → THIS. In-flow strip:
          no overlay, no measurement, oscillation-proof by construction.
          Strip members: + (attach — ElevenLabs/FLORA's plus; the paperclip
          RETIRED, composer included), the flex-1 spacer, stop/send anchored
          right. Stadium corollary: the
          rest box is genuinely two bands now, and a capsule on multi-row
          content is broken geometry — the input is rounded-xl in every
          form (the stadium exception belonged to the retired one-row
          rest; the law survives for truly one-row boxes). */}
      <div>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          accept="video/*,audio/*,image/*,.pdf,.txt,.md,.markdown,.pptx,.ppt"
          onChange={(e) => handleFilesPicked(e.target.files)}
        />
        {/* The composer family's editor (one input component across
            composer / overlay chat / output chat): @-chips inline —
            asset = context enrichment, output = the pinned revision
            target — Enter sends, IME guarded inside the component. */}
        <MentionEditor
          ref={editorRef}
          // ONE fixed placeholder per mention world (2026-09-11 user
          // ruling): a phase-aware swap (confirm → "Ask me to adjust the
          // plan…") costs more mental load than it guides — the confirm pill
          // right above already says what the next step is. The world split:
          // before any products exist there are no nodes to @mention, so
          // the copy names assets; the nodes version appears the moment the
          // mention registry carries outputs (世界自证 — the registry's own
          // content, never a form/viewport read).
          placeholder={
            (mentionContext.outputs?.length ?? 0) > 0
              ? t("generationOverlay.chatPlaceholder")
              : t("generationOverlay.chatPlaceholderAssets")
          }
          mentionContext={mentionContext}
          selectedSkill={selectedSkill}
          onSkillChange={handleSkillChange}
          onChange={handleEditorChange}
          onSubmit={handleSend}
          className="block max-h-48 min-h-11 w-full px-1 py-1 text-sm thin-scroll"
        />
        <div className="mt-1 flex items-center gap-1 px-1">
          <ComposerTooltip className="composer-tip" side="top" content={t("generationOverlay.attachFiles")}>
            <ComposerIconButton
              title=""
              icon={Plus}
              label={t("generationOverlay.attachFiles")}
              onClick={() => fileInputRef.current?.click()}
            />
          </ComposerTooltip>
          <ReasoningEffortPill
            value={reasoningEffort}
            onChange={setReasoningEffort}
            disabled={chatBusy}
            side="top"
          />
          <span className="min-w-0 flex-1" />
          <ContextRing conversationId={liveConversationKey} newConversation={openingHistory === "empty" && messages.length === 0} />
          <ComposerSendButton
            stop={canStop}
            disabled={
              canStop
                ? stopPending
                : (!input.trim() &&
                    !staged.some((s) => s.status === "done")) ||
                  staged.some((s) => s.status === "uploading")
            }
            onClick={canStop ? handleStop : handleSend}
            label={t(canStop ? "chat.stop" : "chat.send")}
          />
        </div>
      </div>
    </>
  )

  return (
    <>
    <div ref={chatContainerRef} tabIndex={-1} className="ui-th-body" data-slot="agent-thread">
      <div className="min-h-0 flex-1">
            {openingHistory === "failed" && <Button variant="secondary" size="sm" onClick={() => setHistoryAttempt((n) => n + 1)}>{t("common.retryHistory")}</Button>}
        {openingHistory === "loading" && messages.length === 0 && !chatBusy && !firstMessage ? (
          <ThreadLoadingSkeleton label={t("common.loading")} />
        ) : (
          chatScroller
        )}
      </div>
      <div className="mx-auto w-full max-w-3xl shrink-0 px-4 pb-4 pt-2 md:px-6">
          {pillQuestion && pillDock && (
            <div data-slot="question-dock" className={cn("-mx-2 p-2", isMediaApproval(pillQuestion) && "max-h-[calc(55dvh+1rem)] overflow-y-auto overscroll-contain max-md:no-scrollbar")}>
              {pillDock}
            </div>
          )}
          <AsyncJobStrip />
          <Card
            data-slot="chat-composer"
            aria-hidden={hideComposer || undefined}
            className={cn(
              "relative w-full rounded-[22px] border border-subtle bg-card",
              fileDragging && "outline-2 outline-dashed outline-ring",
              hideComposer && "!hidden",
            )}
            style={{
              ...(hideComposer ? { display: "none" } : null),
              ["--ui-crdc-radius" as string]: "22px",
              ["--ui-crdc-shadow" as string]: "none",
              ["--ui-crdc-pad" as string]: "12px 14px",
            }}
            {...fileDropProps}
          >
            {/* Drop affordance — composer parity (2026-09-24): the floating
                pill centered over the input container, pointer-events-none
                so the drop always lands on the container. Frosted floating
                layer + subtle border; icon + plain-weight label. */}
            {fileDragging && (
              <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
                <div className="overlay-surface flex items-center gap-2.5 rounded-2xl px-5 py-3 border border-subtle">
                  <Upload className="size-4.5" />
                  <span className="text-base">{t("composer.dropHint")}</span>
                </div>
              </div>
            )}
            {inputBody}
          </Card>
      </div>
    </div>
      <ChatOutputViewer
        outputId={viewerOutputId}
        entries={chatOutputEntries}
        onOpenChange={(open) => { if (!open) closeOutputViewer() }}
        onMention={mentionViewerOutput}
      />
    </>
  )
}
