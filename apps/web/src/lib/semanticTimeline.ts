import type { RawDirectorArcBeat } from "@/components/chat/domainTypes"
import { buildSmoothControlCurve, resampleCurve, type Point2D } from "@/lib/d3TimelineMath"
import { formatTimeRange } from "@/lib/mediaRegionSelection"
import type { ChatMention } from "@/lib/mentions"

export type { RawDirectorArcBeat }

export interface RawStoryboardKeyframe {
  at_seconds?: number
  at_frame?: number
  value?: unknown
  easing?: string
  spring?: Record<string, unknown>
}

export interface RawStoryboardAnimation {
  animation_id?: string
  property?: string
  keyframes?: RawStoryboardKeyframe[]
}

export interface RawStoryboardClip {
  clip_id?: string
  object_id?: string
  object_kind?: string
  track_id?: string
  track_role?: string
  label?: string
  text?: string
  snapshot_id?: string
  gain_db?: number
  pitch_semitones?: number
  tone?: string
  duck_mode?: string | null
  speed?: number
  emotion?: string | null
  voice_id?: string | null
  range_seconds?: { start?: number; end?: number }
  source_range_seconds?: { start?: number; end?: number }
  animations?: RawStoryboardAnimation[]
  clip?: {
    source?: { snapshot_id?: string }
    object?: {
      label?: string
      text?: string
      vacuum_windows?: Array<{ start_s?: number; end_s?: number; mode?: string }>
    }
  }
}

export interface RawStoryboardScene {
  scene_id?: string
  number?: number
  label?: string
  intent?: string
  visual_description?: string
  narration?: string
  duration_seconds?: number
  start_seconds?: number
  end_seconds?: number
  range_seconds?: { start?: number; end?: number }
  visual_highlights?: string[]
  transition_after?: string | null
  sfx_count?: number
  clips?: RawStoryboardClip[]
}

export interface RawWaveformEnvelope {
  step_s?: number
  rms?: number[]
  peak?: number[]
}

export interface RawMusicActSection {
  start_s?: number
  end_s?: number
  start_seconds?: number
  end_seconds?: number
  start?: number
  end?: number
  role?: string
  label?: string
  name?: string
  energy?: string
  stem_shift?: string
  drums?: number
  bass?: number
  melodic?: number
  stems?: { drums?: number; bass?: number; melodic?: number }
}

export interface RawDirectorVisualLook {
  look_id?: string
  title?: string
  title_zh?: string
  medium?: string
  polarity?: string
  swatches?: string[]
  optics_summary?: string
  motion_damping?: string
  invariants?: string[]
}

export interface RawDirectorSubBeat {
  id?: string
  at_s?: number
  end_s?: number
  label?: string
  kind?: string
  clip_id?: string
  trigger_word?: string
  detail?: string
}

export interface RawDirectorBeat {
  scene_id?: string
  number?: number
  start_s?: number
  end_s?: number
  title?: string
  story_role?: string
  causal_shift?: string | null
  emotion_energy?: number
  emotion_valence?: number | null
  valence?: number | null
  staging_mode?: string
  breath_or_vacuum_s?: number
  sound_role?: string
  rationale?: string
  transition_after?: string | null
  sub_beats?: RawDirectorSubBeat[]
  sound_cue?: {
    stem_shift?: string
    role?: string
    drums?: number
    bass?: number
    melodic?: number
    vacuums?: Array<{ start_s?: number; end_s?: number; mode?: string }>
    sfx?: Array<{ clip_id?: string; at_s?: number; label?: string }>
  }
}

export interface RawAffectiveArcShape {
  id: string
  confidence: number
}

export interface RawAffectivePlannedBeat {
  scene_id?: string
  number: number
  start_s: number
  end_s: number
  title: string
  story_role?: string | null
  causal_shift?: string | null
  arousal: number
  valence?: number | null
  breath_s?: number | null
}

export interface RawAffectiveMeasuredSample {
  t: number
  arousal: number
  valence: number
  valence_vis: number
  valence_aud?: number | null
  story?: number | null
  motion: number
  motion_norm?: number | null
  luma: number
  warmth: number
  chroma: number
  cognitive_load: number
  sync_score: number
  barcode_hex: string
}

export interface RawAffectiveDiagnostic {
  id: string
  kind: string
  severity: string
  start_s: number
  end_s: number
  beat_number?: number | null
  planned_arousal?: number | null
  planned_valence?: number | null
  measured_arousal?: number | null
  measured_valence?: number | null
  cause_hint: string
}

export interface RawAffectiveSsmSummary {
  physical_turns_s: number[]
  stagnant_block_windows: Array<{ start_s: number; end_s: number; mean_similarity?: number; similarity?: number }>
  bookend_echo: boolean
  bookend_similarity: number
}

export interface RawAffectiveColorTelemetry {
  oversaturated_ratio: number
  hue_cluster_count: number
  cross_scene_bg_drift: number
  warnings: string[]
}

export interface RawAffectiveModel {
  arc_shape?: RawAffectiveArcShape | null
  planned_beats?: RawAffectivePlannedBeat[]
  measured_samples?: RawAffectiveMeasuredSample[]
  diagnostics?: RawAffectiveDiagnostic[]
  ssm_summary?: RawAffectiveSsmSummary | null
  color_telemetry?: RawAffectiveColorTelemetry | null
}

export interface RawDirectorScore {
  rhythm_axis?: string | null
  style_anchor?: string | null
  visual_look?: RawDirectorVisualLook | null
  subtitles_summary?: {
    preset?: string
    karaoke?: boolean
    cue_count?: number
    bilingual?: boolean
  } | null
  camera_moves?: Array<{
    id?: string
    at_s?: number
    end_s?: number
    property?: string
    kind?: string
    detail?: string
  }>
  beats?: RawDirectorBeat[]
  affective_model?: RawAffectiveModel | null
}

export interface RawCreativeState {
  director_ledger?: {
    rhythm_axis?: string
    style_anchor?: string
    look_id?: string
    scene_material_plan?: Array<{
      scene?: string
      time_window?: string
      staging_mode?: string
      story_role?: string
      causal_shift?: string | null
      emotion_energy?: number
      valence?: number | null
      breath_or_vacuum_s?: number
      sound_role?: string
      motion_beats?: string[]
      materials?: string
      transition?: string
    }>
  } | null
}

export interface RawMusicArc {
  snapshot_id?: string | null
  title?: string | null
  bpm?: number | null
  stems_available?: boolean
  start_s?: number
  end_s?: number
  source_in_s?: number
  music_clips?: Array<{
    snapshot_id?: string
    start_s?: number
    end_s?: number
    source_in_s?: number
  }>
  sections?: RawMusicActSection[]
  beats?: number[]
  vacuum_windows?: Array<{ start_s?: number; end_s?: number; mode?: string }>
  voice_clips?: Array<{
    snapshot_id?: string
    start_s?: number
    end_s?: number
    source_in_s?: number
  }>
}

export interface RawStoryboardRead {
  storyboard?: {
    duration_seconds?: number
    scenes?: RawStoryboardScene[]
    music?: {
      title?: string | null
      bpm?: number | null
      key?: string | null
      gain_db?: number | null
      pitch_semitones?: number | null
      tone?: string | null
      duck_mode?: string | null
      duration_seconds?: number
    } | null
    audio_mix?: {
      voice?: {
        voice_id?: string | null
        provider?: string | null
        speed?: number | null
        emotion?: string | null
        gain_db?: number | null
        pitch_semitones?: number | null
        tone?: string | null
      } | null
      music?: {
        title?: string | null
        bpm?: number | null
        key?: string | null
        gain_db?: number | null
        pitch_semitones?: number | null
        tone?: string | null
        duck_mode?: string | null
      } | null
      sfx?: {
        count?: number
        gain_db?: number | null
        pitch_semitones?: number | null
        tone?: string | null
      } | null
    } | null
    audio_windows?: {
      voice?: [number, number][]
      music?: [number, number][]
      sfx?: [number, number][]
    }
    unassigned_clips?: RawStoryboardClip[]
  }
  duration_seconds?: number
  scenes?: RawStoryboardScene[]
  words?: Array<{ text?: string; start?: number; end?: number; clip_id?: string; cue_id?: string; emphasis?: boolean }>
  dialogue?: Record<string, string>
  script_pictures?: Record<string, string>
  waveforms?: Record<string, RawWaveformEnvelope>
  music_arc?: RawMusicArc | null
  creative_state?: RawCreativeState | null
  director_score?: RawDirectorScore | null
}

export interface TimelineWord {
  text: string
  start: number
  end: number
  clipId?: string
  cueId?: string
  emphasis?: boolean
}

export interface TimelineVisualLook {
  lookId: string
  title: string
  titleZh: string
  medium: string
  polarity: string
  swatches: string[]
  opticsSummary: string
  motionDamping: string
  invariants: string[]
}

export type SubBeatKind = "motion" | "reveal" | "accent" | "overlay" | "camera" | "grade" | "cutaway" | "j_cut" | "l_cut" | "transition"

export interface TimelineSubBeat {
  id: string
  atSeconds: number
  endSeconds: number
  label: string
  kind: SubBeatKind
  clipId?: string
  triggerWord?: string
  detail?: string
}

export interface TimelineDirectorBeat {
  sceneId: string
  number: number
  start: number
  end: number
  title: string
  storyRole: string | null
  causalShift: string | null
  emotionEnergy: number | null
  emotionValence: number | null
  stagingMode: string | null
  breathOrVacuumS: number | null
  soundRole: string | null
  rationale: string
  transitionAfter: string | null
  subBeats: TimelineSubBeat[]
  stemShift: string | null
  drums?: number
  bass?: number
  melodic?: number
}

export type AffectiveArcShapeId =
  | "man_in_a_hole"
  | "cinderella"
  | "rags_to_riches"
  | "icarus"
  | "tragedy"
  | "oedipus"
  | "steady"

export interface TimelineAffectivePlannedBeat {
  sceneId?: string
  number: number
  start: number
  end: number
  title: string
  storyRole: string | null
  causalShift: string | null
  /** Authored planned arousal (1..10). */
  arousal: number
  /** Authored planned valence (-1..+1), or null when unauthored. */
  valence: number | null
  breathS: number | null
}

export interface TimelineAffectiveMeasuredSample {
  t: number
  arousal: number
  valence: number
  valenceVis: number
  valenceAud: number | null
  story: number | null
  motion: number
  motionNorm: number
  luma: number
  warmth: number
  chroma: number
  cognitiveLoad: number
  syncScore: number
  barcodeHex: string
}

export interface TimelineAffectiveDiagnostic {
  id: string
  kind: string
  severity: string
  start: number
  end: number
  beatNumber: number | null
  plannedArousal: number | null
  plannedValence: number | null
  measuredArousal: number | null
  measuredValence: number | null
  causeHint: string
}

export interface TimelineAffectiveModel {
  fromBackend: boolean
  arcShape: { id: AffectiveArcShapeId; confidence: number }
  plannedBeats: TimelineAffectivePlannedBeat[]
  measuredSamples: TimelineAffectiveMeasuredSample[]
  diagnostics: TimelineAffectiveDiagnostic[]
  ssmSummary: RawAffectiveSsmSummary | null
  colorTelemetry: RawAffectiveColorTelemetry | null
}

export interface TimelineChoreographyNode {
  id: string
  atSeconds: number
  endSeconds: number
  kind: "motion" | "overlay" | "camera" | "grade" | "vacuum" | "sfx"
  label: string
  clipId?: string
}

export interface TimelineStemBand {
  start: number
  end: number
  drums: number
  bass: number
  melodic: number
  stemShift: string | null
  role: string
}

export interface TimelineKeyframe {
  id: string
  clipId: string
  objectId: string
  animationId: string
  property: string
  /** When multiple properties share the same timestamp on one clip, grouped cleanly into one anchor. */
  properties: string[]
  atSeconds: number
  atFrame: number
  easing: string
  clipLabel: string
  trackRole: string
}

export type ClipKindFallback = "motion" | "video" | "image" | "text" | "sfx" | "visual"

export interface TimelineVisualClip {
  clipId: string
  objectId: string
  /** Cleaned human-readable label (empty string when only a machine ID existed; use `kindFallback` for i18n). */
  label: string
  kindFallback: ClipKindFallback
  objectKind: string
  trackRole: string
  start: number
  end: number
  keyframes: TimelineKeyframe[]
}

export interface TimelineScene {
  sceneId: string
  number: number
  label: string
  intent: string
  visualDescription: string
  visualHighlights: string[]
  narration: string
  start: number
  end: number
  transitionAfter: string | null
  sfxCount: number
}

/** Natural phrase/subtitle cue group aligned strictly to exact timeline [start, end] seconds. */
export interface TimelinePhrase {
  id: string
  start: number
  end: number
  text: string
  words: TimelineWord[]
  wordIndices: number[]
}

/** Adaptive pixel-aware word/micro-phrase cell so timeline word chips never clip into unreadable stubs. */
export interface AdaptiveWordCell {
  id: string
  start: number
  end: number
  text: string
  firstWordIndex: number
  lastWordIndex: number
}

export interface TimelineMusicAct {
  start: number
  end: number
  role: string
  stemShift?: string | null
  energy: number
  drums?: number
  bass?: number
  melodic?: number
}

export interface TimelineVacuum {
  start: number
  end: number
  mode: string
}

export interface TimelineSfxHit {
  clipId: string
  label: string
  start: number
  end: number
}

export type ScriptEventKind = "visual" | "motion" | "vacuum"

/** Restrained inline micro-tag anchored cleanly inside the human-readable Script-as-Timeline. */
export interface TimelineScriptEvent {
  id: string
  kind: ScriptEventKind
  atSeconds: number
  endSeconds: number
  /** Short human label when meaningful; empty string falls back to concise i18n pill label. */
  label: string
  clipId?: string
  objectId?: string
  vacuumMode?: string
}

/** Crisp 2px read-only rhythm tick rendered along the bottom edge of the Emotion X-Ray strip. */
export interface TimelineAccentTick {
  id: string
  atSeconds: number
  kind: "visual" | "sfx"
  label: string
}

/** Compact read-only AE programmatic motion / overlay span for the Cinema Deck top micro-rail. */
export interface TimelineMotionSpan {
  clipId: string
  label: string
  objectKind: string
  start: number
  end: number
  keyframeCount: number
}

export type CraftCueKind = "motion" | "overlay" | "grade" | "cutaway"

/** Human-readable visual craft / motion choreography cue rendered in the AffectUI Director's Score. */
export interface DirectorCraftCue {
  id: string
  clipId: string | null
  objectId: string | null
  clip: TimelineVisualClip | null
  kind: CraftCueKind
  /** Human-readable label (empty only when UI should fall back to localized kind label). */
  label: string
  start: number
  end: number
  row: 0 | 1
  keyframeTimes: number[]
  properties: string[]
  hasSpring: boolean
  stackedLabels: string[]
}

export interface TimelineAudioMix {
  voice: {
    voiceId?: string | null
    speed?: number | null
    emotion?: string | null
    gainDb?: number | null
    pitchSemitones?: number | null
    tone?: string | null
  } | null
  music: {
    title?: string | null
    bpm?: number | null
    key?: string | null
    gainDb?: number | null
    pitchSemitones?: number | null
    tone?: string | null
    duckMode?: string | null
  } | null
  sfx: {
    count: number
    gainDb?: number | null
    pitchSemitones?: number | null
    tone?: string | null
  } | null
}

export interface TimelineCurveAnchor {
  id: string
  kind: "peak" | "flat"
  atSeconds: number
  start: number
  end: number
  /** Normalized 0.0–10.0 emotional tension score at this anchor. */
  score: number
  /** Optional negative delta when planned Director emotion arc exceeds measured tension (e.g. -2.4). */
  deficit?: number | null
}

export interface TimelineSignalComponents {
  story: number[]
  motion: number[]
  music: number[]
  voice: number[]
}

export type TensionBand = "vacuum" | "climax" | "build" | "flat" | "calm" | "outro"

/** Deterministic moment-level telemetry sampled truthfully at any timestamp. */
export interface MomentTelemetry {
  voice: number
  music: number
  sfx: number
  /** Real 0.0–10.0 multimodal tension score sampled from the 5-signal Emotion curve. */
  tensionScore: number
  tensionBand: TensionBand
  /** Real per-signal normalized levels [0..1] for the live 5-channel spine breakdown. */
  components: {
    story: number
    motion: number
    music: number
    voice: number
  }
  /** Real visual breathing clarity [0..1] = 1 - cognitive_load from measured frames (null before render). */
  clarity: number | null
  /** Real local speaking pace (words or CJK tokens per second in ±1.5s window). */
  voicePaceWps: number | null
  stems: { drums: number; bass: number; melodic: number } | null
  inVacuum: boolean
  activeVacuum: TimelineVacuum | null
  activeAct: TimelineMusicAct | null
  activeScene: TimelineScene | null
  nearbySfx: TimelineSfxHit | null
  activeMotionCount: number
  activeMotionLabels: string[]
}

