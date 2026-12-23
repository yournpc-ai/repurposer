import type { ChatAttachment, Output } from "@/lib/types"
import type { MessageFeedbackSummary, StepPlanItem } from "@/lib/workbench"
import type { SkillReference } from "@/lib/skills"
import type { CandidateSurface, FailureCheckpoint, MessageBlock, QuestionPayload } from "../domainTypes"

export type ActionRun = {
  kind: "action_run"
  id: string
  status: "running" | "thinking" | "done" | "failed" | "stopped"
  active_label?: string
  summary: string
  elapsed_ms: number
  started_at_ms: number
  calls: {
    id: string
    label: string
    key?: string
    status: string
    detail?: unknown
    receipt?: unknown
    duration_ms?: number
    error?: string
  }[]
}
export type WorkItem =
  | ActionRun
  | { kind: "note"; id: string; text: string }
  | {
      kind: "inline_ask"
      id: string
      question: string
      answer_summary?: string
      status: "awaiting_user" | "answered" | "skipped"
    }

export interface TurnAutomationMeta {
  run_id: string
  task_id?: string
  task_name?: string
  platform?: "youtube" | "x" | "web"
  needs_login_platform?: "youtube" | "x"
}

export interface Turn {
  turn_id: string
  run_id: string
  seq: number
  status: "working" | "streaming_final" | "completed" | "stopped" | "awaiting_user_reply" | "failed"
  automation_meta?: TurnAutomationMeta
  user: {
    text?: string
    assets?: ChatAttachment[]
    skill?: SkillReference
    at: number
    qa?: { question: string; answer: string; muted?: boolean }[]
  }
  work?: {
    collapsed: boolean
    started_at_ms?: number
    elapsed_ms: number
    live_label?: string | null
    steps?: StepPlanItem[]
    items: WorkItem[]
  }
  delivery?: {
    outputs: Output[]
    candidates: CandidateSurface[]
    blocks: { message_id: string; block: MessageBlock }[]
  }
  final_reply?: {
    role: "final" | "framing" | "stopped" | "error"
    message_id?: string
    text: string
    streaming?: boolean
    playback?: { kind: "version" | "output"; id: string; title: string }
    feedback?: MessageFeedbackSummary
    created_at?: string
    credit_topup?: { balance: number; required: number }
    error_checkpoint?: FailureCheckpoint
  }
  active_dock?: { id: string; approval: boolean; inline: boolean; question: QuestionPayload } | null
}

type Work = NonNullable<Turn["work"]>
type Reply = NonNullable<Turn["final_reply"]>
export type Frame = {
  turn_id: string
  seq: number
  conversation_id?: string
  turn?: Turn
  item?: WorkItem
  work_meta?: Partial<Omit<Work, "items">>
  work_item_ids?: string[]
  reply_delta?: { offset: number; text: string; meta: Omit<Reply, "text"> } | null
} & Partial<Pick<Turn, "status" | "delivery" | "active_dock">>

export type ThreadAction =
  | { type: "history"; turns: Turn[] }
  | { type: "optimistic"; turn: Turn }
  | { type: "drop_optimistic"; id: string }
  | { type: "frame"; frame: Frame }
  | { type: "stop"; id: string; text: string; at: number }
  | { type: "feedback"; messageId: string; feedback: MessageFeedbackSummary | null }
export function threadReducer(turns: Turn[], action: ThreadAction): Turn[] {
  if (action.type === "history") return action.turns
  if (action.type === "optimistic") {
    return turns.some((t) => t.turn_id === action.turn.turn_id) ? turns : [...turns, action.turn]
  }
  if (action.type === "drop_optimistic") {
    return turns.filter((t) => t.turn_id !== action.id)
  }
  if (action.type === "feedback") {
    return turns.map((turn) =>
      turn.final_reply?.message_id === action.messageId
        ? {
            ...turn,
            final_reply: {
              ...turn.final_reply,
              feedback: action.feedback ?? undefined,
            },
          }
        : turn,
    )
  }
  if (action.type === "stop") {
    return turns.map(
      (turn): Turn =>
        turn.turn_id !== action.id
          ? turn
          : {
              ...turn,
              status: "stopped",
              active_dock: null,
              final_reply: { role: "stopped", text: action.text, streaming: false },
              work: turn.work && {
                ...turn.work,
                collapsed: true,
                elapsed_ms: turn.status === "working" && turn.work.started_at_ms != null
                  ? Math.max(turn.work.elapsed_ms, action.at - turn.work.started_at_ms)
                  : turn.work.elapsed_ms,
                steps: turn.work.steps?.map((s) => (s.status === "in_progress" ? { ...s, status: "stopped" } : s)),
                items: turn.work.items.map((i) =>
                  i.kind === "action_run" && ["running", "thinking"].includes(i.status)
                    ? { ...i, status: "stopped" }
                    : i,
                ),
              },
            },
    )
  }
  const {
    turn,
    turn_id,
    seq,
    item,
    work_meta,
    work_item_ids,
    reply_delta,
    conversation_id: _conversation,
    ...patch
  } = action.frame
  const index = turns.findIndex((t) => t.turn_id === turn_id)
  if (index < 0) {
    if (!turn) return turns
    const optIdx = turns.findIndex((t) => t.turn_id.startsWith("optimistic:"))
    if (optIdx >= 0) {
      return turns.map((t, i) => (i === optIdx ? turn : t))
    }
    return [...turns, turn]
  }
  const previous = turns[index]
  if (seq < previous.seq) return turns
  if (seq === previous.seq) {
    // Work, delivery and prose can legitimately share one revision. Only
    // discard a stale replay of an already committed prefix or terminal state.
    const status = turn?.status ?? patch.status
    if (["completed", "failed", "stopped"].includes(previous.status)
      && (status === "working" || status === "streaming_final")) return turns
    const reply = previous.final_reply
    const repeated = turn?.final_reply ?? reply_delta?.meta
    if (reply && repeated?.streaming && reply.message_id === repeated.message_id) {
      const prior = Array.from(reply.text)
      const offset = reply_delta?.offset ?? 0
      const chunk = reply_delta?.text ?? turn?.final_reply?.text
      if (chunk != null && prior.length > offset + Array.from(chunk).length
        && prior.slice(offset).join("").startsWith(chunk)) return turns
    }
  }
  const next: Turn = turn ?? { ...previous, ...patch, seq }
  if (work_meta || Array.isArray(work_item_ids)) {
    let items = previous.work?.items ?? []
    if (item)
      items = items.some((i) => i.id === item.id)
        ? items.map((i) => (i.id === item.id ? item : i))
        : [...items, item]
    if (Array.isArray(work_item_ids)) {
      const allowed = new Set(work_item_ids)
      items = items.filter((i) => allowed.has(i.id))
    }
    if (item?.kind === "note" && previous.final_reply?.streaming && previous.final_reply.message_id === item.id) {
      delete next.final_reply
    }
    next.work = { collapsed: false, elapsed_ms: 0, ...previous.work, ...(work_meta ?? {}), items }
  }
  if (reply_delta === null) delete next.final_reply
  else if (reply_delta) {
    const chars = Array.from(previous.final_reply?.text ?? "")
    if (reply_delta.offset < 0 || reply_delta.offset > chars.length) return turns
    const prefix = chars.slice(0, reply_delta.offset).join("")
    next.final_reply = { ...reply_delta.meta, text: prefix + reply_delta.text }
  }
  return turns.map((t, i) => (i === index ? next : t))
}
