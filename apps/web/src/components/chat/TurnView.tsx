import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { useSettingsDialog } from "@/components/settings/settings-dialog-context"
import type { CreditTopupRequest } from "@/lib/credits"
import type { MessageFeedbackSummary } from "@/lib/workbench"
import { Button } from "@/components/ui/button-clean"
import { messageAssetsFromAttachments } from "@/lib/chatAttachments"
import { skillOptionForReference } from "@/lib/skills"
import { AnsweredQuestion } from "./AnsweredQuestion"
import { AnchorCards } from "./AnchorCards"
import { CandidateSurfaceCard } from "./CandidateSurface"
import { AudioPlaybackSurface } from "./video/AudioPlaybackSurface"
import { DirectorScriptCard } from "./video/DirectorScriptCard"
import { StoryboardCard } from "./video/StoryboardCard"
import { VisualPreview } from "./video/VisualPreview"
import { MessageActionBar } from "./rows/MessageActionBar"
import { FailureCheckpointCard } from "./rows/MetaRow"
import { UserBubble } from "./rows/UserMessage"
import { AssistantText } from "./rows/AssistantText"
import { WorkFold } from "./WorkFold"
import type { Turn } from "./store/threadReducer"

function CreditTopup({ shortfall }: { shortfall: CreditTopupRequest }) {
  const { openCreditTopup } = useSettingsDialog()
  const { t } = useTranslation()
  return (
    <div>
      <p>{t("credits.insufficient", shortfall)}</p>
      <Button size="sm" onClick={() => openCreditTopup(shortfall)}>
        {t("credits.buyTitle")}
      </Button>
    </div>
  )
}

function FinalReply({
  turn,
  hydrated,
  onRetry,
  onFeedbackChange,
  onDrained,
}: {
  turn: Turn
  hydrated: boolean
  onRetry?: () => void
  onFeedbackChange?: (messageId: string, next: MessageFeedbackSummary | null) => void
  onDrained?: (turnId: string) => void
}) {
  const { t } = useTranslation()
  const reply = turn.final_reply!
  const characters = Array.from(reply.text)
  const total = characters.length
  const hasWorkDetails = !!(turn.work && (turn.work.items.length > 0 || (turn.work.steps?.length ?? 0) > 0))
  const [bulkStreaming, setBulkStreaming] = useState(
    () => !hydrated && !hasWorkDetails && !!reply.streaming && total > 36,
  )
  const [length, setLength] = useState(() => {
    const startImmediate =
      hydrated ||
      reply.role === "stopped" ||
      reply.role === "error" ||
      (!!reply.streaming && !hasWorkDetails && total <= 36)
    return startImmediate ? total : 0
  })
  if (!hydrated && !hasWorkDetails && reply.streaming && !bulkStreaming && total - length > 36) {
    setBulkStreaming(true)
  }
  const immediate =
    hydrated ||
    (!!reply.streaming && !hasWorkDetails && !bulkStreaming) ||
    reply.role === "stopped" ||
    reply.role === "error"
  const drained = immediate || length >= total
  useEffect(() => {
    if (immediate) {
      setLength(total)
      return
    }
    if (drained) return
    const timer = setInterval(
      () => setLength((n) => Math.min(total, n + Math.max(2, Math.ceil((total - n) / 10)))),
      24,
    )
    return () => clearInterval(timer)
  }, [drained, total, immediate])
  useEffect(() => {
    if (drained && !reply.streaming) onDrained?.(turn.turn_id)
  }, [drained, reply.streaming, onDrained, turn.turn_id])
  const painted = drained ? reply.text : characters.slice(0, length).join("")
  // Streamdown can synthesize a blocked link while the typewriter is inside
  // a target. Show the label until its complete workbench address is visible.
  const pending = (reply.streaming || !drained) && /\[([^\]\n]+)\]\(([^)\s]*)$/.exec(painted)
  let shown = painted
  if (pending && ("#workbench:".startsWith(pending[2]) || pending[2].startsWith("#workbench:"))) {
    shown = painted.slice(0, pending.index + pending[1].length + 2)
  }
  if (reply.credit_topup) return <CreditTopup shortfall={reply.credit_topup} />
  if (reply.role === "error")
    return <FailureCheckpointCard text={reply.text} checkpoint={reply.error_checkpoint} onRetry={onRetry} />
  return (
    <div className="min-w-0" data-reply-id={reply.message_id} data-visible-chars={Array.from(shown).length}>
      <AssistantText
        text={shown}
        hydrated={hydrated}
        streaming={!!reply.streaming || !drained}
      />
      {reply.role === "stopped" && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          {t("chat.turnStopped")}
          {onRetry && (
            <Button variant="ghost" size="sm" onClick={onRetry}>
              {t("common.retry")}
            </Button>
          )}
        </div>
      )}
      {reply.role === "final" && turn.status === "completed" && !reply.streaming && drained && (
        <MessageActionBar
          className="transform-none!"
          messageId={reply.message_id}
          text={reply.text}
          createdAt={reply.created_at}
          feedback={reply.feedback}
          onFeedbackChange={onFeedbackChange}
        />
      )}
    </div>
  )
}

