"use client"

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react"
import { useTranslation } from "react-i18next"

import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { Button } from "@/components/ui/button-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import { SegmentedControl } from "@/components/ui/segmented-control-clean"
import { Spinner } from "@/components/ui/spinner-clean"
import {
  AudioLines,
  Film,
  Maximize2,
  MessageSquarePlus,
  MinusCircle,
  Music2,
  Palette,
  Pause,
  Play,
  Plus,
  Sparkles,
  X,
} from "@/components/ui/icons"
import { useIsMobile } from "@/hooks/use-mobile"
import type { FourBusLevels } from "@/lib/fourBusWebAudio"
import { formatTimeRange } from "@/lib/mediaRegionSelection"
import {
  activeElementsAtTime,
  type SemanticTimelineData,
  type TimelineAnnotationTarget,
  type TimelineKeyframe,
  type TimelineVisualClip,
  type TimelineWord,
} from "@/lib/semanticTimeline"
import { cn } from "@/lib/utils"
import { formatCitationTimestamp, formatClockSeconds } from "./MediaTransportBar"

const DRAG_THRESHOLD_PX = 6
const MIN_RANGE_SECONDS = 0.2
const ZOOM_STEPS = ["fit", 24, 48, 88] as const
type ZoomMode = (typeof ZOOM_STEPS)[number]
const CJK_CHAR_RE = /[\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af\uff00-\uffef]/
const VU_SEGMENTS = 14
const AUI_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1]

export interface SemanticTimelineDrawerProps {
  data: SemanticTimelineData
  loading?: boolean
  currentSeconds: number
  playing: boolean
  /**
   * - "bottom": standalone / mobile bottom drawer with view tabs
   * - "vertical-split": portrait desktop full-height left console (upper inspector + lower timeline)
   * - "inspector": landscape desktop upper-left [Transcript | Active Craft] deck beside the monitor
   * - "deck-bottom": landscape desktop full-width timeline pulled directly up under the snug upper deck
   */
  layout?: "bottom" | "vertical-split" | "inspector" | "deck-bottom"
  /** Optional style preset / look name shown in Active Craft inspector. */
  stylePreset?: string | null
  /** Live FourBusWebAudio levels during Live Runtime playback. */
  liveAudioLevels?: FourBusLevels | null
  onSeek: (seconds: number) => void
  onPlay: () => void
  onPause: () => void
  /** Scheme A default (Enter): insert structured mention + optional note into Composer. */
  onCiteTarget: (target: TimelineAnnotationTarget, note?: string) => boolean
  /** Optional direct-send shortcut (⌘↵ / Ctrl+↵ or secondary button). */
  onSendTargetDirect?: (target: TimelineAnnotationTarget, note: string) => boolean
  /** Optional controlled range shared across upper Script inspector and lower Timeline deck. */
  selectedRange?: TimelineSelectedRange | null
  onSelectedRangeChange?: (next: TimelineSelectedRange | null) => void
  /** External horizontal split resize handler used by "deck-bottom" to resize the upper deck. */
  onResizeUpperPointerDown?: (e: ReactPointerEvent<HTMLDivElement>) => void
  onClose?: () => void
}

type DesktopBottomView = "timeline" | "transcript" | "craft"
type SplitUpperView = "transcript" | "craft"
type MobileView = "transcript" | "moment"

export interface TimelineSelectedRange {
  start: number
  end: number
  snippet?: string
}

type SelectedRange = TimelineSelectedRange

function clamp(v: number, min: number, max: number) {
  return Math.min(max, Math.max(min, v))
}

function pct(seconds: number, duration: number): string {
  if (duration <= 0) return "0%"
  return `${clamp((seconds / duration) * 100, 0, 100)}%`
}

function needsTrailingSpace(token: string, nextToken?: string): boolean {
  if (!nextToken) return false
  if (/\s$/.test(token) || /^\s/.test(nextToken)) return false
  const lastChar = token[token.length - 1]
  const firstNext = nextToken[0]
  if (CJK_CHAR_RE.test(lastChar) || CJK_CHAR_RE.test(firstNext)) return false
  if (/^[,.;:!?)\]}]/.test(firstNext)) return false
  return true
}

/** Choose clean ruler tick spacing (in seconds) given track pixel width and duration. */
function computeRulerTicks(duration: number, trackPxWidth: number): number[] {
  if (duration <= 0) return []
  const pxPerSec = trackPxWidth > 0 ? trackPxWidth / duration : 16
  const candidates = [1, 2, 5, 10, 15, 30, 60]
  const step = candidates.find((s) => s * pxPerSec >= 76) ?? 60
  const ticks: number[] = []
  for (let t = 0; t <= duration; t += step) {
    ticks.push(t)
  }
  return ticks
}

/** Pack visual clips bottom-up into up to 3 staircase layers (longer base clips on bottom, shorter motion accents stack upward). */
function packStaircaseRows(clips: TimelineVisualClip[], maxRows = 3): TimelineVisualClip[][] {
  if (clips.length === 0) return []
  // Place longer structural clips on lower base rows first so short accents rise upward in a true NLE staircase silhouette.
  const ordered = [...clips].sort((a, b) => {
    const durDiff = (b.end - b.start) - (a.end - a.start)
    if (Math.abs(durDiff) > 0.4) return durDiff
    return a.start - b.start
  })
  const rows: TimelineVisualClip[][] = []
  for (const clip of ordered) {
    let placed = false
    for (let r = 0; r < rows.length; r++) {
      const collides = rows[r].some(
        (existing) => clip.start < existing.end - 0.05 && clip.end > existing.start + 0.05,
      )
      if (!collides) {
        rows[r].push(clip)
        placed = true
        break
      }
    }
    if (!placed) {
      if (rows.length < maxRows) {
        rows.push([clip])
      } else {
        rows[maxRows - 1].push(clip)
      }
    }
  }
  // Keep each row sorted chronologically; row 0 is rendered at the bottom, row N-1 on top.
  return rows.map((row) => row.sort((a, b) => a.start - b.start))
}

function buildCurvePaths(curve: number[]): { line: string; area: string } | null {
  if (curve.length < 2) return null
  const pts = curve.map((v, i) => {
    const x = (i / (curve.length - 1)) * 100
    const y = 34 - clamp(v, 0, 1) * 28
    return [x, y] as const
  })
  const line = pts.map(([x, y], idx) => `${idx === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`).join(" ")
  const area = `${line} L100,36 L0,36 Z`
  return { line, area }
}

function sampleLevelAtTime(
  data: SemanticTimelineData,
  seconds: number,
  liveAudioLevels: FourBusLevels | null | undefined,
  playing: boolean,
): number {
  if (playing && liveAudioLevels && Number.isFinite(liveAudioLevels.master.rms)) {
    return clamp(liveAudioLevels.master.rms * 1.35, 0.05, 1)
  }
  if (data.duration <= 0 || data.energyCurve.length === 0) {
    return playing ? 0.14 : 0.06
  }
  const ratio = clamp(seconds / data.duration, 0, 0.9999)
  const idx = Math.floor(ratio * data.energyCurve.length)
  const base = data.energyCurve[idx] ?? 0
  // Subtle micro-breath when actively playing MP4 so the meter visibly responds at playhead transitions
  return playing ? clamp(base * 0.96 + 0.04, 0.06, 1) : clamp(base * 0.65, 0.04, 0.85)
}

/** Monochrome Studio live vertical VU meter pinned cleanly at the right edge of the timeline. */
function TimelineVuMeter({
  level,
  label,
}: {
  level: number
  label: string
}) {
  const [peak, setPeak] = useState(level)
  const peakRef = useRef(level)

  useEffect(() => {
    if (level >= peakRef.current) {
      peakRef.current = level
      setPeak(level)
      return
    }
    const timer = window.setTimeout(() => {
      const next = Math.max(level, peakRef.current - 0.12)
      peakRef.current = next
      setPeak(next)
    }, 180)
    return () => window.clearTimeout(timer)
  }, [level])

  const litCount = Math.round(clamp(level, 0, 1) * VU_SEGMENTS)
  const peakIdx = Math.max(0, Math.min(VU_SEGMENTS - 1, Math.round(clamp(peak, 0, 1) * VU_SEGMENTS) - 1))

  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clamp(level, 0, 1) * 100)}
      data-slot="timeline-vu-meter"
      className="ml-2 flex w-3.5 shrink-0 flex-col-reverse items-center justify-between rounded-md border border-subtle bg-muted px-0.5 py-1.5 select-none"
    >
      {Array.from({ length: VU_SEGMENTS }, (_, idx) => {
        const isLit = idx < litCount
        const isPeakHold = idx === peakIdx && peak > 0.12
        const highBand = idx >= VU_SEGMENTS - 2
        const midBand = idx >= Math.floor(VU_SEGMENTS * 0.5)
        return (
          <span
            key={idx}
            className={cn(
              "h-[2px] w-2 rounded-full transition-opacity duration-75 motion-reduce:transition-none",
              isLit || isPeakHold
                ? cn(
                    "bg-foreground",
                    highBand ? "opacity-100" : midBand ? "opacity-80" : "opacity-55",
                  )
                : "bg-border-strong opacity-35",
            )}
          />
        )
      })}
    </div>
  )
}