export interface SemanticTimelineData {
  duration: number
  scenes: TimelineScene[]
  words: TimelineWord[]
  /** Natural phrase/cue blocks derived from words (or scene narration fallback) aligned 1:1 on the horizontal timeline. */
  phrases: TimelinePhrase[]
  /** True when the cut contains spoken transcript or narration (pure-visual cuts hide the left script column). */
  hasTranscript: boolean
  visualClips: TimelineVisualClip[]
  /** Programmatic AE motion & short animated overlay spans (excluding full-film base tracks). */
  motionSpans: TimelineMotionSpan[]
  keyframes: TimelineKeyframe[]
  sfxHits: TimelineSfxHit[]
  musicActs: TimelineMusicAct[]
  vacuums: TimelineVacuum[]
  beats: number[]
  bpm: number | null
  musicTitle: string | null
  stemsAvailable: boolean
  /** Voice & music active windows from storyboard audio_windows / clips. */
  voiceWindows: [number, number][]
  musicWindows: [number, number][]
  /** Truthfully sampled [0..1] overall emotion/energy contour from real waveforms, DAW acts, or speech cadence. */
  energyCurve: number[]
  /** Truthfully sampled [0..1] spoken voice density contour (empty when no voice/words exist). */
  voiceCurve: number[]
  /** Truthfully sampled [0..1] music/DAW tension contour carved by real vacuums (empty when no music exists). */
  musicCurve: number[]
  /** Optional smooth planned emotional tension curve [0..1] derived strictly from >=2 authored beats. */
  plannedEnergyCurve: number[]
  /** Optional smooth planned valence curve [-1..+1] derived strictly from >=2 authored beats with valence. */
  plannedValenceCurve: number[]
  /** Unified 2D Affective Model (backend L1 telemetry when available, clean pure-measured client fallback otherwise). */
  affectiveModel: TimelineAffectiveModel
  /** Per-signal normalized [0..1] component curves powering the real-time 4-channel spine breakdown. */
  signalComponents: TimelineSignalComponents
  /** Restrained structural curve anchors (global climax peak & contiguous flat zone when meaningful). */
  curveAnchors: TimelineCurveAnchor[]
  /** Real per-bus acoustic mix settings (gain_db, pitch, tone, duck_mode, voice speed/emotion). */
  audioMix: TimelineAudioMix
  /** Whole-film Story × Emotion dual arc from DirectorLedger. */
  rhythmAxis: string | null
  /** Whole-film visual world style anchor from DirectorLedger. */
  styleAnchor: string | null
  /** Resolved Curated Visual Look anchor when the cut is bound to a look_id. */
  visualLook: TimelineVisualLook | null
  /** Unified Director's Score beats (Story × Emotion × Sub-Beats × Soundscape per beat). */
  directorBeats: TimelineDirectorBeat[]
  /** De-duplicated vertical choreography sync markers for Horizon top seam & Script margin anchors. */
  choreographyNodes: TimelineChoreographyNode[]
  /** Contiguous 4-stem bands for the 3px monochrome DAW micro-barcode under the Bipolar Horizon. */
  stemBands: TimelineStemBand[]
  /** Restrained, de-duplicated editorial markers (B-roll / floating cards / vacuum stops) for the script stream. */
  scriptEvents: TimelineScriptEvent[]
  /** Read-only rhythm accent ticks along the bottom edge of the slim Emotion X-Ray strip. */
  accentTicks: TimelineAccentTick[]
  /** Optional high-resolution (25Hz) raw RMS waveform map & aligned tracks for live Mix Dock metering. */
  rawWaveforms?: Readonly<Record<string, RawWaveformEnvelope>>
  alignedAudioTracks?: readonly AlignedAudioTrack[]
}

const ROLE_ENERGY: Record<string, number> = {
  silent: 0.04,
  calm: 0.24,
  sparse_intro: 0.28,
  intro: 0.28,
  voice_pocket: 0.3,
  resolve: 0.34,
  outro: 0.3,
  clean_outro: 0.28,
  low: 0.28,
  verse: 0.48,
  medium: 0.56,
  bridge: 0.62,
  build: 0.7,
  tension_build: 0.74,
  groove: 0.72,
  high: 0.86,
  chorus: 0.88,
  drop: 0.94,
  climax: 0.96,
}

const MACHINE_ID_RE =
  /^(?:(?:obj|clip|seq|prog|node|anim|scene|track|asset|snap|layer|el|sfx|bgm|aud|vid|img)[_-][a-z0-9_-]{3,}|[0-9a-f]{8,}|[0-9a-f]{8}-[0-9a-f-]{27,})$/i

const CJK_CHAR_RE = /[\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af\uff00-\uffef]/

export function isMachineId(text: string | null | undefined): boolean {
  if (!text) return true
  const trimmed = text.trim()
  if (!trimmed) return true
  if (MACHINE_ID_RE.test(trimmed)) return true
  if (/^[a-z]{2,5}_[a-z0-9_]{6,}$/i.test(trimmed) && /[0-9]/.test(trimmed)) return true
  return false
}

function kindFallbackFor(objectKind: string, trackRole: string): ClipKindFallback {
  if (trackRole === "effect" || trackRole === "sfx" || trackRole === "foley") return "sfx"
  if (objectKind === "program") return "motion"
  if (objectKind === "video") return "video"
  if (objectKind === "image") return "image"
  if (objectKind === "text" || trackRole === "caption" || trackRole === "title") return "text"
  return "visual"
}

function cleanHumanLabel(clip: RawStoryboardClip): string {
  const candidates = [
    clip.label,
    clip.clip?.object?.label,
    clip.text,
    clip.clip?.object?.text,
  ]
  for (const raw of candidates) {
    if (typeof raw !== "string") continue
    const cleaned = raw.trim().replace(/\s+/g, " ")
    if (cleaned && !isMachineId(cleaned)) {
      return cleaned.slice(0, 40)
    }
  }
  return ""
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function formatCompactStamp(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0)
  const mins = Math.floor(safe / 60)
  const rem = safe - mins * 60
  const whole = Math.floor(rem)
  const tenths = Math.round((rem - whole) * 10)
  if (tenths > 0 && tenths < 10) {
    return `${mins}:${String(whole).padStart(2, "0")}.${tenths}`
  }
  const rounded = tenths === 10 ? whole + 1 : whole
  return `${mins}:${String(rounded).padStart(2, "0")}`
}

export function joinTimelineWords(words: TimelineWord[]): string {
  let out = ""
  for (let i = 0; i < words.length; i++) {
    const token = words[i].text.trim()
    if (!token) continue
    if (out) {
      const prevLast = out[out.length - 1]
      const nextFirst = token[0]
      const needsSpace =
        !CJK_CHAR_RE.test(prevLast) &&
        !CJK_CHAR_RE.test(nextFirst) &&
        !/^[,.;:!?)\]}]/.test(nextFirst)
      if (needsSpace) out += " "
    }
    out += token
  }
  return out
}

/** Extract clean spoken words covered by a time span [start, end], used symmetrically by Script & Rhythm Strip drags. */
export function extractSnippetForRange(
  words: TimelineWord[],
  start: number,
  end: number,
  maxChars = 32,
): string | undefined {
  if (!words.length || end <= start) return undefined
  const covered = words.filter((w) => {
    const mid = (w.start + w.end) / 2
    return (mid >= start - 0.04 && mid <= end + 0.04) || (w.end > start + 0.05 && w.start < end - 0.05)
  })
  if (!covered.length) return undefined
  const joined = joinTimelineWords(covered).trim()
  if (!joined) return undefined
  return joined.length > maxChars ? `${joined.slice(0, maxChars)}…` : joined
}

function sampleEnvelopeAt(
  envelope: RawWaveformEnvelope | undefined,
  sourceSecond: number,
): number | null {
  if (!envelope?.rms || envelope.rms.length === 0) return null
  const step = typeof envelope.step_s === "number" && envelope.step_s > 0 ? envelope.step_s : 0.04
  const exact = sourceSecond / step
  const i0 = Math.floor(exact)
  if (i0 < 0 || i0 >= envelope.rms.length) return null
  const i1 = Math.min(envelope.rms.length - 1, i0 + 1)
  const frac = exact - i0
  const v0 = envelope.rms[i0]
  const v1 = envelope.rms[i1]
  if (typeof v0 !== "number" || !Number.isFinite(v0)) return null
  const interp = typeof v1 === "number" && Number.isFinite(v1) ? v0 + (v1 - v0) * frac : v0
  return clamp(interp, 0, 1)
}

interface AlignedAudioTrack {
  snapshotId: string
  role: "music" | "voice"
  start: number
  end: number
  sourceIn: number
  weight: number
}

function normalizeCurve(raw: number[], smooth = true): number[] {
  let maxVal = 0
  for (const v of raw) {
    if (v > maxVal) maxVal = v
  }
  if (maxVal <= 0.001) return []
  if (!smooth) {
    return raw.map((v) => clamp(v / maxVal, 0, 1))
  }
  return raw.map((_, i) => {
    const a = raw[Math.max(0, i - 2)]
    const b = raw[Math.max(0, i - 1)]
    const c = raw[i]
    const d = raw[Math.min(raw.length - 1, i + 1)]
    const e = raw[Math.min(raw.length - 1, i + 2)]
    const smoothed = a * 0.1 + b * 0.2 + c * 0.4 + d * 0.2 + e * 0.1
    return clamp(smoothed / maxVal, 0.04, 1)
  })
}

function buildVoiceCurve(
  duration: number,
  waveforms: Record<string, RawWaveformEnvelope> | undefined,
  alignedTracks: AlignedAudioTrack[],
  words: TimelineWord[],
  voiceWindows: [number, number][],
  bins = 120,
): number[] {
  if (duration <= 0) return []
  const voiceTracks = alignedTracks.filter(
    (tr) => tr.role === "voice" && waveforms?.[tr.snapshotId]?.rms?.length,
  )
  if (!voiceTracks.length && !words.length && !voiceWindows.length) return []

  const raw: number[] = []
  const binHalf = Math.max(0.18, duration / bins)
  for (let i = 0; i < bins; i++) {
    const t = ((i + 0.5) / bins) * duration
    let level = 0
    for (const tr of voiceTracks) {
      if (t >= tr.start && t <= tr.end) {
        const sampled = sampleEnvelopeAt(waveforms?.[tr.snapshotId], tr.sourceIn + (t - tr.start))
        if (sampled !== null) level = Math.max(level, sampled)
      }
    }
    if (level === 0 && words.length > 0) {
      const speaking = words.some((w) => t >= w.start - 0.03 && t <= w.end + 0.03)
      if (speaking) {
        const local = words.filter((w) => w.end >= t - binHalf * 1.1 && w.start <= t + binHalf * 1.1)
        level = clamp(0.32 + local.length * 0.14, 0.32, 0.92)
      }
    } else if (level === 0 && voiceWindows.length > 0) {
      if (voiceWindows.some(([a, b]) => t >= a && t <= b)) level = 0.48
    }
    raw.push(level)
  }
  return normalizeCurve(raw, false)
}

function buildMusicCurve(
  duration: number,
  waveforms: Record<string, RawWaveformEnvelope> | undefined,
  alignedTracks: AlignedAudioTrack[],
  musicActs: TimelineMusicAct[],
  vacuums: TimelineVacuum[],
  musicWindows: [number, number][],
  bins = 120,
): number[] {
  if (duration <= 0) return []
  const musicTracks = alignedTracks.filter(
    (tr) => tr.role === "music" && waveforms?.[tr.snapshotId]?.rms?.length,
  )
  if (!musicTracks.length && !musicActs.length && !musicWindows.length) return []

  const raw: number[] = []
  for (let i = 0; i < bins; i++) {
    const t = ((i + 0.5) / bins) * duration
    let level = 0
    for (const tr of musicTracks) {
      if (t >= tr.start && t <= tr.end) {
        const sampled = sampleEnvelopeAt(waveforms?.[tr.snapshotId], tr.sourceIn + (t - tr.start))
        if (sampled !== null) level = Math.max(level, sampled)
      }
    }
    if (level === 0 && musicActs.length > 0) {
      const act = musicActs.find((a) => t >= a.start && t <= a.end)
      if (act) level = act.energy
    }
    if (level === 0 && musicWindows.some(([a, b]) => t >= a && t <= b)) {
      level = 0.34
    }
    if (vacuums.some((v) => t >= v.start && t <= v.end)) {
      level *= 0.08
    }
    raw.push(level)
  }
  return normalizeCurve(raw, true)
}

function buildMotionSpans(
  visualClips: TimelineVisualClip[],
  duration: number,
): TimelineMotionSpan[] {
  const spans: TimelineMotionSpan[] = []
  for (const clip of visualClips) {
    const span = clip.end - clip.start
    if (span < 0.12) continue
    if (clip.objectKind === "text" || clip.trackRole === "caption" || clip.trackRole === "title") {
      continue
    }
    const isProgram = clip.objectKind === "program"
    const isAnimatedOverlay =
      (clip.trackRole === "overlay" || clip.keyframes.length > 0) &&
      !(duration > 4 && span >= duration * 0.85)
    if (!isProgram && !isAnimatedOverlay) continue
    spans.push({
      clipId: clip.clipId,
      label: clip.label,
      objectKind: clip.objectKind,
      start: clip.start,
      end: clip.end,
      keyframeCount: clip.keyframes.length,
    })
  }
  return spans.sort((a, b) => a.start - b.start || a.end - b.end)
}

/**
 * Sample truthful moment-level audio/DAW/motion telemetry at `seconds`.
 * Uses real waveform curves, DAW stem faders, SFX hit timestamps, and active visual clips—never fake sine waves.
 */
