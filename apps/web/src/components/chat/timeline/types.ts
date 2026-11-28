import type { VideoSpec } from "@repurposer/video-spec"
import type { Output } from "@/lib/types"
import type { CreditTopupRequest } from "@/lib/credits"
import type { SkillReference } from "@/lib/skills"
import type {
  CompactSummary,
  MessageFeedbackSummary,
  StepPlanItem,
  StepPlanStatus,
} from "@/lib/workbench"

export type {
  CompactSummary,
  MessageFeedbackSummary,
  StepPlanItem,
  StepPlanStatus,
}

/** Shared Chat timeline vocabulary. Pure types only: no React, transport, or
 * layout dependency. Persisted array order and `birthKey ?? id` remain the
 * identity laws for every projection consuming these rows. */

/** One user-safe activity frame (ADR-087 §3 Phase 2 — the append-oriented
 * Activity Stream). Status flips arrive as NEW frames carrying the same
 * `activity_id` (append-only wire; the client keeps an ordered map keyed by
 * id). `kind` is a user-semantic category — never a tool name; `key` is the
 * i18n copy identity for THAT status (active = progressive form, completed =
 * past-tense form, failed/cancelled = the active form, the ✗ says the rest).
 * The field set is the contract's whitelist — no params, raw results, or
 * reasoning; accepted typed work receipts are the sole exception. */
export type ActivitySemanticDetailKind =
  | "style"
  | "motion_block_insert"
  | "motion_block_update"
  | "text_insert"
  | "text_caption_from_audio"
  | "text_edit"
  | "sfx"
  | "audio_edit"
  | "transition"

export interface ActivitySemanticDetail {
  kind: ActivitySemanticDetailKind
  preset?: string
  block?: string
  recipe?: string
  position?: string
  role?: string
  scope?: string
  snippet?: string
  window?: string
  aspects?: string[]
  bilingual?: boolean
}

export interface ActivityFramePayload {
  activity_id: string
  group_id?: string
  call_id?: string
  tool_name?: string
  call_index?: number
  call_count?: number
  call_state?: string
  error?: string
  seq: number
  kind: "read" | "draft" | "run" | "repair" | "focus" | "steps"
  status: "active" | "completed" | "failed" | "cancelled"
  key: string | null
  /** Live-only phase focus summary (never persisted as a detail row). */
  focus?: string
  /** Live dynamic step checklist emitted by update_steps. */
  steps?: StepPlanItem[]
  /** Deterministic user-safe semantic detail projected from validated tool args. */
  detail?: ActivitySemanticDetail
  /** 工作会话里程碑 (iter-2 ⑥, N-57): the whitelist's one extension — the
   * artifact count on `chat.explore.*Ready` frames, absent elsewhere. */
  count?: number
  /** iter-3 S7 (E7, N-58 ⑥): the frame's birth stamp (ISO, every frame).
   * ADR-108 后它是**展示戳**——持久化行的诚实出生时刻（open append 的
   * `at` = execute 入口重锚点）；渲染顺序永远来自数组位置（seq），此戳
   * 不参与排序。The reducer replaces frames wholesale — the latest frame's
   * `at` wins, no field-level merging. */
  at?: string
  /** iter-3 S7 (E7): the real elapsed of a genuinely-active span, present
   * only on its settling frame — a born-completed milestone is an instant
   * fact and carries none. Read/repair spans anchor the elapsed at EXECUTE
   * entry (the honest-duration re-anchor), not at the mid-generation
   * name_known beat. */
  duration_ms?: number
  /** Accepted work's typed evidence; never a raw tool result dump. */
  receipt?: ActivityReceipt
}

export type VideoReviewIssueCode =
  | "AUDIO_MISSING"
  | "AUDIO_DECODE_FAILED"
  | "AUDIO_SILENT"
  | "AUDIO_QUIET"
  | "AUDIO_CLIPPED"

