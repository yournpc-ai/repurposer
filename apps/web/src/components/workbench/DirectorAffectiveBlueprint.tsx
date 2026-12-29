"use client"

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react"
import { useTranslation } from "react-i18next"

import { ChevronDown, ChevronRight, MessageSquarePlus, TriangleAlert } from "@/components/ui/icons"
import {
  buildClosedRadialSpline,
  buildPhaseContours,
  buildRadialArcPath,
  buildSmoothControlCurve,
  coolValenceColor,
  resampleCurve,
  valenceColor,
  type Point2D,
} from "@/lib/d3TimelineMath"
import { formatTimeRange } from "@/lib/mediaRegionSelection"
import {
  classifyAffectiveArcShape,
  type AffectiveArcShapeId,
  type RawDirectorArcBeat,
  type SemanticTimelineData,
  type TimelineAffectiveDiagnostic,
  type TimelineAffectiveMeasuredSample,
  type TimelineAffectivePlannedBeat,
  type TimelineAnnotationTarget,
} from "@/lib/semanticTimeline"
import type { FilmstripFrame } from "@/lib/videoFrameSampler"
import { cn } from "@/lib/utils"
import { formatClockSeconds } from "./MediaTransportBar"
import type { ViewportAnchorRect } from "./RegionNotePopover"

export interface DirectorAffectiveBlueprintProps {
  mode: "document" | "livebench"
  /** Full timeline data (available in LiveBench or when a script links to a rendered composition). */
  timeline?: SemanticTimelineData | null
  /** Pre-approval authored arc beats from DirectorDocument (`arc_beats`). */
  arcBeats?: readonly RawDirectorArcBeat[] | null
  /** Optional style-frame / look swatches for pre-approval outer seed ring. */
  seedSwatches?: readonly string[] | null
  /** Live playback timestamp in seconds (rotates clock playhead & comet head in LiveBench). */
  currentSeconds?: number
  /** Browser-sampled filmstrip frames for legacy MovieBarcode fallback when backend measured_samples are absent. */
  stripFrames?: readonly FilmstripFrame[] | null
  /** Seek callback (LiveBench). */
  onSeek?: (seconds: number) => void
  /** Jump to matching Act heading (Document mode). */
  onSelectBeat?: (beatNumber: number, title: string) => void
  onPause?: () => void
  onOpenAnnotation?: (
    target: TimelineAnnotationTarget,
    anchorRect?: ViewportAnchorRect | null,
    previewSpan?: { start: number; end: number } | null,
  ) => void
  className?: string
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}

function rectFromElement(el: Element | null | undefined): ViewportAnchorRect | null {
  if (!el) return null
  const r = el.getBoundingClientRect()
  if (r.width === 0 && r.height === 0 && r.left === 0 && r.top === 0) return null
  return { left: r.left, top: r.top, width: r.width, height: r.height }
}

/** Parse clock strings like `"0:08"`, `"00:18.5"`, or `"18.5s"` into seconds. */
function parseClockToken(token: string): number | null {
  const clean = token.trim().replace(/s$/i, "")
  if (!clean) return null
  if (clean.includes(":")) {
    const parts = clean.split(":").map((p) => Number.parseFloat(p))
    if (parts.some((n) => !Number.isFinite(n))) return null
    if (parts.length === 2) return Math.max(0, parts[0] * 60 + parts[1])
    if (parts.length === 3) return Math.max(0, parts[0] * 3600 + parts[1] * 60 + parts[2])
    return null
  }
  const val = Number.parseFloat(clean)
  return Number.isFinite(val) ? Math.max(0, val) : null
}

/** Parse a `time_window` string such as `"0:00–0:08"`, `"00:08-00:22"`, or `"8s-22s"`. */
export function parseTimeWindow(
  raw: string | null | undefined,
): { start: number; end: number } | null {
  if (!raw) return null
  const parts = raw.split(/\s*(?:–|—|-|~|to)\s*/i)
  if (parts.length < 2) return null
  const start = parseClockToken(parts[0])
  const end = parseClockToken(parts[1])
  if (start === null || end === null || end <= start) return null
  return { start, end }
}

function useIsLightTheme(): boolean {
  const [isLight, setIsLight] = useState(false)

  useEffect(() => {
    if (typeof document === "undefined") return
    const root = document.documentElement
    const sync = () => {
      const dark =
        root.classList.contains("dark") || root.getAttribute("data-theme") === "dark"
      setIsLight(!dark)
    }
    sync()
    const mo = new MutationObserver(sync)
    mo.observe(root, { attributes: true, attributeFilter: ["class", "data-theme"] })
    return () => mo.disconnect()
  }, [])

  return isLight
}

interface ResolvedBeatNode {
  number: number
  title: string
  start: number
  end: number
  storyRole: string | null
  breathS: number | null
  plannedArousal: number | null
  plannedValence: number | null
  measuredArousal: number | null
  measuredValence: number | null
  hasDeviation: boolean
  causeHint: string
}

const RADIAL_SIZE = 280
const RADIAL_CX = 140
const RADIAL_CY = 140
const BARCODE_INNER_R = 98
const BARCODE_OUTER_R = 114
const NEBULA_MIN_R = 32
const NEBULA_MAX_R = 92
const TICK_LABEL_R = 127

const PHASE_W = 280
const PHASE_H = 244
const PHASE_PAD_L = 30
const PHASE_PAD_R = 16
const PHASE_PAD_T = 22
const PHASE_PAD_B = 26
const PHASE_PLOT_W = PHASE_W - PHASE_PAD_L - PHASE_PAD_R
const PHASE_PLOT_H = PHASE_H - PHASE_PAD_T - PHASE_PAD_B