export function sampleMomentTelemetry(
  data: SemanticTimelineData,
  seconds: number,
): MomentTelemetry {
  const duration = Math.max(0, data.duration)
  const ratio = duration > 0 ? clamp(seconds / duration, 0, 0.9999) : 0
  const sampleAt = (curve: number[]) => {
    if (curve.length === 0) return 0
    if (curve.length === 1) return curve[0]
    const exact = ratio * (curve.length - 1)
    const i0 = Math.floor(exact)
    const i1 = Math.min(curve.length - 1, i0 + 1)
    const f = exact - i0
    return curve[i0] + (curve[i1] - curve[i0]) * f
  }

  const activeVacuum =
    data.vacuums.find((v) => seconds >= v.start && seconds <= v.end) ?? null
  const activeAct =
    data.musicActs.find((a) => seconds >= a.start && seconds <= a.end) ?? null
  const activeScene =
    data.scenes.find((s) => seconds >= s.start && seconds <= s.end) ?? null

  // 1) High-resolution (25Hz) real RMS voice metering -> syllable envelope fallback -> voiceCurve
  let voice = 0
  let usedRawVoice = false
  if (data.alignedAudioTracks?.length && data.rawWaveforms) {
    for (const tr of data.alignedAudioTracks) {
      if (tr.role !== "voice") continue
      if (seconds >= tr.start && seconds <= tr.end) {
        const s = sampleEnvelopeAt(data.rawWaveforms[tr.snapshotId], tr.sourceIn + (seconds - tr.start))
        if (s !== null) {
          usedRawVoice = true
          voice = Math.max(voice, clamp(Math.pow(s, 0.65) * 1.15, 0, 1))
        }
      }
    }
  }
  const hasVoiceAudio = Boolean(
    data.audioMix.voice ||
      data.voiceWindows.length > 0 ||
      data.alignedAudioTracks?.some((tr) => tr.role === "voice"),
  )
  if (!usedRawVoice && hasVoiceAudio) {
    if (data.words.length > 0) {
      const activeWord = data.words.find((w) => seconds >= w.start && seconds <= w.end)
      if (activeWord) {
        const span = Math.max(0.06, activeWord.end - activeWord.start)
        const pos = clamp((seconds - activeWord.start) / span, 0, 1)
        const arch = Math.sin(pos * Math.PI)
        const base = activeWord.emphasis ? 0.48 : 0.3
        const peak = activeWord.emphasis ? 0.96 : 0.78
        voice = clamp(base + arch * (peak - base), 0, 1)
      } else {
        voice = 0
      }
    } else {
      voice = sampleAt(data.voiceCurve)
    }
  }

  // 2) High-resolution (25Hz) real RMS music metering -> beat-pulsed musicCurve / act fallback
  let musicRaw = 0
  let usedRawMusic = false
  if (data.alignedAudioTracks?.length && data.rawWaveforms) {
    for (const tr of data.alignedAudioTracks) {
      if (tr.role !== "music") continue
      if (seconds >= tr.start && seconds <= tr.end) {
        const s = sampleEnvelopeAt(data.rawWaveforms[tr.snapshotId], tr.sourceIn + (seconds - tr.start))
        if (s !== null) {
          usedRawMusic = true
          musicRaw = Math.max(musicRaw, clamp(Math.pow(s, 0.68) * 1.12, 0, 1))
        }
      }
    }
  }
  if (!usedRawMusic) {
    musicRaw = data.musicCurve.length > 0 ? sampleAt(data.musicCurve) : activeAct?.energy ?? 0
    if (musicRaw > 0.04 && data.beats.length > 0 && !activeVacuum) {
      let beatPulse = 0
      for (const b of data.beats) {
        const dt = seconds - b
        if (dt >= 0 && dt <= 0.35) {
          const p = Math.exp(-dt * 8.5)
          if (p > beatPulse) beatPulse = p
        }
      }
      const drumWeight = activeAct?.drums ?? 0.65
      musicRaw = clamp(musicRaw * (0.76 + 0.38 * beatPulse * (0.4 + drumWeight * 0.6)), 0, 1)
    }
  }
  const music = activeVacuum ? musicRaw * 0.08 : musicRaw

  // Sharp realistic attack/decay envelope around real SFX impact timestamps.
  let sfx = 0
  let nearbySfx: TimelineSfxHit | null = null
  let bestSfxDist = 0.55
  for (const hit of data.sfxHits) {
    const dt = seconds - hit.start
    if (dt >= -0.04 && dt <= 0.45) {
      const pulse = dt < 0 ? 1 + dt / 0.04 : Math.exp(-dt * 5.2)
      if (pulse > sfx) sfx = pulse
    }
    const dist = Math.abs(seconds - hit.start)
    if (dist < bestSfxDist) {
      bestSfxDist = dist
      nearbySfx = hit
    }
  }

  let stems: { drums: number; bass: number; melodic: number } | null = null
  if (activeAct || data.stemsAvailable || data.musicActs.length > 0) {
    const baseEnergy = activeAct?.energy ?? music
    const drums = activeVacuum ? 0 : clamp(activeAct?.drums ?? baseEnergy * 0.92, 0, 1)
    const bass = activeVacuum ? 0 : clamp(activeAct?.bass ?? baseEnergy * 0.78, 0, 1)
    const melodic = activeVacuum ? 0 : clamp(activeAct?.melodic ?? baseEnergy * 0.84, 0, 1)
    stems = { drums, bass, melodic }
  }

  const activeMotions = data.motionSpans.filter(
    (m) => seconds >= m.start - 0.03 && seconds <= m.end + 0.03,
  )

  const energySample =
    data.energyCurve.length > 0
      ? sampleAt(data.energyCurve)
      : data.musicCurve.length > 0
        ? sampleAt(data.musicCurve)
        : Math.max(voice, music, sfx)
  const tensionRaw = activeVacuum ? Math.min(energySample, 0.12) : energySample
  const tensionScore = Math.round(clamp(tensionRaw * 10, 0.2, 10) * 10) / 10
  const inFlatAnchor = data.curveAnchors.some(
    (a) => a.kind === "flat" && seconds >= a.start && seconds <= a.end,
  )
  const isOutroTail = duration >= 6 && ratio >= 0.86
  const isInterior = duration >= 6 && ratio > 0.12 && ratio < 0.86
  const tensionBand: TensionBand = activeVacuum
    ? "vacuum"
    : tensionScore >= 7.5
      ? "climax"
      : tensionScore >= 5.2
        ? "build"
        : isOutroTail
          ? "outro"
          : inFlatAnchor || (isInterior && tensionScore <= 3.8)
            ? "flat"
            : "calm"

  let voicePaceWps: number | null = null
  if (data.words.length > 0) {
    const winStart = Math.max(0, seconds - 1.5)
    const winEnd = Math.min(duration || seconds + 1.5, seconds + 1.5)
    const span = Math.max(0.5, winEnd - winStart)
    const count = data.words.filter((w) => w.end >= winStart && w.start <= winEnd).length
    if (count > 0) {
      voicePaceWps = Math.round((count / span) * 10) / 10
    }
  }

  let clarity: number | null = null
  const measured = data.affectiveModel.measuredSamples
  if (measured.length > 0) {
    let cog = measured[0].cognitiveLoad
    if (seconds <= measured[0].t) {
      cog = measured[0].cognitiveLoad
    } else if (seconds >= measured[measured.length - 1].t) {
      cog = measured[measured.length - 1].cognitiveLoad
    } else {
      let lo = 0
      let hi = measured.length - 2
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1
        if (measured[mid].t <= seconds) lo = mid
        else hi = mid - 1
      }
      const a = measured[lo]
      const b = measured[lo + 1]
      const span = Math.max(1e-4, b.t - a.t)
      const f = clamp((seconds - a.t) / span, 0, 1)
      cog = a.cognitiveLoad + (b.cognitiveLoad - a.cognitiveLoad) * f
    }
    clarity = clamp(1 - cog, 0, 1)
  }

  return {
    voice,
    music,
    sfx: clamp(sfx, 0, 1),
    tensionScore,
    tensionBand,
    components: {
      story: activeVacuum ? 0 : sampleAt(data.signalComponents.story),
      motion: activeVacuum ? 0 : sampleAt(data.signalComponents.motion),
      music: activeVacuum ? 0 : sampleAt(data.signalComponents.music) || music,
      voice: activeVacuum ? 0 : sampleAt(data.signalComponents.voice) || voice,
    },
    clarity,
    voicePaceWps,
    stems,
    inVacuum: Boolean(activeVacuum),
    activeVacuum,
    activeAct,
    activeScene,
    nearbySfx,
    activeMotionCount: activeMotions.length,
    activeMotionLabels: activeMotions.map((m) => m.label).filter(Boolean).slice(0, 3),
  }
}

/**
 * Derive at most 2 restrained structural anchors from the measured Emotion curve:
 * - Global peak (when real physical dynamic contrast exists: peak >= 0.35 & peak - median >= 0.14)
 * - Biggest Plan-vs-Actual deficit trough (when planned curve exceeds measured by >= 0.16 over >= 2.2s),
 *   falling back to the longest contiguous interior flat pocket when no planned deficit exists.
 */
function buildCurveAnchors(
  duration: number,
  energyCurve: number[],
  vacuums: TimelineVacuum[],
  plannedEnergyCurve: number[] = [],
): TimelineCurveAnchor[] {
  if (duration < 6 || energyCurve.length < 16) return []
  const n = energyCurve.length
  const sorted = [...energyCurve].sort((a, b) => a - b)
  const median = sorted[Math.floor(n / 2)]

  let peakIdx = -1
  let peakVal = -1
  for (let i = 0; i < n; i++) {
    const t = ((i + 0.5) / n) * duration
    const inVac = vacuums.some((v) => t >= v.start - 0.12 && t <= v.end + 0.12)
    if (inVac) continue
    if (energyCurve[i] > peakVal) {
      peakVal = energyCurve[i]
      peakIdx = i
    }
  }

  const anchors: TimelineCurveAnchor[] = []
  if (peakIdx >= 0 && peakVal >= 0.35 && peakVal - median >= 0.14) {
    const peakTime = ((peakIdx + 0.5) / n) * duration
    anchors.push({
      id: "anchor:peak",
      kind: "peak",
      atSeconds: peakTime,
      start: Math.max(0, peakTime - 0.8),
      end: Math.min(duration, peakTime + 0.8),
      score: Math.round(clamp(peakVal * 10, 0.5, 10) * 10) / 10,
    })
  }

  // Priority A: Biggest contiguous Plan-vs-Actual hatched deficit stretch (directly explains the hatch!)
  let addedFlatOrDeficit = false
  if (plannedEnergyCurve.length >= 2) {
    const alignedPlan = resampleCurve(plannedEnergyCurve, n)
    const minDeficitBins = Math.max(3, Math.ceil((Math.max(2.2, duration * 0.06) / duration) * n))
    const edgeSkip = Math.max(1, Math.floor(n * 0.03))
    let bestArea = 0
    let bestLo = -1
    let bestHi = -1
    let runStart = -1

    const flushDeficit = (endIdx: number) => {
      if (runStart < 0) return
      const len = endIdx - runStart
      if (len >= minDeficitBins) {
        let area = 0
        for (let j = runStart; j < endIdx; j++) {
          area += Math.max(0, alignedPlan[j] - energyCurve[j])
        }
        if (area > bestArea) {
          bestArea = area
          bestLo = runStart
          bestHi = endIdx
        }
      }
      runStart = -1
    }

    for (let i = edgeSkip; i < n - edgeSkip; i++) {
      const t = ((i + 0.5) / n) * duration
      const inVac = vacuums.some((v) => t >= v.start - 0.15 && t <= v.end + 0.15)
      const gap = alignedPlan[i] - energyCurve[i]
      if (!inVac && gap >= 0.16) {
        if (runStart < 0) runStart = i
      } else {
        flushDeficit(i)
      }
    }
    flushDeficit(n - edgeSkip)

    if (bestLo >= 0 && bestHi > bestLo) {
      // Anchor the marker at the deepest deficit trough, but report window-mean gap
      // so Horizon deficit matches Pacing Notes' act-mean delta scale cleanly.
      let deepIdx = Math.floor((bestLo + bestHi) / 2)
      let deepGap = -1
      let gapSum = 0
      for (let j = bestLo; j < bestHi; j++) {
        const g = Math.max(0, alignedPlan[j] - energyCurve[j])
        gapSum += g
        if (g > deepGap) {
          deepGap = g
          deepIdx = j
        }
      }
      const meanGap = gapSum / Math.max(1, bestHi - bestLo)
      const start = (bestLo / n) * duration
      const end = (bestHi / n) * duration
      const atSeconds = ((deepIdx + 0.5) / n) * duration
      const collidesWithPeak = anchors.some((a) => Math.abs(a.atSeconds - atSeconds) / duration < 0.06)
      if (!collidesWithPeak && meanGap >= 0.16) {
        anchors.push({
          id: "anchor:flat",
          kind: "flat",
          atSeconds,
          start,
          end,
          score: Math.round(clamp(energyCurve[deepIdx] * 10, 0.5, 10) * 10) / 10,
          deficit: -Math.round(meanGap * 100) / 10,
        })
        addedFlatOrDeficit = true
      }
    }
  }

  // Priority B: Longest contiguous interior flat pocket (pure-measured fallback when no planned deficit)
  if (!addedFlatOrDeficit) {
    const minBins = Math.max(4, Math.ceil((Math.max(3.0, duration * 0.09) / duration) * n))
    const edgeSkip = Math.max(2, Math.floor(n * 0.05))
    let bestLo = -1
    let bestHi = -1
    let runStart = -1

    const flushRun = (endIdx: number) => {
      if (runStart < 0) return
      const len = endIdx - runStart
      if (len >= minBins && len > bestHi - bestLo) {
        let loVal = 1
        let hiVal = 0
        for (let j = runStart; j < endIdx; j++) {
          if (energyCurve[j] < loVal) loVal = energyCurve[j]
          if (energyCurve[j] > hiVal) hiVal = energyCurve[j]
        }
        if (hiVal - loVal <= 0.26) {
          bestLo = runStart
          bestHi = endIdx
        }
      }
      runStart = -1
    }

    for (let i = edgeSkip; i < n - edgeSkip; i++) {
      const t = ((i + 0.5) / n) * duration
      const inVac = vacuums.some((v) => t >= v.start - 0.15 && t <= v.end + 0.15)
      const isLowFlat = !inVac && energyCurve[i] <= 0.48 && energyCurve[i] <= Math.max(0.42, median + 0.06)
      if (isLowFlat) {
        if (runStart < 0) runStart = i
      } else {
        flushRun(i)
      }
    }
    flushRun(n - edgeSkip)

    if (bestLo >= 0 && bestHi > bestLo) {
      const start = (bestLo / n) * duration
      const end = (bestHi / n) * duration
      const mid = (start + end) / 2
      let avg = 0
      for (let j = bestLo; j < bestHi; j++) avg += energyCurve[j]
      avg /= bestHi - bestLo
      let deficit: number | null = null
      if (plannedEnergyCurve.length >= 2) {
        const pIdx = clamp(Math.floor((mid / duration) * plannedEnergyCurve.length), 0, plannedEnergyCurve.length - 1)
        const plannedAtMid = plannedEnergyCurve[pIdx]
        if (plannedAtMid - avg >= 0.12) {
          deficit = -Math.round((plannedAtMid - avg) * 100) / 10
        }
      }
      const collidesWithPeak = anchors.some((a) => Math.abs(a.atSeconds - mid) / duration < 0.08)
      if (!collidesWithPeak) {
        anchors.push({
          id: "anchor:flat",
          kind: "flat",
          atSeconds: mid,
          start,
          end,
          score: Math.round(clamp(avg * 10, 0.5, 10) * 10) / 10,
          deficit,
        })
      }
    }
  }

  return anchors
}

const REAGAN_ARC_TEMPLATES: ReadonlyArray<{ id: Exclude<AffectiveArcShapeId, "steady">; profile: readonly number[] }> = [
  { id: "rags_to_riches", profile: [0.15, 0.22, 0.3, 0.38, 0.46, 0.54, 0.62, 0.7, 0.78, 0.85, 0.9, 0.95] },
  { id: "tragedy", profile: [0.92, 0.86, 0.8, 0.72, 0.64, 0.56, 0.48, 0.4, 0.32, 0.25, 0.2, 0.15] },
  { id: "man_in_a_hole", profile: [0.64, 0.54, 0.4, 0.26, 0.18, 0.22, 0.34, 0.5, 0.68, 0.82, 0.9, 0.86] },
  { id: "icarus", profile: [0.22, 0.32, 0.46, 0.64, 0.82, 0.94, 0.88, 0.72, 0.54, 0.38, 0.26, 0.2] },
  { id: "cinderella", profile: [0.24, 0.42, 0.64, 0.74, 0.56, 0.32, 0.26, 0.42, 0.64, 0.84, 0.94, 0.92] },
  { id: "oedipus", profile: [0.76, 0.58, 0.36, 0.24, 0.38, 0.62, 0.78, 0.68, 0.5, 0.34, 0.22, 0.18] },
]

const VALID_ARC_SHAPE_IDS = new Set<AffectiveArcShapeId>([
  "man_in_a_hole",
  "cinderella",
  "rags_to_riches",
  "icarus",
  "tragedy",
  "oedipus",
  "steady",
])

/**
 * Classify a 1D emotional energy/arousal contour into Reagan's 6 canonical story arcs + `steady`.
 */
export function classifyAffectiveArcShape(
  curve: readonly number[],
): { id: AffectiveArcShapeId; confidence: number } {
  if (curve.length < 3) return { id: "steady", confidence: 0.5 }
  const sampled = resampleCurve(curve, 12)
  let minV = Infinity
  let maxV = -Infinity
  let mean = 0
  for (const v of sampled) {
    if (v < minV) minV = v
    if (v > maxV) maxV = v
    mean += v
  }
  mean /= sampled.length
  if (maxV - minV < 0.13) {
    return { id: "steady", confidence: 0.76 }
  }

  let bestId: AffectiveArcShapeId = "steady"
  let bestCorr = -Infinity
  for (const tpl of REAGAN_ARC_TEMPLATES) {
    const tMean = tpl.profile.reduce((acc, v) => acc + v, 0) / tpl.profile.length
    let num = 0
    let denA = 0
    let denB = 0
    for (let i = 0; i < sampled.length; i++) {
      const da = sampled[i] - mean
      const db = tpl.profile[i] - tMean
      num += da * db
      denA += da * da
      denB += db * db
    }
    const denom = Math.sqrt(denA * denB)
    const corr = denom > 1e-6 ? num / denom : 0
    if (corr > bestCorr) {
      bestCorr = corr
      bestId = tpl.id
    }
  }
  if (bestCorr < 0.3) {
    return { id: "steady", confidence: 0.52 }
  }
  return {
    id: bestId,
    confidence: Math.round(clamp(0.45 + bestCorr * 0.52, 0.45, 0.98) * 100) / 100,
  }
}

/**
 * Pure Measured Multimodal Emotion Tension Curve (100% uncontaminated Actual — NEVER reads planned
 * `directorBeats.emotionEnergy` or `storyRole` priors!).
 * Consumes backend L1 `affective_model.measured_samples` directly when present, otherwise fuses
 * pure physical/signal channels (Motion/Cut + Music/SFX + Voice + Real Emphasis Words + 0ms Vacuum).
 */
