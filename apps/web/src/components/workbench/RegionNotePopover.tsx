"use client"

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type RefObject,
} from "react"
import { createPortal } from "react-dom"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import { Pause, Play, Scan, X } from "@/components/ui/icons"
import { Tooltip } from "@/components/ui/tooltip-clean"
import { useIsMobile } from "@/hooks/use-mobile"
import { cn } from "@/lib/utils"

const POPOVER_WIDTH_PX = 316
const POPOVER_EST_HEIGHT_PX = 108
const VIEWPORT_MARGIN_PX = 12

/** Subtle cinema-style inner corner brackets shown while explicit annotate mode is active. */
export function ViewfinderCorners({ className }: { className?: string }) {
  const corner =
    "pointer-events-none absolute size-3.5 border-warning drop-shadow-[0_1px_2px_rgba(0,0,0,0.75)]"
  return (
    <div aria-hidden="true" data-slot="viewfinder-corners" className={cn("pointer-events-none absolute inset-2.5", className)}>
      <span className={cn(corner, "top-0 left-0 rounded-tl-[2px] border-t-[1.5px] border-l-[1.5px]")} />
      <span className={cn(corner, "top-0 right-0 rounded-tr-[2px] border-t-[1.5px] border-r-[1.5px]")} />
      <span className={cn(corner, "bottom-0 left-0 rounded-bl-[2px] border-b-[1.5px] border-l-[1.5px]")} />
      <span className={cn(corner, "right-0 bottom-0 rounded-br-[2px] border-r-[1.5px] border-b-[1.5px]")} />
    </div>
  )
}

/** Smooth slide-in/out single-line hint on the stage perimeter so users discover direct frame box-select on hover. */
export function AnnotateHintPill({
  visible,
  label,
}: {
  visible: boolean
  label: string
}) {
  return (
    <div
      aria-live="polite"
      aria-hidden={!visible}
      data-slot="annotate-hint"
      data-visible={visible ? "true" : "false"}
      className={cn(
        "overlay-surface pointer-events-none absolute top-3 left-1/2 z-20 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center justify-center gap-1.5 rounded-full border border-strong px-3 py-1.5 text-center text-xs font-medium whitespace-nowrap text-foreground transition-all duration-200 ease-[var(--aui-ease)] motion-reduce:transition-none",
        visible ? "translate-y-0 opacity-100" : "-translate-y-3 opacity-0",
      )}
    >
      <Scan className="size-3.5 shrink-0 text-warning" aria-hidden="true" />
      <span className="truncate">{label}</span>
    </div>
  )
}

export interface NormalizedAnchorBox {
  x: number
  y: number
  width: number
  height: number
}

export interface ViewportAnchorRect {
  left: number
  top: number
  width: number
  height: number
}

/** Fallback relative anchor style when container has zero layout rect (e.g. jsdom). */
function fallbackRelativeStyle(anchor?: NormalizedAnchorBox): CSSProperties {
  if (!anchor) {
    return { left: "50%", bottom: "12px", transform: "translateX(-50%)" }
  }
  const bottom = anchor.y + anchor.height
  const spaceBelow = 1 - bottom
  const spaceAbove = anchor.y
  const rawCenterX = Math.max(0, Math.min(1, anchor.x + anchor.width / 2))
  const left = `clamp(min(158px, 50%), ${rawCenterX * 100}%, max(calc(100% - 158px), 50%))`
  if (spaceBelow >= 0.34) {
    return { left, top: `calc(${bottom * 100}% + 10px)`, transform: "translateX(-50%)" }
  }
  if (spaceAbove >= 0.34) {
    return { left, bottom: `calc(${(1 - anchor.y) * 100}% + 10px)`, transform: "translateX(-50%)" }
  }
  return { left: "50%", bottom: "12px", transform: "translateX(-50%)" }
}

