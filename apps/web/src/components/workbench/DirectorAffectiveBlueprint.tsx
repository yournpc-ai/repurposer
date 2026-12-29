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
import { createPortal } from "react-dom"
import { useTranslation } from "react-i18next"

import { ChevronDown, ChevronRight, Info, MessageSquarePlus, TriangleAlert } from "@/components/ui/icons"
import { Tooltip } from "@/components/ui/tooltip-clean"
import {
  CINEMA_BIPOLAR_PALETTE,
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

function localizeCauseHint(hint: string, isZh: boolean): string {
  if (!isZh || !hint) return hint
  const underM = hint.match(
    /^Planned ([\d.]+) vs measured ([\d.]+): (.+?)\. Add closer camera\/subject motion or stronger stem lift\.$/,
  )
  if (underM) {
    const [, plan, meas, rawReason] = underM
    const reasonZh = rawReason
      .replace(/low visual motion \((\d+)%\)/g, "画面动量偏低（$1%）")
      .replace(/flat story\/cut drive \((\d+)%\)/g, "叙事与切点推进偏缓（$1%）")
      .replace(/restrained motion \((\d+)%\) and audio push/g, "画面动量（$1%）与音频推力偏克制")
      .replace(/\s*\+\s*/g, "，且")
    return `规划 ${plan} / 整幕实测均值 ${meas}：${reasonZh}。建议加强镜头推近、主体动作或配乐分轨推高。`
  }
  const overM = hint.match(
    /^Planned quiet ([\d.]+) vs measured ([\d.]+) \(motion (\d+)%, story drive (\d+)%\):/,
  )
  if (overM) {
    const [, plan, meas, mPct, sPct] = overM
    return `规划静拍 ${plan} / 整幕实测 ${meas}（动效 ${mPct}%、故事推进 ${sPct}%）：建议放缓节奏或压低鼓组。`
  }
  const valM = hint.match(
    /^Planned ([\w/]+) \(([+-][\d.]+)\) vs measured ([\w/]+) \(([+-][\d.]+): visual ([+-][\d.]+), music ([+-][\d.]+)\)\.$/,
  )
  if (valM) {
    const [, pTone, pVal, mTone, mVal, vis, aud] = valM
    const toneMap: Record<string, string> = {
      "warm/bright": "偏暖明朗",
      "cool/tense": "冷峻紧张",
      warm: "偏暖",
      "cool/dark": "偏冷暗",
      neutral: "中性",
    }
    return `规划${toneMap[pTone] ?? pTone}（${pVal}），实测${toneMap[mTone] ?? mTone}（${mVal}：画面 ${vis}，配乐 ${aud}）。`
  }
  const cogM = hint.match(/^Cognitive load hit (\d+)% \(motion (\d+)%/)
  if (cogM) {
    return `呼吸/收口幕认知负荷达 ${cogM[1]}%（动效 ${cogM[2]}% 且语速/图层较密），建议精简画布文字或留白。`
  }
  return hint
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
  causalShift: string | null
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
const PHASE_H = 280
const PHASE_PAD_L = 26
const PHASE_PAD_R = 14
const PHASE_PAD_T = 26
const PHASE_PAD_B = 26
const PHASE_PLOT_W = PHASE_W - PHASE_PAD_L - PHASE_PAD_R
const PHASE_PLOT_H = PHASE_H - PHASE_PAD_T - PHASE_PAD_B

const SSM_BINS = 24
const SSM_X = 28
const SSM_Y = 26
const SSM_SIZE = 228
const SSM_CELL = SSM_SIZE / SSM_BINS

/** High-contrast cinema thermal colormap anchored to canonical `--cinema-cool` & `--aui-warning`. */
function ssmThermalColor(u: number, isLight: boolean): string {
  const t = clamp(u, 0, 1)
  const pal = isLight ? CINEMA_BIPOLAR_PALETTE.light : CINEMA_BIPOLAR_PALETTE.dark
  const stops: Array<[number, number, number, number]> = isLight
    ? [
        [0.0, 244, 246, 248],
        [0.32, 184, 208, 220],
        [0.62, pal.cool[0], pal.cool[1], pal.cool[2]],
        [0.84, pal.warm[0], pal.warm[1], pal.warm[2]],
        [1.0, pal.peak[0], pal.peak[1], pal.peak[2]],
      ]
    : [
        [0.0, 10, 13, 18],
        [0.28, 26, 52, 68],
        [0.56, pal.cool[0], pal.cool[1], pal.cool[2]],
        [0.82, pal.warm[0], pal.warm[1], pal.warm[2]],
        [1.0, 255, 242, 208],
      ]
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i]
    const b = stops[i + 1]
    if (t <= b[0] || i === stops.length - 2) {
      const f = clamp((t - a[0]) / Math.max(1e-5, b[0] - a[0]), 0, 1)
      const r = Math.round(a[1] + (b[1] - a[1]) * f)
      const g = Math.round(a[2] + (b[2] - a[2]) * f)
      const bl = Math.round(a[3] + (b[3] - a[3]) * f)
      return `rgb(${r}, ${g}, ${bl})`
    }
  }
  return pal.peakHex
}

function buildCatmullRomPath(pts: readonly Point2D[]): string {
  if (pts.length < 2) return ""
  let d = `M ${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)]
    const p1 = pts[i]
    const p2 = pts[i + 1]
    const p3 = pts[Math.min(pts.length - 1, i + 2)]
    const cp1x = p1[0] + (p2[0] - p0[0]) / 6
    const cp1y = p1[1] + (p2[1] - p0[1]) / 6
    const cp2x = p2[0] - (p3[0] - p1[0]) / 6
    const cp2y = p2[1] - (p3[1] - p1[1]) / 6
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`
  }
  return d
}

