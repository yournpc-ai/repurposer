import { Link } from "@tanstack/react-router"
import type { ReactNode } from "react"
import { useTranslation } from "react-i18next"

import { LogoMark } from "@/components/LogoMark"
import { IconButton } from "@/components/ui/icon-button-clean"
import { ChevronRight, Folder, FolderOpen, Home, Library, PanelLeft, Plus, SlidersHorizontal } from "@/components/ui/icons"
import { Tooltip } from "@/components/ui/tooltip-clean"
import { cn } from "@/lib/utils"

// Studio's affectUI App Shell Inset sidebar. The caller owns routing, persistence and project data.
export function StudioSidebar({
  expanded,
  onToggle,
  shortcut,
  hideHeader = false,
  children,
  className,
  label,
}: {
  expanded: boolean
  onToggle: () => void
  shortcut?: string
  hideHeader?: boolean
  children: ReactNode
  className?: string
  label?: string
}) {
  const { t } = useTranslation()
  return (
    <aside className={cn("ui-as-side", className)} aria-label={label} data-expanded={expanded}>
      {!hideHeader ? (
        <div className="flex items-center">
          <div
            aria-hidden={!expanded}
            className={
              expanded
                ? "ui-as-side__label flex min-w-0 flex-1 items-center overflow-hidden pl-2"
                : "ui-as-side__label flex min-w-0 flex-1 items-center overflow-hidden"
            }
          >
            <LogoMark className="size-6" />
          </div>
          <Tooltip
            content={t(expanded ? "a11y.toggleSidebar" : "a11y.openSidebar")}
            shortcut={shortcut}
            side="right"
            offset={8}
            delay={300}
          >
            <IconButton
              className="ui-as-side__toggle"
              aria-expanded={expanded}
              icon={<PanelLeft />}
              label={t(expanded ? "a11y.toggleSidebar" : "a11y.openSidebar")}
              onClick={onToggle}
            />
          </Tooltip>
        </div>
      ) : null}
      {children}
    </aside>
  )
}

export function StudioNavigation({
  expanded,
  desktopMode = false,
  onNavigate,
}: {
  expanded: boolean
  desktopMode?: boolean
  onNavigate?: () => void
}) {
  const { t } = useTranslation()
  const items = desktopMode
    ? ([
        { to: "/home", label: t("desktopShell.newProject"), Icon: Plus },
        { to: "/assets", label: t("nav.assets"), Icon: Library },
        { to: "/presets", label: t("nav.presets"), Icon: SlidersHorizontal },
      ] as const)
    : ([
        { to: "/home", label: t("nav.home"), Icon: Home },
        { to: "/assets", label: t("nav.assets"), Icon: Library },
        { to: "/presets", label: t("nav.presets"), Icon: SlidersHorizontal },
      ] as const)
  return (
    <nav className="flex flex-col gap-1" aria-hidden={onNavigate ? undefined : true}>
      {items.map(({ to, label, Icon }) => (
        <Tooltip
          key={to}
          content={label}
          side="right"
          offset={8}
          delay={200}
          disabled={expanded}
        >
          {onNavigate ? (
            <Link
              to={to}
              aria-label={label}
              className="ui-as-side__item"
              activeProps={{ "aria-current": "page" }}
              onClick={onNavigate}
            >
              <Icon size={16} />
              <span className="ui-as-side__label truncate">{label}</span>
            </Link>
          ) : (
            <span className="ui-as-side__item pointer-events-none">
              <Icon size={16} />
              <span className="ui-as-side__label truncate">{label}</span>
            </span>
          )}
        </Tooltip>
      ))}
    </nav>
  )
}

export function ProjectFolderLabel({ title, isExpanded }: { title: string; isExpanded: boolean }) {
  return (
    <>
      {isExpanded ? (
        <FolderOpen
          className="size-4 shrink-0 text-muted-foreground/75"
          aria-hidden="true"
        />
      ) : (
        <Folder
          className="size-4 shrink-0 text-muted-foreground/75"
          aria-hidden="true"
        />
      )}
      <span className="min-w-0 truncate text-[13px] leading-5">
        {title}
      </span>
      <ChevronRight
        className={cn(
          "-ml-1 size-3.5 shrink-0 text-muted-foreground/65 opacity-0 transition-[opacity,transform] duration-150 group-hover/proj:opacity-100 group-focus-within/proj:opacity-100 max-md:opacity-100",
          isExpanded && "rotate-90",
        )}
        aria-hidden="true"
      />
    </>
  )
}

export function ConversationActivityDots() {
  const { t } = useTranslation()
  const label = t("conversations.activeJob")
  return (
    <span title={label} aria-label={label} className="ui-conv-dots shrink-0">
      {[0, 180, 180, 360].map((delay, index) => (
        <i key={index} className="bg-foreground/85" style={{ animationDelay: delay + "ms" }} />
      ))}
    </span>
  )
}