export function DirectorAffectiveBlueprint({
  mode,
  timeline = null,
  arcBeats = null,
  seedSwatches = null,
  currentSeconds = 0,
  stripFrames = null,
  onSeek,
  onSelectBeat,
  onPause,
  onOpenAnnotation,
  className,
}: DirectorAffectiveBlueprintProps) {
  const { t } = useTranslation()
  const isLight = useIsLightTheme()
  const arrowId = useId()
  const containerRef = useRef<HTMLDivElement>(null)
  const [containerWidth, setContainerWidth] = useState(560)
  const [collapsed, setCollapsed] = useState(false)
  const [hoveredBeatNum, setHoveredBeatNum] = useState<number | null>(null)

  useEffect(() => {
    const el = containerRef.current
    if (!el || typeof ResizeObserver === "undefined") return
    const sync = () => {
      if (el.clientWidth > 0) setContainerWidth(el.clientWidth)
    }
    sync()
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const resolved = useMemo(() => {
    const backendSamples = timeline?.affectiveModel.measuredSamples ?? []
    const hasBackendSamples = backendSamples.length >= 4
    const hasTimelineDuration = Boolean(timeline && timeline.duration > 0)

    // Resolve planned beats (from timeline affectiveModel when present, else pre-approval arcBeats)
    let plannedBeats: TimelineAffectivePlannedBeat[] =
      timeline && timeline.affectiveModel.plannedBeats.length >= 2
        ? timeline.affectiveModel.plannedBeats
        : []

    let duration = hasTimelineDuration ? timeline!.duration : 0

    if (plannedBeats.length === 0 && arcBeats && arcBeats.length >= 2) {
      const parsedWindows = arcBeats.map((b) => parseTimeWindow(b.time_window))
      const maxParsedEnd = parsedWindows.reduce(
        (acc, w) => (w && w.end > acc ? w.end : acc),
        0,
      )
      const fallbackDur = maxParsedEnd > 0 ? maxParsedEnd : arcBeats.length * 10
      if (duration <= 0) duration = fallbackDur
      const sliceDur = duration / arcBeats.length
      plannedBeats = arcBeats.map((b, idx) => {
        const win = parsedWindows[idx]
        const start = win ? win.start : idx * sliceDur
        const end = win ? win.end : (idx + 1) * sliceDur
        return {
          number: idx + 1,
          start,
          end: Math.max(start + 0.5, end),
          title: (b.title || "").trim(),
          storyRole: b.story_role ?? null,
          arousal: clamp(Number.isFinite(b.arousal) ? b.arousal : 5, 1, 10),
          valence:
            typeof b.valence === "number" && Number.isFinite(b.valence)
              ? clamp(b.valence, -1, 1)
              : null,
          breathS:
            typeof b.breath_s === "number" && Number.isFinite(b.breath_s)
              ? b.breath_s
              : null,
        }
      })
    }

    // Synthesize clean client measured samples for legacy rendered cuts without backend L1 affective_model
    let measuredSamples: TimelineAffectiveMeasuredSample[] = backendSamples
    if (!hasBackendSamples && hasTimelineDuration) {
      const tl = timeline!
      const energy = tl.energyCurve.length >= 4 ? tl.energyCurve : tl.musicCurve
      const validFrames = (stripFrames ?? []).filter((f) => Boolean(f.barcodeHex))
      if (energy.length >= 4 || validFrames.length >= 3) {
        const count = Math.max(24, Math.min(48, validFrames.length || 36))
        const resampledArousal =
          energy.length >= 2
            ? resampleCurve(energy, count)
            : Array.from({ length: count }, () => 0.45)
        const resampledMotion =
          tl.signalComponents.motion.length >= 2
            ? resampleCurve(tl.signalComponents.motion, count)
            : Array.from({ length: count }, () => 0.35)
        const resampledStory =
          tl.signalComponents.story.length >= 2
            ? resampleCurve(tl.signalComponents.story, count)
            : null
        const lookSwatches = tl.visualLook?.swatches ?? seedSwatches ?? []

        measuredSamples = Array.from({ length: count }, (_, idx) => {
          const sampleT = ((idx + 0.5) / count) * tl.duration
          let nearestFrame: FilmstripFrame | null = null
          if (validFrames.length > 0) {
            let bestDist = Infinity
            for (const f of validFrames) {
              const dist = Math.abs(f.time - sampleT)
              if (dist < bestDist) {
                bestDist = dist
                nearestFrame = f
              }
            }
          }
          const warmth = nearestFrame?.warmth ?? 0
          const luma = nearestFrame?.luma ?? 0.5
          const arousal = clamp(resampledArousal[idx] ?? 0.45, 0.04, 1)
          const valenceVis = clamp(warmth * 0.68 + (luma - 0.5) * 0.36, -1, 1)
          const barcodeHex =
            nearestFrame?.barcodeHex ??
            (lookSwatches.length > 0
              ? lookSwatches[idx % lookSwatches.length]
              : valenceColor(valenceVis, arousal, isLight))

          return {
            t: sampleT,
            arousal,
            valence: valenceVis,
            valenceVis,
            valenceAud: null,
            story: resampledStory ? clamp(resampledStory[idx] ?? 0, 0, 1) : null,
            motion: clamp(resampledMotion[idx] ?? 0.35, 0, 1),
            luma,
            warmth,
            chroma: Math.abs(warmth),
            cognitiveLoad: 0.4,
            syncScore: 0.7,
            barcodeHex,
          }
        })
      }
    }

    const isMeasured = measuredSamples.length >= 4

    // Smooth planned polar curve when >=2 planned beats exist
    let plannedSmoothCurve: number[] = []
    if (duration > 0 && plannedBeats.length >= 2) {
      const firstNorm = clamp(plannedBeats[0].arousal / 10, 0.08, 0.98)
      const lastNorm = clamp(plannedBeats[plannedBeats.length - 1].arousal / 10, 0.08, 0.98)
      const pts: Point2D[] = []
      const firstMid = (plannedBeats[0].start + plannedBeats[0].end) / 2
      if (firstMid > 0.08) pts.push([0, clamp(firstNorm * 0.85, 0.08, 0.96)])
      for (const b of plannedBeats) {
        pts.push([(b.start + b.end) / 2, clamp(b.arousal / 10, 0.08, 0.98)])
      }
      const lastMid =
        (plannedBeats[plannedBeats.length - 1].start +
          plannedBeats[plannedBeats.length - 1].end) /
        2
      if (duration - lastMid > 0.08) pts.push([duration, clamp(lastNorm * 0.85, 0.08, 0.96)])
      plannedSmoothCurve = buildSmoothControlCurve(pts, duration, 48)
    }

    // Resolve arc shape
    const arcShape: { id: AffectiveArcShapeId; confidence: number } =
      timeline?.affectiveModel.arcShape ??
      classifyAffectiveArcShape(
        isMeasured
          ? measuredSamples.map((s) => s.arousal)
          : plannedSmoothCurve,
      )

    // Resolve Act nodes (comparing Planned vs Measured whenever both exist)
    const baseBeats: Array<{
      number: number
      title: string
      start: number
      end: number
      storyRole: string | null
      breathS: number | null
      plannedArousal: number | null
      plannedValence: number | null
    }> =
      plannedBeats.length >= 2
        ? plannedBeats.map((b) => ({
            number: b.number,
            title: b.title,
            start: b.start,
            end: b.end,
            storyRole: b.storyRole,
            breathS: b.breathS,
            plannedArousal: b.arousal,
            plannedValence: b.valence,
          }))
        : timeline && timeline.directorBeats.length > 0
          ? timeline.directorBeats.map((b) => ({
              number: b.number,
              title: b.title,
              start: b.start,
              end: b.end,
              storyRole: b.storyRole,
              breathS: b.breathOrVacuumS,
              plannedArousal: b.emotionEnergy,
              plannedValence: b.emotionValence,
            }))
          : timeline && timeline.scenes.length > 0
            ? timeline.scenes.map((sc) => ({
                number: sc.number,
                title: sc.label,
                start: sc.start,
                end: sc.end,
                storyRole: null,
                breathS: null,
                plannedArousal: null,
                plannedValence: null,
              }))
            : []

    const beatNodes: ResolvedBeatNode[] = baseBeats.map((b) => {
      let measuredArousal: number | null = null
      let measuredValence: number | null = null
      if (isMeasured) {
        const inside = measuredSamples.filter(
          (s) => s.t >= b.start - 0.15 && s.t <= b.end + 0.15,
        )
        const pool = inside.length > 0 ? inside : [measuredSamples[0]]
        let aSum = 0
        let vSum = 0
        for (const s of pool) {
          aSum += s.arousal
          vSum += s.valence
        }
        measuredArousal = Math.round(clamp((aSum / pool.length) * 10, 0.2, 10) * 10) / 10
        measuredValence = Math.round(clamp(vSum / pool.length, -1, 1) * 100) / 100
      }

      const dA =
        b.plannedArousal != null && measuredArousal != null
          ? measuredArousal - b.plannedArousal
          : 0
      const dV =
        b.plannedValence != null && measuredValence != null
          ? measuredValence - b.plannedValence
          : 0
      const hasDeviation = Boolean(
        b.plannedArousal != null &&
          measuredArousal != null &&
          (Math.abs(dA) >= 1.2 || (b.plannedValence != null && Math.abs(dV) >= 0.25)),
      )

      let causeHint = ""
      if (hasDeviation) {
        const parts: string[] = []
        if (Math.abs(dA) >= 1.2) {
          parts.push(`arousal ${dA > 0 ? "+" : ""}${dA.toFixed(1)}`)
        }
        if (b.plannedValence != null && Math.abs(dV) >= 0.25) {
          parts.push(`valence ${dV > 0 ? "+" : ""}${dV.toFixed(2)}`)
        }
        causeHint = parts.join(", ")
      }

      return {
        ...b,
        measuredArousal,
        measuredValence,
        hasDeviation,
        causeHint,
      }
    })

    // Resolve actionable diagnostics (prefer backend RAM-4 diagnostics, fallback to honest client gap items)
    let diagnostics: TimelineAffectiveDiagnostic[] =
      timeline?.affectiveModel.diagnostics ?? []
    if (diagnostics.length === 0 && isMeasured) {
      diagnostics = beatNodes
        .filter((b) => b.hasDeviation)
        .slice(0, 3)
        .map((b) => {
          const dA = (b.measuredArousal ?? 5) - (b.plannedArousal ?? 5)
          const kind =
            Math.abs(dA) >= 1.2
              ? dA < 0
                ? "arousal_deficit"
                : "arousal_overshoot"
              : "valence_drift"
          return {
            id: `client-diag:beat:${b.number}`,
            kind,
            severity: Math.abs(dA) >= 2.2 ? "warn" : "info",
            start: b.start,
            end: b.end,
            beatNumber: b.number,
            plannedArousal: b.plannedArousal,
            plannedValence: b.plannedValence,
            measuredArousal: b.measuredArousal,
            measuredValence: b.measuredValence,
            causeHint: b.causeHint,
          }
        })
    }

    // Resolve vacuum notches (real vacuums or authored breath windows)
    const vacuums: Array<{ start: number; end: number }> =
      timeline && timeline.vacuums.length > 0
        ? timeline.vacuums
        : beatNodes
            .filter((b) => typeof b.breathS === "number" && b.breathS >= 0.25)
            .map((b) => ({
              start: Math.max(b.start, b.end - (b.breathS ?? 0.4)),
              end: b.end,
            }))

    return {
      duration,
      isMeasured,
      hasBackendSamples,
      plannedBeats,
      plannedSmoothCurve,
      measuredSamples,
      beatNodes,
      diagnostics,
      vacuums,
      arcShape,
    }
  }, [timeline, arcBeats, stripFrames, seedSwatches, isLight])

  const hasContent =
    resolved.duration > 0 &&
    (resolved.isMeasured || resolved.plannedBeats.length >= 2)

  // Compute Left Wing (#3 360° Polar Film DNA Clock) SVG geometries
  const radialGeometry = useMemo(() => {
    if (!hasContent) return null
    const dur = resolved.duration
    const twoPi = Math.PI * 2
    const angleAt = (sec: number) => clamp(sec / dur, 0, 1) * twoPi

    // Outer MovieBarcode ring slices
    const barcodeSlices: Array<{ key: string; d: string; fill: string; opacity: number }> = []
    if (resolved.isMeasured && resolved.measuredSamples.length >= 4) {
      const n = resolved.measuredSamples.length
      const step = twoPi / n
      for (let i = 0; i < n; i++) {
        const s = resolved.measuredSamples[i]
        const a0 = i * step
        const a1 = (i + 1) * step
        barcodeSlices.push({
          key: `bc:${i}`,
          d: buildRadialArcPath(BARCODE_INNER_R, BARCODE_OUTER_R, a0, a1, 0, 0.006),
          fill: s.barcodeHex,
          opacity: 0.92,
        })
      }
    } else if (resolved.plannedBeats.length >= 2) {
      const palette = (seedSwatches ?? []).filter((c) => /^#[0-9a-f]{6}$/i.test(c))
      resolved.plannedBeats.forEach((b, idx) => {
        const a0 = angleAt(b.start)
        const a1 = Math.max(a0 + 0.04, angleAt(b.end))
        const fill =
          palette.length > 0
            ? palette[idx % palette.length]
            : valenceColor(b.valence ?? 0, b.arousal / 10, isLight)
        barcodeSlices.push({
          key: `bc-plan:${b.number}`,
          d: buildRadialArcPath(BARCODE_INNER_R, BARCODE_OUTER_R, a0, a1, 1.5, 0.018),
          fill,
          opacity: palette.length > 0 ? 0.72 : 0.4,
        })
      })
    }

    // Inner smooth polar tension nebula (measured)
    let measuredSpline = ""
    const measuredSegments: Array<{ key: string; x1: number; y1: number; x2: number; y2: number; color: string }> = []
    let avgValence = 0
    let avgArousal = 0.5
    if (resolved.isMeasured && resolved.measuredSamples.length >= 4) {
      const pts: Array<readonly [number, number]> = []
      let vSum = 0
      let aSum = 0
      for (const s of resolved.measuredSamples) {
        const ang = angleAt(s.t)
        const rad = NEBULA_MIN_R + clamp(s.arousal, 0, 1) * (NEBULA_MAX_R - NEBULA_MIN_R)
        pts.push([ang, rad])
        vSum += s.valence
        aSum += s.arousal
      }
      avgValence = vSum / resolved.measuredSamples.length
      avgArousal = aSum / resolved.measuredSamples.length
      measuredSpline = buildClosedRadialSpline(pts, 0.5)

      for (let i = 0; i < pts.length; i++) {
        const [a0, r0] = pts[i]
        const [a1, r1] = pts[(i + 1) % pts.length]
        const s = resolved.measuredSamples[i]
        measuredSegments.push({
          key: `seg:${i}`,
          x1: Math.sin(a0) * r0,
          y1: -Math.cos(a0) * r0,
          x2: Math.sin(a1) * r1,
          y2: -Math.cos(a1) * r1,
          color: valenceColor(s.valence, s.arousal, isLight),
        })
      }
    }

    // Planned dashed polar orbit
    let plannedSpline = ""
    if (resolved.plannedSmoothCurve.length >= 4) {
      const n = resolved.plannedSmoothCurve.length
      const planPts: Array<readonly [number, number]> = resolved.plannedSmoothCurve.map((v, i) => [
        ((i + 0.5) / n) * twoPi,
        NEBULA_MIN_R + clamp(v, 0, 1) * (NEBULA_MAX_R - NEBULA_MIN_R),
      ])
      plannedSpline = buildClosedRadialSpline(planPts, 0.5)
    }

    // Vacuum radial notches
    const vacuumWedges = resolved.vacuums.map((vw, idx) => {
      const a0 = angleAt(vw.start)
      const a1 = Math.max(a0 + 0.045, angleAt(vw.end))
      return {
        key: `vac:${idx}`,
        d: buildRadialArcPath(NEBULA_MIN_R, BARCODE_OUTER_R, a0, a1),
      }
    })

    // Act perimeter ticks
    const actTicks = resolved.beatNodes.map((b) => {
      const midAngle = angleAt((b.start + b.end) / 2)
      const startAngle = angleAt(b.start)
      return {
        beat: b,
        startX1: Math.sin(startAngle) * (BARCODE_INNER_R - 3),
        startY1: -Math.cos(startAngle) * (BARCODE_INNER_R - 3),
        startX2: Math.sin(startAngle) * (BARCODE_OUTER_R + 3),
        startY2: -Math.cos(startAngle) * (BARCODE_OUTER_R + 3),
        labelX: Math.sin(midAngle) * TICK_LABEL_R,
        labelY: -Math.cos(midAngle) * TICK_LABEL_R,
      }
    })

    return {
      barcodeSlices,
      measuredSpline,
      measuredSegments,
      plannedSpline,
      vacuumWedges,
      actTicks,
      nebulaFill: valenceColor(avgValence, avgArousal, isLight),
    }
  }, [hasContent, resolved, seedSwatches, isLight])

  // Compute Right Wing (#2 Russell 2D Valence × Arousal Phase Space + d3-contour density clouds)
  const phaseGeometry = useMemo(() => {
    if (!hasContent) return null
    const xOf = (v: number) => PHASE_PAD_L + ((clamp(v, -1, 1) + 1) / 2) * PHASE_PLOT_W
    const yOf = (a10: number) => PHASE_PAD_T + (1 - clamp(a10, 0, 10) / 10) * PHASE_PLOT_H

    // d3-contour density clouds from measured samples (or planned beats in plan-only mode)
    const densityLocalPts: Point2D[] = resolved.isMeasured
      ? resolved.measuredSamples.map((s) => [
          xOf(s.valence) - PHASE_PAD_L,
          yOf(s.arousal * 10) - PHASE_PAD_T,
        ])
      : []
    const contourPaths =
      densityLocalPts.length >= 4
        ? buildPhaseContours(densityLocalPts, PHASE_PLOT_W, PHASE_PLOT_H)
        : []

    let avgV = 0
    let avgA = 0.5
    if (resolved.isMeasured && resolved.measuredSamples.length > 0) {
      for (const s of resolved.measuredSamples) {
        avgV += s.valence
        avgA += s.arousal
      }
      avgV /= resolved.measuredSamples.length
      avgA /= resolved.measuredSamples.length
    }
    const contourFill = valenceColor(avgV, avgA, isLight)

    // Bipolar comet segments for measured trajectory
    const cometSegments: Array<{
      key: string
      x1: number
      y1: number
      x2: number
      y2: number
      color: string
      opacity: number
    }> = []
    if (resolved.isMeasured && resolved.measuredSamples.length >= 2) {
      const n = resolved.measuredSamples.length
      for (let i = 0; i < n - 1; i++) {
        const a = resolved.measuredSamples[i]
        const b = resolved.measuredSamples[i + 1]
        const progress = (i + 1) / (n - 1)
        cometSegments.push({
          key: `cm:${i}`,
          x1: xOf(a.valence),
          y1: yOf(a.arousal * 10),
          x2: xOf(b.valence),
          y2: yOf(b.arousal * 10),
          color: valenceColor((a.valence + b.valence) / 2, (a.arousal + b.arousal) / 2, isLight),
          opacity: 0.22 + progress * 0.58,
        })
      }
    }

    // Current playback comet head
    let cometHead: { x: number; y: number; color: string } | null = null
    if (resolved.isMeasured && resolved.measuredSamples.length > 0 && resolved.duration > 0) {
      let nearest = resolved.measuredSamples[0]
      let bestDist = Infinity
      for (const s of resolved.measuredSamples) {
        const d = Math.abs(s.t - currentSeconds)
        if (d < bestDist) {
          bestDist = d
          nearest = s
        }
      }
      cometHead = {
        x: xOf(nearest.valence),
        y: yOf(nearest.arousal * 10),
        color: valenceColor(nearest.valence, nearest.arousal, isLight),
      }
    }

    // Planned dashed trajectory connecting authored Act nodes
    const plannedNodePts: Point2D[] = []
    const renderedBeats = resolved.beatNodes.map((b) => {
      const pX = b.plannedArousal != null ? xOf(b.plannedValence ?? 0) : null
      const pY = b.plannedArousal != null ? yOf(b.plannedArousal) : null
      if (pX !== null && pY !== null) plannedNodePts.push([pX, pY])
      const mX = b.measuredArousal != null ? xOf(b.measuredValence ?? 0) : null
      const mY = b.measuredArousal != null ? yOf(b.measuredArousal) : null
      const pColor = valenceColor(b.plannedValence ?? 0, (b.plannedArousal ?? 5) / 10, isLight)
      const mColor = valenceColor(b.measuredValence ?? 0, (b.measuredArousal ?? 5) / 10, isLight)
      return {
        beat: b,
        pX,
        pY,
        mX,
        mY,
        pColor,
        mColor,
      }
    })

    const plannedPolyline =
      plannedNodePts.length >= 2
        ? plannedNodePts.map((p, idx) => `${idx === 0 ? "M" : "L"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ")
        : ""

    return {
      centerX: xOf(0),
      centerY: yOf(5),
      contourPaths,
      contourFill,
      cometSegments,
      cometHead,
      renderedBeats,
      plannedPolyline,
    }
  }, [hasContent, resolved, currentSeconds, isLight])

  const handleClockClick = useCallback(
    (e: ReactMouseEvent<SVGSVGElement>) => {
      if (resolved.duration <= 0) return
      const rect = e.currentTarget.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      const svgX = ((e.clientX - rect.left) / rect.width) * RADIAL_SIZE
      const svgY = ((e.clientY - rect.top) / rect.height) * RADIAL_SIZE
      const dx = svgX - RADIAL_CX
      const dy = svgY - RADIAL_CY
      const dist = Math.hypot(dx, dy)
      if (dist < 14) return
      const angle = (Math.atan2(dx, -dy) + Math.PI * 2) % (Math.PI * 2)
      const targetSec = (angle / (Math.PI * 2)) * resolved.duration

      if (mode === "livebench" && onSeek) {
        onSeek(targetSec)
        return
      }
      const matched = resolved.beatNodes.find(
        (b) => targetSec >= b.start - 0.1 && targetSec <= b.end + 0.1,
      )
      if (matched) {
        onSelectBeat?.(matched.number, matched.title)
      }
    },
    [resolved.duration, resolved.beatNodes, mode, onSeek, onSelectBeat],
  )

  const handleBeatAction = useCallback(
    (beat: ResolvedBeatNode, anchorEl: Element | null) => {
      onSelectBeat?.(beat.number, beat.title)
      if (mode === "livebench") {
        onSeek?.(beat.start)
        if (onOpenAnnotation) {
          onPause?.()
          onOpenAnnotation(
            {
              kind: "blueprint_beat",
              beatNumber: beat.number,
              title: beat.title,
              start: beat.start,
              end: beat.end,
              plannedArousal: beat.plannedArousal,
              plannedValence: beat.plannedValence,
              measuredArousal: beat.measuredArousal,
              measuredValence: beat.measuredValence,
              causeHint: beat.causeHint || null,
            },
            rectFromElement(anchorEl),
            { start: beat.start, end: beat.end },
          )
        }
      }
    },
    [mode, onOpenAnnotation, onPause, onSeek, onSelectBeat],
  )

  if (!hasContent || !radialGeometry || !phaseGeometry) return null

  const isWide = containerWidth >= 540
  const playheadDeg =
    resolved.duration > 0 ? clamp(currentSeconds / resolved.duration, 0, 1) * 360 : 0
  const shapeLabel = t(`workbench.timeline.blueprint.arcShapes.${resolved.arcShape.id}`, {
    defaultValue: resolved.arcShape.id,
  })
  const coolColor = coolValenceColor(isLight)
  const warmColor = valenceColor(0.92, 0.85, isLight)

  return (
    <section
      ref={containerRef}
      data-slot="director-affective-blueprint"
      data-blueprint-mode={mode}
      aria-label={t("workbench.timeline.blueprint.title")}
      className={cn(
        "flex flex-col overflow-hidden rounded-lg border border-subtle bg-card text-foreground",
        mode === "document" && "my-4 shadow-resting",
        className,
      )}
    >
      {/* Compact Header with Arc Shape Badge + Collapsible Toggle in Document Mode */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-subtle bg-inset px-3.5">
        <div className="flex min-w-0 items-center gap-2">
          {mode === "document" ? (
            <button
              type="button"
              aria-expanded={!collapsed}
              aria-label={t(
                collapsed
                  ? "workbench.timeline.blueprint.expand"
                  : "workbench.timeline.blueprint.collapse",
              )}
              onClick={() => setCollapsed((c) => !c)}
              className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-sm text-xs font-medium text-foreground transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-ring"
            >
              {collapsed ? (
                <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
              ) : (
                <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
              )}
              <span className="truncate">{t("workbench.timeline.blueprint.title")}</span>
            </button>
          ) : (
            <span className="shrink-0 text-xs font-medium text-foreground">
              {t("workbench.timeline.blueprint.title")}
            </span>
          )}

          <span
            data-slot="blueprint-arc-shape"
            className="truncate rounded-sm border border-subtle bg-card px-2 py-0.5 text-xs text-foreground"
          >
            {shapeLabel}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
          <span className="rounded-sm bg-muted px-2 py-0.5 text-xs text-muted-foreground">
            {t(
              resolved.isMeasured
                ? "workbench.timeline.blueprint.measuredBadge"
                : "workbench.timeline.blueprint.plannedBadge",
            )}
          </span>
        </div>
      </div>

      {!collapsed ? (
        <div className="flex flex-col gap-3 p-3.5">
          {/* Dual-Wing Responsive Grid */}
          <div className={cn("grid gap-3", isWide ? "grid-cols-2" : "grid-cols-1")}>
            {/* ── LEFT WING: #3 360° RADIAL POLAR FILM DNA CLOCK ── */}
            <div
              data-slot="blueprint-radial-clock"
              className="flex flex-col rounded-md border border-subtle bg-inset p-3"
            >
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-foreground">
                  {t("workbench.timeline.blueprint.radialTitle")}
                </span>
                <span className="text-xs tabular-nums text-muted-foreground">
                  {formatClockSeconds(resolved.duration)}
                </span>
              </div>

              <div className="relative mx-auto flex w-full max-w-[268px] items-center justify-center">
                <svg
                  role="img"
                  aria-label={t("workbench.timeline.blueprint.radialTitle")}
                  viewBox={`0 0 ${RADIAL_SIZE} ${RADIAL_SIZE}`}
                  preserveAspectRatio="xMidYMid meet"
                  onClick={handleClockClick}
                  className="block h-auto w-full cursor-pointer select-none"
                >
                  <g transform={`translate(${RADIAL_CX}, ${RADIAL_CY})`}>
                    {/* Concentric reference rings */}
                    {[44, 68, 92].map((r) => (
                      <circle
                        key={`ring:${r}`}
                        cx={0}
                        cy={0}
                        r={r}
                        fill="none"
                        stroke="var(--border-subtle)"
                        strokeWidth={1}
                        strokeDasharray={r === 68 ? "2 3" : undefined}
                      />
                    ))}

                    {/* Outer real MovieBarcode ring (d3-shape arc) */}
                    {radialGeometry.barcodeSlices.map((slice) => (
                      <path
                        key={slice.key}
                        d={slice.d}
                        fill={slice.fill}
                        fillOpacity={slice.opacity}
                      />
                    ))}
                    {!resolved.isMeasured ? (
                      <circle
                        cx={0}
                        cy={0}
                        r={BARCODE_OUTER_R + 1}
                        fill="none"
                        stroke="var(--border-strong)"
                        strokeWidth={1}
                        strokeDasharray="4 3"
                      />
                    ) : null}

                    {/* Inner smooth polar tension nebula (d3-shape lineRadial + curveCatmullRomClosed) */}
                    {radialGeometry.measuredSpline ? (
                      <>
                        <path
                          d={radialGeometry.measuredSpline}
                          fill={radialGeometry.nebulaFill}
                          fillOpacity={isLight ? 0.14 : 0.19}
                        />
                        {radialGeometry.measuredSegments.map((seg) => (
                          <line
                            key={seg.key}
                            x1={seg.x1}
                            y1={seg.y1}
                            x2={seg.x2}
                            y2={seg.y2}
                            stroke={seg.color}
                            strokeWidth={2.2}
                            strokeLinecap="round"
                          />
                        ))}
                      </>
                    ) : null}

                    {/* Dashed planned polar contour */}
                    {radialGeometry.plannedSpline ? (
                      <path
                        d={radialGeometry.plannedSpline}
                        fill={resolved.isMeasured ? "none" : warmColor}
                        fillOpacity={resolved.isMeasured ? 0 : 0.08}
                        stroke="var(--foreground)"
                        strokeOpacity={resolved.isMeasured ? 0.48 : 0.65}
                        strokeWidth={1.35}
                        strokeDasharray="4 3"
                      />
                    ) : null}

                    {/* Radial 0ms vacuum / breath notches */}
                    {radialGeometry.vacuumWedges.map((wedge) => (
                      <path
                        key={wedge.key}
                        d={wedge.d}
                        fill="var(--background)"
                        fillOpacity={0.78}
                        stroke="var(--border-strong)"
                        strokeWidth={0.8}
                        strokeDasharray="2 2"
                      />
                    ))}

                    {/* Act boundary ticks & 12px clickable Act numbers */}
                    {radialGeometry.actTicks.map((tick) => {
                      const isHovered = hoveredBeatNum === tick.beat.number
                      const isCurrent =
                        resolved.isMeasured &&
                        currentSeconds >= tick.beat.start &&
                        currentSeconds <= tick.beat.end
                      return (
                        <g
                          key={`tick:${tick.beat.number}`}
                          onMouseEnter={() => setHoveredBeatNum(tick.beat.number)}
                          onMouseLeave={() => setHoveredBeatNum(null)}
                          onClick={(e) => {
                            e.stopPropagation()
                            handleBeatAction(tick.beat, e.currentTarget)
                          }}
                          className="cursor-pointer"
                        >
                          <line
                            x1={tick.startX1}
                            y1={tick.startY1}
                            x2={tick.startX2}
                            y2={tick.startY2}
                            stroke="var(--foreground)"
                            strokeOpacity={isHovered || isCurrent ? 0.9 : 0.35}
                            strokeWidth={isHovered || isCurrent ? 1.6 : 1}
                          />
                          <text
                            x={tick.labelX}
                            y={tick.labelY}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fontSize={12}
                            fontWeight={isHovered || isCurrent ? 600 : 400}
                            fill={
                              isHovered || isCurrent
                                ? "var(--foreground)"
                                : "var(--muted-foreground)"
                            }
                          >
                            {String(tick.beat.number).padStart(2, "0")}
                          </text>
                        </g>
                      )
                    })}

                    {/* Live rotating playhead needle in LiveBench */}
                    {mode === "livebench" && resolved.duration > 0 ? (
                      <g transform={`rotate(${playheadDeg.toFixed(2)})`}>
                        <line
                          x1={0}
                          y1={-22}
                          x2={0}
                          y2={-(BARCODE_OUTER_R + 4)}
                          stroke="var(--foreground)"
                          strokeWidth={1.6}
                          strokeLinecap="round"
                        />
                        <circle
                          cx={0}
                          cy={-(BARCODE_OUTER_R + 4)}
                          r={2.8}
                          fill="var(--foreground)"
                        />
                      </g>
                    ) : null}

                    {/* Center hub */}
                    <circle
                      cx={0}
                      cy={0}
                      r={24}
                      fill="var(--card)"
                      stroke="var(--border-subtle)"
                      strokeWidth={1}
                    />
                    <text
                      x={0}
                      y={0}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fontSize={12}
                      fontWeight={500}
                      fill="var(--foreground)"
                    >
                      {mode === "livebench"
                        ? formatClockSeconds(currentSeconds)
                        : `${resolved.beatNodes.length}A`}
                    </text>
                  </g>
                </svg>
              </div>

              <p className="mt-1.5 text-center text-xs text-muted-foreground">
                {t(
                  resolved.isMeasured
                    ? "workbench.timeline.blueprint.radialHint"
                    : "workbench.timeline.blueprint.radialHintPlan",
                )}
              </p>
            </div>

            {/* ── RIGHT WING: #2 RUSSELL 2D VALENCE × AROUSAL PHASE SPACE ── */}
            <div
              data-slot="blueprint-phase-space"
              className="flex flex-col rounded-md border border-subtle bg-inset p-3"
            >
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-foreground">
                  {t("workbench.timeline.blueprint.phaseTitle")}
                </span>
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  {resolved.plannedBeats.length >= 2 ? (
                    <span className="inline-flex items-center gap-1">
                      <span
                        aria-hidden="true"
                        className="inline-block size-2 rounded-full border border-dashed border-foreground"
                      />
                      {t("workbench.timeline.blueprint.legendPlanned")}
                    </span>
                  ) : null}
                  {resolved.isMeasured ? (
                    <span className="inline-flex items-center gap-1">
                      <span
                        aria-hidden="true"
                        style={{ backgroundColor: warmColor }}
                        className="inline-block size-2 rounded-full"
                      />
                      {t("workbench.timeline.blueprint.legendMeasured")}
                    </span>
                  ) : null}
                </div>
              </div>

              <div className="relative mx-auto flex w-full max-w-[292px] items-center justify-center">
                <svg
                  role="img"
                  aria-label={t("workbench.timeline.blueprint.phaseTitle")}
                  viewBox={`0 0 ${PHASE_W} ${PHASE_H}`}
                  preserveAspectRatio="xMidYMid meet"
                  className="block h-auto w-full select-none"
                >
                  <defs>
                    <marker
                      id={arrowId}
                      viewBox="0 0 8 8"
                      refX="6"
                      refY="4"
                      markerWidth="5"
                      markerHeight="5"
                      orient="auto-start-reverse"
                    >
                      <path d="M0,1 L7,4 L0,7 Z" fill="var(--foreground)" fillOpacity="0.65" />
                    </marker>
                  </defs>

                  {/* Plot frame */}
                  <rect
                    x={PHASE_PAD_L}
                    y={PHASE_PAD_T}
                    width={PHASE_PLOT_W}
                    height={PHASE_PLOT_H}
                    rx={6}
                    fill="var(--card)"
                    stroke="var(--border-subtle)"
                    strokeWidth={1}
                  />

                  {/* d3-contour smooth filled topographic density clouds */}
                  {phaseGeometry.contourPaths.length > 0 ? (
                    <g
                      data-slot="phase-density-contours"
                      transform={`translate(${PHASE_PAD_L}, ${PHASE_PAD_T})`}
                    >
                      {phaseGeometry.contourPaths.map((d, idx) => (
                        <path
                          key={`ct:${idx}`}
                          d={d}
                          fill={phaseGeometry.contourFill}
                          fillOpacity={0.055 + idx * 0.028}
                        />
                      ))}
                    </g>
                  ) : null}

                  {/* Crosshair axes (Valence = 0, Arousal = 5) */}
                  <line
                    x1={phaseGeometry.centerX}
                    y1={PHASE_PAD_T}
                    x2={phaseGeometry.centerX}
                    y2={PHASE_PAD_T + PHASE_PLOT_H}
                    stroke="var(--border-subtle)"
                    strokeWidth={1}
                    strokeDasharray="3 3"
                  />
                  <line
                    x1={PHASE_PAD_L}
                    y1={phaseGeometry.centerY}
                    x2={PHASE_PAD_L + PHASE_PLOT_W}
                    y2={phaseGeometry.centerY}
                    stroke="var(--border-subtle)"
                    strokeWidth={1}
                    strokeDasharray="3 3"
                  />

                  {/* 4 Quadrant labels (12px minimum) */}
                  <text
                    x={PHASE_PAD_L + 6}
                    y={PHASE_PAD_T + 15}
                    fontSize={12}
                    fill={coolColor}
                    fillOpacity={0.82}
                  >
                    {t("workbench.timeline.blueprint.quadrantTension")}
                  </text>
                  <text
                    x={PHASE_PAD_L + PHASE_PLOT_W - 6}
                    y={PHASE_PAD_T + 15}
                    textAnchor="end"
                    fontSize={12}
                    fill={warmColor}
                    fillOpacity={0.88}
                  >
                    {t("workbench.timeline.blueprint.quadrantEuphoria")}
                  </text>
                  <text
                    x={PHASE_PAD_L + 6}
                    y={PHASE_PAD_T + PHASE_PLOT_H - 7}
                    fontSize={12}
                    fill="var(--muted-foreground)"
                    fillOpacity={0.78}
                  >
                    {t("workbench.timeline.blueprint.quadrantMelancholy")}
                  </text>
                  <text
                    x={PHASE_PAD_L + PHASE_PLOT_W - 6}
                    y={PHASE_PAD_T + PHASE_PLOT_H - 7}
                    textAnchor="end"
                    fontSize={12}
                    fill="var(--muted-foreground)"
                    fillOpacity={0.78}
                  >
                    {t("workbench.timeline.blueprint.quadrantSerenity")}
                  </text>

                  {/* Axis end labels (12px minimum) */}
                  <text
                    x={PHASE_PAD_L}
                    y={PHASE_H - 6}
                    fontSize={12}
                    fill={coolColor}
                  >
                    {t("workbench.timeline.blueprint.axisValenceCool")}
                  </text>
                  <text
                    x={PHASE_PAD_L + PHASE_PLOT_W}
                    y={PHASE_H - 6}
                    textAnchor="end"
                    fontSize={12}
                    fill={warmColor}
                  >
                    {t("workbench.timeline.blueprint.axisValenceWarm")}
                  </text>
                  <text
                    x={PHASE_PAD_L - 6}
                    y={PHASE_PAD_T + 8}
                    textAnchor="end"
                    fontSize={12}
                    fill="var(--muted-foreground)"
                  >
                    10
                  </text>
                  <text
                    x={PHASE_PAD_L - 6}
                    y={PHASE_PAD_T + PHASE_PLOT_H}
                    textAnchor="end"
                    fontSize={12}
                    fill="var(--muted-foreground)"
                  >
                    0
                  </text>

                  {/* Bipolar comet trajectory (measured samples) */}
                  {phaseGeometry.cometSegments.map((seg) => (
                    <line
                      key={seg.key}
                      x1={seg.x1}
                      y1={seg.y1}
                      x2={seg.x2}
                      y2={seg.y2}
                      stroke={seg.color}
                      strokeOpacity={seg.opacity}
                      strokeWidth={2}
                      strokeLinecap="round"
                    />
                  ))}

                  {/* Dashed planned Act trajectory */}
                  {phaseGeometry.plannedPolyline ? (
                    <path
                      d={phaseGeometry.plannedPolyline}
                      fill="none"
                      stroke="var(--foreground)"
                      strokeOpacity={0.34}
                      strokeWidth={1.25}
                      strokeDasharray="4 3"
                    />
                  ) : null}

                  {/* Planned (hollow dashed) -> Measured (solid) Act nodes + Deviation Vectors */}
                  {phaseGeometry.renderedBeats.map((node) => {
                    const isHovered = hoveredBeatNum === node.beat.number
                    const hasPlanned = node.pX !== null && node.pY !== null
                    const hasMeasured = node.mX !== null && node.mY !== null
                    const labelX = hasMeasured ? node.mX! : hasPlanned ? node.pX! : PHASE_PAD_L
                    const labelY = hasMeasured ? node.mY! : hasPlanned ? node.pY! : PHASE_PAD_T
                    const labelRight = labelX < PHASE_PAD_L + PHASE_PLOT_W - 24

                    return (
                      <g
                        key={`phase-act:${node.beat.number}`}
                        data-slot="blueprint-phase-node"
                        data-beat={node.beat.number}
                        onMouseEnter={() => setHoveredBeatNum(node.beat.number)}
                        onMouseLeave={() => setHoveredBeatNum(null)}
                        onClick={(e) => {
                          e.stopPropagation()
                          handleBeatAction(node.beat, e.currentTarget)
                        }}
                        className="cursor-pointer"
                      >
                        <title>
                          {`Act ${String(node.beat.number).padStart(2, "0")}${node.beat.title ? ` · ${node.beat.title}` : ""}${node.beat.causeHint ? ` (${node.beat.causeHint})` : ""}`}
                        </title>

                        {/* Deviation Vector Arrow (Planned -> Measured) */}
                        {hasPlanned && hasMeasured && node.beat.hasDeviation ? (
                          <line
                            data-slot="blueprint-deviation-vector"
                            x1={node.pX!}
                            y1={node.pY!}
                            x2={node.mX!}
                            y2={node.mY!}
                            stroke="var(--foreground)"
                            strokeOpacity={isHovered ? 0.92 : 0.62}
                            strokeWidth={isHovered ? 1.8 : 1.3}
                            strokeDasharray="3 2"
                            markerEnd={`url(#${arrowId})`}
                          />
                        ) : null}

                        {/* Planned hollow dashed node */}
                        {hasPlanned ? (
                          <circle
                            cx={node.pX!}
                            cy={node.pY!}
                            r={isHovered ? 6.5 : 5.5}
                            fill="var(--card)"
                            stroke={node.pColor}
                            strokeWidth={1.6}
                            strokeDasharray="2.5 2"
                          />
                        ) : null}

                        {/* Measured solid node */}
                        {hasMeasured ? (
                          <circle
                            cx={node.mX!}
                            cy={node.mY!}
                            r={isHovered ? 7 : 5.8}
                            fill={node.mColor}
                            stroke="var(--background)"
                            strokeWidth={1.5}
                          />
                        ) : null}

                        {/* 12px Act number */}
                        {hasPlanned || hasMeasured ? (
                          <text
                            x={labelX + (labelRight ? 9 : -9)}
                            y={labelY + 4}
                            textAnchor={labelRight ? "start" : "end"}
                            fontSize={12}
                            fontWeight={isHovered ? 600 : 500}
                            fill="var(--foreground)"
                          >
                            {String(node.beat.number).padStart(2, "0")}
                          </text>
                        ) : null}
                      </g>
                    )
                  })}

                  {/* Live playhead comet head in LiveBench */}
                  {mode === "livebench" && phaseGeometry.cometHead ? (
                    <circle
                      cx={phaseGeometry.cometHead.x}
                      cy={phaseGeometry.cometHead.y}
                      r={4.5}
                      fill="var(--foreground)"
                      stroke="var(--background)"
                      strokeWidth={1.6}
                    />
                  ) : null}
                </svg>
              </div>

              <p className="mt-1.5 text-center text-xs text-muted-foreground">
                {t(
                  resolved.isMeasured
                    ? "workbench.timeline.blueprint.phaseHint"
                    : "workbench.timeline.blueprint.phaseHintPlan",
                )}
              </p>
            </div>
          </div>

          {/* Actionable RAM-4 Diagnostics / Deviation Vector Rows */}
          {resolved.diagnostics.length > 0 ? (
            <div data-slot="blueprint-diagnostics" className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted-foreground">
                  {t("workbench.timeline.blueprint.diagnosticsTitle")}
                </span>
              </div>
              <div className="flex flex-col gap-1">
                {resolved.diagnostics.slice(0, 4).map((diag) => {
                  const kindLabel = t(
                    `workbench.timeline.blueprint.diagnosticKinds.${diag.kind}`,
                    {
                      defaultValue: t("workbench.timeline.blueprint.diagnosticKinds.generic"),
                    },
                  )
                  const spanText = formatTimeRange(diag.start, diag.end)
                  const actPrefix =
                    diag.beatNumber != null
                      ? `Act ${String(diag.beatNumber).padStart(2, "0")}`
                      : null

                  return (
                    <button
                      key={diag.id}
                      type="button"
                      data-slot="blueprint-diagnostic-row"
                      onClick={(e) => {
                        onSeek?.(diag.start)
                        if (diag.beatNumber != null) {
                          onSelectBeat?.(diag.beatNumber, kindLabel)
                        }
                        if (mode === "livebench" && onOpenAnnotation) {
                          onPause?.()
                          onOpenAnnotation(
                            {
                              kind: "affective_diagnostic",
                              diagnostic: diag,
                              displayLabel: actPrefix ? `${actPrefix} · ${kindLabel}` : kindLabel,
                            },
                            rectFromElement(e.currentTarget),
                            { start: diag.start, end: diag.end },
                          )
                        }
                      }}
                      className="group flex w-full cursor-pointer items-start justify-between gap-2 rounded-md border border-subtle bg-inset px-2.5 py-2 text-left text-xs transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-2">
                        <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-foreground">{kindLabel}</span>
                            {actPrefix ? (
                              <span className="rounded-xs bg-card px-1.5 py-0.5 text-xs text-muted-foreground">
                                {actPrefix}
                              </span>
                            ) : null}
                            <span className="tabular-nums text-muted-foreground">{spanText}</span>
                          </div>
                          {diag.causeHint ? (
                            <p className="mt-0.5 text-xs text-muted-foreground">
                              {diag.causeHint}
                            </p>
                          ) : null}
                        </div>
                      </div>
                      {mode === "livebench" && onOpenAnnotation ? (
                        <MessageSquarePlus className="mt-0.5 size-3.5 shrink-0 text-muted-foreground opacity-60 transition-opacity group-hover:text-foreground group-hover:opacity-100" />
                      ) : null}
                    </button>
                  )
                })}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
