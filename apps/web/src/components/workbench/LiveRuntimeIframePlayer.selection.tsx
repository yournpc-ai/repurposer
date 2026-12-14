import { useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { videoContentRect, type PixelSize } from "@/lib/mediaRegionSelection"
import type { RuntimeBox, RuntimeHit, RuntimePoint } from "@/lib/rookieRuntimeBridge"

type Mode = "point" | "box"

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
  size, mode, ready, hits, hintActive = false, onPause, onPoint, onBox, children,
}: {
  size: PixelSize
  mode: Mode
  ready: boolean
  hits: {hit: RuntimeHit; label: string}[]
  hintActive?: boolean
  onPause: () => void
  onPoint: (point: RuntimePoint) => void
  onBox: (box: RuntimeBox) => void
  children: ReactNode
}) {
  const { t } = useTranslation()
  const stage = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: number; start: RuntimePoint } | null>(null)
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
    const point = pointAt(event.clientX, event.clientY)
    if (!ready || !point || event.button !== 0 || drag.current) return
    onPause()
    if (mode === "box") {
      drag.current = { id: event.pointerId, start: point }
      event.currentTarget.setPointerCapture(event.pointerId)
      setDraft(rectangle(point, point))
    }
  }

  function finish(event: PointerEvent<HTMLDivElement>) {
    const selection = drag.current
    if (!selection || selection.id !== event.pointerId) return
    drag.current = null
    setDraft(null)
    const end = pointAt(event.clientX, event.clientY, true)
    if (end && mode === "box") {
      const box = rectangle(selection.start, end)
      if (box.width > 0 && box.height > 0) onBox(box)
    }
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
        {hits.map(({hit, label}) => (
          <div key={JSON.stringify([hit.scene_id, hit.clip_id, hit.object_id])}
            className="pointer-events-none absolute border-2 border-white outline outline-1 outline-black"
            style={boxStyle(hit.bbox)}>
            <span className="absolute left-0 top-0 w-max max-w-[90cqw] truncate rounded-sm bg-black/80 px-1 text-[10px] text-white">
              {label}
            </span>
          </div>
        ))}
        {draft && <div className="pointer-events-none absolute border border-white bg-white/15" style={boxStyle(draft)} />}
      </div>
      <div className="absolute inset-0 touch-none select-none" style={{ cursor: ready ? "crosshair" : "wait" }}
        data-runtime-selection={mode}
        onPointerDown={start}
        onPointerMove={event => {
          const selection = drag.current
          if (selection?.id !== event.pointerId) return
          const point = pointAt(event.clientX, event.clientY, true)
          if (selection && point) setDraft(rectangle(selection.start, point))
        }}
        onPointerUp={finish}
        onLostPointerCapture={() => { drag.current = null; setDraft(null) }}
        onPointerCancel={() => { drag.current = null; setDraft(null) }}
        onClick={event => {
          if (!ready || mode !== "point") return
          const point = pointAt(event.clientX, event.clientY)
          if (point) onPoint(point)
        }}
      />
      {ready && hintActive ? (
        <div
          aria-live="polite"
          className={`overlay-surface pointer-events-none absolute bottom-3 left-1/2 z-10 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center justify-center rounded-lg px-3 py-1.5 text-center text-[11px] text-foreground transition-all duration-200 ease-out ${
            hovered || draft
              ? "translate-y-4 opacity-0"
              : "translate-y-0 opacity-100"
          }`}
        >
          {t(mode === "point" ? "chat.outputViewer.pointHint" : "chat.outputViewer.regionHint")}
        </div>
      ) : null}
    </div>
  )
}