/** Compute fixed viewport coordinates clamped safely inside the window so overflow-hidden monitors never clip buttons. */
function computeViewportPosition(
  rect: ViewportAnchorRect,
  popoverW: number,
  popoverH: number,
): CSSProperties {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280
  const vh = typeof window !== "undefined" ? window.innerHeight : 800
  const safeW = Math.min(popoverW, vw - VIEWPORT_MARGIN_PX * 2)
  const centerX = rect.left + rect.width / 2
  const left = Math.max(
    VIEWPORT_MARGIN_PX,
    Math.min(vw - safeW - VIEWPORT_MARGIN_PX, centerX - safeW / 2),
  )

  const belowTop = rect.top + rect.height + 10
  const aboveTop = rect.top - popoverH - 10

  let top: number
  if (belowTop + popoverH <= vh - VIEWPORT_MARGIN_PX) {
    top = belowTop
  } else if (aboveTop >= VIEWPORT_MARGIN_PX) {
    top = aboveTop
  } else {
    top = Math.max(VIEWPORT_MARGIN_PX, Math.min(vh - popoverH - VIEWPORT_MARGIN_PX, vh - popoverH - 16))
  }

  return {
    position: "fixed",
    left: Math.round(left),
    top: Math.round(top),
    width: Math.round(safeW),
  }
}

export interface RegionNotePopoverProps {
  /** Normalized 0..1 selection rectangle relative to the media frame (spatial frame selection). */
  anchor?: NormalizedAnchorBox
  /** Optional ref to the media frame element for viewport-safe portal positioning. */
  anchorContainerRef?: RefObject<HTMLElement | null>
  /** Explicit viewport anchor rect (used by Script word/tag selection and Rhythm Strip range selection). */
  viewportAnchor?: ViewportAnchorRect | null
  /** Quiet metadata displayed in the header (e.g. "0:47–0:51 · 「越渴越喝，越喝越渴」"). */
  metaLabel?: string
  /** Optional custom placeholder override. */
  placeholder?: string
  /** Optional dialog aria-label override. */
  dialogLabel?: string
  /** Optional time-range preview loop toggle (shown for Script & Rhythm Strip range selections). */
  previewPlaying?: boolean
  onTogglePreview?: () => void
  /** Scheme A default (Enter): append @mention + typed/spoken note into the left Composer. */
  onAddToComposer: (note: string) => void
  /** Optional direct-send shortcut (⌘↵ / Ctrl+↵ or secondary button). */
  onSendDirect?: (note: string) => void
  onCancel: () => void
  className?: string
}

/**
 * Single unified floating Note Popover shared by Video Frame box-select,
 * Human-Readable Script word/badge selection, and Rhythm Strip range selection.
 */
