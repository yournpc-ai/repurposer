import { useEffect, useRef } from "react"
import { useOptionalWorkbench } from "@/components/workbench/WorkbenchContext"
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
import { StyleFrames } from "./video/StyleFrames"
import { DirectorScriptCard } from "./video/DirectorScriptCard"
import { StoryboardCard } from "./video/StoryboardCard"
import { VisualPreview } from "./video/VisualPreview"
import { MessageActionBar } from "./rows/MessageActionBar"
import { FailureCheckpointCard } from "./rows/MetaRow"
import { UndoMessageButton, UserBubble } from "./rows/UserMessage"
import { AssistantText } from "./rows/AssistantText"
import { useTypewriter } from "./useTypewriter"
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

/** Public playback renders a scripted turn without submitting feedback or exposing account actions. */
type TurnPreview = { paused: boolean }

function FinalReply({
  preview,
  turn,
  hydrated,
  restored,
  onRetry,
  onFeedbackChange,
  onDrained,
}: {
  turn: Turn
  preview?: TurnPreview
  hydrated: boolean
  restored?: boolean
  onRetry?: () => void
  onFeedbackChange?: (messageId: string, next: MessageFeedbackSummary | null) => void
  onDrained?: (turnId: string) => void
}) {
  const { t } = useTranslation()
  const reply = turn.final_reply!
  const stopped = reply.role === "stopped"
  const stopText = stopped ? t("chat.turnStopped") : ""
  const showActions = reply.role === "framing"
    ? !!reply.message_id && !!reply.text.trim() && (turn.status === "awaiting_user_reply" || turn.status === "completed")
    : (reply.role === "final" && turn.status === "completed") || (stopped && !!reply.message_id)
  const { shown, drained } = useTypewriter(reply.text, {
    restored,
    immediate: hydrated || stopped || reply.role === "error",
    paused: preview?.paused,
    streaming: reply.streaming,
  })
  useEffect(() => {
    if (drained && !reply.streaming) onDrained?.(turn.turn_id)
  }, [drained, reply.streaming, onDrained, turn.turn_id])
  if (reply.credit_topup) return (
    <>
      {reply.text.includes("#workbench:version/") && <AssistantText text={reply.text} hydrated />}
      <CreditTopup shortfall={reply.credit_topup} />
    </>
  )
  if (reply.role === "error")
    return <FailureCheckpointCard text={reply.text} checkpoint={reply.error_checkpoint} onRetry={onRetry} />
  return (
    <div className="min-w-0" data-reply-id={reply.message_id} data-visible-chars={Array.from(shown).length}>
      <AssistantText
        text={shown}
        hydrated={hydrated}
        streaming={!!reply.streaming || !drained}
      />
      {!preview && reply.role === "final" && turn.delivery?.blocks.map(({ message_id, block }) =>
        block.kind === "director_script" && message_id === reply.message_id
          ? (
            <div key={block.id}>
              {drained && block.unresolved && (
                <aside className="my-3 border-s-2 border-border ps-3 text-sm leading-relaxed [overflow-wrap:anywhere]"
                  data-slot="proposal-questions">
                  <p className="font-medium">{t("chat.proposalQuestions")}</p>
                  {block.unresolved.map((question, i) => <p key={i}>{question}</p>)}
                </aside>
              )}
              {drained && <StyleFrames frames={block.frames} surface="chat" />}
            </div>
          )
          : null,
      )}
      {stopped && <AssistantText text={stopText} hydrated />}
      {showActions && !reply.streaming && drained && (
        <MessageActionBar
          className={preview ? "transform-none! mt-2! mb-0! gap-1" : "transform-none!"}
          localOnly={!!preview}
          messageId={reply.message_id}
          text={stopped ? [reply.text, stopText].filter(Boolean).join("\n\n") : reply.text}
          createdAt={reply.created_at}
          feedback={reply.feedback}
          onFeedbackChange={onFeedbackChange}
        />
      )}
    </div>
  )
}

