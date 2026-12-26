import "@/studio.css"
import { useCallback, useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { useTranslation } from "react-i18next"
import {
  Outlet,
  createFileRoute,
  useLocation,
  useMatch,
  useNavigate,
} from "@tanstack/react-router"
import { createServerFn } from "@tanstack/react-start"

import { useAuth } from "@/lib/auth-context"
import { desktopBridge, useDesktopShell } from "@/lib/desktop"
import {
  markConversationCompleted,
  notifyConversationsChanged,
  setConversationBusy,
} from "@/lib/workbench"
import { AppSidebar, SIDEBAR_COOKIE_NAME } from "@/components/app-sidebar"
import { DesktopCommandSearch } from "@/components/DesktopCommandSearch"
import { DesktopOnboarding } from "@/components/DesktopOnboarding"
import { DesktopTopBar } from "@/components/DesktopTopBar"
import { StudioHeader } from "@/components/StudioHeader"
import { StudioHeaderProvider } from "@/components/StudioHeaderContext"
import {
  StudioSidePanelHost,
  StudioSidePanelProvider,
} from "@/components/StudioSidePanelContext"
import {
  useSettingsDialog,
  type CheckoutReturn,
  type CheckoutReturnSurface,
} from "@/components/settings/settings-dialog-context"
import { useOptionalWorkbench, WorkbenchProvider } from "@/components/workbench/WorkbenchContext"
import { WorkbenchPane, WorkbenchTabStrip } from "@/components/workbench/WorkbenchPane"

interface AppCheckoutSearch {
  checkout?: CheckoutReturn["outcome"]
  order_id?: string
  checkout_surface?: CheckoutReturnSurface
}

// Server-module imports are denied in the client bundle (same pattern as the
// root route's language cookie read).
const readSidebarCookieOnServer = createServerFn({ method: "GET" }).handler(
  async (): Promise<boolean | null> => {
    const { getCookie } = await import("@tanstack/react-start/server")
    const val = getCookie(SIDEBAR_COOKIE_NAME)
    if (val === "true") return true
    if (val === "false") return false
    return null
  },
)

export const Route = createFileRoute("/_app")({
  head: () => ({
    meta: [{ name: "robots", content: "noindex, nofollow" }],
  }),
  validateSearch: (search: Record<string, unknown>): AppCheckoutSearch => {
    const next: AppCheckoutSearch = {}
    if (search.checkout === "success" || search.checkout === "cancelled") {
      next.checkout = search.checkout
    }
    if (typeof search.order_id === "string" && search.order_id.trim()) {
      next.order_id = search.order_id.trim()
    }
    if (search.checkout_surface === "settings") {
      next.checkout_surface = "settings"
    }
    return next
  },
  loader: async (): Promise<{ sidebarCookie: boolean | null }> => {
    if (typeof document === "undefined") {
      return { sidebarCookie: await readSidebarCookieOnServer() }
    }
    const entry = document.cookie
      .split("; ")
      .find((row) => row.startsWith(`${SIDEBAR_COOKIE_NAME}=`))
    const val = entry?.split("=")[1]
    return { sidebarCookie: val === "true" ? true : val === "false" ? false : null }
  },
  component: AppLayout,
})

function DesktopWorkbenchHeaderBridge({
  host,
  onLayoutChange,
}: {
  host: HTMLDivElement | null
  onLayoutChange: (layout: { open: boolean; paneWidth: number }) => void
}) {
  const wb = useOptionalWorkbench()
  const open = Boolean(wb?.isOpen)
  const paneWidth = wb?.paneWidth ?? 0

  useEffect(() => {
    onLayoutChange({ open, paneWidth })
    return () => onLayoutChange({ open: false, paneWidth: 0 })
  }, [open, paneWidth, onLayoutChange])

  if (!open || !host) return null
  return createPortal(<WorkbenchTabStrip />, host)
}

function AppLayout() {
  const { i18n } = useTranslation()
  const { user } = useAuth()
  const { isDesktop } = useDesktopShell()
  const { sidebarCookie } = Route.useLoaderData()
  const { checkout, order_id: orderId, checkout_surface: checkoutSurface } = Route.useSearch()
  const location = useLocation()
  const navigate = useNavigate()
  const { handleCheckoutReturn, openSettings } = useSettingsDialog()
  const projectMatch = useMatch({ from: "/_app/projects/$id", shouldThrow: false })
  const activeProjectId = projectMatch?.params.id ?? null
  const appRef = useRef<HTMLDivElement>(null)

  // Desktop defaults to an expanded persistent sidebar (like Antigravity / Claude Desktop);
  // Web preserves its existing compact default unless explicitly expanded.
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState<boolean>(
    sidebarCookie === null ? true : sidebarCookie,
  )
  const restoreDesktopSidebarRef = useRef(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [workbenchStripHost, setWorkbenchStripHost] = useState<HTMLDivElement | null>(null)
  const [desktopWorkbenchLayout, setDesktopWorkbenchLayout] = useState({ open: false, paneWidth: 0 })
  const handleWorkbenchLayout = useCallback((next: { open: boolean; paneWidth: number }) => {
    setDesktopWorkbenchLayout((prev) =>
      prev.open === next.open && prev.paneWidth === next.paneWidth ? prev : next,
    )
  }, [])
  const toggleDesktopSidebar = useCallback(() => {
    restoreDesktopSidebarRef.current = false
    setDesktopSidebarOpen((prev) => {
      const next = !prev
      document.cookie = `${SIDEBAR_COOKIE_NAME}=${next}; path=/; max-age=604800`
      return next
    })
  }, [])

  // Auto-collapse desktop sidebar when the Workbench timeline expands, and restore it on collapse.
  useEffect(() => {
    if (!isDesktop) return
    const onWorkbenchExpanded = (event: Event) => {
      const isExpanded = Boolean((event as CustomEvent<{ expanded?: boolean }>).detail?.expanded)
      if (isExpanded) {
        setDesktopSidebarOpen((prev) => {
          if (prev) {
            restoreDesktopSidebarRef.current = true
            return false
          }
          return prev
        })
      } else if (restoreDesktopSidebarRef.current) {
        restoreDesktopSidebarRef.current = false
        setDesktopSidebarOpen(true)
      }
    }
    window.addEventListener("repurposer:workbench-expanded", onWorkbenchExpanded)
    return () => window.removeEventListener("repurposer:workbench-expanded", onWorkbenchExpanded)
  }, [isDesktop])

  // Global Cmd+K / Ctrl+K shortcut for desktop command search.
  useEffect(() => {
    if (!isDesktop) return
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault()
        setSearchOpen((prev) => !prev)
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [isDesktop])

  // Global Desktop session & automation bridge so sidebar Running/unread blue dots update
  // live from any route (/home, /automations, /projects/$id).
  useEffect(() => {
    if (!isDesktop) return
    const bridge = desktopBridge()
    if (!bridge) return
    const unsubAgents = bridge.agents?.onEvent?.((ev) => {
      if (ev.type === "sessions_changed") {
        notifyConversationsChanged(ev.projectId)
      } else if (ev.type === "frame" && ev.frame?.kind === "turn") {
        const turn = ev.frame.turn as { status?: string } | undefined
        if (turn?.status === "working") {
          setConversationBusy(ev.projectId, ev.sessionId, true)
        } else if (turn?.status === "completed") {
          setConversationBusy(ev.projectId, ev.sessionId, false, { markCompleted: true })
        } else if (turn?.status === "failed" || turn?.status === "stopped") {
          setConversationBusy(ev.projectId, ev.sessionId, false, { markCompleted: false })
        }
      }
    })
    const unsubAuto = bridge.automations?.onRunEvent?.((ev) => {
      if (ev.type === "finished" && ev.run.projectId && ev.run.sessionId) {
        notifyConversationsChanged(ev.run.projectId)
        if (ev.run.status === "succeeded") {
          markConversationCompleted(ev.run.projectId, ev.run.sessionId)
        }
      }
    })
    return () => {
      unsubAgents?.()
      unsubAuto?.()
    }
  }, [isDesktop])

  // Keep Desktop native chrome (macOS menu bar, Tray, recorder overlay) synced with the active UI locale.
  useEffect(() => {
    if (!isDesktop) return
    const raw = (i18n.resolvedLanguage ?? i18n.language ?? "").toLowerCase()
    const locale: "zh" | "en" = raw.startsWith("zh") ? "zh" : "en"
    void desktopBridge()?.app?.setLocale?.(locale)
  }, [isDesktop, i18n.resolvedLanguage, i18n.language])

  // Native menu actions sent from Electron main process (Cmd+N, Cmd+,, Cmd+B, Cmd+K, Back/Forward).
  useEffect(() => {
    if (!isDesktop) return
    const app = desktopBridge()?.app
    if (!app) return
    return app.onAction((action) => {
      if (typeof action === "object" && action !== null && action.type === "open-conversation") {
        void navigate({
          to: "/projects/$id",
          params: { id: action.projectId },
          search: { c: action.sessionId } as never,
        })
        return
      }
      if (action === "open-settings") openSettings("personal")
      else if (action === "open-automations") void navigate({ to: "/automations" })
      else if (action === "open-ops") void navigate({ to: "/ops" })
      else if (action === "open-assets-local") void navigate({ to: "/assets", search: { tab: "local" } as never })
      else if (action === "open-search") setSearchOpen(true)
      else if (action === "new-project") void navigate({ to: "/home" })
      else if (action === "toggle-sidebar") toggleDesktopSidebar()
      else if (action === "go-back") window.history.back()
      else if (action === "go-forward") window.history.forward()
    })
  }, [isDesktop, navigate, openSettings, toggleDesktopSidebar])

  useEffect(() => {
    if (!checkout || !orderId) return
    // The legacy /settings callback shim handles its own redirect to /home.
    if (location.pathname === "/settings") return
    handleCheckoutReturn({
      orderId,
      outcome: checkout,
      surface: checkoutSurface ?? "inline",
    })
    void navigate({
      to: ".",
      search: (prev) => {
        const next = { ...(prev as Record<string, unknown>) }
        delete next.checkout
        delete next.order_id
        delete next.checkout_surface
        return next
      },
      replace: true,
    })
  }, [checkout, orderId, checkoutSurface, location.pathname, handleCheckoutReturn, navigate])

  if (isDesktop) {
    // Keep DesktopTopBar and AppSidebar OUTSIDE WorkbenchProvider so navigating between
    // /home, /assets, and /projects/$id never unmounts or re-fetches the sidebar tree or
    // resets the topbar Back/Forward history stack.
    return (
      <StudioHeaderProvider>
        <StudioSidePanelProvider>
        <div
          ref={appRef}
          className="ui-as-app ui-as-app--desktop"
          data-desktop-shell="true"
          data-sidebar-expanded={desktopSidebarOpen ? "true" : "false"}
          data-workspace-header={activeProjectId ? "true" : undefined}
        >
          <DesktopTopBar
            sidebarExpanded={desktopSidebarOpen}
            onToggleSidebar={toggleDesktopSidebar}
            onOpenSearch={() => setSearchOpen(true)}
            workbenchLayout={desktopWorkbenchLayout}
            onWorkbenchStripHost={setWorkbenchStripHost}
          />
          <DesktopCommandSearch
            open={searchOpen}
            onOpenChange={setSearchOpen}
            onOpenSettings={(sec) => openSettings(sec ?? "personal")}
          />
          <DesktopOnboarding />
          <div className="flex min-h-0 min-w-0 flex-1">
            <AppSidebar
              key={user?.id ?? "guest"}
              defaultOpen={desktopSidebarOpen}
              desktopMode
              controlledExpanded={desktopSidebarOpen}
              onControlledToggle={toggleDesktopSidebar}
            />
            {activeProjectId ? (
              <WorkbenchProvider key={activeProjectId} projectId={activeProjectId}>
                <DesktopWorkbenchHeaderBridge
                  host={workbenchStripHost}
                  onLayoutChange={handleWorkbenchLayout}
                />
                <main className="ui-as-main">
                  <div className="min-h-0 flex-1 overflow-auto">
                    <Outlet />
                  </div>
                </main>
                <WorkbenchPane containerRef={appRef} tabsInHeader />
              </WorkbenchProvider>
            ) : (
              <main className="ui-as-main">
                <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
                  <div className="min-h-0 min-w-0 flex-1 overflow-auto">
                    <Outlet />
                  </div>
                  <StudioSidePanelHost containerRef={appRef} />
                </div>
              </main>
            )}
          </div>
        </div>
        </StudioSidePanelProvider>
      </StudioHeaderProvider>
    )
  }

  const webSidebarOpen = sidebarCookie === true
  return (
    <StudioHeaderProvider>
      <div ref={appRef} className="ui-as-app" data-workspace-header={activeProjectId ? "true" : undefined}>
        <AppSidebar key={user?.id ?? "guest"} defaultOpen={webSidebarOpen} />
        {activeProjectId ? (
          <WorkbenchProvider key={activeProjectId} projectId={activeProjectId}>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              <StudioHeader />
              <div className="flex min-h-0 min-w-0 flex-1">
                <main className="ui-as-main">
                  <div className="min-h-0 flex-1 overflow-auto">
                    <Outlet />
                  </div>
                </main>
                <WorkbenchPane containerRef={appRef} tabsInHeader />
              </div>
            </div>
          </WorkbenchProvider>
        ) : (
          <main className="ui-as-main">
            <StudioHeader />
            <div className="min-h-0 flex-1 overflow-auto">
              <Outlet />
            </div>
          </main>
        )}
      </div>
    </StudioHeaderProvider>
  )
}
