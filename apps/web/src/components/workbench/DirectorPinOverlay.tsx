"use client"

import { useTranslation } from "react-i18next"
import { ArrowUp, X } from "@/components/ui/icons"
import { Button } from "@/components/ui/button-clean"
import type { DirectorPin } from "@/lib/directorPins"
import { cn } from "@/lib/utils"

function formatPinClock(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds))
  const m = Math.floor(safe / 60)
  const s = safe % 60
  return `${m}:${String(s).padStart(2, "0")}`
}

function formatPinSpan(pin: DirectorPin): string {
  const start = formatPinClock(pin.startSeconds)
  if (pin.kind === "range" && pin.endSeconds > pin.startSeconds + 0.15) {
    return `${start}–${formatPinClock(pin.endSeconds)}`
  }
  return start
}

/**
 * Spatial monochrome ghost frames & numbered badges (① ② ③) layered over the video stage.
 * Appears only for pins carrying a spatial region near the playhead (±1.25s) or when explicitly focused.
 */
export function SpatialDirectorPinsOverlay({
  pins,
  currentSeconds,
  focusedPinKey,
  hidden = false,
  interactive = true,
  onFocusPin,
}: {
  pins: DirectorPin[]
  currentSeconds: number
  focusedPinKey?: string | null
  hidden?: boolean
  /** When false (e.g. while drawing the next selection box), pins stay visible for visual composition without stealing drag gestures. */
  interactive?: boolean
  onFocusPin?: (pin: DirectorPin) => void
}) {
  if (hidden || pins.length === 0) return null
  const visible = pins.filter(
    (pin) =>
      Boolean(pin.region) &&
      (focusedPinKey === pin.key || Math.abs(currentSeconds - pin.startSeconds) <= 1.25),
  )
  if (visible.length === 0) return null

  return (
    <div
      data-slot="spatial-director-pins"
      data-interactive={interactive ? "true" : "false"}
      className="pointer-events-none absolute inset-0 z-20 overflow-hidden"
    >
      {visible.map((pin) => {
        const box = pin.region!
        const isPoint = box.width <= 0.045 && box.height <= 0.045
        const isFocused = focusedPinKey === pin.key
        const tooltip = [
          `#${pin.index}`,
          formatPinSpan(pin),
          pin.snippet ? `「${pin.snippet}」` : null,
          pin.note ?? null,
        ]
          .filter(Boolean)
          .join(" · ")

        if (isPoint) {
          const cx = `${(box.x + box.width / 2) * 100}%`
          const cy = `${(box.y + box.height / 2) * 100}%`
          return (
            <button
              key={pin.key}
              type="button"
              data-slot="spatial-director-pin"
              data-pin-index={pin.index}
              title={tooltip}
              aria-label={tooltip}
              tabIndex={interactive ? 0 : -1}
              onClick={(e) => {
                if (!interactive) return
                e.stopPropagation()
                onFocusPin?.(pin)
              }}
              style={{ left: cx, top: cy }}
              className={cn(
                "wb-micro-badge absolute flex size-5 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-background bg-foreground font-semibold text-background shadow-floating transition-transform focus-visible:outline-2 focus-visible:outline-ring",
                interactive ? "pointer-events-auto cursor-pointer hover:scale-110" : "pointer-events-none opacity-85",
                isFocused && "scale-110",
              )}
            >
              {pin.index}
            </button>
          )
        }

        return (
          <div
            key={pin.key}
            data-slot="spatial-director-pin"
            data-pin-index={pin.index}
            style={{
              left: `${box.x * 100}%`,
              top: `${box.y * 100}%`,
              width: `${box.width * 100}%`,
              height: `${box.height * 100}%`,
            }}
            className={cn(
              "pointer-events-none absolute rounded-sm border border-dashed border-foreground transition-opacity",
              isFocused ? "opacity-100" : interactive ? "opacity-85" : "opacity-75",
            )}
          >
            <div className="absolute -top-2.5 -left-2.5 flex max-w-[180px] items-center gap-1">
              <button
                type="button"
                title={tooltip}
                aria-label={tooltip}
                tabIndex={interactive ? 0 : -1}
                onClick={(e) => {
                  if (!interactive) return
                  e.stopPropagation()
                  onFocusPin?.(pin)
                }}
                className={cn(
                  "wb-micro-badge flex size-5 shrink-0 items-center justify-center rounded-full border border-background bg-foreground font-semibold text-background shadow-floating transition-transform focus-visible:outline-2 focus-visible:outline-ring",
                  interactive ? "pointer-events-auto cursor-pointer hover:scale-110" : "pointer-events-none",
                  isFocused && "scale-110",
                )}
              >
                {pin.index}
              </button>
              {pin.note ? (
                <span className="wb-micro-badge pointer-events-none truncate rounded-sm border border-subtle bg-card px-1.5 py-0.5 text-foreground shadow-floating">
                  {pin.note}
                </span>
              ) : null}
            </div>
          </div>
        )
      })}
    </div>
  )
}