export interface VideoReviewReceipt {
  kind: "video_review"
  frames: { frame_id: string; time_seconds: number }[]
  findings: {
    kind: "observed_issue" | "aesthetic_suggestion"
    frame_id: string
    observed: string
  }[]
  output_issue_codes: VideoReviewIssueCode[]
  scope: {
    actual_output_decoded: boolean
    static_frames_checked: boolean
    deterministic_output_checks: boolean
    sampled_frame_signals_checked: boolean
    audio_signal_checked: boolean
    motion_and_transitions_checked: boolean
    audio_and_av_sync_checked: boolean
  }
}

export interface ComponentClipReceipt {
  clip_id: string
  program_digest: string
  media_digest: string
  poster_url: string
  preview_frame: number
  dynamic_sample_frames: number[]
  duration_frames: number
  fps: number
}

export interface ComponentReceipt {
  kind: "component"
  components: ComponentClipReceipt[]
}

export interface VideoRevisionReceipt {
  kind: "video_revision"
  version: number
  settings: string[]
  scenes: {
    added: string[]
    removed: string[]
    moved: { scene_id: string; from_seconds: number; to_seconds: number }[]
  }
  clips: {
    added: { clip_id: string; kind: string }[]
    removed: string[]
    updated: {
      clip_id: string
      changes: ("range" | "object" | "animations" | "scene_id" | "source" | "linked_group_id")[]
    }[]
  }
  transitions_changed: boolean
  components: ComponentClipReceipt[]
}

export interface AudioCandidateReceipt {
  member_index: number
  ordinal: number
  title: string
  duration_seconds: number
}

export interface SfxSearchReceipt {
  kind: "sfx_search"
  candidate_set_id: string
  topic: string
  members: AudioCandidateReceipt[]
}

export interface SfxImportReceipt {
  kind: "sfx_import"
  candidate_set_id: string
  member_index: number
  asset_id: string
  snapshot_id: string
  snapshot_digest: string
  title: string
  duration_seconds: number
}

export interface MusicSearchReceipt {
  kind: "music_search"
  candidate_set_id: string
  topic: string
  members: AudioCandidateReceipt[]
}

export interface MusicSelectionReceipt {
  kind: "music_selection"
  candidate_set_id: string
  member_index: number
  music_id: string
  title: string
  duration_seconds: number
}

export interface SkillSavedReceipt {
  kind: "skill_saved"
  skill_id: string
  skill_version_id: string
  name: string
  version: number
  acts_count: number
  sfx_cues_count: number
}

export interface AskUserReceipt {
  kind: "ask_user"
  question: string
  decisions: { question: string; label: string; description: string; mode: string; value?: string | number | string[] | null }[]
}

export type ActivityReceipt =
  | AskUserReceipt
  | VideoReviewReceipt
  | ComponentReceipt
  | VideoRevisionReceipt
  | SfxSearchReceipt
  | SfxImportReceipt
  | MusicSearchReceipt
  | MusicSelectionReceipt
  | SkillSavedReceipt

/** Candidate Surface (Workspace 合同 v4.2 C8-c, 2026-09-26) — one candidate
 * member: the source range + the source-faithful excerpt (C4 锚链) + the
 * speaker when the ASR named one. The ordinal IS the member's array index
 * (0-based on the wire; the card renders the two-digit visual address). */
export interface CandidateMemberPayload {
  start: number
  end: number
  excerpt: string
  speaker?: string | null
  /** Optional audio-provider facts. Their presence never changes transcript candidates. */
  provider?: "freesound" | string | null
  provider_id?: string | null
  /** Local Music library identity; mirrors provider_id on music_library members. */
  music_id?: string | null
  title?: string | null
  author?: string | null
  duration_seconds?: number | null
  source_url?: string | null
  preview_url?: string | null
  license?: string | null
  attribution?: string | null
  query?: string | null
  /** Complete native-Preset facts on video_preset_set members. */
  preset_id?: string | null
  preview_spec?: VideoSpec
  category?: string
  preview_digest?: string | null
  aspect?: string | null
  width?: number | null
  height?: number | null
  /** Permanent Voice library facts on voice_set members. */
  voice_id?: string | null
  description?: string | null
  source_kind?: string | null
  scope?: string | null
  languages?: string[] | null
  gender?: string | null
  age_band?: string | null
  tone_tags?: string[] | null
  compatible_styles?: string[] | null
  use_count?: number | null
  /** Enriched permanent Music library facts on music_set members. */
  bpm?: number | null
  lufs?: number | null
  instrumental?: boolean | null
}

