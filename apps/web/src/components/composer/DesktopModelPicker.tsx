"use client"

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { useTranslation } from "react-i18next"
import {
  Check,
  ChevronDown,
  Layers,
  RefreshCw,
  Settings,
} from "@/components/ui/icons"

import { ModelBrandIcon } from "@/components/composer/ModelBrandIcons"
import type { DesktopCliQuotaBucket, DesktopCliQuotaWindow } from "@/lib/desktop"
import type { ReasoningEffort } from "@/lib/reasoningEffort"
import { cn } from "@/lib/utils"

export interface DesktopPickerModel {
  id: string
  name: string
  providerId?: string
  description?: string
  group: string
  sourceLabel?: string
  costLabel?: string
  contextLabel?: string
  speed?: number
  quality?: number
  cost?: number
  efforts?: ReasoningEffort[]
  quota?: DesktopCliQuotaBucket
  isLocalCli?: boolean
}

const EFFORT_ORDER: readonly ReasoningEffort[] = ["low", "medium", "high", "xhigh", "max"]
const STRENGTH_COLS = ["speed", "quality", "cost"] as const

function clampEffortToAllowed(effort: ReasoningEffort, allowed: readonly ReasoningEffort[]): ReasoningEffort {
  if (allowed.includes(effort)) return effort
  const targetIdx = EFFORT_ORDER.indexOf(effort)
  let best = allowed[0]!
  let bestDist = Infinity
  for (const candidate of allowed) {
    const dist = Math.abs(EFFORT_ORDER.indexOf(candidate) - targetIdx)
    if (dist < bestDist) {
      best = candidate
      bestDist = dist
    }
  }
  return best
}

const clampRating = (n: number) => (Number.isFinite(n) ? Math.max(0, Math.min(5, Math.round(n * 2) / 2)) : 0)

/** Exact affectUI staggered wave animation for Rookie Cloud model rows (SPEED / QUALITY / COST). */
const CLOUD_BARS_CSS = `
.dk-mp-bars { display: grid; flex: none; grid-template-columns: repeat(3, 40px); gap: 8px; align-items: center; }
.dk-mp-meter { display: grid; grid-template-columns: repeat(5, 1fr); gap: 2px; height: 4px; }
.dk-mp-seg { border-radius: 1px; background: color-mix(in srgb, currentColor 9%, transparent); transition: background-color 180ms ease, transform 260ms cubic-bezier(0.32, 0.72, 0.24, 1); }
.dk-mp-seg[data-on] { background: color-mix(in srgb, currentColor 24%, transparent); }
.dk-mp-seg[data-half] { background: linear-gradient(90deg, color-mix(in srgb, currentColor 24%, transparent) 0 50%, color-mix(in srgb, currentColor 9%, transparent) 50% 100%); }
.dk-mp-row[data-lit] .dk-mp-seg[data-on] { background: currentColor; transition-delay: calc(var(--c) * 70ms + var(--s) * 45ms); animation: dk-mp-fill 360ms cubic-bezier(0.32, 0.72, 0.24, 1) both; animation-delay: calc(var(--c) * 70ms + var(--s) * 45ms); }
.dk-mp-row[data-lit] .dk-mp-seg[data-half] { background: linear-gradient(90deg, currentColor 0 50%, color-mix(in srgb, currentColor 9%, transparent) 50% 100%); transition-delay: calc(var(--c) * 70ms + var(--s) * 45ms); animation: dk-mp-fill 360ms cubic-bezier(0.32, 0.72, 0.24, 1) both; animation-delay: calc(var(--c) * 70ms + var(--s) * 45ms); }
@keyframes dk-mp-fill { 0% { transform: scaleY(1); } 45% { transform: scaleY(1.6); } 100% { transform: scaleY(1); } }
@media (prefers-reduced-motion: reduce) { .dk-mp-row .dk-mp-seg { animation: none !important; transition: none !important; } }
`

/** Circular donut ring for quota windows. */
export function QuotaDonutRing({ pct, size = 16 }: { pct: number; size?: number }) {
  const clamped = Math.max(0, Math.min(100, pct))
  const stroke = 2.2
  const radius = (size - stroke) / 2
  const circumference = 2 * Math.PI * radius
  const dashOffset = circumference * (1 - clamped / 100)
  const strokeClass =
    clamped === 0
      ? "stroke-muted-foreground/30"
      : clamped <= 15
        ? "stroke-amber-500"
        : "stroke-emerald-500"
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      aria-hidden="true"
      className="-rotate-90 shrink-0"
    >
      <circle
        cx={size / 2}
        cy={size / 2}
        r={radius}
        fill="none"
        strokeWidth={stroke}
        className="stroke-foreground/12"
      />
      {clamped > 0 ? (
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          className={strokeClass}
        />
      ) : null}
    </svg>
  )
}