function buildEnergyCurve(
  duration: number,
  waveforms: Record<string, RawWaveformEnvelope> | undefined,
  alignedTracks: AlignedAudioTrack[],
  musicActs: TimelineMusicAct[],
  vacuums: TimelineVacuum[],
  words: TimelineWord[],
  sfxHits: TimelineSfxHit[],
  voiceWindows: [number, number][],
  musicWindows: [number, number][],
  choreographyNodes: TimelineChoreographyNode[] = [],
  keyframes: TimelineKeyframe[] = [],
  scenes: TimelineScene[] = [],
  backendMeasuredSamples?: readonly RawAffectiveMeasuredSample[],
  physicalTurnsS: readonly number[] = [],
  bins = 120,
): { curve: number[]; components: TimelineSignalComponents } {
  const emptyComponents: TimelineSignalComponents = { story: [], motion: [], music: [], voice: [] }
  if (duration <= 0) return { curve: [], components: emptyComponents }
  const usableTracks = alignedTracks.filter((tr) => waveforms?.[tr.snapshotId]?.rms?.length)
  const motionNodes = choreographyNodes.filter((n) => n.kind !== "vacuum")
  const hasBackendMeasured = Boolean(backendMeasuredSamples && backendMeasuredSamples.length >= 4)
  const hasRealSignals = Boolean(
    hasBackendMeasured ||
      usableTracks.length ||
      musicActs.length ||
      words.length ||
      sfxHits.length ||
      voiceWindows.length ||
      musicWindows.length ||
      motionNodes.length ||
      keyframes.length ||
      scenes.length > 1,
  )
  if (!hasRealSignals) return { curve: [], components: emptyComponents }

  const raw: number[] = []
  const rawStory: number[] = []
  const rawMotion: number[] = []
  const rawMusic: number[] = []
  const rawVoice: number[] = []
  let maxVal = 0
  const binHalf = Math.max(0.25, duration / bins)
  const cutBoundaries = scenes.slice(1).map((s) => s.start)
  const structuralTurns = [...physicalTurnsS, ...cutBoundaries]

  const sortedMeasured = hasBackendMeasured
    ? [...backendMeasuredSamples!].sort((a, b) => a.t - b.t)
    : null
  const hasBackendStory = Boolean(
    sortedMeasured?.some((s) => typeof s.story === "number" && Number.isFinite(s.story)),
  )
  const sampleBackendAt = (t: number, field: "arousal" | "motion" | "motion_norm" | "story"): number => {
    if (!sortedMeasured || sortedMeasured.length === 0) return 0
    const pick = (s: RawAffectiveMeasuredSample) => {
      if (field === "motion_norm") {
        const mn = s.motion_norm
        if (typeof mn === "number" && Number.isFinite(mn)) return clamp(mn, 0, 1)
        return clamp(s.motion * 2.5, 0, 1)
      }
      const v = s[field]
      return typeof v === "number" && Number.isFinite(v) ? clamp(v, 0, 1) : 0
    }
    if (t <= sortedMeasured[0].t) return pick(sortedMeasured[0])
    const last = sortedMeasured[sortedMeasured.length - 1]
    if (t >= last.t) return pick(last)
    let lo = 0
    let hi = sortedMeasured.length - 2
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (sortedMeasured[mid].t <= t) lo = mid
      else hi = mid - 1
    }
    const a = sortedMeasured[lo]
    const b = sortedMeasured[lo + 1]
    const span = Math.max(1e-4, b.t - a.t)
    const f = clamp((t - a.t) / span, 0, 1)
    return clamp(pick(a) + (pick(b) - pick(a)) * f, 0, 1)
  }
  const sampleBackendValenceAt = (t: number): number => {
    if (!sortedMeasured || sortedMeasured.length === 0) return 0
    if (t <= sortedMeasured[0].t) return clamp(sortedMeasured[0].valence, -1, 1)
    const last = sortedMeasured[sortedMeasured.length - 1]
    if (t >= last.t) return clamp(last.valence, -1, 1)
    let lo = 0
    let hi = sortedMeasured.length - 2
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (sortedMeasured[mid].t <= t) lo = mid
      else hi = mid - 1
    }
    const a = sortedMeasured[lo]
    const b = sortedMeasured[lo + 1]
    const span = Math.max(1e-4, b.t - a.t)
    const f = clamp((t - a.t) / span, 0, 1)
    return clamp(a.valence + (b.valence - a.valence) * f, -1, 1)
  }

  const hasSpeechChannel = words.length > 0 || voiceWindows.length > 0
  let prevFallbackValence: number | null = null
  for (let i = 0; i < bins; i++) {
    const t = ((i + 0.5) / bins) * duration

    // 1) Pure-Physical Narrative Drive (Story): 100% co-sourced with backend L1 `story` when present,
    //    otherwise adaptive pure-physical fallback (voiced vs pure-visual). ZERO Plan contamination.
    let storyScore = 0
    if (sortedMeasured && hasBackendStory) {
      storyScore = sampleBackendAt(t, "story")
    } else {
      let speechFlow = 0
      if (words.length > 0) {
        let weightedWords = 0
        let accentNear = false
        for (const w of words) {
          const wt = (w.start + w.end) * 0.5
          if (Math.abs(wt - t) <= 1.0) {
            const txt = w.text.trim()
            const isCjk = /[\u4e00-\u9fff]/.test(txt)
            weightedWords += isCjk ? 0.55 : 1.0
          }
          if (
            Math.abs(wt - t) <= 0.55 &&
            (w.emphasis || /[!?！？]$/.test(w.text.trim()))
          ) {
            accentNear = true
          }
        }
        const wordRateNorm = clamp(weightedWords / 2.0 / 4.2, 0, 1)
        speechFlow = accentNear ? Math.max(wordRateNorm, 0.72) : wordRateNorm
      }
      let minTurnDist = 99
      for (const turnS of structuralTurns) {
        const d = Math.abs(turnS - t)
        if (d < minTurnDist) minTurnDist = d
      }
      const turnImpulse = Math.max(0, 1 - minTurnDist / 1.6)
      let valenceShiftDrive = 0
      if (sortedMeasured) {
        const valNow = sampleBackendValenceAt(t)
        const valDelta = prevFallbackValence !== null ? Math.abs(valNow - prevFallbackValence) : 0
        prevFallbackValence = valNow
        valenceShiftDrive = clamp(valDelta * 2.2 + Math.abs(valNow) * 0.2, 0, 1)
      }
      storyScore = hasSpeechChannel
        ? clamp(0.45 * speechFlow + 0.3 * turnImpulse + 0.25 * valenceShiftDrive, 0, 1)
        : clamp(0.55 * turnImpulse + 0.45 * valenceShiftDrive, 0, 1)
    }

    // 2) Motion & Cut Choreography: use backend normalized motion_norm (exact scale used in arousal)
    let motionScore = sortedMeasured ? sampleBackendAt(t, "motion_norm") : 0
    if (!sortedMeasured) {
      let localMotionHits = 0
      for (const node of motionNodes) {
        if (t >= node.atSeconds - 0.55 && t <= Math.max(node.endSeconds, node.atSeconds) + 0.55) {
          localMotionHits += 1
        }
      }
      for (const kf of keyframes) {
        if (Math.abs(kf.atSeconds - t) <= 0.65) {
          localMotionHits += 1
        }
      }
      if (localMotionHits > 0) {
        motionScore = clamp(0.38 + (localMotionHits - 1) * 0.18, 0.38, 0.94)
      }
      if (scenes.length > 1) {
        const activeScene = scenes.find((s) => t >= s.start && t <= s.end)
        if (activeScene) {
          const span = Math.max(0.4, activeScene.end - activeScene.start)
          if (span < 3.6) {
            motionScore = Math.max(motionScore, clamp((3.8 - span) / 3.2, 0.18, 0.62))
          }
        }
        if (cutBoundaries.some((cut) => Math.abs(cut - t) <= Math.max(0.32, binHalf))) {
          motionScore = clamp(Math.max(motionScore + 0.22, 0.58), 0, 0.95)
        }
      }
    }

    // 3) Music & Soundscape: real decoded RMS waveform -> music acts -> music windows
    let musicScore = 0
    for (const tr of usableTracks) {
      if (tr.role === "voice") continue
      if (t >= tr.start && t <= tr.end) {
        const srcT = tr.sourceIn + (t - tr.start)
        const sampled = sampleEnvelopeAt(waveforms?.[tr.snapshotId], srcT)
        if (sampled !== null) musicScore = Math.max(musicScore, sampled * tr.weight)
      }
    }
    if (musicScore === 0 && musicActs.length > 0) {
      const act = musicActs.find((a) => t >= a.start && t <= a.end)
      if (act) musicScore = clamp(act.energy, 0.08, 1)
    }
    if (musicScore === 0 && musicWindows.some(([a, b]) => t >= a && t <= b)) {
      musicScore = 0.34
    }

    // 4) Voice Cadence & Delivery: real voice waveform / word density & speaking bursts
    let voiceScore = 0
    for (const tr of usableTracks) {
      if (tr.role !== "voice") continue
      if (t >= tr.start && t <= tr.end) {
        const srcT = tr.sourceIn + (t - tr.start)
        const sampled = sampleEnvelopeAt(waveforms?.[tr.snapshotId], srcT)
        if (sampled !== null) voiceScore = Math.max(voiceScore, sampled * tr.weight)
      }
    }
    if (voiceScore === 0 && words.length > 0) {
      const localWords = words.filter(
        (w) => w.end >= t - binHalf * 1.4 && w.start <= t + binHalf * 1.4,
      )
      if (localWords.length > 0) {
        const speaking = words.some((w) => t >= w.start - 0.05 && t <= w.end + 0.05)
        const density = clamp(localWords.length / 4.5, 0.2, 0.85)
        voiceScore = speaking ? Math.max(0.36, density) : density * 0.45
      } else if (voiceWindows.some(([a, b]) => t >= a && t <= b)) {
        voiceScore = 0.24
      }
    } else if (voiceScore === 0 && voiceWindows.some(([a, b]) => t >= a && t <= b)) {
      voiceScore = 0.42
    }

    // Pure Measured Actual: use backend physical L1 arousal when available, else fuse pure measured channels
    let level = 0
    if (sortedMeasured) {
      level = sampleBackendAt(t, "arousal")
    } else {
      let weightedSum = 0
      let weightTotal = 0
      if (motionScore > 0) {
        weightedSum += motionScore * 0.36
        weightTotal += 0.36
      }
      if (musicScore > 0) {
        weightedSum += musicScore * 0.32
        weightTotal += 0.32
      }
      if (voiceScore > 0) {
        weightedSum += voiceScore * 0.16
        weightTotal += 0.16
      }
      if (storyScore > 0) {
        weightedSum += storyScore * 0.16
        weightTotal += 0.16
      }
      level = weightTotal > 0 ? weightedSum / weightTotal : 0
    }

    // 5) Real SFX / Foley Transients + 0ms Audio Vacuum Carve (backend already applies vacuum scaling when present)
    if (!sortedMeasured && sfxHits.some((s) => Math.abs(s.start - t) <= binHalf * 1.05)) {
      level = Math.max(level, 0.9)
    }
    const inVac = vacuums.some((v) => t >= v.start && t <= v.end)
    if (inVac) {
      level = Math.min(level * (sortedMeasured ? 1 : 0.12), 0.12)
    }

    rawStory.push(inVac ? 0 : storyScore)
    rawMotion.push(inVac ? 0 : motionScore)
    rawMusic.push(inVac ? 0 : musicScore)
    rawVoice.push(inVac ? 0 : voiceScore)
    raw.push(level)
    if (level > maxVal) maxVal = level
  }

  if (maxVal <= 0.001) return { curve: [], components: emptyComponents }
  const normBase = sortedMeasured ? 1 : Math.max(maxVal, 0.78)
  const smooth5 = (arr: number[], scale = 1, floor = 0, preserveVac = false) =>
    arr.map((_, i) => {
      const t = ((i + 0.5) / arr.length) * duration
      if (preserveVac && vacuums.some((v) => t >= v.start && t <= v.end)) {
        return clamp(arr[i] / scale, floor, 0.12)
      }
      const a = arr[Math.max(0, i - 2)]
      const b = arr[Math.max(0, i - 1)]
      const c = arr[i]
      const d = arr[Math.min(arr.length - 1, i + 1)]
      const e = arr[Math.min(arr.length - 1, i + 2)]
      const smoothed = a * 0.1 + b * 0.2 + c * 0.4 + d * 0.2 + e * 0.1
      return clamp(smoothed / scale, floor, 1)
    })

  return {
    curve: smooth5(raw, normBase, 0.04, true),
    components: {
      story: smooth5(rawStory, 1, 0),
      motion: smooth5(rawMotion, 1, 0),
      music: smooth5(rawMusic, 1, 0),
      voice: smooth5(rawVoice, 1, 0),
    },
  }
}

function clusterClipKeyframes(items: TimelineKeyframe[]): TimelineKeyframe[] {
  if (items.length <= 1) return items
  const sorted = [...items].sort((a, b) => a.atSeconds - b.atSeconds)
  const clustered: TimelineKeyframe[] = []
  for (const item of sorted) {
    const prev = clustered[clustered.length - 1]
    if (prev && Math.abs(item.atSeconds - prev.atSeconds) <= 0.15) {
      if (!prev.properties.includes(item.property)) {
        prev.properties.push(item.property)
      }
      prev.property = prev.properties.join(" · ")
    } else {
      clustered.push({ ...item, properties: [...item.properties] })
    }
  }
  return clustered
}

/**
 * Derive restrained inline editorial badges for the Human-Readable Script-as-Timeline.
 * Never tags ordinary talking-head base video or standard captions; surfaces only meaningful
 * visual cutaways (B-roll/images), motion callouts/cards, and dramatic audio vacuums.
 */
function buildScriptEvents(
  visualClips: TimelineVisualClip[],
  vacuums: TimelineVacuum[],
  duration: number,
): TimelineScriptEvent[] {
  const candidates: Array<TimelineScriptEvent & { priority: number }> = []

  // Identify dominant base talking-head video clips so we never spam tags on them.
  const videoClips = visualClips.filter((c) => c.objectKind === "video")
  const longestVideoSpan = videoClips.reduce((acc, c) => Math.max(acc, c.end - c.start), 0)

  for (const vw of vacuums) {
    candidates.push({
      id: `ev-vac:${vw.start.toFixed(2)}`,
      kind: "vacuum",
      atSeconds: vw.start,
      endSeconds: vw.end,
      label: "",
      vacuumMode: vw.mode,
      priority: 3,
    })
  }

  for (const clip of visualClips) {
    const span = clip.end - clip.start
    if (span < 0.15) continue
    // Never tag routine caption/text tracks inline — the transcript itself already shows the text.
    if (clip.objectKind === "text" || clip.trackRole === "caption" || clip.trackRole === "title") {
      continue
    }
    // Skip full-duration background layers (spanning >85% of the entire film).
    if (duration > 4 && span >= duration * 0.85) continue

    if (clip.objectKind === "program") {
      candidates.push({
        id: `ev-motion:${clip.clipId}`,
        kind: "motion",
        atSeconds: clip.start,
        endSeconds: clip.end,
        label: clip.label.slice(0, 14),
        clipId: clip.clipId,
        objectId: clip.objectId,
        priority: clip.label ? 2.5 : 2,
      })
      continue
    }

    if (clip.objectKind === "image") {
      candidates.push({
        id: `ev-img:${clip.clipId}`,
        kind: "visual",
        atSeconds: clip.start,
        endSeconds: clip.end,
        label: clip.label.slice(0, 14),
        clipId: clip.clipId,
        objectId: clip.objectId,
        priority: 2.2,
      })
      continue
    }

    if (clip.objectKind === "video") {
      const overlapsLongerVideo = videoClips.some(
        (other) =>
          other.clipId !== clip.clipId &&
          other.end - other.start > span * 1.15 &&
          other.start <= clip.start + 0.1 &&
          other.end >= clip.end - 0.1,
      )
      const isOverlayTrack = clip.trackRole === "overlay"
      const isShortCutaway =
        videoClips.length >= 2 &&
        duration > 0 &&
        span < Math.min(duration * 0.4, Math.max(4, longestVideoSpan * 0.65)) &&
        clip.start > 0.25
      if (overlapsLongerVideo || isOverlayTrack || isShortCutaway) {
        candidates.push({
          id: `ev-broll:${clip.clipId}`,
          kind: "visual",
          atSeconds: clip.start,
          endSeconds: clip.end,
          label: clip.label.slice(0, 14),
          clipId: clip.clipId,
          objectId: clip.objectId,
          priority: 2.1,
        })
      }
    }
  }

  candidates.sort((a, b) => a.atSeconds - b.atSeconds || b.priority - a.priority)

  // Throttle nearby events within 1.4s so prose stays breathable and never turns into "code soup".
  const kept: Array<TimelineScriptEvent & { priority: number }> = []
  for (const item of candidates) {
    const prev = kept[kept.length - 1]
    if (prev && Math.abs(item.atSeconds - prev.atSeconds) < 1.4) {
      if (item.priority > prev.priority) {
        kept[kept.length - 1] = item
      }
      continue
    }
    kept.push(item)
  }
  return kept.map(({ priority: _p, ...ev }) => ev)
}

function buildAccentTicks(
  scriptEvents: TimelineScriptEvent[],
  keyframes: TimelineKeyframe[],
  sfxHits: TimelineSfxHit[],
): TimelineAccentTick[] {
  const raw: TimelineAccentTick[] = []
  for (const ev of scriptEvents) {
    if (ev.kind === "vacuum") continue
    raw.push({
      id: `tick:${ev.id}`,
      atSeconds: ev.atSeconds,
      kind: "visual",
      label: ev.label,
    })
  }
  for (const kf of keyframes) {
    raw.push({
      id: `tick-kf:${kf.id}`,
      atSeconds: kf.atSeconds,
      kind: "visual",
      label: kf.clipLabel,
    })
  }
  for (const sfx of sfxHits) {
    raw.push({
      id: `tick-sfx:${sfx.clipId}`,
      atSeconds: sfx.start,
      kind: "sfx",
      label: sfx.label,
    })
  }
  raw.sort((a, b) => a.atSeconds - b.atSeconds)
  const merged: TimelineAccentTick[] = []
  for (const item of raw) {
    const prev = merged[merged.length - 1]
    if (prev && Math.abs(item.atSeconds - prev.atSeconds) < 0.35) {
      if (prev.kind === "visual" && item.kind === "sfx") {
        // Keep SFX priority when aligned with visual beat.
        merged[merged.length - 1] = item
      }
      continue
    }
    merged.push(item)
  }
  return merged
}

