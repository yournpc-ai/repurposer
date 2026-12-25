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
  start?: number
  end?: number
  role?: string
  energy?: string
  drums?: number
  bass?: number
  melodic?: number
}

export interface RawMusicArc {
  snapshot_id?: string | null
  title?: string | null
  bpm?: number | null
  stems_available?: boolean
  start_s?: number
  end_s?: number
  source_in_s?: number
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
  words?: Array<{ text?: string; start?: number; end?: number; clip_id?: string }>
  dialogue?: Record<string, string>
  waveforms?: Record<string, RawWaveformEnvelope>
  music_arc?: RawMusicArc | null
}

export interface TimelineWord {
  text: string
  start: number
  end: number
  clipId?: string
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

export interface SemanticTimelineData {
  duration: number
  scenes: TimelineScene[]
  words: TimelineWord[]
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
}

const ROLE_ENERGY: Record<string, number> = {
  silent: 0.04,
  sparse_intro: 0.28,
  resolve: 0.34,
  low: 0.28,
  medium: 0.56,
  groove: 0.72,
  high: 0.86,
  climax: 0.96,
}

const MACHINE_ID_RE =
  /^(?:(?:obj|clip|seq|prog|node|anim|scene|track|asset|snap|layer|el|sfx|bgm|aud|vid|img)[_-][a-z0-9_-]{3,}|[0-9a-f]{8,}|[0-9a-f]{8}-[0-9a-f-]{27,})$/i

export function isMachineId(text: string | null | undefined): boolean {
  if (!text) return true
  const trimmed = text.trim()
  if (!trimmed) return true
  if (MACHINE_ID_RE.test(trimmed)) return true
  // Reject strings like "obj_seq_b56a034f11ce" or "obj_20b23c7..."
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

    // 1. Sample aligned real RMS envelopes (music + dialogue + video audio)
    for (const tr of usableTracks) {
      if (t >= tr.start && t <= tr.end) {
        const srcT = tr.sourceIn + (t - tr.start)
        const sampled = sampleEnvelopeAt(waveforms?.[tr.snapshotId], srcT)
        if (sampled !== null) level = Math.max(level, sampled * tr.weight)
      }
    }

    // 2. Blend with DAW MusicAct energy when RMS envelope wasn't present
    if (level === 0 && musicActs.length > 0) {
      const act = musicActs.find((a) => t >= a.start && t <= a.end)
      if (act) level = act.energy
    }

    // 3. Fallback to real spoken word cadence & breathing pauses when no waveform/act exists
    if (level === 0 && words.length > 0) {
      const localWords = words.filter((w) => w.end >= t - binHalf * 1.4 && w.start <= t + binHalf * 1.4)
      if (localWords.length > 0) {
        // Real speaking density (faster delivery = higher intensity; silent breath gaps drop low)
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

    // 4. Accentuate real SFX transient hits slightly on the contour
    if (sfxHits.some((s) => Math.abs(s.start - t) <= binHalf * 0.9)) {
      level = Math.max(level, 0.88)
    }

    // 5. Reflect explicit vacuum pocket drop visually
    if (vacuums.some((v) => t >= v.start && t <= v.end)) {
      level *= 0.14
    }

    raw.push(level)
    if (level > maxVal) maxVal = level
  }

  if (maxVal <= 0.001) return []
  // Smooth 5-tap kernel for an editorial-grade curve silhouette.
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

/** Merge keyframes on the same clip within 0.15s into one clean anchor so simultaneous x/y/scale/opacity never pile into a blob. */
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
      (w): w is { text: string; start: number; end: number; clip_id?: string } =>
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
    }))
    .sort((a, b) => a.start - b.start)

  const musicArc = raw?.music_arc
  if (
    musicArc?.snapshot_id &&
    typeof musicArc.start_s === "number" &&
    typeof musicArc.end_s === "number" &&
    !alignedAudioTracks.some((t) => t.snapshotId === musicArc.snapshot_id)
  ) {
    alignedAudioTracks.push({
      snapshotId: musicArc.snapshot_id,
      start: musicArc.start_s,
      end: musicArc.end_s,
      sourceIn: musicArc.source_in_s ?? 0,
      weight: 1.0,
    })
  }
  for (const vc of musicArc?.voice_clips ?? []) {
    if (
      vc.snapshot_id &&
      typeof vc.start_s === "number" &&
      typeof vc.end_s === "number" &&
      !alignedAudioTracks.some((t) => t.snapshotId === vc.snapshot_id && t.start === vc.start_s)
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
      const start = typeof sec.start_s === "number" ? sec.start_s : (sec.start ?? 0)
      const end = typeof sec.end_s === "number" ? sec.end_s : (sec.end ?? start)
      const role = (sec.role || sec.energy || "groove").trim()
      const derivedEnergy =
        typeof sec.drums === "number" || typeof sec.bass === "number" || typeof sec.melodic === "number"
          ? clamp((sec.drums ?? 0.5) * 0.45 + (sec.bass ?? 0.5) * 0.25 + (sec.melodic ?? 0.5) * 0.3, 0.05, 1)
          : (ROLE_ENERGY[role] ?? 0.55)
      return {
        start: Math.max(0, start),
        end: Math.max(start, end),
        role,
        energy: derivedEnergy,
        drums: sec.drums,
        bass: sec.bass,
        melodic: sec.melodic,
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

  return {
    duration,
    scenes,
    words,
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
  }
}

export type TimelineAnnotationTarget =
  | { kind: "range"; start: number; end: number; snippet?: string }
  | { kind: "word"; word: TimelineWord }
  | { kind: "keyframe"; keyframe: TimelineKeyframe; displayLabel?: string }
  | { kind: "clip"; clip: TimelineVisualClip; displayLabel?: string }
  | { kind: "music_act"; act: TimelineMusicAct; roleLabel: string }
  | { kind: "vacuum"; vacuum: TimelineVacuum; modeLabel: string }
  | { kind: "sfx"; sfx: TimelineSfxHit; displayLabel?: string }

export function buildTimelineTargetMention(
  target: TimelineAnnotationTarget,
  {
    targetId,
    movieLabel,
  }: {
    targetId: string
    movieLabel: string
  },
): { mention: ChatMention; metaLabel: string } {
  switch (target.kind) {
    case "range": {
      const span = formatTimeRange(target.start, target.end)
      const cleanSnippet = target.snippet?.trim().replace(/\s+/g, " ").slice(0, 28)
      const label = cleanSnippet
        ? `${movieLabel} · ${span} 「${cleanSnippet}」`
        : `${movieLabel} · ${span}`
      return {
        mention: {
          type: "output",
          id: targetId,
          label,
          ...(cleanSnippet ? { quote: `[time=${span}] ${cleanSnippet}` } : { quote: `[time=${span}]` }),
        },
        metaLabel: cleanSnippet ? `${span} · ${cleanSnippet}` : span,
      }
    }
    case "word": {
      const stamp = formatCompactStamp(target.word.start)
      const text = target.word.text.trim()
      return {
        mention: {
          type: "output",
          id: targetId,
          label: `${movieLabel} · ${stamp} 「${text}」`,
          quote: `[word="${text}" time=${stamp}${target.word.clipId ? ` clip=${target.word.clipId}` : ""}]`,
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
        metaLabel: `${stamp} · ◆ ${name} · ${kf.property}`,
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
