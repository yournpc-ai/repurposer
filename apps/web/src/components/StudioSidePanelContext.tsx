"use client"

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react"
import { createPortal } from "react-dom"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { useTranslation } from "react-i18next"

import { IconButton } from "@/components/ui/icon-button-clean"
import { PanelRight } from "@/components/ui/icons"
import { cn } from "@/lib/utils"

const WIDTH_STORAGE_KEY = "rookie-ops-side-panel-width"
const DEFAULT_WIDTH = 390
const MIN_WIDTH = 320

interface StudioSidePanelContextValue {
  hostEl: HTMLDivElement | null
  setHostEl: (el: HTMLDivElement | null) => void
  hasContent: boolean
  setHasContent: (has: boolean) => void
  isOpen: boolean
  setIsOpen: (open: boolean) => void
  toggleOpen: () => void
  width: number
  setWidth: (w: number) => void
  resizing: boolean
  setResizing: (r: boolean) => void
  headerTitle: ReactNode
  setHeaderTitle: (title: ReactNode) => void
  headerActions: ReactNode
  setHeaderActions: (actions: ReactNode) => void
}

const StudioSidePanelContext = createContext<StudioSidePanelContextValue | null>(null)

function readStoredWidth(): number {
  if (typeof window === "undefined") return DEFAULT_WIDTH
  try {
    const raw = window.localStorage.getItem(WIDTH_STORAGE_KEY)
    const parsed = raw ? Number(raw) : NaN
    if (Number.isFinite(parsed) && parsed >= MIN_WIDTH && parsed <= 900) {
      return Math.round(parsed)
    }
  } catch {
    // ignore
  }
  return DEFAULT_WIDTH
}

export function StudioSidePanelProvider({ children }: { children: ReactNode }) {
  const [hostEl, setHostEl] = useState<HTMLDivElement | null>(null)
  const [hasContent, setHasContent] = useState(false)
  const [isOpen, setIsOpen] = useState(true)
  const [width, setWidth] = useState<number>(readStoredWidth)
  const [resizing, setResizing] = useState(false)
  const [headerTitle, setHeaderTitle] = useState<ReactNode>(null)
  const [headerActions, setHeaderActions] = useState<ReactNode>(null)

  const toggleOpen = useCallback(() => {
    setIsOpen((prev) => !prev)
  }, [])

  const value = useMemo<StudioSidePanelContextValue>(
    () => ({
      hostEl,
      setHostEl,
      hasContent,
      setHasContent,
      isOpen,
      setIsOpen,
      toggleOpen,
      width,
      setWidth,
      resizing,
      setResizing,
      headerTitle,
      setHeaderTitle,
      headerActions,
      setHeaderActions,
    }),
    [hostEl, hasContent, isOpen, toggleOpen, width, resizing, headerTitle, headerActions],
  )

  return (
    <StudioSidePanelContext.Provider value={value}>
      {children}
    </StudioSidePanelContext.Provider>
  )
}

export function useOptionalStudioSidePanel() {
  return useContext(StudioSidePanelContext)
}

export function useStudioSidePanelHeader(title: ReactNode, actions?: ReactNode) {
  const ctx = useOptionalStudioSidePanel()
  const setHeaderTitle = ctx?.setHeaderTitle
  const setHeaderActions = ctx?.setHeaderActions
  useEffect(() => {
    if (!setHeaderTitle || !setHeaderActions) return
    setHeaderTitle(title)
    setHeaderActions(actions ?? null)
  }, [setHeaderTitle, setHeaderActions, title, actions])

  useEffect(() => {
    if (!setHeaderTitle || !setHeaderActions) return
    return () => {
      setHeaderTitle(null)
      setHeaderActions(null)
    }
  }, [setHeaderTitle, setHeaderActions])
}

/**
 * Renders the sibling right-hand `ui-as-panel` floating sidebar card next to `<main className="ui-as-main">`,
 * matching the exact macOS Desktop Studio chrome, drag-resize handle, and spring motion of our Chat WorkbenchPane.
 */