function estimateTextPx(text: string): number {
  let width = 8
  for (const ch of text) {
    width += CJK_CHAR_RE.test(ch) ? 12.5 : 7.2
  }
  return width
}

/**
 * Group consecutive words only when an individual word slot is narrower than its rendered width,
 * so the horizontal word-level time track always displays crisp, legible tokens aligned 1:1 to exact time
 * and unfurls smoothly down to individual words as the user widens/zooms the lens.
 */
export function buildAdaptiveWordCells(
  words: TimelineWord[],
  duration: number,
  trackWidthPx: number,
): AdaptiveWordCell[] {
  if (!words.length || duration <= 0 || trackWidthPx <= 0) return []
  const pxPerSec = trackWidthPx / duration
  const cells: AdaptiveWordCell[] = []
  let acc: { words: TimelineWord[]; firstIdx: number; lastIdx: number } | null = null

  const flush = () => {
    if (!acc || acc.words.length === 0) return
    const first = acc.words[0]
    const last = acc.words[acc.words.length - 1]
    cells.push({
      id: `wc:${acc.firstIdx}-${acc.lastIdx}:${first.start.toFixed(2)}`,
      start: first.start,
      end: Math.max(first.start + 0.08, last.end),
      text: joinTimelineWords(acc.words),
      firstWordIndex: acc.firstIdx,
      lastWordIndex: acc.lastIdx,
    })
    acc = null
  }

  words.forEach((word, idx) => {
    if (!acc) {
      acc = { words: [word], firstIdx: idx, lastIdx: idx }
      return
    }
    const prev = acc.words[acc.words.length - 1]
    const gap = word.start - prev.end
    const cueChanged = Boolean(word.cueId && prev.cueId && word.cueId !== prev.cueId)
    const endsSentence = /[。！？!?]$/.test(prev.text.trim())
    const currentText = joinTimelineWords(acc.words)
    const currentSlotPx = Math.max(0.05, prev.end - acc.words[0].start) * pxPerSec
    const nextSlotPx = Math.max(0.05, word.end - word.start) * pxPerSec
    const currentFits = currentSlotPx >= estimateTextPx(currentText)
    const nextFits = nextSlotPx >= estimateTextPx(word.text)

    if (
      cueChanged ||
      gap >= 0.36 ||
      endsSentence ||
      (currentFits && nextFits) ||
      acc.words.length >= 10
    ) {
      flush()
      acc = { words: [word], firstIdx: idx, lastIdx: idx }
    } else {
      acc.words.push(word)
      acc.lastIdx = idx
    }
  })
  flush()
  return cells
}

const GENERIC_HIGHLIGHT_TAGS = new Set([
  "motion_graphics",
  "web_capture",
  "generated_visual",
  "image_clip",
  "video_clip",
])

/**
 * Derive named, human-readable Visual Craft & Motion Choreography Cues for the AffectUI Director's Score.
 * Surfaces WHAT AI motion/overlays/color grading actually did (ProgramObject labels, keyframes, overlays, grades)
 * packed cleanly into at most 2 non-overlapping rows so every label stays legible and aligned to Story & Soundscape.
 */
export function buildDirectorCraftCues(data: SemanticTimelineData): {
  cues: DirectorCraftCue[]
  rowCount: 1 | 2
  totalCraftCount: number
} {
  const duration = Math.max(0, data.duration)
  if (duration <= 0) return { cues: [], rowCount: 1, totalCraftCount: 0 }

  type RawCue = Omit<DirectorCraftCue, "row" | "stackedLabels">
  const candidates: RawCue[] = []
  const seenClipIds = new Set<string>()

  const findHostScene = (start: number, end: number) => {
    const mid = (start + end) / 2
    return (
      data.scenes.find((s) => mid >= s.start && mid <= s.end) ??
      data.scenes.find((s) => s.end > start && s.start < end) ??
      null
    )
  }

  const kindPriority: Record<CraftCueKind, number> = {
    motion: 0,
    overlay: 1,
    cutaway: 2,
    grade: 3,
  }

  for (const clip of data.visualClips) {
    if (seenClipIds.has(clip.clipId)) continue
    const span = clip.end - clip.start
    if (span < 0.12) continue
    // Subtitle/caption bars are intentionally omitted (full script lives cleanly in HumanScriptPanel).
    if (clip.objectKind === "text" || clip.trackRole === "caption" || clip.trackRole === "title") {
      continue
    }
    // Skip base sequence video clips on the primary video track (they ARE the `画面` Story Filmstrip, not craft overlays).
    // Only surface a video clip as a craft cue when it lives on an overlay track or sits simultaneously on top of a longer base video.
    if (clip.objectKind === "video" && clip.trackRole !== "overlay") {
      const sitsOverBaseVideo = data.visualClips.some(
        (other) =>
          other.clipId !== clip.clipId &&
          other.objectKind === "video" &&
          other.trackRole === "video" &&
          other.start <= clip.start + 0.1 &&
          other.end >= clip.end - 0.1 &&
          other.end - other.start > span * 1.1,
      )
      if (!sitsOverBaseVideo) continue
    }
    // Skip static base slideshow images on the primary video track unless animated or layered over base footage.
    if (
      clip.objectKind === "image" &&
      clip.trackRole === "video" &&
      clip.keyframes.length === 0
    ) {
      const sitsOverBaseVideo = data.visualClips.some(
        (other) =>
          other.clipId !== clip.clipId &&
          other.objectKind === "video" &&
          other.trackRole === "video" &&
          other.start <= clip.start + 0.1 &&
          other.end >= clip.end - 0.1,
      )
      if (!sitsOverBaseVideo) continue
    }

    const kind: CraftCueKind =
      clip.objectKind === "adjustment" || clip.trackRole === "adjustment"
        ? "grade"
        : clip.objectKind === "program"
          ? "motion"
          : clip.objectKind === "image" || clip.trackRole === "overlay"
            ? "overlay"
            : "cutaway"

    const hostScene = findHostScene(clip.start, clip.end)
    const sceneHighlight = hostScene?.visualHighlights.find((h) => !GENERIC_HIGHLIGHT_TAGS.has(h))
    const resolvedLabel =
      clip.label ||
      (kind === "motion" ? sceneHighlight || hostScene?.label || hostScene?.intent || "" : "")

    const props: string[] = []
    let hasSpring = false
    for (const kf of clip.keyframes) {
      if (kf.easing === "spring") hasSpring = true
      for (const p of kf.properties) {
        if (p && !props.includes(p)) props.push(p)
      }
    }

    seenClipIds.add(clip.clipId)
    candidates.push({
      id: `craft:${clip.clipId}`,
      clipId: clip.clipId,
      objectId: clip.objectId,
      clip,
      kind,
      label: resolvedLabel,
      start: Math.max(0, Math.min(duration, clip.start)),
      end: Math.max(Math.min(duration, clip.start + 0.12), Math.min(duration, clip.end)),
      keyframeTimes: clip.keyframes.map((kf) => kf.atSeconds),
      properties: props.slice(0, 3),
      hasSpring,
    })
  }

  // Fallback ONLY when storyboard carries real scene-level visual highlights distinct from scene labels (never duplicate bare scene titles as fake motion bars).
  if (candidates.length === 0 && data.scenes.length > 0) {
    for (const scene of data.scenes) {
      if (scene.end - scene.start < 0.3) continue
      const highlight = scene.visualHighlights.find(
        (h) => !GENERIC_HIGHLIGHT_TAGS.has(h) && h !== scene.label && h !== scene.intent,
      )
      if (!highlight) continue
      const keyframeTimes = data.keyframes
        .filter((kf) => kf.atSeconds >= scene.start - 0.05 && kf.atSeconds <= scene.end + 0.05)
        .map((kf) => kf.atSeconds)
      candidates.push({
        id: `craft-sc:${scene.sceneId}`,
        clipId: null,
        objectId: null,
        clip: null,
        kind: "motion",
        label: highlight,
        start: Math.max(0, scene.start),
        end: Math.min(duration, scene.end),
        keyframeTimes,
        properties: [],
        hasSpring: false,
      })
    }
  }

  // Sort by start, then highest-priority craft kind, then shorter focused overlays ahead of long scene beds.
  candidates.sort(
    (a, b) =>
      a.start - b.start ||
      kindPriority[a.kind] - kindPriority[b.kind] ||
      (a.end - a.start) - (b.end - b.start),
  )

  const rowEnd: [number, number] = [-1, -1]
  const placed: DirectorCraftCue[] = []
  let usedSecondRow = false

  for (const cand of candidates) {
    const fitsRow0 = cand.start >= rowEnd[0] - 0.08
    const fitsRow1 = cand.start >= rowEnd[1] - 0.08
    if (fitsRow0) {
      placed.push({ ...cand, row: 0, stackedLabels: [] })
      rowEnd[0] = Math.max(rowEnd[0], cand.end)
    } else if (fitsRow1) {
      usedSecondRow = true
      placed.push({ ...cand, row: 1, stackedLabels: [] })
      rowEnd[1] = Math.max(rowEnd[1], cand.end)
    } else {
      // Collapse 3rd+ simultaneous layer cleanly into the overlapping cue's stacked badge (+N) instead of crowding.
      const host = [...placed]
        .reverse()
        .find((p) => p.end > cand.start && p.start < cand.end)
      if (host && cand.label && !host.stackedLabels.includes(cand.label) && cand.label !== host.label) {
        host.stackedLabels.push(cand.label)
      }
    }
  }

  return {
    cues: placed,
    rowCount: usedSecondRow ? 2 : 1,
    totalCraftCount: candidates.length,
  }
}

export interface VisualSkylineBlock {
  id: string
  start: number
  end: number
  kind: "motion" | "cutaway" | "overlay" | "caption"
  keyframeTimes: number[]
}

/**
 * Derive 100% truthful architectural V2 (motion/graphics/cutaways) and V3 (overlays/caption cadence)
 * skyline blocks from real composition data for the read-only Cinema Mastering Console.
 * Zero truncated text, zero invented decoration.
 */
export function buildVisualSkyline(data: SemanticTimelineData): {
  v2: VisualSkylineBlock[]
  v3: VisualSkylineBlock[]
  layerCount: number
} {
  const duration = Math.max(0, data.duration)
  if (duration <= 0) return { v2: [], v3: [], layerCount: 0 }

  const v2Raw: VisualSkylineBlock[] = []
  const v3Raw: VisualSkylineBlock[] = []

  const seenSpanKeys = new Set<string>()
  const pushUnique = (
    target: VisualSkylineBlock[],
    block: Omit<VisualSkylineBlock, "keyframeTimes">,
  ) => {
    const start = Math.max(0, Math.min(duration, block.start))
    const end = Math.max(start + 0.12, Math.min(duration, block.end))
    const key = `${block.kind}:${start.toFixed(2)}:${end.toFixed(2)}`
    if (seenSpanKeys.has(key)) return
    seenSpanKeys.add(key)
    const keyframeTimes = data.keyframes
      .filter((kf) => kf.atSeconds >= start - 0.05 && kf.atSeconds <= end + 0.05)
      .map((kf) => kf.atSeconds)
    target.push({ ...block, start, end, keyframeTimes })
  }

  // Real programmatic motion, images, and non-base video cutaways populate V2 (overflowing into V3 when simultaneous).
  const sortedClips = [...data.visualClips].sort((a, b) => a.start - b.start || b.end - a.end)
  const v2EndCursor = { t: -1 }
  for (const clip of sortedClips) {
    const span = clip.end - clip.start
    if (span < 0.12) continue
    // Skip full-film base background video (represented by V1 filmstrip).
    if (clip.objectKind === "video" && duration > 4 && span >= duration * 0.85) continue

    if (clip.objectKind === "text" || clip.trackRole === "caption" || clip.trackRole === "title") {
      pushUnique(v3Raw, { id: `v3:${clip.clipId}`, start: clip.start, end: clip.end, kind: "caption" })
      continue
    }

    const blockKind: VisualSkylineBlock["kind"] =
      clip.objectKind === "program"
        ? "motion"
        : clip.trackRole === "overlay"
          ? "overlay"
          : "cutaway"

    if (clip.start >= v2EndCursor.t - 0.06) {
      pushUnique(v2Raw, { id: `v2:${clip.clipId}`, start: clip.start, end: clip.end, kind: blockKind })
      v2EndCursor.t = Math.max(v2EndCursor.t, clip.end)
    } else {
      pushUnique(v3Raw, { id: `v3:${clip.clipId}`, start: clip.start, end: clip.end, kind: "overlay" })
    }
  }

  // Fallback for V2 when storyboard carries motionSpans or per-scene visual transitions without raw clip rows.
  if (v2Raw.length === 0 && data.motionSpans.length > 0) {
    for (const ms of data.motionSpans) {
      pushUnique(v2Raw, {
        id: `v2-ms:${ms.clipId}`,
        start: ms.start,
        end: ms.end,
        kind: ms.objectKind === "program" ? "motion" : "cutaway",
      })
    }
  }
  if (v2Raw.length === 0 && data.scenes.length > 0) {
    // Represent real scene visual direction blocks as architectural V2 segments with crisp 0.12s edit breathing gaps.
    for (const scene of data.scenes) {
      if (scene.end - scene.start < 0.3) continue
      pushUnique(v2Raw, {
        id: `v2-sc:${scene.sceneId}`,
        start: scene.start + 0.05,
        end: Math.max(scene.start + 0.25, scene.end - 0.08),
        kind: "motion",
      })
    }
  }

  // Populate V3 with real proofread subtitle/phrase cadence bars when no explicit text/overlay clips filled it.
  if (v3Raw.length === 0 && data.phrases.length > 0) {
    for (const phrase of data.phrases) {
      pushUnique(v3Raw, {
        id: `v3-ph:${phrase.id}`,
        start: phrase.start,
        end: phrase.end,
        kind: "caption",
      })
    }
  }

  const realLayers =
    1 + // V1 filmstrip
    (v2Raw.length > 0 ? 1 : 0) +
    (v3Raw.length > 0 ? 1 : 0) +
    (data.hasTranscript || data.voiceCurve.some((v) => v > 0.08) ? 1 : 0) +
    (data.musicCurve.some((v) => v > 0.08) ? 1 : 0) +
    (data.sfxHits.length > 0 || data.accentTicks.length > 0 ? 1 : 0)

  return { v2: v2Raw, v3: v3Raw, layerCount: realLayers }
}

const GENERIC_ENERGY_ROLES = new Set(["low", "medium", "high", "groove", "default", "section", "act"])
const MACHINE_ACT_ROLE_RE = /^(act|section|part|seg|segment|bar|beat|clip|chunk|phase)[_\s-]?\d+$/i

/** True when a music act role expresses musical form (intro/build/climax/resolve) rather than raw RMS bins or act_N IDs. */
export function isMeaningfulMusicRole(role: string | null | undefined): boolean {
  if (!role) return false
  const norm = role.trim().toLowerCase()
  return Boolean(norm && !GENERIC_ENERGY_ROLES.has(norm) && !MACHINE_ACT_ROLE_RE.test(norm))
}

function buildTimelinePhrases(words: TimelineWord[], scenes: TimelineScene[]): TimelinePhrase[] {
  if (words.length > 0) {
    const groups: TimelinePhrase[] = []
    let bucket: { words: TimelineWord[]; indices: number[] } | null = null

    const flush = () => {
      if (!bucket || bucket.words.length === 0) return
      const first = bucket.words[0]
      const last = bucket.words[bucket.words.length - 1]
      groups.push({
        id: `phrase:${groups.length}:${first.start.toFixed(2)}`,
        start: first.start,
        end: Math.max(first.start + 0.15, last.end),
        text: joinTimelineWords(bucket.words),
        words: bucket.words,
        wordIndices: bucket.indices,
      })
      bucket = null
    }

    words.forEach((word, idx) => {
      if (!bucket) {
        bucket = { words: [word], indices: [idx] }
        return
      }
      const prev = bucket.words[bucket.words.length - 1]
      const gap = word.start - prev.end
      const sameCue = Boolean(word.cueId && prev.cueId && word.cueId === prev.cueId)
      const cueChanged = Boolean(word.cueId && prev.cueId && word.cueId !== prev.cueId)
      const endsSentence = /[。！？!?]$/.test(prev.text.trim())
      const span = word.end - bucket.words[0].start
      const shouldSplit =
        cueChanged ||
        (!sameCue && (gap >= 0.42 || endsSentence || span >= 4.2 || bucket.words.length >= 16))
      if (shouldSplit) {
        flush()
        bucket = { words: [word], indices: [idx] }
      } else {
        bucket.words.push(word)
        bucket.indices.push(idx)
      }
    })
    flush()
    return groups
  }

  return scenes
    .filter((s) => Boolean(s.narration && s.end > s.start))
    .map((s) => ({
      id: `phrase-scene:${s.sceneId}`,
      start: s.start,
      end: s.end,
      text: s.narration,
      words: [],
      wordIndices: [],
    }))
}