function TimelineNoteBar({
  metaLabel,
  isMobile,
  reducedMotion,
  onAddToComposer,
  onSendDirect,
  onCancel,
}: {
  metaLabel: string
  isMobile: boolean
  reducedMotion: boolean
  onAddToComposer: (note: string) => void
  onSendDirect?: (note: string) => void
  onCancel: () => void
}) {
  const { t } = useTranslation()
  const inputRef = useRef<HTMLInputElement>(null)
  const [note, setNote] = useState("")

  useEffect(() => {
    setNote("")
    const id = requestAnimationFrame(() => inputRef.current?.focus())
    return () => cancelAnimationFrame(id)
  }, [metaLabel])

  const trimmed = note.trim()

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      onCancel()
      return
    }
    if (event.key === "Enter") {
      event.preventDefault()
      event.stopPropagation()
      if ((event.metaKey || event.ctrlKey) && trimmed && onSendDirect) {
        onSendDirect(trimmed)
      } else {
        onAddToComposer(trimmed)
      }
    }
  }

  return (
    <motion.div
      role="dialog"
      aria-label={t("workbench.timeline.noteDialogLabel")}
      data-slot="timeline-note-bar"
      initial={reducedMotion ? { opacity: 1 } : { opacity: 0, y: isMobile ? 10 : -6, filter: "blur(4px)" }}
      animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
      exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: isMobile ? 8 : -4, filter: "blur(4px)" }}
      transition={reducedMotion ? { duration: 0 } : { duration: 0.22, ease: AUI_EASE }}
      className={cn(
        "overlay-surface flex flex-col gap-2 border-subtle p-2.5 text-popover-foreground",
        isMobile
          ? "fixed inset-x-3 bottom-3 z-30 rounded-lg border pb-[max(0.625rem,env(safe-area-inset-bottom))]"
          : "border-b bg-card",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate font-mono text-xs tabular-nums text-foreground">
          {metaLabel}
        </span>
        <IconButton
          size="sm"
          variant="ghost"
          icon={<X className="size-3.5" />}
          label={t("common.cancel")}
          onClick={onCancel}
        />
      </div>
      <div className="flex items-center gap-1.5">
        <input
          ref={inputRef}
          type="text"
          value={note}
          onChange={(e) => setNote(e.currentTarget.value)}
          onKeyDown={handleKeyDown}
          placeholder={t("workbench.timeline.notePlaceholder")}
          aria-label={t("workbench.timeline.notePlaceholder")}
          className="h-10 min-w-0 flex-1 rounded-md border border-subtle bg-background px-2.5 text-base text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring sm:h-8 sm:text-xs"
        />
        {onSendDirect && trimmed ? (
          <Button size="sm" variant="ghost" onClick={() => onSendDirect(trimmed)}>
            {t("workbench.player.annotateSendDirect")}
          </Button>
        ) : null}
        <Button size="sm" variant="primary" onClick={() => onAddToComposer(trimmed)}>
          {t("workbench.player.annotateAddToChat")}
        </Button>
      </div>
    </motion.div>
  )
}