export function formatResetCountdown(iso?: string, locale = "en"): string | null {
  if (!iso) return null
  const target = Date.parse(iso)
  if (!Number.isFinite(target)) return null
  const diffMin = Math.max(0, Math.round((target - Date.now()) / 60_000))
  if (diffMin < 1) return null
  const days = Math.floor(diffMin / (60 * 24))
  const hours = Math.floor((diffMin % (60 * 24)) / 60)
  const mins = diffMin % 60
  const isZh = locale.startsWith("zh")
  if (days > 0) {
    return isZh ? `${days}天 ${hours}小时` : `${days}d ${hours}h`
  }
  if (hours > 0) {
    return isZh ? `${hours}小时 ${mins}分钟` : `${hours}h ${mins}m`
  }
  return isZh ? `${mins}分钟` : `${mins}m`
}

export function QuotaWindowRow({ win }: { win: DesktopCliQuotaWindow }) {
  const { t, i18n } = useTranslation()
  const countdown = formatResetCountdown(win.resetsAt, i18n.language)
  const low = win.remainingPct <= 15
  return (
    <div className="flex items-center justify-between gap-4 py-1.5">
      <div className="min-w-0">
        <div className="text-xs text-foreground/90">{win.label}</div>
        {win.resetsAt ? (
          <div className="text-[11px] text-muted-foreground">
            {countdown
              ? t("composer.modelPicker.resetsIn", { duration: countdown })
              : t("composer.modelPicker.resetsSoon")}
          </div>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <span
          className={cn(
            "text-xs tabular-nums",
            low ? "font-medium text-amber-600 dark:text-amber-400" : "text-muted-foreground",
          )}
        >
          {t("composer.modelPicker.leftPct", { pct: win.remainingPct })}
        </span>
        <QuotaDonutRing pct={win.remainingPct} />
      </div>
    </div>
  )
}

function CloudStrengthBars({ model, lit }: { model: DesktopPickerModel; lit: boolean }) {
  return (
    <span className="dk-mp-bars text-foreground" aria-hidden="true">
      {STRENGTH_COLS.map((key, c) => {
        const level = clampRating(model[key] ?? 0)
        return (
          <span key={key} className="dk-mp-meter" style={{ ["--c" as string]: c }}>
            {[0, 1, 2, 3, 4].map((k) => {
              const full = k + 1 <= level
              const half = !full && k < level
              return (
                <span
                  key={lit ? `${k}-lit` : k}
                  className="dk-mp-seg"
                  data-on={full ? "" : undefined}
                  data-half={half ? "" : undefined}
                  style={{ ["--s" as string]: k }}
                />
              )
            })}
          </span>
        )
      })}
    </span>
  )
}

export function DesktopModelPicker({
  models,
  value,
  onChange,
  onRefresh,
  effort,
  onEffortChange,
  mediaDetails,
  onManage,
  disabled,
  side = "top",
  "data-tour": tour,
}: {
  models: DesktopPickerModel[]
  value: string
  onChange: (id: string) => void
  onRefresh?: () => Promise<void>
  effort: ReasoningEffort
  onEffortChange: (effort: ReasoningEffort) => void
  mediaDetails: ReactNode
  onManage: () => void
  disabled?: boolean
  side?: "top" | "bottom"
  "data-tour"?: string
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [hoveredModel, setHoveredModel] = useState<DesktopPickerModel | null>(null)
  const [mediaOpen, setMediaOpen] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  const [flyoutSide, setFlyoutSide] = useState<"right" | "left">("right")

  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const closeTimerRef = useRef<number | null>(null)

  const selected = models.find((m) => m.id === value) ?? models[0]

  const clearSideTimer = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }

  const showHoveredModel = (next: DesktopPickerModel | null) => {
    clearSideTimer()
    setHoveredModel(next)
  }

  const scheduleHideSidePanel = () => {
    clearSideTimer()
    closeTimerRef.current = window.setTimeout(() => setHoveredModel(null), 160)
  }

  useEffect(() => () => clearSideTimer(), [])

  const closeMenu = () => {
    clearSideTimer()
    setOpen(false)
    setHoveredModel(null)
    setMediaOpen(false)
  }

  // Position the floating menu above or below the trigger without clipping off-screen.
  useLayoutEffect(() => {
    if (!open || !triggerRef.current || !menuRef.current) return
    const update = () => {
      if (!triggerRef.current || !menuRef.current) return
      const tr = triggerRef.current.getBoundingClientRect()
      const mr = menuRef.current.getBoundingClientRect()
      const vw = window.innerWidth
      const vh = window.innerHeight
      const gap = 8

      let placement = side
      if (side === "top" && tr.top - mr.height - gap < 12 && vh - tr.bottom > tr.top) {
        placement = "bottom"
      } else if (side === "bottom" && tr.bottom + mr.height + gap > vh - 12 && tr.top > vh - tr.bottom) {
        placement = "top"
      }

      const top =
        placement === "top"
          ? Math.max(12, tr.top - mr.height - gap)
          : Math.min(vh - mr.height - 12, tr.bottom + gap)
      const preferredLeft = tr.right - mr.width
      const left = Math.max(12, Math.min(vw - mr.width - 12, preferredLeft))
      setPos({ top, left })

      // Prefer opening side card to the right (260px + 8px gap); flip left only if clipped.
      const spaceRight = vw - (left + mr.width)
      setFlyoutSide(spaceRight >= 272 ? "right" : "left")
    }
    update()
    window.addEventListener("resize", update)
    window.addEventListener("scroll", update, true)
    return () => {
      window.removeEventListener("resize", update)
      window.removeEventListener("scroll", update, true)
    }
  }, [open, side, mediaOpen, models.length])

  // Close on outside pointerdown or Escape.
  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return
      closeMenu()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        closeMenu()
        triggerRef.current?.focus()
      }
    }
    document.addEventListener("pointerdown", onPointerDown)
    document.addEventListener("keydown", onKeyDown)
    return () => {
      document.removeEventListener("pointerdown", onPointerDown)
      document.removeEventListener("keydown", onKeyDown)
    }
  }, [open])

  // Group models preserving insertion order.
  const groups: Array<{ name: string; items: DesktopPickerModel[] }> = []
  for (const m of models) {
    let g = groups.find((x) => x.name === m.group)
    if (!g) {
      g = { name: m.group, items: [] }
      groups.push(g)
    }
    g.items.push(m)
  }

  const handleRefresh = async () => {
    if (!onRefresh || refreshing) return
    setRefreshing(true)
    try {
      await onRefresh()
    } finally {
      setRefreshing(false)
    }
  }

  // Keep hoveredModel in sync with freshly refreshed model quotas.
  const activeHovered = hoveredModel ? (models.find((m) => m.id === hoveredModel.id) ?? hoveredModel) : null
  const hoveredModelId = activeHovered?.id ?? null

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        data-tour={tour}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          if (open) closeMenu()
          else setOpen(true)
        }}
        className={cn(
          "composer-control inline-flex items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-foreground/85 outline-none transition-colors hover:bg-muted hover:text-foreground focus:outline-none focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50",
          open && "bg-muted text-foreground",
        )}
      >
        <ModelBrandIcon
          model={selected?.name ?? selected?.id ?? value}
          provider={selected?.providerId}
          className="size-3.5"
        />
        <span className="max-w-[150px] truncate">{selected?.name ?? value}</span>
        {selected?.efforts && selected.efforts.length > 0 ? (
          <span className="text-[11px] font-normal text-muted-foreground">
            {t(`composer.reasoningEffort.options.${clampEffortToAllowed(effort, selected.efforts)}.label`)}
          </span>
        ) : null}
        <ChevronDown className={cn("size-3.5 text-muted-foreground transition-transform", open && "rotate-180")} />
      </button>

      {open && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={menuRef}
              role="menu"
              style={
                pos
                  ? { position: "fixed", top: pos.top, left: pos.left, zIndex: 70 }
                  : { position: "fixed", top: -9999, left: -9999, zIndex: 70 }
              }
              onMouseLeave={scheduleHideSidePanel}
              className="relative w-[332px] select-none"
            >
              <style>{CLOUD_BARS_CSS}</style>
              <div className="rounded-2xl border border-subtle bg-popover text-popover-foreground shadow-[0_12px_36px_rgba(0,0,0,0.2)]">
                {/* Clean top menu title with quick Settings gear icon */}
                <div className="flex items-center justify-between border-b border-subtle px-3.5 py-2">
                  <span className="text-xs font-semibold text-foreground">
                    {t("composer.modelPicker.desktopHeader")}
                  </span>
                  <button
                    type="button"
                    onMouseEnter={scheduleHideSidePanel}
                    onClick={() => {
                      closeMenu()
                      onManage()
                    }}
                    title={t("composer.modelPicker.manageShort")}
                    aria-label={t("composer.modelPicker.manageShort")}
                    className="grid size-6 place-items-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus:outline-none"
                  >
                    <Settings className="size-3.5" />
                  </button>
                </div>

                {/* Clean grouped model list — Local vs Rookie Cloud (with animated SPEED/QUALITY/COST bars) */}
                <div className="max-h-[290px] overflow-y-auto p-1.5">
                  {groups.map((g, gIdx) => {
                    const hasRatedRows = g.items.some(
                      (m) => m.speed !== undefined || m.quality !== undefined || m.cost !== undefined,
                    )
                    return (
                      <div key={g.name} className={cn(gIdx > 0 && "mt-1.5 border-t border-subtle pt-1.5")}>
                        <div className="flex items-center justify-between gap-2 px-2 py-1 text-[10.5px] font-medium uppercase tracking-wider text-muted-foreground">
                          <span>{g.name}</span>
                          {hasRatedRows ? (
                            <span className="grid shrink-0 grid-cols-[repeat(3,40px)] gap-[8px] text-center text-[9px] font-medium uppercase tracking-wider text-muted-foreground/80">
                              <span>{t("composer.modelPicker.speed")}</span>
                              <span>{t("composer.modelPicker.quality")}</span>
                              <span>{t("composer.modelPicker.cost")}</span>
                            </span>
                          ) : null}
                        </div>
                        <div className="flex flex-col gap-0.5">
                          {g.items.map((m) => {
                            const active = m.id === selected?.id
                            const hovered = hoveredModelId === m.id
                            const rated = m.speed !== undefined || m.quality !== undefined || m.cost !== undefined
                            const lit = hovered || (hoveredModelId === null && active)
                            return (
                              <button
                                key={m.id}
                                type="button"
                                role="menuitemradio"
                                aria-checked={active}
                                data-lit={lit ? "" : undefined}
                                onMouseEnter={() => showHoveredModel(m)}
                                onFocus={() => showHoveredModel(m)}
                                onClick={() => {
                                  onChange(m.id)
                                  closeMenu()
                                }}
                                className={cn(
                                  "dk-mp-row flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs outline-none transition-colors focus:outline-none",
                                  active
                                    ? "bg-foreground/[0.08] font-medium text-foreground"
                                    : hovered
                                      ? "bg-foreground/[0.05] text-foreground"
                                      : "text-foreground/90 hover:bg-foreground/[0.05]",
                                )}
                              >
                                <span className="inline-flex min-w-0 items-center gap-2">
                                  <ModelBrandIcon
                                    model={m.name || m.id}
                                    provider={m.providerId}
                                    className="size-3.5"
                                  />
                                  <span className="truncate">{m.name}</span>
                                  {active && rated ? <Check className="size-3.5 shrink-0 text-foreground" /> : null}
                                </span>
                                {rated ? (
                                  <CloudStrengthBars model={m} lit={lit} />
                                ) : active ? (
                                  <Check className="size-3.5 shrink-0 text-foreground" />
                                ) : null}
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    )
                  })}
                </div>

                {/* Footer: Media models disclosure only */}
                <div className="border-t border-subtle p-1.5">
                  <button
                    type="button"
                    onMouseEnter={scheduleHideSidePanel}
                    onClick={() => setMediaOpen((v) => !v)}
                    className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs text-muted-foreground outline-none transition-colors hover:bg-foreground/[0.05] hover:text-foreground focus:outline-none"
                  >
                    <span className="inline-flex items-center gap-2 truncate">
                      <Layers className="size-3.5 shrink-0" />
                      <span className="truncate">{t("composer.modelPicker.mediaCredits")}</span>
                    </span>
                    <ChevronDown
                      className={cn("size-3.5 shrink-0 transition-transform", mediaOpen && "rotate-180")}
                    />
                  </button>
                  {mediaOpen ? <div className="px-1 pb-1 text-xs">{mediaDetails}</div> : null}
                </div>
              </div>

              {/* Hover side model detail card (with per-model live quota & refresh) */}
              {activeHovered ? (
                <div
                  onMouseEnter={clearSideTimer}
                  onMouseLeave={scheduleHideSidePanel}
                  className={cn(
                    "absolute top-0 z-10",
                    flyoutSide === "right" ? "left-full pl-2" : "right-full pr-2",
                  )}
                >
                  <div className="w-[260px] rounded-2xl border border-subtle bg-popover p-3.5 text-popover-foreground shadow-[0_12px_36px_rgba(0,0,0,0.2)]">
                    <div className="space-y-2.5">
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex min-w-0 items-center gap-1.5">
                            <ModelBrandIcon
                              model={activeHovered.name || activeHovered.id}
                              provider={activeHovered.providerId}
                              className="size-3.5"
                            />
                            <span className="truncate text-xs font-semibold text-foreground">
                              {activeHovered.name}
                            </span>
                          </span>
                          <span className="shrink-0 rounded-full border border-subtle bg-foreground/[0.04] px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                            {activeHovered.sourceLabel ?? activeHovered.group}
                          </span>
                        </div>
                        {activeHovered.description ? (
                          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                            {activeHovered.description}
                          </p>
                        ) : null}
                      </div>

                      <div className="space-y-1.5 border-t border-subtle pt-2 text-[11px]">
                        {activeHovered.contextLabel ? (
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-muted-foreground">{t("composer.modelPicker.contextWindow")}</span>
                            <span className="font-medium tabular-nums text-foreground">
                              {activeHovered.contextLabel}
                            </span>
                          </div>
                        ) : null}
                        {activeHovered.costLabel ? (
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-muted-foreground">{t("composer.modelPicker.chatCost")}</span>
                            <span className="truncate font-medium tabular-nums text-foreground">
                              {activeHovered.costLabel}
                            </span>
                          </div>
                        ) : null}
                      </div>

                      {/* Reasoning effort selector — only renders exact tiers reported by this model/CLI */}
                      {activeHovered.efforts && activeHovered.efforts.length > 0 ? (
                        <div className="border-t border-subtle pt-2">
                          {(() => {
                            const allowed = activeHovered.efforts!
                            const effective = clampEffortToAllowed(effort, allowed)
                            return (
                              <>
                                <div className="mb-1.5 flex items-center justify-between text-[11px]">
                                  <span className="text-muted-foreground">{t("composer.reasoningEffort.title")}</span>
                                  <span className="font-medium text-foreground">
                                    {t(`composer.reasoningEffort.options.${effective}.label`)}
                                  </span>
                                </div>
                                <div
                                  className="grid gap-0.5 rounded-lg bg-foreground/[0.05] p-0.5"
                                  style={{ gridTemplateColumns: `repeat(${allowed.length}, minmax(0, 1fr))` }}
                                >
                                  {allowed.map((lvl) => {
                                    const active = effective === lvl
                                    return (
                                      <button
                                        key={lvl}
                                        type="button"
                                        onClick={() => {
                                          if (activeHovered.id !== selected?.id) onChange(activeHovered.id)
                                          onEffortChange(lvl)
                                        }}
                                        className={cn(
                                          "rounded-md py-1 text-center text-[10.5px] font-medium outline-none transition-colors focus:outline-none",
                                          active
                                            ? "bg-background text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.14)]"
                                            : "text-muted-foreground hover:text-foreground",
                                        )}
                                      >
                                        {t(`composer.reasoningEffort.options.${lvl}.label`)}
                                      </button>
                                    )
                                  })}
                                </div>
                              </>
                            )
                          })()}
                        </div>
                      ) : null}

                      {activeHovered.quota && activeHovered.quota.windows.length > 0 ? (
                        <div className="border-t border-subtle pt-2">
                          <div className="mb-0.5 flex items-center justify-between gap-2">
                            <span className="text-[11px] font-medium text-muted-foreground">
                              {activeHovered.quota.group}
                            </span>
                            {onRefresh ? (
                              <button
                                type="button"
                                onClick={() => void handleRefresh()}
                                disabled={refreshing}
                                title={t("localModels.rescan")}
                                className="grid size-5 place-items-center rounded text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground disabled:opacity-50"
                              >
                                <RefreshCw className={cn("size-3", refreshing && "animate-spin")} />
                              </button>
                            ) : null}
                          </div>
                          <div className="divide-y divide-border/40">
                            {activeHovered.quota.windows.map((win) => (
                              <QuotaWindowRow key={`${activeHovered.id}:${win.label}`} win={win} />
                            ))}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </div>
                </div>
              ) : null}
            </div>,
            document.body,
          )
        : null}
    </>
  )
}
