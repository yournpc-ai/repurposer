"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { useNavigate } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"
import { Clock, Folder, Home, Layers, Library, Monitor, Search, Settings, SlidersHorizontal } from "@/components/ui/icons"

import { Dialog } from "@/components/ui/dialog-clean"
import { apiFetch } from "@/lib/api"
import { cn } from "@/lib/utils"

interface ProjectHit {
  id: string
  title: string
}

interface CommandItem {
  id: string
  group: "pages" | "projects"
  label: string
  subtitle?: string
  icon: React.ReactNode
  run: () => void
}

export function DesktopCommandSearch({
  open,
  onOpenChange,
  onOpenSettings,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onOpenSettings: (section?: "personal" | "localModels") => void
}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const inputRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState("")
  const [projects, setProjects] = useState<ProjectHit[]>([])
  const [activeIndex, setActiveIndex] = useState(0)

  useEffect(() => {
    if (!open) {
      setQuery("")
      setActiveIndex(0)
      return
    }
    requestAnimationFrame(() => inputRef.current?.focus())
    let active = true
    void apiFetch("/api/v1/projects?limit=40", { toast: false })
      .then(async (res) => {
        if (!res.ok) return
        const data = (await res.json()) as { items?: ProjectHit[] } | ProjectHit[]
        const items = Array.isArray(data) ? data : (data.items ?? [])
        if (active) setProjects(items.filter((p) => p && typeof p.id === "string"))
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [open])

  const items = useMemo<CommandItem[]>(() => {
    const go = (to: "/home" | "/assets" | "/presets" | "/automations" | "/ops") => () => {
      onOpenChange(false)
      void navigate({ to })
    }
    const base: CommandItem[] = [
      { id: "page-home", group: "pages", label: t("nav.home"), icon: <Home className="size-4" />, run: go("/home") },
      { id: "page-assets", group: "pages", label: t("nav.assets"), icon: <Library className="size-4" />, run: go("/assets") },
      { id: "page-presets", group: "pages", label: t("nav.presets"), icon: <SlidersHorizontal className="size-4" />, run: go("/presets") },
      { id: "page-automations", group: "pages", label: t("nav.automations"), icon: <Clock className="size-4" />, run: go("/automations") },
      { id: "page-ops", group: "pages", label: t("nav.ops"), icon: <Layers className="size-4" />, run: go("/ops") },
      {
        id: "page-local-models",
        group: "pages",
        label: t("localModels.title"),
        subtitle: t("common.settings"),
        icon: <Monitor className="size-4" />,
        run: () => {
          onOpenChange(false)
          onOpenSettings("localModels")
        },
      },
      {
        id: "page-settings",
        group: "pages",
        label: t("common.settings"),
        icon: <Settings className="size-4" />,
        run: () => {
          onOpenChange(false)
          onOpenSettings("personal")
        },
      },
      ...projects.map((p) => ({
        id: `project-${p.id}`,
        group: "projects" as const,
        label: p.title || t("common.untitled"),
        icon: <Folder className="size-4" />,
        run: () => {
          onOpenChange(false)
          void navigate({ to: "/projects/$id", params: { id: p.id } })
        },
      })),
    ]
    const needle = query.trim().toLowerCase()
    if (!needle) return base.slice(0, 12)
    return base.filter(
      (item) =>
        item.label.toLowerCase().includes(needle) ||
        (item.subtitle?.toLowerCase().includes(needle) ?? false),
    )
  }, [navigate, onOpenChange, onOpenSettings, projects, query, t])

  useEffect(() => {
    setActiveIndex(0)
  }, [query])

  const clampedIndex = Math.min(activeIndex, Math.max(0, items.length - 1))

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("desktopShell.searchTitle")}
      closeLabel={t("common.close")}
      className="desktop-command-dialog"
    >
      <div className="flex w-full max-w-[520px] flex-col overflow-hidden">
        <div className="flex items-center gap-2.5 border-b border-subtle px-3.5 py-2.5">
          <Search className="size-4 shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault()
                setActiveIndex((i) => (items.length ? (i + 1) % items.length : 0))
              } else if (e.key === "ArrowUp") {
                e.preventDefault()
                setActiveIndex((i) => (items.length ? (i - 1 + items.length) % items.length : 0))
              } else if (e.key === "Enter" && items[clampedIndex]) {
                e.preventDefault()
                items[clampedIndex].run()
              }
            }}
            placeholder={t("desktopShell.searchPlaceholder")}
            aria-label={t("desktopShell.searchTitle")}
            className="min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
          />
          <kbd className="shrink-0 whitespace-nowrap rounded-md border border-subtle bg-muted/40 px-1.5 py-0.5 font-sans text-[10px] leading-none font-medium text-muted-foreground">
            ESC
          </kbd>
        </div>

        <div className="max-h-[340px] overflow-y-auto p-1.5">
          {items.length === 0 ? (
            <div className="px-3 py-8 text-center text-xs text-muted-foreground">
              {t("settings.searchEmpty")}
            </div>
          ) : (
            items.map((item, idx) => {
              const showGroup = idx === 0 || items[idx - 1]?.group !== item.group
              const active = idx === clampedIndex
              return (
                <div key={item.id}>
                  {showGroup ? (
                    <div className="px-2.5 pt-2 pb-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground/80">
                      {t(item.group === "projects" ? "desktopShell.searchProjects" : "desktopShell.searchPages")}
                    </div>
                  ) : null}
                  <button
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={item.run}
                    className={cn(
                      "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors",
                      active ? "bg-foreground/[0.08] text-foreground" : "text-foreground/80 hover:bg-foreground/[0.05]",
                    )}
                  >
                    <span className="shrink-0 text-muted-foreground">{item.icon}</span>
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    {item.subtitle ? (
                      <span className="shrink-0 text-[11px] text-muted-foreground">{item.subtitle}</span>
                    ) : null}
                  </button>
                </div>
              )
            })
          )}
        </div>
      </div>
    </Dialog>
  )
}
