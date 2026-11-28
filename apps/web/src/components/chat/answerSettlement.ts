/** Answer-stream envelope settlement (ADR-093 §1 信封对账补全): the answer
 * SSE path's terminal-frame seam, extracted as PURE functions so the branch
 * matrix is testable (timeline/history.ts 同款先例 — ChatDock imports them
 * back, one source).
 *
 * 对账完整律: the envelope always wins = identity stamping (runId /
 * streaming reset / at re-anchor) + CONTENT TRUTH REPLACEMENT (the
 * envelope's prose replaces the preview's typed text) — both halves, one
 * discipline across every SSE settle path (sendChat's finalizePreview is
 * the parity reference). 同一不变量: the prose the typewriter paces toward
 * IS the prose the splice stamps — the preview never settles on a
 * divergent text (a stale typed text replaying against the archive is the
 * live-only double-paragraph bug class). */

import type { OverlayMessage, QuestionMessage } from "./timeline/types"
import { deliveryOutputRefs, messageReceiptFacts, parseStepsPlan } from "./timeline/history"
import { releaseSettledCandidateRows } from "@/lib/chatStreamFrames"

/** 信封散文真值: the follow-up row's prose truth, RAW (the DB's verbatim
 * content — trim only judges emptiness and the bare-question comparison,
 * never enters the replacement value, so the live bubble and the archive
 * replay stay byte-identical). An unsettled question row's prose is its
 * echo (content when it differs from the bare question — questionEcho's
 * semantics); a plain row's prose is its content. "" = the envelope
 * carries no prose (a code-composed bare-question row — the pill's title
 * already says it). */
export function answerEnvelopeProse(followUp: QuestionMessage): string {
  const raw = followUp.content ?? ""
  if (raw.trim() === "") return ""
  if (followUp.question && !followUp.answer) {
    const bare = (followUp.question.question ?? "").trim()
    if (raw.trim() === bare) return ""
  }
  return raw
}

/** 打字机律最后闸门 (answer 线 — sendChat's paceSettledProse /
 * paceUnstreamedTail twin): given the envelope's prose truth and what the
 * preview bubble already shows, what must still ride the typewriter BEFORE
 * the splice — the full text on a zero-delta turn, the unseen tail when
 * the envelope extends the streamed prefix (打字机律·工具线重述), nothing
 * otherwise (same-value happy path; a non-prefix flip is REPLACED speech
 * whose reconciliation is the splice itself, never a pace). */
export function planEnvelopePacing(opts: {
  envelopeProse: string
  previewStreamed: boolean
  previewText: string
}): { paceText: string } | null {
  const { envelopeProse, previewStreamed, previewText } = opts
  if (!envelopeProse) return null
  if (!previewStreamed) return { paceText: envelopeProse }
  if (
    previewText &&
    envelopeProse.length > previewText.length &&
    envelopeProse.startsWith(previewText)
  ) {
    return { paceText: envelopeProse.slice(previewText.length) }
  }
  return null
}

/** Apply the final speech to its existing preview row. The decision receipt already lives on the tool row. */
export function spliceAnswerEnvelope(
  prev: OverlayMessage[],
  args: {
    previewId: string
    followUp: QuestionMessage | null
    pendingCandidates?: readonly OverlayMessage[]
  },
): OverlayMessage[] {
  const { previewId, followUp } = args
  const prose = followUp ? answerEnvelopeProse(followUp) : ""
  const followUpSteps = followUp ? parseStepsPlan(followUp.steps, followUp.intent) : undefined
  const spliced = prev.flatMap((m) => {
    if (m.id === previewId)
      return [
        {
          ...m,
          // 内容真值替换 — the parity half this seam used to miss: same-value
          // in the happy path (zero visual change); on a flip the envelope
          // wins (that IS the reconciliation). Empty prose keeps the typed
          // text (a prose-less follow-up stamps identity only).
          content: prose || m.content,
          turnId: followUp?.turn_id ?? m.turnId,
          ...(followUp
            ? { ...messageReceiptFacts(followUp.intent), serverMessageId: followUp.id, blocks: followUp.blocks?.length ? followUp.blocks : undefined, outputRefs: deliveryOutputRefs(followUp.intent) }
            : {}),
          ...(followUpSteps ? { steps: followUpSteps } : {}),
          ...(followUp?.seq != null ? { seq: followUp.seq } : {}),
          // Re-anchor on the server row's created_at — the preview's client
          // clock was only a stand-in (finalizePreview parity).
          at: followUp?.created_at ?? m.at,
          streaming: false,
          proseDrainedAtMs: m.proseDrainedAtMs ?? Date.now(),
        },
      ]
    return [m]
  })
  return followUp
    ? releaseSettledCandidateRows(spliced, args.pendingCandidates ?? [], previewId)
    : spliced
}
