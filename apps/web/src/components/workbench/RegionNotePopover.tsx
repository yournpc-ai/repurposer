"use client"

import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import { X } from "@/components/ui/icons"
import { useIsMobile } from "@/hooks/use-mobile"
import { cn } from "@/lib/utils"

/** Subtle cinema-style inner corner brackets shown while explicit annotate mode is active. */
export function ViewfinderCorners({ className }: { className?: string }) {
  const corner =
    "pointer-events-none absolute size-3 border-white/90 drop-shadow-[0_1px_2px_rgba(0,0,0,0.75)]"
  return (
    <div aria-hidden="true" data-slot="viewfinder-corners" className={cn("pointer-events-none absolute inset-2.5", className)}>
      <span className={cn(corner, "top-0 left-0 rounded-tl-[2px] border-t-[1.5px] border-l-[1.5px]")} />
      <span className={cn(corner, "top-0 right-0 rounded-tr-[2px] border-t-[1.5px] border-r-[1.5px]")} />
      <span className={cn(corner, "bottom-0 left-0 rounded-bl-[2px] border-b-[1.5px] border-l-[1.5px]")} />
      <span className={cn(corner, "right-0 bottom-0 rounded-br-[2px] border-r-[1.5px] border-b-[1.5px]")} />
    </div>
  )
}

/** High-contrast hint rendered on the outer stage perimeter so it never collides with media subtitles. */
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
      data-slot="annotate-hint"
      className={cn(
        "overlay-surface pointer-events-none absolute bottom-3 left-1/2 z-20 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center justify-center rounded-lg border border-subtle px-3 py-1.5 text-center text-xs text-foreground transition-all duration-150 ease-out motion-reduce:transition-none",
        visible ? "translate-y-0 opacity-100" : "translate-y-2 opacity-0",
      )}
    >
      {label}
    </div>
  )
}

export interface NormalizedAnchorBox {
  x: number
  y: number
  width: number
  height: number
}

/** Compute an unclipped overlay position anchored cleanly near the selected box/point. */
function popoverAnchorStyle(anchor: NormalizedAnchorBox): CSSProperties {
  const bottom = anchor.y + anchor.height
  const spaceBelow = 1 - bottom
  const spaceAbove = anchor.y
  const rawCenterX = Math.max(0, Math.min(1, anchor.x + anchor.width / 2))
  // Keep a 280px centered popover inside wide frames, and centered on narrow portrait frames.
  const left = `clamp(min(148px, 50%), ${rawCenterX * 100}%, max(calc(100% - 148px), 50%))`

  // Prefer placing below the selection; flip above when near the bottom; fallback inside bottom if huge.
  if (spaceBelow >= 0.28) {
    return {
      left,
      top: `calc(${bottom * 100}% + 10px)`,
      transform: "translateX(-50%)",
    }
  }
  if (spaceAbove >= 0.28) {
    return {
      left,
      bottom: `calc(${(1 - anchor.y) * 100}% + 10px)`,
      transform: "translateX(-50%)",
    }
  }
  return {
    left: "50%",
    bottom: "12px",
    transform: "translateX(-50%)",
  }
}

export interface RegionNotePopoverProps {
  /** Normalized 0..1 selection rectangle relative to the stage container. */
  anchor: NormalizedAnchorBox
  /** Quiet metadata displayed on the bottom-left (e.g. "0:35 · 420×84" or "420×84"). */
  metaLabel?: string
  /** Scheme A default (Enter): append @mention + typed note into the left Composer. */
  onAddToComposer: (note: string) => void
  /** Optional direct-send shortcut (⌘↵ / Ctrl+↵ or secondary button). */
  onSendDirect?: (note: string) => void
  onCancel: () => void
  className?: string
}

export function RegionNotePopover({
  anchor,
  metaLabel,
  onAddToComposer,
  onSendDirect,
  onCancel,
  className,
}: RegionNotePopoverProps) {
  const { t } = useTranslation()
  const isMobile = useIsMobile()
  const inputRef = useRef<HTMLInputElement>(null)
  const [note, setNote] = useState("")

  useEffect(() => {
    const id = requestAnimationFrame(() => inputRef.current?.focus())
    return () => cancelAnimationFrame(id)
  }, [])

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
    <div
      role="dialog"
      aria-label={t("workbench.player.annotateDialogLabel")}
      data-slot="region-note-popover"
      style={isMobile ? undefined : popoverAnchorStyle(anchor)}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerMove={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      className={cn(
        "overlay-surface z-30 flex flex-col gap-2 rounded-lg border border-subtle p-2.5 text-popover-foreground",
        isMobile
          ? "fixed inset-x-3 bottom-3 pb-[max(0.625rem,env(safe-area-inset-bottom))]"
          : "absolute z-20 w-[280px] max-w-[min(280px,calc(100cqw-1rem))]",
        className,
      )}
    >
      <input
        ref={inputRef}
        type="text"
        value={note}
        onChange={(e) => setNote(e.currentTarget.value)}
        onKeyDown={handleKeyDown}
        placeholder={t("workbench.player.annotatePlaceholder")}
        aria-label={t("workbench.player.annotatePlaceholder")}
        className="h-10 w-full rounded-md border border-subtle bg-card px-2.5 text-base text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring sm:h-8 sm:text-xs"
      />
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate font-mono text-xs tabular-nums text-muted-foreground">
          {metaLabel}
        </span>
        <div className="flex shrink-0 items-center gap-1">
          {onSendDirect && trimmed ? (
            <Button size="sm" variant="ghost" onClick={() => onSendDirect(trimmed)}>
              {t("workbench.player.annotateSendDirect")}
            </Button>
          ) : null}
          <Button size="sm" variant="primary" onClick={() => onAddToComposer(trimmed)}>
            {t("workbench.player.annotateAddToChat")}
          </Button>
          <IconButton
            size="sm"
            variant="ghost"
            icon={<X className="size-3.5" />}
            label={t("common.cancel")}
            onClick={onCancel}
          />
        </div>
      </div>
    </div>
  )
}