export interface BriefQuestionItem {
  slot: string
  question: string
  options?: { id: string; label: string; value: string | number | string[]; description?: string }[]
  recommended_id?: string | null
  allow_freeform?: boolean
  required?: boolean
  default_path?: string
}

export interface BriefAnswerItem {
  slot: string
  kind: "option" | "freeform"
  option_id?: string | null
  text?: string | null
}

/** The typed answer payload mirrored from the API (messages.answer). */
export interface QuestionAnswer {
  kind: "option" | "freeform" | "bail" | "start" | "group"
  option_id?: string | null
  text?: string | null
  group_digest?: string | null
  answers?: BriefAnswerItem[]
  answered_at?: string
}

/** Receipt fields exposed on an execution message by ChatMessageResponse. */
export interface NativeJobReceipt {
  callId: string
  operation?: string
  error?: string
  status: string
  role?: string
  outputId?: string
  chargedCredits?: number
  reservedCredits?: number
}

/** One persisted activity row's render frame (ADR-108 数组行). Current
 * activity rows and normalized legacy rows share this single shape. Array
 * position IS the order, so live-channel `seq` bookkeeping is optional;
 * `name`/`total` ride the activity's interpolation fields. */
export type ActivityRowFrame = Omit<ActivityFramePayload, "seq" | "kind" | "focus" | "steps"> & {
  kind: "read" | "draft" | "run" | "repair"
  jobReceipt?: NativeJobReceipt
  seq?: number
  name?: string
  total?: number
  /** The material activity's asset type: the settled surface's category
   * fork needs it for web_page activities — their row key uses the base
   * form (the verb fork predates
   * the web_page type). */
  assetType?: string
}

export type VideoScrubTarget =
  | { kind: "range"; start_seconds: number; end_seconds: number }
  | {
      kind: "segment"
      scene_id?: string
      clip_id?: string
      start_seconds: number
      end_seconds: number
    }
  | { kind: "object"; object_id: string }

/** A structured presentation block stamped on an assistant row (Video
 * Project phase B): a REFERENCE the named component resolves to its server
 * DTO — never the payload itself. Unknown kinds render nothing (读容忍). */
export interface VideoStoryboardBlock {
  presented_message_id?: string
  kind: "video_storyboard"
  composition_id: string
  composition_version_id: string
  version: number
  content_digest?: string
  presentation_digest?: string
  /** Optional bounded local inspection; its absence means no dynamic preview. */
  scrub?: VideoScrubTarget
  /** Server-persisted completion receipt; old/live blocks omit it until the
   * presentation ACK lands. */
  presentation_complete?: boolean
}

export interface SystemNoticeBlock {
  kind: "system_notice"
  text: string
}

export interface AudioPlaybackBlock {
  kind: "audio_playback"
  project_id: string
  items: {
    role: "narration" | "music" | "effect"
    snapshot_id: string
    digest: string
    scene_id?: string | null
    scene_label?: string | null
    title: string
    duration_seconds: number
    peaks: number[]
    analysis_digest: string
    sound_recipe?: {
      recipe_id: string
      recipe_version: number
      tune?: import("@repurposer/sound-engine").SoundTune
      params: Record<string, number>
      seed: number
    }
  }[]
}

export interface ImagePreviewBlock {
  kind: "image_preview"
  project_id: string
  snapshot_id: string
  digest: string
  description: string
}

