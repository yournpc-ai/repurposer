"use client"

import { useEffect, useRef, useState, type CSSProperties } from "react"
import { useRouterState } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"
import { ArrowLeft, ArrowRight, PanelLeft, Search } from "@/components/ui/icons"

import { CreditsPill } from "@/components/credits/CreditsPill"
import { NotificationBell } from "@/components/notifications/NotificationBell"
import { useStudioHeaderSlot } from "@/components/StudioHeaderContext"
import { Tooltip } from "@/components/ui/tooltip-clean"
import { useDesktopShell } from "@/lib/desktop"
import { cn } from "@/lib/utils"

function currentHistoryIndex(): number {
  if (typeof window === "undefined") return 0
  const state = window.history.state as { __TSR_index?: unknown; key?: unknown } | null
  if (state && typeof state.__TSR_index === "number" && Number.isFinite(state.__TSR_index)) {
    return state.__TSR_index
  }
  return 0
}

export function DesktopTopBar({
  sidebarExpanded,
  onToggleSidebar,
  onOpenSearch,
  workbenchLayout,
  onWorkbenchStripHost,
}: {
  sidebarExpanded: boolean
  onToggleSidebar: () => void
  onOpenSearch: () => void
  workbenchLayout?: { open: boolean; paneWidth: number }
  onWorkbenchStripHost?: (el: HTMLDivElement | null) => void
}) {
  const { t } = useTranslation()
  const { platform } = useDesktopShell()
  const locationHref = useRouterState({ select: (state) => state.location.href })
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const onProjectChat = /^\/projects\/[^/]+/.test(pathname)
  const { left, actions, hideNotifications } = useStudioHeaderSlot()
  const showNotifications = !hideNotifications && !onProjectChat
  const workbenchOpen = Boolean(workbenchLayout?.open)
  const workbenchPaneWidth = workbenchLayout?.paneWidth ?? 0
  const isMac = platform === "darwin"

  // Track forward/back availability from TanStack Router's monotonic history index.
  const baseIndexRef = useRef<number | null>(null)
  const maxIndexRef = useRef<number>(0)
  const [navState, setNavState] = useState({ canBack: false, canForward: false })

  useEffect(() => {
    const sync = () => {
      const idx = currentHistoryIndex()
      if (baseIndexRef.current === null) {
        baseIndexRef.current = idx
        maxIndexRef.current = idx
      } else if (idx > maxIndexRef.current) {
        maxIndexRef.current = idx
      }
      setNavState({
        canBack: idx > baseIndexRef.current,
        canForward: idx < maxIndexRef.current,
      })
    }
    sync()
    window.addEventListener("popstate", sync)
    return () => window.removeEventListener("popstate", sync)
  }, [locationHref])

  const iconBtn =
    "desktop-no-drag grid size-7 shrink-0 place-items-center rounded-full text-foreground/75 transition-colors hover:bg-foreground/[0.08] hover:text-foreground active:bg-foreground/[0.12]"
  const disabledArrowBtn =
    "desktop-no-drag grid size-7 shrink-0 place-items-center rounded-full text-foreground/25 !cursor-default"

  return (
    <header
      data-slot="desktop-topbar"
      className="desktop-drag-region desktop-chrome relative z-30 flex h-10 shrink-0 items-center justify-between gap-2 select-none"
    >
      {/* Left chrome: macOS traffic-light clearance + sidebar toggle + history arrows + search */}
      <div
        className={cn(
          "flex shrink-0 items-center gap-1.5 transition-[width] duration-300",
          isMac ? "pl-[88px]" : "pl-3",
          sidebarExpanded ? "w-[240px] pr-2" : "pr-1",
        )}
      >
        <Tooltip
          content={t(sidebarExpanded ? "a11y.toggleSidebar" : "a11y.openSidebar")}
          shortcut={isMac ? "⌘B" : "Ctrl+B"}
          side="bottom"
          offset={6}
          delay={300}
        >
          <button
            type="button"
            aria-label={t(sidebarExpanded ? "a11y.toggleSidebar" : "a11y.openSidebar")}
            aria-expanded={sidebarExpanded}
            onClick={onToggleSidebar}
            className={iconBtn}
          >
            <PanelLeft className="size-4" />
          </button>
        </Tooltip>

        <Tooltip
          content={t("desktopShell.goBack")}
          shortcut={isMac ? "⌘[" : "Alt+←"}
          side="bottom"
          offset={6}
          delay={300}
          disabled={!navState.canBack}
        >
          <button
            type="button"
            aria-label={t("desktopShell.goBack")}
            disabled={!navState.canBack}
            onClick={() => {
              if (navState.canBack) window.history.back()
            }}
            className={navState.canBack ? iconBtn : disabledArrowBtn}
          >
            <ArrowLeft className="size-4" />
          </button>
        </Tooltip>

        <Tooltip
          content={t("desktopShell.goForward")}
          shortcut={isMac ? "⌘]" : "Alt+→"}
          side="bottom"
          offset={6}
          delay={300}
          disabled={!navState.canForward}
        >
          <button
            type="button"
            aria-label={t("desktopShell.goForward")}
            disabled={!navState.canForward}
            onClick={() => {
              if (navState.canForward) window.history.forward()
            }}
            className={navState.canForward ? iconBtn : disabledArrowBtn}
          >
            <ArrowRight className="size-4" />
          </button>
        </Tooltip>

        <Tooltip
          content={t("desktopShell.searchTitle")}
          shortcut={isMac ? "⌘K" : "Ctrl+K"}
          side="bottom"
          offset={6}
          delay={300}
        >
          <button
            type="button"
            aria-label={t("desktopShell.searchTitle")}
            onClick={onOpenSearch}
            className={iconBtn}
          >
            <Search className="size-[15px]" />
          </button>
        </Tooltip>
      </div>

      {/* Workspace breadcrumb (project routes only — pages with their own H1 stay uncluttered) */}
      <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden pl-1 pr-2">
        {left ? (
          <div
            data-slot="studio-header-left"
            className="desktop-no-drag flex min-w-0 items-center gap-1.5 overflow-hidden text-[13px]"
          >
            {left}
          </div>
        ) : null}
      </div>

      {/* Right cluster: Workbench tabs (aligned with pane width when open) + credits + route actions */}
      <div
        className={cn(
          "desktop-no-drag flex shrink-0 items-center gap-2 pr-2.5",
          workbenchOpen && "w-[var(--wb-header-w)] justify-between",
        )}
        style={
          workbenchOpen && workbenchPaneWidth > 0
            ? ({ "--wb-header-w": `${workbenchPaneWidth + 8}px` } as CSSProperties)
            : undefined
        }
      >
        <div
          ref={onWorkbenchStripHost}
          className={cn("min-w-0 flex-1 items-center", workbenchOpen ? "flex" : "hidden")}
        />

        <div className="flex shrink-0 items-center gap-1.5">
          <CreditsPill refreshKey={pathname} />
          {actions ? (
            <div data-slot="studio-header-actions" className="flex items-center gap-1">
              {actions}
            </div>
          ) : null}
          {showNotifications ? <NotificationBell chip={false} /> : null}
        </div>
      </div>
    </header>
  )
}
