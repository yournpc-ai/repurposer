"use client"

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import {
  Film,
  Image as ImageIcon,
  Layers,
  Music2,
  Pause,
  Play,
  Scan,
  SlidersHorizontal,
  Sparkles,
  Volume2,
  VolumeX,
  X,
} from "@/components/ui/icons"
import { Spinner } from "@/components/ui/spinner-clean"
import type { DirectorPin } from "@/lib/directorPins"
import type { FourBusLevels } from "@/lib/fourBusWebAudio"
import { formatTimeRange } from "@/lib/mediaRegionSelection"
import {
  buildDirectorCraftCues,
  extractSnippetForRange,
  isMeaningfulMusicRole,
  sampleMomentTelemetry,
  type CraftCueKind,
  type DirectorCraftCue,
  type SemanticTimelineData,
  type TimelineAnnotationTarget,
} from "@/lib/semanticTimeline"
import type { FilmstripFrame } from "@/lib/videoFrameSampler"
import { cn } from "@/lib/utils"
import { formatClockSeconds } from "./MediaTransportBar"
import type { ViewportAnchorRect } from "./RegionNotePopover"

const DRAG_THRESHOLD_PX = 6
const MIN_RANGE_SECONDS = 0.2
const METER_SEGMENTS = 26

export interface TimelineSelectedRange {
  start: number
  end: number
  snippet?: string
}

function clamp(v: number, min: number, max: number) {
  return Math.min(max, Math.max(min, v))
}

function pct(seconds: number, duration: number): string {
  if (duration <= 0) return "0%"
  return `${clamp((seconds / duration) * 100, 0, 100)}%`
}

function rectFromElement(el: Element | null | undefined): ViewportAnchorRect | null {
  if (!el) return null
  const r = el.getBoundingClientRect()
  if (r.width === 0 && r.height === 0 && r.left === 0 && r.top === 0) return null
  return { left: r.left, top: r.top, width: r.width, height: r.height }
}

function computeRulerTicks(duration: number, railWidth: number): { majors: number[]; step: number } {
  if (duration <= 0) return { majors: [], step: 5 }
  const pxPerSec = railWidth > 0 ? railWidth / duration : 16
  const candidates = [1, 2, 5, 10, 15, 30, 60]
  const step = candidates.find((s) => s * pxPerSec >= 72) ?? 60
  const majors: number[] = []
  for (let t = 0; t <= duration; t += step) {
    majors.push(t)
  }
  return { majors, step }
}

function buildCurvePaths(curve: number[]): { line: string; area: string } | null {
  if (curve.length < 2) return null
  const pts = curve.map((v, i) => {
    const x = (i / (curve.length - 1)) * 100
    const y = 30 - clamp(v, 0, 1) * 24
    return [x, y] as const
  })
  let line = `M${pts[0][0].toFixed(2)},${pts[0][1].toFixed(2)}`
  for (let i = 1; i < pts.length - 1; i++) {
    const midX = ((pts[i][0] + pts[i + 1][0]) / 2).toFixed(2)
    const midY = ((pts[i][1] + pts[i + 1][1]) / 2).toFixed(2)
    line += ` Q${pts[i][0].toFixed(2)},${pts[i][1].toFixed(2)} ${midX},${midY}`
  }
  const last = pts[pts.length - 1]
  line += ` L${last[0].toFixed(2)},${last[1].toFixed(2)}`
  const area = `${line} L100,32 L0,32 Z`
  return { line, area }
}

