"use client"

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import {
  Layers,
  Pause,
  Play,
  Scan,
  Volume2,
  VolumeX,
  X,
} from "@/components/ui/icons"
import { Spinner } from "@/components/ui/spinner-clean"
import { Tooltip } from "@/components/ui/tooltip-clean"
import {
  CINEMA_BIPOLAR_PALETTE,
  monotoneXArea,
  monotoneXPath,
  relaxLabels1D,
  resampleCurve,
  type Point2D,
} from "@/lib/d3TimelineMath"
import type { DirectorPin } from "@/lib/directorPins"
import type { FourBusLevels } from "@/lib/fourBusWebAudio"
import { formatTimeRange } from "@/lib/mediaRegionSelection"
import {
  extractSnippetForRange,
  sampleMomentTelemetry,
  type SemanticTimelineData,
  type TimelineAnnotationTarget,
} from "@/lib/semanticTimeline"
import type { FilmstripFrame } from "@/lib/videoFrameSampler"
import { cn } from "@/lib/utils"
import { formatClockSeconds } from "./MediaTransportBar"
import type { ViewportAnchorRect } from "./RegionNotePopover"

const DRAG_THRESHOLD_PX = 6
const MIN_RANGE_SECONDS = 0.2
const MIX_LED_SEGMENTS = 28

/** Multi-stop studio PPM gradient anchored to canonical `--cinema-cool` (#4f8fa6) & `--aui-warning` (#efb44c). */
function mixLedOklch(
  channel: "voice" | "music" | "sfx",
  ratio: number,
): { fill: string; glow: string } {
  const u = clamp(ratio, 0, 1)
  // Restrained cinema OKLCH [pos, L, C, H] trajectories — stays strictly inside Rookie's
  // single-source `--cinema-cool` (oklch(0.618 0.086 221)) & `--cinema-warm` (oklch(0.802 0.142 79))
  // families with subtle perceptual Hue + Chroma + Lightness evolution (no rainbow, no alpha fade).
  const stops: ReadonlyArray<[number, number, number, number]> =
    channel === "music"
      ? [
          [0.0, 0.46, 0.072, 64],
          [0.4, 0.65, 0.118, 72],
          [0.76, 0.802, 0.142, 79],
          [1.0, 0.91, 0.088, 88],
        ]
      : channel === "voice"
        ? [
            [0.0, 0.45, 0.052, 232],
            [0.4, 0.618, 0.086, 221],
            [0.76, 0.75, 0.082, 208],
            [1.0, 0.88, 0.045, 198],
          ]
        : [
            [0.0, 0.48, 0.008, 74],
            [0.45, 0.66, 0.018, 78],
            [0.78, 0.8, 0.095, 82],
            [1.0, 0.92, 0.068, 88],
          ]
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i]
    const b = stops[i + 1]
    if (u <= b[0] || i === stops.length - 2) {
      const f = clamp((u - a[0]) / Math.max(1e-5, b[0] - a[0]), 0, 1)
      const l = a[1] + (b[1] - a[1]) * f
      const c = a[2] + (b[2] - a[2]) * f
      // Shortest-arc hue interpolation in OKLCH degrees
      const dh = (((b[3] - a[3]) + 540) % 360) - 180
      const h = (a[3] + dh * f + 360) % 360
      const coords = `${l.toFixed(3)} ${c.toFixed(3)} ${h.toFixed(1)}`
      return {
        fill: `oklch(${coords})`,
        glow: `oklch(${coords} / 0.5)`,
      }
    }
  }
  return { fill: "oklch(0.802 0.142 79)", glow: "oklch(0.802 0.142 79 / 0.5)" }
}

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

function buildUpperCurvePaths(
  curve: number[],
  svgW: number,
  baselineY: number,
  maxPeakHeight: number,
): { line: string; area: string; points: Point2D[]; floorPoints: Point2D[] } | null {
  if (curve.length < 2 || svgW <= 0) return null
  const points: Point2D[] = curve.map((v, i) => [
    (i / (curve.length - 1)) * svgW,
    baselineY - clamp(v, 0, 1) * maxPeakHeight,
  ])
  const floorPoints: Point2D[] = curve.map((_, i) => [
    (i / (curve.length - 1)) * svgW,
    baselineY,
  ])
  const line = monotoneXPath(points)
  const area = monotoneXArea(points, floorPoints)
  return { line, area, points, floorPoints }
}

/** Synthesize or consume real 16-bin FFT spectrum for the Mix Dock hover spectral profile. */
function resolveSpectralBins(
  channel: "voice" | "music" | "sfx",
  level: number,
  liveBins: readonly number[] | undefined,
  opts: {
    inVacuum?: boolean
    tone?: string | null
    stems?: { drums: number; bass: number; melodic: number } | null
  },
): number[] {
  if (liveBins && liveBins.length >= 4) {
    return resampleCurve(
      liveBins.map((v) => clamp(v, 0.02, 1)),
      16,
    )
  }
  const out = new Array<number>(16)
  const effectiveLevel = opts.inVacuum ? 0.02 : clamp(level, 0, 1)
  const tone = opts.tone ?? "none"
  const bassBoost = opts.stems ? 0.45 + opts.stems.bass * 0.55 : 0.78
  const midBoost = opts.stems ? 0.35 + opts.stems.melodic * 0.55 : 0.55
  for (let i = 0; i < 16; i++) {
    const f = i / 15
    const bassBell = Math.exp(-Math.pow((f - 0.14) / 0.18, 2))
    const midBell = Math.exp(-Math.pow((f - 0.48) / 0.19, 2))
    const airBell = Math.exp(-Math.pow((f - 0.84) / 0.2, 2))
    let shape = 0.2
    if (channel === "voice") {
      shape = 0.14 * bassBell + 0.94 * midBell + 0.32 * airBell
    } else if (channel === "music") {
      const mFactor = tone === "muffled" ? 0.22 : tone === "crisp" ? 0.78 : tone === "telephone" ? 0.92 : 0.52
      const aFactor = tone === "muffled" ? 0.12 : tone === "crisp" ? 0.86 : 0.48
      shape = bassBoost * bassBell + midBoost * mFactor * midBell + aFactor * airBell
    } else {
      shape = 0.35 * bassBell + 0.65 * midBell + 0.92 * airBell
    }
    out[i] = clamp(effectiveLevel * shape + 0.02, 0.02, 0.96)
  }
  return out
}

function MiniSpectralProfile({
  bins,
  voiceRefBins,
  lowLabel,
  vocalLabel,
  highLabel,
}: {
  bins: readonly number[]
  voiceRefBins?: readonly number[] | null
  lowLabel: string
  vocalLabel: string
  highLabel: string
}) {
  const w = 196
  const h = 44
  const floorY = h - 4
  const xOf = (i: number) => (i / Math.max(1, bins.length - 1)) * w
  const yOf = (v: number) => floorY - clamp(v, 0, 1) * (floorY - 5)
  const pts: Point2D[] = bins.map((v, i) => [xOf(i), yOf(v)])
  const floorPts: Point2D[] = bins.map((_, i) => [xOf(i), floorY])
  const line = monotoneXPath(pts)
  const area = monotoneXArea(pts, floorPts)
  const refLine =
    voiceRefBins && voiceRefBins.length >= 2
      ? monotoneXPath(voiceRefBins.map((v, i) => [xOf(i), yOf(v)] as Point2D))
      : null
  const vocalX0 = xOf(4)
  const vocalW = xOf(10) - vocalX0

  return (
    <div data-slot="mix-spectral-profile" className="mt-1.5 space-y-1">
      <svg
        aria-hidden="true"
        viewBox={`0 0 ${w} ${h}`}
        className="block h-11 w-[196px] overflow-visible rounded-xs border border-subtle"
      >
        <rect x={0} y={0} width={w} height={h} fill="currentColor" fillOpacity="0.04" />
        <rect x={vocalX0} y={0} width={vocalW} height={floorY} fill="currentColor" fillOpacity="0.07" />
        <line x1={vocalX0} y1={0} x2={vocalX0} y2={floorY} stroke="currentColor" strokeOpacity="0.2" strokeDasharray="2 2" />
        <line x1={xOf(10)} y1={0} x2={xOf(10)} y2={floorY} stroke="currentColor" strokeOpacity="0.2" strokeDasharray="2 2" />
        {refLine ? (
          <path d={refLine} fill="none" stroke="currentColor" strokeOpacity="0.38" strokeWidth="1" strokeDasharray="2.5 2" />
        ) : null}
        <path d={area} fill="currentColor" fillOpacity="0.16" />
        <path d={line} fill="none" stroke="currentColor" strokeOpacity="0.9" strokeWidth="1.4" />
      </svg>
      <div className="flex justify-between text-xs opacity-65">
        <span>{lowLabel}</span>
        <span>{vocalLabel}</span>
        <span>{highLabel}</span>
      </div>
    </div>
  )
}

