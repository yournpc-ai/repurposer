import { useMatch } from "@tanstack/react-router"
import { Settings, User } from "@/components/ui/icons"
import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import { AccountConsole } from "@/components/account-console"
import { CreditsPill } from "@/components/credits/CreditsPill"
import { SOCIAL_CHANNELS } from "@/components/landing/content"
import { DiscordIcon } from "@/components/landing/SocialIcons"
import { useSettingsDialog } from "@/components/settings/settings-dialog-context"
import { StudioNavigation, StudioSidebar } from "@/components/StudioSidebar"
import { ProjectConversationsTree, useSidebarProjects } from "@/components/project/ProjectConversationsTree"
import { Avatar } from "@/components/ui/avatar-clean"
import { Dialog } from "@/components/ui/dialog-clean"
import { Popover } from "@/components/ui/popover-clean"
import { Tooltip } from "@/components/ui/tooltip-clean"
import { useIsMobile } from "@/hooks/use-mobile"
import { useAuth } from "@/lib/auth-context"
import { desktopBridge, type DesktopProviderStatus } from "@/lib/desktop"

export const SIDEBAR_COOKIE_NAME = "sidebar_state"

function SidebarDiscordLink({ expanded, onNavigate }: { expanded: boolean; onNavigate?: () => void }) {
  const { t } = useTranslation()
  const href = SOCIAL_CHANNELS.discord
  if (!href) return null
  const label = t("nav.discord")
  return (
    <Tooltip content={label} side="right" offset={8} delay={200} disabled={expanded}>
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={label}
        onClick={onNavigate}
        className="ui-as-side__item"
      >
        <DiscordIcon className="size-4" />
        <span className="ui-as-side__label truncate">{label}</span>
      </a>
    </Tooltip>
  )
}

export function AccountMenu({ expanded = false }: { expanded?: boolean }) {
  const { t } = useTranslation()
  const { user } = useAuth()
  const trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const name = user?.name || user?.email || t("common.guest")
  return (
    <div className="relative min-w-0">
      <Tooltip content={name} side="right" offset={8} delay={200} disabled={expanded || open}>
        <button
          ref={trigger}
          type="button"
          className="ui-as-side__item"
          aria-label={name}
          aria-expanded={open}
          aria-haspopup="dialog"
          onClick={() => setOpen(!open)}
        >
          <span className="grid size-6 shrink-0 place-items-center">
            {user ? <Avatar name={name} size={24} /> : <User size={18} />}
          </span>
          {expanded && <span className="ui-as-side__label truncate">{name}</span>}
        </button>
      </Tooltip>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        width={user ? 236 : 160}
        side="top"
        align="start"
        className="!p-1.5"
        aria-label={name}
        focusOnOpen
      >
        <AccountConsole
          onClose={() => {
            trigger.current?.focus()
            setOpen(false)
          }}
        />
      </Popover>
    </div>
  )
}

