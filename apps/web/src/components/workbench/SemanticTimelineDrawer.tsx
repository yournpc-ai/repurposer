"use client"

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { useTranslation } from "react-i18next"
import { motion, useReducedMotion } from "motion/react"

import { Button } from "@/components/ui/button-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import { X } from "@/components/ui/icons"
import { Spinner } from "@/components/ui/spinner-clean"
import { useIsMobile } from "@/hooks/use-mobile"
import type { DirectorPin } from "@/lib/directorPins"
import type { FourBusLevels } from "@/lib/fourBusWebAudio"
import { formatTimeRange } from "@/lib/mediaRegionSelection"
import {
  extractSnippetForRange,
  type SemanticTimelineData,
  type TimelineAnnotationTarget,
  type TimelineWord,
} from "@/lib/semanticTimeline"
import type { FilmstripFrame } from "@/lib/videoFrameSampler"
import { cn } from "@/lib/utils"
import {
  formatHardwareTimecode,
  MasteringLevelMeter,
  RhythmXRayStrip,
  type RhythmXRayStripProps,
  type TimelineSelectedRange,
} from "./CinemaMasteringDeck"
import { formatCitationTimestamp, formatClockSeconds } from "./MediaTransportBar"
import { RegionNotePopover, type ViewportAnchorRect } from "./RegionNotePopover"

export {
  formatHardwareTimecode,
  MasteringLevelMeter,
  RhythmXRayStrip,
  type RhythmXRayStripProps,
  type TimelineSelectedRange,
}

const MIN_RANGE_SECONDS = 0.2
const LONG_PRESS_MS = 280
const CJK_CHAR_RE = /[\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af\uff00-\uffef]/
const AUI_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1]

