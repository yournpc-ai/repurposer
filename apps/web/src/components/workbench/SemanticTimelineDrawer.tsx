"use client"

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from "react"
import { useTranslation } from "react-i18next"
import { motion, useReducedMotion } from "motion/react"

import { Button } from "@/components/ui/button-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import { Maximize2, Plus, X } from "@/components/ui/icons"
import { Spinner } from "@/components/ui/spinner-clean"
import { useIsMobile } from "@/hooks/use-mobile"
import { formatTimeRange } from "@/lib/mediaRegionSelection"
import {
  extractSnippetForRange,
  type SemanticTimelineData,
  type TimelineAnnotationTarget,
  type TimelineWord,
} from "@/lib/semanticTimeline"
import { cn } from "@/lib/utils"
import { formatCitationTimestamp, formatClockSeconds } from "./MediaTransportBar"
import { RegionNotePopover, type ViewportAnchorRect } from "./RegionNotePopover"

const DRAG_THRESHOLD_PX = 6
const MIN_RANGE_SECONDS = 0.2
const ZOOM_PX_PER_SEC = 42
const LONG_PRESS_MS = 280
const CJK_CHAR_RE = /[\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af\uff00-\uffef]/
const AUI_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1]

export interface TimelineSelectedRange {
  start: number
  end: number
  snippet?: string
}

export interface TimelinePendingAnnotation {
  target: TimelineAnnotationTarget
  metaLabel: string
  anchorRect?: ViewportAnchorRect | null
  previewSpan?: { start: number; end: number } | null
}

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

function buildCurvePaths(curve: number[]): { line: string; area: string } | null {
  if (curve.length < 2) return null
  const pts = curve.map((v, i) => {
    const x = (i / (curve.length - 1)) * 100
    const y = 30 - clamp(v, 0, 1) * 24
    return [x, y] as const
  })
  const line = pts.map(([x, y], idx) => `${idx === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`).join(" ")
  const area = `${line} L100,32 L0,32 Z`
  return { line, area }
}

function rectFromElement(el: Element | null | undefined): ViewportAnchorRect | null {
  if (!el) return null
  const r = el.getBoundingClientRect()
  if (r.width === 0 && r.height === 0 && r.left === 0 && r.top === 0) return null
  return { left: r.left, top: r.top, width: r.width, height: r.height }
}

/** Exact half-open active-word lookup so touching word boundaries (prev.end === next.start) never highlight the previous word. */
export function findActiveWordIndex(words: TimelineWord[], currentSeconds: number): number {
  if (!words.length) return -1
  for (let i = 0; i < words.length; i++) {
    const w = words[i]
    const nextStart = i + 1 < words.length ? words[i + 1].start : Infinity
    const upper = Math.min(w.end, nextStart)
    if (currentSeconds >= w.start - 0.002 && currentSeconds < upper - 0.001) {
      return i
    }
  }
  // Handle exact end of the final word or tiny inter-word gap without stealing the subsequent word.
  for (let i = words.length - 1; i >= 0; i--) {
    const w = words[i]
    const nextStart = i + 1 < words.length ? words[i + 1].start : Infinity
    if (
      currentSeconds >= w.start - 0.002 &&
      currentSeconds <= Math.min(w.end + 0.03, nextStart - 0.002)
    ) {
      return i
    }
  }
  return -1
}

export function formatPendingTargetMeta(
  target: TimelineAnnotationTarget,
  data: SemanticTimelineData,
): string {
  switch (target.kind) {
    case "range": {
      const span = formatTimeRange(target.start, target.end)
      const snippet = target.snippet?.trim() || extractSnippetForRange(data.words, target.start, target.end, 28)
      return snippet ? `${span} · 「${snippet}」` : span
    }
    case "event": {
      const span =
        target.event.endSeconds - target.event.atSeconds >= 0.25
          ? formatTimeRange(target.event.atSeconds, target.event.endSeconds)
          : formatCitationTimestamp(target.event.atSeconds)
      return `${span} · ${target.displayLabel}`
    }
    case "word":
      return `${formatCitationTimestamp(target.word.start)} · 「${target.word.text.trim()}」`
    case "keyframe":
      return `${formatCitationTimestamp(target.keyframe.atSeconds)} · ${target.displayLabel || target.keyframe.property}`
    case "clip":
      return `${formatTimeRange(target.clip.start, target.clip.end)} · ${target.displayLabel || target.clip.objectKind}`
    case "music_act":
      return `${formatTimeRange(target.act.start, target.act.end)} · ${target.roleLabel}`
    case "vacuum":
      return `${formatTimeRange(target.vacuum.start, target.vacuum.end)} · ${target.modeLabel}`
    case "sfx":
      return `${formatCitationTimestamp(target.sfx.start)} · ${target.displayLabel || "SFX"}`
  }
}

export interface HumanScriptPanelProps {
  data: SemanticTimelineData
  loading?: boolean
  currentSeconds: number
  playing: boolean
  selectedRange: TimelineSelectedRange | null
  onSelectedRangeChange: (next: TimelineSelectedRange | null) => void
  onSeek: (seconds: number) => void
  onPause: () => void
  onOpenAnnotation: (
    target: TimelineAnnotationTarget,
    anchorRect?: ViewportAnchorRect | null,
    previewSpan?: { start: number; end: number } | null,
  ) => void
  /** Optional tour anchor applied on the script container for Progressive Tour Step 2. */
  tourId?: string
  /** Optional close button shown on portrait desktop console header. */
  onClose?: () => void
  className?: string
}