export function extractSemanticTimeline(
  raw: RawStoryboardRead | null | undefined,
  fallbackDuration: number,
): SemanticTimelineData {
  const sb = raw?.storyboard
  const rawScenes = sb?.scenes ?? raw?.scenes ?? []
  const dialogueMap = raw?.dialogue ?? {}
  const pictureMap = raw?.script_pictures ?? {}

  let cursor = 0
  const scenes: TimelineScene[] = []
  const clipById = new Map<string, RawStoryboardClip>()

  rawScenes.forEach((scene, idx) => {
    const start =
      typeof scene.range_seconds?.start === "number"
        ? scene.range_seconds.start
        : typeof scene.start_seconds === "number"
          ? scene.start_seconds
          : cursor
    const end =
      typeof scene.range_seconds?.end === "number"
        ? scene.range_seconds.end
        : typeof scene.end_seconds === "number"
          ? scene.end_seconds
          : start + (typeof scene.duration_seconds === "number" ? Math.max(0, scene.duration_seconds) : 0)
    cursor = Math.max(cursor, end)
    const sceneId = scene.scene_id || `scene-${idx + 1}`
    const narration =
      (typeof scene.narration === "string" && scene.narration.trim()) ||
      (typeof dialogueMap[sceneId] === "string" && dialogueMap[sceneId].trim()) ||
      ""
    const visualDescription =
      (typeof scene.visual_description === "string" && scene.visual_description.trim()) ||
      (typeof pictureMap[sceneId] === "string" && pictureMap[sceneId].trim()) ||
      ""
    const visualHighlights = Array.isArray(scene.visual_highlights)
      ? scene.visual_highlights
          .filter((h): h is string => typeof h === "string" && h.trim().length > 0)
          .map((h) => h.trim())
      : []
    scenes.push({
      sceneId,
      number: typeof scene.number === "number" ? scene.number : idx + 1,
      label: (scene.label || scene.intent || "").trim(),
      intent: (scene.intent || "").trim(),
      visualDescription,
      visualHighlights,
      narration,
      start: Math.max(0, start),
      end: Math.max(start, end),
      transitionAfter: scene.transition_after ?? null,
      sfxCount: typeof scene.sfx_count === "number" ? scene.sfx_count : 0,
    })
    for (const clip of scene.clips ?? []) {
      if (clip.clip_id && !clipById.has(clip.clip_id)) {
        clipById.set(clip.clip_id, clip)
      }
    }
  })

  for (const clip of sb?.unassigned_clips ?? []) {
    if (clip.clip_id && !clipById.has(clip.clip_id)) {
      clipById.set(clip.clip_id, clip)
    }
  }

  const duration = Math.max(
    0,
    typeof sb?.duration_seconds === "number" && sb.duration_seconds > 0
      ? sb.duration_seconds
      : typeof raw?.duration_seconds === "number" && raw.duration_seconds > 0
        ? raw.duration_seconds
        : cursor || fallbackDuration,
  )

  const visualClips: TimelineVisualClip[] = []
  const keyframes: TimelineKeyframe[] = []
  const sfxHits: TimelineSfxHit[] = []
  const clipVacuums: TimelineVacuum[] = []
  const alignedAudioTracks: AlignedAudioTrack[] = []

  for (const clip of clipById.values()) {
    const clipId = clip.clip_id ?? ""
    const objectId = clip.object_id ?? clipId
    const objectKind = clip.object_kind ?? "clip"
    const trackRole = clip.track_role ?? "video"
    const start = Math.max(0, clip.range_seconds?.start ?? 0)
    const end = Math.max(start, clip.range_seconds?.end ?? start)
    const snapshotId = clip.snapshot_id ?? clip.clip?.source?.snapshot_id
    const sourceIn = clip.source_range_seconds?.start ?? 0
    const humanLabel = cleanHumanLabel(clip)
    const kindFallback = kindFallbackFor(objectKind, trackRole)

    if (snapshotId && end > start) {
      if (trackRole === "music") {
        alignedAudioTracks.push({ snapshotId, role: "music", start, end, sourceIn, weight: 1.0 })
      } else if (trackRole === "dialogue" || trackRole === "voice" || objectKind === "video") {
        alignedAudioTracks.push({ snapshotId, role: "voice", start, end, sourceIn, weight: 0.9 })
      }
    }

    if (trackRole === "effect" || trackRole === "sfx" || trackRole === "foley" || trackRole === "ambience") {
      sfxHits.push({ clipId, label: humanLabel, start, end })
      continue
    }

    if (trackRole === "music") {
      for (const vw of clip.clip?.object?.vacuum_windows ?? []) {
        if (typeof vw.start_s === "number" && typeof vw.end_s === "number" && vw.end_s > vw.start_s) {
          clipVacuums.push({
            start: clamp(vw.start_s, 0, duration || vw.end_s),
            end: clamp(vw.end_s, 0, duration || vw.end_s),
            mode: vw.mode || "hard_stop_keep_tail",
          })
        }
      }
      continue
    }

    if (trackRole === "dialogue" || trackRole === "voice" || objectKind === "speech" || objectKind === "audio") {
      continue
    }

    const rawClipKeyframes: TimelineKeyframe[] = []
    for (const anim of clip.animations ?? []) {
      const animationId = anim.animation_id ?? ""
      const property = anim.property ?? "motion"
      ;(anim.keyframes ?? []).forEach((kf, kIdx) => {
        if (typeof kf.at_seconds !== "number" || !Number.isFinite(kf.at_seconds)) return
        rawClipKeyframes.push({
          id: `${clipId}:${animationId || property}:${kIdx}`,
          clipId,
          objectId,
          animationId,
          property,
          properties: [property],
          atSeconds: clamp(kf.at_seconds, 0, duration || kf.at_seconds),
          atFrame: typeof kf.at_frame === "number" ? kf.at_frame : 0,
          easing: kf.easing || "linear",
          clipLabel: humanLabel,
          trackRole,
        })
      })
    }

    const clipKeyframes = clusterClipKeyframes(rawClipKeyframes)
    keyframes.push(...clipKeyframes)

    visualClips.push({
      clipId,
      objectId,
      label: humanLabel,
      kindFallback,
      objectKind,
      trackRole,
      start,
      end,
      keyframes: clipKeyframes,
    })
  }

  visualClips.sort((a, b) => a.start - b.start || a.end - b.end)
  keyframes.sort((a, b) => a.atSeconds - b.atSeconds)
  sfxHits.sort((a, b) => a.start - b.start)

  const words: TimelineWord[] = (raw?.words ?? [])
    .filter(
      (w): w is { text: string; start: number; end: number; clip_id?: string; cue_id?: string; emphasis?: boolean } =>
        typeof w.text === "string" &&
        w.text.trim().length > 0 &&
        typeof w.start === "number" &&
        typeof w.end === "number" &&
        w.end >= w.start,
    )
    .map((w) => ({
      text: w.text,
      start: Math.max(0, w.start),
      end: Math.max(w.start, w.end),
      clipId: w.clip_id,
      cueId: w.cue_id,
      emphasis: Boolean(w.emphasis) || undefined,
    }))
    .sort((a, b) => a.start - b.start)

  const musicArc = raw?.music_arc
  const arcMusicClips = musicArc?.music_clips ?? (
    musicArc?.snapshot_id && typeof musicArc.start_s === "number" && typeof musicArc.end_s === "number"
      ? [{ snapshot_id: musicArc.snapshot_id, start_s: musicArc.start_s, end_s: musicArc.end_s, source_in_s: musicArc.source_in_s }]
      : []
  )
  for (const mc of arcMusicClips) {
    if (
      mc.snapshot_id &&
      typeof mc.start_s === "number" &&
      typeof mc.end_s === "number" &&
      !alignedAudioTracks.some((t) => t.snapshotId === mc.snapshot_id && Math.abs(t.start - mc.start_s!) < 0.05)
    ) {
      alignedAudioTracks.push({
        snapshotId: mc.snapshot_id,
        role: "music",
        start: mc.start_s,
        end: mc.end_s,
        sourceIn: mc.source_in_s ?? 0,
        weight: 1.0,
      })
    }
  }
  for (const vc of musicArc?.voice_clips ?? []) {
    if (
      vc.snapshot_id &&
      typeof vc.start_s === "number" &&
      typeof vc.end_s === "number" &&
      !alignedAudioTracks.some((t) => t.snapshotId === vc.snapshot_id && Math.abs(t.start - vc.start_s!) < 0.05)
    ) {
      alignedAudioTracks.push({
        snapshotId: vc.snapshot_id,
        role: "voice",
        start: vc.start_s,
        end: vc.end_s,
        sourceIn: vc.source_in_s ?? 0,
        weight: 0.9,
      })
    }
  }

  const musicActs: TimelineMusicAct[] = (musicArc?.sections ?? [])
    .map((sec) => {
      const start =
        typeof sec.start_s === "number"
          ? sec.start_s
          : typeof sec.start_seconds === "number"
            ? sec.start_seconds
            : (sec.start ?? 0)
      const end =
        typeof sec.end_s === "number"
          ? sec.end_s
          : typeof sec.end_seconds === "number"
            ? sec.end_seconds
            : (sec.end ?? start)
      const role = (sec.role || sec.label || sec.name || sec.energy || "groove").trim()
      const drums = sec.drums ?? sec.stems?.drums
      const bass = sec.bass ?? sec.stems?.bass
      const melodic = sec.melodic ?? sec.stems?.melodic
      const derivedEnergy =
        typeof drums === "number" || typeof bass === "number" || typeof melodic === "number"
          ? clamp((drums ?? 0.5) * 0.45 + (bass ?? 0.5) * 0.25 + (melodic ?? 0.5) * 0.3, 0.05, 1)
          : (ROLE_ENERGY[role] ?? 0.55)
      return {
        start: Math.max(0, start),
        end: Math.max(start, end),
        role,
        stemShift: typeof sec.stem_shift === "string" ? sec.stem_shift : null,
        energy: derivedEnergy,
        drums,
        bass,
        melodic,
      }
    })
    .filter((a) => a.end > a.start)
    .sort((a, b) => a.start - b.start)

  const arcVacuums: TimelineVacuum[] = (musicArc?.vacuum_windows ?? [])
    .filter(
      (v): v is { start_s: number; end_s: number; mode?: string } =>
        typeof v.start_s === "number" && typeof v.end_s === "number" && v.end_s > v.start_s,
    )
    .map((v) => ({
      start: Math.max(0, v.start_s),
      end: Math.max(v.start_s, v.end_s),
      mode: v.mode || "hard_stop_keep_tail",
    }))
  const vacuums = arcVacuums.length > 0 ? arcVacuums : clipVacuums

  const beats = (musicArc?.beats ?? [])
    .filter((b): b is number => typeof b === "number" && Number.isFinite(b) && b >= 0 && (duration <= 0 || b <= duration))
    .sort((a, b) => a - b)

  const voiceWindows: [number, number][] = (sb?.audio_windows?.voice ?? []).filter(
    (w): w is [number, number] => Array.isArray(w) && w.length === 2 && w[1] > w[0],
  )
  const musicWindows: [number, number][] = (sb?.audio_windows?.music ?? []).filter(
    (w): w is [number, number] => Array.isArray(w) && w.length === 2 && w[1] > w[0],
  )

  const voiceCurve = buildVoiceCurve(
    duration,
    raw?.waveforms,
    alignedAudioTracks,
    words,
    voiceWindows,
  )
  const musicCurve = buildMusicCurve(
    duration,
    raw?.waveforms,
    alignedAudioTracks,
    musicActs,
    vacuums,
    musicWindows,
  )
  const motionSpans = buildMotionSpans(visualClips, duration)

  const scriptEvents = buildScriptEvents(visualClips, vacuums, duration)
  const accentTicks = buildAccentTicks(scriptEvents, keyframes, sfxHits)
  const phrases = buildTimelinePhrases(words, scenes)
  const hasTranscript = words.length > 0 || scenes.some((s) => Boolean(s.narration))

  const rawScore = raw?.director_score
  const rawLedger = raw?.creative_state?.director_ledger
  const rhythmAxis =
    (typeof rawScore?.rhythm_axis === "string" && rawScore.rhythm_axis.trim()) ||
    (typeof rawLedger?.rhythm_axis === "string" && rawLedger.rhythm_axis.trim()) ||
    null
  const styleAnchor =
    (typeof rawScore?.style_anchor === "string" && rawScore.style_anchor.trim()) ||
    (typeof rawLedger?.style_anchor === "string" && rawLedger.style_anchor.trim()) ||
    null
  const rawLook = rawScore?.visual_look
  const visualLook: TimelineVisualLook | null =
    rawLook?.look_id && rawLook.title
      ? {
          lookId: rawLook.look_id,
          title: rawLook.title,
          titleZh: rawLook.title_zh || rawLook.title,
          medium: rawLook.medium || "",
          polarity: rawLook.polarity || "",
          swatches: Array.isArray(rawLook.swatches) ? rawLook.swatches.filter((s): s is string => typeof s === "string") : [],
          opticsSummary: rawLook.optics_summary || "",
          motionDamping: rawLook.motion_damping || "",
          invariants: Array.isArray(rawLook.invariants) ? rawLook.invariants.filter((s): s is string => typeof s === "string") : [],
        }
      : null

  const validSubBeatKinds = new Set<SubBeatKind>([
    "motion", "reveal", "accent", "overlay", "camera", "grade", "cutaway", "j_cut", "l_cut", "transition",
  ])
  const toSubBeatKind = (rawKind?: string): SubBeatKind =>
    rawKind && validSubBeatKinds.has(rawKind as SubBeatKind) ? (rawKind as SubBeatKind) : "motion"

  let directorBeats: TimelineDirectorBeat[] = []
  if (rawScore?.beats && rawScore.beats.length > 0) {
    directorBeats = rawScore.beats.map((b, idx) => {
      const start = Math.max(0, typeof b.start_s === "number" ? b.start_s : 0)
      const end = Math.max(start, typeof b.end_s === "number" ? b.end_s : start)
      const subBeats: TimelineSubBeat[] = (b.sub_beats ?? [])
        .filter((sb) => typeof sb.label === "string" && sb.label.trim().length > 0 && !isMachineId(sb.label))
        .map((sb, sbIdx) => ({
          id: sb.id || `sb:${idx}:${sbIdx}`,
          atSeconds: Math.max(0, typeof sb.at_s === "number" ? sb.at_s : start),
          endSeconds: Math.max(
            typeof sb.at_s === "number" ? sb.at_s : start,
            typeof sb.end_s === "number" ? sb.end_s : end,
          ),
          label: sb.label!.trim(),
          kind: toSubBeatKind(sb.kind),
          clipId: sb.clip_id,
          triggerWord: sb.trigger_word,
          detail: sb.detail,
        }))
      const rawVal =
        typeof b.emotion_valence === "number" && Number.isFinite(b.emotion_valence)
          ? b.emotion_valence
          : typeof b.valence === "number" && Number.isFinite(b.valence)
            ? b.valence
            : null
      return {
        sceneId: b.scene_id || `scene-${idx + 1}`,
        number: typeof b.number === "number" ? b.number : idx + 1,
        start,
        end,
        title: (b.title || "").trim(),
        storyRole: typeof b.story_role === "string" ? b.story_role : null,
        causalShift: typeof b.causal_shift === "string" && b.causal_shift.trim() ? b.causal_shift.trim() : null,
        emotionEnergy: typeof b.emotion_energy === "number" ? clamp(Math.round(b.emotion_energy), 1, 10) : null,
        emotionValence: rawVal !== null ? clamp(rawVal, -1, 1) : null,
        stagingMode: typeof b.staging_mode === "string" ? b.staging_mode : null,
        breathOrVacuumS: typeof b.breath_or_vacuum_s === "number" ? b.breath_or_vacuum_s : null,
        soundRole: typeof b.sound_role === "string" ? b.sound_role : null,
        rationale: (b.rationale || "").trim(),
        transitionAfter: b.transition_after ?? null,
        subBeats,
        stemShift: typeof b.sound_cue?.stem_shift === "string" ? b.sound_cue.stem_shift : null,
        drums: typeof b.sound_cue?.drums === "number" ? b.sound_cue.drums : undefined,
        bass: typeof b.sound_cue?.bass === "number" ? b.sound_cue.bass : undefined,
        melodic: typeof b.sound_cue?.melodic === "number" ? b.sound_cue.melodic : undefined,
      }
    })
  } else {
    // Graceful synthesis from existing scenes + visualClips + DirectorLedger + musicActs for legacy/fixture payloads.
    const ledgerPlans = rawLedger?.scene_material_plan ?? []
    directorBeats = scenes.map((sc, idx) => {
      const plan = ledgerPlans.length === scenes.length ? ledgerPlans[idx] : undefined
      const overlappingClips = visualClips.filter(
        (c) =>
          c.end > sc.start + 0.05 &&
          c.start < sc.end - 0.05 &&
          c.objectKind !== "text" &&
          c.trackRole !== "caption" &&
          c.trackRole !== "title" &&
          !(c.objectKind === "video" && c.trackRole !== "overlay" && duration > 4 && c.end - c.start >= duration * 0.85),
      )
      const subBeats: TimelineSubBeat[] = overlappingClips
        .filter((c) => Boolean(c.label) || c.objectKind === "adjustment")
        .map((c) => ({
          id: `syn:${c.clipId}`,
          atSeconds: c.start,
          endSeconds: c.end,
          label: c.label,
          kind:
            c.objectKind === "adjustment" || c.trackRole === "adjustment"
              ? "grade"
              : c.objectKind === "program"
                ? "motion"
                : c.trackRole === "overlay" || c.objectKind === "image"
                  ? "overlay"
                  : "cutaway",
          clipId: c.clipId,
        }))
      const mid = (sc.start + sc.end) / 2
      const act = musicActs.find((a) => mid >= a.start && mid <= a.end) ?? null
      return {
        sceneId: sc.sceneId,
        number: sc.number,
        start: sc.start,
        end: sc.end,
        title: (plan?.scene || sc.label || sc.intent || "").trim(),
        storyRole: typeof plan?.story_role === "string" ? plan.story_role : null,
        causalShift: typeof plan?.causal_shift === "string" && plan.causal_shift.trim() ? plan.causal_shift.trim() : null,
        emotionEnergy: typeof plan?.emotion_energy === "number" ? clamp(Math.round(plan.emotion_energy), 1, 10) : null,
        emotionValence:
          typeof plan?.valence === "number" && Number.isFinite(plan.valence)
            ? clamp(plan.valence, -1, 1)
            : typeof (plan as { emotion_valence?: number } | null)?.emotion_valence === "number" &&
                Number.isFinite((plan as { emotion_valence?: number }).emotion_valence!)
              ? clamp((plan as { emotion_valence?: number }).emotion_valence!, -1, 1)
              : null,
        stagingMode: typeof plan?.staging_mode === "string" ? plan.staging_mode : null,
        breathOrVacuumS: typeof plan?.breath_or_vacuum_s === "number" ? plan.breath_or_vacuum_s : null,
        soundRole: typeof plan?.sound_role === "string" ? plan.sound_role : null,
        rationale: (plan?.materials || sc.visualDescription || sc.intent || "").trim(),
        transitionAfter: sc.transitionAfter,
        subBeats,
        stemShift: act?.stemShift ?? null,
        drums: act?.drums,
        bass: act?.bass,
        melodic: act?.melodic,
      }
    })
  }

  // Resolve genuine authored planned beats (from backend affective_model.planned_beats or authored directorBeats).
  // Legacy guard: strictly require >=2 beats with genuine authored arousal/emotion_energy — never fabricate planned curves!
  const rawAffective = rawScore?.affective_model ?? null
  const rawPlannedBeats = (rawAffective?.planned_beats ?? [])
    .filter(
      (b) =>
        typeof b.arousal === "number" &&
        Number.isFinite(b.arousal) &&
        b.arousal > 0 &&
        typeof b.start_s === "number" &&
        typeof b.end_s === "number" &&
        b.end_s > b.start_s,
    )
    .map<TimelineAffectivePlannedBeat>((b) => ({
      sceneId: b.scene_id,
      number: b.number,
      start: Math.max(0, b.start_s),
      end: Math.max(b.start_s, b.end_s),
      title: (b.title || "").trim(),
      storyRole: b.story_role ?? null,
      causalShift: typeof b.causal_shift === "string" && b.causal_shift.trim() ? b.causal_shift.trim() : null,
      arousal: clamp(b.arousal <= 1.0 ? b.arousal * 10 : b.arousal, 1, 10),
      valence: typeof b.valence === "number" && Number.isFinite(b.valence) ? clamp(b.valence, -1, 1) : null,
      breathS: typeof b.breath_s === "number" && Number.isFinite(b.breath_s) ? b.breath_s : null,
    }))
    .sort((a, b) => a.start - b.start)

  const authoredDirectorBeats: TimelineAffectivePlannedBeat[] =
    rawPlannedBeats.length >= 2
      ? rawPlannedBeats
      : directorBeats
          .filter((b) => typeof b.emotionEnergy === "number" && b.end > b.start)
          .map<TimelineAffectivePlannedBeat>((b) => ({
            sceneId: b.sceneId,
            number: b.number,
            start: b.start,
            end: b.end,
            title: b.title,
            storyRole: b.storyRole,
            causalShift: b.causalShift,
            arousal: clamp(b.emotionEnergy!, 1, 10),
            valence: b.emotionValence,
            breathS: b.breathOrVacuumS,
          }))
          .sort((a, b) => a.start - b.start)

  // Smooth Fritsch-Carlson MonotoneX planned arousal & valence curves (fixes Problem B hard staircase!).
  let plannedEnergyCurve: number[] = []
  let plannedValenceCurve: number[] = []
  if (duration > 0 && authoredDirectorBeats.length >= 2) {
    const bins = 96
    const firstNorm = clamp(authoredDirectorBeats[0].arousal / 10, 0.08, 0.98)
    const lastNorm = clamp(authoredDirectorBeats[authoredDirectorBeats.length - 1].arousal / 10, 0.08, 0.98)
    const arousalPts: Point2D[] = []
    const firstMid = (authoredDirectorBeats[0].start + authoredDirectorBeats[0].end) / 2
    if (firstMid > 0.08) {
      arousalPts.push([0, clamp(firstNorm * 0.85, 0.08, 0.96)])
    }
    for (const beat of authoredDirectorBeats) {
      arousalPts.push([(beat.start + beat.end) / 2, clamp(beat.arousal / 10, 0.08, 0.98)])
    }
    const lastMid =
      (authoredDirectorBeats[authoredDirectorBeats.length - 1].start +
        authoredDirectorBeats[authoredDirectorBeats.length - 1].end) /
      2
    if (duration - lastMid > 0.08) {
      arousalPts.push([duration, clamp(lastNorm * 0.85, 0.08, 0.96)])
    }
    plannedEnergyCurve = buildSmoothControlCurve(arousalPts, duration, bins).map((v, i) => {
      const t = ((i + 0.5) / bins) * duration
      const inVac = vacuums.some((vw) => t >= vw.start && t <= vw.end)
      return clamp(inVac ? v * 0.22 : v, 0.05, 1)
    })

    const valencedBeats = authoredDirectorBeats.filter(
      (b): b is TimelineAffectivePlannedBeat & { valence: number } =>
        typeof b.valence === "number" && Number.isFinite(b.valence),
    )
    if (valencedBeats.length >= 2) {
      const firstV = (valencedBeats[0].valence + 1) / 2
      const lastV = (valencedBeats[valencedBeats.length - 1].valence + 1) / 2
      const valPts: Point2D[] = []
      const vFirstMid = (valencedBeats[0].start + valencedBeats[0].end) / 2
      if (vFirstMid > 0.08) valPts.push([0, clamp(firstV, 0, 1)])
      for (const beat of valencedBeats) {
        valPts.push([(beat.start + beat.end) / 2, clamp((beat.valence + 1) / 2, 0, 1)])
      }
      const vLastMid =
        (valencedBeats[valencedBeats.length - 1].start + valencedBeats[valencedBeats.length - 1].end) / 2
      if (duration - vLastMid > 0.08) valPts.push([duration, clamp(lastV, 0, 1)])
      plannedValenceCurve = buildSmoothControlCurve(valPts, duration, bins).map((v) =>
        clamp(v * 2 - 1, -1, 1),
      )
    }
  }

  // Contiguous 4-stem micro-barcode bands (only when genuine stem levels exist).
  const stemBands: TimelineStemBand[] = musicActs
    .filter((a) => typeof a.drums === "number" || typeof a.bass === "number" || typeof a.melodic === "number")
    .map((a) => ({
      start: a.start,
      end: a.end,
      drums: clamp(a.drums ?? 0, 0, 1),
      bass: clamp(a.bass ?? 0, 0, 1),
      melodic: clamp(a.melodic ?? 0, 0, 1),
      stemShift: a.stemShift ?? null,
      role: a.role,
    }))

  // De-duplicated choreography constellation markers for the Horizon seam & Script margin anchors.
  const rawNodes: TimelineChoreographyNode[] = []
  for (const beat of directorBeats) {
    for (const sb of beat.subBeats) {
      const mappedKind: TimelineChoreographyNode["kind"] =
        sb.kind === "camera"
          ? "camera"
          : sb.kind === "grade"
            ? "grade"
            : sb.kind === "overlay" || sb.kind === "cutaway"
              ? "overlay"
              : "motion"
      rawNodes.push({
        id: sb.id,
        atSeconds: sb.atSeconds,
        endSeconds: sb.endSeconds,
        kind: mappedKind,
        label: sb.label,
        clipId: sb.clipId,
      })
    }
  }
  for (const vw of vacuums) {
    rawNodes.push({
      id: `node-vac:${vw.start.toFixed(2)}`,
      atSeconds: vw.start,
      endSeconds: vw.end,
      kind: "vacuum",
      label: vw.mode,
    })
  }
  rawNodes.sort((a, b) => a.atSeconds - b.atSeconds)
  const choreographyNodes: TimelineChoreographyNode[] = []
  for (const node of rawNodes) {
    const prev = choreographyNodes[choreographyNodes.length - 1]
    if (prev && Math.abs(node.atSeconds - prev.atSeconds) < 0.25 && prev.kind === node.kind) {
      continue
    }
    choreographyNodes.push(node)
  }

  const { curve: energyCurve, components: signalComponents } = buildEnergyCurve(
    duration,
    raw?.waveforms,
    alignedAudioTracks,
    musicActs,
    vacuums,
    words,
    sfxHits,
    voiceWindows,
    musicWindows,
    choreographyNodes,
    keyframes,
    scenes,
    rawAffective?.measured_samples,
    rawAffective?.ssm_summary?.physical_turns_s ?? [],
  )
  const curveAnchors = buildCurveAnchors(duration, energyCurve, vacuums, plannedEnergyCurve)

  const measuredSamples: TimelineAffectiveMeasuredSample[] = (rawAffective?.measured_samples ?? [])
    .filter((s) => typeof s.t === "number" && Number.isFinite(s.t))
    .map((s) => ({
      t: Math.max(0, s.t),
      arousal: clamp(s.arousal, 0, 1),
      valence: clamp(s.valence, -1, 1),
      valenceVis: clamp(s.valence_vis, -1, 1),
      valenceAud: typeof s.valence_aud === "number" && Number.isFinite(s.valence_aud) ? clamp(s.valence_aud, -1, 1) : null,
      story: typeof s.story === "number" && Number.isFinite(s.story) ? clamp(s.story, 0, 1) : null,
      motion: clamp(s.motion, 0, 1),
      motionNorm:
        typeof s.motion_norm === "number" && Number.isFinite(s.motion_norm)
          ? clamp(s.motion_norm, 0, 1)
          : clamp(s.motion * 2.5, 0, 1),
      luma: clamp(s.luma, 0, 1),
      warmth: clamp(s.warmth, -1, 1),
      chroma: clamp(s.chroma, 0, 1),
      cognitiveLoad: clamp(s.cognitive_load, 0, 1),
      syncScore: clamp(s.sync_score, 0, 1),
      barcodeHex: typeof s.barcode_hex === "string" && /^#[0-9a-f]{6}$/i.test(s.barcode_hex) ? s.barcode_hex : "#808080",
    }))
    .sort((a, b) => a.t - b.t)

  const toArousal10 = (v: unknown): number | null => {
    if (typeof v !== "number" || !Number.isFinite(v)) return null
    return Math.round(clamp(v <= 1.0 ? v * 10 : v, 0, 10) * 10) / 10
  }
  const diagnostics: TimelineAffectiveDiagnostic[] = (rawAffective?.diagnostics ?? [])
    .filter((d) => typeof d.start_s === "number" && typeof d.end_s === "number")
    .map((d) => ({
      id: d.id,
      kind: d.kind,
      severity: d.severity,
      start: Math.max(0, d.start_s),
      end: Math.max(d.start_s, d.end_s),
      beatNumber: typeof d.beat_number === "number" ? d.beat_number : null,
      plannedArousal: toArousal10(d.planned_arousal),
      plannedValence: typeof d.planned_valence === "number" ? d.planned_valence : null,
      measuredArousal: toArousal10(d.measured_arousal),
      measuredValence: typeof d.measured_valence === "number" ? d.measured_valence : null,
      causeHint: (d.cause_hint || "").trim(),
    }))

  const rawShapeId = rawAffective?.arc_shape?.id
  const arcShape: { id: AffectiveArcShapeId; confidence: number } =
    rawShapeId && VALID_ARC_SHAPE_IDS.has(rawShapeId as AffectiveArcShapeId)
      ? {
          id: rawShapeId as AffectiveArcShapeId,
          confidence: clamp(rawAffective?.arc_shape?.confidence ?? 0.75, 0, 1),
        }
      : classifyAffectiveArcShape(energyCurve.length >= 3 ? energyCurve : plannedEnergyCurve)

  const affectiveModel: TimelineAffectiveModel = {
    fromBackend: Boolean(rawAffective && (measuredSamples.length > 0 || rawPlannedBeats.length > 0 || diagnostics.length > 0)),
    arcShape,
    plannedBeats: authoredDirectorBeats.length >= 2 ? authoredDirectorBeats : [],
    measuredSamples,
    diagnostics,
    ssmSummary: rawAffective?.ssm_summary ?? null,
    colorTelemetry: rawAffective?.color_telemetry ?? null,
  }

  const rawMix = sb?.audio_mix
  const rawClipList = Array.from(clipById.values())
  const firstVoiceClip = rawClipList.find(
    (c) => c.track_role === "dialogue" || c.track_role === "voice" || c.object_kind === "speech",
  )
  const firstMusicClip = rawClipList.find((c) => c.track_role === "music")
  const firstSfxClip = rawClipList.find(
    (c) => c.track_role === "effect" || c.track_role === "sfx" || c.track_role === "ambience",
  )

  const audioMix: TimelineAudioMix = {
    voice:
      rawMix?.voice || firstVoiceClip || voiceWindows.length > 0 || words.length > 0
        ? {
            voiceId: rawMix?.voice?.voice_id ?? firstVoiceClip?.voice_id ?? null,
            speed: rawMix?.voice?.speed ?? firstVoiceClip?.speed ?? null,
            emotion: rawMix?.voice?.emotion ?? firstVoiceClip?.emotion ?? null,
            gainDb: rawMix?.voice?.gain_db ?? firstVoiceClip?.gain_db ?? null,
            pitchSemitones: rawMix?.voice?.pitch_semitones ?? firstVoiceClip?.pitch_semitones ?? null,
            tone: rawMix?.voice?.tone ?? firstVoiceClip?.tone ?? null,
          }
        : null,
    music:
      rawMix?.music || sb?.music || firstMusicClip || musicActs.length > 0 || musicWindows.length > 0
        ? {
            title: rawMix?.music?.title ?? musicArc?.title ?? sb?.music?.title ?? null,
            bpm:
              typeof (rawMix?.music?.bpm ?? musicArc?.bpm ?? sb?.music?.bpm) === "number"
                ? Math.round((rawMix?.music?.bpm ?? musicArc?.bpm ?? sb?.music?.bpm) as number)
                : null,
            key: rawMix?.music?.key ?? sb?.music?.key ?? null,
            gainDb: rawMix?.music?.gain_db ?? sb?.music?.gain_db ?? firstMusicClip?.gain_db ?? null,
            pitchSemitones:
              rawMix?.music?.pitch_semitones ??
              sb?.music?.pitch_semitones ??
              firstMusicClip?.pitch_semitones ??
              null,
            tone: rawMix?.music?.tone ?? sb?.music?.tone ?? firstMusicClip?.tone ?? null,
            duckMode: rawMix?.music?.duck_mode ?? sb?.music?.duck_mode ?? firstMusicClip?.duck_mode ?? null,
          }
        : null,
    sfx:
      rawMix?.sfx || firstSfxClip || sfxHits.length > 0
        ? {
            count: rawMix?.sfx?.count ?? sfxHits.length,
            gainDb: rawMix?.sfx?.gain_db ?? firstSfxClip?.gain_db ?? null,
            pitchSemitones: rawMix?.sfx?.pitch_semitones ?? firstSfxClip?.pitch_semitones ?? null,
            tone: rawMix?.sfx?.tone ?? firstSfxClip?.tone ?? null,
          }
        : null,
  }

  return {
    duration,
    scenes,
    words,
    phrases,
    hasTranscript,
    visualClips,
    motionSpans,
    keyframes,
    sfxHits,
    musicActs,
    vacuums,
    beats,
    bpm: typeof musicArc?.bpm === "number" ? Math.round(musicArc.bpm) : typeof sb?.music?.bpm === "number" ? Math.round(sb.music.bpm) : null,
    musicTitle: musicArc?.title ?? sb?.music?.title ?? null,
    stemsAvailable: Boolean(musicArc?.stems_available),
    voiceWindows,
    musicWindows,
    energyCurve,
    voiceCurve,
    musicCurve,
    plannedEnergyCurve,
    plannedValenceCurve,
    affectiveModel,
    signalComponents,
    curveAnchors,
    audioMix,
    rhythmAxis,
    styleAnchor,
    visualLook,
    directorBeats,
    choreographyNodes,
    stemBands,
    scriptEvents,
    accentTicks,
    rawWaveforms: raw?.waveforms,
    alignedAudioTracks,
  }
}

