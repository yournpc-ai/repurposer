"use client"

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { useTranslation } from "react-i18next"
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  History,
  Layers,
  RefreshCw,
  Settings,
} from "@/components/ui/icons"

import type { DesktopCliQuotaBucket, DesktopCliQuotaWindow } from "@/lib/desktop"
import type { ModelEffort } from "@/components/ui/model-picker-clean"
import { cn } from "@/lib/utils"

export interface DesktopPickerModel {
  id: string
  name: string
  description?: string
  group: string
  groupMeta?: string
  costLabel?: string
  contextLabel?: string
  speed?: number
  quality?: number
  quota?: DesktopCliQuotaBucket
  isLocalCli?: boolean
}

const EFFORTS: ModelEffort[] = ["medium", "high", "xhigh", "max"]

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

function MiniRatingBar({ value }: { value: number }) {
  const filled = Math.max(0, Math.min(5, Math.round(value)))
  return (
    <span className="inline-flex items-center gap-0.5" aria-hidden="true">
      {[1, 2, 3, 4, 5].map((n) => (
        <span
          key={n}
          className={cn("h-1.5 w-2.5 rounded-[2px]", n <= filled ? "bg-foreground/75" : "bg-foreground/12")}
        />
      ))}
    </span>
  )
}

type SidePanelState = { kind: "model"; model: DesktopPickerModel } | { kind: "usage" } | null