export type MessageBlock = ImagePreviewBlock | VideoStoryboardBlock | SystemNoticeBlock | AudioPlaybackBlock

export type DisplayRole =
  | "prose"
  | "stage_note"
  | "rail_note"
  | "question_framing"
  | "question_framing_stub"
  | "decision"
  | "activity"
  | "failure_checkpoint"

export interface FailureCheckpoint {
  code?: string
  run_id?: string | null
  retryable?: boolean
  decision_committed?: boolean
  user_message?: string
}

export interface ActiveRunSummary {
  run_id: string
  turn_id?: string | null
  status: "running" | "completed" | "failed" | "cancelled"
  live_focus?: string | null
  steps?: StepPlanItem[] | null
  latest_seq?: number | null
  started_at?: string | null
}

/** One message row in the dock's flow (live-pushed or replayed). */
export interface OverlayMessage {
  jobReceipt?: NativeJobReceipt

  id: string
  /** The RENDER key law (2026-10-19 interim_prose-flicker fix): React keys the
   * flow by `birthKey ?? id`. Stamped ONCE at birth for rows whose semantic
   * id can be PROMOTED mid-life — the interim_prose settle renames a streamed
   * bubble `streamId → ${streamId}#ipN` (settleStreamedSegment), and an
   * id-keyed list remounts there, replaying the entrance animation (the
   * visible blink). The rename spreads `...m`, so the birthKey survives the
   * promotion and the row never remounts. Rows without it key by `id`,
   * which never changes for them. */
  birthKey?: string
  role: "user" | "assistant"
  content: string
  skill?: SkillReference
  /** Opening user-message id for facts born in that turn. Missing on legacy
   * rows and independent world facts; never inferred from adjacency. */
  turnId?: string
  /** Execution segment identity (Turn -> Run): isolates pre-QA / post-QA / retry runs. */
  runId?: string
  /** Server-adjudicated presentation role shared identically by Live SSE and History Replay. */
  displayRole?: DisplayRole
  /** A deterministic option answer's persisted question association. The real
   * user row still owns the Turn; only its duplicate visible bubble is suppressed. */
  answeredQuestionId?: string
  /** Facts that keep their own block type even when they carry a turn
   * association (QA/candidate), or have no user-turn owner (trigger). */
  independentKind?: "qa" | "candidate" | "trigger"
  /** Exact products delivered by THIS message. An empty array is an honest
   * zero-delivery result; missing refs never reopen Run-level ownership. */
  reviewedVersionId?: string
  outputRefs?: string[]
  /** Server-persisted message id for a live speech/structure row. The local id
   * keeps React/typewriter identity; this id is the only valid Stop frontier key. */
  serverMessageId?: string
  /** All real ids this local row has owned (partial then final). Local-only
   * slow-history dedupe; Stop still reads only serverMessageId above. */
  serverIdAliases?: string[]
  /** The persisted transcript position (messages.seq). Optimistic local rows
   * have none until their envelope stamps it; ordering never substitutes the
   * display timestamp for this server position. */
  seq?: number
  /** Chronological anchor (ISO) — the flow interleaves run blocks and
   * mid-run QA archives by real time (#5: the stream never scrambles).
   * Server-rebuilt items carry the row's created_at; live pushes stamp now. */
  at?: string
  /** Files uploaded mid-conversation (the chat's attach button) — rendered
   * as attachment chips on the user bubble. */
  assets?: ProjectAsset[]
  /** Framing prose echoed right above an ask_user question card (live or replayed).
   * Never a settled final reply — never renders MessageActionBar (copy/like/dislike). */
  questionEcho?: boolean
  /** Live SSE preview bubble: deltas append until the turn.completed
   * envelope replaces it (the envelope always wins). */
  streaming?: boolean
  /** Settled turn-end / async-handoff assistant reply stamped by the server.
   * Always stays visible in the conversation stream as a natural prose boundary
   * instead of being swallowed back into a preceding work fold when background
   * continuations resume the same turn. */
  turnProse?: boolean
  /** Mounted from the persisted history projection: hydrate current state
   * directly, never replay live entrance/typewriter choreography. */
  hydrated?: boolean
  /** CLIENT DISPLAY facts (epoch ms, never loaded from or written to the
   * server). clientVisibleAtMs is stamped when the first non-whitespace
   * prose fragment is actually released (or an optimistic QA block renders);
   * proseDrainedAtMs marks a interim_prose segment's own playback finishing.
   * They are display-lifecycle facts, NOT created_at stand-ins. */
  clientVisibleAtMs?: number
  proseDrainedAtMs?: number
  /** The CURRENT work segment's frozen wall clock, stamped on its first
   * activity host row. Start = send / previous prose drained / first tool
   * fallback; end = first visible following prose or a real terminal state.
   * Tool duration_ms stays independent. Refresh replay has no client display
   * facts and honestly falls back to the observable activity span. */
  workStartedAtMs?: number
  workEndedAtMs?: number
  /** Answered-question item (a settled question collapsing into the flow).
   * `questionId` = the settled row's id — the ask_user 不变量's join key:
   * a question whose QA archive is in the flow is DECIDED and must never
   * also render as the pending dock. */
  qa?: {
    question: string
    answer: string
    muted: boolean
    detail?: string
    questionId?: string
    answerKind?: QuestionAnswer["kind"]
    items?: { question: string; answer: string; muted?: boolean }[]
  }
  /** The canvas product this turn was pointed at (ADR-041 D8, WRITE-RETIRED
   * ADR-058 — pointing is an @mention chip now): old server rows still carry
   * messages.focus_output, and the rebuilt history keeps rendering their gray
   * focus prefix row (read tolerance, never written again). */
  focus?: { id: string; label: string }
  /** A turn-failure system row (turn.failed / transport error): renders as
   * the gray MetaRow, never a toast. Local-only — the server commits nothing
   * on a failed turn, so a refresh drops it (the conversation stays honest:
   * nothing was answered). */
  meta?: "error"
  /** Structured failure checkpoint metadata (stage, retryability, preserved decision). */
  failureCheckpoint?: FailureCheckpoint
  /** Local insufficient-credit action attached to a failed-turn gray row.
   * Never persisted; the row and its purchase context disappear on refresh. */
  creditTopup?: CreditTopupRequest
  /** Trigger-turn suggestion pills — LEGACY REPLAY ONLY (ADR-081,
   * 2026-09-17): rows docked before the option-grammar unification carry
   * pill-shaped suggestions in the intent dump and replay as chips; new
   * rows dock a REAL numbered options question (messages.question payload)
   * instead and this stays undefined/empty. Set only after the row's prose
   * has drained (散文永远在先、提问随后). */
  suggestions?: SuggestionPill[]
  /** Activity 数组行回放 (ADR-108): a persisted activity entry replays as
   * a SETTLED (or honestly open) activity row IN ITS ARRAY POSITION — never
   * a bubble, never re-sorted. Legacy material_beat rows are normalized into
   * this same frame before reaching the shared timeline projection. */
  activity?: ActivityRowFrame
  /** Live-only display barrier: persist and update this row normally, but keep
   * it out of the visible projection until the preceding interim prose drains. */
  activityDisplayHeld?: boolean
  /** Candidate Surface (Workspace 合同 v4.2 C8-c): the replayed (or live)
   * candidate card — the set's members + the CURRENT selection highlight
   * (folded from every selection event up to this point). The card renders
   * under its anchoring message; selection events from LATER turns repaint
   * it in place (chat 决策永不成节点 — the card is the selection state's
   * one seat). */
  candidates?: CandidateSurface
  /** Server-stamped system notices and domain component references.
   * Absent/empty on every legacy row (读容忍). */
  blocks?: MessageBlock[]
  /** Mid-turn colleague progress note (intent.type === "interim_prose").
   * Stays inside the active work fold and never shows final-reply actions. */
  interim?: boolean
  /** True when this message originated as a media/export job receipt row. */
  fromJobReceipt?: boolean
  /** Finalized step checklist persisted on assistant messages. */
  steps?: StepPlanItem[]
  /** Current user's good/bad feedback on an assistant reply. */
  feedback?: MessageFeedbackSummary | null
}

