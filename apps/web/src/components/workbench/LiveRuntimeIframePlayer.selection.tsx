import { useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { REGION_DRAG_THRESHOLD_PX, videoContentRect, type PixelSize } from "@/lib/mediaRegionSelection"
import type { RuntimeBox, RuntimePoint } from "@/lib/rookieRuntimeBridge"

export type RuntimeCanvasAnnotation =
  | { kind: "point"; point: RuntimePoint; label: string }
  | { kind: "box"; box: RuntimeBox; label: string }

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
  size, annotating, ready, annotation, hintActive = false, onPause, onTogglePlay, onPoint, onBox, children,
}: {
  size: PixelSize
  annotating: boolean
  ready: boolean
  annotation: RuntimeCanvasAnnotation | null
  hintActive?: boolean
  onPause: () => void
  onTogglePlay?: () => void
  onPoint: (point: RuntimePoint) => void
  onBox: (box: RuntimeBox) => void
  children: ReactNode
}) {
  const { t } = useTranslation()
  const stage = useRef<HTMLDivElement>(null)
  const drag = useRef<{
    id: number
    start: RuntimePoint
    startClientX: number
    startClientY: number
    dragged: boolean
  } | null>(null)
  const [draft, setDraft] = useState<RuntimeBox | null>(null)
  const [hovered, setHovered] = useState(false)
  const aspect = size.width / size.height

  function pointAt(clientX: number, clientY: number, clip = false): RuntimePoint | null {
    const bounds = stage.current?.getBoundingClientRect()
    if (!bounds) return null
    const content = videoContentRect(bounds, size)
    if (!content.width || !content.height) return null
    const x = (clientX - bounds.left - content.x) / content.width
    const y = (clientY - bounds.top - content.y) / content.height
    if (!clip && (x < 0 || x > 1 || y < 0 || y > 1)) return null
    return { x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)) }
  }

  function start(event: PointerEvent<HTMLDivElement>) {
    if (!ready || !annotating || event.button !== 0 || drag.current) return
    const point = pointAt(event.clientX, event.clientY)
    if (!point) return
    onPause()
    drag.current = {
      id: event.pointerId,
      start: point,
      startClientX: event.clientX,
      startClientY: event.clientY,
      dragged: false,
    }
    event.currentTarget.setPointerCapture?.(event.pointerId)
    setDraft(null)
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const selection = drag.current
    if (!selection || selection.id !== event.pointerId) return
    const distance = Math.hypot(event.clientX - selection.startClientX, event.clientY - selection.startClientY)
    if (!selection.dragged && distance < REGION_DRAG_THRESHOLD_PX) return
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
    if (isDrag) {
      const end = pointAt(event.clientX, event.clientY, true)
      const box = end ? rectangle(selection.start, end) : null
      if (box && box.width > 0 && box.height > 0) {
        onBox(box)
        return
      }
    }
    onPoint(selection.start)
  }

  function clear() {
    drag.current = null
    setDraft(null)
  }

  return (
    <div
      ref={stage}
      className="relative grid w-full max-h-[60vh] place-items-center overflow-hidden rounded-lg bg-black"
      style={{ aspectRatio: aspect, containerType: "size" }}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      <div className="relative" style={{ width: `min(100cqw, ${100 * aspect}cqh)`, aspectRatio: aspect }}>
        {children}
        {annotation?.kind === "box" && (
          <div
            data-runtime-annotation="box"
            className="pointer-events-none absolute border-2 border-white outline outline-1 outline-black"
            style={boxStyle(annotation.box)}
          >
            <span className="absolute left-0 top-0 w-max max-w-[90cqw] truncate rounded-sm bg-black/80 px-1 text-[10px] text-white">
              {annotation.label}
            </span>
          </div>
        )}
        {annotation?.kind === "point" && (
          <div
            data-runtime-annotation="point"
            className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2"
            style={{ left: `${annotation.point.x * 100}%`, top: `${annotation.point.y * 100}%` }}
          >
            <span className="flex size-5 items-center justify-center rounded-full border-2 border-white bg-black/40 shadow-sm outline outline-1 outline-black/70">
              <span className="size-1.5 rounded-full bg-white" />
            </span>
            <span className="absolute left-1/2 top-full mt-1 w-max max-w-[90cqw] -translate-x-1/2 truncate rounded-sm bg-black/80 px-1 text-[10px] text-white">
              {annotation.label}
            </span>
          </div>
        )}
        {draft && (
          <div
            data-runtime-draft
            className="pointer-events-none absolute border border-white bg-white/15"
            style={boxStyle(draft)}
          />
        )}
      </div>
      <div
        className="absolute inset-0 touch-none select-none"
        style={{ cursor: !ready ? "wait" : annotating ? "crosshair" : "pointer" }}
        data-runtime-selection={annotating ? "annotate" : "idle"}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={finish}
        onLostPointerCapture={clear}
        onPointerCancel={clear}
        onClick={() => {
          if (ready && !annotating) onTogglePlay?.()
        }}
      />
      {ready && annotating && hintActive ? (
        <div
          aria-live="polite"
          className={`overlay-surface pointer-events-none absolute bottom-3 left-1/2 z-10 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center justify-center rounded-lg px-3 py-1.5 text-center text-[11px] text-foreground transition-all duration-200 ease-out ${
            hovered || draft
              ? "translate-y-4 opacity-0"
              : "translate-y-0 opacity-100"
          }`}
        >
          {t("chat.outputViewer.annotateHint")}
        </div>
      ) : null}
    </div>
  )
}
