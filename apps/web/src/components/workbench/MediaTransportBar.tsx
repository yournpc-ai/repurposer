"use client"

import { useEffect, useState, type CSSProperties } from "react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import { Clock, Layers, Pause, Play, Scan, Volume2, VolumeX, X } from "@/components/ui/icons"
import { useIsMobile } from "@/hooks/use-mobile"
import { formatMediaTimeMs, formatTimeRange } from "@/lib/mediaRegionSelection"
import { cn } from "@/lib/utils"

export function formatClockSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00"
  const total = Math.floor(seconds)
  const hrs = Math.floor(total / 3600)
  const mins = Math.floor((total % 3600) / 60)
  const secs = total % 60
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`
  }
  return `${mins}:${String(secs).padStart(2, "0")}`
}

export function formatCitationTimestamp(seconds: number): string {
  return formatMediaTimeMs(Math.max(0, seconds) * 1000)
    .replace(/^0/, "")
    .replace(/\.?0+$/, "")
}

export interface MediaTransportBarProps {
  playing: boolean
  playLabel: string
  pauseLabel: string
  playDisabled?: boolean
  onTogglePlay: () => void
  onPause?: () => void
  currentSeconds: number
  durationSeconds: number
  sliderAriaLabel: string
  sliderMin?: number
  sliderMax: number
  sliderStep?: number | "any"
  sliderValue: number
  sliderDisabled?: boolean
  onSliderChange: (value: number) => void
  /** Normalized 0..1 boundary positions for subtle cut ticks along the rail. */
  cutMarkers?: number[]
  /** Resets active range selection when the underlying media source changes. */
  resetKey?: string
  onCiteTime?: (seconds: number) => void
  onCiteRange?: (startSeconds: number, endSeconds: number) => void
  timelineExpanded?: boolean
  timelineTourId?: string
  onToggleTimeline?: () => void
  annotating?: boolean
  annotateDisabled?: boolean
  annotateTourId?: string
  onToggleAnnotate?: () => void
  muted?: boolean
  onToggleMute?: () => void
  /** Set to "muted" when hosted inside a `bg-muted` well so nested surfaces invert to `bg-card`. */
  surface?: "card" | "muted"
  className?: string
}

export function MediaTransportBar({
  playing,
  playLabel,
  pauseLabel,
  playDisabled = false,
  onTogglePlay,
  onPause,
  currentSeconds,
  durationSeconds,
  sliderAriaLabel,
  sliderMin = 0,
  sliderMax,
  sliderStep,
  sliderValue,
  sliderDisabled = false,
  onSliderChange,
  cutMarkers,
  resetKey,
  onCiteTime,
  onCiteRange,
  timelineExpanded = false,
  timelineTourId,
  onToggleTimeline,
  annotating = false,
  annotateDisabled = false,
  annotateTourId,
  onToggleAnnotate,
  muted,
  onToggleMute,
  surface = "card",
  className,
}: MediaTransportBarProps) {
  const { t } = useTranslation()
  const isMobile = useIsMobile()
  const prefersReducedMotion = Boolean(useReducedMotion())
  const [rangeAnchor, setRangeAnchor] = useState<number | null>(null)
  const hideInlineScrubber = timelineExpanded && !isMobile

  useEffect(() => {
    setRangeAnchor(null)
  }, [resetKey])

  useEffect(() => {
    if (rangeAnchor === null) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setRangeAnchor(null)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [rangeAnchor])

  const span = sliderMax - sliderMin
  const playedRatio = span > 0 ? Math.max(0, Math.min(1, (sliderValue - sliderMin) / span)) : 0
  const displayedCurrent =
    durationSeconds > 0 && currentSeconds >= durationSeconds - 0.05
      ? durationSeconds
      : currentSeconds

  const rangeStart = rangeAnchor === null ? 0 : Math.min(rangeAnchor, currentSeconds)
  const rangeEnd = rangeAnchor === null ? 0 : Math.max(rangeAnchor, currentSeconds)
  const hasRangeSpan = rangeAnchor !== null && rangeEnd - rangeStart >= 0.05
  const rangeLeftPct =
    durationSeconds > 0 ? Math.max(0, Math.min(100, (rangeStart / durationSeconds) * 100)) : 0
  const rangeRightPct =
    durationSeconds > 0 ? Math.max(rangeLeftPct, Math.min(100, (rangeEnd / durationSeconds) * 100)) : 0

  const handleToggleRange = () => {
    if (rangeAnchor !== null) {
      setRangeAnchor(null)
      return
    }
    onPause?.()
    setRangeAnchor(Math.max(0, currentSeconds))
  }

  const handleCommitRange = () => {
    if (rangeAnchor === null) return
    if (hasRangeSpan && onCiteRange) {
      onCiteRange(rangeStart, rangeEnd)
    } else if (onCiteTime) {
      onCiteTime(rangeStart)
    } else if (onCiteRange) {
      onCiteRange(rangeStart, rangeEnd)
    }
    setRangeAnchor(null)
  }

  return (
    <div className={cn("flex shrink-0 flex-col gap-2", className)}>
      {rangeAnchor !== null ? (
        <div
          data-slot="time-range-bar"
          className={cn(
            "flex items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-xs",
            surface === "muted" ? "bg-card border border-subtle" : "bg-muted",
          )}
        >
          <div className="flex min-w-0 items-center gap-2">
            <span className="shrink-0 font-mono text-xs tabular-nums text-foreground">
              {hasRangeSpan
                ? formatTimeRange(rangeStart, rangeEnd)
                : formatCitationTimestamp(rangeStart)}
            </span>
            {!hasRangeSpan ? (
              <span className="truncate text-xs text-muted-foreground">
                {t("workbench.player.rangeHint")}
              </span>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button size="sm" variant="primary" onClick={handleCommitRange}>
              {hasRangeSpan ? t("workbench.player.citeRange") : t("workbench.player.citeTimeShort")}
            </Button>
            <IconButton
              size="sm"
              variant="ghost"
              icon={<X className="size-3.5" />}
              label={t("workbench.player.cancelRange")}
              onClick={() => setRangeAnchor(null)}
            />
          </div>
        </div>
      ) : null}

      <div className="flex items-center gap-1.5 sm:gap-2">
        <IconButton
          size="sm"
          label={playing ? pauseLabel : playLabel}
          icon={playing ? <Pause /> : <Play />}
          disabled={playDisabled}
          onClick={onTogglePlay}
        />

        <div className="flex shrink-0 items-center font-mono text-xs tabular-nums text-muted-foreground">
          {onCiteTime ? (
            <button
              type="button"
              disabled={sliderDisabled}
              title={t("workbench.player.citeTime")}
              aria-label={t("workbench.player.citeTime")}
              onClick={() => {
                onPause?.()
                onCiteTime(Math.max(0, currentSeconds))
              }}
              className="rounded-sm px-1 py-0.5 text-foreground transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-45"
            >
              {formatClockSeconds(displayedCurrent)}
            </button>
          ) : (
            <span className="px-0.5 text-foreground">{formatClockSeconds(displayedCurrent)}</span>
          )}
          <span className="hidden px-0.5 text-muted-foreground/50 sm:inline">/</span>
          <span className="hidden sm:inline">{formatClockSeconds(durationSeconds)}</span>
        </div>

        <div className="flex min-w-0 flex-1 items-center">
          <AnimatePresence initial={false}>
            {!hideInlineScrubber ? (
              <motion.div
                key="inline-scrubber"
                initial={prefersReducedMotion ? false : { opacity: 0, filter: "blur(4px)", scaleX: 0.98 }}
                animate={{ opacity: 1, filter: "blur(0px)", scaleX: 1 }}
                exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, filter: "blur(4px)", scaleX: 0.98 }}
                transition={prefersReducedMotion ? { duration: 0 } : { duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                className="relative flex min-w-0 flex-1 origin-left items-center"
              >
                {cutMarkers && cutMarkers.length > 0 ? (
                  <div aria-hidden="true" className="pointer-events-none absolute inset-x-[5px] top-1/2 -translate-y-1/2">
                    {cutMarkers.map((ratio, idx) => (
                      <span
                        key={idx}
                        style={{ left: `${Math.max(0, Math.min(100, ratio * 100))}%` }}
                        className="absolute top-1/2 h-2 w-px -translate-x-1/2 -translate-y-1/2 bg-border-strong"
                      />
                    ))}
                  </div>
                ) : null}

                {rangeAnchor !== null && hasRangeSpan ? (
                  <div
                    aria-hidden="true"
                    data-slot="time-range-highlight"
                    style={{
                      left: `calc(5px + (100% - 10px) * ${rangeLeftPct / 100})`,
                      width: `calc((100% - 10px) * ${(rangeRightPct - rangeLeftPct) / 100})`,
                    }}
                    className="pointer-events-none absolute top-1/2 h-[5px] -translate-y-1/2 rounded-sm bg-foreground"
                  />
                ) : null}

                <input
                  aria-label={sliderAriaLabel}
                  type="range"
                  min={sliderMin}
                  max={sliderMax}
                  step={sliderStep}
                  value={sliderValue}
                  disabled={sliderDisabled}
                  onChange={(event) => onSliderChange(event.currentTarget.valueAsNumber)}
                  style={{ "--played": `${playedRatio * 100}%` } as CSSProperties}
                  className="wb-seek relative z-10 min-w-0 flex-1"
                />
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>

        {onToggleTimeline ? (
          <IconButton
            size="sm"
            variant="ghost"
            icon={<Layers className="size-3.5" />}
            label={t(timelineExpanded ? "workbench.timeline.collapse" : "workbench.timeline.expand")}
            pressed={timelineExpanded}
            disabled={sliderDisabled}
            data-tour={timelineTourId}
            onClick={onToggleTimeline}
          />
        ) : onCiteRange && durationSeconds > 0 ? (
          <IconButton
            size="sm"
            variant="ghost"
            icon={<Clock className="size-3.5" />}
            label={t("workbench.player.markRange")}
            pressed={rangeAnchor !== null}
            disabled={sliderDisabled}
            onClick={handleToggleRange}
          />
        ) : null}

        {onToggleMute ? (
          <IconButton
            size="sm"
            variant="ghost"
            icon={muted ? <VolumeX className="size-3.5" /> : <Volume2 className="size-3.5" />}
            label={t(muted ? "workbench.player.unmute" : "workbench.player.mute")}
            onClick={onToggleMute}
          />
        ) : null}

        {onToggleAnnotate ? (
          <Button
            size="sm"
            variant={annotating ? "primary" : "secondary"}
            icon={<Scan className="size-3.5" />}
            aria-label={t("workbench.player.live.annotate")}
            title={t("workbench.player.live.annotate")}
            aria-pressed={annotating}
            disabled={annotateDisabled}
            data-tour={annotateTourId}
            onClick={onToggleAnnotate}
          >
            {t("workbench.player.live.annotateShort")}
          </Button>
        ) : null}
      </div>
    </div>
  )
}