/** The candidate card's data (C8-c): ordinal = the member's array index
 * (the visual address the user's 「第二个」 speaks to); `selected` = the
 * set's current selection (0-based member indexes). Self-contained — the
 * payload carries every rendered fact, so a deleted source asset leaves
 * nothing dangling (读面容忍: an off-shape dump simply renders no card). */
export interface CandidateSurface {
  kind?: "video_preset_set" | "music_set" | "voice_set"
  candidateSetId: string
  topic: string
  assetId: string | null
  members: CandidateMemberPayload[]
  selected: number[]
}

/** A legacy trigger row's suggestion pill (pre-ADR-081 rows only): "send"
 * fires the text verbatim as the user's next message; "download" one-taps
 * a landed output. New trigger rows never produce this shape. */
export interface SuggestionPill {
  label: string
  action: "send" | "download"
  text?: string | null
  output_id?: string | null
}

/** The typed question payload mirrored from the API (messages.question). */
export interface QuestionPayload {
  kind: "question"
  /** The BARE question (ask 三分解剖 ②): the dock's title and the QA
   * archive's Q line. Absent on legacy rows and task_book docks — those
   * store the question (or the echo prose) AS the content; every reader
   * falls back to `content`. */
  question?: string
  options?: { id: string; label: string; value?: string | null; description?: string }[]
  allow_freeform?: boolean
  slot?: string | null
  default_path?: string
  items?: BriefQuestionItem[]
  group_digest?: string | null
  /** 推荐标记 (2026-09-27 一问拍一体化): at most one option id the agent
   * recommends — the dock renders its muted suffix. Absent on question
   * rows from before B3 (normalizeBrief tolerates). */
  recommended_id?: string | null

}