/** Precision hardware timecode (`00:19.4`). */
export function formatHardwareTimecode(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "00:00.0"
  const mins = Math.floor(seconds / 60)
  const secs = Math.floor(seconds % 60)
  const tenths = Math.floor((seconds - Math.floor(seconds)) * 10)
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${tenths}`
}

function CraftKindGlyph({ kind, className }: { kind: CraftCueKind; className?: string }) {
  switch (kind) {
    case "motion":
      return <Sparkles className={className} />
    case "overlay":
      return <ImageIcon className={className} />
    case "grade":
      return <SlidersHorizontal className={className} />
    case "cutaway":
      return <Film className={className} />
  }
}

/**
 * Pure AffectUI monochrome stereo mastering meter.
 * Driven 100% by real combined voice + music + SFX audio energy; drops completely quiet in vacuum silence.
 */
export function MasteringLevelMeter({
  voiceLevel,
  musicLevel,
  sfxLevel,
  inVacuum,
  active,
}: {
  voiceLevel: number
  musicLevel: number
  sfxLevel: number
  inVacuum: boolean
  active: boolean
}) {
  const { t } = useTranslation()
  const leftRaw = clamp(Math.max(voiceLevel * 0.96, musicLevel * 0.88, sfxLevel * 0.92), 0, 1)
  const rightRaw = clamp(Math.max(voiceLevel * 0.92, musicLevel * 0.95, sfxLevel * 0.86), 0, 1)
  const scale = inVacuum ? 0 : active ? 1 : 0.72
  const channels = [
    { id: "l", level: clamp(leftRaw * scale, 0, 1) },
    { id: "r", level: clamp(rightRaw * scale, 0, 1) },
  ]

  return (
    <div
      data-slot="mastering-level-meter"
      aria-label={t("workbench.timeline.vuMeter")}
      title={t("workbench.timeline.vuMeter")}
      className="flex w-7 shrink-0 flex-col justify-between rounded-md border border-subtle bg-background px-1.5 py-2 select-none"
    >
      <div className="grid flex-1 grid-cols-2 gap-1">
        {channels.map((ch) => {
          const litCount = Math.round(ch.level * METER_SEGMENTS)
          return (
            <div key={ch.id} className="flex flex-col justify-between gap-[2px]">
              {Array.from({ length: METER_SEGMENTS }, (_, rowIdx) => {
                const levelFromBottom = METER_SEGMENTS - rowIdx
                const lit = levelFromBottom <= litCount
                const ratio = levelFromBottom / METER_SEGMENTS
                const zone = ratio > 0.9 ? "peak" : ratio > 0.7 ? "warm" : "nominal"
                return (
                  <span
                    key={rowIdx}
                    className="wb-meter-seg flex-1"
                    data-lit={lit ? "true" : "false"}
                    data-zone={zone}
                  />
                )
              })}
            </div>
          )
        })}
      </div>
      <span className="wb-micro-badge mt-1.5 text-center text-muted-foreground opacity-55">dB</span>
    </div>
  )
}

function DawStemFaders({
  stems,
}: {
  stems: { drums: number; bass: number; melodic: number }
}) {
  const { t } = useTranslation()
  return (
    <div
      data-slot="daw-stem-telemetry"
      className="hidden items-center gap-2.5 rounded-sm border border-subtle bg-card px-2 py-0.5 lg:flex"
    >
      {(
        [
          { key: "drums", label: t("workbench.timeline.stemDrums"), value: stems.drums },
          { key: "bass", label: t("workbench.timeline.stemBass"), value: stems.bass },
          { key: "melodic", label: t("workbench.timeline.stemMelodic"), value: stems.melodic },
        ] as const
      ).map((stem) => (
        <div key={stem.key} className="flex items-center gap-1.5" title={stem.label}>
          <span className="wb-micro-badge text-muted-foreground">{stem.label}</span>
          <span className="relative h-1 w-6 overflow-hidden rounded-full bg-muted">
            <span
              style={{ width: `${Math.round(clamp(stem.value, 0, 1) * 100)}%` }}
              className="absolute inset-y-0 left-0 rounded-full bg-foreground opacity-75 transition-[width] duration-150"
            />
          </span>
        </div>
      ))}
    </div>
  )
}

export interface UnifiedTransportSpineProps {
  playLabel: string
  pauseLabel: string
  playDisabled?: boolean
  onTogglePlay: () => void
  onCiteTime?: (seconds: number) => void
  muted: boolean
  onToggleMute: () => void
  annotating: boolean
  annotateDisabled?: boolean
  annotateTourId?: string
  onToggleAnnotate: () => void
  timelineTourId?: string
  onToggleTimeline: () => void
}

export interface RhythmXRayStripProps {
  data: SemanticTimelineData
  loading?: boolean
  currentSeconds: number
  playing?: boolean
  /** Real-time 4-bus live WebAudio levels (when in Live Draft mode). */
  liveAudioLevels?: FourBusLevels | null
  /** True while the Chat AI agent is actively editing this composition. */
  liveEditing?: boolean
  /** Sampled scene keyframe thumbnails keyed by `scene.sceneId`. */
  sceneThumbs?: Readonly<Record<string, string>>
  /** Optional continuous filmstrip frames. */
  stripFrames?: readonly FilmstripFrame[]
  /** Decoded live hover frame thumbnail for the currently hovered second. */
  hoverThumb?: string | null
  /** Callback to request a decoded hover frame thumbnail. */
  onHoverSecondsChange?: (seconds: number | null) => void
  /** Portrait 9:16 aspect hint for crisp hover-peek aspect ratio. */
  isPortrait?: boolean
  selectedRange: TimelineSelectedRange | null
  onSelectedRangeChange: (next: TimelineSelectedRange | null) => void
  /** Live cross-hover word window from HumanScriptPanel so users see what motion/cut/sound aligns to any word. */
  highlightedSpan?: { start: number; end: number } | null
  onSeek: (seconds: number) => void
  onPause: () => void
  onOpenAnnotation: (
    target: TimelineAnnotationTarget,
    anchorRect?: ViewportAnchorRect | null,
    previewSpan?: { start: number; end: number } | null,
  ) => void
  /** Compact mobile strip variant (slim touch scrub + tap-to-seek). */
  compact?: boolean
  /** Full desktop choreography score mode. */
  stretch?: boolean
  /** Unified full-width Studio transport spine (merges transport controls + live choreography readout). */
  transportSpine?: UnifiedTransportSpineProps
  /** True when horizontal sweep-to-annotate is prioritized (e.g. pure-visual cuts without script). */
  allowRangeDrag?: boolean
  /** Optional horizontal resize handler for desktop top edge. */
  onResizePointerDown?: (e: ReactPointerEvent<HTMLDivElement>) => void
  /** Queued Composer Director Pins (① ② ③) anchored along the top ruler. */
  pins?: DirectorPin[]
  focusedPinKey?: string | null
  onFocusPin?: (pin: DirectorPin) => void
  /** Optional tour anchor on the deck itself. */
  tourId?: string
  onClose?: () => void
  className?: string
}

/**
 * Pure AffectUI Director's Choreography Score (3 synchronized layers):
 * 1. `动效` (Visual Craft & Motion Cues): Named AffectUI capsules revealing WHAT motion/overlays/grading actually did
 *    + keyframe diamonds; click to seek, double-click to annotate that exact craft clip.
 * 2. `画面` (Story Cuts Filmstrip): Real full-color sampled frames (the sole color anchor) + cut seams & transitions.
 * 3. `声景` (Unified Monochrome Soundscape & Emotion Score): Voice cadence waveform + music emotion curve + act labels
 *    + machined vacuum `留白` cutouts + sharp SFX transient needles, aligned 1:1 beneath every motion cue & cut.
 */
export function RhythmXRayStrip({
  data,
  loading = false,
  currentSeconds,
  playing = false,
  liveAudioLevels = null,
  liveEditing = false,
  sceneThumbs,
  stripFrames,
  hoverThumb = null,
  onHoverSecondsChange,
  isPortrait = false,
  selectedRange,
  onSelectedRangeChange,
  highlightedSpan = null,
  onSeek,
  onPause,
  onOpenAnnotation,
  compact = false,
  stretch = false,
  transportSpine,
  allowRangeDrag = false,
  onResizePointerDown,
  pins = [],
  focusedPinKey = null,
  onFocusPin,
  tourId,
  onClose,
  className,
}: RhythmXRayStripProps) {
  const { t } = useTranslation()
  const gradientId = useId()
  const duration = Math.max(0, data.duration)
  const [railWidth, setRailWidth] = useState(640)
  const [hoverSeconds, setHoverSeconds] = useState<number | null>(null)
  const [hoverLane, setHoverLane] = useState<"craft" | "story" | "soundscape" | null>(null)
  const [hoveredCueId, setHoveredCueId] = useState<string | null>(null)
  const [hoverX, setHoverX] = useState<number>(0)
  const [isDragging, setIsDragging] = useState(false)

  const stripRef = useRef<HTMLElement>(null)
  const railRef = useRef<HTMLDivElement>(null)
  const rangeBoxRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{
    pointerId: number
    anchorSeconds: number
    startX: number
    dragged: boolean
  } | null>(null)

  useEffect(() => {
    const el = railRef.current
    if (!el) return
    const sync = () => {
      if (el.clientWidth > 0) setRailWidth(el.clientWidth)
    }
    sync()
    if (typeof ResizeObserver === "undefined") return
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const craft = useMemo(() => buildDirectorCraftCues(data), [data])
  const primaryCurve = data.musicCurve.length >= 2 ? data.musicCurve : data.energyCurve
  const curvePaths = useMemo(() => buildCurvePaths(primaryCurve), [primaryCurve])
  const hasVoice = data.voiceCurve.length > 0

  const ruler = useMemo(
    () => (compact ? { majors: [], step: 5 } : computeRulerTicks(duration, railWidth)),
    [compact, duration, railWidth],
  )
  const subTicks = useMemo(() => {
    if (compact || duration <= 0 || ruler.step <= 0) return []
    const minorStep = ruler.step / 5
    const out: number[] = []
    for (let tSec = minorStep; tSec < duration; tSec += minorStep) {
      if (
        Math.abs(tSec % ruler.step) > 0.01 &&
        Math.abs((tSec % ruler.step) - ruler.step) > 0.01
      ) {
        out.push(tSec)
      }
    }
    return out
  }, [compact, duration, ruler.step])

  const roleLabel = useCallback(
    (role: string) => t(`workbench.timeline.actRoles.${role}`, { defaultValue: role }),
    [t],
  )

  const craftLabelOf = useCallback(
    (cue: DirectorCraftCue): string => {
      if (cue.label) return cue.label
      switch (cue.kind) {
        case "motion":
          return t("workbench.timeline.craftFallbackMotion")
        case "overlay":
          return t("workbench.timeline.craftFallbackOverlay")
        case "grade":
          return t("workbench.timeline.craftFallbackGrade")
        case "cutaway":
          return t("workbench.timeline.craftFallbackCutaway")
      }
    },
    [t],
  )

  const inspectSeconds =
    hoverSeconds ??
    (highlightedSpan ? (highlightedSpan.start + highlightedSpan.end) / 2 : currentSeconds)

  const telemetry = useMemo(
    () => sampleMomentTelemetry(data, inspectSeconds),
    [data, inspectSeconds],
  )
  const activeCraftCues = useMemo(
    () =>
      craft.cues.filter(
        (cue) => inspectSeconds >= cue.start - 0.03 && inspectSeconds <= cue.end + 0.03,
      ),
    [craft.cues, inspectSeconds],
  )
  const primaryActiveCue = activeCraftCues[0] ?? null

  const hoveredScene = telemetry.activeScene
  const hoveredAct =
    telemetry.activeAct && isMeaningfulMusicRole(telemetry.activeAct.role)
      ? telemetry.activeAct
      : null
  const hoveredSnippet = useMemo(() => {
    if (hoverSeconds === null) return undefined
    return extractSnippetForRange(
      data.words,
      Math.max(0, hoverSeconds - 0.7),
      Math.min(duration, hoverSeconds + 1.1),
      26,
    )
  }, [data.words, hoverSeconds, duration])

  const liveVoice =
    liveAudioLevels && playing ? liveAudioLevels.voice.rms : telemetry.voice
  const liveMusic =
    liveAudioLevels && playing ? liveAudioLevels.music.rms : telemetry.music
  const liveSfx =
    liveAudioLevels && playing
      ? Math.max(
          liveAudioLevels.sfx.rms,
          liveAudioLevels.sfx.transient ?? 0,
          liveAudioLevels.foley.rms,
        )
      : telemetry.sfx

  const updateHover = (next: number | null, clientX?: number) => {
    setHoverSeconds(next)
    onHoverSecondsChange?.(next)
    if (next === null) {
      setHoverLane(null)
      setHoveredCueId(null)
    } else if (clientX !== undefined && stripRef.current) {
      const rect = stripRef.current.getBoundingClientRect()
      setHoverX(clientX - rect.left)
    }
  }

  const secondsAtClientX = (clientX: number): number => {
    const el = railRef.current
    if (!el || duration <= 0) return 0
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0) return 0
    return clamp(((clientX - rect.left) / rect.width) * duration, 0, duration)
  }

  const rangeViewportRect = (start: number, end: number): ViewportAnchorRect | null => {
    const rail = railRef.current
    if (!rail || duration <= 0) return rectFromElement(rangeBoxRef.current)
    const r = rail.getBoundingClientRect()
    if (r.width <= 0) return null
    const left = r.left + (start / duration) * r.width
    const width = Math.max(12, ((end - start) / duration) * r.width)
    return { left, top: r.top, width, height: r.height }
  }

  const commitRangeWithSnippet = (start: number, end: number): TimelineSelectedRange => {
    const a = clamp(Math.min(start, end), 0, duration)
    const b = clamp(Math.max(start, end), Math.min(duration, a + MIN_RANGE_SECONDS), duration)
    const snippet = extractSnippetForRange(data.words, a, b, 32)
    const next: TimelineSelectedRange = { start: a, end: b, snippet }
    onSelectedRangeChange(next)
    return next
  }

  const handleRailPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (duration <= 0 || (event.pointerType === "mouse" && event.button !== 0)) return
    const targetEl = event.target as HTMLElement | null
    if (targetEl?.closest("[data-timeline-handle='true']")) return
    const tSec = secondsAtClientX(event.clientX)
    dragRef.current = {
      pointerId: event.pointerId,
      anchorSeconds: tSec,
      startX: event.clientX,
      dragged: false,
    }
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }

  const handleRailPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const tSec = secondsAtClientX(event.clientX)
    if (event.pointerType === "mouse") {
      updateHover(tSec, event.clientX)
    }
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    if (!drag.dragged && Math.abs(event.clientX - drag.startX) < DRAG_THRESHOLD_PX) {
      return
    }
    if (!drag.dragged) {
      onPause()
      setIsDragging(true)
    }
    drag.dragged = true
    if (compact) {
      onSeek(tSec)
      return
    }
    const a = Math.min(drag.anchorSeconds, tSec)
    const b = Math.max(drag.anchorSeconds, tSec)
    if (b - a >= MIN_RANGE_SECONDS) {
      commitRangeWithSnippet(a, b)
      onSeek(tSec)
    }
  }

  const handleRailPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    dragRef.current = null
    setIsDragging(false)
    if (railRef.current?.hasPointerCapture?.(event.pointerId)) {
      railRef.current.releasePointerCapture(event.pointerId)
    }
    if (!drag.dragged) {
      onSeek(drag.anchorSeconds)
    } else if (!compact) {
      const endSec = secondsAtClientX(event.clientX)
      const a = Math.min(drag.anchorSeconds, endSec)
      const b = Math.max(drag.anchorSeconds, endSec)
      if (b - a >= MIN_RANGE_SECONDS) {
        const finalRange = commitRangeWithSnippet(a, b)
        onOpenAnnotation(
          { kind: "range", ...finalRange },
          rangeViewportRect(finalRange.start, finalRange.end),
          { start: finalRange.start, end: finalRange.end },
        )
      }
    }
  }

  const peekCardWidth = isPortrait ? 216 : 256
  const stripWidth = stripRef.current?.clientWidth ?? railWidth
  const peekLeft = clamp(
    hoverX - peekCardWidth / 2,
    12,
    Math.max(12, stripWidth - peekCardWidth - 12),
  )
  const resolvedHoverThumb =
    hoverThumb ?? (hoveredScene && sceneThumbs ? sceneThumbs[hoveredScene.sceneId] ?? null : null)
  const playheadRatio = duration > 0 ? clamp(currentSeconds / duration, 0, 1) : 0
  const sfxTotal = Math.max(
    data.sfxHits.length,
    data.accentTicks.filter((a) => a.kind === "sfx").length,
  )
  const showCraftLane = craft.cues.length > 0
  const craftTwoRows = craft.rowCount === 2

  const inspectedCue =
    (hoveredCueId ? craft.cues.find((c) => c.id === hoveredCueId) : null) ?? primaryActiveCue

  const activeInsightLane: "craft" | "story" | "soundscape" =
    hoverLane ?? (inspectedCue ? "craft" : "story")

  const vacuumRationale = (mode?: string | null): string => {
    switch (mode) {
      case "full_vacuum":
        return t("workbench.timeline.vacuumRationaleFull")
      case "lpf_dive":
        return t("workbench.timeline.vacuumRationaleDive")
      default:
        return t("workbench.timeline.vacuumRationaleTail")
    }
  }

  const stemArrangementSummary = useMemo(() => {
    if (!telemetry.stems) return null
    const { drums, bass, melodic } = telemetry.stems
    if (telemetry.inVacuum) return null
    if (drums < 0.18 && melodic > 0.35) return t("workbench.timeline.stemIdeaPocket")
    if (drums >= 0.72) return t("workbench.timeline.stemIdeaClimax")
    if (drums < 0.45 && (melodic > 0.2 || bass > 0.2)) return t("workbench.timeline.stemIdeaBed")
    return t("workbench.timeline.stemIdeaBalanced")
  }, [telemetry.stems, telemetry.inVacuum, t])

  const handleCraftCueDoubleClick = (
    cue: DirectorCraftCue,
    el: HTMLButtonElement,
  ) => {
    const displayLabel = craftLabelOf(cue)
    onPause()
    onSeek(cue.start)
    commitRangeWithSnippet(cue.start, cue.end)
    if (cue.clip) {
      onOpenAnnotation(
        { kind: "clip", clip: cue.clip, displayLabel },
        rectFromElement(el) ?? rangeViewportRect(cue.start, cue.end),
        { start: cue.start, end: cue.end },
      )
    } else {
      onOpenAnnotation(
        { kind: "range", start: cue.start, end: cue.end, snippet: displayLabel },
        rectFromElement(el) ?? rangeViewportRect(cue.start, cue.end),
        { start: cue.start, end: cue.end },
      )
    }
  }

  return (
    <section
      ref={stripRef}
      aria-label={t("workbench.timeline.stripLabel")}
      data-slot="rhythm-xray-strip"
      data-mastering-console={compact ? "compact" : "full"}
      data-tour={tourId}
      className={cn(
        "wb-deck-surface relative flex flex-col border-t border-subtle",
        stretch ? "min-h-0 flex-1" : "shrink-0",
        className,
      )}
    >
      {liveEditing ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 z-30 h-px overflow-hidden"
        >
          <span className="wb-live-scan" />
        </div>
      ) : null}

      {onResizePointerDown && !compact ? (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label={t("workbench.timeline.resizeDrawer")}
          onPointerDown={onResizePointerDown}
          className="absolute inset-x-0 -top-1 z-30 h-2 cursor-row-resize transition-colors hover:bg-accent"
        />
      ) : null}

      {/* Track-Aware AffectUI Director Insight Hover Card (explains AI editing rationale for 动效 / 画面 / 声景) */}
      {!compact && hoverSeconds !== null && !isDragging && duration > 0 ? (
        <div
          aria-hidden="true"
          data-slot="timeline-hover-peek"
          data-hover-lane={activeInsightLane}
          style={{ left: `${peekLeft}px`, width: `${peekCardWidth}px` }}
          className="overlay-surface pointer-events-none absolute bottom-full z-40 mb-2 overflow-hidden rounded-lg border border-subtle shadow-floating"
        >
          {/* Context header showing which choreography layer & timestamp is being inspected */}
          <div className="flex items-center justify-between gap-2 border-b border-subtle bg-muted px-2.5 py-1.5">
            <span className="wb-micro-badge inline-flex items-center gap-1 text-foreground">
              {activeInsightLane === "craft" ? (
                <Sparkles className="size-3 shrink-0 opacity-75" />
              ) : activeInsightLane === "soundscape" ? (
                <Volume2 className="size-3 shrink-0 opacity-75" />
              ) : (
                <Film className="size-3 shrink-0 opacity-75" />
              )}
              <span>
                {activeInsightLane === "craft"
                  ? t("workbench.timeline.insightCraft")
                  : activeInsightLane === "soundscape"
                    ? t("workbench.timeline.insightSound")
                    : t("workbench.timeline.insightStory")}
              </span>
            </span>
            <span className="wb-meta-num text-muted-foreground">
              {formatHardwareTimecode(hoverSeconds)}
              {hoveredScene ? ` · #${String(hoveredScene.number).padStart(2, "0")}` : ""}
            </span>
          </div>

          {/* Decoded frame preview on Story & Craft hovers (omitted on Soundscape for focused audio rationale) */}
          {activeInsightLane !== "soundscape" && resolvedHoverThumb ? (
            <div
              className={cn(
                "relative w-full overflow-hidden border-b border-subtle bg-black",
                activeInsightLane === "craft"
                  ? "h-20"
                  : isPortrait
                    ? "h-28"
                    : "aspect-video",
              )}
            >
              <img src={resolvedHoverThumb} alt="" className="h-full w-full object-contain" />
            </div>
          ) : null}

          <div className="space-y-1.5 px-2.5 py-2 text-xs">
            {activeInsightLane === "craft" ? (
              <>
                <div className="flex items-center justify-between gap-1.5">
                  <span className="truncate font-medium text-foreground">
                    {inspectedCue
                      ? craftLabelOf(inspectedCue)
                      : hoveredScene?.label || t("workbench.timeline.craftFallbackMotion")}
                  </span>
                  {inspectedCue ? (
                    <span className="wb-micro-badge shrink-0 rounded-xs border border-subtle bg-card px-1.5 py-0.5 text-muted-foreground">
                      {inspectedCue.kind === "grade"
                        ? t("workbench.timeline.craftFallbackGrade")
                        : inspectedCue.kind === "overlay"
                          ? t("workbench.timeline.craftFallbackOverlay")
                          : inspectedCue.kind === "cutaway"
                            ? t("workbench.timeline.craftFallbackCutaway")
                            : t("workbench.timeline.craftFallbackMotion")}
                    </span>
                  ) : null}
                </div>
                {inspectedCue && (inspectedCue.hasSpring || inspectedCue.properties.length > 0) ? (
                  <p className="wb-meta-num text-muted-foreground">
                    {inspectedCue.hasSpring ? `${t("workbench.timeline.motionSpring")} · ` : ""}
                    {inspectedCue.properties.join(" / ")}
                  </p>
                ) : null}
                {hoveredScene?.visualDescription ||
                (hoveredScene?.intent &&
                  (!inspectedCue || hoveredScene.intent !== craftLabelOf(inspectedCue))) ? (
                  <p className="line-clamp-2 text-xs leading-snug text-muted-foreground">
                    {hoveredScene.visualDescription || hoveredScene.intent}
                  </p>
                ) : null}
                {inspectedCue && inspectedCue.stackedLabels.length > 0 ? (
                  <p className="wb-meta-num truncate text-muted-foreground opacity-80">
                    +{inspectedCue.stackedLabels.join(" · ")}
                  </p>
                ) : null}
                <p className="wb-micro-badge pt-0.5 text-muted-foreground opacity-65">
                  {t("workbench.timeline.insightCraftHint")}
                </p>
              </>
            ) : activeInsightLane === "soundscape" ? (
              <>
                {telemetry.inVacuum ? (
                  <div className="space-y-1">
                    <span className="wb-micro-badge inline-flex rounded-sm bg-foreground px-1.5 py-0.5 text-background">
                      {t("workbench.timeline.vacuumTitle")}
                    </span>
                    <p className="line-clamp-2 text-xs leading-snug text-muted-foreground">
                      {vacuumRationale(telemetry.activeVacuum?.mode)}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-1">
                    {hoveredAct || data.bpm ? (
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="truncate font-medium text-foreground">
                          {hoveredAct
                            ? roleLabel(hoveredAct.role)
                            : t("workbench.timeline.trackSoundscape")}
                        </span>
                        {data.bpm ? (
                          <span className="wb-meta-num shrink-0 text-muted-foreground">
                            {data.bpm} BPM
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                    {stemArrangementSummary ? (
                      <p className="text-xs leading-snug text-muted-foreground">
                        {stemArrangementSummary}
                      </p>
                    ) : null}
                  </div>
                )}

                {telemetry.nearbySfx ? (
                  <div className="flex items-center gap-1.5 rounded-sm border border-subtle bg-card px-2 py-1">
                    <Volume2 className="size-3 shrink-0 text-foreground opacity-75" />
                    <span className="truncate text-xs text-foreground">
                      {telemetry.nearbySfx.label || t("workbench.timeline.sfxHitFallback")}
                    </span>
                  </div>
                ) : null}

                {hoveredSnippet ? (
                  <p className="truncate text-xs text-muted-foreground">「{hoveredSnippet}」</p>
                ) : null}

                <p className="wb-micro-badge pt-0.5 text-muted-foreground opacity-65">
                  {t("workbench.timeline.insightSoundHint")}
                </p>
              </>
            ) : (
              <>
                <div className="flex items-center justify-between gap-1.5">
                  <span className="truncate font-medium text-foreground">
                    {hoveredScene
                      ? hoveredScene.label ||
                        t("workbench.timeline.sceneFallback", { number: hoveredScene.number })
                      : t("workbench.timeline.fullClip")}
                  </span>
                  {hoveredScene?.transitionAfter ? (
                    <span className="wb-micro-badge shrink-0 rounded-xs border border-subtle bg-card px-1.5 py-0.5 text-muted-foreground">
                      {hoveredScene.transitionAfter}
                    </span>
                  ) : null}
                </div>
                {hoveredScene?.visualDescription ||
                (hoveredScene?.intent && hoveredScene.intent !== hoveredScene.label) ? (
                  <p className="line-clamp-2 text-xs leading-snug text-muted-foreground">
                    {hoveredScene.visualDescription || hoveredScene.intent}
                  </p>
                ) : null}
                {hoveredSnippet ? (
                  <p className="truncate text-xs text-muted-foreground">「{hoveredSnippet}」</p>
                ) : null}
                <p className="wb-micro-badge pt-0.5 text-muted-foreground opacity-65">
                  {t("workbench.timeline.insightStoryHint")}
                </p>
              </>
            )}
          </div>
        </div>
      ) : null}

      {/* Unified Full-Width AffectUI Studio Transport & Live Choreography Spine (Swiss-grid aligned to track column below) */}
      {!compact ? (
        <div
          data-slot={transportSpine ? "studio-transport-spine" : "mastering-header"}
          className={cn(
            "flex shrink-0 items-center justify-between gap-3 border-b border-subtle bg-background px-4 text-xs text-muted-foreground",
            transportSpine ? "h-10" : "h-8",
          )}
        >
          <div className="flex min-w-0 flex-1 items-center gap-3">
            {transportSpine ? (
              <div className="flex w-10 shrink-0 items-center">
                <IconButton
                  size="sm"
                  variant="ghost"
                  className="-ml-1.5"
                  disabled={transportSpine.playDisabled}
                  icon={playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
                  label={playing ? transportSpine.pauseLabel : transportSpine.playLabel}
                  onClick={transportSpine.onTogglePlay}
                />
              </div>
            ) : (
              <div aria-hidden="true" className="w-10 shrink-0" />
            )}

            <div className="flex min-w-0 flex-1 items-center gap-2">
              {transportSpine?.onCiteTime ? (
                <button
                  type="button"
                  aria-label={t("workbench.player.citeTime")}
                  title={t("workbench.player.citeTime")}
                  onClick={() => {
                    onPause()
                    transportSpine.onCiteTime?.(Math.max(0, currentSeconds))
                  }}
                  className="flex shrink-0 cursor-pointer items-center gap-1 rounded-sm border border-subtle bg-card px-2 py-0.5 text-xs tabular-nums transition-colors hover:border-strong hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <span className="font-medium text-foreground">
                    {formatHardwareTimecode(inspectSeconds)}
                  </span>
                  {duration > 0 ? (
                    <span className="text-muted-foreground opacity-75">
                      / {formatClockSeconds(duration)}
                    </span>
                  ) : null}
                </button>
              ) : (
                <span className="shrink-0 rounded-sm border border-subtle bg-card px-2 py-0.5 text-xs font-medium tabular-nums text-foreground">
                  {formatHardwareTimecode(inspectSeconds)}
                </span>
              )}

              {/* Live Choreography Readout: Scene · Active Craft/Motion · Vacuum / SFX / Music Act */}
              <div
                data-slot="choreography-readout"
                className="hidden min-w-0 flex-1 items-center gap-1.5 overflow-hidden sm:flex"
              >
              {hoveredScene ? (
                <span className="min-w-0 truncate text-xs text-foreground">
                  {hoveredScene.label ||
                    t("workbench.timeline.sceneFallback", { number: hoveredScene.number })}
                </span>
              ) : null}

              {primaryActiveCue &&
              (!hoveredScene || craftLabelOf(primaryActiveCue) !== hoveredScene.label) ? (
                <span className="wb-micro-badge hidden shrink-0 max-w-44 items-center gap-1 rounded-sm border border-subtle bg-muted px-1.5 py-1 text-foreground md:inline-flex">
                  <CraftKindGlyph kind={primaryActiveCue.kind} className="size-2.5 shrink-0 opacity-75" />
                  <span className="truncate">{craftLabelOf(primaryActiveCue)}</span>
                  {activeCraftCues.length > 1 ? (
                    <span className="shrink-0 opacity-65">+{activeCraftCues.length - 1}</span>
                  ) : null}
                </span>
              ) : null}

              {telemetry.inVacuum ? (
                <span className="wb-micro-badge shrink-0 rounded-sm bg-foreground px-1.5 py-1 text-background">
                  {t("workbench.timeline.vacuumBadge")}
                </span>
              ) : telemetry.nearbySfx?.label ? (
                <span className="wb-micro-badge hidden shrink-0 max-w-28 items-center gap-1 rounded-sm border border-subtle bg-card px-1.5 py-1 text-muted-foreground lg:inline-flex">
                  <Volume2 className="size-2.5 shrink-0 opacity-70" />
                  <span className="truncate">{telemetry.nearbySfx.label}</span>
                </span>
              ) : hoveredAct ? (
                <span className="wb-micro-badge hidden shrink-0 items-center gap-1 text-muted-foreground opacity-80 lg:inline-flex">
                  <Music2 className="size-2.5 shrink-0 opacity-70" />
                  <span>{roleLabel(hoveredAct.role)}</span>
                </span>
              ) : null}
            </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <div className="wb-meta-num hidden items-center gap-2 text-muted-foreground opacity-80 xl:flex">
              {craft.totalCraftCount > 0 ? (
                <span>{t("workbench.timeline.craftCount", { count: craft.totalCraftCount })}</span>
              ) : null}
              {craft.totalCraftCount > 0 && sfxTotal > 0 ? (
                <span aria-hidden="true" className="opacity-45">·</span>
              ) : null}
              {sfxTotal > 0 ? (
                <span>{t("workbench.timeline.sfxCount", { count: sfxTotal })}</span>
              ) : null}
              {data.bpm ? (
                <>
                  <span aria-hidden="true" className="opacity-45">·</span>
                  <span>{data.bpm} BPM</span>
                </>
              ) : null}
            </div>
            {telemetry.stems ? <DawStemFaders stems={telemetry.stems} /> : null}

            {transportSpine ? (
              <>
                {craft.totalCraftCount > 0 || sfxTotal > 0 || data.bpm || telemetry.stems ? (
                  <span
                    aria-hidden="true"
                    className="mx-0.5 hidden h-3.5 w-px bg-border-subtle xl:inline-block"
                  />
                ) : null}
                <IconButton
                  size="sm"
                  variant="ghost"
                  icon={<Layers className="size-3.5" />}
                  label={t("workbench.timeline.collapse")}
                  pressed
                  data-tour={transportSpine.timelineTourId}
                  onClick={transportSpine.onToggleTimeline}
                />
                <IconButton
                  size="sm"
                  variant="ghost"
                  icon={
                    transportSpine.muted ? (
                      <VolumeX className="size-3.5" />
                    ) : (
                      <Volume2 className="size-3.5" />
                    )
                  }
                  label={t(
                    transportSpine.muted ? "workbench.player.unmute" : "workbench.player.mute",
                  )}
                  onClick={transportSpine.onToggleMute}
                />
                <Button
                  size="sm"
                  variant={transportSpine.annotating ? "primary" : "secondary"}
                  disabled={transportSpine.annotateDisabled}
                  icon={<Scan className="size-3.5" />}
                  aria-label={t("workbench.player.live.annotate")}
                  title={t("workbench.player.live.annotate")}
                  aria-pressed={transportSpine.annotating}
                  data-tour={transportSpine.annotateTourId}
                  onClick={transportSpine.onToggleAnnotate}
                >
                  {t("workbench.player.live.annotateShort")}
                </Button>
              </>
            ) : onClose ? (
              <IconButton
                size="sm"
                variant="ghost"
                icon={<X className="size-3.5" />}
                label={t("workbench.timeline.collapse")}
                onClick={onClose}
              />
            ) : null}
          </div>
        </div>
      ) : null}

      {loading ? (
        <div className={cn("flex items-center justify-center", stretch ? "flex-1" : "h-16")}>
          <Spinner size={14} label={t("common.loading")} />
        </div>
      ) : compact ? (
        <div className="px-3 py-2">
          <div
            ref={railRef}
            data-slot="semantic-timeline-rail"
            onPointerDown={handleRailPointerDown}
            onPointerMove={handleRailPointerMove}
            onPointerUp={handleRailPointerUp}
            className="relative flex cursor-pointer flex-col gap-1 select-none"
          >
            <div
              data-slot="timeline-lane-story"
              className="relative h-4 w-full overflow-hidden rounded-sm bg-background"
            >
              {data.scenes.map((scene) => {
                const isActive = currentSeconds >= scene.start && currentSeconds <= scene.end
                return (
                  <div
                    key={scene.sceneId}
                    style={{
                      left: pct(scene.start, duration),
                      width: pct(scene.end - scene.start, duration),
                    }}
                    className={cn(
                      "wb-micro-badge absolute inset-y-0 flex items-center border-r border-subtle px-1",
                      isActive ? "bg-card text-foreground" : "text-muted-foreground opacity-65",
                    )}
                  >
                    {String(scene.number).padStart(2, "0")}
                  </div>
                )
              })}
            </div>
            <div
              data-slot="timeline-lane-soundscape"
              className="wb-soundscape-well relative h-7 w-full overflow-hidden rounded-sm text-foreground"
            >
              {curvePaths ? (
                <svg
                  aria-hidden="true"
                  data-slot="emotion-energy-curve"
                  viewBox="0 0 100 32"
                  preserveAspectRatio="none"
                  className="pointer-events-none absolute inset-0 h-full w-full"
                >
                  <path d={curvePaths.area} fill="currentColor" opacity="0.14" />
                  <path
                    d={curvePaths.line}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.25"
                    opacity="0.55"
                    vectorEffect="non-scaling-stroke"
                  />
                </svg>
              ) : null}
            </div>
            {duration > 0 ? (
              <div
                aria-hidden="true"
                data-slot="timeline-playhead"
                style={{ left: pct(currentSeconds, duration) }}
                className="wb-playhead-beam pointer-events-none absolute -top-0.5 bottom-0 z-30 w-px -translate-x-1/2"
              />
            ) : null}
          </div>
        </div>
      ) : (
        /* 3-Layer Pure AffectUI Director's Choreography Score: 动效 / 画面 — 声景 + Monochrome Stereo dB Meter */
        <div
          data-slot="mastering-console"
          className="flex min-h-0 flex-1 items-stretch gap-3 px-4 py-2.5"
        >
          {/* Plain Human Track Labels — flush-left Swiss-grid aligned with Play button above */}
          <div
            aria-hidden="true"
            className="wb-track-label flex w-10 shrink-0 flex-col text-left whitespace-nowrap text-muted-foreground opacity-80 select-none"
          >
            <div className="h-5 shrink-0" />
            <div className="flex min-h-0 flex-[10] flex-col justify-center gap-1.5 py-1.5">
              {showCraftLane ? (
                <span
                  className={cn(
                    "flex items-center justify-start whitespace-nowrap",
                    craftTwoRows
                      ? "min-h-11 flex-[4.4] max-h-20"
                      : "min-h-7 flex-[3.2] max-h-12",
                  )}
                >
                  {t("workbench.timeline.trackMotion")}
                </span>
              ) : null}
              <span className="flex min-h-11 flex-[5.6] max-h-24 items-center justify-start whitespace-nowrap">
                {t("workbench.timeline.trackVisual")}
              </span>
            </div>
            <div className="h-px shrink-0" />
            <div className="flex min-h-0 flex-[8] flex-col justify-center py-1.5">
              <span className="flex min-h-12 flex-1 max-h-28 items-center justify-start whitespace-nowrap">
                {t("workbench.timeline.trackSoundscape")}
              </span>
            </div>
          </div>

          {/* Center 3-Layer Synchronized Choreography Canvas */}
          <div
            ref={railRef}
            data-slot="semantic-timeline-rail"
            onPointerDown={handleRailPointerDown}
            onPointerMove={handleRailPointerMove}
            onPointerUp={handleRailPointerUp}
            onPointerLeave={() => updateHover(null)}
            className={cn(
              "relative flex min-w-0 flex-1 flex-col select-none",
              allowRangeDrag ? "cursor-crosshair" : "cursor-pointer",
            )}
          >
            {/* Subtle vertical time-grid hairlines */}
            {duration > 0 && ruler.majors.length > 1 ? (
              <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-5 bottom-0">
                {ruler.majors.slice(1).map((tick) => (
                  <span
                    key={`grid:${tick}`}
                    style={{ left: pct(tick, duration) }}
                    className="absolute inset-y-0 w-px bg-border-subtle opacity-45"
                  />
                ))}
              </div>
            ) : null}

            {/* ── TOP PRECISION TIMECODE RULER + REAL BEAT DOTS ── */}
            <div className="relative h-5 shrink-0 border-b border-subtle">
              {subTicks.map((st, idx) => (
                <span
                  key={`sub:${idx}`}
                  style={{ left: pct(st, duration) }}
                  className="pointer-events-none absolute bottom-0 h-1 w-px bg-border-strong opacity-45"
                />
              ))}
              {ruler.majors.map((tick) => (
                <div
                  key={`maj:${tick}`}
                  style={{ left: pct(tick, duration) }}
                  className="pointer-events-none absolute inset-y-0 flex flex-col justify-between"
                >
                  <span className="wb-meta-num pl-1 text-muted-foreground opacity-70">
                    {formatClockSeconds(tick)}
                  </span>
                  <span className="h-1.5 w-px bg-border-strong opacity-75" />
                </div>
              ))}
              {data.beats.slice(0, 140).map((beat, idx) => (
                <span
                  key={`bt:${idx}`}
                  aria-hidden="true"
                  style={{ left: pct(beat, duration) }}
                  className="pointer-events-none absolute bottom-0 size-[2px] -translate-x-1/2 rounded-full bg-foreground opacity-30"
                />
              ))}
            </div>

            {/* ── UPPER VISUAL CHOREOGRAPHY (Named Craft/Motion Cues + Real-Frame Story Filmstrip) ── */}
            <div className="relative flex min-h-0 flex-[10] flex-col justify-center gap-1.5 py-1.5">
              {/* Layer 1 · 动效: Named AffectUI Craft & Motion Cue Capsules (reveals WHAT motion did!) */}
              {showCraftLane ? (
                <div
                  data-slot="timeline-lane-craft"
                  onPointerEnter={() => setHoverLane("craft")}
                  onPointerLeave={() => setHoveredCueId(null)}
                  className={cn(
                    "relative w-full overflow-hidden",
                    craftTwoRows
                      ? "min-h-11 flex-[4.4] max-h-20"
                      : "min-h-7 flex-[3.2] max-h-12",
                  )}
                >
                  {duration > 0
                    ? craft.cues.map((cue) => {
                        const isActive =
                          inspectSeconds >= cue.start - 0.03 && inspectSeconds <= cue.end + 0.03
                        const inSelection =
                          selectedRange != null &&
                          cue.end > selectedRange.start + 0.02 &&
                          cue.start < selectedRange.end - 0.02
                        const labelText = craftLabelOf(cue)
                        const cueWidthPx = ((cue.end - cue.start) / duration) * railWidth
                        const showGlyph = cueWidthPx >= 24
                        const showText = cueWidthPx >= 46
                        const propSuffix =
                          cue.properties.length > 0 ? ` · ${cue.properties.join("/")}` : ""
                        const stackSuffix =
                          cue.stackedLabels.length > 0
                            ? ` (+${cue.stackedLabels.join(", ")})`
                            : ""
                        const topStyle = craftTwoRows
                          ? cue.row === 0
                            ? "0%"
                            : "calc(50% + 2px)"
                          : "0%"
                        const heightStyle = craftTwoRows ? "calc(50% - 2px)" : "100%"

                        return (
                          <button
                            key={cue.id}
                            type="button"
                            data-slot="craft-cue-chip"
                            data-timeline-handle="true"
                            data-active={isActive || inSelection ? "true" : "false"}
                            title={`${labelText}${propSuffix}${stackSuffix} (${formatTimeRange(cue.start, cue.end)})`}
                            onPointerEnter={() => {
                              setHoverLane("craft")
                              setHoveredCueId(cue.id)
                            }}
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation()
                              onSeek(cue.start)
                            }}
                            onDoubleClick={(e) => {
                              e.stopPropagation()
                              handleCraftCueDoubleClick(cue, e.currentTarget)
                            }}
                            style={{
                              left: pct(cue.start, duration),
                              width: `max(10px, calc(${pct(cue.end - cue.start, duration)} - 2px))`,
                              top: topStyle,
                              height: heightStyle,
                            }}
                            className="wb-craft-cue absolute flex cursor-pointer items-center gap-1 overflow-hidden rounded-sm px-1.5 text-left focus-visible:outline-2 focus-visible:outline-ring"
                          >
                            {showGlyph ? (
                              <CraftKindGlyph
                                kind={cue.kind}
                                className="size-3 shrink-0 opacity-65"
                              />
                            ) : null}
                            {showText ? (
                              <span className="wb-meta-num min-w-0 flex-1 truncate">
                                {labelText}
                              </span>
                            ) : null}
                            {showText && cue.stackedLabels.length > 0 ? (
                              <span className="wb-micro-badge shrink-0 rounded-xs bg-background px-1 py-0.5 text-muted-foreground">
                                +{cue.stackedLabels.length}
                              </span>
                            ) : null}
                            {cue.keyframeTimes.map((kfTime, idx) => {
                              const span = Math.max(0.05, cue.end - cue.start)
                              const relPct = clamp(((kfTime - cue.start) / span) * 100, 4, 96)
                              return (
                                <span
                                  key={`kf:${idx}`}
                                  aria-hidden="true"
                                  style={{ left: `${relPct}%` }}
                                  className="wb-keyframe-glint pointer-events-none absolute bottom-0.5 size-[3.5px] -translate-x-1/2 rotate-45 opacity-75"
                                />
                              )
                            })}
                          </button>
                        )
                      })
                    : null}
                </div>
              ) : null}

              {/* Layer 2 · 画面: Continuous Multi-Frame Story Contact Sheet (sole natural color anchor + transition markers) */}
              <div
                data-slot="timeline-lane-story"
                onPointerEnter={() => setHoverLane("story")}
                className="relative min-h-11 w-full flex-[5.6] max-h-24 overflow-hidden"
              >
                {data.scenes.length > 0 && duration > 0 ? (
                  data.scenes.map((scene, sceneIdx) => {
                    const isActive =
                      inspectSeconds >= scene.start && inspectSeconds <= scene.end
                    const thumbUrl = sceneThumbs ? sceneThumbs[scene.sceneId] : undefined
                    const title =
                      scene.label ||
                      t("workbench.timeline.sceneFallback", { number: scene.number })
                    const clipWidthPx = ((scene.end - scene.start) / duration) * railWidth
                    const showNumberBadge = isActive || clipWidthPx >= 26
                    // Avoid duplicating the exact same title when the Craft Cue directly above already prints it.
                    const craftRepeatsTitle =
                      Boolean(scene.label) &&
                      craft.cues.some(
                        (c) =>
                          c.label === scene.label &&
                          c.end > scene.start + 0.1 &&
                          c.start < scene.end - 0.1,
                      )
                    const showTitleOverlay =
                      clipWidthPx >= 116 && Boolean(scene.label) && !craftRepeatsTitle
                    const hasTransition =
                      Boolean(scene.transitionAfter) && sceneIdx < data.scenes.length - 1
                    const sceneFrames = (stripFrames ?? []).filter(
                      (f) => f.time >= scene.start - 0.05 && f.time <= scene.end + 0.05,
                    )
                    const maxTiles = Math.max(
                      1,
                      Math.min(5, Math.round(clipWidthPx / (isPortrait ? 38 : 64))),
                    )
                    const tiledFrames: FilmstripFrame[] =
                      sceneFrames.length <= maxTiles
                        ? sceneFrames
                        : Array.from({ length: maxTiles }, (_, idx) => {
                            const pick = Math.min(
                              sceneFrames.length - 1,
                              Math.floor((idx * sceneFrames.length) / maxTiles),
                            )
                            return sceneFrames[pick]
                          })
                    return (
                      <div key={scene.sceneId} className="contents">
                        <div
                          title={`${String(scene.number).padStart(2, "0")} ${title} (${formatTimeRange(scene.start, scene.end)})`}
                          onDoubleClick={(e) => {
                            e.stopPropagation()
                            const nextRange = commitRangeWithSnippet(scene.start, scene.end)
                            onPause()
                            onSeek(scene.start)
                            onOpenAnnotation(
                              { kind: "range", ...nextRange, snippet: nextRange.snippet || title },
                              rangeViewportRect(nextRange.start, nextRange.end),
                              { start: nextRange.start, end: nextRange.end },
                            )
                          }}
                          data-active={isActive ? "true" : "false"}
                          style={{
                            left: pct(scene.start, duration),
                            width: `max(6px, calc(${pct(scene.end - scene.start, duration)} - 2px))`,
                          }}
                          className={cn(
                            "wb-scene-frame absolute inset-y-0 overflow-hidden rounded-[4px] bg-card transition-opacity",
                            isActive ? "opacity-100" : "opacity-85 hover:opacity-100",
                          )}
                        >
                          {tiledFrames.length >= 2 ? (
                            <div className="flex h-full w-full">
                              {tiledFrames.map((frame, fIdx) => (
                                <img
                                  key={`${scene.sceneId}:f:${fIdx}`}
                                  src={frame.url}
                                  alt=""
                                  data-slot="scene-filmstrip-thumb"
                                  className="h-full min-w-0 flex-1 object-cover"
                                />
                              ))}
                            </div>
                          ) : tiledFrames.length === 1 || thumbUrl ? (
                            <img
                              src={tiledFrames[0]?.url ?? thumbUrl}
                              alt=""
                              data-slot="scene-filmstrip-thumb"
                              className="h-full w-full object-cover"
                            />
                          ) : null}
                          {showNumberBadge ? (
                            <span
                              data-active={isActive ? "true" : "false"}
                              className="wb-scene-chip wb-micro-badge pointer-events-none absolute bottom-1 left-1 inline-flex max-w-[calc(100%-8px)] items-center gap-1 rounded-xs px-1 py-0.5"
                            >
                              <span className="shrink-0">
                                {String(scene.number).padStart(2, "0")}
                              </span>
                              {showTitleOverlay ? (
                                <span className="truncate opacity-85">{scene.label}</span>
                              ) : null}
                            </span>
                          ) : null}
                        </div>
                        {hasTransition ? (
                          <span
                            aria-hidden="true"
                            title={scene.transitionAfter ?? undefined}
                            style={{ left: pct(scene.end, duration) }}
                            className="pointer-events-none absolute top-1/2 z-10 size-1.5 -translate-x-1/2 -translate-y-1/2 rotate-45 border border-background bg-foreground opacity-70"
                          />
                        ) : null}
                      </div>
                    )
                  })
                ) : (
                  <div className="wb-micro-badge flex h-full items-center px-2 text-muted-foreground">
                    01
                  </div>
                )}
              </div>
            </div>

            {/* ── CRISP 1PX VISUAL / AUDIO HORIZON DIVIDER ── */}
            <div aria-hidden="true" className="h-px w-full shrink-0 bg-border-subtle" />

            {/* ── LAYER 3 · 声景: UNIFIED PURE AFFECTUI MONOCHROME SOUNDSCAPE & EMOTION SCORE ── */}
            <div
              onPointerEnter={() => setHoverLane("soundscape")}
              className="relative flex min-h-0 flex-[8] flex-col justify-center py-1.5"
            >
              <div
                data-slot="timeline-lane-soundscape"
                className="wb-soundscape-well relative min-h-12 w-full flex-1 max-h-28 overflow-hidden rounded-sm text-foreground"
              >
                {/* 1. Music & Emotion Tension Arc (soft grayscale mountain + contour) */}
                {curvePaths ? (
                  <svg
                    aria-hidden="true"
                    data-slot="emotion-energy-curve"
                    viewBox="0 0 100 32"
                    preserveAspectRatio="none"
                    className="pointer-events-none absolute inset-0 h-full w-full"
                  >
                    <defs>
                      <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="currentColor" stopOpacity="0.16" />
                        <stop offset="100%" stopColor="currentColor" stopOpacity="0.02" />
                      </linearGradient>
                    </defs>
                    <path d={curvePaths.area} fill={`url(#${gradientId})`} />
                    <path
                      d={curvePaths.line}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.15"
                      opacity="0.38"
                      vectorEffect="non-scaling-stroke"
                    />
                  </svg>
                ) : null}

                {/* Subtle musical act role markers along the top ceiling when wide enough */}
                {duration > 0
                  ? data.musicActs.map((act, idx) => {
                      if (!isMeaningfulMusicRole(act.role)) return null
                      const ratio = (act.end - act.start) / duration
                      if (ratio < 0.09) return null
                      return (
                        <span
                          key={`act:${idx}:${act.start}`}
                          aria-hidden="true"
                          style={{ left: pct(act.start, duration) }}
                          className="wb-micro-badge pointer-events-none absolute top-1 z-10 px-1.5 text-muted-foreground opacity-65"
                        >
                          {roleLabel(act.role)}
                        </span>
                      )
                    })
                  : null}

                {/* 2. Centerline Spoken Voice Cadence Waveform (shows speech density vs pauses) */}
                {hasVoice ? (
                  <svg
                    aria-hidden="true"
                    data-slot="voice-cadence-bars"
                    viewBox="0 0 120 32"
                    preserveAspectRatio="none"
                    className="pointer-events-none absolute inset-0 h-full w-full"
                  >
                    {data.voiceCurve.map((val, idx) => {
                      if (val <= 0.04) return null
                      const h = Math.max(2.5, clamp(val, 0, 1) * 19)
                      const barRatio = idx / Math.max(1, data.voiceCurve.length - 1)
                      const passed = barRatio <= playheadRatio
                      return (
                        <rect
                          key={idx}
                          x={idx + 0.22}
                          y={16 - h / 2}
                          width={0.52}
                          height={h}
                          rx={0.22}
                          fill="currentColor"
                          opacity={passed ? 0.78 : 0.3}
                        />
                      )
                    })}
                  </svg>
                ) : null}

                {/* 3. Real 0ms Audio Vacuum Silence Windows (machined hatch slicing the acoustic field) */}
                {duration > 0
                  ? data.vacuums.map((vw, idx) => {
                      const wideEnough = (vw.end - vw.start) / duration >= 0.035
                      return (
                        <span
                          key={`vw:${vw.start}:${idx}`}
                          aria-hidden="true"
                          data-slot="timeline-vacuum"
                          style={{
                            left: pct(vw.start, duration),
                            width: `max(6px, ${pct(vw.end - vw.start, duration)})`,
                          }}
                          className="wb-vacuum-hatch pointer-events-none absolute inset-y-0 z-10 flex items-center justify-center border-x border-dashed border-strong bg-inset"
                        >
                          {wideEnough ? (
                            <span className="wb-micro-badge rounded-xs bg-card px-1 py-0.5 text-muted-foreground">
                              {t("workbench.timeline.vacuumBadge")}
                            </span>
                          ) : null}
                        </span>
                      )
                    })
                  : null}

                {/* 4. Precision SFX & Foley Transient Ticks (highlight when playhead or hover aligns) */}
                {duration > 0
                  ? data.sfxHits.map((sfx) => {
                      const near = Math.abs(inspectSeconds - sfx.start) <= 0.35
                      return (
                        <span
                          key={`sfx:${sfx.clipId}`}
                          aria-hidden="true"
                          data-slot="timeline-accent-tick"
                          data-tick-kind="sfx"
                          title={sfx.label || undefined}
                          style={{ left: pct(sfx.start, duration) }}
                          className={cn(
                            "pointer-events-none absolute bottom-0 z-15 flex h-2.5 -translate-x-1/2 flex-col items-center transition-opacity",
                            near ? "opacity-100" : "opacity-45",
                          )}
                        >
                          <span className="size-[2.5px] rounded-full bg-foreground" />
                          <span className="w-px flex-1 bg-foreground opacity-70" />
                        </span>
                      )
                    })
                  : null}
                {duration > 0 && data.sfxHits.length === 0
                  ? data.accentTicks
                      .filter((tk) => tk.kind === "sfx")
                      .map((tick) => {
                        const near = Math.abs(inspectSeconds - tick.atSeconds) <= 0.35
                        return (
                          <span
                            key={tick.id}
                            aria-hidden="true"
                            data-slot="timeline-accent-tick"
                            data-tick-kind="sfx"
                            style={{ left: pct(tick.atSeconds, duration) }}
                            className={cn(
                              "pointer-events-none absolute bottom-0 z-15 flex h-2.5 -translate-x-1/2 flex-col items-center transition-opacity",
                              near ? "opacity-100" : "opacity-45",
                            )}
                          >
                            <span className="size-[2.5px] rounded-full bg-foreground" />
                            <span className="w-px flex-1 bg-foreground opacity-70" />
                          </span>
                        )
                      })
                  : null}
              </div>
            </div>

            {/* Cross-Hover Word-Sync Veil (illuminates matching Craft + Cut + Soundscape when hovering words in Script) */}
            {highlightedSpan && !selectedRange && duration > 0 ? (
              <div
                aria-hidden="true"
                data-slot="timeline-word-sync-veil"
                style={{
                  left: pct(highlightedSpan.start, duration),
                  width: `max(4px, ${pct(highlightedSpan.end - highlightedSpan.start, duration)})`,
                }}
                className="wb-word-sync-veil pointer-events-none absolute top-5 bottom-0 z-15"
              />
            ) : null}

            {/* Active Selection Veil (from Script phrase drag or direct sweep) */}
            {selectedRange && duration > 0 ? (
              <div
                ref={rangeBoxRef}
                data-slot="timeline-range-overlay"
                style={{
                  left: pct(selectedRange.start, duration),
                  width: pct(selectedRange.end - selectedRange.start, duration),
                }}
                className="wb-range-veil pointer-events-none absolute top-5 bottom-0 z-20 rounded-b-sm"
              />
            ) : null}

            {/* Queued Composer Director Pins (① ② ③) anchored cleanly along the top ruler */}
            {duration > 0 && pins.length > 0
              ? pins.map((pin) => {
                  const isFocused = focusedPinKey === pin.key
                  const isRange = pin.kind === "range" && pin.endSeconds > pin.startSeconds + 0.15
                  const pinTip = [
                    `#${pin.index}`,
                    isRange
                      ? formatTimeRange(pin.startSeconds, pin.endSeconds)
                      : formatClockSeconds(pin.startSeconds),
                    pin.note || pin.snippet || null,
                  ]
                    .filter(Boolean)
                    .join(" · ")
                  return (
                    <div
                      key={`rail-pin:${pin.key}`}
                      className="pointer-events-none absolute inset-0 z-25"
                    >
                      {isRange ? (
                        <span
                          aria-hidden="true"
                          style={{
                            left: pct(pin.startSeconds, duration),
                            width: pct(pin.endSeconds - pin.startSeconds, duration),
                          }}
                          className={cn(
                            "pointer-events-none absolute top-5 h-0.5 bg-foreground",
                            isFocused ? "opacity-90" : "opacity-45",
                          )}
                        />
                      ) : null}
                      <span
                        aria-hidden="true"
                        style={{ left: pct(pin.startSeconds, duration) }}
                        className={cn(
                          "pointer-events-none absolute top-5 bottom-0 w-px -translate-x-1/2 border-l border-dashed border-foreground",
                          isFocused ? "opacity-80" : "opacity-35",
                        )}
                      />
                      <button
                        type="button"
                        data-slot="timeline-director-pin"
                        data-pin-index={pin.index}
                        data-timeline-handle="true"
                        title={pinTip}
                        aria-label={pinTip}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation()
                          onSeek(pin.startSeconds)
                          onFocusPin?.(pin)
                        }}
                        style={{ left: pct(pin.startSeconds, duration) }}
                        className={cn(
                          "wb-micro-badge pointer-events-auto absolute top-0.5 flex size-4 -translate-x-1/2 cursor-pointer items-center justify-center rounded-full border border-background bg-foreground font-semibold text-background shadow-resting transition-transform hover:scale-110 focus-visible:outline-2 focus-visible:outline-ring",
                          isFocused && "scale-110",
                        )}
                      >
                        {pin.index}
                      </button>
                    </div>
                  )
                })
              : null}

            {/* Razor-Sharp AffectUI Monochrome Playhead */}
            {duration > 0 ? (
              <div
                aria-hidden="true"
                data-slot="timeline-playhead"
                style={{ left: pct(currentSeconds, duration) }}
                className="wb-playhead-beam pointer-events-none absolute top-3.5 bottom-0 z-30 w-px -translate-x-1/2"
              >
                <span className="wb-playhead-cap absolute -top-0.5 left-1/2 h-1.5 w-2 -translate-x-1/2 rounded-xs" />
              </div>
            ) : null}

            {/* Full-Height Vertical Choreography Alignment Hairline on Hover */}
            {hoverSeconds !== null && duration > 0 ? (
              <div
                aria-hidden="true"
                style={{ left: pct(hoverSeconds, duration) }}
                className="pointer-events-none absolute top-5 bottom-0 z-20 w-px bg-foreground opacity-28"
              />
            ) : null}
          </div>

          {/* Far-Right Pure Monochrome AffectUI Stereo Mastering Meter */}
          <MasteringLevelMeter
            voiceLevel={liveVoice}
            musicLevel={liveMusic}
            sfxLevel={liveSfx}
            inVacuum={telemetry.inVacuum}
            active={playing || hoverSeconds !== null}
          />
        </div>
      )}
    </section>
  )
}