export type TimelineAnnotationTarget =
  | { kind: "range"; start: number; end: number; snippet?: string }
  | { kind: "event"; event: TimelineScriptEvent; displayLabel: string }
  | { kind: "word"; word: TimelineWord }
  | { kind: "keyframe"; keyframe: TimelineKeyframe; displayLabel?: string }
  | { kind: "clip"; clip: TimelineVisualClip; displayLabel?: string }
  | { kind: "sub_beat"; subBeat: TimelineSubBeat; displayLabel?: string }
  | { kind: "visual_look"; look: TimelineVisualLook | null; styleAnchor?: string | null; displayLabel: string }
  | { kind: "music_act"; act: TimelineMusicAct; roleLabel: string }
  | { kind: "vacuum"; vacuum: TimelineVacuum; modeLabel: string }
  | { kind: "sfx"; sfx: TimelineSfxHit; displayLabel?: string }
  | {
      kind: "audio_channel"
      channel: "voice" | "music" | "sfx"
      atSeconds: number
      displayLabel: string
      settingsSummary?: string
    }
  | {
      kind: "blueprint_beat"
      beatNumber: number
      title: string
      start: number
      end: number
      plannedArousal?: number | null
      plannedValence?: number | null
      measuredArousal?: number | null
      measuredValence?: number | null
      causalShift?: string | null
      causeHint?: string | null
    }
  | {
      kind: "affective_diagnostic"
      diagnostic: TimelineAffectiveDiagnostic
      displayLabel: string
    }

