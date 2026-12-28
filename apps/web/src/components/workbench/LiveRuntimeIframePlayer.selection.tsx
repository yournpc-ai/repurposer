import { useRef, useState, type CSSProperties, type PointerEvent, type ReactNode, type RefObject } from "react"
import { useTranslation } from "react-i18next"
import { Spinner } from "@/components/ui/spinner-clean"
import {
  REGION_DRAG_THRESHOLD_PX,
  videoContentRect,
  type PixelSize,
} from "@/lib/mediaRegionSelection"
import type { RuntimeBox, RuntimePoint } from "@/lib/rookieRuntimeBridge"
import { AnnotateHintPill, ViewfinderCorners } from "./RegionNotePopover"

export type RuntimeCanvasAnnotation =
  | { kind: "point"; point: RuntimePoint; label: string }
  | { kind: "box"; box: RuntimeBox; label: string }

const SPOTLIGHT_SHADOW =
  "0 0 0 1px rgba(0, 0, 0, 0.45), 0 0 0 9999px rgba(0, 0, 0, 0.48)"

function rectangle(a: RuntimePoint, b: RuntimePoint): RuntimeBox {
  return {
    x: Math.min(a.x, b.x), y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y),
  }
}

function boxStyle(box: RuntimeBox): CSSProperties {
  return {
    left: `${box.x * 100}%`, top: `${box.y * 100}%`,
    width: `${box.width * 100}%`, height: `${box.height * 100}%`,
  }
}