/** Precision hardware timecode (`00:19.4`). */
export function formatHardwareTimecode(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "00:00.0"
  const mins = Math.floor(seconds / 60)
  const secs = Math.floor(seconds % 60)
  const tenths = Math.floor((seconds - Math.floor(seconds)) * 10)
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${tenths}`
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
  /** Optional toggle to re-open the collapsible Visual Beat Sheet on no-voice films. */
  showBeatSheetButton?: boolean
  onShowBeatSheet?: () => void
}

export interface RhythmXRayStripProps {
  data: SemanticTimelineData
  loading?: boolean
  currentSeconds: number
  playing?: boolean
  /** Kept for interface stability with Live Draft callers. */
  liveAudioLevels?: FourBusLevels | null
  /** True while the Chat AI agent is actively editing this composition. */
  liveEditing?: boolean
  /** Sampled scene keyframe thumbnails keyed by `scene.sceneId`. */
  sceneThumbs?: Readonly<Record<string, string>>
  /** Continuous multi-frame filmstrip frames (up to 24). */
  stripFrames?: readonly FilmstripFrame[]
  /** Decoded live hover frame thumbnail for the currently hovered second. */
  hoverThumb?: string | null
  /** Callback when pointer scrubs over the horizon (drives hover frame + Live Choreography Lens). */
  onHoverSecondsChange?: (seconds: number | null) => void
  /** Portrait 9:16 aspect hint for crisp hover-peek aspect ratio. */
  isPortrait?: boolean
  selectedRange: TimelineSelectedRange | null
  onSelectedRangeChange: (next: TimelineSelectedRange | null) => void
  /** Live cross-hover word/beat window from right panel so Horizon illuminates its exact vertical slice. */
  highlightedSpan?: { start: number; end: number } | null
  onSeek: (seconds: number) => void
  onPause: () => void
  onOpenAnnotation: (
    target: TimelineAnnotationTarget,
    anchorRect?: ViewportAnchorRect | null,
    previewSpan?: { start: number; end: number } | null,
  ) => void
  /** Compact mobile strip variant (slim touch scrub + bipolar micro-horizon). */
  compact?: boolean
  /** Full desktop Dual-Plane Macro Horizon mode. */
  stretch?: boolean
  /** Unified 36px Studio transport spine. */
  transportSpine?: UnifiedTransportSpineProps
  /** True when horizontal sweep-to-annotate is prioritized (e.g. pure-visual cuts without script). */
  allowRangeDrag?: boolean
  /** Optional vertical resize handler for desktop top seam. */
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
 * Dual-Plane Director's Score — Macro Horizon (Pure AffectUI Monochrome + Sole True-Color Contact Sheet):
 * - Zero horizontal truncated `动效` text boxes (all choreography semantics live untruncated in `LiveChoreographyLens`).
 * - Zero fake stereo `dB` meter or decorative telemetry counters.
 * - Band 1: Bipolar 「情绪↑ × 人声↓」 Acoustic Horizon (Music/Emotion Tension & dashed Planned Arc ABOVE 0-axis;
 *   Spoken Voice Cadence mirror bars BELOW 0-axis so they never collide; machined 0ms vacuum notches; SFX needles;
 *   plus 3×2px monochrome 4-Stem micro-barcode when stems exist).
 * - Band 2: Top-edge geometric Sync Constellation (`◆/○/▽`) + 24-frame True-Color Contact Sheet.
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
  const strokeGradId = useId()
  const hatchId = useId()
  const clipPlannedId = useId()
  const clipActualId = useId()
  const duration = Math.max(0, data.duration)
  const [railWidth, setRailWidth] = useState(640)
  const [horizonHeight, setHorizonHeight] = useState(88)
  const [hoverSeconds, setHoverSeconds] = useState<number | null>(null)
  const [hoverX, setHoverX] = useState<number>(0)
  const [snappedTarget, setSnappedTarget] = useState<{
    atSeconds: number
    kind: "anchor" | "scene" | "node" | "sfx"
  } | null>(null)
  const hoverRafRef = useRef<number | null>(null)
  const pendingHoverRef = useRef<{
    next: number | null
    clientX?: number
    snapped: { atSeconds: number; kind: "anchor" | "scene" | "node" | "sfx" } | null
  } | null>(null)
  const lastHoveredSceneRef = useRef<SemanticTimelineData["scenes"][number] | null>(null)
  const lastNotifiedSceneIdRef = useRef<string | null>(null)

  useEffect(() => {
    return () => {
      if (hoverRafRef.current !== null) cancelAnimationFrame(hoverRafRef.current)
    }
  }, [])
  const [isDragging, setIsDragging] = useState(false)

  const stripRef = useRef<HTMLElement>(null)
  const railRef = useRef<HTMLDivElement>(null)
  const horizonRef = useRef<HTMLDivElement>(null)
  const rangeBoxRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{
    pointerId: number
    anchorSeconds: number
    startX: number
    dragged: boolean
  } | null>(null)

  useEffect(() => {
    const el = railRef.current
    const hEl = horizonRef.current
    if (!el && !hEl) return
    const sync = () => {
      const nextW = hEl?.clientWidth || el?.clientWidth || 0
      const nextH = hEl?.clientHeight || 0
      if (nextW > 0) setRailWidth((prev) => (prev === nextW ? prev : nextW))
      if (nextH > 0) setHorizonHeight((prev) => (prev === nextH ? prev : nextH))
    }
    sync()
    if (typeof ResizeObserver === "undefined") return
    const ro = new ResizeObserver(sync)
    if (el) ro.observe(el)
    if (hEl) ro.observe(hEl)
    return () => ro.disconnect()
  }, [loading, compact])

  const hasMusic = data.musicCurve.length >= 2

  // Pixel-exact Emotion Horizon geometry (Problem A fix: zero aspect distortion or stretched 45° hatch!)
  const svgW = Math.max(100, Math.round(railWidth))
  const svgH = compact ? 36 : Math.max(48, Math.round(horizonHeight))
  const zeroAxisY = compact ? 35 : Math.max(24, svgH - 2)
  const maxPeakHeight = compact ? 29 : Math.max(20, Math.round(svgH * (29 / 36)))

  // Upper mountain renders the pure measured Emotion Tension curve (MonotoneX).
  const upperCurve =
    data.energyCurve.length >= 2 ? data.energyCurve : hasMusic ? data.musicCurve : []
  const upperPaths = useMemo(
    () => buildUpperCurvePaths(upperCurve, svgW, zeroAxisY, maxPeakHeight),
    [upperCurve, svgW, zeroAxisY, maxPeakHeight],
  )
  const alignedPlannedCurve = useMemo(
    () =>
      upperCurve.length >= 2 && data.plannedEnergyCurve.length >= 2
        ? resampleCurve(data.plannedEnergyCurve, upperCurve.length)
        : data.plannedEnergyCurve,
    [upperCurve.length, data.plannedEnergyCurve],
  )
  const valenceGradientStops = useMemo(() => {
    const samples = data.affectiveModel.measuredSamples
    if (!samples || samples.length < 2 || duration <= 0) return null
    const stopCount = Math.min(18, samples.length)
    const stops: Array<{ offset: string; color: string }> = []
    for (let i = 0; i < stopCount; i++) {
      const idx = Math.round((i / Math.max(1, stopCount - 1)) * (samples.length - 1))
      const s = samples[idx]
      const pctPos = clamp(s.t / duration, 0, 1) * 100
      // Map valence [-0.45 .. +0.45] smoothly from canonical `--cinema-cool` (#4f8fa6) -> `--aui-warning` (#efb44c)
      const u = clamp((s.valence + 0.45) / 0.9, 0, 1)
      const { cool, warm } = CINEMA_BIPOLAR_PALETTE.dark
      const r = Math.round(cool[0] + (warm[0] - cool[0]) * u)
      const g = Math.round(cool[1] + (warm[1] - cool[1]) * u)
      const b = Math.round(cool[2] + (warm[2] - cool[2]) * u)
      stops.push({ offset: `${pctPos.toFixed(1)}%`, color: `rgb(${r}, ${g}, ${b})` })
    }
    return stops
  }, [data.affectiveModel.measuredSamples, duration])

  const plannedPaths = useMemo(
    () => buildUpperCurvePaths(alignedPlannedCurve, svgW, zeroAxisY, maxPeakHeight),
    [alignedPlannedCurve, svgW, zeroAxisY, maxPeakHeight],
  )
  const differencePaths = useMemo(() => {
    if (!upperPaths || !plannedPaths || upperPaths.points.length !== plannedPaths.points.length) {
      return null
    }
    return {
      diffBand: monotoneXArea(plannedPaths.points, upperPaths.points),
      plannedAboveFloor: plannedPaths.area,
      actualAboveFloor: upperPaths.area,
    }
  }, [upperPaths, plannedPaths])

  // D3 1D synchronous collision-free label placement (Peak + Flat + Prominent Vacuum) with exact curve leader dots.
  const relaxedAnchors = useMemo(() => {
    if (compact || duration <= 0 || railWidth <= 0) return []
    const sampleCurveY = (sec: number) => {
      if (upperCurve.length < 2) return svgH * 0.5
      const idx = clamp(
        Math.round((sec / duration) * (upperCurve.length - 1)),
        0,
        upperCurve.length - 1,
      )
      const val = upperCurve[idx]
      return zeroAxisY - clamp(val, 0, 1) * maxPeakHeight
    }

    type AnchorNode = {
      id: string
      kind: "peak" | "flat" | "vacuum"
      atSeconds: number
      start: number
      end: number
      label: string
      targetX: number
      curveY: number
      width: number
    }
    const rawNodes: AnchorNode[] = []
    for (const anchor of data.curveAnchors) {
      const label =
        anchor.kind === "peak"
          ? t("workbench.timeline.anchorPeak", { score: anchor.score.toFixed(1) })
          : anchor.deficit != null
            ? t("workbench.timeline.anchorFlatDeficit", { delta: anchor.deficit.toFixed(1) })
            : t("workbench.timeline.anchorFlat")
      rawNodes.push({
        id: anchor.id,
        kind: anchor.kind,
        atSeconds: anchor.atSeconds,
        start: anchor.start,
        end: anchor.end,
        label,
        targetX: (anchor.atSeconds / duration) * railWidth,
        curveY: sampleCurveY(anchor.atSeconds),
        width: anchor.kind === "peak" ? 84 : anchor.deficit != null ? 108 : 92,
      })
    }

    const bestVac = [...data.vacuums]
      .filter((v) => v.end - v.start >= 0.2)
      .sort((a, b) => b.end - b.start - (a.end - a.start))[0]
    if (bestVac) {
      const mid = (bestVac.start + bestVac.end) / 2
      const secSpan = Math.round((bestVac.end - bestVac.start) * 10) / 10
      rawNodes.push({
        id: `anchor:vac:${bestVac.start.toFixed(2)}`,
        kind: "vacuum",
        atSeconds: mid,
        start: bestVac.start,
        end: bestVac.end,
        label: t("workbench.timeline.anchorVacuum", { seconds: secSpan.toFixed(1) }),
        targetX: (mid / duration) * railWidth,
        curveY: sampleCurveY(mid),
        width: 78,
      })
    }

    return relaxLabels1D(rawNodes, 0, railWidth, 8, 36)
  }, [compact, data.curveAnchors, data.vacuums, duration, maxPeakHeight, railWidth, svgH, t, upperCurve, zeroAxisY])

  // Magnetic snap targets: curve anchors (Peak / Deficit / Vacuum), scene cuts, SFX needles & choreography diamonds.
  const snapTargets = useMemo(() => {
    if (duration <= 0) return []
    const items: Array<{ atSeconds: number; kind: "anchor" | "scene" | "node" | "sfx"; priority: number }> = []
    for (const node of relaxedAnchors) {
      items.push({ atSeconds: node.atSeconds, kind: "anchor", priority: 3 })
    }
    for (const vw of data.vacuums) {
      items.push({ atSeconds: vw.start, kind: "anchor", priority: 2.7 })
      items.push({ atSeconds: vw.end, kind: "anchor", priority: 2.7 })
    }
    for (const sc of data.scenes.slice(1)) {
      items.push({ atSeconds: sc.start, kind: "scene", priority: 2.4 })
    }
    const sfxList =
      data.sfxHits.length > 0
        ? data.sfxHits.map((s) => s.start)
        : data.accentTicks.filter((tk) => tk.kind === "sfx").map((tk) => tk.atSeconds)
    for (const at of sfxList) {
      items.push({ atSeconds: at, kind: "sfx", priority: 2.0 })
    }
    for (const cn of data.choreographyNodes.filter((n) => n.kind !== "vacuum").slice(0, 64)) {
      items.push({ atSeconds: cn.atSeconds, kind: "node", priority: 1.5 })
    }
    return items
  }, [data.accentTicks, data.choreographyNodes, data.scenes, data.sfxHits, data.vacuums, duration, relaxedAnchors])

  const resolveSnappedSeconds = useCallback(
    (rawSec: number, disableSnap = false): {
      seconds: number
      snapped: { atSeconds: number; kind: "anchor" | "scene" | "node" | "sfx" } | null
    } => {
      if (disableSnap || duration <= 0 || railWidth <= 0 || snapTargets.length === 0) {
        return { seconds: rawSec, snapped: null }
      }
      const SNAP_RADIUS_PX = 8
      const NODE_SNAP_RADIUS_PX = 4
      const pxPerSec = railWidth / duration
      let best: { atSeconds: number; kind: "anchor" | "scene" | "node" | "sfx"; score: number } | null = null
      for (const target of snapTargets) {
        const distPx = Math.abs(target.atSeconds - rawSec) * pxPerSec
        const limitPx = target.kind === "node" ? NODE_SNAP_RADIUS_PX : SNAP_RADIUS_PX
        if (distPx <= limitPx) {
          // Favor curve anchors, vacuums & cuts over dense micro-nodes inside the magnet zone.
          const score = distPx - target.priority * 1.35
          if (!best || score < best.score) {
            best = { atSeconds: target.atSeconds, kind: target.kind, score }
          }
        }
      }
      if (!best) return { seconds: rawSec, snapped: null }
      return { seconds: best.atSeconds, snapped: { atSeconds: best.atSeconds, kind: best.kind } }
    },
    [duration, railWidth, snapTargets],
  )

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

  const inspectSeconds =
    hoverSeconds ??
    (highlightedSpan ? (highlightedSpan.start + highlightedSpan.end) / 2 : currentSeconds)

  const telemetry = useMemo(
    () => sampleMomentTelemetry(data, inspectSeconds),
    [data, inspectSeconds],
  )
  const hoveredScene = telemetry.activeScene
  if (hoverSeconds !== null && hoveredScene) {
    lastHoveredSceneRef.current = hoveredScene
  }
  const spotlightScene = hoverSeconds !== null && hoveredScene ? hoveredScene : lastHoveredSceneRef.current
  const spotlightVisible = Boolean(hoverSeconds !== null && hoveredScene && !selectedRange && duration > 0)

  const tiledFramesByScene = useMemo(() => {
    const map = new Map<string, FilmstripFrame[]>()
    if (duration <= 0 || data.scenes.length === 0) return map
    const frames = stripFrames ?? []
    const targetTileW = isPortrait ? 18 : 26
    for (const scene of data.scenes) {
      const clipWidthPx = ((scene.end - scene.start) / duration) * railWidth
      const sceneFrames = frames.filter(
        (f) => f.time >= scene.start - 0.05 && f.time <= scene.end + 0.05,
      )
      const maxTiles = Math.max(1, Math.min(28, Math.round(clipWidthPx / targetTileW)))
      if (sceneFrames.length <= maxTiles) {
        map.set(scene.sceneId, sceneFrames)
      } else {
        const picked: FilmstripFrame[] = []
        for (let b = 0; b < maxTiles; b++) {
          const idx = Math.min(
            sceneFrames.length - 1,
            Math.floor(((b + 0.5) / maxTiles) * sceneFrames.length),
          )
          picked.push(sceneFrames[idx])
        }
        map.set(scene.sceneId, picked)
      }
    }
    return map
  }, [data.scenes, duration, isPortrait, railWidth, stripFrames])

  const commitHover = useCallback(
    (
      next: number | null,
      clientX?: number,
      snapped: { atSeconds: number; kind: "anchor" | "scene" | "node" | "sfx" } | null = null,
    ) => {
      setHoverSeconds(next)
      setSnappedTarget(next === null ? null : snapped)
      if (onHoverSecondsChange) {
        if (next === null) {
          if (lastNotifiedSceneIdRef.current !== null) {
            lastNotifiedSceneIdRef.current = null
            onHoverSecondsChange(null)
          }
        } else {
          // Only notify WorkbenchPane when crossing into a different Act (zero parent re-renders inside the same Act)
          const nextScene =
            data.scenes.find((s) => next >= s.start && next <= s.end) ??
            data.scenes.find((s) => next < s.start) ??
            data.scenes[data.scenes.length - 1] ??
            null
          const nextSceneId = nextScene?.sceneId ?? "__none__"
          if (nextSceneId !== lastNotifiedSceneIdRef.current) {
            lastNotifiedSceneIdRef.current = nextSceneId
            onHoverSecondsChange(nextScene ? Math.min(nextScene.end, nextScene.start + 0.05) : next)
          }
        }
      }
      if (next !== null && clientX !== undefined && stripRef.current) {
        const rect = stripRef.current.getBoundingClientRect()
        setHoverX(clientX - rect.left)
      }
    },
    [data.scenes, onHoverSecondsChange],
  )

  const updateHover = useCallback(
    (
      next: number | null,
      clientX?: number,
      snapped: { atSeconds: number; kind: "anchor" | "scene" | "node" | "sfx" } | null = null,
    ) => {
      if (next === null) {
        if (hoverRafRef.current !== null) {
          cancelAnimationFrame(hoverRafRef.current)
          hoverRafRef.current = null
        }
        pendingHoverRef.current = null
        commitHover(null, undefined, null)
        return
      }
      pendingHoverRef.current = { next, clientX, snapped }
      if (hoverRafRef.current === null) {
        hoverRafRef.current = requestAnimationFrame(() => {
          hoverRafRef.current = null
          const pending = pendingHoverRef.current
          pendingHoverRef.current = null
          if (pending) commitHover(pending.next, pending.clientX, pending.snapped)
        })
      }
    },
    [commitHover],
  )

  const secondsAtClientX = (clientX: number): number => {
    const el = railRef.current
    if (!el || duration <= 0) return 0
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0) return 0
    return clamp(((clientX - rect.left) / rect.width) * duration, 0, duration)
  }

  const clientXForSeconds = (sec: number): number | undefined => {
    const el = railRef.current
    if (!el || duration <= 0) return undefined
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0) return undefined
    return rect.left + (clamp(sec, 0, duration) / duration) * rect.width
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

  const commitRangeWithSnippet = useCallback(
    (start: number, end: number): TimelineSelectedRange => {
      const a = clamp(Math.min(start, end), 0, duration)
      const b = clamp(Math.max(start, end), Math.min(duration, a + MIN_RANGE_SECONDS), duration)
      const snippet = extractSnippetForRange(data.words, a, b, 32)
      const next: TimelineSelectedRange = { start: a, end: b, snippet }
      onSelectedRangeChange(next)
      return next
    },
    [duration, data.words, onSelectedRangeChange],
  )

  const handleRailPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (duration <= 0 || (event.pointerType === "mouse" && event.button !== 0)) return
    const targetEl = event.target as HTMLElement | null
    if (targetEl?.closest("[data-timeline-handle='true']")) return
    const rawSec = secondsAtClientX(event.clientX)
    const { seconds: tSec, snapped } = resolveSnappedSeconds(rawSec, event.altKey)
    setSnappedTarget(snapped)
    dragRef.current = {
      pointerId: event.pointerId,
      anchorSeconds: tSec,
      startX: event.clientX,
      dragged: false,
    }
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }

  const handleRailPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const rawSec = secondsAtClientX(event.clientX)
    const { seconds: tSec, snapped } = resolveSnappedSeconds(rawSec, event.altKey)
    if (event.pointerType === "mouse") {
      updateHover(tSec, snapped ? (clientXForSeconds(tSec) ?? event.clientX) : event.clientX, snapped)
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
      const rawEndSec = secondsAtClientX(event.clientX)
      const { seconds: endSec } = resolveSnappedSeconds(rawEndSec, event.altKey)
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

  const peekCardWidth = isPortrait ? 132 : 176
  const stripWidth = stripRef.current?.clientWidth ?? railWidth
  const peekLeft = clamp(
    hoverX - peekCardWidth / 2,
    12,
    Math.max(12, stripWidth - peekCardWidth - 12),
  )
  const resolvedHoverThumb = useMemo(() => {
    if (hoverSeconds !== null && stripFrames && stripFrames.length > 0) {
      let nearest = stripFrames[0]
      let bestDist = Math.abs(nearest.time - hoverSeconds)
      for (let i = 1; i < stripFrames.length; i++) {
        const d = Math.abs(stripFrames[i].time - hoverSeconds)
        if (d < bestDist) {
          bestDist = d
          nearest = stripFrames[i]
        }
      }
      if (nearest?.url) return nearest.url
    }
    return hoverThumb ?? (hoveredScene && sceneThumbs ? sceneThumbs[hoveredScene.sceneId] ?? null : null)
  }, [hoverSeconds, stripFrames, hoverThumb, hoveredScene, sceneThumbs])

  const useLiveBuses = Boolean(liveAudioLevels?.separated && playing)
  const liveVoiceLevel = clamp(
    useLiveBuses ? liveAudioLevels!.voice.rms : telemetry.voice,
    0,
    1,
  )
  const liveMusicLevel = telemetry.inVacuum
    ? 0
    : clamp(useLiveBuses ? liveAudioLevels!.music.rms : telemetry.music, 0, 1)
  const liveSfxLevel = clamp(
    useLiveBuses
      ? Math.max(
          liveAudioLevels!.sfx.rms,
          liveAudioLevels!.foley.rms,
          liveAudioLevels!.sfx.transient ?? 0,
        )
      : telemetry.sfx,
    0,
    1,
  )

  // Broadcast PPM peak-hold indicator:
  // - While playing: tracks decaying transient peak via rAF state.
  // - While paused/hovering: derived synchronously from current levels (ZERO useEffect setState double-render!).
  const peakStateRef = useRef<{
    voice: { val: number; holdUntil: number }
    music: { val: number; holdUntil: number }
    sfx: { val: number; holdUntil: number }
  }>({
    voice: { val: 0, holdUntil: 0 },
    music: { val: 0, holdUntil: 0 },
    sfx: { val: 0, holdUntil: 0 },
  })
  const [peakHold, setPeakHold] = useState<{ voice: number; music: number; sfx: number }>({
    voice: 0,
    music: 0,
    sfx: 0,
  })
  const liveLevelsRef = useRef({ voice: 0, music: 0, sfx: 0 })
  liveLevelsRef.current = { voice: liveVoiceLevel, music: liveMusicLevel, sfx: liveSfxLevel }
  const effectivePeakHold = playing
    ? peakHold
    : { voice: liveVoiceLevel, music: liveMusicLevel, sfx: liveSfxLevel }

  useEffect(() => {
    if (!playing) {
      peakStateRef.current = {
        voice: { val: liveLevelsRef.current.voice, holdUntil: 0 },
        music: { val: liveLevelsRef.current.music, holdUntil: 0 },
        sfx: { val: liveLevelsRef.current.sfx, holdUntil: 0 },
      }
      return
    }
    let rafId = 0
    let lastTs = performance.now()
    const tick = (now: number) => {
      const dt = Math.min(0.1, Math.max(0, (now - lastTs) / 1000))
      lastTs = now
      const cur = liveLevelsRef.current
      const st = peakStateRef.current
      let changed = false
      for (const key of ["voice", "music", "sfx"] as const) {
        const lvl = cur[key]
        const prev = st[key]
        if (lvl >= prev.val) {
          if (Math.abs(lvl - prev.val) > 0.004) changed = true
          prev.val = lvl
          prev.holdUntil = now + 220
        } else if (now > prev.holdUntil && prev.val > lvl) {
          const nextVal = Math.max(lvl, prev.val - dt * 0.45)
          if (Math.abs(nextVal - prev.val) > 0.004) changed = true
          prev.val = nextVal
        }
      }
      if (changed) {
        setPeakHold({ voice: st.voice.val, music: st.music.val, sfx: st.sfx.val })
      }
      rafId = window.requestAnimationFrame(tick)
    }
    rafId = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(rafId)
  }, [playing])

  const mixChannels = useMemo(() => {
    const formatDb = (db: number) => `${db > 0 ? "+" : ""}${Math.round(db * 10) / 10}`
    const formatSt = (st: number) => `${st > 0 ? "+" : ""}${Math.round(st * 10) / 10}`

    // Voice diagnostics (100% real fields from storyboard audio_mix + live telemetry)
    const voiceDetails: string[] = []
    const vMix = data.audioMix.voice
    if (vMix?.voiceId) voiceDetails.push(vMix.voiceId)
    if (typeof vMix?.speed === "number" && vMix.speed !== 1) {
      voiceDetails.push(t("workbench.timeline.mixSpeed", { speed: vMix.speed.toFixed(1) }))
    }
    if (vMix?.emotion) voiceDetails.push(vMix.emotion)
    if (typeof vMix?.gainDb === "number") {
      voiceDetails.push(t("workbench.timeline.mixGain", { db: formatDb(vMix.gainDb) }))
    }
    if (telemetry.voicePaceWps !== null) {
      voiceDetails.push(t("workbench.timeline.mixPace", { wps: telemetry.voicePaceWps.toFixed(1) }))
    }
    voiceDetails.push(t("workbench.timeline.mixLevel", { pct: Math.round(liveVoiceLevel * 100) }))

    // Music diagnostics (100% real track, BPM, key, gain_db, pitch_semitones, tone, duck_mode, DAW 4-stems)
    const musicDetails: string[] = []
    const mMix = data.audioMix.music
    const musicHeader = [
      mMix?.title || data.musicTitle,
      (mMix?.bpm ?? data.bpm) ? `${mMix?.bpm ?? data.bpm} BPM` : null,
      mMix?.key ? t("workbench.timeline.mixKey", { key: mMix.key }) : null,
    ]
      .filter(Boolean)
      .join(" · ")
    if (musicHeader) musicDetails.push(musicHeader)
    const musicParams: string[] = []
    if (typeof mMix?.gainDb === "number") {
      musicParams.push(t("workbench.timeline.mixGain", { db: formatDb(mMix.gainDb) }))
    }
    if (typeof mMix?.pitchSemitones === "number" && mMix.pitchSemitones !== 0) {
      musicParams.push(t("workbench.timeline.mixPitch", { st: formatSt(mMix.pitchSemitones) }))
    }
    if (mMix?.tone && mMix.tone !== "none") {
      musicParams.push(t("workbench.timeline.mixTone", { tone: mMix.tone }))
    }
    if (mMix?.duckMode) {
      musicParams.push(t("workbench.timeline.mixDuck", { mode: mMix.duckMode }))
    }
    if (musicParams.length > 0) musicDetails.push(musicParams.join(" · "))
    if (telemetry.inVacuum) {
      musicDetails.push(t("workbench.timeline.mixVacuumActive"))
    } else if (telemetry.stems) {
      musicDetails.push(
        `${t("workbench.timeline.stemDrums")} ${Math.round(telemetry.stems.drums * 100)}% · ${t("workbench.timeline.stemBass")} ${Math.round(telemetry.stems.bass * 100)}% · ${t("workbench.timeline.stemMelodic")} ${Math.round(telemetry.stems.melodic * 100)}%`,
      )
    }
    musicDetails.push(t("workbench.timeline.mixLevel", { pct: Math.round(liveMusicLevel * 100) }))

    // SFX diagnostics (nearest real hit + gain/pitch/tone)
    const sfxDetails: string[] = []
    const sMix = data.audioMix.sfx
    if (telemetry.nearbySfx) {
      sfxDetails.push(
        `${formatClockSeconds(telemetry.nearbySfx.start)} · ${telemetry.nearbySfx.label || t("workbench.timeline.sfxHitFallback")}`,
      )
    } else {
      sfxDetails.push(t("workbench.timeline.mixNoSfx"))
    }
    const sfxParams: string[] = []
    if (typeof sMix?.gainDb === "number") {
      sfxParams.push(t("workbench.timeline.mixGain", { db: formatDb(sMix.gainDb) }))
    }
    if (typeof sMix?.pitchSemitones === "number" && sMix.pitchSemitones !== 0) {
      sfxParams.push(t("workbench.timeline.mixPitch", { st: formatSt(sMix.pitchSemitones) }))
    }
    if (sMix?.tone && sMix.tone !== "none") {
      sfxParams.push(t("workbench.timeline.mixTone", { tone: sMix.tone }))
    }
    if (sfxParams.length > 0) sfxDetails.push(sfxParams.join(" · "))
    sfxDetails.push(t("workbench.timeline.mixLevel", { pct: Math.round(liveSfxLevel * 100) }))

    return [
      {
        id: "voice" as const,
        label: t("workbench.timeline.trackVoice"),
        level: liveVoiceLevel,
        isWarm: false,
        vacuum: false,
        details: voiceDetails,
        summaryForMention: voiceDetails.join("; "),
      },
      {
        id: "music" as const,
        label: t("workbench.timeline.trackMusic"),
        level: liveMusicLevel,
        isWarm: true,
        vacuum: telemetry.inVacuum,
        details: musicDetails,
        summaryForMention: musicDetails.join("; "),
      },
      {
        id: "sfx" as const,
        label: t("workbench.timeline.trackSfx"),
        level: liveSfxLevel,
        isWarm: false,
        vacuum: false,
        details: sfxDetails,
        summaryForMention: sfxDetails.join("; "),
      },
    ]
  }, [
    data.audioMix,
    data.bpm,
    data.musicTitle,
    liveMusicLevel,
    liveSfxLevel,
    liveVoiceLevel,
    t,
    telemetry.inVacuum,
    telemetry.nearbySfx,
    telemetry.stems,
    telemetry.voicePaceWps,
  ])

  const horizonCurveSvgs = useMemo(
    () => (
      <>
        {upperPaths ? (
          <svg
            aria-hidden="true"
            data-slot="emotion-energy-curve"
            viewBox={`0 0 ${svgW} ${svgH}`}
            preserveAspectRatio="none"
            className="pointer-events-none absolute inset-0 h-full w-full text-warning"
          >
            <defs>
              <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="currentColor" stopOpacity="0.28" />
                <stop offset="55%" stopColor="currentColor" stopOpacity="0.09" />
                <stop offset="100%" stopColor="currentColor" stopOpacity="0.01" />
              </linearGradient>
              {valenceGradientStops ? (
                <linearGradient id={strokeGradId} x1="0%" y1="0%" x2="100%" y2="0%">
                  {valenceGradientStops.map((st, idx) => (
                    <stop key={`vs:${idx}`} offset={st.offset} stopColor={st.color} />
                  ))}
                </linearGradient>
              ) : null}
              <pattern
                id={hatchId}
                width="7"
                height="7"
                patternTransform="rotate(-45)"
                patternUnits="userSpaceOnUse"
              >
                <line
                  x1="0"
                  y1="0"
                  x2="0"
                  y2="7"
                  stroke="var(--foreground)"
                  strokeOpacity="0.26"
                  strokeWidth="1.15"
                />
              </pattern>
              {differencePaths ? (
                <>
                  <clipPath id={clipPlannedId}>
                    <path d={differencePaths.plannedAboveFloor} />
                  </clipPath>
                  <clipPath id={clipActualId}>
                    <path d={differencePaths.actualAboveFloor} />
                  </clipPath>
                </>
              ) : null}
            </defs>
            {differencePaths ? (
              <>
                <g data-slot="emotion-difference-deficit" clipPath={`url(#${clipPlannedId})`}>
                  <path d={differencePaths.diffBand} fill={`url(#${hatchId})`} />
                </g>
                <g clipPath={`url(#${clipActualId})`}>
                  <path d={differencePaths.diffBand} fill="currentColor" fillOpacity="0.16" />
                </g>
              </>
            ) : null}
            <path d={upperPaths.area} fill={`url(#${gradientId})`} />
            <path
              d={upperPaths.line}
              fill="none"
              stroke={valenceGradientStops ? `url(#${strokeGradId})` : "currentColor"}
              strokeWidth="1.85"
              opacity="0.96"
            />
          </svg>
        ) : null}
        {plannedPaths ? (
          <svg
            aria-hidden="true"
            data-slot="planned-emotion-curve"
            viewBox={`0 0 ${svgW} ${svgH}`}
            preserveAspectRatio="none"
            className="pointer-events-none absolute inset-0 h-full w-full text-foreground"
          >
            <path
              d={plannedPaths.line}
              fill="none"
              stroke="currentColor"
              strokeWidth="1.1"
              strokeDasharray="4 3"
              opacity="0.44"
            />
          </svg>
        ) : null}
      </>
    ),
    [
      upperPaths,
      plannedPaths,
      differencePaths,
      valenceGradientStops,
      svgW,
      svgH,
      gradientId,
      strokeGradId,
      hatchId,
      clipPlannedId,
      clipActualId,
    ],
  )

  const filmstripLane = useMemo(
    () => (
      <div
        data-slot="timeline-lane-story"
        data-tour="workbench-expanded-frames"
        className="relative h-[48px] min-h-[44px] max-h-[54px] w-full shrink-0 overflow-hidden"
      >
        {data.scenes.length > 0 && duration > 0 ? (
          data.scenes.map((scene, sceneIdx) => {
            const thumbUrl = sceneThumbs ? sceneThumbs[scene.sceneId] : undefined
            const title =
              scene.label || t("workbench.timeline.sceneFallback", { number: scene.number })
            const clipWidthPx = ((scene.end - scene.start) / duration) * railWidth
            const showNumberBadge = clipWidthPx >= 26
            const hasTransition =
              Boolean(scene.transitionAfter) && sceneIdx < data.scenes.length - 1
            const tiledFrames = tiledFramesByScene.get(scene.sceneId) ?? []
            return (
              <div key={scene.sceneId} className="contents">
                <div
                  aria-label={`${String(scene.number).padStart(2, "0")} ${title} (${formatTimeRange(scene.start, scene.end)})`}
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
                  style={{
                    left: pct(scene.start, duration),
                    width: `max(6px, calc(${pct(scene.end - scene.start, duration)} - 3px))`,
                  }}
                  className="wb-scene-frame absolute inset-y-0 overflow-hidden rounded-md"
                >
                  {tiledFrames.length >= 2 ? (
                    <div className="flex h-full w-full flex-nowrap gap-0 overflow-hidden rounded-[3px]">
                      {tiledFrames.map((frame, fIdx) => (
                        <img
                          key={`${scene.sceneId}:f:${fIdx}`}
                          src={frame.url}
                          alt=""
                          data-slot="scene-filmstrip-thumb"
                          className="h-full min-w-0 flex-1 border-r border-black/45 object-cover object-center last:border-r-0"
                        />
                      ))}
                    </div>
                  ) : tiledFrames.length === 1 || thumbUrl ? (
                    <img
                      src={tiledFrames[0]?.url ?? thumbUrl}
                      alt=""
                      data-slot="scene-filmstrip-thumb"
                      className="h-full w-full rounded-[3px] object-cover object-center"
                    />
                  ) : null}
                  {showNumberBadge ? (
                    <span className="wb-scene-chip wb-micro-badge pointer-events-none absolute bottom-1 left-1 inline-flex items-center rounded-xs px-1 py-0.5">
                      {String(scene.number).padStart(2, "0")}
                    </span>
                  ) : null}
                </div>
                {hasTransition ? (
                  <span
                    aria-hidden="true"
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
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data.scenes, duration, railWidth, sceneThumbs, tiledFramesByScene, t, commitRangeWithSnippet, onPause, onSeek, onOpenAnnotation],
  )

  const audioMixDock = useMemo(
    () => (
      <aside
        aria-label={t("workbench.timeline.mixDockTitle")}
        data-slot="audio-mix-dock"
        data-tour="workbench-expanded-mix"
        className="hidden w-[126px] shrink-0 flex-col border-l border-subtle pl-2.5 select-none sm:flex"
      >
        <div className="flex h-4.5 shrink-0 items-start justify-center gap-1.5 border-b border-subtle pl-[22px] pt-[1px]">
          <span className="wb-meta-num leading-none text-muted-foreground opacity-65">
            {t("workbench.timeline.mixDockTitle")}
          </span>
          {telemetry.inVacuum ? (
            <span className="wb-micro-badge leading-none text-warning">
              {t("workbench.timeline.vacuumBadge")}
            </span>
          ) : null}
        </div>
        <div className="relative mt-1.5 flex min-h-0 flex-1 items-stretch gap-1">
          {/* Calibrated dB reference scale gutter (0 / -6 / -18 / -36 dB) pixel-aligned with LED bars */}
          <div
            aria-hidden="true"
            className="relative mb-[17px] w-[18px] shrink-0 text-right font-mono text-[8.5px] leading-none tabular-nums text-muted-foreground opacity-45"
          >
            <span className="absolute top-0 right-0">0</span>
            <span className="absolute top-[25%] right-0 -translate-y-1/2">-6</span>
            <span className="absolute top-[62%] right-0 -translate-y-1/2">-18</span>
            <span className="absolute right-0 bottom-0">-36</span>
          </div>

          <div className="relative grid min-h-0 flex-1 grid-cols-3 gap-1.5">
            {/* Whisper-subtle -6 dB studio headroom reference hairline aligned pixel-exact with -6 tick */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 top-0 bottom-[17px] z-10"
            >
              <span
                style={{ top: "25%" }}
                className="absolute inset-x-0 h-px bg-foreground opacity-[0.09]"
              />
            </div>
            {mixChannels.map((ch) => {
              const heightPct = ch.vacuum ? 0 : Math.round(clamp(ch.level, 0, 1) * 100)
              const peakPct = ch.vacuum ? 0 : Math.round(clamp(effectivePeakHold[ch.id], 0, 1) * 100)
              const litCount =
                heightPct > 0
                  ? Math.max(1, Math.round((heightPct / 100) * MIX_LED_SEGMENTS))
                  : 0
              const peakIdx =
                peakPct > 0
                  ? Math.min(
                      MIX_LED_SEGMENTS - 1,
                      Math.max(0, Math.round((peakPct / 100) * MIX_LED_SEGMENTS) - 1),
                    )
                  : -1
              const busLiveBins = useLiveBuses
                ? ch.id === "voice"
                  ? liveAudioLevels?.voice.bins
                  : ch.id === "music"
                    ? liveAudioLevels?.music.bins
                    : liveAudioLevels?.sfx.bins
                : undefined
              const spectralBins = resolveSpectralBins(ch.id, ch.level, busLiveBins, {
                inVacuum: ch.vacuum,
                tone:
                  ch.id === "music"
                    ? data.audioMix.music?.tone
                    : ch.id === "voice"
                      ? data.audioMix.voice?.tone
                      : data.audioMix.sfx?.tone,
                stems: ch.id === "music" ? telemetry.stems : null,
              })
              const voiceRefBins =
                ch.id === "music"
                  ? resolveSpectralBins(
                      "voice",
                      liveVoiceLevel,
                      useLiveBuses ? liveAudioLevels?.voice.bins : undefined,
                      { inVacuum: telemetry.inVacuum },
                    )
                  : null
              const tipContent = (
                <div className="space-y-1 text-left">
                  <div className="font-semibold">
                    {ch.label} · {formatClockSeconds(inspectSeconds)}
                  </div>
                  {ch.details.map((line, idx) => (
                    <div key={idx} className="font-normal opacity-80">
                      {line}
                    </div>
                  ))}
                  <MiniSpectralProfile
                    bins={spectralBins}
                    voiceRefBins={voiceRefBins}
                    lowLabel={t("workbench.timeline.spectralLow")}
                    vocalLabel={t("workbench.timeline.spectralVocal")}
                    highLabel={t("workbench.timeline.spectralHigh")}
                  />
                  <div className="pt-0.5 font-medium opacity-95">
                    {t("workbench.timeline.mixClickHint", { channel: ch.label })}
                  </div>
                </div>
              )
              return (
                <Tooltip key={ch.id} content={tipContent} side="left" delay={140}>
                  <button
                    type="button"
                    data-slot="mix-meter-column"
                    data-channel={ch.id}
                    aria-label={`${ch.label} ${heightPct}%`}
                    onClick={(e) => {
                      e.stopPropagation()
                      onPause()
                      onOpenAnnotation(
                        {
                          kind: "audio_channel",
                          channel: ch.id,
                          atSeconds: inspectSeconds,
                          displayLabel: ch.label,
                          settingsSummary: ch.summaryForMention,
                        },
                        rectFromElement(e.currentTarget),
                        null,
                      )
                    }}
                    className="group flex min-h-0 flex-col items-center gap-1 cursor-pointer focus-visible:outline-2 focus-visible:outline-ring rounded-xs"
                  >
                    <div
                      className={cn(
                        "relative flex w-3.5 min-h-0 flex-1 flex-col-reverse justify-between gap-[1.5px] rounded-[3px] px-[1px] py-[1.5px] transition-opacity",
                        ch.vacuum ? "overflow-hidden border border-dashed border-strong" : "",
                      )}
                    >
                      {ch.vacuum ? (
                        <span
                          aria-hidden="true"
                          className="wb-vacuum-hatch pointer-events-none absolute inset-0 opacity-85"
                        />
                      ) : (
                        Array.from({ length: MIX_LED_SEGMENTS }).map((_, segIdx) => {
                          const u = segIdx / (MIX_LED_SEGMENTS - 1)
                          const isLit = segIdx < litCount
                          const isTopLit = isLit && segIdx === litCount - 1 && litCount >= 2
                          const isPeakHold = !isLit && peakIdx >= 2 && segIdx === peakIdx
                          const ledColor = mixLedOklch(ch.id, u)
                          const litStyle: CSSProperties | undefined = isLit
                            ? {
                                backgroundColor: ledColor.fill,
                                opacity: 1,
                                boxShadow: isTopLit ? `0 0 6px ${ledColor.glow}` : undefined,
                              }
                            : isPeakHold
                              ? {
                                  backgroundColor: ledColor.fill,
                                  opacity: 0.96,
                                  boxShadow: `0 0 5px ${ledColor.glow}`,
                                }
                              : undefined
                          return (
                            <span
                              key={segIdx}
                              aria-hidden="true"
                              data-lit={
                                isPeakHold
                                  ? "peak"
                                  : !isLit
                                    ? undefined
                                    : isTopLit
                                      ? "peak"
                                      : ch.id
                              }
                              style={litStyle}
                              className="wb-mix-led-slot block min-h-[1.5px] w-full flex-1 rounded-[1px]"
                            />
                          )
                        })
                      )}
                    </div>
                    <span className="wb-micro-badge whitespace-nowrap text-[9.5px] leading-none tracking-tight text-muted-foreground transition-colors group-hover:text-foreground">
                      {ch.label}
                    </span>
                  </button>
                </Tooltip>
              )
            })}
          </div>
        </div>
      </aside>
    ),
    [
      t,
      telemetry.inVacuum,
      telemetry.stems,
      mixChannels,
      effectivePeakHold,
      useLiveBuses,
      liveAudioLevels,
      data.audioMix,
      liveVoiceLevel,
      inspectSeconds,
      onPause,
      onOpenAnnotation,
    ],
  )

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

      {/* Minimal Frame-Scrub Micro-Peek (decoded frame + timecode; full untruncated choreography updates live in right Lens) */}
      {!compact && hoverSeconds !== null && !isDragging && duration > 0 && resolvedHoverThumb ? (
        <div
          aria-hidden="true"
          data-slot="timeline-hover-peek"
          style={{ left: `${peekLeft}px`, width: `${peekCardWidth}px` }}
          className="overlay-surface pointer-events-none absolute bottom-full z-40 mb-2 overflow-hidden rounded-lg border border-subtle shadow-floating"
        >
          <div
            className={cn(
              "relative w-full overflow-hidden bg-black",
              isPortrait ? "h-28" : "aspect-video",
            )}
          >
            <img src={resolvedHoverThumb} alt="" className="h-full w-full object-contain" />
            <span className="wb-micro-badge absolute bottom-1.5 left-1.5 rounded-xs bg-foreground px-1.5 py-0.5 text-background">
              {formatHardwareTimecode(hoverSeconds)}
            </span>
          </div>
        </div>
      ) : null}

      {/* Razor-Clean 36px Unified Studio Transport Spine (zero duplicated Act titles or decorative counters) */}
      {!compact ? (
        <div
          data-slot={transportSpine ? "studio-transport-spine" : "mastering-header"}
          className="flex h-9 shrink-0 items-center justify-between gap-3 overflow-hidden border-b border-subtle bg-background px-3.5 text-xs text-muted-foreground"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2.5 overflow-hidden">
            {transportSpine ? (
              <div className="flex w-7 shrink-0 items-center">
                <Tooltip
                  content={playing ? transportSpine.pauseLabel : transportSpine.playLabel}
                  side="top"
                  delay={250}
                >
                  <IconButton
                    size="sm"
                    variant="ghost"
                    className="-ml-1.5"
                    disabled={transportSpine.playDisabled}
                    title=""
                    icon={playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
                    label={playing ? transportSpine.pauseLabel : transportSpine.playLabel}
                    onClick={transportSpine.onTogglePlay}
                  />
                </Tooltip>
              </div>
            ) : (
              <div aria-hidden="true" className="w-7 shrink-0" />
            )}

            {transportSpine?.onCiteTime ? (
              <Tooltip content={t("workbench.player.citeTime")} side="top" delay={250}>
                <button
                  type="button"
                  aria-label={t("workbench.player.citeTime")}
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
                    <span className="text-muted-foreground opacity-70">
                      / {formatClockSeconds(duration)}
                    </span>
                  ) : null}
                </button>
              </Tooltip>
            ) : (
              <span className="shrink-0 rounded-sm border border-subtle bg-card px-2 py-0.5 text-xs font-medium tabular-nums text-foreground">
                {formatHardwareTimecode(inspectSeconds)}
              </span>
            )}

            {/* Two-Ends-Aligned Spine Readout: Left Live Emotion Tension | Right 4-Signal Real-Time Breakdown */}
            <div
              data-slot="choreography-readout"
              className="hidden min-w-0 flex-1 items-center justify-between gap-3 overflow-hidden sm:flex"
            >
              <div className="flex min-w-0 items-center gap-1.5">
                {hoverSeconds !== null && hoveredScene ? (
                  <span
                    data-slot="hover-act-badge"
                    className="wb-micro-badge shrink-0 rounded-xs border border-subtle bg-card px-1.5 py-0.5 tabular-nums text-foreground"
                  >
                    {`Act ${String(hoveredScene.number).padStart(2, "0")}`}
                  </span>
                ) : null}
                {duration > 0 && (upperCurve.length >= 2 || telemetry.inVacuum) ? (
                  <span
                    data-slot="live-tension-readout"
                    className="flex shrink-0 items-center gap-1.5 text-xs tabular-nums"
                  >
                    <span className="font-medium text-warning">
                      {t("workbench.timeline.tensionReadout", {
                        score: telemetry.tensionScore.toFixed(1),
                      })}
                    </span>
                    {telemetry.inVacuum ? (
                      <span className="wb-micro-badge shrink-0 rounded-xs bg-foreground px-1.5 py-0.5 text-background">
                        {t("workbench.timeline.vacuumBadge")}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">
                        · {t(`workbench.timeline.tensionBands.${telemetry.tensionBand}`)}
                      </span>
                    )}
                  </span>
                ) : null}
              </div>

              {duration > 0 && upperCurve.length >= 2 && railWidth >= 460 ? (
                <div
                  data-slot="spine-signal-breakdown"
                  className="flex shrink-0 items-center gap-2.5 border-r border-subtle pr-3 text-xs tabular-nums text-muted-foreground"
                >
                  <span>
                    {t("workbench.timeline.sigStory")}{" "}
                    <strong className="font-medium text-warning">
                      {Math.round(telemetry.components.story * 100)}%
                    </strong>
                  </span>
                  <span>
                    {t("workbench.timeline.sigMotion")}{" "}
                    <strong className="font-medium text-foreground">
                      {Math.round(telemetry.components.motion * 100)}%
                    </strong>
                  </span>
                  <span>
                    {t("workbench.timeline.sigMusic")}{" "}
                    <strong className="font-medium text-foreground">
                      {Math.round(telemetry.components.music * 100)}%
                    </strong>
                  </span>
                  <span>
                    {t("workbench.timeline.sigVoice")}{" "}
                    <strong className="font-medium text-foreground">
                      {Math.round(telemetry.components.voice * 100)}%
                    </strong>
                  </span>
                  {telemetry.clarity !== null ? (
                    <span>
                      {t("workbench.timeline.sigClarity")}{" "}
                      <strong
                        className={cn(
                          "font-medium",
                          telemetry.clarity < 0.45 ? "text-warning" : "text-foreground",
                        )}
                      >
                        {Math.round(telemetry.clarity * 100)}%
                      </strong>
                    </span>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {transportSpine?.showBeatSheetButton && transportSpine.onShowBeatSheet ? (
              <Tooltip content={t("workbench.timeline.visualBeatsTitle")} side="top" delay={250}>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={transportSpine.onShowBeatSheet}
                >
                  {t("workbench.timeline.visualBeatsTitle")}
                </Button>
              </Tooltip>
            ) : null}

            {transportSpine ? (
              <>
                <Tooltip content={t("workbench.timeline.collapse")} side="top" delay={250}>
                  <IconButton
                    size="sm"
                    variant="ghost"
                    title=""
                    icon={<Layers className="size-3.5" />}
                    label={t("workbench.timeline.collapse")}
                    pressed
                    data-tour={transportSpine.timelineTourId}
                    onClick={transportSpine.onToggleTimeline}
                  />
                </Tooltip>
                <Tooltip
                  content={t(
                    transportSpine.muted ? "workbench.player.unmute" : "workbench.player.mute",
                  )}
                  side="top"
                  delay={250}
                >
                  <IconButton
                    size="sm"
                    variant="ghost"
                    title=""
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
                </Tooltip>
                <Tooltip content={t("workbench.player.live.annotate")} side="top" delay={250}>
                  <Button
                    size="sm"
                    variant={transportSpine.annotating ? "primary" : "secondary"}
                    disabled={transportSpine.annotateDisabled}
                    icon={
                      <Scan
                        className={cn(
                          "size-3.5",
                          !transportSpine.annotating && "text-warning",
                        )}
                      />
                    }
                    aria-label={t("workbench.player.live.annotate")}
                    aria-pressed={transportSpine.annotating}
                    data-tour={transportSpine.annotateTourId}
                    onClick={transportSpine.onToggleAnnotate}
                    className={cn(
                      !transportSpine.annotating &&
                        "border-strong font-medium text-foreground hover:border-warning",
                    )}
                  >
                    {t("workbench.player.live.annotateShort")}
                  </Button>
                </Tooltip>
              </>
            ) : onClose ? (
              <Tooltip content={t("workbench.timeline.collapse")} side="top" delay={250}>
                <IconButton
                  size="sm"
                  variant="ghost"
                  title=""
                  icon={<X className="size-3.5" />}
                  label={t("workbench.timeline.collapse")}
                  onClick={onClose}
                />
              </Tooltip>
            ) : null}
          </div>
        </div>
      ) : null}

      {loading ? (
        <div className={cn("flex items-center justify-center", stretch ? "flex-1" : "h-14")}>
          <Spinner size={14} label={t("common.loading")} />
        </div>
      ) : compact ? (
        /* Compact Mobile Bipolar Micro-Horizon */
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
              data-slot="bipolar-emotion-horizon"
              className="wb-soundscape-well relative h-9 w-full overflow-hidden rounded-sm text-foreground"
            >
              <span
                aria-hidden="true"
                style={{ top: `${(zeroAxisY / svgH) * 100}%` }}
                className="pointer-events-none absolute inset-x-0 h-px bg-border-strong opacity-60"
              />
              {upperPaths ? (
                <svg
                  aria-hidden="true"
                  data-slot="emotion-energy-curve"
                  viewBox={`0 0 ${svgW} ${svgH}`}
                  preserveAspectRatio="none"
                  className="pointer-events-none absolute inset-0 h-full w-full text-warning"
                >
                  <path d={upperPaths.area} fill="currentColor" opacity="0.18" />
                  <path
                    d={upperPaths.line}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.25"
                    opacity="0.78"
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
        /* Dual-Plane Macro Horizon: Band 1 Bipolar Emotion↑ × Voice↓ + 4-Stem Micro-Barcode | Band 2 Constellation + True-Color Contact Sheet */
        <div
          data-slot="mastering-console"
          className="flex min-h-0 flex-1 items-stretch gap-2.5 px-3.5 py-2"
        >
          {/* Minimal 28px Swiss Axis Labels (align cleanly with Play button above) */}
          <div className="wb-track-label flex w-7 shrink-0 flex-col text-left whitespace-nowrap text-muted-foreground select-none">
            <div className="h-4.5 shrink-0" />
            <div className="flex min-h-0 flex-1 items-center">
              <Tooltip
                content={t("workbench.timeline.emotionAxisTooltip")}
                side="right"
                delay={180}
              >
                <span
                  tabIndex={0}
                  className="cursor-help leading-none opacity-75 underline decoration-dotted underline-offset-4 transition-opacity hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none"
                >
                  {t("workbench.timeline.axisEmotion")}
                </span>
              </Tooltip>
            </div>
            <div className="h-2 shrink-0" />
            <div className="flex h-[48px] shrink-0 items-center">
              <span aria-hidden="true" className="opacity-70">
                {t("workbench.timeline.trackVisual")}
              </span>
            </div>
          </div>

          {/* Synchronized Full-Width Horizon Canvas */}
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
            {/* Precision Time Grid Hairlines */}
            {duration > 0 && ruler.majors.length > 1 ? (
              <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-4.5 bottom-0">
                {ruler.majors.slice(1).map((tick) => (
                  <span
                    key={`grid:${tick}`}
                    style={{ left: pct(tick, duration) }}
                    className="absolute inset-y-0 w-px bg-border-subtle opacity-45"
                  />
                ))}
              </div>
            ) : null}

            {/* ── TOP TIMECODE RULER + REAL BEAT DOTS ── */}
            <div className="relative h-4.5 shrink-0 border-b border-subtle">
              {subTicks.map((st, idx) => (
                <span
                  key={`sub:${idx}`}
                  style={{ left: pct(st, duration) }}
                  className="pointer-events-none absolute bottom-0 h-1 w-px bg-border-strong opacity-40"
                />
              ))}
              {ruler.majors.map((tick) => (
                <div
                  key={`maj:${tick}`}
                  style={{ left: pct(tick, duration) }}
                  className="pointer-events-none absolute inset-y-0 flex flex-col justify-between"
                >
                  <span className="wb-meta-num pl-1 text-muted-foreground opacity-65">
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

            {/* ── BAND 1: FULL-HEIGHT 5-SIGNAL D3 MONOTONEX DIFFERENCE HORIZON + 1D FORCE ANCHORS ── */}
            <div className="relative flex min-h-0 flex-[9] flex-col gap-1 pt-1">
              <div
                ref={horizonRef}
                data-slot="bipolar-emotion-horizon"
                data-tour="workbench-expanded-arc"
                className="wb-soundscape-well relative min-h-14 w-full flex-1 overflow-hidden rounded-md text-foreground"
              >
                {/* MonotoneX Emotion Arc + Planned Arc (memoized static SVGs, never re-diffed on hover) */}
                {horizonCurveSvgs}

                {/* Real 0ms Audio Vacuum Windows (machined hatch slicing the emotion mountain cleanly) */}
                {duration > 0
                  ? data.vacuums.map((vw, idx) => (
                      <span
                        key={`vw:${vw.start}:${idx}`}
                        aria-hidden="true"
                        data-slot="timeline-vacuum"
                        style={{
                          left: pct(vw.start, duration),
                          width: `max(6px, ${pct(vw.end - vw.start, duration)})`,
                          height: `${(zeroAxisY / svgH) * 100}%`,
                        }}
                        className="wb-vacuum-hatch pointer-events-none absolute top-0 z-10 border-x border-dashed border-strong bg-inset"
                      />
                    ))
                  : null}

                {/* Unified Scene Hover Spotlight + Side Focus-Dimming Veils (GPU compositor-only transforms, zero layout reflow) */}
                {spotlightScene && duration > 0 ? (() => {
                  const s0 = clamp(spotlightScene.start / duration, 0, 1)
                  const s1 = clamp(spotlightScene.end / duration, 0, 1)
                  const span = Math.max(0.004, s1 - s0)
                  const rightSpan = Math.max(0, 1 - s1)
                  return (
                    <>
                      <div
                        aria-hidden="true"
                        data-slot="timeline-focus-dim-left"
                        style={{
                          transformOrigin: "left center",
                          transform: `scaleX(${s0})`,
                          opacity: spotlightVisible && spotlightScene.start > 0.05 ? 1 : 0,
                          willChange: "transform, opacity",
                        }}
                        className="wb-focus-dim-veil pointer-events-none absolute inset-0 z-10 transition-[transform,opacity] duration-150 ease-out"
                      />
                      <div
                        aria-hidden="true"
                        data-slot="timeline-focus-dim-right"
                        style={{
                          transformOrigin: "right center",
                          transform: `scaleX(${rightSpan})`,
                          opacity: spotlightVisible && spotlightScene.end < duration - 0.05 ? 1 : 0,
                          willChange: "transform, opacity",
                        }}
                        className="wb-focus-dim-veil pointer-events-none absolute inset-0 z-10 transition-[transform,opacity] duration-150 ease-out"
                      />
                      <div
                        aria-hidden="true"
                        data-slot="timeline-scene-hover-band"
                        style={{
                          transformOrigin: "left center",
                          transform: `translate3d(${s0 * 100}%, 0, 0) scaleX(${span})`,
                          opacity: spotlightVisible ? 1 : 0,
                          willChange: "transform, opacity",
                          borderInline: "none",
                        }}
                        className="wb-scene-hover-band pointer-events-none absolute inset-0 z-10 transition-[transform,opacity] duration-150 ease-out"
                      />
                    </>
                  )
                })() : null}

                {/* D3 1D Force-Relaxed Anchors + Crisp 1px Leader Lines & Curve Dots */}
                {relaxedAnchors.length > 0 ? (
                  <div
                    data-slot="curve-anchor-layer"
                    className="pointer-events-none absolute inset-0 z-20"
                  >
                    <svg aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full">
                      {relaxedAnchors.map((node) => {
                        const isPeak = node.kind === "peak"
                        const isSnapped = Boolean(
                          snappedTarget && Math.abs(snappedTarget.atSeconds - node.atSeconds) < 0.02,
                        )
                        const pillBottom = 22
                        const targetY = clamp(node.curveY, pillBottom + 4, Math.max(pillBottom + 4, horizonHeight - 4))
                        const x1Pct = `${clamp((node.x / Math.max(1, railWidth)) * 100, 0, 100)}%`
                        const x2Pct = pct(node.atSeconds, duration)
                        return (
                          <g key={`ldr:${node.id}`}>
                            <line
                              x1={x1Pct}
                              y1={pillBottom}
                              x2={x2Pct}
                              y2={targetY - 2}
                              stroke={isPeak || isSnapped ? "var(--warning)" : "var(--foreground)"}
                              strokeOpacity={isSnapped ? 0.9 : isPeak ? 0.72 : 0.34}
                              strokeWidth={isSnapped ? 1.25 : 1}
                              strokeDasharray={node.kind === "vacuum" ? "2 2" : undefined}
                            />
                            <circle
                              cx={x2Pct}
                              cy={targetY}
                              r={isSnapped ? 3.8 : 2.4}
                              fill={isPeak || isSnapped ? "var(--warning)" : "var(--foreground)"}
                              stroke={isSnapped ? "var(--background)" : undefined}
                              strokeWidth={isSnapped ? 1.2 : undefined}
                            />
                          </g>
                        )
                      })}
                    </svg>
                    {relaxedAnchors.map((node) => {
                      if (node.kind === "peak") {
                        return (
                          <button
                            key={node.id}
                            type="button"
                            data-timeline-handle="true"
                            data-slot="curve-anchor-peak"
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation()
                              onSeek(node.atSeconds)
                            }}
                            style={{ left: `${clamp((node.x / Math.max(1, railWidth)) * 100, 0, 100)}%` }}
                            className="wb-micro-badge pointer-events-auto absolute top-1 -translate-x-1/2 cursor-pointer whitespace-nowrap rounded-sm border border-warning bg-card px-1.5 py-0.5 text-warning shadow-resting"
                          >
                            {node.label}
                          </button>
                        )
                      }
                      if (node.kind === "vacuum") {
                        return (
                          <button
                            key={node.id}
                            type="button"
                            data-timeline-handle="true"
                            data-slot="curve-anchor-vacuum"
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation()
                              onSeek(node.atSeconds)
                            }}
                            style={{ left: `${clamp((node.x / Math.max(1, railWidth)) * 100, 0, 100)}%` }}
                            className="wb-micro-badge pointer-events-auto absolute top-1 -translate-x-1/2 cursor-pointer whitespace-nowrap rounded-sm border border-subtle bg-background px-1.5 py-0.5 text-muted-foreground transition-colors hover:border-strong hover:text-foreground"
                          >
                            {node.label}
                          </button>
                        )
                      }
                      return (
                        <Tooltip
                          key={node.id}
                          content={t("workbench.timeline.anchorFlatTooltip")}
                          side="top"
                          delay={180}
                        >
                          <button
                            type="button"
                            data-timeline-handle="true"
                            data-slot="curve-anchor-flat"
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation()
                              const nextRange = commitRangeWithSnippet(node.start, node.end)
                              onPause()
                              onSeek(node.start)
                              onOpenAnnotation(
                                { kind: "range", ...nextRange },
                                rangeViewportRect(nextRange.start, nextRange.end),
                                { start: nextRange.start, end: nextRange.end },
                              )
                            }}
                            style={{ left: `${clamp((node.x / Math.max(1, railWidth)) * 100, 0, 100)}%` }}
                            className="wb-micro-badge pointer-events-auto absolute top-1 -translate-x-1/2 cursor-pointer whitespace-nowrap rounded-sm border border-subtle bg-card px-1.5 py-0.5 text-muted-foreground transition-colors hover:border-warning hover:text-foreground"
                          >
                            {node.label}
                          </button>
                        </Tooltip>
                      )
                    })}
                  </div>
                ) : null}

                {/* Sharp SFX & Foley Transient Needles standing cleanly on the 0-axis */}
                {duration > 0
                  ? (data.sfxHits.length > 0
                      ? data.sfxHits.map((s) => ({ id: `sfx:${s.clipId}`, at: s.start, label: s.label }))
                      : data.accentTicks
                          .filter((tk) => tk.kind === "sfx")
                          .map((tk) => ({ id: tk.id, at: tk.atSeconds, label: tk.label }))
                    ).map((hit) => {
                      const near = Math.abs(inspectSeconds - hit.at) <= 0.35
                      return (
                        <span
                          key={hit.id}
                          aria-hidden="true"
                          data-slot="timeline-accent-tick"
                          data-tick-kind="sfx"
                          style={{
                            left: pct(hit.at, duration),
                            bottom: `${((svgH - zeroAxisY) / svgH) * 100}%`,
                          }}
                          className={cn(
                            "pointer-events-none absolute z-15 flex h-2.5 -translate-x-1/2 flex-col items-center transition-opacity",
                            near ? "opacity-100" : "opacity-50",
                          )}
                        >
                          <span
                            className={cn(
                              "size-[2.5px] rounded-full",
                              near ? "bg-warning" : "bg-foreground",
                            )}
                          />
                          <span className="w-px flex-1 bg-foreground opacity-75" />
                        </span>
                      )
                    })
                  : null}
              </div>
            </div>

            {/* ── TOP-EDGE SYNC CONSTELLATION SEAM (◆ Motion · ○ Overlay/Grade · ▽ Camera — zero truncated text!) ── */}
            <div
              aria-hidden="true"
              data-slot="choreography-constellation"
              className="relative h-2 shrink-0"
            >
              {duration > 0
                ? data.choreographyNodes
                    .filter((n) => n.kind !== "vacuum")
                    .slice(0, 64)
                    .map((node) => {
                      const isSnapped = Boolean(
                        snappedTarget && Math.abs(snappedTarget.atSeconds - node.atSeconds) < 0.02,
                      )
                      const near = isSnapped || Math.abs(inspectSeconds - node.atSeconds) <= 0.45
                      return (
                        <span
                          key={node.id}
                          data-slot="choreography-node"
                          data-node-kind={node.kind}
                          style={{ left: pct(node.atSeconds, duration) }}
                          className={cn(
                            "pointer-events-none absolute top-1/2 -translate-x-1/2 -translate-y-1/2 transition-all",
                            isSnapped ? "bg-warning scale-125" : "bg-foreground",
                            node.kind === "motion"
                              ? "size-[3.5px] rotate-45"
                              : node.kind === "camera"
                                ? "h-[4px] w-[1.5px] rounded-full"
                                : "size-[3.5px] rounded-full",
                            near ? "opacity-95" : "opacity-35",
                          )}
                        />
                      )
                    })
                : null}
            </div>

            {/* ── BAND 2: DENSE SINGLE-ROW HORIZONTAL FILMSTRIP (memoized static <img> lane, never re-diffed on hover) ── */}
            {filmstripLane}

            {/* Cross-Hover Word/Beat Sync Veil */}
            {highlightedSpan && !selectedRange && duration > 0 ? (
              <div
                aria-hidden="true"
                data-slot="timeline-word-sync-veil"
                style={{
                  left: pct(highlightedSpan.start, duration),
                  width: `max(4px, ${pct(highlightedSpan.end - highlightedSpan.start, duration)})`,
                }}
                className="wb-word-sync-veil pointer-events-none absolute top-4.5 bottom-0 z-15"
              />
            ) : null}

            {/* Active Selection Veil */}
            {selectedRange && duration > 0 ? (
              <div
                ref={rangeBoxRef}
                data-slot="timeline-range-overlay"
                style={{
                  left: pct(selectedRange.start, duration),
                  width: pct(selectedRange.end - selectedRange.start, duration),
                }}
                className="wb-range-veil pointer-events-none absolute top-4.5 bottom-0 z-20 rounded-b-sm"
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
                            "pointer-events-none absolute top-4.5 h-0.5 bg-foreground",
                            isFocused ? "opacity-90" : "opacity-45",
                          )}
                        />
                      ) : null}
                      <span
                        aria-hidden="true"
                        style={{ left: pct(pin.startSeconds, duration) }}
                        className={cn(
                          "pointer-events-none absolute top-4.5 bottom-0 w-px -translate-x-1/2 border-l border-dashed border-foreground",
                          isFocused ? "opacity-80" : "opacity-35",
                        )}
                      />
                      <button
                        type="button"
                        data-slot="timeline-director-pin"
                        data-pin-index={pin.index}
                        data-timeline-handle="true"
                        aria-label={pinTip}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation()
                          onSeek(pin.startSeconds)
                          onFocusPin?.(pin)
                        }}
                        style={{ left: pct(pin.startSeconds, duration) }}
                        className={cn(
                          "wb-micro-badge pointer-events-auto absolute top-0 flex size-4 -translate-x-1/2 cursor-pointer items-center justify-center rounded-full border border-background bg-foreground font-semibold text-background shadow-resting transition-transform hover:scale-110 focus-visible:outline-2 focus-visible:outline-ring",
                          isFocused && "scale-110",
                        )}
                      >
                        {pin.index}
                      </button>
                    </div>
                  )
                })
              : null}

            {/* Razor-Sharp Monochrome Playhead */}
            {duration > 0 ? (
              <div
                aria-hidden="true"
                data-slot="timeline-playhead"
                style={{ left: pct(currentSeconds, duration) }}
                className="wb-playhead-beam pointer-events-none absolute top-3 bottom-0 z-30 w-px -translate-x-1/2"
              >
                <span className="wb-playhead-cap absolute -top-0.5 left-1/2 h-1.5 w-2 -translate-x-1/2 rounded-xs" />
              </div>
            ) : null}

            {/* Full-Height Vertical Sync Laser on Hover (locks warm-gold when magnetically snapped) */}
            {hoverSeconds !== null && duration > 0 ? (
              <div
                aria-hidden="true"
                data-snapped={snappedTarget ? snappedTarget.kind : "false"}
                style={{ left: pct(hoverSeconds, duration) }}
                className={cn(
                  "pointer-events-none absolute top-4.5 bottom-0 z-20 w-px transition-colors",
                  snappedTarget ? "bg-warning opacity-85" : "bg-foreground opacity-28",
                )}
              />
            ) : null}
          </div>

          {/* ── RIGHT-HAND 3-COLUMN MASTERING PPM AUDIO MIX DOCK (playhead-locked & memoized; never re-diffs on Arc hover) ── */}
          {audioMixDock}
        </div>
      )}
    </section>
  )
}
