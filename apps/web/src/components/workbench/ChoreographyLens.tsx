"use client"

import { useMemo } from "react"
import { useTranslation } from "react-i18next"

import { IconButton } from "@/components/ui/icon-button-clean"
import {
  Film,
  Image as ImageIcon,
  MessageSquarePlus,
  Music2,
  SlidersHorizontal,
  Sparkles,
  X,
} from "@/components/ui/icons"
import { formatTimeRange } from "@/lib/mediaRegionSelection"
import {
  isMeaningfulMusicRole,
  sampleMomentTelemetry,
  type SemanticTimelineData,
  type SubBeatKind,
  type TimelineAnnotationTarget,
  type TimelineDirectorBeat,
  type TimelineSubBeat,
} from "@/lib/semanticTimeline"
import { cn } from "@/lib/utils"
import { formatClockSeconds } from "./MediaTransportBar"
import type { ViewportAnchorRect } from "./RegionNotePopover"

function rectFromElement(el: Element | null | undefined): ViewportAnchorRect | null {
  if (!el) return null
  const r = el.getBoundingClientRect()
  if (r.width === 0 && r.height === 0 && r.left === 0 && r.top === 0) return null
  return { left: r.left, top: r.top, width: r.width, height: r.height }
}

function SubBeatGlyph({ kind, className }: { kind: SubBeatKind; className?: string }) {
  switch (kind) {
    case "grade":
      return <SlidersHorizontal className={className} />
    case "overlay":
      return <ImageIcon className={className} />
    case "camera":
    case "cutaway":
    case "j_cut":
    case "l_cut":
      return <Film className={className} />
    default:
      return <Sparkles className={className} />
  }
}

function findBeatAt(beats: TimelineDirectorBeat[], seconds: number): TimelineDirectorBeat | null {
  if (!beats.length) return null
  return (
    beats.find((b) => seconds >= b.start - 0.02 && seconds <= b.end + 0.02) ??
    beats.reduce((best, b) => {
      const midBest = (best.start + best.end) / 2
      const midCur = (b.start + b.end) / 2
      return Math.abs(midCur - seconds) < Math.abs(midBest - seconds) ? b : best
    })
  )
}

function normalizeHeadingKey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^act\s*\d+\s*[·:.\-—–]?\s*/i, "")
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, " ")
    .trim()
}

function isDuplicateOfBeatTitle(subBeatLabel: string, beatTitle: string): boolean {
  const a = normalizeHeadingKey(subBeatLabel)
  const b = normalizeHeadingKey(beatTitle)
  if (!a || !b) return false
  if (a === b || b.startsWith(a) || a.startsWith(b)) return true
  const aTokens = a.split(" ").filter((tok) => tok.length >= 2)
  const bTokens = new Set(b.split(" ").filter((tok) => tok.length >= 2))
  if (aTokens.length >= 2 && bTokens.size >= 2) {
    const overlap = aTokens.filter((tok) => bTokens.has(tok)).length
    if (overlap / Math.min(aTokens.length, bTokens.size) >= 0.65) return true
  }
  return false
}

function isGranularSubBeat(sb: TimelineSubBeat, beat: TimelineDirectorBeat): boolean {
  if (sb.id.startsWith("syn:")) return false
  const label = (sb.label || "").trim()
  if (/^(?:act|scene)\s*\d+/i.test(label) || /^第\s*\d+\s*[幕场]/.test(label)) return false
  const beatSpan = Math.max(0, beat.end - beat.start)
  const sbSpan = Math.max(0, sb.endSeconds - sb.atSeconds)
  if (beatSpan > 0.5 && sbSpan >= beatSpan * 0.8) return false
  if (label && beat.title && isDuplicateOfBeatTitle(label, beat.title)) return false
  return true
}

