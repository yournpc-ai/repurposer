/** QuestionDock — the pending question's home, docked above the input.
 *
 * Thin adapter projecting Repurposer's pending ask_user payload (single
 * option/upload question, multi-item polymorphic brief group, or media credit approval)
 * onto AffectUI Clean's DecisionCard, Dropzone, and ApprovalCard components.
 */

import { useCallback, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import { ApprovalCard } from "@/components/ui/approval-card-clean"
import {
  DecisionCard,
  type Decision,
  type DecisionAnswer,
  type DecisionCardLabels,
  type DecisionKind,
  type DecisionOption,
} from "@/components/ui/decision-card-clean"
import { Dropzone, type DropzoneLabels, type UploadItem } from "@/components/ui/dropzone-clean"
import { Mic, Sparkles } from "@/components/ui/icons"
import { VoiceCloneRecorderCard, type ClonedVoiceResult } from "@/components/ui/voice-recorder-clean"
import { uploadProjectAsset } from "@/lib/uploadAsset"
import { VisualPreview } from "./video/VisualPreview"
import type {
  BriefAnswerItem,
  BriefQuestionItem,
  OptionAudioPreview,
  OptionLookPreview,
  UploadQuestionSpec,
  VisualPreviewBlock,
} from "./domainTypes"

/** One option on a structured question (mirrors the API's Option). */
export interface DockOption {
  id: string
  label: string
  /** Optional one-line reason rendered muted under the label. */
  description?: string
  /** Optional server-hydrated inline audio audition metadata (music or voice). */
  audio?: OptionAudioPreview | null
  /** Optional server-hydrated curated visual look preview metadata (look). */
  look?: OptionLookPreview | null
}

interface OptionDockProps {
  kind: "question"
  projectId?: string
  referenceImages?: VisualPreviewBlock[]
  mediaApproval?: boolean
  /** The question's human text (LLM-written user data, shown as-is). */
  question: string
  inputKind?: "choice" | "upload" | "music" | "voice" | "look"
  upload?: UploadQuestionSpec | null
  options: DockOption[]
  items?: BriefQuestionItem[]
  groupDigest?: string | null
  groupAnswers?: BriefAnswerItem[]
  onGroupAnswersChange?: (answers: BriefAnswerItem[]) => void
  onGroupSubmit?: (answers: BriefAnswerItem[]) => void
  /** At most one option id the agent recommends. */
  recommendedId?: string | null
  onAnswer: (optionId: string) => void
  onUploadAnswer?: (assetIds: string[], text?: string) => void
  answering: boolean
  /** Bail/skip channel — the × in header or Skip in footer. */
  onBail?: () => void
  /** Accessible label for the bail/skip button. */
  bailLabel?: string
  /** Freeform answer callback for single-question mode. */
  onFreeform?: (text: string) => void
  freeformDisabled?: boolean
  /** Notifies parent when the user folds/unfolds the dock. */
  onFoldedChange?: (folded: boolean) => void
}

const IMAGE_EXTS = [".jpg", ".jpeg", ".png", ".webp", ".heic", ".avif", ".gif"]
const VIDEO_EXTS = [".mp4", ".mov", ".webm", ".m4v"]
const AUDIO_EXTS = [".mp3", ".wav", ".m4a", ".aac", ".ogg"]

function decisionKindFor(inputKind?: "choice" | "upload" | "music" | "voice" | "look"): DecisionKind {
  if (inputKind === "upload" || inputKind === "music" || inputKind === "voice" || inputKind === "look") {
    return inputKind
  }
  return "decision"
}

function extensionsForAccept(accept?: UploadQuestionSpec["accept"]): string[] {
  if (accept === "video") return VIDEO_EXTS
  if (accept === "audio") return AUDIO_EXTS
  if (accept === "media") return [...IMAGE_EXTS, ...VIDEO_EXTS]
  return IMAGE_EXTS
}

function useDropzoneLabels(): Partial<DropzoneLabels> {
  const { t } = useTranslation()
  return useMemo(
    () => ({
      dropHere: t("questionDock.uploadDropHere"),
      browse: t("questionDock.uploadBrowse"),
      tapChoose: t("questionDock.uploadTapChoose"),
      releaseFiles: (count: number) => t("questionDock.uploadRelease", { count }),
      noFiles: t("questionDock.uploadNoFiles"),
      clear: t("questionDock.uploadClear"),
      uploadingSummary: (active: number, total: number) => t("questionDock.uploadUploading", { active, total }),
      uploadedSummary: (done: number, total: number, hasFailed: boolean) =>
        hasFailed ? t("questionDock.uploadPartial", { done, total }) : t("questionDock.uploadDone", { done }),
      tooMany: (max: number) => t("questionDock.uploadTooMany", { max }),
      tooLarge: (limit: string) => t("questionDock.uploadTooLarge", { limit }),
      unsupportedType: () => t("questionDock.uploadUnsupported"),
    }),
    [t],
  )
}

function UploadQuestionWidget({
  projectId,
  spec,
  assetByItemMap,
  initialItems,
  onItemsSnapshot,
  onUploadedChange,
}: {
  projectId?: string
  spec?: UploadQuestionSpec | null
  assetByItemMap?: Map<string, string>
  initialItems?: UploadItem[]
  onItemsSnapshot?: (items: UploadItem[]) => void
  onUploadedChange: (assetIds: string[], uploading: boolean) => void
}) {
  const labels = useDropzoneLabels()
  const localMapRef = useRef<Map<string, string>>(new Map())
  const map = assetByItemMap ?? localMapRef.current
  const accept = useMemo(() => extensionsForAccept(spec?.accept), [spec?.accept])

  const handleUpload = useCallback(
    async (file: File, onProgress: (p: number) => void, itemId: string) => {
      if (!projectId) throw new Error("Project unavailable for upload")
      const asset = await uploadProjectAsset(projectId, file, onProgress)
      map.set(itemId, asset.id)
    },
    [map, projectId],
  )

  const handleChange = useCallback(
    (items: UploadItem[]) => {
      onItemsSnapshot?.(items)
      const uploading = items.some((i) => i.status === "uploading")
      const ids: string[] = []
      for (const item of items) {
        if (item.status === "done") {
          const aid = map.get(item.id)
          if (aid) ids.push(aid)
        }
      }
      onUploadedChange(ids, uploading)
    },
    [map, onItemsSnapshot, onUploadedChange],
  )

  return (
    <Dropzone
      accept={accept}
      maxFiles={spec?.max_files ?? 12}
      maxSize={spec?.accept === "video" || spec?.accept === "media" ? 200 * 1024 * 1024 : 25 * 1024 * 1024}
      hint={spec?.hint || undefined}
      labels={labels}
      initialItems={initialItems}
      onUpload={projectId ? handleUpload : undefined}
      onChange={handleChange}
    />
  )
}

function useDecisionLabels(bailLabel?: string): Partial<DecisionCardLabels> {
  const { t } = useTranslation()
  return useMemo(
    () => ({
      needsYou: t("questionDock.needsYou"),
      later: t("questionDock.collapse"),
      show: t("questionDock.expand"),
      recommended: t("questionDock.recommended"),
      own: t("chat.choicePlaceholder"),
      send: t("questionDock.send"),
      previous: t("questionDock.previous"),
      next: t("questionDock.next"),
      submit: t("questionDock.submit"),
      skip: bailLabel ?? t("questionDock.skip"),
      dismiss: bailLabel ?? t("questionDock.bail"),
      waiting: (count: number) =>
        count === 1
          ? t("questionDock.waitingOne")
          : t("questionDock.waiting", { count }),
      of: (current: number, total: number) =>
        t("questionDock.page", { current, total }),
    }),
    [bailLabel, t],
  )
}

const RECORD_VOICE_OPTION_ID = "__record_own_voice__"
const RECORD_VOICE_OPTION_RE = /(录制|自己的声音|我的声音|本人声|原声克隆|record\b.*voice|my own voice|clone\b.*voice)/i

function isRecordVoicePlaceholder(option: DockOption): boolean {
  if (option.audio) return false
  return RECORD_VOICE_OPTION_RE.test(`${option.label} ${option.description ?? ""}`)
}

function buildVoiceOptionRows({
  options,
  recommendedId,
  allowAudio,
  allowLook,
  allowRecordVoice,
  recorderOpen,
  recordedVoice,
  isRecordedSelected,
  onToggleRecorder,
  onCancelRecorder,
  onVoiceSaved,
  t,
}: {
  options: DockOption[]
  recommendedId?: string | null
  allowAudio: boolean
  allowLook: boolean
  allowRecordVoice: boolean
  recorderOpen: boolean
  recordedVoice?: ClonedVoiceResult | null
  isRecordedSelected: boolean
  onToggleRecorder: () => void
  onCancelRecorder: () => void
  onVoiceSaved: (voice: ClonedVoiceResult) => void
  t: (key: string, opts?: Record<string, string>) => string
}): DecisionOption[] {
  const mapped: DecisionOption[] = options.map((option) => {
    const hydratedLook = allowLook ? (option.look ?? undefined) : undefined
    return {
      id: option.id,
      title: option.label,
      summary: option.description,
      recommended: recommendedId === option.id,
      audio: allowAudio ? (option.audio ?? undefined) : undefined,
      look: hydratedLook,
      icon: allowLook && !hydratedLook ? <Sparkles className="size-3.5 text-muted-foreground" /> : undefined,
    }
  })
  if (!allowRecordVoice) return mapped

  const recorderPanel = recorderOpen ? (
    <VoiceCloneRecorderCard
      compact
      onCancel={onCancelRecorder}
      onSaved={onVoiceSaved}
    />
  ) : undefined

  const existingIdx = options.findIndex(isRecordVoicePlaceholder)
  const existingOpt = existingIdx >= 0 ? options[existingIdx] : null
  const voiceRow: DecisionOption = {
    id: existingOpt?.id ?? RECORD_VOICE_OPTION_ID,
    title: recordedVoice
      ? t("voiceRecorder.recordedTitle", { name: recordedVoice.name })
      : (existingOpt?.label ?? t("voiceRecorder.optionTitle")),
    summary: recordedVoice
      ? t("voiceRecorder.recordedSummary")
      : (existingOpt?.description || t("voiceRecorder.optionSummary")),
    recommended: existingOpt ? recommendedId === existingOpt.id : false,
    icon: <Mic className="size-3.5 text-muted-foreground" />,
    selected: Boolean(recordedVoice && isRecordedSelected),
    audio:
      allowAudio && recordedVoice?.preview_url
        ? {
            kind: "voice",
            id: recordedVoice.id,
            url: recordedVoice.preview_url,
            title: recordedVoice.name,
          }
        : undefined,
    onSelect: onToggleRecorder,
    expandedContent: recorderPanel,
  }

  if (existingIdx >= 0) {
    mapped[existingIdx] = voiceRow
    return mapped
  }
  return [...mapped, voiceRow]
}

function OptionForm({
  projectId,
  question,
  inputKind,
  upload,
  mediaApproval,
  referenceImages,
  options,
  recommendedId,
  onAnswer,
  onUploadAnswer,
  answering,
  onBail,
  bailLabel,
  onFreeform,
  freeformDisabled,
  onFoldedChange,
}: OptionDockProps) {
  const { t } = useTranslation()
  const labels = useDecisionLabels(bailLabel)
  const [uploadedIds, setUploadedIds] = useState<string[]>([])
  const [isUploading, setIsUploading] = useState(false)
  const [recorderOpen, setRecorderOpen] = useState(false)
  const decisionKind = decisionKindFor(inputKind)
  const isUploadQuestion = decisionKind === "upload"
  const allowAudio = decisionKind === "music" || decisionKind === "voice"
  const allowLook = decisionKind === "look"
  const allowRecordVoice = decisionKind === "voice" && Boolean(onFreeform) && !freeformDisabled

  const handleUploadedChange = useCallback((ids: string[], uploading: boolean) => {
    setUploadedIds(ids)
    setIsUploading(uploading)
  }, [])

  const uploadWidget = useMemo(
    () =>
      isUploadQuestion ? (
        <UploadQuestionWidget projectId={projectId} spec={upload} onUploadedChange={handleUploadedChange} />
      ) : undefined,
    [handleUploadedChange, isUploadQuestion, projectId, upload],
  )

  const optionRows = useMemo(
    () =>
      buildVoiceOptionRows({
        options,
        recommendedId,
        allowAudio,
        allowLook,
        allowRecordVoice,
        recorderOpen,
        recordedVoice: null,
        isRecordedSelected: false,
        onToggleRecorder: () => setRecorderOpen((prev) => !prev),
        onCancelRecorder: () => setRecorderOpen(false),
        onVoiceSaved: (voice) => {
          setRecorderOpen(false)
          onFreeform?.(t("voiceRecorder.useRecordedInstruction", { name: voice.name, id: voice.id }))
        },
        t,
      }),
    [allowAudio, allowLook, allowRecordVoice, onFreeform, options, recommendedId, recorderOpen, t],
  )

  const decisions = useMemo<Decision[]>(
    () => [
      {
        id: "single-question",
        question,
        kind: decisionKind,
        content: uploadWidget,
        customReady: isUploadQuestion && uploadedIds.length > 0 && !isUploading,
        onCustomSubmit: isUploadQuestion
          ? (draftText: string) => {
              if (uploadedIds.length > 0 && !isUploading) {
                onUploadAnswer?.(uploadedIds, draftText || undefined)
              }
            }
          : undefined,
        allowOwn: Boolean(onFreeform) && !freeformDisabled,
        options: optionRows,
      },
    ],
    [
      decisionKind,
      freeformDisabled,
      isUploadQuestion,
      isUploading,
      onFreeform,
      onUploadAnswer,
      optionRows,
      question,
      uploadWidget,
      uploadedIds,
    ],
  )

  if (mediaApproval && !onFreeform) {
    return (
      <ApprovalCard
        title={question}
        status="pending"
        submitting={answering}
        approveLabel={options.find((option) => option.id === "approve")?.label}
        declineLabel={options.find((option) => option.id === "decline")?.label}
        onDecision={(allow) => onAnswer(allow ? "approve" : "decline")}
        onDismiss={onBail}
        dismissLabel={bailLabel ?? t("questionDock.bail")}
      />
    )
  }

  return (
    <div className={mediaApproval ? "whitespace-pre-line" : undefined}>
      {referenceImages?.map((block, index) => <VisualPreview key={index} block={block} />)}
      <DecisionCard
        decisions={decisions}
        mode="immediate"
        submitting={answering}
        onDismiss={onBail}
        onFoldedChange={onFoldedChange}
        labels={mediaApproval ? { ...labels, own: t("questionDock.reviseShots") } : labels}
        onDecide={(_id, answer) => {
          if (typeof answer === "object" && answer.option) {
            onAnswer(answer.option)
          } else if (typeof answer === "object" && answer.text && onFreeform && !freeformDisabled) {
            onFreeform(answer.text)
          }
        }}
      />
    </div>
  )
}

function QuestionGroupForm(props: OptionDockProps) {
  const { t } = useTranslation()
  const items = props.items ?? []
  const answers = props.groupAnswers ?? []
  const labels = useDecisionLabels(props.bailLabel)
  const [uploadingSlots, setUploadingSlots] = useState<Record<string, boolean>>({})
  const [openRecorderSlot, setOpenRecorderSlot] = useState<string | null>(null)
  const [recordedVoices, setRecordedVoices] = useState<Record<string, { voice: ClonedVoiceResult; instruction: string }>>({})
  const answersRef = useRef(answers)
  answersRef.current = answers
  const slotAssetMapsRef = useRef<Record<string, Map<string, string>>>({})
  const slotItemsRef = useRef<Record<string, UploadItem[]>>({})

  const getSlotAssetMap = (slot: string) => {
    if (!slotAssetMapsRef.current[slot]) {
      slotAssetMapsRef.current[slot] = new Map()
    }
    return slotAssetMapsRef.current[slot]
  }

  const handleSlotUploadChange = useCallback(
    (slot: string, assetIds: string[], uploading: boolean) => {
      setUploadingSlots((prev) => (prev[slot] === uploading ? prev : { ...prev, [slot]: uploading }))
      const current = answersRef.current
      const existing = current.find((entry) => entry.slot === slot)
      const next = current.filter((entry) => entry.slot !== slot)
      if (assetIds.length > 0) {
        next.push({ slot, kind: "upload", asset_ids: assetIds })
        props.onGroupAnswersChange?.(next)
      } else if (existing?.kind === "upload") {
        props.onGroupAnswersChange?.(next)
      }
    },
    [props.onGroupAnswersChange],
  )

  const decisions = useMemo<Decision[]>(
    () =>
      items.map((item) => {
        const kind = decisionKindFor(item.input_kind)
        const isUpload = kind === "upload"
        const allowAudio = kind === "music" || kind === "voice"
        const allowLook = kind === "look"
        const allowRecordVoice = kind === "voice" && item.allow_freeform !== false && !props.freeformDisabled
        const recordedEntry = recordedVoices[item.slot]
        const currentSlotAnswer = answers.find((entry) => entry.slot === item.slot)
        const isRecordedSelected = Boolean(
          recordedEntry &&
            currentSlotAnswer?.kind === "freeform" &&
            currentSlotAnswer.text === recordedEntry.instruction,
        )
        const optionRows = buildVoiceOptionRows({
          options: item.options ?? [],
          recommendedId: item.recommended_id,
          allowAudio,
          allowLook,
          allowRecordVoice,
          recorderOpen: openRecorderSlot === item.slot,
          recordedVoice: recordedEntry?.voice ?? null,
          isRecordedSelected,
          onToggleRecorder: () => {
            if (recordedEntry && !isRecordedSelected && openRecorderSlot !== item.slot) {
              const next = [
                ...answersRef.current.filter((entry) => entry.slot !== item.slot),
                { slot: item.slot, kind: "freeform" as const, text: recordedEntry.instruction },
              ]
              props.onGroupAnswersChange?.(next)
              return
            }
            setOpenRecorderSlot((prev) => (prev === item.slot ? null : item.slot))
          },
          onCancelRecorder: () => setOpenRecorderSlot((prev) => (prev === item.slot ? null : prev)),
          onVoiceSaved: (voice) => {
            const instruction = t("voiceRecorder.useRecordedInstruction", {
              name: voice.name,
              id: voice.id,
            })
            setRecordedVoices((prev) => ({ ...prev, [item.slot]: { voice, instruction } }))
            setOpenRecorderSlot((prev) => (prev === item.slot ? null : prev))
            const next = [
              ...answersRef.current.filter((entry) => entry.slot !== item.slot),
              { slot: item.slot, kind: "freeform" as const, text: instruction },
            ]
            props.onGroupAnswersChange?.(next)
          },
          t,
        })
        return {
          id: item.slot,
          task: props.question || undefined,
          question: item.question,
          kind,
          content: isUpload ? (
            <UploadQuestionWidget
              key={`upload-${item.slot}`}
              projectId={props.projectId}
              spec={item.upload}
              assetByItemMap={getSlotAssetMap(item.slot)}
              initialItems={slotItemsRef.current[item.slot]}
              onItemsSnapshot={(nextItems) => {
                slotItemsRef.current[item.slot] = nextItems
              }}
              onUploadedChange={(ids, uploading) => handleSlotUploadChange(item.slot, ids, uploading)}
            />
          ) : undefined,
          allowOwn: item.allow_freeform !== false && !props.freeformDisabled,
          options: optionRows,
        }
      }),
    [
      answers,
      handleSlotUploadChange,
      items,
      openRecorderSlot,
      props.freeformDisabled,
      props.onGroupAnswersChange,
      props.projectId,
      props.question,
      recordedVoices,
      t,
    ],
  )

  const answerMap = useMemo<Record<string, DecisionAnswer | undefined>>(() => {
    const map: Record<string, DecisionAnswer | undefined> = {}
    for (const item of answers) {
      if (item.kind === "option" && item.option_id) {
        map[item.slot] = { option: item.option_id }
      } else if (item.kind === "upload" && item.asset_ids?.length) {
        map[item.slot] = { asset_ids: item.asset_ids }
      } else if (item.kind === "freeform" && item.text) {
        map[item.slot] = { text: item.text }
      }
    }
    return map
  }, [answers])

  const anyUploading = Object.values(uploadingSlots).some(Boolean)
  const answered = (slot: string) => {
    const candidate = answers.find((entry) => entry.slot === slot)
    if (candidate?.kind === "option") return !!candidate.option_id
    if (candidate?.kind === "upload") return (candidate.asset_ids?.length ?? 0) > 0
    return !!(candidate?.text ?? "").trim()
  }
  const canSubmit = !anyUploading && items.every((item) => item.required === false || answered(item.slot))

  const handleSelect = (slot: string, answer: DecisionAnswer | null) => {
    setOpenRecorderSlot((prev) => (prev === slot ? null : prev))
    const next = answers.filter((entry) => entry.slot !== slot)
    if (answer && typeof answer === "object") {
      if (answer.option) {
        next.push({ slot, kind: "option", option_id: answer.option })
      } else if (answer.asset_ids?.length) {
        next.push({ slot, kind: "upload", asset_ids: answer.asset_ids })
      } else if (answer.text) {
        next.push({ slot, kind: "freeform", text: answer.text })
      }
    }
    props.onGroupAnswersChange?.(next)
  }

  return (
    <DecisionCard
      decisions={decisions}
      mode="batch"
      resetKey={props.groupDigest}
      answers={answerMap}
      onSelect={handleSelect}
      onSubmitAll={() => {
        if (canSubmit && !props.answering) props.onGroupSubmit?.(answers)
      }}
      canSubmit={canSubmit}
      submitting={props.answering}
      onDismiss={props.onBail}
      onFoldedChange={props.onFoldedChange}
      labels={labels}
    />
  )
}

export function QuestionDock(props: OptionDockProps) {
  return props.items?.length ? <QuestionGroupForm {...props} /> : <OptionForm {...props} />
}