/** A question-carrying chat message (the ask_user machinery): the dock's pending
 * question and, once answered, its collapsed form in the flow. */
export interface QuestionMessage {
  id: string
  content: string | null
  /** Server-resolved explicit Skill on a user row (including a unique
   * natural-language match); the live row replays this same reference. */
  skill?: SkillReference | null
  intent?: unknown
  question: QuestionPayload | null
  answer: QuestionAnswer | null
  /** Opening user-turn association, when this row belongs to one. */
  turn_id?: string | null
  /** Execution segment identity (Turn -> Run). */
  run_id?: string | null
  /** Server-adjudicated presentation role shared by Live & Replay. */
  display_role?: DisplayRole | null
  /** 建议谱系交互块 (ADR-099 §4): the row's persisted non-blocking
   * suggestion records (empty on every older row — 读容忍). */
  suggestions?: unknown
  /** Server-stamped system notices and domain component references. */
  blocks?: MessageBlock[]
  /** Per-conversation transcript position; null only on legacy rows. */
  seq?: number | null
  /** Persisted finalized step checklist on assistant replies. */
  steps?: StepPlanItem[] | null
  /** Current user's feedback on this assistant reply. */
  feedback?: MessageFeedbackSummary | null
  created_at?: string
}

/** A project asset row (the wire shape the dock's chips and the archive's
 * attachment payloads both speak). */