function cleanActHeading(beatNumber: number, title: string): string {
  const prefix = `Act ${String(beatNumber).padStart(2, "0")}`
  const trimmed = title.trim()
  if (!trimmed) return prefix
  const stripped = trimmed.replace(/^Act\s*0?\d+\s*[·:\-—]\s*/i, "").trim()
  return stripped ? `${prefix} · ${stripped}` : prefix
}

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
  const { t, i18n } = useTranslation()
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? "").toLowerCase().startsWith("zh")
  const isLight = useIsLightTheme()
  const arrowId = useId()
  const phaseClipId = useId()
  const phaseCoolMistId = useId()
  const phaseWarmMistId = useId()
  const phaseCometGradId = useId()
  const containerRef = useRef<HTMLDivElement>(null)
  const [containerWidth, setContainerWidth] = useState(560)
  const [collapsed, setCollapsed] = useState(false)
  const [hoveredBeatNum, setHoveredBeatNum] = useState<number | null>(null)
  const [hoveredPhasePos, setHoveredPhasePos] = useState<{ x: number; y: number } | null>(null)
  const [hoveredSsmCell, setHoveredSsmCell] = useState<{
    i: number
    j: number
    sim: number
    x: number
    y: number
  } | null>(null)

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
          causalShift: typeof b.causal_shift === "string" && b.causal_shift.trim() ? b.causal_shift.trim() : null,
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
            motionNorm: clamp(resampledMotion[idx] ?? 0.35, 0, 1),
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
      causalShift: string | null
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
            causalShift: b.causalShift,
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
              causalShift: b.causalShift,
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
                causalShift: null,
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
        const midT = (b.start + b.end) * 0.5
        const nearestToMid = measuredSamples.reduce((best, s) =>
          Math.abs(s.t - midT) < Math.abs(best.t - midT) ? s : best,
        )
        const pool = inside.length > 0 ? inside : [nearestToMid]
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

    // Smooth Catmull-Rom glowing spline for measured trajectory (clean cinema curve instead of jagged segments)
    const cometSplinePts: Point2D[] =
      resolved.isMeasured && resolved.measuredSamples.length >= 2
        ? resolved.measuredSamples.map((s) => [xOf(s.valence), yOf(s.arousal * 10)])
        : []
    const cometSplinePath =
      cometSplinePts.length >= 2 ? buildCatmullRomPath(cometSplinePts) : ""
    const cometSegments: Array<{
      key: string
      x1: number
      y1: number
      x2: number
      y2: number
      color: string
      opacity: number
    }> = []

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
        labelX: 0,
        labelY: 0,
        anchorX: mX ?? pX ?? PHASE_PAD_L,
        anchorY: mY ?? pY ?? PHASE_PAD_T,
      }
    })

    // Deterministic label-collision repulsion: keep every Act label (01..06) clear of BOTH other labels
    // AND every solid Act circle so clustered dots fan out cleanly into a readable halo.
    const minLX = PHASE_PAD_L + 14
    const maxLX = PHASE_PAD_L + PHASE_PLOT_W - 14
    const minLY = PHASE_PAD_T + 14
    const maxLY = PHASE_PAD_T + PHASE_PLOT_H - 12
    const cxCluster =
      renderedBeats.reduce((sum, n) => sum + n.anchorX, 0) / Math.max(1, renderedBeats.length)
    const cyCluster =
      renderedBeats.reduce((sum, n) => sum + n.anchorY, 0) / Math.max(1, renderedBeats.length)
    for (let i = 0; i < renderedBeats.length; i++) {
      const n = renderedBeats[i]
      const angle = (i / Math.max(1, renderedBeats.length)) * Math.PI * 2 - Math.PI / 2
      n.labelX = clamp(n.anchorX + Math.cos(angle) * 20, minLX, maxLX)
      n.labelY = clamp(n.anchorY + Math.sin(angle) * 18, minLY, maxLY)
    }
    for (let iter = 0; iter < 28; iter++) {
      // 1) Repel labels from each other
      for (let i = 0; i < renderedBeats.length; i++) {
        for (let j = i + 1; j < renderedBeats.length; j++) {
          const a = renderedBeats[i]
          const b = renderedBeats[j]
          const dx = b.labelX - a.labelX
          const dy = b.labelY - a.labelY
          if (Math.abs(dx) < 22 && Math.abs(dy) < 15) {
            const dist = Math.hypot(dx, dy)
            const ux = dist > 0.01 ? dx / dist : Math.cos((i + j) * 1.1)
            const uy = dist > 0.01 ? dy / dist : Math.sin((i + j) * 1.1)
            a.labelX = clamp(a.labelX - ux * 3.6, minLX, maxLX)
            a.labelY = clamp(a.labelY - uy * 3.2, minLY, maxLY)
            b.labelX = clamp(b.labelX + ux * 3.6, minLX, maxLX)
            b.labelY = clamp(b.labelY + uy * 3.2, minLY, maxLY)
          }
        }
      }
      // 2) Repel every label away from EVERY solid circle so no number sits on top of a dot
      for (let i = 0; i < renderedBeats.length; i++) {
        const n = renderedBeats[i]
        for (const other of renderedBeats) {
          const dx = n.labelX - other.anchorX
          const dy = n.labelY - other.anchorY
          const dist = Math.hypot(dx, dy)
          const minClear = 18
          if (dist < minClear) {
            const fallbackAngle = (i / Math.max(1, renderedBeats.length)) * Math.PI * 2 - Math.PI / 2
            const outDx = n.anchorX - cxCluster
            const outDy = n.anchorY - cyCluster
            const outLen = Math.hypot(outDx, outDy)
            const ux = dist > 0.5 ? dx / dist : (outLen > 0.5 ? outDx / outLen : Math.cos(fallbackAngle))
            const uy = dist > 0.5 ? dy / dist : (outLen > 0.5 ? outDy / outLen : Math.sin(fallbackAngle))
            const push = (minClear - dist) * 0.55 + 1.5
            n.labelX = clamp(n.labelX + ux * push, minLX, maxLX)
            n.labelY = clamp(n.labelY + uy * push, minLY, maxLY)
          }
        }
        // Gentle pull back toward own dot so leaders stay short
        n.labelX = clamp(n.labelX + (n.anchorX - n.labelX) * 0.04, minLX, maxLX)
        n.labelY = clamp(n.labelY + (n.anchorY - n.labelY) * 0.04, minLY, maxLY)
      }
    }

    const plannedPolyline =
      plannedNodePts.length >= 2
        ? plannedNodePts.map((p, idx) => `${idx === 0 ? "M" : "L"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ")
        : ""

    return {
      centerX: xOf(0),
      centerY: yOf(5),
      contourPaths,
      contourFill,
      cometSplinePath,
      cometSegments,
      cometHead,
      renderedBeats,
      plannedPolyline,
    }
  }, [hasContent, resolved, currentSeconds, isLight])

  // Compute Left Wing (LiveBench): 24x24 Gaussian RBF Self-Similarity Structure Matrix + Film Color Barcode
  const ssmGeometry = useMemo(() => {
    if (!hasContent || !resolved.isMeasured || resolved.measuredSamples.length < 4 || resolved.duration <= 0) {
      return null
    }
    const samples = resolved.measuredSamples
    const n = samples.length
    const sampleAtFrac = (frac: number) => {
      const pos = clamp(frac, 0, 1) * (n - 1)
      const i0 = Math.floor(pos)
      const i1 = Math.min(n - 1, i0 + 1)
      const f = pos - i0
      const a = samples[i0]
      const b = samples[i1]
      return {
        vec: [
          a.arousal + (b.arousal - a.arousal) * f,
          ((a.valence + (b.valence - a.valence) * f) + 1) / 2,
          a.cognitiveLoad + (b.cognitiveLoad - a.cognitiveLoad) * f,
          a.motionNorm + (b.motionNorm - a.motionNorm) * f,
        ],
        barcodeHex: (f < 0.5 ? a.barcodeHex : b.barcodeHex) || "#262626",
      }
    }

    const bins = Array.from({ length: SSM_BINS }, (_, i) => sampleAtFrac((i + 0.5) / SSM_BINS))
    const sigma2 = 2 * 0.35 * 0.35
    const rawCells: Array<{ i: number; j: number; sim: number; isBookend: boolean }> = []
    const offDiagSims: number[] = []
    for (let i = 0; i < SSM_BINS; i++) {
      for (let j = 0; j < SSM_BINS; j++) {
        let d2 = 0
        for (let k = 0; k < 4; k++) {
          const diff = bins[i].vec[k] - bins[j].vec[k]
          d2 += diff * diff
        }
        const sim = Math.exp(-d2 / sigma2)
        const isBookend = (i <= 4 && j >= 19) || (j <= 4 && i >= 19)
        rawCells.push({ i, j, sim, isBookend })
        if (i !== j) offDiagSims.push(sim)
      }
    }
    // Auto-contrast stretch (p12 -> p98) + steep signal-to-noise gamma so low-affinity noise sinks into obsidian
    offDiagSims.sort((a, b) => a - b)
    const pLo = offDiagSims[Math.floor(offDiagSims.length * 0.12)] ?? 0.42
    const pHi = offDiagSims[Math.min(offDiagSims.length - 1, Math.floor(offDiagSims.length * 0.98))] ?? 0.98
    const span = Math.max(0.08, pHi - pLo)
    const cells = rawCells.map((c) => {
      const linear = clamp((c.sim - pLo) / span, 0, 1)
      const norm = c.i === c.j ? 1 : Math.pow(linear, 1.65)
      return {
        ...c,
        color: ssmThermalColor(norm, isLight),
      }
    })

    const ssmMeta = timeline?.affectiveModel.ssmSummary
    const turnBins = (ssmMeta?.physical_turns_s ?? [])
      .map((t) => clamp(Math.floor((t / resolved.duration) * SSM_BINS), 0, SSM_BINS - 1))
      .filter((v, idx, arr) => arr.indexOf(v) === idx)
    const stagnantBoxes = (ssmMeta?.stagnant_block_windows ?? []).map((w) => {
      const b0 = clamp((w.start_s / resolved.duration) * SSM_BINS, 0, SSM_BINS)
      const b1 = clamp((w.end_s / resolved.duration) * SSM_BINS, b0, SSM_BINS)
      return { b0, b1 }
    })

    const activeBeat =
      resolved.beatNodes.find((b) => currentSeconds >= b.start && currentSeconds <= b.end) ?? null
    const activeBeatBox = activeBeat
      ? {
          b0: clamp((activeBeat.start / resolved.duration) * SSM_BINS, 0, SSM_BINS),
          b1: clamp((activeBeat.end / resolved.duration) * SSM_BINS, 0, SSM_BINS),
        }
      : null

    return {
      barcodes: bins.map((b) => b.barcodeHex),
      cells,
      turnBins,
      stagnantBoxes,
      activeBeatBox,
      bookendEcho: Boolean(ssmMeta?.bookend_echo),
      bookendSimilarity: typeof ssmMeta?.bookend_similarity === "number" ? ssmMeta.bookend_similarity : 0,
    }
  }, [hasContent, resolved, timeline, currentSeconds, isLight])

  const shapeLabel = t(`workbench.timeline.blueprint.arcShapes.${resolved.arcShape.id}`, {
    defaultValue: resolved.arcShape.id,
  })
  const coolColor = coolValenceColor(isLight)
  const warmColor = valenceColor(0.92, 0.85, isLight)

  const centerScoreText = useMemo(() => {
    if (resolved.isMeasured && resolved.measuredSamples.length > 0) {
      let nearest = resolved.measuredSamples[0]
      let bestDist = Infinity
      for (const s of resolved.measuredSamples) {
        const d = Math.abs(s.t - currentSeconds)
        if (d < bestDist) {
          bestDist = d
          nearest = s
        }
      }
      const score = Math.round(clamp(nearest.arousal * 10, 0.2, 10) * 10) / 10
      return `${score.toFixed(1)}/10`
    }
    const plannedScores = resolved.plannedBeats
      .map((b) => b.arousal)
      .filter((v): v is number => typeof v === "number" && Number.isFinite(v))
    if (plannedScores.length > 0) {
      const avg = plannedScores.reduce((sum, v) => sum + v, 0) / plannedScores.length
      return `${avg.toFixed(1)}/10`
    }
    return `${resolved.beatNodes.length}A`
  }, [resolved, currentSeconds])

  const useMatrixLeft = mode === "livebench" && Boolean(ssmGeometry)

  const leftTooltipContent = useMemo(() => {
    if (useMatrixLeft) {
      return (
        <div className="max-w-[260px] space-y-1.5 text-left leading-relaxed">
          <div className="font-medium">
            {shapeLabel}
            {ssmGeometry?.bookendEcho
              ? ` · ${t("workbench.timeline.blueprint.bookendEcho")} ${Math.round((ssmGeometry.bookendSimilarity || 0) * 100)}%`
              : ""}
          </div>
          <div className="opacity-85">{t("workbench.timeline.blueprint.matrixHint")}</div>
          <div className="opacity-80">{t("workbench.timeline.blueprint.matrixGuideBlocks")}</div>
          <div className="opacity-80">{t("workbench.timeline.blueprint.matrixGuideMarks")}</div>
        </div>
      )
    }
    const metaBits = [
      shapeLabel,
      timeline?.affectiveModel.ssmSummary?.bookend_echo
        ? t("workbench.timeline.blueprint.bookendEcho")
        : null,
      t(
        resolved.isMeasured
          ? "workbench.timeline.blueprint.measuredBadge"
          : "workbench.timeline.blueprint.plannedBadge",
      ),
    ].filter(Boolean)
    const hint = t(
      resolved.isMeasured
        ? "workbench.timeline.blueprint.radialHint"
        : "workbench.timeline.blueprint.radialHintPlan",
    )
    return `${metaBits.join(" · ")} — ${hint}`
  }, [useMatrixLeft, shapeLabel, ssmGeometry, timeline, resolved.isMeasured, t])

  const phaseTooltipContent = useMemo(() => {
    return (
      <div className="max-w-[260px] space-y-1.5 text-left leading-relaxed">
        <div className="opacity-90">
          {t(
            resolved.isMeasured
              ? "workbench.timeline.blueprint.phaseHint"
              : "workbench.timeline.blueprint.phaseHintPlan",
          )}
        </div>
        {resolved.isMeasured ? (
          <div className="opacity-80">{t("workbench.timeline.blueprint.phaseGuideGap")}</div>
        ) : null}
      </div>
    )
  }, [resolved.isMeasured, t])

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
              causalShift: beat.causalShift,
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

  const isWide = containerWidth >= 420
  const hoveredPhaseNode =
    hoveredBeatNum != null
      ? phaseGeometry.renderedBeats.find((n) => n.beat.number === hoveredBeatNum) ?? null
      : null

  const phaseSummaryText = (() => {
    if (hoveredPhaseNode) {
      const tag = `Act ${String(hoveredPhaseNode.beat.number).padStart(2, "0")}`
      const pA = hoveredPhaseNode.beat.plannedArousal
      const mA = hoveredPhaseNode.beat.measuredArousal
      if (pA != null && mA != null) return `${tag} · ${pA.toFixed(1)} → ${mA.toFixed(1)}`
      if (mA != null) return `${tag} · ${mA.toFixed(1)}/10`
      if (pA != null) return `${tag} · ${pA.toFixed(1)}/10`
      return tag
    }
    if (resolved.isMeasured && resolved.measuredSamples.length > 0) {
      const n = resolved.measuredSamples.length
      const avgArousal =
        (resolved.measuredSamples.reduce((acc, s) => acc + s.arousal, 0) / n) * 10
      const avgValence =
        resolved.measuredSamples.reduce((acc, s) => acc + s.valence, 0) / n
      const quadKey =
        avgArousal >= 5
          ? avgValence >= 0
            ? "quadrantEuphoria"
            : "quadrantTension"
          : avgValence >= 0
            ? "quadrantSerenity"
            : "quadrantMelancholy"
      const quadLabel = t(`workbench.timeline.blueprint.${quadKey}`)
      return isZh
        ? `偏${quadLabel} · ${avgArousal.toFixed(1)}/10`
        : `${quadLabel} · ${avgArousal.toFixed(1)}/10`
    }
    return shapeLabel
  })()

  // Pre-production Director's Script Document: ultra-slim pure-Plan horizontal Story Arc Ribbon
  // (zero radial clock, zero empty barcode ring, zero post-render "under-target" diagnostics).
  if (mode === "document") {
    const docW = 600
    const docH = 74
    const padX = 28
    const padTop = 14
    const padBot = 20
    const plotW = docW - padX * 2
    const plotH = docH - padTop - padBot
    const dur = Math.max(1, resolved.duration)
    const nodes = resolved.beatNodes.map((beat, idx) => {
      const mid = (beat.start + beat.end) / 2
      const x =
        resolved.duration > 0
          ? padX + clamp(mid / dur, 0, 1) * plotW
          : padX + (resolved.beatNodes.length > 1 ? idx / (resolved.beatNodes.length - 1) : 0.5) * plotW
      const arousal = beat.plannedArousal ?? 5
      const y = padTop + (1 - clamp(arousal / 10, 0.05, 0.98)) * plotH
      const color = valenceColor(beat.plannedValence ?? 0, arousal / 10, isLight)
      return { beat, x, y, arousal, color }
    })
    const pts: Point2D[] = nodes.map((n) => [n.x, n.y])
    const linePath = pts.length >= 2 ? buildCatmullRomPath(pts) : ""
    const areaPath =
      linePath && pts.length >= 2
        ? `${linePath} L ${pts[pts.length - 1][0].toFixed(1)} ${(docH - padBot).toFixed(1)} L ${pts[0][0].toFixed(1)} ${(docH - padBot).toFixed(1)} Z`
        : ""
    const hoveredDocNode =
      hoveredBeatNum != null ? nodes.find((n) => n.beat.number === hoveredBeatNum) ?? null : null

    return (
      <section
        ref={containerRef}
        data-slot="director-affective-blueprint"
        data-blueprint-mode="document"
        aria-label={t("workbench.timeline.blueprint.title")}
        className={cn(
          "my-4 overflow-visible rounded-lg border border-subtle bg-card text-foreground",
          className,
        )}
      >
        <div className="flex h-9 shrink-0 items-center justify-between gap-2 rounded-t-lg border-b border-subtle bg-inset px-3.5">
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
            <span className="rounded-sm border border-subtle bg-card px-1.5 py-0.5 text-[11px] font-normal text-muted-foreground">
              {shapeLabel}
            </span>
          </button>
          <span className="wb-meta-num shrink-0 text-[11px] text-muted-foreground opacity-75">
            {nodes.length} {isZh ? "幕" : "Acts"}
            {resolved.duration > 0 ? ` · ${formatClockSeconds(resolved.duration)}` : ""}
          </span>
        </div>

        {!collapsed ? (
          <div className="relative px-3 pt-2 pb-1.5">
            <svg
              viewBox={`0 0 ${docW} ${docH}`}
              className="block h-[74px] w-full overflow-visible select-none"
              role="img"
              aria-label={t("workbench.timeline.blueprint.title")}
            >
              <defs>
                <linearGradient id={`${phaseCometGradId}-doc-stroke`} x1="0%" y1="0%" x2="100%" y2="0%">
                  {nodes.map((n, i) => (
                    <stop
                      key={n.beat.number}
                      offset={`${nodes.length > 1 ? Math.round((i / (nodes.length - 1)) * 100) : 50}%`}
                      stopColor={n.color}
                    />
                  ))}
                </linearGradient>
                <linearGradient id={`${phaseCometGradId}-doc-fill`} x1="0%" y1="0%" x2="0%" y2="100%">
                  <stop offset="0%" stopColor={warmColor} stopOpacity={isLight ? 0.14 : 0.18} />
                  <stop offset="100%" stopColor={coolColor} stopOpacity="0" />
                </linearGradient>
              </defs>

              {/* Subtle 5/10 midline & baseline */}
              <line
                x1={padX}
                y1={padTop + plotH * 0.5}
                x2={docW - padX}
                y2={padTop + plotH * 0.5}
                stroke="currentColor"
                strokeOpacity={isLight ? 0.1 : 0.12}
                strokeWidth="0.75"
                strokeDasharray="2 3"
              />
              <line
                x1={padX}
                y1={docH - padBot}
                x2={docW - padX}
                y2={docH - padBot}
                stroke="currentColor"
                strokeOpacity={isLight ? 0.1 : 0.12}
                strokeWidth="0.75"
              />

              {/* Planned breath/pause ticks */}
              {nodes.map((n) =>
                n.beat.breathS && n.beat.breathS >= 0.25 ? (
                  <g key={`breath-${n.beat.number}`} pointerEvents="none">
                    <line
                      x1={n.x}
                      y1={padTop}
                      x2={n.x}
                      y2={docH - padBot}
                      stroke={warmColor}
                      strokeOpacity={0.35}
                      strokeWidth="1"
                      strokeDasharray="2 2"
                    />
                  </g>
                ) : null,
              )}

              {areaPath ? (
                <path d={areaPath} fill={`url(#${phaseCometGradId}-doc-fill)`} pointerEvents="none" />
              ) : null}
              {linePath ? (
                <path
                  d={linePath}
                  fill="none"
                  stroke={`url(#${phaseCometGradId}-doc-stroke)`}
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  pointerEvents="none"
                />
              ) : null}

              {nodes.map((n) => {
                const isHovered = hoveredBeatNum === n.beat.number
                return (
                  <g
                    key={`doc-node-${n.beat.number}`}
                    className="cursor-pointer"
                    onMouseEnter={() => setHoveredBeatNum(n.beat.number)}
                    onMouseLeave={() =>
                      setHoveredBeatNum((prev) => (prev === n.beat.number ? null : prev))
                    }
                    onClick={() => onSelectBeat?.(n.beat.number, n.beat.title)}
                  >
                    <circle cx={n.x} cy={n.y} r="13" fill="transparent" />
                    <circle
                      cx={n.x}
                      cy={n.y}
                      r={isHovered ? 5.5 : 4.2}
                      fill={n.color}
                      stroke="var(--card)"
                      strokeWidth="1.5"
                    />
                    <text
                      x={n.x}
                      y={docH - 5}
                      textAnchor="middle"
                      fill="currentColor"
                      opacity={isHovered ? 0.95 : 0.55}
                      fontSize="10"
                      fontWeight={isHovered ? 600 : 500}
                      className="font-mono tabular-nums"
                    >
                      {String(n.beat.number).padStart(2, "0")}
                    </text>
                  </g>
                )
              })}
            </svg>

            {/* Untruncated AffectUI Dark Floating Tooltip on Act Node Hover */}
            {hoveredDocNode ? (
              <div
                role="tooltip"
                style={{
                  left: `${clamp((hoveredDocNode.x / docW) * 100, 14, 86)}%`,
                  top: `${Math.max(4, hoveredDocNode.y - 6)}px`,
                }}
                className="pointer-events-none absolute z-30 w-max max-w-[280px] -translate-x-1/2 -translate-y-full rounded-md border border-white/15 bg-[#141518] px-2.5 py-2 text-left text-xs leading-snug text-[#f4f4f5] shadow-lg"
              >
                <div className="flex items-center justify-between gap-2 font-medium">
                  <span>{cleanActHeading(hoveredDocNode.beat.number, hoveredDocNode.beat.title)}</span>
                  <span className="shrink-0 font-mono text-[11px] opacity-75">
                    {hoveredDocNode.arousal.toFixed(0)}/10
                  </span>
                </div>
                {hoveredDocNode.beat.end > hoveredDocNode.beat.start ? (
                  <div className="mt-0.5 font-mono text-[11px] opacity-65">
                    {formatTimeRange(hoveredDocNode.beat.start, hoveredDocNode.beat.end)}
                    {hoveredDocNode.beat.breathS && hoveredDocNode.beat.breathS >= 0.25
                      ? ` · ${hoveredDocNode.beat.breathS.toFixed(1)}s ${isZh ? "留白" : "pause"}`
                      : ""}
                  </div>
                ) : null}
                {hoveredDocNode.beat.causalShift ? (
                  <div className="mt-1 text-[11px] opacity-85">
                    {hoveredDocNode.beat.causalShift}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </section>
    )
  }

  return (
    <section
      ref={containerRef}
      data-slot="director-affective-blueprint"
      data-blueprint-mode="livebench"
      aria-label={t("workbench.timeline.blueprint.title")}
      className={cn("flex flex-col gap-3 text-foreground", className)}
    >
      <div className="flex flex-col gap-3">
          {/* Dual-Wing Responsive Grid — strictly pixel-aligned top/center/bottom */}
          <div className={cn("grid items-stretch gap-3", isWide ? "grid-cols-2" : "grid-cols-1")}>
            {/* ── LEFT WING: LiveBench 24×24 Structure Matrix | Document 360° Pacing Ring ── */}
            <div
              data-slot={useMatrixLeft ? "blueprint-structure-matrix" : "blueprint-radial-clock"}
              className="flex h-full min-w-0 flex-col rounded-md border border-subtle bg-inset p-3"
            >
              <div className="mb-2 flex h-6 shrink-0 items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1">
                  <span className="truncate text-xs font-medium text-foreground">
                    {t(
                      useMatrixLeft
                        ? "workbench.timeline.blueprint.matrixTitle"
                        : "workbench.timeline.blueprint.radialTitle",
                    )}
                  </span>
                  <Tooltip content={leftTooltipContent} side="top" delay={180}>
                    <button
                      type="button"
                      aria-label={t(
                        useMatrixLeft
                          ? "workbench.timeline.blueprint.matrixTitle"
                          : "workbench.timeline.blueprint.radialTitle",
                      )}
                      className="inline-flex size-4 shrink-0 cursor-help items-center justify-center rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      <Info className="size-3.5" />
                    </button>
                  </Tooltip>
                </div>
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                  {useMatrixLeft && hoveredSsmCell
                    ? `${formatClockSeconds(((hoveredSsmCell.i + 0.5) / SSM_BINS) * resolved.duration)} ↔ ${formatClockSeconds(((hoveredSsmCell.j + 0.5) / SSM_BINS) * resolved.duration)} · ${Math.round(hoveredSsmCell.sim * 100)}%`
                    : useMatrixLeft && ssmGeometry?.bookendEcho
                      ? `${t("workbench.timeline.blueprint.bookendEcho")} ${Math.round((ssmGeometry.bookendSimilarity || 0) * 100)}%`
                      : formatClockSeconds(resolved.duration)}
                </span>
              </div>

              <div className="relative mx-auto flex w-full max-w-[268px] flex-1 items-center justify-center">
                {useMatrixLeft && ssmGeometry ? (
                  <svg
                    role="img"
                    aria-label={t("workbench.timeline.blueprint.matrixTitle")}
                    viewBox={`0 0 ${RADIAL_SIZE} ${RADIAL_SIZE}`}
                    preserveAspectRatio="xMidYMid meet"
                    onMouseLeave={() => setHoveredSsmCell(null)}
                    className="block h-auto w-full cursor-pointer select-none"
                  >
                    {/* Top & left real OKLab Film Color Barcode strips (clickable to seek) */}
                    {ssmGeometry.barcodes.map((hex, i) => {
                      const isActiveBin =
                        !hoveredSsmCell || i === hoveredSsmCell.i || i === hoveredSsmCell.j
                      return (
                        <g
                          key={`bc:${i}`}
                          onClick={() => onSeek?.(((i + 0.5) / SSM_BINS) * resolved.duration)}
                          className="cursor-pointer"
                          style={{
                            opacity: isActiveBin ? 1 : 0.3,
                            transition: "opacity 110ms ease-out",
                          }}
                        >
                          <rect
                            x={SSM_X + i * SSM_CELL}
                            y={SSM_Y - 8}
                            width={SSM_CELL + 0.3}
                            height={5}
                            fill={hex}
                          />
                          <rect
                            x={SSM_X - 8}
                            y={SSM_Y + i * SSM_CELL}
                            width={5}
                            height={SSM_CELL + 0.3}
                            fill={hex}
                          />
                        </g>
                      )
                    })}

                    {/* Matrix frame (y = 26..254, pixel-aligned with Mood Map plot box) */}
                    <rect
                      x={SSM_X}
                      y={SSM_Y}
                      width={SSM_SIZE}
                      height={SSM_SIZE}
                      rx={4}
                      fill="var(--card)"
                      stroke="var(--border-strong)"
                      strokeOpacity={0.65}
                      strokeWidth={1}
                    />

                    {/* 24x24 Auto-Contrast Perceptual Thermal Similarity Cells with Crosshair Focus Dimming */}
                    {ssmGeometry.cells.map((cell) => {
                      const cellOpacity = !hoveredSsmCell
                        ? 1
                        : (cell.i === hoveredSsmCell.i && cell.j === hoveredSsmCell.j) ||
                            (cell.i === hoveredSsmCell.j && cell.j === hoveredSsmCell.i)
                          ? 1
                          : cell.i === hoveredSsmCell.i || cell.j === hoveredSsmCell.j
                            ? 0.68
                            : 0.22
                      return (
                        <rect
                          key={`c:${cell.i}:${cell.j}`}
                          x={SSM_X + cell.j * SSM_CELL + 0.3}
                          y={SSM_Y + cell.i * SSM_CELL + 0.3}
                          width={SSM_CELL - 0.6}
                          height={SSM_CELL - 0.6}
                          rx={1}
                          fill={cell.color}
                          fillOpacity={cellOpacity}
                          onMouseEnter={(e) =>
                            setHoveredSsmCell({
                              i: cell.i,
                              j: cell.j,
                              sim: cell.sim,
                              x: e.clientX,
                              y: e.clientY,
                            })
                          }
                          onMouseMove={(e) =>
                            setHoveredSsmCell((prev) =>
                              prev && prev.i === cell.i && prev.j === cell.j
                                ? { ...prev, x: e.clientX, y: e.clientY }
                                : {
                                    i: cell.i,
                                    j: cell.j,
                                    sim: cell.sim,
                                    x: e.clientX,
                                    y: e.clientY,
                                  },
                            )
                          }
                          onClick={() => {
                            const targetSec = ((cell.j + 0.5) / SSM_BINS) * resolved.duration
                            onSeek?.(targetSec)
                          }}
                        />
                      )
                    })}

                    {/* Symmetric hover crosshair highlight on hovered cell (i,j) and its mirror (j,i) */}
                    {hoveredSsmCell ? (
                      <g pointerEvents="none">
                        <rect
                          x={SSM_X + hoveredSsmCell.j * SSM_CELL + 0.2}
                          y={SSM_Y + hoveredSsmCell.i * SSM_CELL + 0.2}
                          width={SSM_CELL - 0.4}
                          height={SSM_CELL - 0.4}
                          rx={1}
                          fill="none"
                          stroke="#ffffff"
                          strokeWidth={1.35}
                        />
                        {hoveredSsmCell.i !== hoveredSsmCell.j ? (
                          <rect
                            x={SSM_X + hoveredSsmCell.i * SSM_CELL + 0.2}
                            y={SSM_Y + hoveredSsmCell.j * SSM_CELL + 0.2}
                            width={SSM_CELL - 0.4}
                            height={SSM_CELL - 0.4}
                            rx={1}
                            fill="none"
                            stroke="#ffffff"
                            strokeOpacity={0.55}
                            strokeWidth={1}
                          />
                        ) : null}
                      </g>
                    ) : null}

                    {/* Bookend echo symmetry frame */}
                    {ssmGeometry.bookendEcho ? (
                      <rect
                        x={SSM_X + 19 * SSM_CELL}
                        y={SSM_Y}
                        width={5 * SSM_CELL}
                        height={5 * SSM_CELL}
                        fill="none"
                        stroke={warmColor}
                        strokeOpacity={0.72}
                        strokeWidth={1}
                        strokeDasharray="2 2"
                        pointerEvents="none"
                      />
                    ) : null}

                    {/* Stagnant mid-film block outlines */}
                    {ssmGeometry.stagnantBoxes.map((box, idx) => (
                      <rect
                        key={`stag:${idx}`}
                        x={SSM_X + box.b0 * SSM_CELL}
                        y={SSM_Y + box.b0 * SSM_CELL}
                        width={Math.max(SSM_CELL, (box.b1 - box.b0) * SSM_CELL)}
                        height={Math.max(SSM_CELL, (box.b1 - box.b0) * SSM_CELL)}
                        fill="none"
                        stroke={warmColor}
                        strokeWidth={1.3}
                        strokeDasharray="3 2"
                        pointerEvents="none"
                      />
                    ))}

                    {/* Current Act bracket along diagonal */}
                    {ssmGeometry.activeBeatBox ? (
                      <rect
                        x={SSM_X + ssmGeometry.activeBeatBox.b0 * SSM_CELL}
                        y={SSM_Y + ssmGeometry.activeBeatBox.b0 * SSM_CELL}
                        width={Math.max(
                          SSM_CELL,
                          (ssmGeometry.activeBeatBox.b1 - ssmGeometry.activeBeatBox.b0) * SSM_CELL,
                        )}
                        height={Math.max(
                          SSM_CELL,
                          (ssmGeometry.activeBeatBox.b1 - ssmGeometry.activeBeatBox.b0) * SSM_CELL,
                        )}
                        rx={2}
                        fill="none"
                        stroke="var(--foreground)"
                        strokeOpacity={0.75}
                        strokeWidth={1.25}
                        pointerEvents="none"
                      />
                    ) : null}

                    {/* Live playhead diagonal dot */}
                    {resolved.duration > 0 ? (
                      <circle
                        cx={SSM_X + clamp(currentSeconds / resolved.duration, 0, 1) * SSM_SIZE}
                        cy={SSM_Y + clamp(currentSeconds / resolved.duration, 0, 1) * SSM_SIZE}
                        r={3.2}
                        fill="var(--foreground)"
                        stroke="var(--background)"
                        strokeWidth={1.4}
                        pointerEvents="none"
                      />
                    ) : null}

                    {/* Foote structural turn diamonds on diagonal */}
                    {ssmGeometry.turnBins.map((b) => {
                      const cx = SSM_X + (b + 0.5) * SSM_CELL
                      const cy = SSM_Y + (b + 0.5) * SSM_CELL
                      return (
                        <polygon
                          key={`turn:${b}`}
                          points={`${cx},${cy - 4.5} ${cx + 4.5},${cy} ${cx},${cy + 4.5} ${cx - 4.5},${cy}`}
                          fill={warmColor}
                          stroke="var(--card)"
                          strokeWidth={1}
                          pointerEvents="none"
                        />
                      )
                    })}

                    {/* Time axis endpoints */}
                    <text
                      x={SSM_X}
                      y={SSM_Y + SSM_SIZE + 16}
                      textAnchor="start"
                      fontSize={12}
                      fill="var(--muted-foreground)"
                    >
                      0:00
                    </text>
                    <text
                      x={SSM_X + SSM_SIZE / 2}
                      y={SSM_Y + SSM_SIZE + 16}
                      textAnchor="middle"
                      fontSize={12}
                      fill="var(--muted-foreground)"
                    >
                      {formatClockSeconds(resolved.duration / 2)}
                    </text>
                    <text
                      x={SSM_X + SSM_SIZE}
                      y={SSM_Y + SSM_SIZE + 16}
                      textAnchor="end"
                      fontSize={12}
                      fill="var(--muted-foreground)"
                    >
                      {formatClockSeconds(resolved.duration)}
                    </text>
                  </svg>
                ) : (
                  <svg
                    role="img"
                    aria-label={t("workbench.timeline.blueprint.radialTitle")}
                    viewBox={`0 0 ${RADIAL_SIZE} ${RADIAL_SIZE}`}
                    preserveAspectRatio="xMidYMid meet"
                    onClick={handleClockClick}
                    className="block h-auto w-full cursor-pointer select-none"
                  >
                    <g transform={`translate(${RADIAL_CX}, ${RADIAL_CY})`}>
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
                      <circle
                        cx={0}
                        cy={0}
                        r={26}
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
                        fontWeight={600}
                        fill="var(--foreground)"
                      >
                        {centerScoreText}
                      </text>
                    </g>
                  </svg>
                )}
              </div>

              {/* Clean External Legend Row (pixel-aligned with Right Wing legend) */}
              <div className="mt-1.5 flex h-4 shrink-0 items-center justify-center gap-3 text-[11px] leading-none text-muted-foreground">
                {useMatrixLeft ? (
                  <>
                    <span className="inline-flex items-center gap-1.5">
                      <span>{t("workbench.timeline.blueprint.matrixLegendDiff")}</span>
                      <span
                        aria-hidden="true"
                        style={{
                          background: `linear-gradient(90deg, #1a3444 0%, ${coolColor} 46%, ${warmColor} 84%, ${CINEMA_BIPOLAR_PALETTE.dark.peakHex} 100%)`,
                        }}
                        className="inline-block h-1.5 w-8 rounded-full"
                      />
                      <span>{t("workbench.timeline.blueprint.matrixLegendSimilar")}</span>
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span
                        aria-hidden="true"
                        className="inline-block size-1.5 rotate-45 bg-warning"
                      />
                      <span>{t("workbench.timeline.blueprint.matrixLegendTurn")}</span>
                    </span>
                  </>
                ) : (
                  <>
                    <span className="inline-flex items-center gap-1">
                      <span
                        aria-hidden="true"
                        className="inline-block size-2 rounded-full border border-dashed border-current"
                      />
                      <span>{t("workbench.timeline.blueprint.legendPlanned")}</span>
                    </span>
                    {resolved.isMeasured ? (
                      <span className="inline-flex items-center gap-1">
                        <span
                          aria-hidden="true"
                          style={{ backgroundColor: warmColor }}
                          className="inline-block size-2 rounded-full"
                        />
                        <span>{t("workbench.timeline.blueprint.legendMeasured")}</span>
                      </span>
                    ) : null}
                  </>
                )}
              </div>
            </div>

            {/* ── RIGHT WING: #2 RUSSELL 2D VALENCE × AROUSAL PHASE SPACE ── */}
            <div
              data-slot="blueprint-phase-space"
              className="relative flex h-full min-w-0 flex-col rounded-md border border-subtle bg-inset p-3"
            >
              <div className="mb-2 flex h-6 shrink-0 items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1">
                  <span className="truncate text-xs font-medium text-foreground">
                    {t("workbench.timeline.blueprint.phaseTitle")}
                  </span>
                  <Tooltip content={phaseTooltipContent} side="top" delay={180}>
                    <button
                      type="button"
                      aria-label={t("workbench.timeline.blueprint.phaseTitle")}
                      className="inline-flex size-4 shrink-0 cursor-help items-center justify-center rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      <Info className="size-3.5" />
                    </button>
                  </Tooltip>
                </div>
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                  {phaseSummaryText}
                </span>
              </div>

              <div className="relative mx-auto flex w-full max-w-[268px] flex-1 items-center justify-center">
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
                    <clipPath id={phaseClipId}>
                      <rect x={0} y={0} width={PHASE_PLOT_W} height={PHASE_PLOT_H} rx={6} />
                    </clipPath>
                    <radialGradient id={phaseCoolMistId} cx="12%" cy="14%" r="62%">
                      <stop offset="0%" stopColor={coolColor} stopOpacity={isLight ? 0.08 : 0.08} />
                      <stop offset="100%" stopColor={coolColor} stopOpacity="0" />
                    </radialGradient>
                    <radialGradient id={phaseWarmMistId} cx="88%" cy="14%" r="62%">
                      <stop offset="0%" stopColor={warmColor} stopOpacity={isLight ? 0.08 : 0.09} />
                      <stop offset="100%" stopColor={warmColor} stopOpacity="0" />
                    </radialGradient>
                    <linearGradient id={phaseCometGradId} x1="0%" y1="100%" x2="100%" y2="0%">
                      <stop offset="0%" stopColor={coolColor} stopOpacity="0.4" />
                      <stop offset="55%" stopColor={warmColor} stopOpacity="0.55" />
                      <stop offset="100%" stopColor={CINEMA_BIPOLAR_PALETTE.dark.peakHex} stopOpacity="0.65" />
                    </linearGradient>
                  </defs>

                  {/* Plot frame with whisper-clean cool/warm quadrant accents */}
                  <rect
                    x={PHASE_PAD_L}
                    y={PHASE_PAD_T}
                    width={PHASE_PLOT_W}
                    height={PHASE_PLOT_H}
                    rx={6}
                    fill="var(--card)"
                    stroke="var(--border-strong)"
                    strokeOpacity={0.65}
                    strokeWidth={1}
                  />
                  <rect
                    x={PHASE_PAD_L}
                    y={PHASE_PAD_T}
                    width={PHASE_PLOT_W}
                    height={PHASE_PLOT_H}
                    rx={6}
                    fill={`url(#${phaseCoolMistId})`}
                  />
                  <rect
                    x={PHASE_PAD_L}
                    y={PHASE_PAD_T}
                    width={PHASE_PLOT_W}
                    height={PHASE_PLOT_H}
                    rx={6}
                    fill={`url(#${phaseWarmMistId})`}
                  />

                  {/* Crisp glass topographic density hairlines (zero muddy brown fill wash) */}
                  {phaseGeometry.contourPaths.length > 0 ? (
                    <g
                      data-slot="phase-density-contours"
                      transform={`translate(${PHASE_PAD_L}, ${PHASE_PAD_T})`}
                      clipPath={`url(#${phaseClipId})`}
                    >
                      {phaseGeometry.contourPaths.map((d, idx) => (
                        <path
                          key={`ct:${idx}`}
                          d={d}
                          fill="none"
                          stroke="var(--foreground)"
                          strokeOpacity={0.07 + idx * 0.035}
                          strokeWidth={0.75}
                        />
                      ))}
                    </g>
                  ) : null}

                  {/* Crisp Cartesian XY crosshair axes (X: Valence = 0, Y: Arousal = 5) */}
                  <line
                    x1={phaseGeometry.centerX}
                    y1={PHASE_PAD_T + 5}
                    x2={phaseGeometry.centerX}
                    y2={PHASE_PAD_T + PHASE_PLOT_H}
                    stroke="var(--foreground)"
                    strokeOpacity={0.28}
                    strokeWidth={1.1}
                  />
                  <path
                    d={`M ${phaseGeometry.centerX - 3} ${PHASE_PAD_T + 8} L ${phaseGeometry.centerX} ${PHASE_PAD_T + 3} L ${phaseGeometry.centerX + 3} ${PHASE_PAD_T + 8}`}
                    fill="none"
                    stroke="var(--foreground)"
                    strokeOpacity={0.42}
                    strokeWidth={1.1}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <line
                    x1={PHASE_PAD_L}
                    y1={phaseGeometry.centerY}
                    x2={PHASE_PAD_L + PHASE_PLOT_W - 5}
                    y2={phaseGeometry.centerY}
                    stroke="var(--foreground)"
                    strokeOpacity={0.28}
                    strokeWidth={1.1}
                  />
                  <path
                    d={`M ${PHASE_PAD_L + PHASE_PLOT_W - 8} ${phaseGeometry.centerY - 3} L ${PHASE_PAD_L + PHASE_PLOT_W - 3} ${phaseGeometry.centerY} L ${PHASE_PAD_L + PHASE_PLOT_W - 8} ${phaseGeometry.centerY + 3}`}
                    fill="none"
                    stroke="var(--foreground)"
                    strokeOpacity={0.42}
                    strokeWidth={1.1}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <circle
                    cx={phaseGeometry.centerX}
                    cy={phaseGeometry.centerY}
                    r={1.8}
                    fill="var(--foreground)"
                    fillOpacity={0.42}
                  />

                  {/* 4 Quadrant labels (distinct emotional states, zero duplication with X/Y axis titles) */}
                  <text
                    x={PHASE_PAD_L + 7}
                    y={PHASE_PAD_T + 16}
                    fontSize={12}
                    fill={coolColor}
                    fillOpacity={0.82}
                  >
                    {t("workbench.timeline.blueprint.quadrantTension")}
                  </text>
                  <text
                    x={PHASE_PAD_L + PHASE_PLOT_W - 7}
                    y={PHASE_PAD_T + 16}
                    textAnchor="end"
                    fontSize={12}
                    fill={warmColor}
                    fillOpacity={0.88}
                  >
                    {t("workbench.timeline.blueprint.quadrantEuphoria")}
                  </text>
                  <text
                    x={PHASE_PAD_L + 7}
                    y={PHASE_PAD_T + PHASE_PLOT_H - 8}
                    fontSize={12}
                    fill={coolColor}
                    fillOpacity={0.68}
                  >
                    {t("workbench.timeline.blueprint.quadrantMelancholy")}
                  </text>
                  <text
                    x={PHASE_PAD_L + PHASE_PLOT_W - 7}
                    y={PHASE_PAD_T + PHASE_PLOT_H - 8}
                    textAnchor="end"
                    fontSize={12}
                    fill={warmColor}
                    fillOpacity={0.72}
                  >
                    {t("workbench.timeline.blueprint.quadrantSerenity")}
                  </text>

                  {/* Y-axis title & scale ticks (0 / 5 / 10) */}
                  <text
                    x={PHASE_PAD_L}
                    y={15}
                    fontSize={12}
                    fill="var(--muted-foreground)"
                  >
                    {t("workbench.timeline.blueprint.axisYTitle")}
                  </text>
                  <text
                    x={PHASE_PAD_L - 6}
                    y={PHASE_PAD_T + 9}
                    textAnchor="end"
                    fontSize={12}
                    fill="var(--muted-foreground)"
                  >
                    10
                  </text>
                  <text
                    x={PHASE_PAD_L - 6}
                    y={phaseGeometry.centerY + 4}
                    textAnchor="end"
                    fontSize={12}
                    fill="var(--muted-foreground)"
                  >
                    5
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

                  {/* Restrained hairline trajectory so real Act nodes stay razor-crisp (no tangled hairball) */}
                  {phaseGeometry.cometSplinePath ? (
                    <path
                      d={phaseGeometry.cometSplinePath}
                      fill="none"
                      stroke={`url(#${phaseCometGradId})`}
                      strokeWidth={1.0}
                      strokeOpacity={hoveredBeatNum != null ? 0.14 : 0.28}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  ) : null}

                  {/* Dashed planned Act trajectory */}
                  {phaseGeometry.plannedPolyline ? (
                    <path
                      d={phaseGeometry.plannedPolyline}
                      fill="none"
                      stroke="var(--foreground)"
                      strokeOpacity={hoveredBeatNum != null ? 0.14 : 0.26}
                      strokeWidth={1.1}
                      strokeDasharray="3 3"
                    />
                  ) : null}

                  {/* Planned (hollow dashed) -> Measured (solid) Act nodes + Deviation Vectors */}
                  {phaseGeometry.renderedBeats.map((node) => {
                    const isHovered = hoveredBeatNum === node.beat.number
                    const isDimmed = hoveredBeatNum != null && !isHovered
                    const hasPlanned = node.pX !== null && node.pY !== null
                    const hasMeasured = node.mX !== null && node.mY !== null
                    const leaderDist = Math.hypot(node.labelX - node.anchorX, node.labelY - node.anchorY)

                    return (
                      <g
                        key={`phase-act:${node.beat.number}`}
                        data-slot="blueprint-phase-node"
                        data-beat={node.beat.number}
                        style={{ opacity: isDimmed ? 0.28 : 1, transition: "opacity 140ms ease-out" }}
                        onMouseEnter={(e) => {
                          setHoveredBeatNum(node.beat.number)
                          setHoveredPhasePos({ x: e.clientX, y: e.clientY })
                        }}
                        onMouseMove={(e) => {
                          setHoveredPhasePos({ x: e.clientX, y: e.clientY })
                        }}
                        onMouseLeave={() => {
                          setHoveredBeatNum(null)
                          setHoveredPhasePos(null)
                        }}
                        onClick={(e) => {
                          e.stopPropagation()
                          handleBeatAction(node.beat, e.currentTarget)
                        }}
                        className="cursor-pointer"
                      >
                        {/* Deviation Vector Arrow (Planned -> Measured) */}
                        {hasPlanned && hasMeasured && node.beat.hasDeviation ? (
                          <line
                            data-slot="blueprint-deviation-vector"
                            x1={node.pX!}
                            y1={node.pY!}
                            x2={node.mX!}
                            y2={node.mY!}
                            stroke="var(--foreground)"
                            strokeOpacity={isHovered ? 0.92 : 0.36}
                            strokeWidth={isHovered ? 1.8 : 1.1}
                            strokeDasharray="3 2"
                            markerEnd={`url(#${arrowId})`}
                          />
                        ) : null}

                        {/* Hairline leader when label is fanned out from a dense cluster */}
                        {(hasPlanned || hasMeasured) && leaderDist > 11 ? (
                          <line
                            x1={node.anchorX}
                            y1={node.anchorY}
                            x2={node.labelX}
                            y2={node.labelY}
                            stroke="var(--foreground)"
                            strokeOpacity={isHovered ? 0.72 : 0.28}
                            strokeWidth={0.85}
                          />
                        ) : null}

                        {/* Generous transparent hit targets on both planned and measured circles */}
                        {hasPlanned ? (
                          <circle cx={node.pX!} cy={node.pY!} r={11} fill="transparent" />
                        ) : null}
                        {hasMeasured ? (
                          <circle cx={node.mX!} cy={node.mY!} r={11} fill="transparent" />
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

                        {/* Measured solid node with luminous focus halo on hover */}
                        {hasMeasured ? (
                          <>
                            {isHovered ? (
                              <circle
                                cx={node.mX!}
                                cy={node.mY!}
                                r={10.5}
                                fill={node.mColor}
                                fillOpacity={0.22}
                              />
                            ) : null}
                            <circle
                              cx={node.mX!}
                              cy={node.mY!}
                              r={isHovered ? 7 : 5.8}
                              fill={node.mColor}
                              stroke="var(--background)"
                              strokeWidth={1.5}
                            />
                          </>
                        ) : null}

                        {/* 12px collision-free Act number */}
                        {hasPlanned || hasMeasured ? (
                          <text
                            x={node.labelX}
                            y={node.labelY}
                            textAnchor="middle"
                            dominantBaseline="central"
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

              {/* Clean External Legend Row (pixel-aligned with Left Wing legend) */}
              <div className="mt-1.5 flex h-4 shrink-0 items-center justify-center gap-3 text-[11px] leading-none text-muted-foreground">
                <span className="inline-flex items-center gap-1">
                  <span
                    aria-hidden="true"
                    className="inline-block size-2 rounded-full border border-dashed border-current"
                  />
                  <span>{t("workbench.timeline.blueprint.legendPlanned")}</span>
                </span>
                {resolved.isMeasured ? (
                  <>
                    <span className="inline-flex items-center gap-1">
                      <span
                        aria-hidden="true"
                        style={{ backgroundColor: warmColor }}
                        className="inline-block size-2 rounded-full"
                      />
                      <span>{t("workbench.timeline.blueprint.legendMeasured")}</span>
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span
                        aria-hidden="true"
                        className="inline-block w-3 border-t border-dashed border-current opacity-65"
                      />
                      <span>{t("workbench.timeline.blueprint.legendDeviation")}</span>
                    </span>
                  </>
                ) : null}
              </div>

              {/* Portal-fixed floating hover cards (ZERO chart obstruction, ZERO scroll clipping) */}
              {typeof document !== "undefined" && hoveredPhaseNode && hoveredPhasePos
                ? createPortal(
                    (() => {
                      const tipW = 264
                      const winW = typeof window !== "undefined" ? window.innerWidth : 1280
                      const winH = typeof window !== "undefined" ? window.innerHeight : 800
                      // Open cleanly to the LEFT of the cursor when on right side of viewport, never covering the chart
                      const left =
                        hoveredPhasePos.x > winW * 0.45
                          ? Math.max(12, hoveredPhasePos.x - tipW - 24)
                          : Math.min(winW - tipW - 12, hoveredPhasePos.x + 20)
                      const top = clamp(hoveredPhasePos.y - 36, 12, winH - 180)
                      const pA = hoveredPhaseNode.beat.plannedArousal
                      const mA = hoveredPhaseNode.beat.measuredArousal
                      const verdict =
                        pA != null && mA != null
                          ? mA < pA - 1.2
                            ? isZh
                              ? `实测张力低于编导预期（差 ${(pA - mA).toFixed(1)}），点击可直接让 AI 加强这一幕`
                              : `Measured tension is ${(pA - mA).toFixed(1)} below plan — click to boost this act`
                            : mA > pA + 1.2
                              ? isZh
                                ? `实测张力高于编导预期（高 ${(mA - pA).toFixed(1)}），点击可微调节奏`
                                : `Measured tension is ${(mA - pA).toFixed(1)} above plan — click to dial back`
                              : isZh
                                ? "实测张力基本贴合编导预期，点击可继续微调"
                                : "Closely matches the script plan — click to refine"
                          : isZh
                            ? "点击该幕节点可直接发起修订"
                            : "Click this act node to revise"
                      return (
                        <div
                          role="tooltip"
                          style={{ left, top, width: tipW }}
                          className="pointer-events-none fixed z-[9999] rounded-md border border-white/15 bg-[#141518] px-3 py-2.5 text-xs text-[#f4f4f5] shadow-2xl"
                        >
                          <div className="break-words font-medium leading-snug">
                            {cleanActHeading(hoveredPhaseNode.beat.number, hoveredPhaseNode.beat.title)}
                          </div>
                          {hoveredPhaseNode.beat.causalShift ? (
                            <p className="mt-1 break-words text-[11px] leading-relaxed text-[#a1a1aa]">
                              {hoveredPhaseNode.beat.causalShift}
                            </p>
                          ) : null}
                          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] tabular-nums">
                            {pA != null ? (
                              <span className="inline-flex items-center gap-1 text-[#a1a1aa]">
                                <span
                                  aria-hidden="true"
                                  style={{ borderColor: hoveredPhaseNode.pColor }}
                                  className="inline-block size-2 rounded-full border border-dashed"
                                />
                                {`${t("workbench.timeline.blueprint.legendPlanned")} ${pA.toFixed(1)}`}
                              </span>
                            ) : null}
                            {mA != null ? (
                              <span className="inline-flex items-center gap-1 text-[#f4f4f5]">
                                <span
                                  aria-hidden="true"
                                  style={{ backgroundColor: hoveredPhaseNode.mColor }}
                                  className="inline-block size-2 rounded-full"
                                />
                                {`${t("workbench.timeline.blueprint.legendMeasured")} ${mA.toFixed(1)}`}
                              </span>
                            ) : null}
                          </div>
                          <div className="mt-1.5 border-t border-white/10 pt-1.5 text-[11px] leading-snug text-[#efb44c]">
                            {verdict}
                          </div>
                        </div>
                      )
                    })(),
                    document.body,
                  )
                : null}

              {typeof document !== "undefined" && useMatrixLeft && ssmGeometry && hoveredSsmCell
                ? createPortal(
                    (() => {
                      const tipW = 248
                      const winW = typeof window !== "undefined" ? window.innerWidth : 1280
                      const winH = typeof window !== "undefined" ? window.innerHeight : 800
                      const left =
                        hoveredSsmCell.x > winW * 0.45
                          ? Math.max(12, hoveredSsmCell.x - tipW - 22)
                          : Math.min(winW - tipW - 12, hoveredSsmCell.x + 18)
                      const top = clamp(hoveredSsmCell.y - 28, 12, winH - 120)
                      const tA = ((hoveredSsmCell.i + 0.5) / SSM_BINS) * resolved.duration
                      const tB = ((hoveredSsmCell.j + 0.5) / SSM_BINS) * resolved.duration
                      const simPct = Math.round(hoveredSsmCell.sim * 100)
                      const isDiag = Math.abs(hoveredSsmCell.i - hoveredSsmCell.j) <= 1
                      const isTurn =
                        isDiag &&
                        ssmGeometry.turnBins.some((b) => Math.abs(b - hoveredSsmCell.i) <= 1)
                      const isBookendCell =
                        (hoveredSsmCell.i <= 4 && hoveredSsmCell.j >= 19) ||
                        (hoveredSsmCell.j <= 4 && hoveredSsmCell.i >= 19)
                      const beatAtA = resolved.beatNodes.find(
                        (b) => tA >= b.start - 0.1 && tA <= b.end + 0.1,
                      )
                      const headline = isTurn
                        ? isZh
                          ? `${formatClockSeconds(tA)} · 全片强转折点`
                          : `${formatClockSeconds(tA)} · Major Structural Turn`
                        : isDiag
                          ? isZh
                            ? `${formatClockSeconds(tA)}${beatAtA ? ` · Act ${String(beatAtA.number).padStart(2, "0")}` : ""}`
                            : `${formatClockSeconds(tA)}${beatAtA ? ` · Act ${String(beatAtA.number).padStart(2, "0")}` : ""}`
                          : isBookendCell && hoveredSsmCell.sim >= 0.62
                            ? isZh
                              ? `${formatClockSeconds(tA)} ↔ ${formatClockSeconds(tB)} · 首尾呼应 ${simPct}%`
                              : `${formatClockSeconds(tA)} ↔ ${formatClockSeconds(tB)} · Bookend Echo ${simPct}%`
                            : hoveredSsmCell.sim >= 0.78
                              ? isZh
                                ? `${formatClockSeconds(tA)} ↔ ${formatClockSeconds(tB)} · 高度相似 ${simPct}%`
                                : `${formatClockSeconds(tA)} ↔ ${formatClockSeconds(tB)} · Very Similar ${simPct}%`
                              : hoveredSsmCell.sim >= 0.52
                                ? isZh
                                  ? `${formatClockSeconds(tA)} ↔ ${formatClockSeconds(tB)} · 风格延续 ${simPct}%`
                                  : `${formatClockSeconds(tA)} ↔ ${formatClockSeconds(tB)} · Related Feel ${simPct}%`
                                : isZh
                                  ? `${formatClockSeconds(tA)} ↔ ${formatClockSeconds(tB)} · 明显反差 ${simPct}%`
                                  : `${formatClockSeconds(tA)} ↔ ${formatClockSeconds(tB)} · Strong Contrast ${simPct}%`
                      const desc = isTurn
                        ? isZh
                          ? "画面与节奏在这里出现明显拐点，点击直接跳播查看这一拍。"
                          : "Visual & rhythmic energy pivots sharply here. Click to seek."
                        : isDiag
                          ? isZh
                            ? "对角线代表当前时刻自身基准，点击可直接跳播到此处。"
                            : "Diagonal baseline at this timestamp. Click to jump here."
                          : isBookendCell && hoveredSsmCell.sim >= 0.62
                            ? isZh
                              ? "结尾与开场的色调和气氛形成呼应，全片收口很完整。"
                              : "Opening and closing share a cohesive look and mood."
                            : hoveredSsmCell.sim >= 0.78
                              ? isZh
                                ? "两段画面与节奏非常接近；如果不是刻意重复，可增加镜头变化。"
                                : "Both moments look and feel very close — add variety if unintended."
                              : hoveredSsmCell.sim >= 0.52
                                ? isZh
                                  ? "两段保留了统一的色系或节奏感，过渡比较平滑。"
                                  : "Consistent tone and pacing across both moments."
                                : isZh
                                  ? "两段视听反差很大，切场和情绪变化干脆利落。"
                                  : "Clean visual and rhythmic shift between these moments."
                      return (
                        <div
                          role="tooltip"
                          style={{ left, top, width: tipW }}
                          className="pointer-events-none fixed z-[9999] rounded-md border border-white/15 bg-[#141518] px-3 py-2 text-xs text-[#f4f4f5] shadow-2xl"
                        >
                          <div className="font-medium leading-snug text-[#f4f4f5]">{headline}</div>
                          <p className="mt-1 text-[11px] leading-relaxed text-[#a1a1aa]">{desc}</p>
                        </div>
                      )
                    })(),
                    document.body,
                  )
                : null}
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
                            {diag.plannedArousal != null &&
                            diag.measuredArousal != null &&
                            (diag.kind === "arousal_underdelivered" ||
                              diag.kind === "arousal_overheated" ||
                              diag.kind === "arousal_deficit" ||
                              diag.kind === "arousal_overshoot") ? (
                              <span className="rounded-xs bg-card px-1.5 py-0.5 text-xs tabular-nums text-warning">
                                {t("workbench.timeline.blueprint.avgArousalDelta", {
                                  plan: diag.plannedArousal.toFixed(1),
                                  actual: diag.measuredArousal.toFixed(1),
                                })}
                              </span>
                            ) : null}
                            <span className="tabular-nums text-muted-foreground">{spanText}</span>
                          </div>
                          {diag.causeHint ? (
                            <p className="mt-0.5 text-xs text-muted-foreground">
                              {localizeCauseHint(diag.causeHint, isZh)}
                            </p>
                          ) : null}
                        </div>
                      </div>
                      {onOpenAnnotation ? (
                        <MessageSquarePlus className="mt-0.5 size-3.5 shrink-0 text-muted-foreground opacity-60 transition-opacity group-hover:text-foreground group-hover:opacity-100" />
                      ) : null}
                    </button>
                  )
                })}
              </div>
            </div>
          ) : null}
      </div>
    </section>
  )
}
