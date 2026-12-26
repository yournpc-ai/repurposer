import { formatTimeRange } from "@/lib/mediaRegionSelection"
import type { ChatMention } from "@/lib/mentions"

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
  drums?: number
  bass?: number
  melodic?: number
  stems?: { drums?: number; bass?: number; melodic?: number }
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
    music?: { title?: string | null; bpm?: number | null; duration_seconds?: number } | null
    audio_windows?: {
      voice?: [number, number][]
      music?: [number, number][]
      sfx?: [number, number][]
    }
    unassigned_clips?: RawStoryboardClip[]
  }
  duration_seconds?: number
  scenes?: RawStoryboardScene[]
  words?: Array<{ text?: string; start?: number; end?: number; clip_id?: string; cue_id?: string }>
  dialogue?: Record<string, string>
  waveforms?: Record<string, RawWaveformEnvelope>
  music_arc?: RawMusicArc | null
}

export interface TimelineWord {
  text: string
  start: number
  end: number
  clipId?: string
  cueId?: string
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
  narration: string
  start: number
  end: number
  transitionAfter: string | null
  sfxCount: number
}

export interface TimelineMusicAct {
  start: number
  end: number
  role: string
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

export interface SemanticTimelineData {
  duration: number
  scenes: TimelineScene[]
  words: TimelineWord[]
  /** True when the cut contains spoken transcript or narration (pure-visual cuts hide the left script column). */
  hasTranscript: boolean
  visualClips: TimelineVisualClip[]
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
  /** Truthfully sampled [0..1] emotion/energy contour from real waveforms, DAW acts, or speech cadence. */
  energyCurve: number[]
  /** Restrained, de-duplicated editorial markers (B-roll / floating cards / vacuum stops) for the script stream. */
  scriptEvents: TimelineScriptEvent[]
  /** Read-only rhythm accent ticks along the bottom edge of the slim Emotion X-Ray strip. */
  accentTicks: TimelineAccentTick[]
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
  const idx = Math.floor(sourceSecond / step)
  if (idx < 0 || idx >= envelope.rms.length) return null
  const val = envelope.rms[idx]
  return typeof val === "number" && Number.isFinite(val) ? clamp(val, 0, 1) : null
}

interface AlignedAudioTrack {
  snapshotId: string
  start: number
  end: number
  sourceIn: number
  weight: number
}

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
  bins = 120,
): number[] {
  if (duration <= 0) return []
  const usableTracks = alignedTracks.filter((tr) => waveforms?.[tr.snapshotId]?.rms?.length)
  const hasRealSignals = Boolean(
    usableTracks.length ||
      musicActs.length ||
      words.length ||
      sfxHits.length ||
      voiceWindows.length ||
      musicWindows.length,
  )
  if (!hasRealSignals) return []

  const raw: number[] = []
  let maxVal = 0
  const binHalf = Math.max(0.25, duration / bins)

  for (let i = 0; i < bins; i++) {
    const t = ((i + 0.5) / bins) * duration
    let level = 0

    for (const tr of usableTracks) {
      if (t >= tr.start && t <= tr.end) {
        const srcT = tr.sourceIn + (t - tr.start)
        const sampled = sampleEnvelopeAt(waveforms?.[tr.snapshotId], srcT)
        if (sampled !== null) level = Math.max(level, sampled * tr.weight)
      }
    }

    if (level === 0 && musicActs.length > 0) {
      const act = musicActs.find((a) => t >= a.start && t <= a.end)
      if (act) level = act.energy
    }

    if (level === 0 && words.length > 0) {
      const localWords = words.filter((w) => w.end >= t - binHalf * 1.4 && w.start <= t + binHalf * 1.4)
      if (localWords.length > 0) {
        const speaking = words.some((w) => t >= w.start - 0.05 && t <= w.end + 0.05)
        const density = clamp(localWords.length / 4.5, 0.2, 0.85)
        level = speaking ? Math.max(0.35, density) : density * 0.45
      } else if (voiceWindows.some(([a, b]) => t >= a && t <= b)) {
        level = 0.22
      } else if (musicWindows.some(([a, b]) => t >= a && t <= b)) {
        level = 0.28
      }
    } else if (level === 0 && (voiceWindows.length > 0 || musicWindows.length > 0)) {
      if (voiceWindows.some(([a, b]) => t >= a && t <= b)) level = 0.42
      else if (musicWindows.some(([a, b]) => t >= a && t <= b)) level = 0.3
    }

    if (sfxHits.some((s) => Math.abs(s.start - t) <= binHalf * 0.9)) {
      level = Math.max(level, 0.88)
    }

    if (vacuums.some((v) => t >= v.start && t <= v.end)) {
      level *= 0.14
    }

    raw.push(level)
    if (level > maxVal) maxVal = level
  }

  if (maxVal <= 0.001) return []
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

export function extractSemanticTimeline(
  raw: RawStoryboardRead | null | undefined,
  fallbackDuration: number,
): SemanticTimelineData {
  const sb = raw?.storyboard
  const rawScenes = sb?.scenes ?? raw?.scenes ?? []
  const dialogueMap = raw?.dialogue ?? {}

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
    scenes.push({
      sceneId,
      number: typeof scene.number === "number" ? scene.number : idx + 1,
      label: (scene.label || scene.intent || "").trim(),
      intent: (scene.intent || "").trim(),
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
        alignedAudioTracks.push({ snapshotId, start, end, sourceIn, weight: 1.0 })
      } else if (trackRole === "dialogue" || trackRole === "voice" || objectKind === "video") {
        alignedAudioTracks.push({ snapshotId, start, end, sourceIn, weight: 0.9 })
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
      (w): w is { text: string; start: number; end: number; clip_id?: string; cue_id?: string } =>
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

  const energyCurve = buildEnergyCurve(
    duration,
    raw?.waveforms,
    alignedAudioTracks,
    musicActs,
    vacuums,
    words,
    sfxHits,
    voiceWindows,
    musicWindows,
  )

  const scriptEvents = buildScriptEvents(visualClips, vacuums, duration)
  const accentTicks = buildAccentTicks(scriptEvents, keyframes, sfxHits)
  const hasTranscript = words.length > 0 || scenes.some((s) => Boolean(s.narration))

  return {
    duration,
    scenes,
    words,
    hasTranscript,
    visualClips,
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
    scriptEvents,
    accentTicks,
  }
}

export type TimelineAnnotationTarget =
  | { kind: "range"; start: number; end: number; snippet?: string }
  | { kind: "event"; event: TimelineScriptEvent; displayLabel: string }
  | { kind: "word"; word: TimelineWord }
  | { kind: "keyframe"; keyframe: TimelineKeyframe; displayLabel?: string }
  | { kind: "clip"; clip: TimelineVisualClip; displayLabel?: string }
  | { kind: "music_act"; act: TimelineMusicAct; roleLabel: string }
  | { kind: "vacuum"; vacuum: TimelineVacuum; modeLabel: string }
  | { kind: "sfx"; sfx: TimelineSfxHit; displayLabel?: string }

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

  const act = data.musicActs.find((a) => a.end > start + 0.05 && a.start < end - 0.05)
  if (act) {
    parts.push(`music_act=${act.role}`)
  }

  const avgEnergy = averageEnergyForSpan(data, start, end)
  if (avgEnergy !== null) {
    const band = avgEnergy < 0.3 ? "low" : avgEnergy > 0.7 ? "high" : "mid"
    parts.push(`energy=${avgEnergy.toFixed(2)}(${band})`)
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