export function DesktopModelPicker({
  models,
  value,
  onChange,
  quotas = [],
  onRefresh,
  thinking,
  onThinkingChange,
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
  quotas?: DesktopCliQuotaBucket[]
  onRefresh?: () => Promise<void>
  thinking: boolean
  onThinkingChange: (on: boolean) => void
  effort: ModelEffort
  onEffortChange: (effort: ModelEffort) => void
  mediaDetails: ReactNode
  onManage: () => void
  disabled?: boolean
  side?: "top" | "bottom"
  "data-tour"?: string
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [sidePanel, setSidePanel] = useState<SidePanelState>(null)
  const [mediaOpen, setMediaOpen] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  const [flyoutSide, setFlyoutSide] = useState<"right" | "left">("right")

  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const closeTimerRef = useRef<number | null>(null)

  const selected = models.find((m) => m.id === value) ?? models[0]
  const isLocalCli = Boolean(selected?.isLocalCli)

  const clearSideTimer = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }

  const showSidePanel = (next: SidePanelState) => {
    clearSideTimer()
    setSidePanel(next)
  }

  const scheduleHideSidePanel = () => {
    clearSideTimer()
    closeTimerRef.current = window.setTimeout(() => setSidePanel(null), 160)
  }

  useEffect(() => () => clearSideTimer(), [])

  const closeMenu = () => {
    clearSideTimer()
    setOpen(false)
    setSidePanel(null)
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
  }, [open, side, mediaOpen, thinking, isLocalCli, models.length, quotas.length])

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
  const groups: Array<{ name: string; meta?: string; items: DesktopPickerModel[] }> = []
  for (const m of models) {
    let g = groups.find((x) => x.name === m.group)
    if (!g) {
      g = { name: m.group, meta: m.groupMeta, items: [] }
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

  const hoveredModelId = sidePanel?.kind === "model" ? sidePanel.model.id : null
  const usageActive = sidePanel?.kind === "usage"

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
        <span className="max-w-[180px] truncate">{selected?.name ?? value}</span>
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
              className="relative w-[280px] select-none"
            >
              <div className="rounded-2xl border border-subtle bg-popover text-popover-foreground shadow-[0_12px_36px_rgba(0,0,0,0.2)]">
                {/* Clean grouped model list — hovering any row reveals its details in the side card */}
                <div className="max-h-[280px] overflow-y-auto p-1.5">
                  {groups.map((g, gIdx) => (
                    <div key={g.name} className={cn(gIdx > 0 && "mt-1.5 border-t border-subtle pt-1.5")}>
                      <div className="flex items-center justify-between px-2 py-1 text-[11px] text-muted-foreground">
                        <span className="font-medium">{g.name}</span>
                        {g.meta ? <span className="text-[10.5px] opacity-75">{g.meta}</span> : null}
                      </div>
                      <div className="flex flex-col gap-0.5">
                        {g.items.map((m) => {
                          const active = m.id === selected?.id
                          const hovered = hoveredModelId === m.id
                          return (
                            <button
                              key={m.id}
                              type="button"
                              role="menuitemradio"
                              aria-checked={active}
                              onMouseEnter={() => showSidePanel({ kind: "model", model: m })}
                              onFocus={() => showSidePanel({ kind: "model", model: m })}
                              onClick={() => {
                                onChange(m.id)
                                closeMenu()
                              }}
                              className={cn(
                                "flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors",
                                active
                                  ? "bg-foreground/[0.08] font-medium text-foreground"
                                  : hovered
                                    ? "bg-foreground/[0.05] text-foreground"
                                    : "text-foreground/90 hover:bg-foreground/[0.05]",
                              )}
                            >
                              <span className="truncate">{m.name}</span>
                              {active ? <Check className="size-3.5 shrink-0 text-foreground" /> : null}
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Thinking & Effort — only shown for Rookie Cloud models */}
                {!isLocalCli ? (
                  <div
                    onMouseEnter={scheduleHideSidePanel}
                    className="border-t border-subtle px-3 py-2.5 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-foreground">
                        {t("composer.modelPicker.extended")}
                      </span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={thinking}
                        onClick={() => onThinkingChange(!thinking)}
                        className={cn(
                          "relative inline-flex h-[18px] w-8 shrink-0 items-center rounded-full border border-subtle transition-colors",
                          thinking ? "bg-foreground" : "bg-foreground/15",
                        )}
                      >
                        <span
                          className={cn(
                            "inline-block size-3 rounded-full transition-transform",
                            thinking
                              ? "translate-x-[15px] bg-background"
                              : "translate-x-[2px] bg-muted-foreground",
                          )}
                        />
                      </button>
                    </div>
                    {thinking ? (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] text-muted-foreground">
                          {t("composer.reasoningEffort.title")}
                        </span>
                        <div className="inline-flex gap-0.5 rounded-lg bg-foreground/[0.04] p-0.5">
                          {EFFORTS.map((lvl) => (
                            <button
                              key={lvl}
                              type="button"
                              onClick={() => onEffortChange(lvl)}
                              className={cn(
                                "rounded-md px-1.5 py-0.5 text-[11px] font-medium transition-colors",
                                effort === lvl
                                  ? "bg-background text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.12)]"
                                  : "text-muted-foreground hover:text-foreground",
                              )}
                            >
                              {t(`composer.reasoningEffort.options.${lvl}.label`)}
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {/* Uniformly aligned footer rows */}
                <div className="border-t border-subtle p-1.5 space-y-0.5">
                  {quotas.length > 0 ? (
                    <button
                      type="button"
                      onMouseEnter={() => showSidePanel({ kind: "usage" })}
                      onFocus={() => showSidePanel({ kind: "usage" })}
                      onClick={() => showSidePanel({ kind: "usage" })}
                      className={cn(
                        "flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs transition-colors",
                        usageActive
                          ? "bg-foreground/[0.07] font-medium text-foreground"
                          : "text-foreground/90 hover:bg-foreground/[0.05] hover:text-foreground",
                      )}
                    >
                      <span className="inline-flex items-center gap-2 truncate">
                        <History className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="truncate">{t("composer.modelPicker.viewUsage")}</span>
                      </span>
                      {flyoutSide === "left" ? (
                        <ChevronLeft className="size-3.5 shrink-0 text-muted-foreground" />
                      ) : (
                        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                      )}
                    </button>
                  ) : null}

                  <button
                    type="button"
                    onMouseEnter={scheduleHideSidePanel}
                    onClick={() => setMediaOpen((v) => !v)}
                    className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-foreground/[0.05] hover:text-foreground"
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

                  <button
                    type="button"
                    onMouseEnter={scheduleHideSidePanel}
                    onClick={() => {
                      closeMenu()
                      onManage()
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-foreground/[0.05] hover:text-foreground"
                  >
                    <Settings className="size-3.5 shrink-0" />
                    <span className="truncate">{t("composer.modelPicker.manageShort")}</span>
                  </button>
                </div>
              </div>

              {/* Unified side detail card (model details OR full Usage overview) with seamless hover bridge */}
              {sidePanel ? (
                <div
                  onMouseEnter={clearSideTimer}
                  onMouseLeave={scheduleHideSidePanel}
                  className={cn(
                    "absolute z-10",
                    sidePanel.kind === "usage" ? "bottom-0" : "top-0",
                    flyoutSide === "right" ? "left-full pl-2" : "right-full pr-2",
                  )}
                >
                  <div className="w-[260px] rounded-2xl border border-subtle bg-popover p-3.5 text-popover-foreground shadow-[0_12px_36px_rgba(0,0,0,0.2)]">
                    {sidePanel.kind === "usage" ? (
                      <>
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <span className="text-[11px] font-medium text-muted-foreground">
                            {t("composer.modelPicker.usageTitle")}
                          </span>
                          {onRefresh ? (
                            <button
                              type="button"
                              onClick={() => void handleRefresh()}
                              disabled={refreshing}
                              title={t("localModels.rescan")}
                              className="grid size-6 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground disabled:opacity-50"
                            >
                              <RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} />
                            </button>
                          ) : null}
                        </div>
                        <div className="space-y-3">
                          {quotas.map((bucket) => (
                            <div key={bucket.group}>
                              <div className="mb-0.5 text-xs font-semibold text-foreground">{bucket.group}</div>
                              <div className="divide-y divide-border/40">
                                {bucket.windows.map((win) => (
                                  <QuotaWindowRow key={`${bucket.group}:${win.label}`} win={win} />
                                ))}
                              </div>
                            </div>
                          ))}
                        </div>
                      </>
                    ) : (
                      <div className="space-y-2.5">
                        <div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs font-semibold text-foreground">
                              {sidePanel.model.name}
                            </span>
                            <span className="shrink-0 rounded-full border border-subtle bg-foreground/[0.04] px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                              {sidePanel.model.group}
                            </span>
                          </div>
                          {sidePanel.model.description ? (
                            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                              {sidePanel.model.description}
                            </p>
                          ) : null}
                        </div>

                        <div className="space-y-1.5 border-t border-subtle pt-2 text-[11px]">
                          {sidePanel.model.contextLabel ? (
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-muted-foreground">{t("composer.modelPicker.contextWindow")}</span>
                              <span className="font-medium tabular-nums text-foreground">
                                {sidePanel.model.contextLabel}
                              </span>
                            </div>
                          ) : null}
                          {sidePanel.model.costLabel ? (
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-muted-foreground">{t("composer.modelPicker.chatCost")}</span>
                              <span className="font-medium tabular-nums text-foreground">
                                {sidePanel.model.costLabel}
                              </span>
                            </div>
                          ) : null}
                          {typeof sidePanel.model.speed === "number" ? (
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-muted-foreground">{t("composer.modelPicker.speed")}</span>
                              <MiniRatingBar value={sidePanel.model.speed} />
                            </div>
                          ) : null}
                          {typeof sidePanel.model.quality === "number" ? (
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-muted-foreground">{t("composer.modelPicker.quality")}</span>
                              <MiniRatingBar value={sidePanel.model.quality} />
                            </div>
                          ) : null}
                        </div>

                        {sidePanel.model.quota && sidePanel.model.quota.windows.length > 0 ? (
                          <div className="border-t border-subtle pt-2">
                            <div className="mb-0.5 text-[11px] font-medium text-muted-foreground">
                              {sidePanel.model.quota.group}
                            </div>
                            <div className="divide-y divide-border/40">
                              {sidePanel.model.quota.windows.map((win) => (
                                <QuotaWindowRow key={`${sidePanel.model.id}:${win.label}`} win={win} />
                              ))}
                            </div>
                          </div>
                        ) : null}
                      </div>
                    )}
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