export interface TimelinePendingAnnotation {
  target: TimelineAnnotationTarget
  metaLabel: string
  anchorRect?: ViewportAnchorRect | null
  previewSpan?: { start: number; end: number } | null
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

function rectFromElement(el: Element | null | undefined): ViewportAnchorRect | null {
  if (!el) return null
  const r = el.getBoundingClientRect()
  if (r.width === 0 && r.height === 0 && r.left === 0 && r.top === 0) return null
  return { left: r.left, top: r.top, width: r.width, height: r.height }
}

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

function formatShortDisplayRange(start: number, end: number): string {
  const roundTenths = (s: number) => Math.round(Math.max(0, s) * 10) / 10
  return formatTimeRange(roundTenths(start), roundTenths(Math.max(start, end)))
}

export function formatPendingTargetMeta(
  target: TimelineAnnotationTarget,
  data: SemanticTimelineData,
): string {
  switch (target.kind) {
    case "range": {
      const span = formatShortDisplayRange(target.start, target.end)
      const snippet = target.snippet?.trim() || extractSnippetForRange(data.words, target.start, target.end, 28)
      return snippet ? `${span} · 「${snippet}」` : span
    }
    case "event": {
      const span =
        target.event.endSeconds - target.event.atSeconds >= 0.25
          ? formatShortDisplayRange(target.event.atSeconds, target.event.endSeconds)
          : formatCitationTimestamp(Math.round(target.event.atSeconds * 10) / 10)
      return `${span} · ${target.displayLabel}`
    }
    case "word":
      return `${formatCitationTimestamp(Math.round(target.word.start * 10) / 10)} · 「${target.word.text.trim()}」`
    case "keyframe":
      return `${formatCitationTimestamp(Math.round(target.keyframe.atSeconds * 10) / 10)} · ${target.displayLabel || target.keyframe.property}`
    case "clip":
      return `${formatShortDisplayRange(target.clip.start, target.clip.end)} · ${target.displayLabel || target.clip.objectKind}`
    case "music_act":
      return `${formatShortDisplayRange(target.act.start, target.act.end)} · ${target.roleLabel}`
    case "vacuum":
      return `${formatShortDisplayRange(target.vacuum.start, target.vacuum.end)} · ${target.modeLabel}`
    case "sfx":
      return `${formatCitationTimestamp(Math.round(target.sfx.start * 10) / 10)} · ${target.displayLabel || "SFX"}`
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
  /** Compact embedded mode when docked directly inside the unified landscape Cinema Deck. */
  embedded?: boolean
  /** Optional tour anchor applied on the script container for Progressive Tour Step 2. */
  tourId?: string
  /** Queued Composer Director Pins (① ② ③) anchored onto matching transcript spans. */
  pins?: DirectorPin[]
  focusedPinKey?: string | null
  onFocusPin?: (pin: DirectorPin) => void
  /** Notifies parent when the pointer hovers a spoken word so the Choreography Score highlights its matching span. */
  onHoverSpanChange?: (span: { start: number; end: number } | null) => void
  /** Optional close button shown on portrait desktop console header. */
  onClose?: () => void
  className?: string
}

/**
 * Pure editorial Human-Readable Script-as-Timeline:
 * Clean continuous word flow with exact millisecond word timecode readout.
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
  embedded = false,
  tourId,
  pins = [],
  focusedPinKey = null,
  onFocusPin,
  onHoverSpanChange,
  onClose,
  className,
}: HumanScriptPanelProps) {
  const { t } = useTranslation()
  const isMobile = useIsMobile()
  const prefersReducedMotion = Boolean(useReducedMotion())

  const scrollViewportRef = useRef<HTMLDivElement>(null)
  const flowRef = useRef<HTMLDivElement>(null)
  const wordElsRef = useRef<Map<number, HTMLButtonElement>>(new Map())
  const [userScrolledAway, setUserScrolledAway] = useState(false)
  const [phraseSelectMode, setPhraseSelectMode] = useState(false)
  const [wordRangeAnchor, setWordRangeAnchor] = useState<number | null>(null)
  const [hoveredWordIdx, setHoveredWordIdx] = useState<number | null>(null)
  const [lockedWordIdx, setLockedWordIdx] = useState<number | null>(null)
  const lockTimerRef = useRef<number | null>(null)
  const longPressTimerRef = useRef<number | null>(null)
  const longPressFiredRef = useRef(false)
  const hasPlacedPillRef = useRef(false)
  const [pillRect, setPillRect] = useState<{
    x: number
    y: number
    w: number
    h: number
    visible: boolean
    instant: boolean
  }>({ x: 0, y: 0, w: 0, h: 0, visible: false, instant: true })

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

  // Release optimistic click lock as soon as player confirms arrival at (or naturally advances past) the target word.
  useEffect(() => {
    if (lockedWordIdx === null) return
    if (
      activeWordIndex === lockedWordIdx ||
      (playing && activeWordIndex > lockedWordIdx && activeWordIndex <= lockedWordIdx + 2)
    ) {
      setLockedWordIdx(null)
      if (lockTimerRef.current !== null) {
        window.clearTimeout(lockTimerRef.current)
        lockTimerRef.current = null
      }
    }
  }, [activeWordIndex, lockedWordIdx, playing])

  const displayWordIndex =
    wordRangeAnchor !== null
      ? wordRangeAnchor
      : lockedWordIdx !== null
        ? lockedWordIdx
        : activeWordIndex

  // Measure the active word tab inside the unified flow container to drive the single GPU sliding pill.
  const syncPillRect = useCallback(
    (forceInstant = false) => {
      if (displayWordIndex < 0) {
        setPillRect((prev) => (prev.visible ? { ...prev, visible: false } : prev))
        return
      }
      const flow = flowRef.current
      const el = wordElsRef.current.get(displayWordIndex)
      if (!flow || !el) return
      const flowRect = flow.getBoundingClientRect()
      const elRect = el.getBoundingClientRect()
      const x = flowRect.width > 0 ? elRect.left - flowRect.left : el.offsetLeft
      const y = flowRect.height > 0 ? elRect.top - flowRect.top : el.offsetTop
      const w = elRect.width > 0 ? elRect.width : el.offsetWidth
      const h = elRect.height > 0 ? elRect.height : el.offsetHeight
      const instant = forceInstant || !hasPlacedPillRef.current || prefersReducedMotion
      hasPlacedPillRef.current = true
      setPillRect((prev) =>
        prev.visible && prev.x === x && prev.y === y && prev.w === w && prev.h === h
          ? prev
          : { x, y, w, h, visible: true, instant },
      )
    },
    [displayWordIndex, prefersReducedMotion],
  )

  useLayoutEffect(() => {
    syncPillRect(false)
  }, [syncPillRect, data.words])

  useEffect(() => {
    const flow = flowRef.current
    if (!flow || typeof ResizeObserver === "undefined") return
    const ro = new ResizeObserver(() => syncPillRect(true))
    ro.observe(flow)
    return () => ro.disconnect()
  }, [syncPillRect])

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
      if (lockTimerRef.current !== null) {
        window.clearTimeout(lockTimerRef.current)
      }
    }
  }, [])

  // Auto-follow the active word only while playing AND the user hasn't manually scrolled away.
  useEffect(() => {
    if (!playing || displayWordIndex < 0 || userScrolledAway) return
    const el = wordElsRef.current.get(displayWordIndex)
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({
        block: "nearest",
        behavior: prefersReducedMotion ? "auto" : "smooth",
      })
    }
  }, [playing, displayWordIndex, userScrolledAway, prefersReducedMotion])

  const snapBackToPlayhead = useCallback(() => {
    setUserScrolledAway(false)
    const el = wordElsRef.current.get(displayWordIndex)
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({
        block: "center",
        behavior: prefersReducedMotion ? "auto" : "smooth",
      })
    }
  }, [displayWordIndex, prefersReducedMotion])

  const fallbackNarration = useMemo(
    () =>
      data.scenes
        .map((s) => s.narration?.trim())
        .filter(Boolean)
        .join("\n\n"),
    [data.scenes],
  )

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
    if (shiftKey && displayWordIndex >= 0 && displayWordIndex !== index) {
      commitWordSpan(displayWordIndex, index, true, el)
      return
    }
    setUserScrolledAway(false)
    setLockedWordIdx(index)
    if (lockTimerRef.current !== null) window.clearTimeout(lockTimerRef.current)
    lockTimerRef.current = window.setTimeout(() => {
      setLockedWordIdx(null)
      lockTimerRef.current = null
    }, 420)
    onSeek(wordSeekTime(word))
  }

  const inspectedWord =
    hoveredWordIdx !== null
      ? data.words[hoveredWordIdx] ?? null
      : displayWordIndex >= 0
        ? data.words[displayWordIndex] ?? null
        : null

  useEffect(() => {
    if (!onHoverSpanChange) return
    const word = hoveredWordIdx !== null ? data.words[hoveredWordIdx] ?? null : null
    onHoverSpanChange(word ? { start: word.start, end: Math.max(word.end, word.start + 0.15) } : null)
  }, [hoveredWordIdx, data.words, onHoverSpanChange])

  useEffect(() => () => onHoverSpanChange?.(null), [onHoverSpanChange])

  // Map each Director Pin to its first overlapping word index for clean inline ① ② ③ anchoring.
  const pinAnchorsByWordIdx = useMemo(() => {
    const map = new Map<number, DirectorPin[]>()
    if (!pins.length || !data.words.length) return map
    for (const pin of pins) {
      let targetIdx = data.words.findIndex(
        (w) => w.end >= pin.startSeconds - 0.12 && w.start <= pin.endSeconds + 0.12,
      )
      if (targetIdx < 0) {
        let bestDist = 0.65
        data.words.forEach((w, idx) => {
          const d = Math.abs(w.start - pin.startSeconds)
          if (d < bestDist) {
            bestDist = d
            targetIdx = idx
          }
        })
      }
      if (targetIdx >= 0) {
        const list = map.get(targetIdx) ?? []
        list.push(pin)
        map.set(targetIdx, list)
      }
    }
    return map
  }, [pins, data.words])

  return (
    <div
      data-slot="human-script-panel"
      data-tour={tourId}
      className={cn(
        "relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background",
        embedded && "border-t border-subtle",
        className,
      )}
    >
      {/* Clean Minimal Editorial Script Header — zero overlap between live word timecode and hint */}
      <div
        className={cn(
          "flex shrink-0 items-center justify-between gap-2 border-b border-subtle px-4",
          embedded ? "h-8 bg-muted" : "h-9 bg-background",
        )}
      >
        <span className="shrink-0 text-xs font-medium text-foreground">
          {t("workbench.timeline.transcriptTab")}
        </span>