export function RuntimeSelectionSurface({
  size,
  annotating,
  ready,
  annotation,
  activeSelection = null,
  hintActive = false,
  onPause,
  onTogglePlay,
  onPoint,
  onBox,
  frameContainerRef,
  overlay,
  children,
}: {
  size: PixelSize
  annotating: boolean
  ready: boolean
  annotation: RuntimeCanvasAnnotation | null
  /** Active uncommitted selection held visible while the inline note popover is open. */
  activeSelection?: RuntimeCanvasAnnotation | null
  hintActive?: boolean
  onPause: () => void
  onTogglePlay?: () => void
  onPoint: (point: RuntimePoint) => void
  onBox: (box: RuntimeBox) => void
  /** Optional external ref synced to the fitted media frame for viewport-safe popover positioning. */
  frameContainerRef?: RefObject<HTMLDivElement | null>
  /** Unclipped stage-level overlay (e.g. RegionNotePopover) rendered outside the rounded video frame. */
  overlay?: ReactNode
  children: ReactNode
}) {
  const { t } = useTranslation()
  const stage = useRef<HTMLDivElement>(null)
  const internalFrameRef = useRef<HTMLDivElement>(null)
  const frameRef = frameContainerRef ?? internalFrameRef
  const drag = useRef<{
    id: number
    start: RuntimePoint
    startClientX: number
    startClientY: number
    dragged: boolean
    directDrag: boolean
  } | null>(null)
  const [draft, setDraft] = useState<RuntimeBox | null>(null)
  const [hovered, setHovered] = useState(false)
  const aspect = size.width / size.height

  function pointAt(clientX: number, clientY: number, clip = false): RuntimePoint | null {
    const frameBounds = frameRef.current?.getBoundingClientRect()
    const bounds =
      frameBounds && frameBounds.width > 0 && frameBounds.height > 0
        ? frameBounds
        : stage.current?.getBoundingClientRect()
    if (!bounds) return null
    const content = videoContentRect(bounds, size)
    if (!content.width || !content.height) return null
    const x = (clientX - bounds.left - content.x) / content.width
    const y = (clientY - bounds.top - content.y) / content.height
    if (!clip && (x < 0 || x > 1 || y < 0 || y > 1)) return null
    return { x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)) }
  }

  function start(event: PointerEvent<HTMLDivElement>) {
    if (!ready || (event.pointerType === "mouse" && event.button !== 0) || drag.current) return
    const directDrag = !annotating
    // On touch screens, avoid accidental box drags when tapping to play/pause.
    if (directDrag && event.pointerType === "touch") return
    const point = pointAt(event.clientX, event.clientY)
    if (!point) return
    if (!directDrag) onPause()
    drag.current = {
      id: event.pointerId,
      start: point,
      startClientX: event.clientX,
      startClientY: event.clientY,
      dragged: false,
      directDrag,
    }
    event.currentTarget.setPointerCapture?.(event.pointerId)
    setDraft(null)
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const selection = drag.current
    if (!selection || selection.id !== event.pointerId) return
    const distance = Math.hypot(event.clientX - selection.startClientX, event.clientY - selection.startClientY)
    if (!selection.dragged && distance < REGION_DRAG_THRESHOLD_PX) return
    if (!selection.dragged && selection.directDrag) {
      onPause()
    }
    selection.dragged = true
    const point = pointAt(event.clientX, event.clientY, true)
    if (point) setDraft(rectangle(selection.start, point))
  }

  function finish(event: PointerEvent<HTMLDivElement>) {
    const selection = drag.current
    if (!selection || selection.id !== event.pointerId) return
    drag.current = null
    setDraft(null)
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    const distance = Math.hypot(event.clientX - selection.startClientX, event.clientY - selection.startClientY)
    const isDrag = selection.dragged || distance >= REGION_DRAG_THRESHOLD_PX
    if (selection.directDrag && !isDrag) {
      return
    }
    if (isDrag) {
      const end = pointAt(event.clientX, event.clientY, true)
      const box = end ? rectangle(selection.start, end) : null
      if (box && box.width > 0 && box.height > 0) {
        onBox(box)
        return
      }
    }
    if (!selection.directDrag) {
      onPoint(selection.start)
    }
  }

  function clear() {
    drag.current = null
    setDraft(null)
  }

  const visibleAnnotation = activeSelection ?? annotation

  return (
    <div
      ref={stage}
      className="relative grid min-h-0 w-full flex-1 place-items-center"
      style={{ containerType: "size" }}
    >
      <div
        ref={frameRef}
        className="relative shrink-0"
        style={{
          width: `min(100cqw, ${100 * aspect}cqh)`,
          aspectRatio: aspect,
        }}
      >
        <div className="relative h-full w-full overflow-hidden rounded-lg border border-subtle bg-black">
          {children}
          {!ready ? (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-muted">
              <div className="processing-surface absolute -inset-4" />
              <Spinner size={18} label={t("common.loading")} className="relative z-10 text-muted-foreground" />
            </div>
          ) : null}
          {ready && annotating && !draft && !activeSelection ? (
            <>
              <div
                aria-hidden="true"
                data-slot="annotate-mask"
                className="pointer-events-none absolute inset-0 bg-black/38 transition-opacity duration-150 motion-reduce:transition-none"
              />
              <ViewfinderCorners />
            </>
          ) : null}
          {visibleAnnotation?.kind === "box" && !draft && (
            <div
              data-runtime-annotation="box"
              className="pointer-events-none absolute rounded-sm border border-white/95"
              style={{
                ...boxStyle(visibleAnnotation.box),
                ...(activeSelection ? { boxShadow: SPOTLIGHT_SHADOW } : undefined),
              }}
            />
          )}
          {visibleAnnotation?.kind === "point" && !draft && (
            <>
              {activeSelection ? (
                <div
                  aria-hidden="true"
                  data-slot="annotate-mask"
                  className="pointer-events-none absolute inset-0 bg-black/38"
                />
              ) : null}
              <div
                data-runtime-annotation="point"
                className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2"
                style={{ left: `${visibleAnnotation.point.x * 100}%`, top: `${visibleAnnotation.point.y * 100}%` }}
              >
                <span className="flex size-5 items-center justify-center rounded-full border-[1.5px] border-white bg-black/35 shadow-[0_0_0_1px_rgba(0,0,0,0.45)]">
                  <span className="size-1.5 rounded-full bg-white" />
                </span>
              </div>
            </>
          )}
          {draft && (
            <div
              data-runtime-draft
              className="pointer-events-none absolute rounded-sm border border-white/95"
              style={{ ...boxStyle(draft), boxShadow: SPOTLIGHT_SHADOW }}
            >
              <span className="pointer-events-none absolute -top-6 left-0 whitespace-nowrap rounded-sm bg-black/75 px-1.5 py-0.5 font-mono text-xs tabular-nums text-white">
                {`${Math.round(draft.width * size.width)}×${Math.round(draft.height * size.height)}`}
              </span>
            </div>
          )}
        </div>
        {overlay}
      </div>
      <div
        className={`absolute inset-0 z-10 select-none ${annotating ? "touch-none" : "sm:touch-none"}`}
        style={{ cursor: !ready ? "wait" : annotating ? "crosshair" : "pointer" }}
        data-runtime-selection={annotating ? "annotate" : "idle"}
        onPointerEnter={(e) => {
          if (e.pointerType !== "touch") setHovered(true)
        }}
        onPointerLeave={() => setHovered(false)}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={finish}
        onLostPointerCapture={clear}
        onPointerCancel={clear}
        onClick={() => {
          if (ready && !annotating && !activeSelection) onTogglePlay?.()
        }}
      />
      {ready && hintActive ? (
        <AnnotateHintPill
          visible={!hovered && !activeSelection && !draft}
          label={t("chat.outputViewer.annotateHint")}
        />
      ) : null}
    </div>
  )
}