export function RegionNotePopover({
  anchor,
  anchorContainerRef,
  viewportAnchor,
  metaLabel,
  placeholder,
  dialogLabel,
  previewPlaying = false,
  onTogglePreview,
  onAddToComposer,
  onSendDirect,
  onCancel,
  className,
}: RegionNotePopoverProps) {
  const { t } = useTranslation()
  const isMobile = useIsMobile()
  const inputRef = useRef<HTMLInputElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const [note, setNote] = useState("")
  const [fixedStyle, setFixedStyle] = useState<CSSProperties | null>(null)

  useEffect(() => {
    setNote("")
    const id = requestAnimationFrame(() => inputRef.current?.focus())
    return () => cancelAnimationFrame(id)
  }, [metaLabel])

  useLayoutEffect(() => {
    if (isMobile) {
      setFixedStyle(null)
      return
    }

    const resolveRect = (): ViewportAnchorRect | null => {
      if (viewportAnchor && (viewportAnchor.width > 0 || viewportAnchor.height > 0 || viewportAnchor.left > 0 || viewportAnchor.top > 0)) {
        return viewportAnchor
      }
      const host = anchorContainerRef?.current
      if (host && anchor) {
        const b = host.getBoundingClientRect()
        if (b.width > 0 && b.height > 0) {
          return {
            left: b.left + anchor.x * b.width,
            top: b.top + anchor.y * b.height,
            width: Math.max(4, anchor.width * b.width),
            height: Math.max(4, anchor.height * b.height),
          }
        }
      }
      return null
    }

    const syncPosition = () => {
      const targetRect = resolveRect()
      if (!targetRect) {
        setFixedStyle(null)
        return
      }
      const measuredH = popoverRef.current?.offsetHeight || POPOVER_EST_HEIGHT_PX
      setFixedStyle(computeViewportPosition(targetRect, POPOVER_WIDTH_PX, measuredH))
    }

    syncPosition()
    window.addEventListener("resize", syncPosition)
    window.addEventListener("scroll", syncPosition, true)
    return () => {
      window.removeEventListener("resize", syncPosition)
      window.removeEventListener("scroll", syncPosition, true)
    }
  }, [isMobile, viewportAnchor, anchor, anchorContainerRef])

  const trimmed = note.trim()
  const resolvedPlaceholder = placeholder ?? t("workbench.player.annotatePlaceholder")
  const resolvedDialogLabel = dialogLabel ?? t("workbench.player.annotateDialogLabel")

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

  const usePortal = typeof document !== "undefined" && (isMobile || fixedStyle !== null)

  const content = (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label={resolvedDialogLabel}
      data-slot="region-note-popover"
      style={isMobile ? undefined : fixedStyle ?? fallbackRelativeStyle(anchor)}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerMove={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      className={cn(
        "overlay-surface flex flex-col gap-2.5 rounded-xl border border-strong p-3 text-popover-foreground",
        isMobile
          ? "fixed inset-x-3 bottom-3 z-[120] pb-[max(0.75rem,env(safe-area-inset-bottom))]"
          : fixedStyle
            ? "z-[120] max-w-[calc(100vw-1.5rem)]"
            : "absolute z-[120] w-[316px] max-w-[min(316px,calc(100cqw-1rem))]",
        className,
      )}
    >
      {/* Row 1: Flush-aligned anchor label + optional preview play + close */}
      {metaLabel || onTogglePreview ? (
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            {anchor ? (
              <span
                aria-hidden="true"
                className="inline-flex size-4 shrink-0 items-center justify-center rounded border border-subtle bg-card text-warning"
              >
                <Scan className="size-2.5" />
              </span>
            ) : null}
            <span className="min-w-0 truncate text-xs font-medium tabular-nums text-foreground">
              {metaLabel}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            {onTogglePreview ? (
              <Tooltip
                content={t(previewPlaying ? "workbench.player.pause" : "workbench.timeline.previewRange")}
                side="top"
              >
                <IconButton
                  size="sm"
                  variant="ghost"
                  title=""
                  icon={previewPlaying ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
                  label={t(previewPlaying ? "workbench.player.pause" : "workbench.timeline.previewRange")}
                  onClick={onTogglePreview}
                />
              </Tooltip>
            ) : null}
            <Tooltip content={`${t("common.cancel")} (Esc)`} side="top">
              <IconButton
                size="sm"
                variant="ghost"
                title=""
                icon={<X className="size-3.5" />}
                label={t("common.cancel")}
                onClick={onCancel}
              />
            </Tooltip>
          </div>
        </div>
      ) : null}

      {/* Row 2: 100% full-width input (zero voice mic clutter, crisp 1px warm focus border) */}
      <input
        ref={inputRef}
        type="text"
        value={note}
        onChange={(e) => setNote(e.currentTarget.value)}
        onKeyDown={handleKeyDown}
        placeholder={resolvedPlaceholder}
        aria-label={resolvedPlaceholder}
        className="h-9 w-full rounded-lg border border-subtle bg-card px-2.5 text-base text-foreground placeholder:text-muted-foreground transition-colors focus:border-warning focus:outline-none sm:h-8 sm:text-xs"
      />

      {/* Row 3: Clean flush-right action buttons (keyboard Enter / ⌘↵ work silently without noisy keycaps) */}
      <div className="flex items-center justify-end gap-1.5">
        <Button
          size="sm"
          variant={onSendDirect && trimmed ? "secondary" : "primary"}
          onClick={() => onAddToComposer(trimmed)}
        >
          {t("workbench.player.annotateAddToChat")}
        </Button>
        {onSendDirect ? (
          <Button
            size="sm"
            variant="primary"
            disabled={!trimmed}
            onClick={() => {
              if (trimmed) onSendDirect(trimmed)
            }}
          >
            {t("workbench.player.annotateSendDirect")}
          </Button>
        ) : null}
      </div>
    </div>
  )

  return usePortal ? createPortal(content, document.body) : content
}