        <div className="flex min-w-0 items-center justify-end gap-2 overflow-hidden">
          {phraseSelectMode || wordRangeAnchor !== null ? (
            <span className="truncate text-xs text-foreground">
              {wordRangeAnchor !== null
                ? t("workbench.timeline.selectPhraseEndHint")
                : t("workbench.timeline.selectPhraseHint")}
            </span>
          ) : inspectedWord ? (
            <span
              data-slot="script-word-timestamp"
              className="wb-meta-num max-w-44 truncate rounded-sm border border-subtle bg-card px-2 py-1 text-muted-foreground"
            >
              <span className="text-foreground">{formatHardwareTimecode(inspectedWord.start)}</span>
              <span className="mx-1 opacity-45">·</span>
              <span>{inspectedWord.text.trim()}</span>
            </span>
          ) : (
            <span className="wb-meta-num hidden truncate text-muted-foreground opacity-75 sm:inline">
              {t("workbench.timeline.scriptHint")}
            </span>
          )}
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

      {/* Unified Opus Clip–style continuous transcript canvas (no scene splits; every word is a zero-reflow tab) */}
      {loading ? (
        <div className="flex flex-1 items-center justify-center py-6">
          <Spinner size={16} label={t("common.loading")} />
        </div>
      ) : !data.hasTranscript ? (
        <div className="flex flex-1 items-center justify-center px-5 py-8 text-center text-xs text-muted-foreground">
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
            setHoveredWordIdx(null)
            if (wordDragRef.current?.dragged) finishWordDrag()
            else wordDragRef.current = null
          }}
          data-slot="script-continuous-canvas"
          className={cn(
            "wb-script-scroll flex-1 overflow-y-auto thin-scroll",
            embedded ? "px-3.5 pt-2 pb-4" : "px-4 pt-2.5 pb-5",
          )}
        >
          {data.words.length > 0 ? (
            <div
              ref={flowRef}
              className="relative flex flex-wrap items-baseline gap-y-0.5 text-sm leading-5 select-none"
            >
                {/* Single GPU-accelerated sliding tab pill behind the active word (zero reflow, zero inversion flash) */}
                <span
                  aria-hidden="true"
                  data-slot="script-word-pill"
                  data-instant={pillRect.instant ? "true" : "false"}
                  style={{
                    transform: `translate3d(${pillRect.x}px, ${pillRect.y}px, 0)`,
                    width: `${pillRect.w}px`,
                    height: `${pillRect.h}px`,
                    opacity: pillRect.visible ? 1 : 0,
                  }}
                  className="wb-word-tab-pill pointer-events-none absolute top-0 left-0 z-0"
                />

                {data.words.map((word, idx) => {
                  const prevWord = idx > 0 ? data.words[idx - 1] : undefined
                  const nextWord = data.words[idx + 1]?.text
                  const isParagraphBreak =
                    prevWord != null &&
                    word.start - prevWord.end >= 0.85 &&
                    /[。！？!?]$/.test(prevWord.text.trim())
                  const isActive = idx === displayWordIndex
                  const isSpoken = displayWordIndex >= 0 && idx < displayWordIndex
                  const inRange =
                    selectedRange != null &&
                    word.end > selectedRange.start + 0.02 &&
                    word.start < selectedRange.end - 0.02
                  const anchoredPins = pinAnchorsByWordIdx.get(idx)
                  const isPinnedSpan = pins.some(
                    (p) =>
                      word.end > p.startSeconds - 0.05 &&
                      word.start < Math.max(p.endSeconds, p.startSeconds + 0.2) + 0.05,
                  )

                  return (
                    <span key={`${idx}:${word.start}`} className="contents">
                      {isParagraphBreak ? (
                        <span aria-hidden="true" className="h-2 basis-full" />
                      ) : null}
                      <span className="z-10 inline-flex items-baseline">
                        {anchoredPins?.map((pin) => (
                          <button
                            key={pin.key}
                            type="button"
                            data-slot="script-director-pin"
                            data-pin-index={pin.index}
                            title={
                              pin.note
                                ? `#${pin.index} · ${pin.note}`
                                : `#${pin.index} · ${formatClockSeconds(pin.startSeconds)}`
                            }
                            onClick={(e) => {
                              e.stopPropagation()
                              onSeek(pin.startSeconds)
                              onFocusPin?.(pin)
                            }}
                            className={cn(
                              "wb-micro-badge mr-1 inline-flex size-4 shrink-0 translate-y-[-1px] cursor-pointer items-center justify-center rounded-full bg-foreground font-semibold text-background transition-transform hover:scale-110 focus-visible:outline-2 focus-visible:outline-ring",
                              focusedPinKey === pin.key && "scale-110",
                            )}
                          >
                            {pin.index}
                          </button>
                        ))}
                        <button
                          ref={(node) => {
                            if (node) wordElsRef.current.set(idx, node)
                            else wordElsRef.current.delete(idx)
                          }}
                          type="button"
                          data-timeline-word-idx={idx}
                          data-active={isActive ? "true" : "false"}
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
                            setHoveredWordIdx(idx)
                            const wd = wordDragRef.current
                            if (wd && wd.anchorIdx !== idx) {
                              wd.dragged = true
                              wd.latestEl = e.currentTarget
                              wd.latestRange = commitWordSpan(wd.anchorIdx, idx, false)
                            }
                          }}
                          onClick={(e) => handleWordClick(word, idx, e.shiftKey, e.currentTarget)}
                          className={cn(
                            "cursor-pointer rounded-sm px-0.5 py-0.5 transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-ring",
                            needsTrailingSpace(word.text, nextWord) && "mr-1",
                            isActive
                              ? "font-medium text-foreground"
                              : inRange
                                ? "bg-accent text-foreground underline decoration-foreground underline-offset-4"
                                : isPinnedSpan
                                  ? "text-foreground underline decoration-border-strong decoration-dotted underline-offset-4 hover:bg-accent"
                                  : isSpoken
                                    ? "text-foreground opacity-90 hover:bg-accent"
                                    : "text-muted-foreground hover:bg-accent hover:text-foreground",
                          )}
                        >
                          {word.text}
                        </button>
                      </span>
                    </span>
                  )
                })}
            </div>
          ) : fallbackNarration ? (
            <p className="text-sm leading-6 whitespace-pre-wrap text-muted-foreground">
              {fallbackNarration}
            </p>
          ) : null}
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

