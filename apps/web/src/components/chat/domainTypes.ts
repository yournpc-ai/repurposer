export interface CandidateMemberPayload {
  start: number
  end: number
  excerpt: string
  speaker?: string | null
  /** Optional audio-provider facts. Their presence never changes transcript candidates. */
  provider?: string | null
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

export interface OptionAudioPreview {
  kind: "music" | "voice"
  id: string
  url: string
  title?: string | null
  duration_seconds?: number | null
  start_seconds?: number | null
  peaks?: number[] | null
}

export interface OptionLookPreview {
  id: string
  title: string
  title_zh?: string | null
  preview_url: string
  preview_aspect?: "16:9" | "3:2" | "4:3"
  medium?: string | null
  polarity?: string | null
  palette_hexes?: string[] | null
}

export interface UploadQuestionSpec {
  accept?: "image" | "video" | "audio" | "media"
  min_files?: number
  max_files?: number
  recommended_count?: number | null
  hint?: string
}

export interface BriefQuestionItem {
  slot: string
  question: string
  input_kind?: "choice" | "upload" | "music" | "voice" | "look"
  upload?: UploadQuestionSpec | null
  options?: {
    id: string
    label: string
    value: string | number | string[]
    description?: string
    audio?: OptionAudioPreview | null
    look?: OptionLookPreview | null
  }[]
  recommended_id?: string | null
  allow_freeform?: boolean
  required?: boolean
  default_path?: string
}

export interface BriefAnswerItem {
  slot: string
  kind: "option" | "freeform" | "upload"
  option_id?: string | null
  text?: string | null
  asset_ids?: string[]
}

/** The typed answer payload mirrored from the API (messages.answer). */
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
  /** Rendered range for content that requires the isolated renderer. */
  playback_url?: string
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
      tune?: import("@rookie/sound-engine").SoundTune
      params: Record<string, number>
      seed: number
    }
  }[]
}

export interface VisualPreviewBlock {
  kind: "image_preview" | "video_preview"
  project_id: string
  snapshot_id: string
  digest: string
  description: string
}

export interface ProposalFrame {
  width?: number
  height?: number
  snapshot_id: string
  at_seconds: number
  intent: string
  kind: "mockup" | "illustration"
  sources: string[]
  digest: string
  input_digest: string
}

export interface RawDirectorArcBeat {
  title: string
  time_window?: string | null
  story_role?: string | null
  causal_shift?: string | null
  arousal: number
  valence?: number | null
  sound_role?: string | null
  breath_s?: number | null
}

export interface DirectorScriptBlock {
  kind: "director_script"
  unresolved?: string[]
  review_scope?: "script" | "style"
  frames?: ProposalFrame[]
  arc_beats?: RawDirectorArcBeat[]
  id: string
  title: string
  subtitle?: string | null
  content: string
  awaiting_approval?: boolean
}

export type MessageBlock =
  | VisualPreviewBlock
  | VideoStoryboardBlock
  | SystemNoticeBlock
  | AudioPlaybackBlock
  | DirectorScriptBlock

export interface FailureCheckpoint {
  code?: string
  run_id?: string | null
  retryable?: boolean
  decision_committed?: boolean
  user_message?: string
}

export interface CandidateSurface {
  kind?: "music_set" | "voice_set"
  candidateSetId: string
  topic: string
  assetId: string | null
  members: CandidateMemberPayload[]
  selected: number[]
}

/** The typed question payload mirrored from the API (messages.question). */
export interface QuestionPayload {
  reference_images?: VisualPreviewBlock[]
  kind: "question"
  question: string
  input_kind?: "choice" | "upload" | "music" | "voice" | "look"
  upload?: UploadQuestionSpec | null
  options?: {
    id: string
    label: string
    value?: string | null
    description?: string
    audio?: OptionAudioPreview | null
    look?: OptionLookPreview | null
  }[]
  allow_freeform?: boolean
  slot?: string | null
  default_path?: string
  items?: BriefQuestionItem[]
  group_digest?: string | null
  recommended_id?: string | null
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