/**
 * Quiet monochrome Director Pin Stack dock — renders ONLY when queued Composer pins exist for the active cut.
 * Clicking a chip seeks & illuminates its pin across Monitor, Script & Deck; `×` removes the exact chip from Composer.
 */
export function DirectorPinTray({
  pins,
  focusedPinKey,
  busy = false,
  canSubmit = false,
  onSelectPin,
  onRemovePin,
  onSubmitAll,
}: {
  pins: DirectorPin[]
  focusedPinKey?: string | null
  busy?: boolean
  canSubmit?: boolean
  onSelectPin: (pin: DirectorPin) => void
  onRemovePin?: (composerIndex: number) => void
  onSubmitAll?: () => void
}) {
  const { t } = useTranslation()
  if (pins.length === 0) return null

  return (
    <div
      data-slot="director-pin-tray"
      className="flex h-9 shrink-0 items-center justify-between gap-2 border-t border-subtle bg-muted px-3 text-xs"
    >
      <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto py-1 thin-scroll">
        <span className="wb-meta-num shrink-0 text-muted-foreground">
          {t("workbench.pins.queuedCount", { count: pins.length })}
        </span>
        {pins.map((pin) => {
          const isFocused = focusedPinKey === pin.key
          const spanLabel = formatPinSpan(pin)
          const detail = pin.note || pin.snippet
          return (
            <div
              key={pin.key}
              data-slot="director-pin-chip"
              data-pin-index={pin.index}
              className={cn(
                "flex shrink-0 items-center gap-1 rounded-sm border px-1.5 py-0.5 transition-colors",
                isFocused
                  ? "border-strong bg-card text-foreground"
                  : "border-subtle bg-background text-muted-foreground hover:border-strong hover:text-foreground",
              )}
            >
              <button
                type="button"
                onClick={() => onSelectPin(pin)}
                title={detail ? `${spanLabel} · ${detail}` : spanLabel}
                className="flex max-w-44 cursor-pointer items-center gap-1.5 text-left focus-visible:outline-2 focus-visible:outline-ring"
              >
                <span className="wb-micro-badge flex size-4 shrink-0 items-center justify-center rounded-full bg-foreground font-semibold text-background">
                  {pin.index}
                </span>
                <span className="wb-meta-num shrink-0 text-foreground">
                  {spanLabel}
                </span>
                {detail ? <span className="truncate text-xs">{detail}</span> : null}
              </button>
              {onRemovePin ? (
                <button
                  type="button"
                  aria-label={t("workbench.pins.removePin", { index: pin.index })}
                  title={t("workbench.pins.removePin", { index: pin.index })}
                  onClick={(e) => {
                    e.stopPropagation()
                    onRemovePin(pin.composerIndex)
                  }}
                  className="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <X className="size-3" />
                </button>
              ) : null}
            </div>
          )
        })}
      </div>

      {canSubmit && onSubmitAll ? (
        <Button
          size="sm"
          variant="primary"
          disabled={busy}
          icon={<ArrowUp className="size-3.5" />}
          onClick={onSubmitAll}
          className="shrink-0"
        >
          {t("workbench.pins.executeAll")}
        </Button>
      ) : null}
    </div>
  )
}