function DesktopAgentFooterStatus({ expanded }: { expanded: boolean }) {
  const { t } = useTranslation()
  const [providers, setProviders] = useState<DesktopProviderStatus[] | null>(null)
  useEffect(() => {
    const agents = desktopBridge()?.agents
    if (!agents) return
    let active = true
    void agents
      .listProviders()
      .then((list) => {
        if (active) setProviders(list)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [])
  if (!expanded || !providers) return null
  const primary = providers.find((p) => p.installed)
  const label = primary
    ? t("desktopShell.localAgentReady", { name: primary.id === "agy" ? "agy" : "Claude" })
    : t("desktopShell.localAgentNone")
  return (
    <div
      className="flex items-center gap-2 px-2 py-1 text-[11px] text-muted-foreground/80 select-none"
      title={primary?.version ? `${primary.id} ${primary.version}` : label}
    >
      <span
        aria-hidden="true"
        className={
          primary
            ? "size-1.5 shrink-0 rounded-full bg-emerald-400/85"
            : "size-1.5 shrink-0 rounded-full bg-muted-foreground/45"
        }
      />
      <span className="truncate">{label}</span>
    </div>
  )
}

export function AppSidebar({
  defaultOpen,
  desktopMode = false,
  controlledExpanded,
  onControlledToggle,
}: {
  defaultOpen: boolean
  desktopMode?: boolean
  controlledExpanded?: boolean
  onControlledToggle?: () => void
}) {
  const { t } = useTranslation()
  const mobile = useIsMobile()
  const { openSettings } = useSettingsDialog()
  const projectMatch = useMatch({ from: "/_app/projects/$id", shouldThrow: false })
  const activeProjectId = projectMatch?.params.id
  const activeConversationId = (projectMatch?.search as { c?: string } | undefined)?.c
  const [uncontrolledExpanded, setUncontrolledExpanded] = useState(defaultOpen)
  const expanded = controlledExpanded ?? uncontrolledExpanded
  const [mobileOpen, setMobileOpen] = useState(false)
  const { isAuthenticated } = useAuth()
  const tree = useSidebarProjects(activeProjectId, !mobile && !expanded, isAuthenticated)
  function toggle() {
    if (mobile) setMobileOpen(!mobileOpen)
    else if (onControlledToggle) onControlledToggle()
    else {
      document.cookie = `${SIDEBAR_COOKIE_NAME}=${!expanded}; path=/; max-age=604800`
      setUncontrolledExpanded(!expanded)
    }
  }
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "b") {
        event.preventDefault()
        toggle()
      }
    }
    const onMobileToggle = () => {
      if (mobile) setMobileOpen((prev) => !prev)
    }
    window.addEventListener("keydown", onKey)
    window.addEventListener("repurposer:toggle-mobile-sidebar", onMobileToggle)
    return () => {
      window.removeEventListener("keydown", onKey)
      window.removeEventListener("repurposer:toggle-mobile-sidebar", onMobileToggle)
    }
  }, [mobile, mobileOpen, expanded])
  const nav = (
    <StudioNavigation
      expanded={mobile || expanded}
      desktopMode={desktopMode}
      onNavigate={() => setMobileOpen(false)}
    />
  )
  if (mobile && !desktopMode)
    return (
      <Dialog
        className="ui-as-mobile-nav"
        open={mobileOpen}
        onOpenChange={setMobileOpen}
        title="Rookie"
        closeLabel={t("common.close")}
      >
        {nav}
        <ProjectConversationsTree tree={tree}
          projectId={activeProjectId}
          activeConversationId={activeConversationId}
          onNavigate={() => setMobileOpen(false)}
        />
        <div className="mt-3 flex flex-col gap-2 border-t border-subtle pt-3">
          <SidebarDiscordLink expanded onNavigate={() => setMobileOpen(false)} />
          <div className="flex items-center justify-between gap-2">
            <AccountMenu expanded />
            <CreditsPill refreshKey={activeProjectId ?? "mobile-sidebar"} />
          </div>
        </div>
      </Dialog>
    )
  return (
    <StudioSidebar
      expanded={expanded}
      onToggle={toggle}
      shortcut="⌘B"
      hideHeader={desktopMode}
      className={desktopMode ? "ui-as-side--desktop" : undefined}
    >
      {nav}
      <ProjectConversationsTree tree={tree}
        projectId={activeProjectId}
        activeConversationId={activeConversationId}
        collapsed={!expanded}
      />
      <div className="mt-auto flex flex-col gap-1">
        {desktopMode ? (
          <>
            <DesktopAgentFooterStatus expanded={expanded} />
            <button
              type="button"
              className="ui-as-side__item"
              onClick={() => openSettings("personal")}
            >
              <Settings size={16} />
              <span className="ui-as-side__label truncate">{t("common.settings")}</span>
            </button>
          </>
        ) : (
          <SidebarDiscordLink expanded={expanded} />
        )}
        <AccountMenu expanded={expanded} />
      </div>
    </StudioSidebar>
  )
}
