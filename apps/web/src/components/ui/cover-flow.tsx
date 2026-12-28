"use client"

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react"

/*
 * Cover Flow – browse frames in 3D, in a single self-contained file (adapted from AffectUI).
 * The center card faces you; side cards turn away with soft floor reflections. Drag, flick,
 * scrub horizontally on a trackpad, use arrow keys or click a card – a spring carries the rail
 * along and settles on the nearest frame. Everything moves on the GPU (transforms only).
 */

export type CoverFlowItem = {
  id: string | number
  title?: string
  subtitle?: string
  /** Image URL – or pass your own cover with `cover`. */
  image?: string
  alt?: string
  /** Custom card content: lazy authenticated image, loading/error slot, etc. */
  cover?: ReactNode
}

export type CoverFlowProps = {
  items: CoverFlowItem[]
  /** Controlled front cover. */
  index?: number
  /** Starting cover when uncontrolled – defaults to the middle one. */
  defaultIndex?: number
  onIndexChange?: (index: number) => void
  /** Clicking (or pressing Enter on) the cover in front. */
  onSelect?: (item: CoverFlowItem, index: number) => void
  /** Cover size in px – scales down responsively on narrow containers. */
  itemWidth?: number
  itemHeight?: number
  /** Max share of the container width the center card may occupy (default 0.78 landscape / 0.56 portrait). */
  maxWidthRatio?: number
  /** How far the side covers turn away, in degrees. */
  angle?: number
  /** Image fit mode: "cover" adds subtle parallax drift; "contain" keeps 100% of frame edges uncropped. */
  fit?: "cover" | "contain"
  /** Mirror the covers on the floor. */
  reflection?: boolean
  /** Title and subtitle of the front cover. */
  caption?: boolean
  /** Replaces the default caption (title and subtitle). */
  renderCaption?: (item: CoverFlowItem, index: number) => ReactNode
  /** Previous / next buttons next to the caption. */
  controls?: boolean
  /** Small position ticks under the caption. */
  ticks?: boolean
  /** Show zoom-in cursor on the active front card when `onSelect` is wired. */
  zoomable?: boolean
  "aria-label"?: string
  className?: string
}

const VISIBLE = 7
const DRAG_PX = 110