export function SemanticTimelineDrawer({
  data,
  loading = false,
  currentSeconds,
  playing,
  layout = "bottom",
  stylePreset = null,
  liveAudioLevels = null,
  onSeek,
  onPlay,
  onPause,
  onCiteTarget,
  onSendTargetDirect,
  selectedRange,
  onSelectedRangeChange,
  onResizeUpperPointerDown,
  onClose,
}: SemanticTimelineDrawerProps) {
  const { t } = useTranslation()
  const isMobile = useIsMobile()
  const prefersReducedMotion = Boolean(useReducedMotion())
  const duration = Math.max(0, data.duration)
  const isVerticalSplit = !isMobile && layout === "vertical-split"
  const isInspectorOnly = !isMobile && layout === "inspector"
  const isDeckBottom = !isMobile && layout === "deck-bottom"
  const visibleStylePreset =
    stylePreset && !/^(custom|default|none)$/i.test(stylePreset.trim())
      ? stylePreset.trim()
      : null

  const [desktopView, setDesktopView] = useState<DesktopBottomView>("timeline")
  const [splitUpperView, setSplitUpperView] = useState<SplitUpperView>("transcript")
  const [mobileView, setMobileView] = useState<MobileView>("transcript")
  const [drawerHeight, setDrawerHeight] = useState(360)
  const [splitTimelineHeight, setSplitTimelineHeight] = useState(288)
  const [resizingDrawer, setResizingDrawer] = useState(false)
  const [zoom, setZoom] = useState<ZoomMode>(() => (duration > 35 ? 24 : "fit"))
  const [viewportWidth, setViewportWidth] = useState(720)
  const [internalRange, setInternalRange] = useState<SelectedRange | null>(null)
  const isControlledRange = onSelectedRangeChange !== undefined
  const range = isControlledRange ? (selectedRange ?? null) : internalRange
  const setRange = useCallback(
    (next: SelectedRange | null) => {
      if (isControlledRange) onSelectedRangeChange(next)
      else setInternalRange(next)
    },
    [isControlledRange, onSelectedRangeChange],
  )
  const [previewingRange, setPreviewingRange] = useState(false)
  const [pendingTarget, setPendingTarget] = useState<TimelineAnnotationTarget | null>(null)
  const [hoverSeconds, setHoverSeconds] = useState<number | null>(null)
  const [hoveredKf, setHoveredKf] = useState<TimelineKeyframe | null>(null)
  const [wordRangeAnchor, setWordRangeAnchor] = useState<number | null>(null)
  const wordDragRef = useRef<{
    anchorIdx: number
    dragged: boolean
    latestRange: SelectedRange | null
  } | null>(null)
  const suppressWordClickRef = useRef(false)
  const activeWordElRef = useRef<HTMLButtonElement | null>(null)
  const autoZoomedRef = useRef(false)

  const scrollRef = useRef<HTMLDivElement>(null)
  const railRef = useRef<HTMLDivElement>(null)
  const dragModeRef = useRef<
    | { kind: "create"; pointerId: number; anchorSeconds: number; startX: number; dragged: boolean }
    | { kind: "start"; pointerId: number; end: number }
    | { kind: "end"; pointerId: number; start: number }
    | null
  >(null)

  useEffect(() => {
    if (autoZoomedRef.current || duration <= 0) return
    autoZoomedRef.current = true
    if (duration > 35) setZoom(24)
  }, [duration])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const sync = () => {
      if (el.clientWidth > 0) setViewportWidth(el.clientWidth)
    }
    sync()
    if (typeof ResizeObserver === "undefined") return
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => ro.disconnect()
  }, [desktopView, isMobile, isVerticalSplit])

  const trackWidthPx = useMemo(() => {
    if (zoom === "fit" || duration <= 0) return Math.max(viewportWidth, 320)
    return Math.max(viewportWidth, Math.round(duration * zoom))
  }, [zoom, duration, viewportWidth])

  useEffect(() => {
    const timelineVisible = isVerticalSplit || isDeckBottom || (!isMobile && !isInspectorOnly && desktopView === "timeline")
    if (!timelineVisible || zoom === "fit" || duration <= 0) return
    const el = scrollRef.current
    if (!el || dragModeRef.current) return
    const playheadX = (currentSeconds / duration) * trackWidthPx
    const viewLeft = el.scrollLeft
    const viewRight = viewLeft + el.clientWidth
    const margin = Math.min(120, el.clientWidth * 0.2)
    if (playheadX < viewLeft + margin || playheadX > viewRight - margin) {
      el.scrollLeft = Math.max(0, playheadX - el.clientWidth * 0.4)
    }
  }, [currentSeconds, duration, trackWidthPx, zoom, isMobile, desktopView, isVerticalSplit])

  useEffect(() => {
    if (!previewingRange || !range) return
    if (!playing) {
      setPreviewingRange(false)
      return
    }
    if (currentSeconds >= range.end - 0.05) {
      onPause()
      onSeek(range.end)
      setPreviewingRange(false)
    }
  }, [previewingRange, range, playing, currentSeconds, onPause, onSeek])

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return
      if (pendingTarget) {
        setPendingTarget(null)
      } else if (range) {
        setRange(null)
        setPreviewingRange(false)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [pendingTarget, range])

  const clipDisplayName = useCallback(
    (clip: TimelineVisualClip) =>
      clip.label || t(`workbench.timeline.clipKinds.${clip.kindFallback}`),
    [t],
  )

  const keyframeClipName = useCallback(
    (kf: TimelineKeyframe) => {
      if (kf.clipLabel) return kf.clipLabel
      const owner = data.visualClips.find((c) => c.clipId === kf.clipId)
      return owner ? clipDisplayName(owner) : t("workbench.timeline.clipKinds.motion")
    },
    [data.visualClips, clipDisplayName, t],
  )

  const roleLabel = useCallback(
    (role: string) => t(`workbench.timeline.actRoles.${role}`, { defaultValue: role }),
    [t],
  )

  const vacuumLabel = useCallback(
    (mode: string) => t(`workbench.timeline.vacuumModes.${mode}`, { defaultValue: mode }),
    [t],
  )

  const pendingMetaLabel = useMemo(() => {
    if (!pendingTarget) return ""
    switch (pendingTarget.kind) {
      case "range": {
        const span = formatTimeRange(pendingTarget.start, pendingTarget.end)
        return pendingTarget.snippet ? `${span} · 「${pendingTarget.snippet}」` : span
      }
      case "word":
        return `${formatCitationTimestamp(pendingTarget.word.start)} · 「${pendingTarget.word.text.trim()}」`
      case "keyframe": {
        const name = pendingTarget.displayLabel || keyframeClipName(pendingTarget.keyframe)
        return `${formatCitationTimestamp(pendingTarget.keyframe.atSeconds)} · ◆ ${name} · ${pendingTarget.keyframe.property}`
      }
      case "clip": {
        const name = pendingTarget.displayLabel || clipDisplayName(pendingTarget.clip)
        return `${formatTimeRange(pendingTarget.clip.start, pendingTarget.clip.end)} · ${name}`
      }
      case "music_act":
        return `${formatTimeRange(pendingTarget.act.start, pendingTarget.act.end)} · ${pendingTarget.roleLabel}`
      case "vacuum":
        return `${formatTimeRange(pendingTarget.vacuum.start, pendingTarget.vacuum.end)} · ${pendingTarget.modeLabel}`
      case "sfx": {
        const name = pendingTarget.displayLabel || pendingTarget.sfx.label || t("workbench.timeline.clipKinds.sfx")
        return `${formatCitationTimestamp(pendingTarget.sfx.start)} · ${name}`
      }
    }
  }, [pendingTarget, keyframeClipName, clipDisplayName, t])

  const clipRows = useMemo(() => packStaircaseRows(data.visualClips, 3), [data.visualClips])
  const curvePaths = useMemo(() => buildCurvePaths(data.energyCurve), [data.energyCurve])
  const rulerTicks = useMemo(
    () => computeRulerTicks(duration, trackWidthPx),
    [duration, trackWidthPx],
  )
  const activeMoment = useMemo(
    () => activeElementsAtTime(data, currentSeconds),
    [data, currentSeconds],
  )
  const vuLevel = useMemo(
    () => sampleLevelAtTime(data, currentSeconds, liveAudioLevels, playing),
    [data, currentSeconds, liveAudioLevels, playing],
  )

  const activeWordIndex = useMemo(() => {
    if (!data.words.length) return -1
    return data.words.findIndex(
      (w) => currentSeconds >= w.start - 0.04 && currentSeconds <= w.end + 0.06,
    )
  }, [data.words, currentSeconds])

  const tickerWords = useMemo(() => {
    if (!data.words.length) return []
    const center =
      activeWordIndex >= 0
        ? activeWordIndex
        : Math.max(
            0,
            data.words.findIndex((w) => w.start >= currentSeconds),
          )
    const start = Math.max(0, center - 10)
    const end = Math.min(data.words.length, start + 30)
    return data.words.slice(start, end).map((word, offset) => ({
      word,
      index: start + offset,
    }))
  }, [data.words, activeWordIndex, currentSeconds])

  const secondsAtClientX = (clientX: number): number => {
    const el = railRef.current
    if (!el || duration <= 0) return 0
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0) return 0
    return clamp(((clientX - rect.left) / rect.width) * duration, 0, duration)
  }

  const handleRailPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (duration <= 0 || (event.pointerType === "mouse" && event.button !== 0)) return
    const targetEl = event.target as HTMLElement | null
    if (targetEl?.closest("[data-timeline-interactive='true']")) return
    const tSec = secondsAtClientX(event.clientX)
    dragModeRef.current = {
      kind: "create",
      pointerId: event.pointerId,
      anchorSeconds: tSec,
      startX: event.clientX,
      dragged: false,
    }
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }

  const handleHandlePointerDown = (
    kind: "start" | "end",
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (!range || duration <= 0) return
    event.stopPropagation()
    event.preventDefault()
    onPause()
    setPreviewingRange(false)
    dragModeRef.current =
      kind === "start"
        ? { kind: "start", pointerId: event.pointerId, end: range.end }
        : { kind: "end", pointerId: event.pointerId, start: range.start }
    railRef.current?.setPointerCapture?.(event.pointerId)
  }

  const handleRailPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const tSec = secondsAtClientX(event.clientX)
    setHoverSeconds(tSec)
    const drag = dragModeRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    if (drag.kind === "create") {
      if (!drag.dragged && Math.abs(event.clientX - drag.startX) < DRAG_THRESHOLD_PX) {
        return
      }
      if (!drag.dragged) {
        onPause()
        setPreviewingRange(false)
        setPendingTarget(null)
      }
      drag.dragged = true
      const a = Math.min(drag.anchorSeconds, tSec)
      const b = Math.max(drag.anchorSeconds, tSec)
      if (b - a >= MIN_RANGE_SECONDS) {
        setRange({ start: a, end: b })
        onSeek(tSec)
      }
      return
    }
    if (drag.kind === "start") {
      const nextStart = clamp(tSec, 0, Math.max(0, drag.end - MIN_RANGE_SECONDS))
      setRange({ start: nextStart, end: drag.end })
      onSeek(nextStart)
      return
    }
    if (drag.kind === "end") {
      const nextEnd = clamp(tSec, Math.min(duration, drag.start + MIN_RANGE_SECONDS), duration)
      setRange({ start: drag.start, end: nextEnd })
      onSeek(nextEnd)
    }
  }

  const handleRailPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragModeRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    dragModeRef.current = null
    if (railRef.current?.hasPointerCapture?.(event.pointerId)) {
      railRef.current.releasePointerCapture(event.pointerId)
    }
    if (drag.kind === "create") {
      if (!drag.dragged) {
        setPreviewingRange(false)
        onSeek(drag.anchorSeconds)
      } else {
        const endSec = secondsAtClientX(event.clientX)
        const a = Math.min(drag.anchorSeconds, endSec)
        const b = Math.max(drag.anchorSeconds, endSec)
        if (b - a >= MIN_RANGE_SECONDS) {
          setRange({ start: a, end: b })
        }
      }
    }
  }

  const handleVerticalResizeDown = (
    currentH: number,
    setH: (next: number) => void,
    minH: number,
    maxH: number,
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (event.button !== 0 || isMobile) return
    event.preventDefault()
    const startY = event.clientY
    setResizingDrawer(true)
    const onMove = (e: PointerEvent) => {
      setH(Math.round(clamp(currentH + (startY - e.clientY), minH, maxH)))
    }
    const onUp = () => {
      setResizingDrawer(false)
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onUp)
      window.removeEventListener("pointercancel", onUp)
    }
    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", onUp)
    window.addEventListener("pointercancel", onUp)
  }

  const dropQuickRange = () => {
    if (duration <= 0) return
    onPause()
    setPreviewingRange(false)
    const span = Math.min(6, Math.max(1.5, duration * 0.14))
    const start = clamp(currentSeconds - span * 0.35, 0, Math.max(0, duration - MIN_RANGE_SECONDS))
    const end = clamp(start + span, Math.min(duration, start + MIN_RANGE_SECONDS), duration)
    setRange({ start, end })
  }

  const stepZoom = (dir: -1 | 1) => {
    const idx = ZOOM_STEPS.indexOf(zoom)
    const nextIdx = clamp(idx + dir, 0, ZOOM_STEPS.length - 1)
    setZoom(ZOOM_STEPS[nextIdx])
  }

  const togglePreviewRange = () => {
    if (!range) return
    if (previewingRange && playing) {
      onPause()
      setPreviewingRange(false)
      return
    }
    onSeek(range.start)
    setPreviewingRange(true)
    onPlay()
  }

  const openNoteForTarget = (target: TimelineAnnotationTarget, seekTo?: number) => {
    onPause()
    setPreviewingRange(false)
    if (typeof seekTo === "number") onSeek(seekTo)
    setPendingTarget(target)
  }

  const commitWordSpan = (idxA: number, idxB: number, openNote = false): SelectedRange | null => {
    const lo = Math.min(idxA, idxB)
    const hi = Math.max(idxA, idxB)
    const slice = data.words.slice(lo, hi + 1)
    if (!slice.length) return null
    const start = slice[0].start
    const end = slice[slice.length - 1].end
    const snippet = slice.map((w) => w.text).join("").trim().slice(0, 32)
    const nextRange: SelectedRange = { start, end, snippet }
    onPause()
    onSeek(start)
    setRange(nextRange)
    setWordRangeAnchor(null)
    if (openNote) {
      setPendingTarget({ kind: "range", ...nextRange })
    }
    return nextRange
  }

  const finishWordDrag = () => {
    const wd = wordDragRef.current
    wordDragRef.current = null
    if (wd?.dragged && wd.latestRange) {
      suppressWordClickRef.current = true
      openNoteForTarget({ kind: "range", ...wd.latestRange }, wd.latestRange.start)
    }
  }

  const handleWordClick = (word: TimelineWord, index: number, shiftKey: boolean) => {
    if (suppressWordClickRef.current) {
      suppressWordClickRef.current = false
      return
    }
    if (wordRangeAnchor !== null && wordRangeAnchor !== index) {
      commitWordSpan(wordRangeAnchor, index, true)
      return
    }
    if (shiftKey && activeWordIndex >= 0 && activeWordIndex !== index) {
      commitWordSpan(activeWordIndex, index, true)
      return
    }
    onSeek(word.start)
    setWordRangeAnchor(null)
  }

  useEffect(() => {
    if (!playing || activeWordIndex < 0) return
    const el = activeWordElRef.current
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({
        block: "nearest",
        behavior: prefersReducedMotion ? "auto" : "smooth",
      })
    }
  }, [playing, activeWordIndex, prefersReducedMotion])

  const renderTranscriptFlow = () => {
    if (loading) {
      return (
        <div className="flex flex-1 items-center justify-center py-6">
          <Spinner size={16} label={t("common.loading")} />
        </div>
      )
    }

    const hasScenes = data.scenes.length > 0
    const hasWords = data.words.length > 0

    if (!hasScenes && !hasWords) {
      return (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 py-6 text-center text-xs text-muted-foreground">
          <p>{t("workbench.timeline.emptyTranscript")}</p>
          {duration > 0 ? (
            <Button size="sm" variant="secondary" onClick={dropQuickRange}>
              {t("workbench.timeline.selectSegment")}
            </Button>
          ) : null}
        </div>
      )
    }

    const groups = hasScenes
      ? data.scenes.map((scene) => ({
          id: scene.sceneId,
          number: scene.number,
          title: scene.label || t("workbench.timeline.sceneFallback", { number: scene.number }),
          start: scene.start,
          end: scene.end,
          narration: scene.narration,
          words: data.words
            .map((word, idx) => ({ word, idx }))
            .filter(({ word }) => {
              const mid = (word.start + word.end) / 2
              return mid >= scene.start && mid < scene.end
            }),
        }))
      : [
          {
            id: "all-words",
            number: 1,
            title: t("workbench.timeline.transcriptTab"),
            start: 0,
            end: duration,
            narration: "",
            words: data.words.map((word, idx) => ({ word, idx })),
          },
        ]

    return (
      <div
        className="flex-1 divide-y divide-border-subtle overflow-y-auto px-3.5 py-1 thin-scroll"
        onPointerUp={finishWordDrag}
        onPointerLeave={() => {
          if (wordDragRef.current?.dragged) finishWordDrag()
          else wordDragRef.current = null
        }}
      >
        {groups.map((group) => {
          const isCurrentScene = currentSeconds >= group.start && currentSeconds <= group.end
          return (
            <div
              key={group.id}
              className="group relative py-2.5 pl-3 transition-colors"
            >
              <span
                aria-hidden="true"
                className={cn(
                  "pointer-events-none absolute top-3 bottom-3 left-0 w-0.5 rounded-full transition-colors",
                  isCurrentScene ? "bg-foreground" : "bg-transparent group-hover:bg-border-strong",
                )}
              />

              <div className="mb-1 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onSeek(group.start)}
                  className={cn(
                    "flex min-w-0 items-center gap-1.5 text-left text-xs transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring",
                    isCurrentScene ? "text-foreground" : "text-muted-foreground",
                  )}
                >
                  <span className="shrink-0 font-mono tabular-nums opacity-75">
                    {formatClockSeconds(group.start)}
                  </span>
                  <span className="truncate font-medium">{group.title}</span>
                </button>
                <div className="shrink-0 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 focus-within:opacity-100">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      const nextRange: SelectedRange = {
                        start: group.start,
                        end: group.end,
                        snippet: group.title,
                      }
                      setRange(nextRange)
                      openNoteForTarget({ kind: "range", ...nextRange }, group.start)
                    }}
                  >
                    {t("workbench.timeline.annotateThis")}
                  </Button>
                </div>
              </div>

              {group.words.length > 0 ? (
                <div
                  className={cn(
                    "flex flex-wrap items-baseline text-sm leading-7 select-none transition-colors",
                    isCurrentScene ? "text-foreground" : "text-foreground/75",
                  )}
                >
                  {group.words.map(({ word, idx }, pos) => {
                    const nextWord = group.words[pos + 1]?.word.text
                    const isActive = idx === activeWordIndex
                    const inRange =
                      range != null && word.end > range.start + 0.02 && word.start < range.end - 0.02
                    const isAnchor = wordRangeAnchor === idx
                    return (
                      <button
                        key={`${idx}:${word.start}`}
                        ref={isActive ? activeWordElRef : undefined}
                        type="button"
                        data-timeline-word-idx={idx}
                        onPointerDown={(e) => {
                          if (e.pointerType === "mouse" && e.button === 0) {
                            suppressWordClickRef.current = false
                            wordDragRef.current = { anchorIdx: idx, dragged: false, latestRange: null }
                          }
                        }}
                        onPointerEnter={() => {
                          const wd = wordDragRef.current
                          if (wd && wd.anchorIdx !== idx) {
                            wd.dragged = true
                            wd.latestRange = commitWordSpan(wd.anchorIdx, idx, false)
                          }
                        }}
                        onClick={(e) => handleWordClick(word, idx, e.shiftKey)}
                        onDoubleClick={() => openNoteForTarget({ kind: "word", word }, word.start)}
                        className={cn(
                          "cursor-pointer rounded-sm px-[1px] transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                          needsTrailingSpace(word.text, nextWord) && "mr-1",
                          isActive
                            ? "bg-foreground px-0.5 text-background"
                            : inRange || isAnchor
                              ? "bg-accent text-foreground underline decoration-foreground/50 underline-offset-4"
                              : "hover:bg-accent",
                        )}
                      >
                        {word.text}
                      </button>
                    )
                  })}
                </div>
              ) : group.narration ? (
                <p className="text-sm leading-relaxed text-muted-foreground">{group.narration}</p>
              ) : null}
            </div>
          )
        })}
      </div>
    )
  }

  const renderActiveCraftPanel = () => {
    const { activeScene, activeClips, nearbyKeyframes, activeMusicAct, activeVacuum, nearbySfx } =
      activeMoment
    const stamp = formatCitationTimestamp(currentSeconds)

    return (
      <div className="flex-1 space-y-2 overflow-y-auto px-3 py-2.5 thin-scroll">
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span className="font-mono tabular-nums">
            {t("workbench.timeline.momentAt", { time: stamp })}
          </span>
          {visibleStylePreset ? (
            <span className="inline-flex items-center gap-1 rounded-md border border-subtle bg-muted px-2 py-0.5 text-xs text-foreground">
              <Palette className="size-3 text-muted-foreground" />
              <span className="max-w-36 truncate">{visibleStylePreset}</span>
            </span>
          ) : null}
        </div>

        {activeScene ? (
          <button
            type="button"
            onClick={() =>
              openNoteForTarget(
                {
                  kind: "range",
                  start: activeScene.start,
                  end: activeScene.end,
                  snippet: activeScene.label || undefined,
                },
                activeScene.start,
              )
            }
            className="flex min-h-11 w-full items-center justify-between gap-2 rounded-lg border border-subtle bg-muted px-3 py-2 text-left text-xs text-foreground transition-colors hover:border-strong"
          >
            <div className="flex min-w-0 items-center gap-2">
              <Film className="size-3.5 shrink-0 text-muted-foreground" />
              <div className="min-w-0">
                <div className="truncate font-medium">
                  {activeScene.label ||
                    t("workbench.timeline.sceneFallback", { number: activeScene.number })}
                </div>
                <div className="font-mono text-xs tabular-nums text-muted-foreground">
                  {formatTimeRange(activeScene.start, activeScene.end)}
                </div>
              </div>
            </div>
            <MessageSquarePlus className="size-3.5 shrink-0 text-muted-foreground" />
          </button>
        ) : null}

        {nearbyKeyframes.map((kf) => {
          const name = keyframeClipName(kf)
          return (
            <button
              key={kf.id}
              type="button"
              onClick={() =>
                openNoteForTarget({ kind: "keyframe", keyframe: kf, displayLabel: name }, kf.atSeconds)
              }
              className="flex min-h-11 w-full items-center justify-between gap-2 rounded-lg border border-subtle bg-card px-3 py-2 text-left text-xs text-foreground transition-colors hover:border-strong"
            >
              <div className="flex min-w-0 items-center gap-2">
                <span className="size-2 shrink-0 rotate-45 bg-foreground" aria-hidden="true" />
                <div className="min-w-0">
                  <div className="truncate font-medium">
                    {name} · {kf.property}
                  </div>
                  <div className="font-mono text-xs tabular-nums text-muted-foreground">
                    {formatCitationTimestamp(kf.atSeconds)} · {kf.easing}
                  </div>
                </div>
              </div>
              <MessageSquarePlus className="size-3.5 shrink-0 text-muted-foreground" />
            </button>
          )
        })}

        {activeClips.map((clip) => {
          const name = clipDisplayName(clip)
          return (
            <button
              key={clip.clipId}
              type="button"
              onClick={() => openNoteForTarget({ kind: "clip", clip, displayLabel: name }, clip.start)}
              className="flex min-h-11 w-full items-center justify-between gap-2 rounded-lg border border-subtle bg-card px-3 py-2 text-left text-xs text-foreground transition-colors hover:border-strong"
            >
              <div className="flex min-w-0 items-center gap-2">
                <Sparkles className="size-3.5 shrink-0 text-muted-foreground" />
                <div className="min-w-0">
                  <div className="truncate font-medium">{name}</div>
                  <div className="font-mono text-xs tabular-nums text-muted-foreground">
                    {formatTimeRange(clip.start, clip.end)}
                  </div>
                </div>
              </div>
              <MessageSquarePlus className="size-3.5 shrink-0 text-muted-foreground" />
            </button>
          )
        })}

        {activeMusicAct ? (
          <button
            type="button"
            onClick={() =>
              openNoteForTarget(
                { kind: "music_act", act: activeMusicAct, roleLabel: roleLabel(activeMusicAct.role) },
                activeMusicAct.start,
              )
            }
            className="flex w-full flex-col gap-2 rounded-lg border border-subtle bg-card px-3 py-2 text-left text-xs text-foreground transition-colors hover:border-strong"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <Music2 className="size-3.5 shrink-0 text-muted-foreground" />
                <div className="min-w-0">
                  <div className="truncate font-medium">
                    {roleLabel(activeMusicAct.role)}
                    {data.bpm ? ` · ${data.bpm} BPM` : ""}
                  </div>
                  <div className="font-mono text-xs tabular-nums text-muted-foreground">
                    {formatTimeRange(activeMusicAct.start, activeMusicAct.end)}
                  </div>
                </div>
              </div>
              <MessageSquarePlus className="size-3.5 shrink-0 text-muted-foreground" />
            </div>

            {/* DAW 4-stem balance micro-bars when available */}
            {typeof activeMusicAct.drums === "number" ||
            typeof activeMusicAct.bass === "number" ||
            typeof activeMusicAct.melodic === "number" ? (
              <div className="grid grid-cols-3 gap-2 pt-0.5">
                {[
                  { label: t("workbench.timeline.stemDrums"), val: activeMusicAct.drums ?? 0 },
                  { label: t("workbench.timeline.stemBass"), val: activeMusicAct.bass ?? 0 },
                  { label: t("workbench.timeline.stemMelodic"), val: activeMusicAct.melodic ?? 0 },
                ].map((stem) => (
                  <div key={stem.label} className="space-y-1">
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                      <span>{stem.label}</span>
                      <span className="font-mono tabular-nums">{Math.round(stem.val * 100)}%</span>
                    </div>
                    <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full rounded-full bg-foreground"
                        style={{ width: `${clamp((stem.val / 1.2) * 100, 0, 100)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
          </button>
        ) : null}

        {activeVacuum ? (
          <button
            type="button"
            onClick={() =>
              openNoteForTarget(
                { kind: "vacuum", vacuum: activeVacuum, modeLabel: vacuumLabel(activeVacuum.mode) },
                activeVacuum.start,
              )
            }
            className="flex min-h-11 w-full items-center justify-between gap-2 rounded-lg border border-dashed border-strong bg-card px-3 py-2 text-left text-xs text-foreground"
          >
            <div className="flex min-w-0 items-center gap-2">
              <AudioLines className="size-3.5 shrink-0 text-muted-foreground" />
              <div className="min-w-0">
                <div className="truncate font-medium">{vacuumLabel(activeVacuum.mode)}</div>
                <div className="font-mono text-xs tabular-nums text-muted-foreground">
                  {formatTimeRange(activeVacuum.start, activeVacuum.end)}
                </div>
              </div>
            </div>
            <MessageSquarePlus className="size-3.5 shrink-0 text-muted-foreground" />
          </button>
        ) : null}

        {nearbySfx.map((sfx) => {
          const name = sfx.label || t("workbench.timeline.clipKinds.sfx")
          return (
            <button
              key={sfx.clipId}
              type="button"
              onClick={() => openNoteForTarget({ kind: "sfx", sfx, displayLabel: name }, sfx.start)}
              className="flex min-h-11 w-full items-center justify-between gap-2 rounded-lg border border-subtle bg-card px-3 py-2 text-left text-xs text-foreground transition-colors hover:border-strong"
            >
              <div className="flex min-w-0 items-center gap-2">
                <AudioLines className="size-3.5 shrink-0 text-muted-foreground" />
                <div className="min-w-0">
                  <div className="truncate font-medium">{name}</div>
                  <div className="font-mono text-xs tabular-nums text-muted-foreground">
                    {formatCitationTimestamp(sfx.start)}
                  </div>
                </div>
              </div>
              <MessageSquarePlus className="size-3.5 shrink-0 text-muted-foreground" />
            </button>
          )
        })}

        {!activeScene &&
        activeClips.length === 0 &&
        nearbyKeyframes.length === 0 &&
        !activeMusicAct &&
        nearbySfx.length === 0 ? (
          <p className="py-4 text-center text-xs text-muted-foreground">
            {t("workbench.timeline.emptyMoment")}
          </p>
        ) : null}
      </div>
    )
  }

  const hasVisualLane = data.visualClips.length > 0 || data.keyframes.length > 0
  const hasSoundLane =
    data.energyCurve.length > 0 ||
    data.musicActs.length > 0 ||
    data.vacuums.length > 0 ||
    data.sfxHits.length > 0 ||
    data.beats.length > 0

  const rowPitchPx = 30
  const motionLaneHeightPx = Math.max(36, clipRows.length * rowPitchPx + 6)
  const beatStep = data.beats.length > 200 ? Math.ceil(data.beats.length / 200) : 1
  const visibleBeats = beatStep === 1 ? data.beats : data.beats.filter((_, i) => i % beatStep === 0)
  const zoomIndex = ZOOM_STEPS.indexOf(zoom)

  const renderTimelineToolbarRight = () => (
    <div className="flex shrink-0 items-center gap-1">
      {range ? (
        <>
          <span
            data-slot="timeline-range-readout"
            className="font-mono text-xs tabular-nums text-foreground"
          >
            {formatTimeRange(range.start, range.end)}
          </span>
          <IconButton
            size="sm"
            variant="ghost"
            icon={previewingRange && playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
            label={t(previewingRange && playing ? "workbench.player.live.pause" : "workbench.timeline.previewRange")}
            onClick={togglePreviewRange}
          />
          <Button
            size="sm"
            variant="primary"
            onClick={() => openNoteForTarget({ kind: "range", ...range })}
          >
            {t("workbench.timeline.annotateRange")}
          </Button>
          <IconButton
            size="sm"
            variant="ghost"
            icon={<X className="size-3.5" />}
            label={t("workbench.player.cancelRange")}
            onClick={() => {
              setRange(null)
              setPreviewingRange(false)
            }}
          />
        </>
      ) : (
        <>
          {!isMobile && (isVerticalSplit || desktopView === "timeline") && duration > 0 ? (
            <div className="mr-1 flex items-center gap-0.5">
              <IconButton
                size="sm"
                variant="ghost"
                icon={<MinusCircle className="size-3.5" />}
                label={t("workbench.timeline.zoomOut")}
                disabled={zoomIndex <= 0}
                onClick={() => stepZoom(-1)}
              />
              <IconButton
                size="sm"
                variant="ghost"
                icon={<Maximize2 className="size-3.5" />}
                label={t("workbench.timeline.zoomFit")}
                pressed={zoom === "fit"}
                onClick={() => setZoom("fit")}
              />
              <IconButton
                size="sm"
                variant="ghost"
                icon={<Plus className="size-3.5" />}
                label={t("workbench.timeline.zoomIn")}
                disabled={zoomIndex >= ZOOM_STEPS.length - 1}
                onClick={() => stepZoom(1)}
              />
            </div>
          ) : null}
          {duration > 0 ? (
            <Button size="sm" variant="secondary" onClick={dropQuickRange}>
              {t("workbench.timeline.selectSegment")}
            </Button>
          ) : null}
          {!isVerticalSplit && onClose ? (
            <IconButton
              size="sm"
              variant="ghost"
              icon={<X className="size-3.5" />}
              label={t("workbench.timeline.collapse")}
              onClick={onClose}
            />
          ) : null}
        </>
      )}
    </div>
  )

  const renderTimelineCanvas = (showWordTicker: boolean, stretchSoundLane = false) =>
    loading ? (
      <div className="flex flex-1 items-center justify-center py-8">
        <Spinner size={16} label={t("common.loading")} />
      </div>
    ) : (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex min-h-0 flex-1 overflow-y-auto px-3 pt-2 pb-1.5 thin-scroll">
          {/* Fixed left lane headers */}
          <div
            className={cn(
              "flex w-14 shrink-0 flex-col gap-2 pr-2 pt-6 text-xs text-muted-foreground select-none",
              stretchSoundLane && "min-h-full",
            )}
          >
            <span className="flex h-8 shrink-0 items-center truncate">{t("workbench.timeline.laneStory")}</span>
            {hasVisualLane ? (
              <span
                style={{ height: motionLaneHeightPx }}
                className="flex shrink-0 items-center truncate"
              >
                {t("workbench.timeline.laneMotion")}
              </span>
            ) : null}
            {hasSoundLane ? (
              <span
                className={cn(
                  "flex items-center truncate",
                  stretchSoundLane ? "min-h-16 flex-1" : "h-14 shrink-0",
                )}
              >
                {t("workbench.timeline.laneSound")}
              </span>
            ) : null}
          </div>

          {/* Horizontally scrollable zoomable timeline surface */}
          <div ref={scrollRef} className="min-w-0 flex-1 overflow-x-auto pb-1.5 thin-scroll">
            <div
              ref={railRef}
              data-slot="semantic-timeline-rail"
              style={{ width: zoom === "fit" ? "100%" : `${trackWidthPx}px` }}
              onPointerDown={handleRailPointerDown}
              onPointerMove={handleRailPointerMove}
              onPointerUp={handleRailPointerUp}
              onPointerLeave={() => {
                setHoverSeconds(null)
                setHoveredKf(null)
              }}
              className={cn(
                "relative flex cursor-crosshair flex-col gap-2 select-none",
                stretchSoundLane && "min-h-full",
              )}
            >
              {/* Real timecode ruler with evenly spaced major ticks */}
              <div className="relative h-5 border-b border-subtle">
                {duration > 0 &&
                  rulerTicks.map((tick) => (
                    <div
                      key={tick}
                      style={{ left: pct(tick, duration) }}
                      className="pointer-events-none absolute inset-y-0 flex flex-col justify-between"
                    >
                      <span className="pl-1 font-mono text-xs leading-none tabular-nums text-muted-foreground">
                        {formatClockSeconds(tick)}
                      </span>
                      <span className="h-1.5 w-px bg-border-strong" />
                    </div>
                  ))}
              </div>

              {/* Subtle vertical ruler gridlines spanning lanes */}
              {duration > 0 ? (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 top-5 bottom-0"
                >
                  {rulerTicks.slice(1).map((tick) => (
                    <span
                      key={tick}
                      style={{ left: pct(tick, duration) }}
                      className="absolute inset-y-0 w-px bg-border-subtle opacity-60"
                    />
                  ))}
                </div>
              ) : null}

              {/* Lane 1: Story scenes */}
              <div
                data-slot="timeline-lane-story"
                className="relative h-8 w-full overflow-hidden rounded-md border border-subtle bg-muted"
              >
                {data.scenes.length > 0 && duration > 0 ? (
                  data.scenes.map((scene) => {
                    const left = pct(scene.start, duration)
                    const width = pct(scene.end - scene.start, duration)
                    const isActive = currentSeconds >= scene.start && currentSeconds <= scene.end
                    const title =
                      scene.label || t("workbench.timeline.sceneFallback", { number: scene.number })
                    return (
                      <div
                        key={scene.sceneId}
                        title={`${String(scene.number).padStart(2, "0")} ${title} (${formatTimeRange(scene.start, scene.end)})`}
                        onDoubleClick={(e) => {
                          e.stopPropagation()
                          setRange({
                            start: scene.start,
                            end: scene.end,
                            snippet: title,
                          })
                          onSeek(scene.start)
                        }}
                        style={{ left, width }}
                        className={cn(
                          "absolute inset-y-0 flex items-center gap-1.5 overflow-hidden border-r border-subtle px-2 text-xs transition-colors",
                          isActive ? "bg-card text-foreground" : "text-muted-foreground",
                        )}
                      >
                        <span className="shrink-0 font-mono tabular-nums opacity-65">
                          {String(scene.number).padStart(2, "0")}
                        </span>
                        <span className="truncate">{title}</span>
                      </div>
                    )
                  })
                ) : (
                  <div className="flex h-full items-center px-2.5 text-xs text-muted-foreground">
                    {t("workbench.timeline.fullClip")}
                  </div>
                )}
              </div>

              {/* Lane 2: Staircase-stacked Visual Clips (base at bottom, accents rise upward) + ◆ Keyframes */}
              {hasVisualLane ? (
                <div
                  data-slot="timeline-lane-motion"
                  style={{ height: motionLaneHeightPx }}
                  className="relative w-full rounded-md border border-subtle bg-card"
                >
                  {duration > 0 &&
                    clipRows.map((row, rowIdx) => {
                      // Row 0 sits at the bottom; higher rows stack upward in a natural staircase silhouette.
                      const visualRowFromTop = clipRows.length - 1 - rowIdx
                      return row.map((clip) => {
                        const name = clipDisplayName(clip)
                        const span = Math.max(0.05, clip.end - clip.start)
                        return (
                          <div
                            key={clip.clipId}
                            style={{
                              left: pct(clip.start, duration),
                              width: `max(18px, ${pct(span, duration)})`,
                              top: `${visualRowFromTop * rowPitchPx + 3}px`,
                            }}
                            className={cn(
                              "absolute h-[26px] rounded-md border transition-colors hover:border-strong",
                              rowIdx > 0
                                ? "border-strong bg-accent"
                                : "border-subtle bg-muted",
                            )}
                          >
                            <button
                              type="button"
                              data-timeline-interactive="true"
                              title={`${name} (${formatTimeRange(clip.start, clip.end)})`}
                              onClick={(e) => {
                                e.stopPropagation()
                                openNoteForTarget(
                                  { kind: "clip", clip, displayLabel: name },
                                  clip.start,
                                )
                              }}
                              className="flex h-full w-full items-start overflow-hidden px-1.5 pt-0.5 text-left text-xs text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                            >
                              <span className="truncate leading-tight">{name}</span>
                            </button>

                            {clip.keyframes.map((kf) => {
                              const relPct = clamp(((kf.atSeconds - clip.start) / span) * 100, 4, 96)
                              return (
                                <button
                                  key={kf.id}
                                  type="button"
                                  data-timeline-interactive="true"
                                  data-slot="timeline-keyframe"
                                  aria-label={`${name} ${kf.property} ${formatCitationTimestamp(kf.atSeconds)}`}
                                  title={`◆ ${name} · ${kf.property} (${kf.easing}) @ ${formatCitationTimestamp(kf.atSeconds)}`}
                                  onPointerEnter={() => setHoveredKf(kf)}
                                  onPointerLeave={() => setHoveredKf(null)}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    openNoteForTarget(
                                      { kind: "keyframe", keyframe: kf, displayLabel: name },
                                      kf.atSeconds,
                                    )
                                  }}
                                  style={{ left: `${relPct}%` }}
                                  className="absolute -bottom-1 z-20 flex size-3.5 -translate-x-1/2 cursor-pointer items-center justify-center focus-visible:outline-2 focus-visible:outline-ring"
                                >
                                  <span className="size-2 rotate-45 border border-background bg-foreground transition-transform hover:scale-125 motion-reduce:transition-none" />
                                </button>
                              )
                            })}
                          </div>
                        )
                      })
                    })}
                </div>
              ) : null}

              {/* Lane 3: Emotion / Energy Curve + DAW 4-Stem Acts + Vacuums + Beats + SFX */}
              {hasSoundLane ? (
                <div
                  data-slot="timeline-lane-sound"
                  className={cn(
                    "relative w-full overflow-hidden rounded-md border border-subtle bg-card",
                    stretchSoundLane ? "min-h-16 flex-1" : "h-14 shrink-0",
                  )}
                >
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 top-[62%] border-t border-dashed border-subtle"
                  />

                  {curvePaths ? (
                    <svg
                      aria-hidden="true"
                      data-slot="emotion-energy-curve"
                      viewBox="0 0 100 36"
                      preserveAspectRatio="none"
                      className="pointer-events-none absolute inset-0 h-full w-full text-foreground"
                    >
                      <path d={curvePaths.area} fill="currentColor" opacity="0.14" />
                      <path
                        d={curvePaths.line}
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.25"
                        opacity="0.72"
                        vectorEffect="non-scaling-stroke"
                      />
                    </svg>
                  ) : null}

                  {duration > 0 &&
                    data.musicActs.map((act, idx) => (
                      <button
                        key={`${act.role}:${act.start}:${idx}`}
                        type="button"
                        data-timeline-interactive="true"
                        title={`${roleLabel(act.role)} (${formatTimeRange(act.start, act.end)})`}
                        onClick={(e) => {
                          e.stopPropagation()
                          setRange({ start: act.start, end: act.end, snippet: roleLabel(act.role) })
                          openNoteForTarget(
                            { kind: "music_act", act, roleLabel: roleLabel(act.role) },
                            act.start,
                          )
                        }}
                        style={{
                          left: pct(act.start, duration),
                          width: pct(act.end - act.start, duration),
                        }}
                        className="absolute top-0 flex h-5 items-center overflow-hidden border-r border-subtle px-1.5 text-left text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                      >
                        <span className="truncate leading-none">{roleLabel(act.role)}</span>
                      </button>
                    ))}

                  {duration > 0 &&
                    data.vacuums.map((vw, idx) => (
                      <button
                        key={`vw:${vw.start}:${idx}`}
                        type="button"
                        data-timeline-interactive="true"
                        data-slot="timeline-vacuum"
                        title={`${vacuumLabel(vw.mode)} (${formatTimeRange(vw.start, vw.end)})`}
                        onClick={(e) => {
                          e.stopPropagation()
                          openNoteForTarget(
                            { kind: "vacuum", vacuum: vw, modeLabel: vacuumLabel(vw.mode) },
                            vw.start,
                          )
                        }}
                        style={{
                          left: pct(vw.start, duration),
                          width: `max(6px, ${pct(vw.end - vw.start, duration)})`,
                        }}
                        className="absolute inset-y-0 z-10 border-x border-dashed border-foreground/50 bg-background/70 transition-colors hover:bg-background/85 focus-visible:outline-2 focus-visible:outline-ring"
                      />
                    ))}

                  {duration > 0 &&
                    visibleBeats.map((beat, idx) => (
                      <span
                        key={idx}
                        aria-hidden="true"
                        style={{ left: pct(beat, duration) }}
                        className="pointer-events-none absolute bottom-0 h-1.5 w-px bg-border-strong"
                      />
                    ))}

                  {duration > 0 &&
                    data.sfxHits.map((sfx) => {
                      const name = sfx.label || t("workbench.timeline.clipKinds.sfx")
                      return (
                        <button
                          key={sfx.clipId}
                          type="button"
                          data-timeline-interactive="true"
                          data-slot="timeline-sfx"
                          aria-label={`${name} ${formatCitationTimestamp(sfx.start)}`}
                          title={`${name} @ ${formatCitationTimestamp(sfx.start)}`}
                          onClick={(e) => {
                            e.stopPropagation()
                            openNoteForTarget({ kind: "sfx", sfx, displayLabel: name }, sfx.start)
                          }}
                          style={{ left: pct(sfx.start, duration) }}
                          className="absolute bottom-0.5 z-20 flex h-4 w-3 -translate-x-1/2 cursor-pointer items-end justify-center focus-visible:outline-2 focus-visible:outline-ring"
                        >
                          <span className="h-2.5 w-1 rounded-full bg-foreground" />
                        </button>
                      )
                    })}
                </div>
              ) : null}

              {/* Dual-handle range selection overlay spanning all lanes */}
              {range && duration > 0 ? (
                <div
                  data-slot="timeline-range-overlay"
                  className="pointer-events-none absolute inset-x-0 top-5 bottom-0 z-30"
                >
                  <div
                    style={{ width: pct(range.start, duration) }}
                    className="absolute inset-y-0 left-0 bg-background/60"
                  />
                  <div
                    style={{ left: pct(range.end, duration) }}
                    className="absolute inset-y-0 right-0 bg-background/60"
                  />
                  <div
                    style={{
                      left: pct(range.start, duration),
                      width: pct(range.end - range.start, duration),
                    }}
                    className="absolute inset-y-0 rounded-md border-y-2 border-foreground"
                  >
                    <div
                      role="slider"
                      tabIndex={0}
                      aria-label={t("workbench.timeline.rangeStartHandle")}
                      aria-valuemin={0}
                      aria-valuemax={Number(range.end.toFixed(2))}
                      aria-valuenow={Number(range.start.toFixed(2))}
                      data-timeline-interactive="true"
                      data-slot="range-handle-start"
                      onPointerDown={(e) => handleHandlePointerDown("start", e)}
                      onKeyDown={(e) => {
                        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return
                        e.preventDefault()
                        const delta = e.key === "ArrowLeft" ? -0.25 : 0.25
                        const next = clamp(range.start + delta, 0, Math.max(0, range.end - MIN_RANGE_SECONDS))
                        setRange({ ...range, start: next })
                        onSeek(next)
                      }}
                      className="pointer-events-auto absolute -left-1.5 inset-y-0 flex w-3 cursor-ew-resize items-center justify-center rounded-l-md bg-foreground focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      <span className="h-4 w-0.5 rounded-full bg-background" />
                    </div>
                    <div
                      role="slider"
                      tabIndex={0}
                      aria-label={t("workbench.timeline.rangeEndHandle")}
                      aria-valuemin={Number(range.start.toFixed(2))}
                      aria-valuemax={Number(duration.toFixed(2))}
                      aria-valuenow={Number(range.end.toFixed(2))}
                      data-timeline-interactive="true"
                      data-slot="range-handle-end"
                      onPointerDown={(e) => handleHandlePointerDown("end", e)}
                      onKeyDown={(e) => {
                        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return
                        e.preventDefault()
                        const delta = e.key === "ArrowLeft" ? -0.25 : 0.25
                        const next = clamp(range.end + delta, Math.min(duration, range.start + MIN_RANGE_SECONDS), duration)
                        setRange({ ...range, end: next })
                        onSeek(next)
                      }}
                      className="pointer-events-auto absolute -right-1.5 inset-y-0 flex w-3 cursor-ew-resize items-center justify-center rounded-r-md bg-foreground focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      <span className="h-4 w-0.5 rounded-full bg-background" />
                    </div>
                  </div>
                </div>
              ) : null}

              {/* Shared playhead hairline */}
              {duration > 0 ? (
                <div
                  aria-hidden="true"
                  data-slot="timeline-playhead"
                  style={{ left: pct(currentSeconds, duration) }}
                  className="pointer-events-none absolute top-4 bottom-0 z-40 w-px bg-foreground"
                >
                  <span className="absolute -top-0.5 -left-[3px] size-[7px] rounded-full bg-foreground" />
                </div>
              ) : null}
            </div>
          </div>

          {/* Monochrome Live Vertical VU Meter */}
          <div className="flex shrink-0 pt-6 pb-1">
            <TimelineVuMeter level={vuLevel} label={t("workbench.timeline.vuMeter")} />
          </div>
        </div>

        {/* Natural-spacing synced word-level subtitle ribbon (hidden in vertical-split where full Transcript sits above) */}
        {showWordTicker && tickerWords.length > 0 ? (
          <div
            data-slot="timeline-word-ticker"
            className="flex shrink-0 items-center border-t border-subtle px-3 py-1.5 text-xs"
          >
            <span className="w-14 shrink-0 pr-2 text-muted-foreground">
              {t("workbench.timeline.laneWords")}
            </span>
            <div className="flex min-w-0 flex-1 items-baseline overflow-x-auto whitespace-nowrap thin-scroll">
              {tickerWords.map(({ word, index }, pos) => {
                const nextWord = tickerWords[pos + 1]?.word.text
                const isActive = index === activeWordIndex
                return (
                  <button
                    key={`${index}:${word.start}`}
                    type="button"
                    onClick={(e) => handleWordClick(word, index, e.shiftKey)}
                    onDoubleClick={() => openNoteForTarget({ kind: "word", word }, word.start)}
                    title={`${formatCitationTimestamp(word.start)} · ${t("workbench.timeline.wordDoubleClickHint")}`}
                    className={cn(
                      "cursor-pointer rounded-sm px-[1px] py-0.5 transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                      needsTrailingSpace(word.text, nextWord) && "mr-1",
                      isActive
                        ? "bg-foreground px-0.5 text-background"
                        : "text-foreground hover:bg-accent",
                    )}
                  >
                    {word.text}
                  </button>
                )
              })}
            </div>
          </div>
        ) : null}
      </div>
    )

  /* Landscape Desktop Upper-Left: Live [Transcript | Active Craft] Inspector beside the Program Monitor */
  if (isInspectorOnly) {
    return (
      <motion.aside
        key="semantic-studio-inspector"
        aria-label={t("workbench.timeline.transcriptTab")}
        data-slot="semantic-studio-inspector"
        initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, x: -14, filter: "blur(6px)" }}
        animate={{ opacity: 1, x: 0, filter: "blur(0px)" }}
        exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, x: -14, filter: "blur(6px)" }}
        transition={prefersReducedMotion ? { duration: 0 } : { duration: 0.42, ease: AUI_EASE }}
        className="order-1 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden border-r border-subtle bg-background"
      >
        <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-subtle px-3">
          <SegmentedControl<SplitUpperView>
            size="sm"
            variant="underline"
            aria-label={t("workbench.timeline.transcriptTab")}
            value={splitUpperView}
            onChange={setSplitUpperView}
            options={[
              { value: "transcript", label: t("workbench.timeline.transcriptTab") },
              { value: "craft", label: t("workbench.timeline.craftTab") },
            ]}
          />
          {splitUpperView === "transcript" ? (
            <span className="truncate text-xs text-muted-foreground">
              {t("workbench.timeline.scriptHint")}
            </span>
          ) : visibleStylePreset ? (
            <span className="max-w-32 truncate font-mono text-xs text-muted-foreground">
              {visibleStylePreset}
            </span>
          ) : (
            <span className="font-mono text-xs tabular-nums text-muted-foreground">
              {formatCitationTimestamp(currentSeconds)}
            </span>
          )}
        </div>

        <AnimatePresence initial={false}>
          {pendingTarget ? (
            <TimelineNoteBar
              key="timeline-note-bar"
              metaLabel={pendingMetaLabel}
              isMobile={false}
              reducedMotion={prefersReducedMotion}
              onAddToComposer={(note) => {
                if (onCiteTarget(pendingTarget, note || undefined)) {
                  setPendingTarget(null)
                  setRange(null)
                }
              }}
              onSendDirect={
                onSendTargetDirect
                  ? (note) => {
                      if (onSendTargetDirect(pendingTarget, note)) {
                        setPendingTarget(null)
                        setRange(null)
                      }
                    }
                  : undefined
              }
              onCancel={() => setPendingTarget(null)}
            />
          ) : null}
        </AnimatePresence>

        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={splitUpperView}
            initial={prefersReducedMotion ? false : { opacity: 0, filter: "blur(5px)", scale: 0.99 }}
            animate={{ opacity: 1, filter: "blur(0px)", scale: 1 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, filter: "blur(5px)", scale: 1.008 }}
            transition={prefersReducedMotion ? { duration: 0 } : { duration: 0.22, ease: AUI_EASE }}
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            {splitUpperView === "transcript" ? renderTranscriptFlow() : renderActiveCraftPanel()}
          </motion.div>
        </AnimatePresence>
      </motion.aside>
    )
  }

  /* Landscape Desktop Lower Console: Full-width Semantic Timeline pulled right up beneath the snug upper deck */
  if (isDeckBottom) {
    return (
      <motion.section
        key="semantic-timeline-deck"
        aria-label={t("workbench.timeline.drawerLabel")}
        data-slot="semantic-timeline-drawer"
        data-layout="deck-bottom"
        initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={prefersReducedMotion ? { duration: 0 } : { duration: 0.36, ease: AUI_EASE }}
        className="relative flex min-h-0 flex-1 flex-col overflow-hidden border-t border-subtle bg-background"
      >
        {onResizeUpperPointerDown ? (
          <div
            role="separator"
            aria-orientation="horizontal"
            aria-label={t("workbench.timeline.resizeDrawer")}
            onPointerDown={onResizeUpperPointerDown}
            className="absolute inset-x-0 -top-1 z-30 h-2 cursor-row-resize transition-colors hover:bg-foreground/15"
          />
        ) : null}

        <motion.div
          initial={prefersReducedMotion ? false : { opacity: 0, y: 10, filter: "blur(6px)", scale: 0.992 }}
          animate={{ opacity: 1, y: 0, filter: "blur(0px)", scale: 1 }}
          exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 8, filter: "blur(5px)", scale: 0.992 }}
          transition={prefersReducedMotion ? { duration: 0 } : { duration: 0.36, ease: AUI_EASE }}
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-subtle px-3">
            <div className="flex min-w-0 items-center gap-2.5 text-xs">
              <span className="font-medium text-foreground">
                {t("workbench.timeline.timelineTab")}
              </span>
              {hoveredKf ? (
                <span className="truncate font-mono tabular-nums text-foreground">
                  ◆ {keyframeClipName(hoveredKf)} · {hoveredKf.property} ({formatCitationTimestamp(hoveredKf.atSeconds)})
                </span>
              ) : hoverSeconds !== null ? (
                <span className="font-mono tabular-nums text-muted-foreground">
                  {formatCitationTimestamp(hoverSeconds)}
                </span>
              ) : data.bpm ? (
                <span className="font-mono tabular-nums text-muted-foreground">
                  {data.bpm} BPM
                </span>
              ) : null}
            </div>
            {renderTimelineToolbarRight()}
          </div>

          <AnimatePresence initial={false}>
            {pendingTarget ? (
              <TimelineNoteBar
                key="timeline-note-bar"
                metaLabel={pendingMetaLabel}
                isMobile={false}
                reducedMotion={prefersReducedMotion}
                onAddToComposer={(note) => {
                  if (onCiteTarget(pendingTarget, note || undefined)) {
                    setPendingTarget(null)
                    setRange(null)
                  }
                }}
                onSendDirect={
                  onSendTargetDirect
                    ? (note) => {
                        if (onSendTargetDirect(pendingTarget, note)) {
                          setPendingTarget(null)
                          setRange(null)
                        }
                      }
                    : undefined
                }
                onCancel={() => setPendingTarget(null)}
              />
            ) : null}
          </AnimatePresence>

          {renderTimelineCanvas(false, true)}
        </motion.div>
      </motion.section>
    )
  }

  /* Portrait Desktop: Full-height left console (Upper: Transcript / Active Craft; Lower: Staircase Timeline + VU Meter) */
  if (isVerticalSplit) {
    return (
      <motion.section
        key="semantic-timeline-split"
        aria-label={t("workbench.timeline.drawerLabel")}
        data-slot="semantic-timeline-drawer"
        data-layout="vertical-split"
        initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, x: -14, filter: "blur(6px)" }}
        animate={{ opacity: 1, x: 0, filter: "blur(0px)" }}
        exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, x: -14, filter: "blur(6px)" }}
        transition={prefersReducedMotion ? { duration: 0 } : { duration: 0.42, ease: AUI_EASE }}
        className="order-1 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background"
      >
        {/* Upper Studio Deck: Transcript + Active Craft Inspector */}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-subtle px-3">
            <SegmentedControl<SplitUpperView>
              size="sm"
              variant="underline"
              aria-label={t("workbench.timeline.drawerLabel")}
              value={splitUpperView}
              onChange={setSplitUpperView}
              options={[
                { value: "transcript", label: t("workbench.timeline.transcriptTab") },
                { value: "craft", label: t("workbench.timeline.craftTab") },
              ]}
            />
            <div className="flex shrink-0 items-center gap-2">
              {splitUpperView === "transcript" ? (
                <span className="hidden truncate text-xs text-muted-foreground sm:inline">
                  {t("workbench.timeline.scriptHint")}
                </span>
              ) : null}
              {onClose ? (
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

          <AnimatePresence initial={false}>
            {pendingTarget ? (
              <TimelineNoteBar
                key="timeline-note-bar"
                metaLabel={pendingMetaLabel}
                isMobile={false}
                reducedMotion={prefersReducedMotion}
                onAddToComposer={(note) => {
                  if (onCiteTarget(pendingTarget, note || undefined)) {
                    setPendingTarget(null)
                    setRange(null)
                  }
                }}
                onSendDirect={
                  onSendTargetDirect
                    ? (note) => {
                        if (onSendTargetDirect(pendingTarget, note)) {
                          setPendingTarget(null)
                          setRange(null)
                        }
                      }
                    : undefined
                }
                onCancel={() => setPendingTarget(null)}
              />
            ) : null}
          </AnimatePresence>

          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={splitUpperView}
              initial={prefersReducedMotion ? false : { opacity: 0, filter: "blur(5px)", scale: 0.99 }}
              animate={{ opacity: 1, filter: "blur(0px)", scale: 1 }}
              exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, filter: "blur(5px)", scale: 1.008 }}
              transition={prefersReducedMotion ? { duration: 0 } : { duration: 0.22, ease: AUI_EASE }}
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
            >
              {splitUpperView === "transcript" ? renderTranscriptFlow() : renderActiveCraftPanel()}
            </motion.div>
          </AnimatePresence>
        </div>

        {/* Lower Timeline Deck with draggable top split bar */}
        <div
          style={{ height: splitTimelineHeight }}
          className="relative flex shrink-0 flex-col border-t border-subtle bg-background"
        >
          <div
            role="separator"
            aria-orientation="horizontal"
            aria-label={t("workbench.timeline.resizeDrawer")}
            onPointerDown={(e) =>
              handleVerticalResizeDown(splitTimelineHeight, setSplitTimelineHeight, 200, 400, e)
            }
            className="absolute inset-x-0 -top-1 z-30 h-2 cursor-row-resize transition-colors hover:bg-foreground/15"
          />

          <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-subtle px-3">
            <div className="flex min-w-0 items-center gap-2 text-xs">
              <span className="font-medium text-foreground">
                {t("workbench.timeline.timelineTab")}
              </span>
              {hoveredKf ? (
                <span className="truncate font-mono tabular-nums text-foreground">
                  ◆ {keyframeClipName(hoveredKf)} · {hoveredKf.property}
                </span>
              ) : hoverSeconds !== null ? (
                <span className="font-mono tabular-nums text-muted-foreground">
                  {formatCitationTimestamp(hoverSeconds)}
                </span>
              ) : data.bpm ? (
                <span className="font-mono tabular-nums text-muted-foreground">
                  {data.bpm} BPM
                </span>
              ) : null}
            </div>
            {renderTimelineToolbarRight()}
          </div>

          {renderTimelineCanvas(false, true)}
        </div>
      </motion.section>
    )
  }

  const activeBottomTab = isMobile ? mobileView : desktopView

  /* Standalone & Mobile: Bottom Drawer with AffectUI glide + BlurCrossfade motion */
  return (
    <motion.section
      key="semantic-timeline-bottom"
      aria-label={t("workbench.timeline.drawerLabel")}
      data-slot="semantic-timeline-drawer"
      data-layout="bottom"
      initial={
        prefersReducedMotion
          ? { opacity: 1 }
          : isMobile
            ? { opacity: 0 }
            : { height: 0, opacity: 0 }
      }
      animate={
        isMobile
          ? { opacity: 1 }
          : { height: drawerHeight, opacity: 1 }
      }
      exit={
        prefersReducedMotion
          ? { opacity: 0 }
          : isMobile
            ? { opacity: 0 }
            : { height: 0, opacity: 0 }
      }
      transition={
        resizingDrawer || prefersReducedMotion
          ? { duration: 0 }
          : { duration: 0.42, ease: AUI_EASE }
      }
      className={cn(
        "relative flex flex-col overflow-hidden border-t border-subtle bg-background",
        isMobile ? "min-h-0 flex-1" : "shrink-0",
      )}
    >
      {!isMobile ? (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label={t("workbench.timeline.resizeDrawer")}
          onPointerDown={(e) =>
            handleVerticalResizeDown(drawerHeight, setDrawerHeight, 240, 500, e)
          }
          className="absolute inset-x-0 -top-1 z-30 h-2 cursor-row-resize transition-colors hover:bg-foreground/15"
        />
      ) : null}

      <motion.div
        initial={prefersReducedMotion ? false : { opacity: 0, y: 10, filter: "blur(6px)", scale: 0.992 }}
        animate={{ opacity: 1, y: 0, filter: "blur(0px)", scale: 1 }}
        exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 6, filter: "blur(4px)", scale: 0.992 }}
        transition={prefersReducedMotion ? { duration: 0 } : { duration: 0.36, ease: AUI_EASE }}
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-subtle px-3">
          <div className="flex min-w-0 items-center gap-2.5">
            {isMobile ? (
              <SegmentedControl<MobileView>
                size="sm"
                variant="underline"
                aria-label={t("workbench.timeline.drawerLabel")}
                value={mobileView}
                onChange={setMobileView}
                options={[
                  { value: "transcript", label: t("workbench.timeline.transcriptTab") },
                  { value: "moment", label: t("workbench.timeline.momentTab") },
                ]}
              />
            ) : (
              <SegmentedControl<DesktopBottomView>
                size="sm"
                variant="underline"
                aria-label={t("workbench.timeline.drawerLabel")}
                value={desktopView}
                onChange={setDesktopView}
                options={[
                  { value: "timeline", label: t("workbench.timeline.timelineTab") },
                  { value: "transcript", label: t("workbench.timeline.transcriptTab") },
                  { value: "craft", label: t("workbench.timeline.craftTab") },
                ]}
              />
            )}

            {!isMobile && hoveredKf ? (
              <span className="truncate font-mono text-xs tabular-nums text-foreground">
                ◆ {keyframeClipName(hoveredKf)} · {hoveredKf.property} ({formatCitationTimestamp(hoveredKf.atSeconds)})
              </span>
            ) : !isMobile && hoverSeconds !== null ? (
              <span className="font-mono text-xs tabular-nums text-muted-foreground">
                {formatCitationTimestamp(hoverSeconds)}
              </span>
            ) : !isMobile && data.bpm ? (
              <span className="font-mono text-xs tabular-nums text-muted-foreground">
                {data.bpm} BPM
              </span>
            ) : null}
          </div>

          {renderTimelineToolbarRight()}
        </div>

        <AnimatePresence initial={false}>
          {pendingTarget ? (
            <TimelineNoteBar
              key="timeline-note-bar"
              metaLabel={pendingMetaLabel}
              isMobile={isMobile}
              reducedMotion={prefersReducedMotion}
              onAddToComposer={(note) => {
                if (onCiteTarget(pendingTarget, note || undefined)) {
                  setPendingTarget(null)
                  setRange(null)
                }
              }}
              onSendDirect={
                onSendTargetDirect
                  ? (note) => {
                      if (onSendTargetDirect(pendingTarget, note)) {
                        setPendingTarget(null)
                        setRange(null)
                      }
                    }
                  : undefined
              }
              onCancel={() => setPendingTarget(null)}
            />
          ) : null}
        </AnimatePresence>

        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={activeBottomTab}
            initial={prefersReducedMotion ? false : { opacity: 0, filter: "blur(5px)", scale: 0.99 }}
            animate={{ opacity: 1, filter: "blur(0px)", scale: 1 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, filter: "blur(5px)", scale: 1.008 }}
            transition={prefersReducedMotion ? { duration: 0 } : { duration: 0.22, ease: AUI_EASE }}
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            {isMobile
              ? mobileView === "transcript"
                ? renderTranscriptFlow()
                : renderActiveCraftPanel()
              : desktopView === "transcript"
                ? renderTranscriptFlow()
                : desktopView === "craft"
                  ? renderActiveCraftPanel()
                  : renderTimelineCanvas(true)}
          </motion.div>
        </AnimatePresence>
      </motion.div>
    </motion.section>
  )
}