export function TurnView({
  turn,
  hydrated,
  isLatestTurn = false,
  onOpen,
  onSelect,
  onRetry,
  onFeedbackChange,
  onReplyDrained,
}: {
  turn: Turn
  hydrated: boolean
  isLatestTurn?: boolean
  onOpen: (id: string) => void
  onSelect: (message: string) => void
  onRetry?: () => void
  onFeedbackChange?: (messageId: string, next: MessageFeedbackSummary | null) => void
  onReplyDrained?: (turnId: string) => void
}) {
  const { user, work, delivery } = turn
  const directorScripts = (delivery?.blocks ?? []).filter(
    (entry): entry is { message_id: string; block: Extract<typeof entry.block, { kind: "director_script" }> } =>
      entry.block.kind === "director_script",
  )
  return (
    <article
      data-turn-minimap-id={turn.turn_id}
      data-turn-status={turn.status}
      className="flex min-w-0 flex-col gap-3"
    >
      {user.qa?.length ? (
        <AnsweredQuestion
          question={user.qa[0].question}
          answer={user.qa[0].answer}
          items={user.qa}
          hydrated={hydrated}
        />
      ) : (
        <UserBubble
          text={user.text ?? ""}
          createdAt={new Date(user.at).toISOString()}
          assets={messageAssetsFromAttachments(user.assets ?? [])}
          skill={user.skill && skillOptionForReference(user.skill)}
        />
      )}
      {work && <WorkFold work={work} status={turn.status} hydrated={hydrated} />}
      {delivery && (
        <>
          <AnchorCards outputs={delivery.outputs} onOpen={onOpen} />
          {delivery.blocks.map(({ message_id, block }, index) => {
            const key = `${message_id}-${index}`
            if (block.kind === "director_script") return null
            if (block.kind === "video_storyboard")
              return (
                <StoryboardCard
                  key={key}
                  block={block}
                  messageId={message_id}
                  prosePresented={!!turn.final_reply?.text}
                  allowPresentationAck={!hydrated}
                />
              )
            if (block.kind === "audio_playback") return <AudioPlaybackSurface key={key} block={block} />
            if (block.kind === "system_notice") return <p key={key}>{block.text}</p>
            return <VisualPreview key={key} block={block} />
          })}
          {delivery.candidates.map((surface) => (
            <CandidateSurfaceCard
              key={surface.candidateSetId}
              surface={surface}
              hydrated={hydrated}
              onSelectCandidate={onSelect}
              selectionDisabled={turn.status !== "completed"}
            />
          ))}
        </>
      )}
      {turn.final_reply && (
        <FinalReply
          turn={turn}
          hydrated={hydrated}
          onRetry={onRetry}
          onFeedbackChange={onFeedbackChange}
          onDrained={onReplyDrained}
        />
      )}
      {directorScripts.map(({ message_id, block }, index) => (
        <DirectorScriptCard
          key={`${message_id}-script-${block.id}-${index}`}
          block={block}
          hydrated={hydrated}
          canApprove={isLatestTurn && turn.status === "completed"}
          onApprove={onSelect}
        />
      ))}
    </article>
  )
}