export function TurnView({
  preview,
  turn,
  hydrated,
  restored,
  isLatestTurn = false,
  onOpen,
  onSelect,
  onUndo,
  onRetry,
  onFeedbackChange,
  onReplyDrained,
}: {
  turn: Turn
  preview?: TurnPreview
  hydrated: boolean
  restored?: Turn
  isLatestTurn?: boolean
  onOpen: (id: string) => void
  onSelect: (message: string) => void
  onUndo?: () => void
  onRetry?: () => void
  onFeedbackChange?: (messageId: string, next: MessageFeedbackSummary | null) => void
  onReplyDrained?: (turnId: string) => void
}) {
  const { user, work, delivery } = turn
  const workbench = useOptionalWorkbench()
  const opened = useRef(false)
  const playback = turn.final_reply?.playback
  useEffect(() => {
    if (!playback || !workbench?.workbench || opened.current || hydrated || restored || preview ||
        !isLatestTurn || turn.status !== "completed" || turn.final_reply?.streaming) return
    if (window.matchMedia?.("(max-width: 767px)").matches) return
    const { id, title, kind } = playback
    const data = workbench.workbench
    // Wait for the normal turn-end refresh. Never substitute another cut or open history.
    const available = kind === "version"
      ? data.compositions.some(c => c.current_version_id === id || c.versions.some(v => v.version_id === id))
      : data.outputs.some(output => output.id === id)
    if (!available) return
    opened.current = true
    workbench.openWorkbench(kind === "version"
      ? { tab: "player", versionId: id, title }
      : { tab: "player", outputId: id, title })
  }, [playback, workbench, hydrated, restored, preview, isLatestTurn, turn.status, turn.final_reply?.streaming])

  const directorScripts = (delivery?.blocks ?? []).filter(
    (entry): entry is { message_id: string; block: Extract<typeof entry.block, { kind: "director_script" }> } =>
      entry.block.kind === "director_script",
  )
  return (
    <article
      data-turn-minimap-id={turn.turn_id}
      data-turn-status={turn.status}
      className={preview ? "flex min-w-0 flex-col gap-2 md:gap-1.5" : "flex min-w-0 flex-col gap-3"}
    >
      {user.qa?.length ? (
        <div className="group/answer">
          <AnsweredQuestion
            question={user.qa[0].question}
            answer={user.qa[0].answer}
            items={user.qa}
            hydrated={hydrated}
          />
          {!preview && (
            <div className="flex justify-end opacity-0 transition-opacity pointer-coarse:opacity-100 group-hover/answer:opacity-100 focus-within:opacity-100">
              <UndoMessageButton onUndo={onUndo} />
            </div>
          )}
        </div>
      ) : (
        <UserBubble
          text={user.text ?? ""}
          onUndo={onUndo}
          showActions={!preview}
          createdAt={preview ? undefined : new Date(user.at).toISOString()}
          assets={messageAssetsFromAttachments(user.assets ?? [])}
          skill={user.skill && skillOptionForReference(user.skill)}
        />
      )}
      {work && <WorkFold work={work} status={turn.status} hydrated={hydrated} restored={restored?.work} paused={preview?.paused} />}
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
          preview={preview}
          turn={turn}
          hydrated={hydrated}
          restored={!!restored?.final_reply && restored.final_reply.message_id === turn.final_reply.message_id}
          onRetry={onRetry}
          onFeedbackChange={onFeedbackChange}
          onDrained={onReplyDrained}
        />
      )}
      {directorScripts.map(({ message_id, block }, index) => (
        <DirectorScriptCard
          key={`${message_id}-script-${block.id}-${index}`}
          block={block}
          hydrated={hydrated || !!playback}
          canApprove={isLatestTurn && turn.status === "completed"}
          onApprove={onSelect}
        />
      ))}
    </article>
  )
}