function averageEnergyForSpan(data: SemanticTimelineData, start: number, end: number): number | null {
  if (!data.energyCurve.length || data.duration <= 0) return null
  const lo = clamp(Math.floor((start / data.duration) * data.energyCurve.length), 0, data.energyCurve.length - 1)
  const hi = clamp(Math.ceil((end / data.duration) * data.energyCurve.length), lo, data.energyCurve.length - 1)
  let sum = 0
  let count = 0
  for (let i = lo; i <= hi; i++) {
    sum += data.energyCurve[i]
    count++
  }
  return count > 0 ? sum / count : null
}

/**
 * Compile a rich, silent multi-modal snapshot of [start, end] into a concise bracketed string
 * so the AI Director knows exact scenes, active clips, keyframes, music act, energy level,
 * vacuums, and nearby beats without forcing the user to click technical sub-items.
 */
function buildUnifiedMomentSnapshot(
  data: SemanticTimelineData | undefined,
  start: number,
  end: number,
): string {
  if (!data) return ""
  const parts: string[] = []

  const overlappingScenes = data.scenes.filter((s) => s.end > start + 0.05 && s.start < end - 0.05)
  if (overlappingScenes.length > 0) {
    parts.push(`scenes=${overlappingScenes.map((s) => s.sceneId).slice(0, 3).join(",")}`)
  }

  const activeClips = data.visualClips.filter((c) => c.end > start + 0.05 && c.start < end - 0.05)
  if (activeClips.length > 0) {
    parts.push(
      `clips=${activeClips
        .slice(0, 4)
        .map((c) => `${c.clipId}(${c.objectKind})`)
        .join(",")}`,
    )
  }

  const spanKeyframes = data.keyframes.filter((kf) => kf.atSeconds >= start - 0.4 && kf.atSeconds <= end + 0.4)
  if (spanKeyframes.length > 0) {
    parts.push(
      `keyframes=${spanKeyframes
        .slice(0, 3)
        .map((kf) => `${kf.clipId}:${kf.property}@${kf.atSeconds.toFixed(1)}s`)
        .join(",")}`,
    )
  }

  const overlappingBeat = data.directorBeats.find((b) => b.end > start + 0.05 && b.start < end - 0.05)
  if (overlappingBeat?.storyRole) {
    parts.push(`story_role=${overlappingBeat.storyRole}`)
  }
  if (overlappingBeat?.causalShift) {
    parts.push(`causal_shift="${overlappingBeat.causalShift.slice(0, 96)}"`)
  }
  if (overlappingBeat?.emotionEnergy != null) {
    parts.push(`planned_energy=${overlappingBeat.emotionEnergy}/10`)
  }

  const act = data.musicActs.find((a) => a.end > start + 0.05 && a.start < end - 0.05)
  if (act) {
    parts.push(`music_act=${act.stemShift || act.role}`)
  }

  const avgEnergy = averageEnergyForSpan(data, start, end)
  if (avgEnergy !== null) {
    const band = avgEnergy < 0.3 ? "low" : avgEnergy > 0.7 ? "high" : "mid"
    parts.push(`energy=${avgEnergy.toFixed(2)}(${band})`)
  }
  if (data.visualLook) {
    parts.push(`look=${data.visualLook.lookId}`)
  }

  const spanVacuums = data.vacuums.filter((v) => v.end > start && v.start < end)
  if (spanVacuums.length > 0) {
    parts.push(`vacuums=${spanVacuums.map((v) => `${v.mode}@${v.start.toFixed(1)}-${v.end.toFixed(1)}s`).slice(0, 2).join(",")}`)
  }

  const spanBeats = data.beats.filter((b) => b >= start && b <= end)
  if (spanBeats.length > 0) {
    parts.push(`beats=${spanBeats.slice(0, 6).map((b) => b.toFixed(2)).join(",")}`)
  }

  if (!parts.length) return ""
  return ` {${parts.join(" ")}}`
}

export function buildTimelineTargetMention(
  target: TimelineAnnotationTarget,
  {
    targetId,
    movieLabel,
    timeline,
  }: {
    targetId: string
    movieLabel: string
    timeline?: SemanticTimelineData
  },
): { mention: ChatMention; metaLabel: string } {
  switch (target.kind) {
    case "range": {
      const span = formatTimeRange(target.start, target.end)
      const derivedSnippet =
        target.snippet?.trim() || (timeline ? extractSnippetForRange(timeline.words, target.start, target.end, 28) : undefined)
      const cleanSnippet = derivedSnippet?.replace(/\s+/g, " ").slice(0, 28)
      const label = cleanSnippet
        ? `${movieLabel} · ${span} 「${cleanSnippet}」`
        : `${movieLabel} · ${span}`
      const snapshot = buildUnifiedMomentSnapshot(timeline, target.start, target.end)
      const quoteCore = cleanSnippet ? `[time=${span}] ${cleanSnippet}` : `[time=${span}]`
      return {
        mention: {
          type: "output",
          id: targetId,
          label,
          quote: `${quoteCore}${snapshot}`.slice(0, 480),
        },
        metaLabel: cleanSnippet ? `${span} · 「${cleanSnippet}」` : span,
      }
    }
    case "event": {
      const ev = target.event
      const span =
        ev.endSeconds - ev.atSeconds >= 0.25
          ? formatTimeRange(ev.atSeconds, ev.endSeconds)
          : formatCompactStamp(ev.atSeconds)
      const snippet = timeline ? extractSnippetForRange(timeline.words, ev.atSeconds, Math.max(ev.endSeconds, ev.atSeconds + 1.2), 20) : undefined
      const label = `${movieLabel} · ${span} · ${target.displayLabel}`
      const snapshot = buildUnifiedMomentSnapshot(timeline, ev.atSeconds, Math.max(ev.endSeconds, ev.atSeconds + 0.5))
      const detail = ev.kind === "vacuum"
        ? `[vacuum_window=${ev.vacuumMode || "hard_stop_keep_tail"} time=${span}]`
        : `[${ev.kind} clip=${ev.clipId || ""} object=${ev.objectId || ""} label="${target.displayLabel}" time=${span}]`
      return {
        mention: {
          type: "output",
          id: targetId,
          label,
          quote: `${detail}${snippet ? ` 「${snippet}」` : ""}${snapshot}`.slice(0, 480),
        },
        metaLabel: `${span} · ${target.displayLabel}`,
      }
    }
    case "word": {
      const stamp = formatCompactStamp(target.word.start)
      const text = target.word.text.trim()
      const snapshot = buildUnifiedMomentSnapshot(timeline, target.word.start, Math.max(target.word.end, target.word.start + 0.5))
      return {
        mention: {
          type: "output",
          id: targetId,
          label: `${movieLabel} · ${stamp} 「${text}」`,
          quote: `[word="${text}" time=${stamp}${target.word.clipId ? ` clip=${target.word.clipId}` : ""}${target.word.cueId ? ` cue=${target.word.cueId}` : ""}]${snapshot}`.slice(0, 480),
        },
        metaLabel: `${stamp} · 「${text}」`,
      }
    }
    case "keyframe": {
      const kf = target.keyframe
      const stamp = formatCompactStamp(kf.atSeconds)
      const name = target.displayLabel || kf.clipLabel || kf.property
      return {
        mention: {
          type: "output",
          id: targetId,
          label: `${movieLabel} · ${stamp} · ${name} (${kf.property})`,
          quote: `[keyframe clip=${kf.clipId} object=${kf.objectId} animation=${kf.animationId} property=${kf.property} frame=${kf.atFrame} easing=${kf.easing} time=${stamp}]`,
        },
        metaLabel: `${stamp} · ${name} · ${kf.property}`,
      }
    }
    case "clip": {
      const span = formatTimeRange(target.clip.start, target.clip.end)
      const name = target.displayLabel || target.clip.label || target.clip.objectKind
      return {
        mention: {
          type: "output",
          id: targetId,
          label: `${movieLabel} · ${span} · ${name}`,
          quote: `[clip=${target.clip.clipId} object=${target.clip.objectId} kind=${target.clip.objectKind} time=${span}]`,
        },
        metaLabel: `${span} · ${name}`,
      }
    }
    case "sub_beat": {
      const sb = target.subBeat
      const span =
        sb.endSeconds - sb.atSeconds >= 0.25
          ? formatTimeRange(sb.atSeconds, sb.endSeconds)
          : formatCompactStamp(sb.atSeconds)
      const name = target.displayLabel || sb.label || sb.kind
      const snapshot = buildUnifiedMomentSnapshot(timeline, sb.atSeconds, Math.max(sb.endSeconds, sb.atSeconds + 0.5))
      return {
        mention: {
          type: "output",
          id: targetId,
          label: `${movieLabel} · ${span} · ${name}`,
          quote: `[choreography kind=${sb.kind}${sb.clipId ? ` clip=${sb.clipId}` : ""} label="${name}" time=${span}]${snapshot}`.slice(0, 480),
        },
        metaLabel: `${span} · ${name}`,
      }
    }
    case "visual_look": {
      const name = target.displayLabel
      const lookTag = target.look ? `look=${target.look.lookId} title="${target.look.title}"` : "look=custom"
      return {
        mention: {
          type: "output",
          id: targetId,
          label: `${movieLabel} · ${name}`,
          quote: `[visual_world ${lookTag}${target.styleAnchor ? ` anchor="${target.styleAnchor.slice(0, 140)}"` : ""}]`.slice(0, 480),
        },
        metaLabel: name,
      }
    }
    case "music_act": {
      const span = formatTimeRange(target.act.start, target.act.end)
      return {
        mention: {
          type: "output",
          id: targetId,
          label: `${movieLabel} · ${span} · ${target.roleLabel}`,
          quote: `[music_act=${target.act.role} time=${span}]`,
        },
        metaLabel: `${span} · ${target.roleLabel}`,
      }
    }
    case "vacuum": {
      const span = formatTimeRange(target.vacuum.start, target.vacuum.end)
      return {
        mention: {
          type: "output",
          id: targetId,
          label: `${movieLabel} · ${span} · ${target.modeLabel}`,
          quote: `[vacuum_window=${target.vacuum.mode} time=${span}]`,
        },
        metaLabel: `${span} · ${target.modeLabel}`,
      }
    }
    case "sfx": {
      const stamp = formatCompactStamp(target.sfx.start)
      const name = target.displayLabel || target.sfx.label || "SFX"
      return {
        mention: {
          type: "output",
          id: targetId,
          label: `${movieLabel} · ${stamp} · ${name}`,
          quote: `[sfx clip=${target.sfx.clipId} label="${name}" time=${stamp}]`,
        },
        metaLabel: `${stamp} · ${name}`,
      }
    }
    case "audio_channel": {
      const stamp = formatCompactStamp(target.atSeconds)
      const snapshot = buildUnifiedMomentSnapshot(
        timeline,
        Math.max(0, target.atSeconds - 0.8),
        target.atSeconds + 1.2,
      )
      const extra = target.settingsSummary ? ` ${target.settingsSummary}` : ""
      return {
        mention: {
          type: "output",
          id: targetId,
          label: `${movieLabel} · ${stamp} · ${target.displayLabel}`,
          quote: `[audio_channel=${target.channel} time=${stamp}${extra}]${snapshot}`.slice(0, 480),
        },
        metaLabel: `${stamp} · ${target.displayLabel}`,
      }
    }
    case "blueprint_beat": {
      const span = formatTimeRange(target.start, target.end)
      const actTag = `Act ${String(target.beatNumber).padStart(2, "0")}`
      const formatVec = (v?: number | null, a?: number | null) => {
        const parts: string[] = []
        if (typeof v === "number" && Number.isFinite(v)) {
          parts.push(`V:${v >= 0 ? "+" : ""}${v.toFixed(2)}`)
        }
        if (typeof a === "number" && Number.isFinite(a)) {
          parts.push(`A:${a.toFixed(1)}`)
        }
        return parts.length > 0 ? `(${parts.join(", ")})` : null
      }
      const plannedVec = formatVec(target.plannedValence, target.plannedArousal)
      const actualVec = formatVec(target.measuredValence, target.measuredArousal)
      const quoteParts = [`time=${span}`, `beat=${actTag}`]
      if (plannedVec) quoteParts.push(`planned=${plannedVec}`)
      if (actualVec) quoteParts.push(`actual=${actualVec}`)
      if (target.causalShift) quoteParts.push(`causal="${target.causalShift.slice(0, 120)}"`)
      if (target.causeHint) quoteParts.push(`cause=${target.causeHint.slice(0, 120)}`)
      const snapshot = buildUnifiedMomentSnapshot(timeline, target.start, target.end)
      const beatDisplay = target.title ? `${actTag} · ${target.title}` : actTag
      return {
        mention: {
          type: "output",
          id: targetId,
          label: `${movieLabel} · ${span} · ${beatDisplay}`,
          quote: `[${quoteParts.join(" | ")}]${snapshot}`.slice(0, 480),
        },
        metaLabel: `${span} · ${beatDisplay}`,
      }
    }
    case "affective_diagnostic": {
      const diag = target.diagnostic
      const span = formatTimeRange(diag.start, diag.end)
      const actTag =
        diag.beatNumber != null ? `Act ${String(diag.beatNumber).padStart(2, "0")}` : diag.kind
      const formatVec = (v?: number | null, a?: number | null) => {
        const parts: string[] = []
        if (typeof v === "number" && Number.isFinite(v)) {
          parts.push(`V:${v >= 0 ? "+" : ""}${v.toFixed(2)}`)
        }
        if (typeof a === "number" && Number.isFinite(a)) {
          parts.push(`A:${a.toFixed(1)}`)
        }
        return parts.length > 0 ? `(${parts.join(", ")})` : null
      }
      const plannedVec = formatVec(diag.plannedValence, diag.plannedArousal)
      const actualVec = formatVec(diag.measuredValence, diag.measuredArousal)
      const quoteParts = [`time=${span}`, `beat=${actTag}`]
      if (plannedVec) quoteParts.push(`planned=${plannedVec}`)
      if (actualVec) quoteParts.push(`actual=${actualVec}`)
      if (diag.causeHint) quoteParts.push(`cause=${diag.causeHint.slice(0, 140)}`)
      const snapshot = buildUnifiedMomentSnapshot(timeline, diag.start, diag.end)
      return {
        mention: {
          type: "output",
          id: targetId,
          label: `${movieLabel} · ${span} · ${target.displayLabel}`,
          quote: `[${quoteParts.join(" | ")}]${snapshot}`.slice(0, 480),
        },
        metaLabel: `${span} · ${target.displayLabel}`,
      }
    }
  }
}

export function activeElementsAtTime(data: SemanticTimelineData, seconds: number) {
  const activeScene =
    data.scenes.find((s) => seconds >= s.start && seconds <= s.end) ?? null
  const activeClips = data.visualClips.filter(
    (c) => seconds >= c.start - 0.05 && seconds <= c.end + 0.05,
  )
  const nearbyKeyframes = data.keyframes.filter(
    (kf) => Math.abs(kf.atSeconds - seconds) <= 1.5,
  )
  const activeMusicAct =
    data.musicActs.find((a) => seconds >= a.start && seconds <= a.end) ?? null
  const activeVacuum =
    data.vacuums.find((v) => seconds >= v.start - 0.1 && v.end + 0.1 >= seconds) ?? null
  const nearbySfx = data.sfxHits.filter(
    (s) => seconds >= s.start - 0.5 && seconds <= s.end + 0.5,
  )
  return {
    activeScene,
    activeClips,
    nearbyKeyframes,
    activeMusicAct,
    activeVacuum,
    nearbySfx,
  }
}