export interface ProjectAsset {
  id: string
  type: string
  file_url: string | null
  /** Browser-playable URL resolved server-side (AssetResponse's computed
   * field) — the message chip's media sliver reads it (2026-09-24: the sent
   * attachment degraded to a bare icon because only the storage KEY was
   * persisted; the send payload now rides stream_url). */
  stream_url?: string | null
  title: string | null
  processing_status: "pending" | "processing" | "completed" | "failed"
  /** The chain's live stage token (ADR-095 §2 — asr / speaker_map /
   * prosody / …): server-stamped from meta only mid-processing, cleared at
   * the terminal state. Absent on older rows and on message-persisted
   * attachment shapes — the now-line falls back to the type-verb line
   * (read tolerance). The token never renders; the client maps it to the
   * user-language label (内部工序名永不上屏). */
  processing_stage?: string | null
  /** Settlement / upload stamps (AssetResponse carries both; optional —
   * message-persisted attachment shapes are thinner). The watch windows'
   * recency gate reads processed_at, falling back to created_at. */
  processed_at?: string | null
  created_at?: string | null
}

export type ToolCallStatus =
  | "accepted"
  | "queued"
  | "running"
  | "success"
  | "error"
  | "cancelled"
  | "unknown"
  | "notExecuted"
  | "pending"
  | "denied"
  | "approved"
  | "versionSaved"
  | "outputGenerated"
  | "delivered"

/** The live label payload: a wire milestone, or the frontend-synthesized
 * think empty state. "think" is NEVER on the wire and has no durable row of
 * its own; it simply gives the current work segment its base label. `seq`
 * is live-channel bookkeeping — array rows order by position and may omit
 * it. */
export type NowRowPayload = Omit<ActivityRowFrame, "kind"> & {
  kind: ActivityRowFrame["kind"] | "think"
}

/** Source row identities survive streaming updates and history hydration. */
export type WorkTrailEntry =
  | { kind: "activity"; rowKey: string; activity: ActivityRowFrame }
  | { kind: "note"; rowKey: string; text: string }

/** A trail keeps the first activity host as its React key in both poses. */
export type ConversationUnit =
  | { kind: "message"; message: OverlayMessage }
  | {
      kind: "activity"
      activity: ActivityRowFrame
      rowKey: string
      turnId?: string
      runId?: string
      independentKind?: OverlayMessage["independentKind"]
      workStartedAtMs?: number
      workEndedAtMs?: number
    }
  | {
      kind: "activityFold"
      liveActivity?: ActivityRowFrame
      trail: WorkTrailEntry[]
      /** The first host after the most recent interim speech owns the final
       * display edge. Earlier speech seals stay attached to their own hosts. */
      clockRowKey: string
      rows: ActivityRowFrame[]
      /** A contiguous failure settles this same segment; isolated failures
       * remain standalone activity units instead. */
      failure: ActivityRowFrame | null
      /** First host's own activity stamp, retained even while every member
       * is still active and `rows` is empty (run receipt anchoring reads it). */
      firstActivityAt: string | undefined
      startedAtMs: number | null
      endedAtMs: number | null
      elapsedMs: number | null
      openTail: boolean
      rowKey: string
      turnId?: string
      runId?: string
      independentKind?: OverlayMessage["independentKind"]
    }

export type ComponentSlot =
  | {
      kind: "storyboard"
      key: string
      message: OverlayMessage
      block: VideoStoryboardBlock
    }
  | {
      kind: "systemNotice"
      key: string
      block: SystemNoticeBlock
      priorDrained: boolean
      history?: boolean
    }
  | {
      kind: "output"
      reviewedVersionId?: string
      key: string
      outputs: Output[]
      priorDrained: boolean
      history?: boolean
    }
  | {
      kind: "mediaPreview"
      key: string
      block: ImagePreviewBlock | AudioPlaybackBlock
      priorDrained: boolean
      history?: boolean
    }

/** The conversation arranges complete presentation containers. A Turn owns
 * its user boundary and one assistant response; independent facts retain their
 * identity. Source message/Activity identities remain on the internal slots. */
export type ConversationBlock =
  | {
      kind: "turn"
      key: string
      turnId: string
      user: OverlayMessage | null
      slots: ConversationUnit[]
    }
  | {
      kind: "standalone"
      key: string
      factKind: NonNullable<OverlayMessage["independentKind"]> | "legacy"
      slots: ConversationUnit[]
    }