function deriveStoryRoleKey(
  beat: TimelineDirectorBeat | null,
  allBeats: TimelineDirectorBeat[],
  tensionScore: number,
  inVacuum: boolean,
  duration: number,
  curveAnchors: SemanticTimelineData["curveAnchors"],
): string | null {
  if (!beat) return null
  if (beat.storyRole) return beat.storyRole
  if (inVacuum) return "breath"
  const peakAnchor = curveAnchors.find((a) => a.kind === "peak")
  if (
    peakAnchor &&
    peakAnchor.atSeconds >= beat.start - 0.1 &&
    peakAnchor.atSeconds <= beat.end + 0.1
  ) {
    return "climax"
  }
  const idx = allBeats.findIndex((b) => b.sceneId === beat.sceneId)
  if (idx === 0) return tensionScore >= 6.2 ? "hook" : "setup"
  if (allBeats.length >= 2 && idx === allBeats.length - 1) {
    return tensionScore >= 7.2 ? "payoff" : "outro"
  }
  if (tensionScore >= 7.5) return "climax"
  if (tensionScore >= 5.8) return idx === allBeats.length - 2 ? "turn" : "tension"
  if (duration > 0 && beat.start / duration >= 0.78) return "outro"
  return "setup"
}

export interface LiveChoreographyLensProps {
  data: SemanticTimelineData
  inspectSeconds: number
  onSeek: (seconds: number) => void
  onPause: () => void
  onOpenAnnotation: (
    target: TimelineAnnotationTarget,
    anchorRect?: ViewportAnchorRect | null,
    previewSpan?: { start: number; end: number } | null,
  ) => void
  /** Compact single-row bar used on mobile above the transcript. */
  compact?: boolean
  className?: string
}

/**
 * Playhead-locked Director Choreography Lens (replaces truncated horizontal `动效` text boxes).
 * Reveals in full, untruncated human language WHAT Story Beat, Motion/Camera Sub-Beats, Soundscape,
 * and Visual Look are locked together at `inspectSeconds`—and every chip is 1-click revisable.
 */