export function StudioSidePanelHost({
  containerRef,
}: {
  containerRef?: RefObject<HTMLDivElement | null>
}) {
  const ctx = useOptionalStudioSidePanel()
  const prefersReducedMotion = useReducedMotion()
  const { t } = useTranslation()

  const clampWidth = useCallback(
    (next: number) => {
      const parentWidth =
        containerRef?.current?.clientWidth ??
        (typeof window !== "undefined" ? window.innerWidth : 1440)
      const maxWidth = Math.max(MIN_WIDTH, Math.floor(parentWidth * 0.48))
      return Math.min(maxWidth, Math.max(MIN_WIDTH, Math.round(next)))
    },
    [containerRef],
  )

  if (!ctx) return null
  const {
    hasContent,
    isOpen,
    width,
    setWidth,
    resizing,
    setResizing,
    setHostEl,
    headerTitle,
    headerActions,
  } = ctx
  const visible = hasContent && isOpen
  const resolvedTitle = headerTitle ?? t("ops.publish.inspectorTitle")

  const onResizePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    const startX = event.clientX
    const startWidth = width
    setResizing(true)

    const onMove = (e: PointerEvent) => {
      const delta = startX - e.clientX
      setWidth(clampWidth(startWidth + delta))
    }
    const onUp = (e: PointerEvent) => {
      const delta = startX - e.clientX
      const finalWidth = clampWidth(startWidth + delta)
      setWidth(finalWidth)
      setResizing(false)
      try {
        window.localStorage.setItem(WIDTH_STORAGE_KEY, String(finalWidth))
      } catch {
        // ignore
      }
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onUp)
    }
    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", onUp)
  }

  return (
    <AnimatePresence initial={false}>
      {visible ? (
        <motion.aside
          key="studio-side-panel"
          data-slot="studio-side-panel"
          aria-label={t("ops.publish.inspectorTitle")}
          initial={prefersReducedMotion ? { opacity: 1 } : { width: 0, opacity: 0 }}
          animate={{ width, opacity: 1 }}
          exit={prefersReducedMotion ? { opacity: 0 } : { width: 0, opacity: 0 }}
          transition={
            resizing || prefersReducedMotion
              ? { duration: 0 }
              : { type: "spring", stiffness: 420, damping: 36 }
          }
          style={{ width }}
          className="rookie-semantic-badges relative hidden min-h-0 shrink-0 flex-col overflow-hidden border-l border-subtle bg-background md:flex"
        >
          {/* Left-edge drag-resize handle (matches Chat WorkbenchPane) */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={t("workbench.resizeHandle")}
            onPointerDown={onResizePointerDown}
            className={cn(
              "absolute inset-y-0 left-0 z-20 w-1.5 cursor-col-resize transition-colors",
              resizing ? "bg-accent" : "hover:bg-accent",
            )}
          />
          {/* Single 48px Right Inspector Bar — flat AffectUI AppShell header */}
          <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-subtle px-4">
            <div className="flex min-w-0 items-center gap-2 text-xs font-medium text-foreground">
              {typeof resolvedTitle === "string" ? (
                <span className="truncate">{resolvedTitle}</span>
              ) : (
                resolvedTitle
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {headerActions}
              <IconButton
                variant="ghost"
                size="sm"
                icon={<PanelRight className="size-3.5" />}
                label={t("workbench.close")}
                onClick={() => ctx.setIsOpen(false)}
              />
            </div>
          </div>
          <div
            ref={setHostEl}
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
            style={{ minWidth: MIN_WIDTH }}
          />
        </motion.aside>
      ) : null}
    </AnimatePresence>
  )
}

/**
 * Portals its children into the app-level right `ui-as-panel` sidebar (identical to Chat's right sidebar).
 * Falls back cleanly to an inline right `<aside>` when rendered standalone (e.g. unit tests or mobile screens).
 */
export function StudioSidePanelPortal({
  children,
  fallbackClassName,
  title,
  actions,
}: {
  children: ReactNode
  fallbackClassName?: string
  title?: ReactNode
  actions?: ReactNode
}) {
  const ctx = useOptionalStudioSidePanel()
  useStudioSidePanelHeader(title ?? null, actions)

  useEffect(() => {
    if (!ctx) return
    ctx.setHasContent(true)
    return () => {
      ctx.setHasContent(false)
    }
  }, [ctx])

  // Standalone rendering (unit tests without AppLayout provider)
  if (!ctx) {
    return (
      <aside
        className={cn(
          "flex min-h-0 w-full shrink-0 flex-col overflow-hidden border-t border-subtle bg-card lg:w-[420px] lg:border-t-0 lg:border-l",
          fallbackClassName,
        )}
      >
        {(title || actions) ? (
          <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-subtle px-4">
            <div className="flex min-w-0 items-center gap-2 text-xs font-medium text-foreground">
              {typeof title === "string" ? (
                <span className="truncate">{title}</span>
              ) : (
                title
              )}
            </div>
            {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
          </div>
        ) : null}
        {children}
      </aside>
    )
  }

  // Desktop/AppLayout shell: render into sibling `ui-as-panel` when open & mounted
  if (!ctx.isOpen) return null
  if (ctx.hostEl) {
    return createPortal(children, ctx.hostEl)
  }
  return null
}