/**
 * Pure editorial Human-Readable Script-as-Timeline:
 * Clean chapter headers + proofread word flow (zero inline icon/pill noise, zero clutter buttons).
 * - Single click any word: seek cleanly to that exact word.
 * - Drag across words (desktop) or 2-tap / long-press (mobile): select span & open unified Note Popover.
 */
export function HumanScriptPanel({
  data,
  loading = false,
  currentSeconds,
  playing,
  selectedRange,
  onSelectedRangeChange,
  onSeek,
  onPause,
  onOpenAnnotation,
  tourId,
  onClose,
  className,
}: HumanScriptPanelProps) {
  const { t } = useTranslation()
  const isMobile = useIsMobile()
  const prefersReducedMotion = Boolean(useReducedMotion())

  const scrollViewportRef = useRef<HTMLDivElement>(null)
  const activeWordElRef = useRef<HTMLButtonElement | null>(null)
  const [userScrolledAway, setUserScrolledAway] = useState(false)
  const [phraseSelectMode, setPhraseSelectMode] = useState(false)
  const [wordRangeAnchor, setWordRangeAnchor] = useState<number | null>(null)
  const longPressTimerRef = useRef<number | null>(null)
  const longPressFiredRef = useRef(false)

  const wordDragRef = useRef<{
    anchorIdx: number
    dragged: boolean
    latestRange: TimelineSelectedRange | null
    latestEl: HTMLElement | null
  } | null>(null)
  const suppressWordClickRef = useRef(false)

  const activeWordIndex = useMemo(
    () => findActiveWordIndex(data.words, currentSeconds),
    [data.words, currentSeconds],
  )

  useEffect(() => {
    if (!selectedRange && !phraseSelectMode) {
      setWordRangeAnchor(null)
    }
  }, [selectedRange, phraseSelectMode])

  useEffect(() => {
    return () => {
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current)
      }
    }
  }, [])

  // Auto-follow the active word only while playing AND the user hasn't manually scrolled away.
  useEffect(() => {
    if (!playing || activeWordIndex < 0 || userScrolledAway) return
    const el = activeWordElRef.current
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({
        block: "nearest",
        behavior: prefersReducedMotion ? "auto" : "smooth",
      })
    }
  }, [playing, activeWordIndex, userScrolledAway, prefersReducedMotion])

  const snapBackToPlayhead = useCallback(() => {
    setUserScrolledAway(false)
    const el = activeWordElRef.current
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({
        block: "center",
        behavior: prefersReducedMotion ? "auto" : "smooth",
      })
    }
  }, [prefersReducedMotion])

  const groups = useMemo(() => {
    const hasScenes = data.scenes.length > 0
    return hasScenes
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
            end: data.duration,
            narration: "",
            words: data.words.map((word, idx) => ({ word, idx })),
          },
        ]
  }, [data.scenes, data.words, data.duration, t])

  const wordSeekTime = (word: TimelineWord): number => {
    const span = Math.max(0, word.end - word.start)
    // Seek 5ms inside the word so HTML5 <video>.currentTime float quantization never slips into the preceding word.
    return span > 0.01 ? word.start + Math.min(0.005, span * 0.25) : word.start
  }

  const commitWordSpan = useCallback(
    (
      idxA: number,
      idxB: number,
      openPopover: boolean,
      anchorEl?: Element | null,
    ): TimelineSelectedRange | null => {
      const lo = Math.min(idxA, idxB)
      const hi = Math.max(idxA, idxB)
      const slice = data.words.slice(lo, hi + 1)
      if (!slice.length) return null
      const start = slice[0].start
      const end = Math.max(start + MIN_RANGE_SECONDS, slice[slice.length - 1].end)
      const snippet = extractSnippetForRange(data.words, start, end, 32)
      const nextRange: TimelineSelectedRange = { start, end, snippet }
      onPause()
      onSeek(wordSeekTime(slice[0]))
      onSelectedRangeChange(nextRange)
      if (openPopover) {
        setWordRangeAnchor(null)
        setPhraseSelectMode(false)
        onOpenAnnotation(
          { kind: "range", ...nextRange },
          rectFromElement(anchorEl),
          { start, end },
        )
      }
      return nextRange
    },
    [data.words, onPause, onSeek, onSelectedRangeChange, onOpenAnnotation],
  )

  const finishWordDrag = useCallback(() => {
    const wd = wordDragRef.current
    wordDragRef.current = null
    if (wd?.dragged && wd.latestRange) {
      suppressWordClickRef.current = true
      onOpenAnnotation(
        { kind: "range", ...wd.latestRange },
        rectFromElement(wd.latestEl),
        { start: wd.latestRange.start, end: wd.latestRange.end },
      )
    }
  }, [onOpenAnnotation])

  const handleWordClick = (
    word: TimelineWord,
    index: number,
    shiftKey: boolean,
    el: HTMLButtonElement,
  ) => {
    if (suppressWordClickRef.current || longPressFiredRef.current) {
      suppressWordClickRef.current = false
      longPressFiredRef.current = false
      return
    }
    if (wordRangeAnchor !== null) {
      if (wordRangeAnchor === index) {
        const start = word.start
        const end = Math.max(word.end, word.start + MIN_RANGE_SECONDS)
        setWordRangeAnchor(null)
        setPhraseSelectMode(false)
        onPause()
        onSeek(wordSeekTime(word))
        onSelectedRangeChange({ start, end, snippet: word.text.trim() })
        onOpenAnnotation({ kind: "word", word }, rectFromElement(el), { start, end })
      } else {
        commitWordSpan(wordRangeAnchor, index, true, el)
      }
      return
    }
    if (phraseSelectMode) {
      onPause()
      onSeek(wordSeekTime(word))
      setWordRangeAnchor(index)
      return
    }
    if (shiftKey && activeWordIndex >= 0 && activeWordIndex !== index) {
      commitWordSpan(activeWordIndex, index, true, el)
      return
    }
    setUserScrolledAway(false)
    onSeek(wordSeekTime(word))
  }

  return (
    <div
      data-slot="human-script-panel"
      data-tour={tourId}
      className={cn("relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background", className)}
    >
      {/* Quiet minimal header — zero competing tabs */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-subtle px-3.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-xs font-medium text-foreground">
            {t("workbench.timeline.transcriptTab")}
          </span>
          {phraseSelectMode || wordRangeAnchor !== null ? (
            <span className="truncate text-xs text-foreground">
              {wordRangeAnchor !== null
                ? t("workbench.timeline.selectPhraseEndHint")
                : t("workbench.timeline.selectPhraseHint")}
            </span>
          ) : (
            <span className="hidden truncate text-xs text-muted-foreground sm:inline">
              {t("workbench.timeline.scriptHint")}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {data.words.length > 0 && (isMobile || phraseSelectMode || wordRangeAnchor !== null) ? (
            <Button
              size="sm"
              variant={phraseSelectMode || wordRangeAnchor !== null ? "primary" : "ghost"}
              onClick={() => {
                if (phraseSelectMode || wordRangeAnchor !== null) {
                  setPhraseSelectMode(false)
                  setWordRangeAnchor(null)
                } else {
                  setPhraseSelectMode(true)
                  setWordRangeAnchor(null)
                }
              }}
            >
              {t("workbench.timeline.selectPhrase")}
            </Button>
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

      {/* Pure editorial continuous script body */}
      {loading ? (
        <div className="flex flex-1 items-center justify-center py-6">
          <Spinner size={16} label={t("common.loading")} />
        </div>
      ) : !data.hasTranscript ? (
        <div className="flex flex-1 items-center justify-center px-4 py-6 text-center text-xs text-muted-foreground">
          {t("workbench.timeline.emptyTranscript")}
        </div>
      ) : (
        <div
          ref={scrollViewportRef}
          onWheel={() => {
            if (playing) setUserScrolledAway(true)
          }}
          onTouchMove={() => {
            if (playing) setUserScrolledAway(true)
          }}
          onPointerUp={finishWordDrag}
          onPointerLeave={() => {
            if (wordDragRef.current?.dragged) finishWordDrag()
            else wordDragRef.current = null
          }}
          className="flex-1 divide-y divide-border-subtle overflow-y-auto px-4 py-1.5 thin-scroll"
        >
          {groups.map((group) => {
            const isCurrentScene = currentSeconds >= group.start && currentSeconds <= group.end
            return (
              <div key={group.id} className="group relative py-2.5 pl-3">
                <span
                  aria-hidden="true"
                  className={cn(
                    "pointer-events-none absolute top-3 bottom-3 left-0 w-0.5 rounded-full transition-colors",
                    isCurrentScene ? "bg-foreground" : "bg-transparent group-hover:bg-border-strong",
                  )}
                />

                <button
                  type="button"
                  onClick={() => {
                    setUserScrolledAway(false)
                    onSeek(group.start)
                  }}
                  className={cn(
                    "mb-1 flex min-w-0 items-center gap-1.5 text-left text-xs transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring",
                    isCurrentScene ? "text-foreground" : "text-muted-foreground",
                  )}
                >
                  <span className="shrink-0 font-mono tabular-nums">
                    {formatClockSeconds(group.start)}
                  </span>
                  <span className="truncate font-medium">{group.title}</span>
                </button>

                {group.words.length > 0 ? (
                  <div
                    className={cn(
                      "flex flex-wrap items-baseline text-sm leading-7 select-none transition-colors",
                      isCurrentScene ? "text-foreground" : "text-muted-foreground",
                    )}
                  >
                    {group.words.map(({ word, idx }, pos) => {
                      const nextWord = group.words[pos + 1]?.word.text
                      const isActive = idx === activeWordIndex
                      const inRange =
                        selectedRange != null &&
                        word.end > selectedRange.start + 0.02 &&
                        word.start < selectedRange.end - 0.02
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
                              wordDragRef.current = {
                                anchorIdx: idx,
                                dragged: false,
                                latestRange: null,
                                latestEl: e.currentTarget,
                              }
                            } else if (e.pointerType !== "mouse") {
                              longPressFiredRef.current = false
                              if (longPressTimerRef.current !== null) {
                                window.clearTimeout(longPressTimerRef.current)
                              }
                              longPressTimerRef.current = window.setTimeout(() => {
                                longPressFiredRef.current = true
                                onPause()
                                onSeek(wordSeekTime(word))
                                setPhraseSelectMode(true)
                                setWordRangeAnchor(idx)
                              }, LONG_PRESS_MS)
                            }
                          }}
                          onPointerUp={() => {
                            if (longPressTimerRef.current !== null) {
                              window.clearTimeout(longPressTimerRef.current)
                              longPressTimerRef.current = null
                            }
                          }}
                          onPointerCancel={() => {
                            if (longPressTimerRef.current !== null) {
                              window.clearTimeout(longPressTimerRef.current)
                              longPressTimerRef.current = null
                            }
                          }}
                          onPointerEnter={(e) => {
                            const wd = wordDragRef.current
                            if (wd && wd.anchorIdx !== idx) {
                              wd.dragged = true
                              wd.latestEl = e.currentTarget
                              wd.latestRange = commitWordSpan(wd.anchorIdx, idx, false)
                            }
                          }}
                          onClick={(e) => handleWordClick(word, idx, e.shiftKey, e.currentTarget)}
                          className={cn(
                            "cursor-pointer rounded-sm px-[1px] transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                            needsTrailingSpace(word.text, nextWord) && "mr-1",
                            isActive || isAnchor
                              ? "bg-foreground px-0.5 text-background"
                              : inRange
                                ? "bg-accent text-foreground underline decoration-foreground underline-offset-4"
                                : "hover:bg-accent hover:text-foreground",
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
      )}

      {userScrolledAway && playing ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-2.5 z-20 flex justify-center">
          <Button
            size="sm"
            variant="secondary"
            onClick={snapBackToPlayhead}
            className="pointer-events-auto shadow-floating"
          >
            {t("workbench.timeline.backToPlayhead")}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

export interface RhythmXRayStripProps {
  data: SemanticTimelineData
  loading?: boolean
  currentSeconds: number
  selectedRange: TimelineSelectedRange | null
  onSelectedRangeChange: (next: TimelineSelectedRange | null) => void
  onSeek: (seconds: number) => void
  onPause: () => void
  onOpenAnnotation: (
    target: TimelineAnnotationTarget,
    anchorRect?: ViewportAnchorRect | null,
    previewSpan?: { start: number; end: number } | null,
  ) => void
  /** Compact mobile strip variant (46px borderless X-ray, touch scrub + tap-to-seek). */
  compact?: boolean
  /** Spacious lower-deck mode for desktop landscape (timecode ruler + roomy 32px story chapters + breathable emotion contour). */
  stretch?: boolean
  /** Optional horizontal resize handler for desktop top edge. */
  onResizePointerDown?: (e: ReactPointerEvent<HTMLDivElement>) => void
  /** Optional tour anchor when video has no script (pure visual cut). */
  tourId?: string
  onClose?: () => void
  className?: string
}

/**
 * Clean Story × Emotion Read-Only X-Ray Deck:
 * - Zero Premiere cosplay (no 3-layer staircase motion boxes, no ◆ diamonds, no fake VU meter).
 * - Entire strip is one uninterrupted Click-to-Seek / Drag-to-Select surface (double-click chapter selects whole scene).
 * - Always-visible horizontal scrollbar (`thin-scroll`) when zoomed/overflowing.
 */
export function RhythmXRayStrip({
  data,
  loading = false,
  currentSeconds,
  selectedRange,
  onSelectedRangeChange,
  onSeek,
  onPause,
  onOpenAnnotation,
  compact = false,
  stretch = false,
  onResizePointerDown,
  tourId,
  onClose,
  className,
}: RhythmXRayStripProps) {
  const { t } = useTranslation()
  const duration = Math.max(0, data.duration)
  const [zoomed, setZoomed] = useState(false)
  const [viewportWidth, setViewportWidth] = useState(640)
  const [hoverSeconds, setHoverSeconds] = useState<number | null>(null)

  const scrollRef = useRef<HTMLDivElement>(null)
  const railRef = useRef<HTMLDivElement>(null)
  const rangeBoxRef = useRef<HTMLDivElement>(null)
  const dragModeRef = useRef<
    | { kind: "create"; pointerId: number; anchorSeconds: number; startX: number; dragged: boolean }
    | { kind: "start"; pointerId: number; end: number }
    | { kind: "end"; pointerId: number; start: number }
    | null
  >(null)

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
  }, [])

  const canZoom = !compact && duration > 30
  const trackWidthPx = useMemo(() => {
    if (!zoomed || duration <= 0) return Math.max(viewportWidth, 280)
    return Math.max(viewportWidth, Math.round(duration * ZOOM_PX_PER_SEC))
  }, [zoomed, duration, viewportWidth])

  useEffect(() => {
    if (!zoomed || duration <= 0) return
    const el = scrollRef.current
    if (!el || dragModeRef.current) return
    const playheadX = (currentSeconds / duration) * trackWidthPx
    const viewLeft = el.scrollLeft
    const viewRight = viewLeft + el.clientWidth
    const margin = Math.min(100, el.clientWidth * 0.2)
    if (playheadX < viewLeft + margin || playheadX > viewRight - margin) {
      el.scrollLeft = Math.max(0, playheadX - el.clientWidth * 0.4)
    }
  }, [currentSeconds, duration, trackWidthPx, zoomed])

  const curvePaths = useMemo(() => buildCurvePaths(data.energyCurve), [data.energyCurve])
  const rulerTicks = useMemo(
    () => (stretch ? computeRulerTicks(duration, trackWidthPx) : []),
    [stretch, duration, trackWidthPx],
  )

  const roleLabel = useCallback(
    (role: string) => t(`workbench.timeline.actRoles.${role}`, { defaultValue: role }),
    [t],
  )

  const hoveredScene = useMemo(() => {
    const tSec = hoverSeconds ?? currentSeconds
    return data.scenes.find((s) => tSec >= s.start && tSec <= s.end) ?? null
  }, [data.scenes, hoverSeconds, currentSeconds])

  const hoveredAct = useMemo(() => {
    const tSec = hoverSeconds ?? currentSeconds
    return data.musicActs.find((a) => tSec >= a.start && tSec <= a.end) ?? null
  }, [data.musicActs, hoverSeconds, currentSeconds])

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
    if (!selectedRange || duration <= 0) return
    event.stopPropagation()
    event.preventDefault()
    onPause()
    dragModeRef.current =
      kind === "start"
        ? { kind: "start", pointerId: event.pointerId, end: selectedRange.end }
        : { kind: "end", pointerId: event.pointerId, start: selectedRange.start }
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
      return
    }
    if (drag.kind === "start") {
      const nextStart = clamp(tSec, 0, Math.max(0, drag.end - MIN_RANGE_SECONDS))
      const updated = commitRangeWithSnippet(nextStart, drag.end)
      onSeek(nextStart)
      onOpenAnnotation(
        { kind: "range", ...updated },
        rangeViewportRect(updated.start, updated.end),
        { start: updated.start, end: updated.end },
      )
      return
    }
    if (drag.kind === "end") {
      const nextEnd = clamp(tSec, Math.min(duration, drag.start + MIN_RANGE_SECONDS), duration)
      const updated = commitRangeWithSnippet(drag.start, nextEnd)
      onSeek(nextEnd)
      onOpenAnnotation(
        { kind: "range", ...updated },
        rangeViewportRect(updated.start, updated.end),
        { start: updated.start, end: updated.end },
      )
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
  }

  const handleWheelZoom = (e: ReactWheelEvent<HTMLDivElement>) => {
    if (!canZoom || !(e.metaKey || e.ctrlKey)) return
    e.preventDefault()
    setZoomed(e.deltaY < 0)
  }

  return (
    <section
      aria-label={t("workbench.timeline.stripLabel")}
      data-slot="rhythm-xray-strip"
      data-tour={tourId}
      className={cn(
        "relative flex flex-col border-t border-subtle bg-background",
        stretch ? "min-h-0 flex-1" : "shrink-0",
        className,
      )}
    >
      {onResizePointerDown && !compact ? (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label={t("workbench.timeline.resizeDrawer")}
          onPointerDown={onResizePointerDown}
          className="absolute inset-x-0 -top-1 z-30 h-2 cursor-row-resize transition-colors hover:bg-accent"
        />
      ) : null}

      {!compact ? (
        <div className="flex h-8 shrink-0 items-center justify-between gap-2 px-3.5 text-xs text-muted-foreground">
          <div className="flex min-w-0 items-center gap-2">
            <span className="shrink-0 font-mono tabular-nums text-foreground">
              {formatCitationTimestamp(hoverSeconds ?? currentSeconds)}
            </span>
            {hoveredScene ? (
              <span className="truncate">
                {hoveredScene.label || t("workbench.timeline.sceneFallback", { number: hoveredScene.number })}
              </span>
            ) : null}
            {hoveredAct ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="shrink-0">{roleLabel(hoveredAct.role)}</span>
              </>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {canZoom ? (
              <Button
                size="sm"
                variant="ghost"
                icon={zoomed ? <Maximize2 className="size-3" /> : <Plus className="size-3" />}
                onClick={() => setZoomed((z) => !z)}
              >
                {t(zoomed ? "workbench.timeline.zoomToggleFit" : "workbench.timeline.zoomToggleZoom")}
              </Button>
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
      ) : null}

      {loading ? (
        <div className={cn("flex items-center justify-center", stretch ? "flex-1" : "h-16")}>
          <Spinner size={14} label={t("common.loading")} />
        </div>
      ) : (
        <div
          ref={scrollRef}
          onWheel={handleWheelZoom}
          className={cn(
            "min-w-0 overflow-x-auto thin-scroll",
            compact ? "px-3 py-1.5" : stretch ? "flex min-h-0 flex-1 flex-col px-3.5 pb-3" : "px-3 pb-2.5",
          )}
        >
          <div
            ref={railRef}
            data-slot="semantic-timeline-rail"
            style={{ width: zoomed ? `${trackWidthPx}px` : "100%" }}
            onPointerDown={handleRailPointerDown}
            onPointerMove={handleRailPointerMove}
            onPointerUp={handleRailPointerUp}
            onPointerLeave={() => setHoverSeconds(null)}
            className={cn(
              "relative flex cursor-crosshair flex-col select-none",
              stretch ? "min-h-full flex-1 gap-2" : "gap-1.5",
            )}
          >
            {/* Clean timecode ruler in spacious lower-deck mode */}
            {stretch && duration > 0 ? (
              <div className="relative h-5 shrink-0 border-b border-subtle">
                {rulerTicks.map((tick) => (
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
            ) : null}

            {/* Subtle vertical ruler gridlines spanning bands in stretch mode */}
            {stretch && duration > 0 ? (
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

            {/* Band 1: Story scenes (double-click selects & annotates full chapter) */}
            <div
              data-slot="timeline-lane-story"
              className={cn(
                "relative w-full shrink-0 overflow-hidden rounded-md border border-subtle bg-muted",
                compact ? "h-4" : stretch ? "h-8" : "h-6",
              )}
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
                        const nextRange = commitRangeWithSnippet(scene.start, scene.end)
                        onPause()
                        onSeek(scene.start)
                        onOpenAnnotation(
                          { kind: "range", ...nextRange, snippet: nextRange.snippet || title },
                          rangeViewportRect(nextRange.start, nextRange.end),
                          { start: nextRange.start, end: nextRange.end },
                        )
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
                      {!compact ? <span className="truncate">{title}</span> : null}
                    </div>
                  )
                })
              ) : (
                <div className="flex h-full items-center px-2.5 text-xs text-muted-foreground">
                  {t("workbench.timeline.fullClip")}
                </div>
              )}
            </div>

            {/* Band 2: Read-only Emotion/Energy Contour + Vacuums + Quiet DAW Act Labels + 2px Accent Ticks */}
            <div
              data-slot="timeline-lane-sound"
              className={cn(
                "relative w-full overflow-hidden rounded-md border border-subtle bg-card",
                compact ? "h-7" : stretch ? "min-h-28 flex-1" : "h-14",
              )}
            >
              {stretch ? (
                <>
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 top-1/4 border-t border-subtle opacity-45"
                  />
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-dashed border-subtle opacity-70"
                  />
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 top-3/4 border-t border-subtle opacity-45"
                  />
                </>
              ) : (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 top-[62%] border-t border-dashed border-subtle"
                />
              )}

              {curvePaths ? (
                <svg
                  aria-hidden="true"
                  data-slot="emotion-energy-curve"
                  viewBox="0 0 100 32"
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

              {!compact && duration > 0
                ? data.musicActs.map((act, idx) => (
                    <span
                      key={`${act.role}:${act.start}:${idx}`}
                      aria-hidden="true"
                      style={{
                        left: pct(act.start, duration),
                        width: pct(act.end - act.start, duration),
                      }}
                      className="pointer-events-none absolute top-1 flex items-center overflow-hidden border-r border-subtle px-1.5 text-xs leading-none text-muted-foreground"
                    >
                      <span className="truncate">{roleLabel(act.role)}</span>
                    </span>
                  ))
                : null}

              {duration > 0
                ? data.vacuums.map((vw, idx) => (
                    <span
                      key={`vw:${vw.start}:${idx}`}
                      aria-hidden="true"
                      data-slot="timeline-vacuum"
                      style={{
                        left: pct(vw.start, duration),
                        width: `max(6px, ${pct(vw.end - vw.start, duration)})`,
                      }}
                      className="pointer-events-none absolute inset-y-0 z-10 border-x border-dashed border-strong bg-card"
                    />
                  ))
                : null}

              {duration > 0
                ? data.accentTicks.map((tick) => (
                    <span
                      key={tick.id}
                      aria-hidden="true"
                      data-slot="timeline-accent-tick"
                      data-tick-kind={tick.kind}
                      style={{ left: pct(tick.atSeconds, duration) }}
                      className={cn(
                        "pointer-events-none absolute bottom-0 z-10 w-[2px] -translate-x-1/2 rounded-t-full bg-foreground",
                        tick.kind === "sfx" ? "h-3 opacity-85" : "h-2 opacity-55",
                      )}
                    />
                  ))
                : null}
            </div>

            {/* Unified range highlight + live fine-tuning drag handles */}
            {selectedRange && duration > 0 ? (
              <div
                ref={rangeBoxRef}
                data-slot="timeline-range-overlay"
                style={{
                  left: pct(selectedRange.start, duration),
                  width: pct(selectedRange.end - selectedRange.start, duration),
                }}
                className={cn(
                  "pointer-events-none absolute bottom-0 z-20 rounded-md border-y-2 border-foreground outline-1 outline-foreground/40",
                  stretch ? "top-7" : "top-0",
                )}
              >
                {!compact ? (
                  <>
                    <div
                      role="slider"
                      tabIndex={0}
                      aria-label={t("workbench.timeline.rangeStartHandle")}
                      aria-valuemin={0}
                      aria-valuemax={Number(selectedRange.end.toFixed(2))}
                      aria-valuenow={Number(selectedRange.start.toFixed(2))}
                      data-timeline-handle="true"
                      data-slot="range-handle-start"
                      onPointerDown={(e) => handleHandlePointerDown("start", e)}
                      onKeyDown={(e) => {
                        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return
                        e.preventDefault()
                        const delta = e.key === "ArrowLeft" ? -0.25 : 0.25
                        const next = clamp(
                          selectedRange.start + delta,
                          0,
                          Math.max(0, selectedRange.end - MIN_RANGE_SECONDS),
                        )
                        const updated = commitRangeWithSnippet(next, selectedRange.end)
                        onSeek(next)
                        onOpenAnnotation(
                          { kind: "range", ...updated },
                          rangeViewportRect(updated.start, updated.end),
                          { start: updated.start, end: updated.end },
                        )
                      }}
                      className="pointer-events-auto absolute -left-1.5 inset-y-0 flex w-3 cursor-ew-resize items-center justify-center rounded-l-md bg-foreground focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      <span className="h-4 w-0.5 rounded-full bg-background" />
                    </div>
                    <div
                      role="slider"
                      tabIndex={0}
                      aria-label={t("workbench.timeline.rangeEndHandle")}
                      aria-valuemin={Number(selectedRange.start.toFixed(2))}
                      aria-valuemax={Number(duration.toFixed(2))}
                      aria-valuenow={Number(selectedRange.end.toFixed(2))}
                      data-timeline-handle="true"
                      data-slot="range-handle-end"
                      onPointerDown={(e) => handleHandlePointerDown("end", e)}
                      onKeyDown={(e) => {
                        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return
                        e.preventDefault()
                        const delta = e.key === "ArrowLeft" ? -0.25 : 0.25
                        const next = clamp(
                          selectedRange.end + delta,
                          Math.min(duration, selectedRange.start + MIN_RANGE_SECONDS),
                          duration,
                        )
                        const updated = commitRangeWithSnippet(selectedRange.start, next)
                        onSeek(next)
                        onOpenAnnotation(
                          { kind: "range", ...updated },
                          rangeViewportRect(updated.start, updated.end),
                          { start: updated.start, end: updated.end },
                        )
                      }}
                      className="pointer-events-auto absolute -right-1.5 inset-y-0 flex w-3 cursor-ew-resize items-center justify-center rounded-r-md bg-foreground focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      <span className="h-4 w-0.5 rounded-full bg-background" />
                    </div>
                  </>
                ) : null}
              </div>
            ) : null}

            {/* Crisp playhead hairline */}
            {duration > 0 ? (
              <div
                aria-hidden="true"
                data-slot="timeline-playhead"
                style={{ left: pct(currentSeconds, duration) }}
                className={cn(
                  "pointer-events-none absolute bottom-0 z-30 w-px bg-foreground",
                  stretch ? "top-4" : "-top-0.5",
                )}
              >
                <span className="absolute -top-0.5 -left-[3px] size-[7px] rounded-full bg-foreground" />
              </div>
            ) : null}
          </div>
        </div>
      )}
    </section>
  )
}

export interface SemanticTimelineDrawerProps {
  data: SemanticTimelineData
  loading?: boolean
  currentSeconds: number
  playing: boolean
  layout?: "mobile" | "vertical-split" | "bottom"
  onSeek: (seconds: number) => void
  onPlay: () => void
  onPause: () => void
  onCiteTarget: (target: TimelineAnnotationTarget, note?: string) => boolean
  onSendTargetDirect?: (target: TimelineAnnotationTarget, note: string) => boolean
  selectedRange?: TimelineSelectedRange | null
  onSelectedRangeChange?: (next: TimelineSelectedRange | null) => void
  onOpenAnnotation?: (
    target: TimelineAnnotationTarget,
    anchorRect?: ViewportAnchorRect | null,
    previewSpan?: { start: number; end: number } | null,
  ) => void
  tourId?: string
  rhythmTourId?: string
  onClose?: () => void
}

export function SemanticTimelineDrawer({
  data,
  loading = false,
  currentSeconds,
  playing,
  layout = "bottom",
  onSeek,
  onPlay,
  onPause,
  onCiteTarget,
  onSendTargetDirect,
  selectedRange,
  onSelectedRangeChange,
  onOpenAnnotation,
  tourId,
  rhythmTourId,
  onClose,
}: SemanticTimelineDrawerProps) {
  const { t } = useTranslation()
  const isMobile = useIsMobile()
  const prefersReducedMotion = Boolean(useReducedMotion())
  const effectiveLayout = isMobile ? "mobile" : layout

  const [internalRange, setInternalRange] = useState<TimelineSelectedRange | null>(null)
  const isControlledRange = onSelectedRangeChange !== undefined
  const range = isControlledRange ? (selectedRange ?? null) : internalRange
  const setRange = useCallback(
    (next: TimelineSelectedRange | null) => {
      if (isControlledRange) onSelectedRangeChange(next)
      else setInternalRange(next)
    },
    [isControlledRange, onSelectedRangeChange],
  )

  const [internalPending, setInternalPending] = useState<TimelinePendingAnnotation | null>(null)
  const [previewingRange, setPreviewingRange] = useState(false)

  useEffect(() => {
    if (!previewingRange || !internalPending?.previewSpan) return
    if (!playing) {
      setPreviewingRange(false)
      return
    }
    if (currentSeconds >= internalPending.previewSpan.end - 0.05) {
      onPause()
      onSeek(internalPending.previewSpan.end)
      setPreviewingRange(false)
    }
  }, [previewingRange, internalPending, playing, currentSeconds, onPause, onSeek])

  useEffect(() => {
    if (onOpenAnnotation) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      if (document.querySelector(".ui-vr-pill")) return
      if (internalPending) {
        setInternalPending(null)
        setPreviewingRange(false)
      } else if (range) {
        setRange(null)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [onOpenAnnotation, internalPending, range, setRange])

  const handleOpenAnnotation = useCallback(
    (
      target: TimelineAnnotationTarget,
      anchorRect?: ViewportAnchorRect | null,
      previewSpan?: { start: number; end: number } | null,
    ) => {
      if (onOpenAnnotation) {
        onOpenAnnotation(target, anchorRect, previewSpan)
        return
      }
      setPreviewingRange(false)
      setInternalPending({
        target,
        metaLabel: formatPendingTargetMeta(target, data),
        anchorRect: anchorRect ?? null,
        previewSpan: previewSpan ?? null,
      })
    },
    [onOpenAnnotation, data],
  )

  const toggleInternalPreview = useCallback(() => {
    const span = internalPending?.previewSpan
    if (!span) return
    if (previewingRange && playing) {
      onPause()
      setPreviewingRange(false)
      return
    }
    onSeek(span.start)
    setPreviewingRange(true)
    onPlay()
  }, [internalPending, previewingRange, playing, onPause, onSeek, onPlay])

  const showScript = data.hasTranscript || loading

  const body =
    effectiveLayout === "mobile" ? (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
        <RhythmXRayStrip
          data={data}
          loading={loading}
          currentSeconds={currentSeconds}
          selectedRange={range}
          onSelectedRangeChange={setRange}
          onSeek={onSeek}
          onPause={onPause}
          onOpenAnnotation={handleOpenAnnotation}
          tourId={rhythmTourId ?? (!showScript ? tourId : undefined)}
          compact
        />
        {showScript ? (
          <HumanScriptPanel
            data={data}
            loading={loading}
            currentSeconds={currentSeconds}
            playing={playing}
            selectedRange={range}
            onSelectedRangeChange={setRange}
            onSeek={onSeek}
            onPause={onPause}
            onOpenAnnotation={handleOpenAnnotation}
            tourId={tourId}
            className="border-t border-subtle"
          />
        ) : null}
      </div>
    ) : (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
        {showScript ? (
          <HumanScriptPanel
            data={data}
            loading={loading}
            currentSeconds={currentSeconds}
            playing={playing}
            selectedRange={range}
            onSelectedRangeChange={setRange}
            onSeek={onSeek}
            onPause={onPause}
            onOpenAnnotation={handleOpenAnnotation}
            tourId={tourId}
            onClose={effectiveLayout === "vertical-split" ? onClose : undefined}
          />
        ) : null}
        <RhythmXRayStrip
          data={data}
          loading={loading}
          currentSeconds={currentSeconds}
          selectedRange={range}
          onSelectedRangeChange={setRange}
          onSeek={onSeek}
          onPause={onPause}
          onOpenAnnotation={handleOpenAnnotation}
          tourId={rhythmTourId ?? (!showScript ? tourId : undefined)}
          onClose={effectiveLayout === "bottom" || !showScript ? onClose : undefined}
        />
      </div>
    )

  return (
    <motion.section
      key={`semantic-timeline-${effectiveLayout}`}
      aria-label={t("workbench.timeline.drawerLabel")}
      data-slot="semantic-timeline-drawer"
      data-layout={effectiveLayout}
      initial={
        prefersReducedMotion
          ? { opacity: 1 }
          : effectiveLayout === "vertical-split"
            ? { opacity: 0, x: -12, filter: "blur(5px)" }
            : { opacity: 0, y: 8, filter: "blur(5px)" }
      }
      animate={{ opacity: 1, x: 0, y: 0, filter: "blur(0px)" }}
      exit={
        prefersReducedMotion
          ? { opacity: 0 }
          : effectiveLayout === "vertical-split"
            ? { opacity: 0, x: -12, filter: "blur(5px)" }
            : { opacity: 0, y: 6, filter: "blur(4px)" }
      }
      transition={prefersReducedMotion ? { duration: 0 } : { duration: 0.42, ease: AUI_EASE }}
      className={cn(
        "flex min-h-0 flex-col overflow-hidden bg-background",
        effectiveLayout === "vertical-split"
          ? "order-1 min-w-0 flex-1"
          : effectiveLayout === "mobile"
            ? "min-h-0 flex-1 border-t border-subtle"
            : "shrink-0 border-t border-subtle",
      )}
    >
      {body}

      {!onOpenAnnotation && internalPending ? (
        <RegionNotePopover
          key={internalPending.metaLabel}
          viewportAnchor={internalPending.anchorRect}
          metaLabel={internalPending.metaLabel}
          dialogLabel={t("workbench.timeline.noteDialogLabel")}
          placeholder={t("workbench.timeline.notePlaceholder")}
          previewPlaying={previewingRange && playing}
          onTogglePreview={internalPending.previewSpan ? toggleInternalPreview : undefined}
          onAddToComposer={(note) => {
            if (onCiteTarget(internalPending.target, note || undefined)) {
              setInternalPending(null)
              setPreviewingRange(false)
              setRange(null)
            }
          }}
          onSendDirect={
            onSendTargetDirect
              ? (note) => {
                  if (onSendTargetDirect(internalPending.target, note)) {
                    setInternalPending(null)
                    setPreviewingRange(false)
                    setRange(null)
                  }
                }
              : undefined
          }
          onCancel={() => {
            setInternalPending(null)
            setPreviewingRange(false)
          }}
        />
      ) : null}
    </motion.section>
  )
}