export function LiveChoreographyLens({
  data,
  inspectSeconds,
  onSeek,
  onPause,
  onOpenAnnotation,
  compact = false,
  className,
}: LiveChoreographyLensProps) {
  const { t, i18n } = useTranslation()
  const isZh = i18n.language.startsWith("zh")

  const activeBeat = useMemo(
    () => findBeatAt(data.directorBeats, inspectSeconds),
    [data.directorBeats, inspectSeconds],
  )
  const telemetry = useMemo(
    () => sampleMomentTelemetry(data, inspectSeconds),
    [data, inspectSeconds],
  )

  const derivedRoleKey = useMemo(
    () =>
      deriveStoryRoleKey(
        activeBeat,
        data.directorBeats,
        telemetry.tensionScore,
        telemetry.inVacuum,
        data.duration,
        data.curveAnchors,
      ),
    [
      activeBeat,
      data.directorBeats,
      telemetry.tensionScore,
      telemetry.inVacuum,
      data.duration,
      data.curveAnchors,
    ],
  )

  const storyRoleLabel = derivedRoleKey
    ? t(`workbench.timeline.storyRoles.${derivedRoleKey}`, { defaultValue: derivedRoleKey })
    : null

  const beatTensionScore =
    activeBeat?.emotionEnergy != null ? activeBeat.emotionEnergy : telemetry.tensionScore

  const stemShiftKey = activeBeat?.stemShift ?? telemetry.activeAct?.stemShift ?? null
  const soundShiftLabel = useMemo(() => {
    if (telemetry.inVacuum) return t("workbench.timeline.vacuumTitle")
    if (stemShiftKey && stemShiftKey !== "steady") {
      return t(`workbench.timeline.stemShifts.${stemShiftKey}`, { defaultValue: stemShiftKey })
    }
    if (telemetry.activeAct && isMeaningfulMusicRole(telemetry.activeAct.role)) {
      return t(`workbench.timeline.actRoles.${telemetry.activeAct.role}`, { defaultValue: telemetry.activeAct.role })
    }
    if (activeBeat?.soundRole) {
      return t(`workbench.timeline.soundRoles.${activeBeat.soundRole}`, { defaultValue: activeBeat.soundRole })
    }
    if (data.musicCurve.length === 0 && data.hasTranscript) {
      return t("workbench.timeline.soundRoles.pure_voice")
    }
    return null
  }, [telemetry.inVacuum, telemetry.activeAct, stemShiftKey, activeBeat?.soundRole, data.musicCurve.length, data.hasTranscript, t])

  const visibleSubBeats = useMemo(() => {
    if (!activeBeat) return []
    const items = activeBeat.subBeats.filter((sb) => isGranularSubBeat(sb, activeBeat))
    if (items.length <= 4) return items
    const activeFirst = [...items].sort((a, b) => {
      const aHit = inspectSeconds >= a.atSeconds - 0.05 && inspectSeconds <= a.endSeconds + 0.05 ? 0 : 1
      const bHit = inspectSeconds >= b.atSeconds - 0.05 && inspectSeconds <= b.endSeconds + 0.05 ? 0 : 1
      return aHit - bHit || a.atSeconds - b.atSeconds
    })
    return activeFirst.slice(0, 4)
  }, [activeBeat, inspectSeconds])

  const formatSubBeatLabel = (sb: TimelineSubBeat): string => {
    if (sb.kind === "camera") {
      const dirKey = sb.detail ? `workbench.timeline.cameraKinds.${sb.detail}` : null
      const prefix = dirKey ? t(dirKey, { defaultValue: t("workbench.timeline.cameraKinds.camera") }) : t("workbench.timeline.cameraKinds.camera")
      return sb.label && sb.label !== sb.detail ? `${prefix} ${sb.label}` : prefix
    }
    if (sb.label) return sb.label
    switch (sb.kind) {
      case "grade":
        return t("workbench.timeline.craftFallbackGrade")
      case "overlay":
        return t("workbench.timeline.craftFallbackOverlay")
      case "cutaway":
        return t("workbench.timeline.craftFallbackCutaway")
      default:
        return t("workbench.timeline.craftFallbackMotion")
    }
  }

  const handleSubBeatClick = (sb: TimelineSubBeat, el: HTMLButtonElement) => {
    onPause()
    onSeek(sb.atSeconds)
    const displayLabel = formatSubBeatLabel(sb)
    const matchedClip = sb.clipId
      ? data.visualClips.find((c) => c.clipId === sb.clipId) ?? null
      : null
    const span = {
      start: sb.atSeconds,
      end: Math.max(sb.atSeconds + 0.35, sb.endSeconds),
    }
    if (matchedClip && sb.id.startsWith("syn:")) {
      onOpenAnnotation({ kind: "clip", clip: matchedClip, displayLabel }, rectFromElement(el), span)
    } else {
      onOpenAnnotation({ kind: "sub_beat", subBeat: sb, displayLabel }, rectFromElement(el), span)
    }
  }

  const handleSoundChipClick = (el: HTMLButtonElement) => {
    onPause()
    if (telemetry.inVacuum && telemetry.activeVacuum) {
      const vw = telemetry.activeVacuum
      onSeek(vw.start)
      onOpenAnnotation(
        { kind: "vacuum", vacuum: vw, modeLabel: t("workbench.timeline.vacuumTitle") },
        rectFromElement(el),
        { start: vw.start, end: vw.end },
      )
      return
    }
    if (telemetry.nearbySfx) {
      const sfx = telemetry.nearbySfx
      onSeek(sfx.start)
      onOpenAnnotation(
        { kind: "sfx", sfx, displayLabel: sfx.label || t("workbench.timeline.sfxHitFallback") },
        rectFromElement(el),
        { start: sfx.start, end: Math.max(sfx.end, sfx.start + 0.5) },
      )
      return
    }
    if (telemetry.activeAct) {
      const act = telemetry.activeAct
      onSeek(act.start)
      onOpenAnnotation(
        { kind: "music_act", act, roleLabel: soundShiftLabel || act.role },
        rectFromElement(el),
        { start: act.start, end: act.end },
      )
      return
    }
    if (activeBeat) {
      onSeek(activeBeat.start)
      onOpenAnnotation(
        {
          kind: "range",
          start: activeBeat.start,
          end: activeBeat.end,
          snippet: soundShiftLabel || activeBeat.title,
        },
        rectFromElement(el),
        { start: activeBeat.start, end: activeBeat.end },
      )
    }
  }

  const lookTitle = data.visualLook
    ? isZh
      ? data.visualLook.titleZh
      : data.visualLook.title
    : null

  if (!activeBeat && !data.visualLook && !soundShiftLabel) return null

  if (compact) {
    return (
      <div
        data-slot="live-choreography-lens"
        data-compact="true"
        className={cn(
          "flex shrink-0 items-center gap-2 overflow-x-auto border-b border-subtle bg-muted px-3 py-1.5 text-xs no-scrollbar",
          className,
        )}
      >
        {activeBeat ? (
          <span className="wb-micro-badge shrink-0 rounded-xs bg-card px-1.5 py-0.5 text-foreground">
            {String(activeBeat.number).padStart(2, "0")}
          </span>
        ) : null}
        {activeBeat?.title ? (
          <span className="shrink-0 truncate font-medium text-foreground max-w-36">
            {activeBeat.title}
          </span>
        ) : null}
        {visibleSubBeats[0] ? (
          <button
            type="button"
            data-slot="lens-sub-beat-chip"
            onClick={(e) => handleSubBeatClick(visibleSubBeats[0], e.currentTarget)}
            className="flex shrink-0 cursor-pointer items-center gap-1 rounded-sm border border-subtle bg-card px-1.5 py-0.5 text-xs text-foreground"
          >
            <SubBeatGlyph kind={visibleSubBeats[0].kind} className="size-3 shrink-0 opacity-70" />
            <span className="max-w-32 truncate">{formatSubBeatLabel(visibleSubBeats[0])}</span>
          </button>
        ) : null}
        {soundShiftLabel ? (
          <button
            type="button"
            data-slot="lens-sound-chip"
            onClick={(e) => handleSoundChipClick(e.currentTarget)}
            className={cn(
              "flex shrink-0 cursor-pointer items-center gap-1 rounded-sm border px-1.5 py-0.5 text-xs",
              telemetry.inVacuum
                ? "border-transparent bg-foreground text-background"
                : "border-subtle bg-card text-muted-foreground",
            )}
          >
            <Music2 className="size-3 shrink-0 opacity-70" />
            <span>{soundShiftLabel}</span>
          </button>
        ) : null}
      </div>
    )
  }

  return (
    <div
      data-slot="live-choreography-lens"
      className={cn(
        "flex shrink-0 flex-col gap-1.5 border-b border-subtle bg-inset px-3.5 py-2.5",
        className,
      )}
    >
      {/* Row 1: Story Beat Identity + Role/Energy + Optional Visual Look Swatch Anchor */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {activeBeat ? (
            <span className="wb-micro-badge shrink-0 rounded-xs bg-foreground px-1.5 py-0.5 text-background">
              {String(activeBeat.number).padStart(2, "0")}
            </span>
          ) : null}
          <span className="min-w-0 truncate text-xs font-medium text-foreground">
            {activeBeat?.title ||
              (activeBeat
                ? t("workbench.timeline.sceneFallback", { number: activeBeat.number })
                : t("workbench.timeline.lensTitle"))}
          </span>
          {storyRoleLabel ? (
            <span className="wb-micro-badge shrink-0 rounded-xs border border-subtle bg-card px-1.5 py-0.5 text-muted-foreground">
              {storyRoleLabel}
            </span>
          ) : null}
          {activeBeat && data.energyCurve.length > 0 ? (
            <span
              data-slot="lens-emotion-energy"
              className="wb-micro-badge shrink-0 font-medium tabular-nums text-warning"
            >
              {Number.isInteger(beatTensionScore) ? beatTensionScore : beatTensionScore.toFixed(1)}/10
            </span>
          ) : null}
          {soundShiftLabel ? (
            <span
              data-slot="lens-sound-cue"
              className="wb-micro-badge hidden shrink-0 text-muted-foreground opacity-75 sm:inline"
            >
              · {soundShiftLabel}
            </span>
          ) : null}
        </div>

        {data.visualLook && lookTitle ? (
          <button
            type="button"
            data-slot="lens-visual-look-anchor"
            title={t("workbench.timeline.visualLookHint", { title: lookTitle })}
            onClick={(e) => {
              onPause()
              onOpenAnnotation(
                {
                  kind: "visual_look",
                  look: data.visualLook,
                  styleAnchor: data.styleAnchor,
                  displayLabel: lookTitle,
                },
                rectFromElement(e.currentTarget),
                null,
              )
            }}
            className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-sm border border-subtle bg-card px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:border-strong hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <span aria-hidden="true" className="flex items-center gap-0.5">
              {data.visualLook.swatches.slice(0, 3).map((hex, idx) => (
                <span
                  key={`${hex}:${idx}`}
                  style={{ backgroundColor: hex }}
                  className="size-1.5 rounded-full border border-subtle"
                />
              ))}
            </span>
            <span className="wb-micro-badge max-w-24 truncate text-foreground">
              {lookTitle}
            </span>
          </button>
        ) : null}
      </div>

      {/* Row 2: Full, untruncated Director Rationale (WHY/WHAT AI staged here) */}
      {activeBeat?.rationale && activeBeat.rationale !== activeBeat.title ? (
        <p
          data-slot="lens-rationale"
          className="text-xs leading-relaxed text-muted-foreground"
        >
          {activeBeat.rationale}
        </p>
      ) : null}

      {/* Row 3: Shown ONLY when genuine authored granular sub-beats exist (zero duplicate Act buttons or redundant sound buttons) */}
      {visibleSubBeats.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1 pt-0.5">
          {visibleSubBeats.map((sb) => {
            const isNow =
              inspectSeconds >= sb.atSeconds - 0.05 && inspectSeconds <= sb.endSeconds + 0.05
            const label = formatSubBeatLabel(sb)
            return (
              <button
                key={sb.id}
                type="button"
                data-slot="lens-sub-beat-chip"
                data-active={isNow ? "true" : "false"}
                title={`${label} (${formatTimeRange(sb.atSeconds, sb.endSeconds)}) · ${t("workbench.timeline.lensChipHint")}`}
                onClick={(e) => handleSubBeatClick(sb, e.currentTarget)}
                className={cn(
                  "flex max-w-full cursor-pointer items-center gap-1 rounded-sm border px-1.5 py-0.5 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                  isNow
                    ? "border-strong bg-muted text-foreground"
                    : "border-subtle bg-card text-muted-foreground hover:border-strong hover:text-foreground",
                )}
              >
                <SubBeatGlyph kind={sb.kind} className="size-3 shrink-0 opacity-75" />
                <span className="max-w-44 truncate">{label}</span>
              </button>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}

export interface VisualBeatSheetPanelProps {
  data: SemanticTimelineData
  inspectSeconds: number
  onSeek: (seconds: number) => void
  onPause: () => void
  onHoverSpanChange?: (span: { start: number; end: number } | null) => void
  onOpenAnnotation: (
    target: TimelineAnnotationTarget,
    anchorRect?: ViewportAnchorRect | null,
    previewSpan?: { start: number; end: number } | null,
  ) => void
  onCollapse?: () => void
  className?: string
}

/**
 * Clean Swiss typographic Visual Beat Sheet shown on pure-visual (no-voice) cuts like Rainy Kyoto.
 * Collapsible to give 16:9 atmospheric cuts 100% monitor width whenever desired.
 */
export function VisualBeatSheetPanel({
  data,
  inspectSeconds,
  onSeek,
  onPause,
  onHoverSpanChange,
  onOpenAnnotation,
  onCollapse,
  className,
}: VisualBeatSheetPanelProps) {
  const { t } = useTranslation()

  return (
    <div
      data-slot="visual-beat-sheet"
      className={cn("flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background", className)}
    >
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-subtle px-3.5">
        <span className="text-xs font-medium text-foreground">
          {t("workbench.timeline.visualBeatsTitle")}
        </span>
        {onCollapse ? (
          <IconButton
            size="sm"
            variant="ghost"
            icon={<X className="size-3.5" />}
            label={t("workbench.timeline.hideVisualBeats")}
            onClick={onCollapse}
          />
        ) : null}
      </div>

      <LiveChoreographyLens
        data={data}
        inspectSeconds={inspectSeconds}
        onSeek={onSeek}
        onPause={onPause}
        onOpenAnnotation={onOpenAnnotation}
      />

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden pt-1.5 pb-3">
        <div
          onPointerLeave={() => onHoverSpanChange?.(null)}
          className="wb-script-scroll min-h-0 flex-1 overflow-y-auto pt-1 pb-4 thin-scroll"
        >
        {data.directorBeats.map((beat) => {
          const isActive =
            inspectSeconds >= beat.start - 0.02 && inspectSeconds <= beat.end + 0.02
          const barOpacity =
            beat.emotionEnergy != null ? Math.max(0.18, beat.emotionEnergy / 10) : isActive ? 0.85 : 0.22
          const shiftText =
            beat.stemShift && beat.stemShift !== "steady"
              ? t(`workbench.timeline.stemShifts.${beat.stemShift}`, { defaultValue: beat.stemShift })
              : null

          const granularSubs = beat.subBeats.filter((sb) => isGranularSubBeat(sb, beat))

          return (
            <div
              key={beat.sceneId}
              data-slot="visual-beat-row"
              data-active={isActive ? "true" : "false"}
              onPointerEnter={() => onHoverSpanChange?.({ start: beat.start, end: beat.end })}
              onClick={() => onSeek(beat.start)}
              onDoubleClick={(e) => {
                e.stopPropagation()
                onPause()
                onSeek(beat.start)
                onOpenAnnotation(
                  { kind: "range", start: beat.start, end: beat.end, snippet: beat.title },
                  rectFromElement(e.currentTarget),
                  { start: beat.start, end: beat.end },
                )
              }}
              className={cn(
                "group relative flex cursor-pointer gap-2.5 border-b border-subtle px-3.5 py-2.5 transition-colors",
                isActive ? "bg-muted" : "hover:bg-accent",
              )}
            >
              {/* Left 2px vertical emotional tension bar */}
              <span
                aria-hidden="true"
                style={{ opacity: barOpacity }}
                className="w-0.5 shrink-0 rounded-full bg-foreground"
              />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="wb-meta-num shrink-0 text-muted-foreground">
                      {formatClockSeconds(beat.start)}
                    </span>
                    <span className="truncate text-xs font-medium text-foreground">
                      {beat.title ||
                        t("workbench.timeline.sceneFallback", { number: beat.number })}
                    </span>
                  </div>
                  <button
                    type="button"
                    aria-label={t("workbench.timeline.reviseBeat")}
                    title={t("workbench.timeline.reviseBeat")}
                    onClick={(e) => {
                      e.stopPropagation()
                      onPause()
                      onSeek(beat.start)
                      onOpenAnnotation(
                        { kind: "range", start: beat.start, end: beat.end, snippet: beat.title },
                        rectFromElement(e.currentTarget),
                        { start: beat.start, end: beat.end },
                      )
                    }}
                    className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 hover:bg-card hover:text-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <MessageSquarePlus className="size-3.5" />
                  </button>
                </div>
                {beat.rationale && beat.rationale !== beat.title ? (
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {beat.rationale}
                  </p>
                ) : null}
                {shiftText || granularSubs.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1 pt-0.5">
                    {granularSubs.slice(0, 2).map((sb) => (
                      <span
                        key={sb.id}
                        className="wb-micro-badge rounded-xs border border-subtle bg-card px-1.5 py-0.5 text-muted-foreground"
                      >
                        {sb.label}
                      </span>
                    ))}
                    {shiftText ? (
                      <span className="wb-micro-badge rounded-xs border border-subtle bg-background px-1.5 py-0.5 text-muted-foreground">
                        {shiftText}
                      </span>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
          )
        })}
        </div>
      </div>
    </div>
  )
}
