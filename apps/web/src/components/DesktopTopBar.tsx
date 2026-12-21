"use client"

import type { CSSProperties } from "react"
import { useRouterState } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"
import { ArrowLeft, ArrowRight, PanelLeft } from "@/components/ui/icons"

import { CreditsPill } from "@/components/credits/CreditsPill"
import { NotificationBell } from "@/components/notifications/NotificationBell"
import { useStudioHeaderSlot } from "@/components/StudioHeaderContext"
import { Tooltip } from "@/components/ui/tooltip-clean"
import { useOptionalWorkbench } from "@/components/workbench/WorkbenchContext"
import { WorkbenchTabStrip } from "@/components/workbench/WorkbenchPane"
import { useDesktopShell } from "@/lib/desktop"
import { cn } from "@/lib/utils"

function routeTitleKey(pathname: string): string {
  if (pathname.startsWith("/assets")) return "nav.assets"
  if (pathname.startsWith("/presets")) return "nav.presets"
  if (pathname.startsWith("/home")) return "nav.home"
  return "nav.home"
}

export function DesktopTopBar({
  sidebarExpanded,
  onToggleSidebar,
}: {
  sidebarExpanded: boolean
  onToggleSidebar: () => void
}) {
  const { t } = useTranslation()
  const { platform } = useDesktopShell()
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const onProjectChat = /^\/projects\/[^/]+/.test(pathname)
  const { left, actions, hideNotifications } = useStudioHeaderSlot()
  const workbench = useOptionalWorkbench()
  const showNotifications = !hideNotifications && !onProjectChat
  const workbenchOpen = Boolean(workbench?.isOpen)
  const isMac = platform === "darwin"

  const navBtn =
    "desktop-no-drag grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-white/[0.06] hover:text-foreground active:bg-white/[0.09]"

  return (
    <header
      data-slot="desktop-topbar"
      className="desktop-drag-region desktop-chrome relative z-30 flex h-10 shrink-0 items-center justify-between gap-2 select-none"
    >
      {/* Left chrome: macOS traffic-light clearance + sidebar toggle + history arrows */}
      <div
        className={cn(
          "flex shrink-0 items-center gap-1 transition-[width] duration-300",
          isMac ? "pl-[78px]" : "pl-2.5",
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
            className={navBtn}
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
        >
          <button
            type="button"
            aria-label={t("desktopShell.goBack")}
            onClick={() => window.history.back()}
            className={navBtn}
          >
            <ArrowLeft className="size-3.5" />
          </button>
        </Tooltip>
        <Tooltip
          content={t("desktopShell.goForward")}
          shortcut={isMac ? "⌘]" : "Alt+→"}
          side="bottom"
          offset={6}
          delay={300}
        >
          <button
            type="button"
            aria-label={t("desktopShell.goForward")}
            onClick={() => window.history.forward()}
            className={navBtn}
          >
            <ArrowRight className="size-3.5" />
          </button>
        </Tooltip>
      </div>

      {/* Workspace breadcrumb / route title */}
      <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden pr-2">
        {left ? (
          <div
            data-slot="studio-header-left"
            className="desktop-no-drag flex min-w-0 items-center gap-1.5 overflow-hidden text-[13px]"
          >
            {left}
          </div>
        ) : (
          <div className="flex min-w-0 items-center gap-1.5 truncate text-[13px]">
            <span className="font-medium text-muted-foreground">Rookie</span>
            <span className="text-muted-foreground/45">/</span>
            <span className="truncate font-medium text-foreground/90">{t(routeTitleKey(pathname))}</span>
          </div>
        )}
      </div>

      {/* Right cluster: Workbench tabs (aligned with pane width when open) + credits + route actions */}
      <div
        className={cn(
          "desktop-no-drag flex shrink-0 items-center gap-2 pr-2.5",
          workbenchOpen && "w-[var(--wb-header-w)] justify-between",
        )}
        style={
          workbenchOpen && workbench
            ? ({ "--wb-header-w": `${workbench.paneWidth + 8}px` } as CSSProperties)
            : undefined
        }
      >
        {workbenchOpen ? (
          <div className="flex min-w-0 flex-1 items-center">
            <WorkbenchTabStrip />
          </div>
        ) : null}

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