export function CoverFlow({
  items,
  index,
  defaultIndex,
  onIndexChange,
  onSelect,
  itemWidth = 280,
  itemHeight = 280,
  maxWidthRatio,
  angle = 50,
  fit = "cover",
  reflection = true,
  caption = true,
  renderCaption,
  controls = true,
  ticks = true,
  zoomable = false,
  "aria-label": ariaLabel = "Cover flow",
  className,
}: CoverFlowProps) {
  const count = items.length
  const last = Math.max(count - 1, 0)
  const clamp = (v: number) => Math.min(Math.max(v, 0), last)
  const start = clamp(index ?? defaultIndex ?? Math.floor(last / 2))
  const landscape = itemWidth > itemHeight
  const effectiveMaxWidthRatio = maxWidthRatio ?? (landscape ? 0.78 : 0.56)

  const [active, setActive] = useState(start)
  const [dir, setDir] = useState(1)
  const [scale, setScale] = useState(1)

  const root = useRef<HTMLDivElement>(null)
  const cards = useRef<(HTMLDivElement | null)[]>([])
  const m = useRef({ pos: start, target: start, vel: 0, raf: 0, last: 0, active: start })
  const opts = useRef({ angle, scale, itemWidth, itemHeight, onIndexChange, count })
  opts.current = { angle, scale, itemWidth, itemHeight, onIndexChange, count }

  const reduced = useRef(false)
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return
    const q = window.matchMedia("(prefers-reduced-motion: reduce)")
    reduced.current = q.matches
    const on = () => {
      reduced.current = q.matches
    }
    q.addEventListener("change", on)
    return () => q.removeEventListener("change", on)
  }, [])

  const paint = useCallback(() => {
    const { pos } = m.current
    const { angle: a, scale: s, itemWidth: w, itemHeight: h } = opts.current
    const isLandscape = w > h
    const gap = w * (isLandscape ? 0.52 : 0.76) * s
    const step = w * (isLandscape ? 0.17 : 0.26) * s
    const depth = w * (isLandscape ? 0.54 : 0.68) * s
    cards.current.forEach((el, i) => {
      if (!el) return
      const d = i - pos
      const ad = Math.abs(d)
      if (ad > VISIBLE + 1) {
        el.style.visibility = "hidden"
        return
      }
      const t = Math.min(ad, 1)
      const sign = Math.sign(d)
      const x = sign * (t * gap + Math.max(ad - 1, 0) * step)
      el.style.visibility = ""
      const k = 1 - t * (isLandscape ? 0.1 : 0.08) - Math.min(Math.max(ad - 1, 0), 4) * 0.025
      el.style.transform = `translate3d(${x.toFixed(2)}px, 0, ${(-t * depth).toFixed(2)}px) rotateY(${(-sign * t * a).toFixed(2)}deg) scale(${k.toFixed(4)})`
      el.style.zIndex = String(1000 - Math.round(ad * 10))
      el.style.setProperty("--ui-cf-t", t.toFixed(3))
      el.style.setProperty("--ui-cf-d", Math.min(Math.max(d, -1.5), 1.5).toFixed(3))
      el.dataset.side = d < 0 ? "left" : "right"
    })
    const now = Math.round(Math.min(Math.max(pos, 0), Math.max(opts.current.count - 1, 0)))
    if (now !== m.current.active) {
      setDir(now > m.current.active ? 1 : -1)
      m.current.active = now
      setActive(now)
      opts.current.onIndexChange?.(now)
    }
  }, [])

  const run = useCallback(() => {
    const s = m.current
    if (s.raf) return
    s.last = performance.now()
    const frame = (now: number) => {
      const dt = Math.min(now - s.last, 32) / 1000
      s.last = now
      const k = 190
      const c = 2 * Math.sqrt(k) * 0.92
      s.vel += (k * (s.target - s.pos) - c * s.vel) * dt
      s.pos += s.vel * dt
      if (Math.abs(s.target - s.pos) < 0.0006 && Math.abs(s.vel) < 0.002) {
        s.pos = s.target
        s.vel = 0
        s.raf = 0
        paint()
        return
      }
      paint()
      s.raf = requestAnimationFrame(frame)
    }
    s.raf = requestAnimationFrame(frame)
  }, [paint])

  const goTo = useCallback(
    (i: number) => {
      const s = m.current
      s.target = Math.min(Math.max(Math.round(i), 0), Math.max(opts.current.count - 1, 0))
      if (reduced.current) {
        s.pos = s.target
        s.vel = 0
        paint()
      } else {
        run()
      }
    },
    [paint, run],
  )

  useEffect(() => () => cancelAnimationFrame(m.current.raf), [])

  useEffect(() => {
    if (index !== undefined && index !== Math.round(m.current.target)) goTo(index)
  }, [index, goTo])

  useEffect(() => {
    if (m.current.target > last) goTo(last)
    else paint()
  }, [last, goTo, paint])

  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const updateScale = () => {
      const width = el.clientWidth
      if (!width) return
      const next = Math.min(1, Math.max(0.32, (width * effectiveMaxWidthRatio) / itemWidth))
      setScale(prev => (Math.abs(prev - next) < 0.005 ? prev : next))
    }
    updateScale()
    if (typeof ResizeObserver === "undefined") return
    const ro = new ResizeObserver(updateScale)
    ro.observe(el)
    return () => ro.disconnect()
  }, [itemWidth, effectiveMaxWidthRatio])

  useLayoutEffect(paint)

  const snapTimer = useRef(0)
  useEffect(() => {
    const el = root.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX
      if (Math.abs(dx) <= Math.abs(e.deltaY) && !e.shiftKey) return
      e.preventDefault()
      const s = m.current
      const unit = DRAG_PX * opts.current.scale * 1.4
      s.target = Math.min(Math.max(s.target + dx / unit, -0.35), opts.current.count - 1 + 0.35)
      run()
      window.clearTimeout(snapTimer.current)
      snapTimer.current = window.setTimeout(() => goTo(s.target + Math.sign(dx) * 0.3), 110)
    }
    el.addEventListener("wheel", onWheel, { passive: false })
    return () => {
      el.removeEventListener("wheel", onWheel)
      window.clearTimeout(snapTimer.current)
    }
  }, [run, goTo])

  const drag = useRef<{
    id: number
    x: number
    from: number
    moved: boolean
    hit: number | null
    samples: { x: number; t: number }[]
  } | null>(null)

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const hit = (e.target as HTMLElement).closest<HTMLElement>("[data-cf-index]")
    drag.current = {
      id: e.pointerId,
      x: e.clientX,
      from: m.current.pos,
      moved: false,
      hit: hit ? Number(hit.dataset.cfIndex) : null,
      samples: [{ x: e.clientX, t: performance.now() }],
    }
  }

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    const dx = e.clientX - d.x
    if (!d.moved) {
      if (Math.abs(dx) < 6) return
      d.moved = true
      e.currentTarget.setPointerCapture(e.pointerId)
      e.currentTarget.dataset.dragging = ""
    }
    const s = m.current
    cancelAnimationFrame(s.raf)
    s.raf = 0
    let p = d.from - dx / (DRAG_PX * opts.current.scale)
    const max = opts.current.count - 1
    if (p < 0) p = p * 0.3
    if (p > max) p = max + (p - max) * 0.3
    s.pos = s.target = p
    s.vel = 0
    d.samples.push({ x: e.clientX, t: performance.now() })
    if (d.samples.length > 6) d.samples.shift()
    paint()
  }

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    drag.current = null
    delete e.currentTarget.dataset.dragging
    if (!d.moved) {
      if (d.hit === null) return
      if (d.hit === Math.round(m.current.target)) onSelect?.(items[d.hit], d.hit)
      else goTo(d.hit)
      return
    }
    const first = d.samples[0]
    const lastS = d.samples[d.samples.length - 1]
    const dt = Math.max(lastS.t - first.t, 1)
    const v = (-((lastS.x - first.x) / dt) * 1000) / (DRAG_PX * opts.current.scale)
    const s = m.current
    s.vel = reduced.current ? 0 : v
    let to = Math.round(s.pos + v * 0.18)
    if (Math.abs(v) > 0.8 && to === Math.round(d.from)) to += Math.sign(v)
    goTo(to)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const cur = Math.round(m.current.target)
    const keys: Record<string, number> = { ArrowLeft: cur - 1, ArrowRight: cur + 1, Home: 0, End: last }
    if (e.key in keys) {
      e.preventDefault()
      goTo(keys[e.key])
    } else if ((e.key === "Enter" || e.key === " ") && onSelect && e.target === e.currentTarget) {
      e.preventDefault()
      if (items[cur]) onSelect(items[cur], cur)
    }
  }

  const current = items[active]
  const w = Math.round(itemWidth * scale)
  const h = Math.round(itemHeight * scale)

  const face = (item: CoverFlowItem, decorative = false) => (
    <div className="ui-cf__media">
      {item.cover ??
        (item.image ? (
          <img
            src={item.image}
            alt={decorative ? "" : (item.alt ?? item.title ?? "")}
            draggable={false}
            loading="lazy"
            decoding="async"
            onError={e => {
              e.currentTarget.style.visibility = "hidden"
            }}
          />
        ) : null)}
    </div>
  )

  return (
    <div
      className={["ui-cf", className].filter(Boolean).join(" ")}
      style={{ "--ui-cf-w": `${w}px`, "--ui-cf-h": `${h}px` } as CSSProperties}
      data-reflection={reflection || undefined}
      data-fit={fit}
    >
      <style href="ui-cover-flow" precedence="default">
        {css}
      </style>

      <div
        ref={root}
        className="ui-cf__viewport"
        role="region"
        aria-roledescription="carousel"
        aria-label={ariaLabel}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        data-selectable={onSelect ? "" : undefined}
        data-zoomable={onSelect && zoomable ? "" : undefined}
      >
        <div className="ui-cf__stage" style={{ perspective: `${Math.round(1050 * scale)}px` }}>
          {items.map((item, i) => (
            <div
              key={item.id}
              ref={el => {
                cards.current[i] = el
              }}
              className="ui-cf__item"
              data-cf-index={i}
              data-active={i === active || undefined}
              role="group"
              aria-roledescription="slide"
              aria-label={`${i + 1} of ${count}${item.title ? `: ${item.title}` : ""}`}
              aria-hidden={i !== active || undefined}
            >
              <div className="ui-cf__ground" aria-hidden="true" />
              <div className="ui-cf__card">{face(item)}</div>
              {reflection && (
                <div className="ui-cf__reflection" aria-hidden="true" inert={true}>
                  <div className="ui-cf__card">{face(item, true)}</div>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {(caption || controls || ticks) && (
        <div className="ui-cf__footer">
          <div className="ui-cf__row">
            {controls && (
              <button
                type="button"
                className="ui-cf__nav"
                aria-label="Previous"
                disabled={active === 0}
                onClick={() => goTo(Math.round(m.current.target) - 1)}
              >
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M10 3.5 5.5 8l4.5 4.5" />
                </svg>
              </button>
            )}
            {caption && (
              <div className="ui-cf__caption" aria-live="polite">
                <div key={current?.id} className="ui-cf__caption-in" data-dir={dir > 0 ? "next" : "prev"}>
                  {current &&
                    (renderCaption ? (
                      renderCaption(current, active)
                    ) : (
                      <>
                        {current.title && <div className="ui-cf__title">{current.title}</div>}
                        {current.subtitle && <div className="ui-cf__subtitle">{current.subtitle}</div>}
                      </>
                    ))}
                </div>
              </div>
            )}
            {controls && (
              <button
                type="button"
                className="ui-cf__nav"
                aria-label="Next"
                disabled={active === last}
                onClick={() => goTo(Math.round(m.current.target) + 1)}
              >
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M6 3.5 10.5 8 6 12.5" />
                </svg>
              </button>
            )}
          </div>
          {ticks && count > 15 && (
            <div className="ui-cf__counter" aria-hidden="true">
              {active + 1} / {count}
            </div>
          )}
          {ticks && count > 1 && count <= 15 && (
            <div className="ui-cf__ticks">
              {items.map((item, i) => (
                <button
                  key={item.id}
                  type="button"
                  tabIndex={-1}
                  className="ui-cf__tick"
                  aria-label={`Show ${item.title ?? `cover ${i + 1}`}`}
                  aria-current={i === active || undefined}
                  onClick={() => goTo(i)}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

const css = /* css */ `
.ui-cf {
  --ui-cf-ink: var(--foreground, #171717);
  --ui-cf-muted: var(--muted-foreground, #71717a);
  --ui-cf-card: var(--muted, #f1f1f1);
  --ui-cf-edge: rgba(0, 0, 0, 0.09);
  --ui-cf-dim: rgba(255, 255, 255, 0.24);
  --ui-cf-shadow: 0 1px 2px rgba(0, 0, 0, 0.06), 0 12px 24px -14px rgba(0, 0, 0, 0.2);
  --ui-cf-reflect: 0.16;
  --ui-cf-ground: rgba(0, 0, 0, 0.14);
  --ui-cf-tick: rgba(0, 0, 0, 0.18);
  --ui-cf-nav: var(--card, #ffffff);
  --ui-cf-nav-line: var(--border, #e7e7e7);
  --ui-cf-focus: rgba(23, 23, 23, 0.25);
  --ui-cf-ease: cubic-bezier(0.22, 1, 0.36, 1);
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 2px;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  overflow: hidden;
  -webkit-font-smoothing: antialiased;
}

.ui-cf__viewport {
  position: relative;
  overflow: hidden;
  padding: calc(var(--ui-cf-h) * 0.06) 0 0;
  height: calc(var(--ui-cf-h) * 1.08);
  border-radius: 12px;
  outline: none;
  cursor: grab;
  touch-action: pan-y;
  user-select: none;
  -webkit-user-select: none;
  -webkit-mask-image: linear-gradient(90deg, transparent, #000 7%, #000 93%, transparent);
  mask-image: linear-gradient(90deg, transparent, #000 7%, #000 93%, transparent);
}
.ui-cf[data-reflection] .ui-cf__viewport { height: calc(var(--ui-cf-h) * 1.3); }
.ui-cf__viewport[data-dragging] { cursor: grabbing; }
.ui-cf__viewport:focus-visible .ui-cf__item[data-active] .ui-cf__card {
  box-shadow: var(--ui-cf-shadow), 0 0 0 2px var(--ui-cf-focus);
}

.ui-cf__stage {
  position: relative;
  height: var(--ui-cf-h);
  transform-style: preserve-3d;
}
.ui-cf__item {
  position: absolute;
  top: 0;
  left: 50%;
  width: var(--ui-cf-w);
  height: var(--ui-cf-h);
  margin-left: calc(var(--ui-cf-w) / -2);
  transform-style: preserve-3d;
  will-change: transform;
}
.ui-cf__viewport[data-selectable] .ui-cf__item[data-active] { cursor: pointer; }
.ui-cf__viewport[data-zoomable] .ui-cf__item[data-active] { cursor: zoom-in; }

.ui-cf__card {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  border-radius: 10px;
  background: var(--ui-cf-card);
  box-shadow: var(--ui-cf-shadow);
}
.ui-cf__media {
  position: absolute;
  inset: 0 -8%;
  transform: translateX(calc(var(--ui-cf-d, 0) * -5%));
}
.ui-cf[data-fit="contain"] .ui-cf__media {
  inset: 0;
  transform: none;
}
.ui-cf__media > img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  pointer-events: none;
}
.ui-cf[data-fit="contain"] .ui-cf__media > img {
  object-fit: contain;
}

.ui-cf__ground {
  position: absolute;
  left: 10%;
  right: 10%;
  bottom: -3px;
  height: 8px;
  border-radius: 50%;
  background: var(--ui-cf-ground);
  filter: blur(5px);
  opacity: calc(1 - var(--ui-cf-t, 0) * 0.7);
  pointer-events: none;
}

.ui-cf__card::before,
.ui-cf__card::after {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: inherit;
  pointer-events: none;
}
.ui-cf__card::before {
  z-index: 2;
  box-shadow: inset 0 0 0 1px var(--ui-cf-edge);
  background: linear-gradient(90deg, rgba(255, 255, 255, 0.16), transparent 45%);
  opacity: calc(var(--ui-cf-t, 0) * 0.9);
}
.ui-cf__item[data-side="right"] .ui-cf__card::before {
  background: linear-gradient(270deg, rgba(255, 255, 255, 0.16), transparent 45%);
}
.ui-cf__card::after {
  z-index: 1;
  background: var(--ui-cf-dim);
  opacity: var(--ui-cf-t, 0);
}

.ui-cf__reflection {
  position: absolute;
  top: 100%;
  left: 0;
  width: 100%;
  height: 24%;
  margin-top: 2px;
  overflow: hidden;
  pointer-events: none;
  -webkit-mask-image: linear-gradient(to bottom, rgba(0, 0, 0, var(--ui-cf-reflect)), transparent 85%);
  mask-image: linear-gradient(to bottom, rgba(0, 0, 0, var(--ui-cf-reflect)), transparent 85%);
}
.ui-cf__reflection > .ui-cf__card {
  position: absolute;
  top: 0;
  bottom: auto;
  height: var(--ui-cf-h);
  transform: scaleY(-1);
  transform-origin: 50% calc(var(--ui-cf-h) / 2);
  box-shadow: none;
}

.ui-cf__footer {
  position: relative;
  z-index: 1;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  justify-items: center;
  gap: 8px;
  width: 100%;
  min-width: 0;
  margin-top: calc(var(--ui-cf-h) * -0.05);
}
.ui-cf:not([data-reflection]) .ui-cf__footer { margin-top: 10px; }
.ui-cf__row {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  width: 100%;
  min-width: 0;
  min-height: 36px;
  overflow: hidden;
}
.ui-cf__counter {
  color: var(--ui-cf-muted);
  font-size: 11px;
  line-height: 14px;
  font-variant-numeric: tabular-nums;
}
.ui-cf__ticks {
  display: flex;
  align-items: center;
  gap: 3px;
}
.ui-cf__tick {
  display: grid;
  place-items: center;
  width: 14px;
  height: 14px;
  padding: 0;
  border: 0;
  background: none;
  cursor: pointer;
}
.ui-cf__tick::before {
  content: "";
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: var(--ui-cf-tick);
  transition: width 320ms var(--ui-cf-ease), background-color 200ms ease;
}
.ui-cf__tick[aria-current]::before {
  width: 16px;
  background: var(--ui-cf-ink);
}
.ui-cf__tick:hover::before { background: var(--ui-cf-muted); }
.ui-cf__tick[aria-current]:hover::before { background: var(--ui-cf-ink); }

.ui-cf__caption {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  flex: 1 1 auto;
  min-width: 0;
  max-width: min(380px, calc(100% - 76px));
  text-align: center;
}
.ui-cf__caption-in { min-width: 0; overflow: hidden; animation: ui-cf-in 380ms var(--ui-cf-ease) both; }
.ui-cf__caption-in[data-dir="prev"] { animation-name: ui-cf-in-prev; }
.ui-cf__title {
  color: var(--ui-cf-ink);
  font-size: 13px;
  font-weight: 500;
  letter-spacing: -0.01em;
  line-height: 1.35;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ui-cf__subtitle {
  color: var(--ui-cf-muted);
  font-size: 11px;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
}

.ui-cf__nav {
  display: grid;
  place-items: center;
  flex: none;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: var(--ui-cf-nav);
  box-shadow: inset 0 0 0 1px var(--ui-cf-nav-line), 0 1px 2px rgba(0, 0, 0, 0.05);
  color: var(--ui-cf-ink);
  cursor: pointer;
  transition: transform 160ms var(--ui-cf-ease), opacity 160ms ease;
}
.ui-cf__nav:active { transform: scale(0.92); }
.ui-cf__nav:disabled { opacity: 0.3; cursor: default; transform: none; }
.ui-cf__nav:focus-visible { outline: 2px solid var(--ui-cf-focus); outline-offset: 2px; }
.ui-cf__nav svg {
  width: 13px;
  height: 13px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}
@media (pointer: coarse) {
  .ui-cf__nav { width: 36px; height: 36px; }
}

@keyframes ui-cf-in {
  from { opacity: 0; transform: translate(12px, 3px); filter: blur(2px); }
  to { opacity: 1; transform: none; filter: none; }
}
@keyframes ui-cf-in-prev {
  from { opacity: 0; transform: translate(-12px, 3px); filter: blur(2px); }
  to { opacity: 1; transform: none; filter: none; }
}

@media (prefers-reduced-motion: reduce) {
  .ui-cf__caption-in { animation: none; }
  .ui-cf__media { transform: none; }
  .ui-cf__tick::before { transition: none; }
  .ui-cf__nav { transition: none; }
}

:where(.dark, [data-theme="dark"]) .ui-cf {
  --ui-cf-edge: rgba(255, 255, 255, 0.11);
  --ui-cf-dim: rgba(0, 0, 0, 0.52);
  --ui-cf-shadow: 0 1px 2px rgba(0, 0, 0, 0.35), 0 14px 28px -14px rgba(0, 0, 0, 0.65);
  --ui-cf-reflect: 0.26;
  --ui-cf-ground: rgba(0, 0, 0, 0.45);
  --ui-cf-tick: rgba(255, 255, 255, 0.22);
  --ui-cf-nav: #1d1d20;
  --ui-cf-nav-line: rgba(255, 255, 255, 0.12);
  --ui-cf-focus: rgba(255, 255, 255, 0.35);
}
`