export interface SemanticTimelineDrawerProps {
  data: SemanticTimelineData
  loading?: boolean
  currentSeconds: number
  playing: boolean
  liveAudioLevels?: FourBusLevels | null
  liveEditing?: boolean
  sceneThumbs?: Readonly<Record<string, string>>
  stripFrames?: readonly FilmstripFrame[]
  hoverThumb?: string | null
  onHoverSecondsChange?: (seconds: number | null) => void
  isPortrait?: boolean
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
  pins?: DirectorPin[]
  focusedPinKey?: string | null
  onFocusPin?: (pin: DirectorPin) => void
  tourId?: string
  rhythmTourId?: string
  onClose?: () => void
}

export function SemanticTimelineDrawer({
  data,
  loading = false,
  currentSeconds,
  playing,
  liveAudioLevels = null,
  liveEditing = false,
  sceneThumbs,
  stripFrames,
  hoverThumb = null,
  onHoverSecondsChange,
  isPortrait = false,
  layout = "bottom",
  onSeek,
  onPlay,
  onPause,
  onCiteTarget,
  onSendTargetDirect,
  selectedRange,
  onSelectedRangeChange,
  onOpenAnnotation,
  pins = [],
  focusedPinKey = null,
  onFocusPin,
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
          playing={playing}
          liveAudioLevels={liveAudioLevels}
          liveEditing={liveEditing}
          isPortrait={isPortrait}
          selectedRange={range}
          onSelectedRangeChange={setRange}
          onSeek={onSeek}
          onPause={onPause}
          onOpenAnnotation={handleOpenAnnotation}
          pins={pins}
          focusedPinKey={focusedPinKey}
          onFocusPin={onFocusPin}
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
            pins={pins}
            focusedPinKey={focusedPinKey}
            onFocusPin={onFocusPin}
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
            pins={pins}
            focusedPinKey={focusedPinKey}
            onFocusPin={onFocusPin}
            tourId={tourId}
            onClose={effectiveLayout === "vertical-split" ? onClose : undefined}
          />
        ) : null}
        <RhythmXRayStrip
          data={data}
          loading={loading}
          currentSeconds={currentSeconds}
          playing={playing}
          liveAudioLevels={liveAudioLevels}
          liveEditing={liveEditing}
          sceneThumbs={sceneThumbs}
          stripFrames={stripFrames}
          hoverThumb={hoverThumb}
          onHoverSecondsChange={onHoverSecondsChange}
          isPortrait={isPortrait}
          selectedRange={range}
          onSelectedRangeChange={setRange}
          onSeek={onSeek}
          onPause={onPause}
          onOpenAnnotation={handleOpenAnnotation}
          pins={pins}
          focusedPinKey={focusedPinKey}
          onFocusPin={onFocusPin}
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
