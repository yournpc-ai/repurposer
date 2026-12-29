import { useEffect, useId, useRef, useState } from "react"
import { Link, useNavigate } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"

import { LanguageSwitcher } from "@/components/language-switcher"
import { LogoMark } from "@/components/LogoMark"
import { ThemeToggle } from "@/components/theme-toggle"
import { Button } from "@/components/ui/button-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import {
  ChevronDown,
  Clapperboard,
  FileText,
  Film,
  Layers,
  Menu,
  Mic,
  Monitor,
  Plus,
  Scan,
  SlidersHorizontal,
  Sparkles,
  Workflow,
  X,
  type AppIcon,
} from "@/components/ui/icons"
import { LEGAL_LINKS, SOCIAL_CHANNELS } from "@/components/landing/content"
import { useAuth } from "@/lib/auth-context"
import { cn } from "@/lib/utils"

export type PublicRoutePath =
  | "/"
  | "/engine"
  | "/studio"
  | "/desktop"
  | "/mcp"
  | "/gallery"
  | "/compare/ai-native-vs-editor-plugins"
  | "/use-cases/product-launch"
  | "/use-cases/talking-head"
  | "/use-cases/explainers"
  | "/use-cases/saas-demos"
  | "/terms"
  | "/privacy"

export type PublicNavTarget =
  | Exclude<PublicRoutePath, "/terms" | "/privacy" | "/">
  | "/#faq"
  | "/api/v1/agent/skill.md"
  | "/llms.txt"

export interface PublicNavItem {
  to: PublicNavTarget
  titleEn: string
  titleZh: string
  badgeEn?: string
  badgeZh?: string
  icon: AppIcon
}

export interface PublicNavColumn {
  headingEn: string
  headingZh: string
  items: readonly PublicNavItem[]
}

/**
 * Expo-inspired crisp multi-column Mega-Menu architecture:
 * Label-first, high-density, zero cluttered paragraphs, 100% SSR-present <a href> links.
 */
export const PUBLIC_PRODUCT_COLUMNS: readonly PublicNavColumn[] = [
  {
    headingEn: "Core engine",
    headingZh: "核心引擎",
    items: [
      {
        to: "/engine",
        titleEn: "Emotion × Story",
        titleZh: "情绪 × 故事引擎",
        badgeEn: "RAM-4",
        badgeZh: "RAM-4",
        icon: Sparkles,
      },
      {
        to: "/studio",
        titleEn: "LiveBench Studio",
        titleZh: "LiveBench 审片台",
        badgeEn: "New",
        badgeZh: "新",
        icon: Scan,
      },
    ],
  },
  {
    headingEn: "Platforms & agents",
    headingZh: "多端与接入",
    items: [
      {
        to: "/desktop",
        titleEn: "Desktop for Mac",
        titleZh: "Mac 桌面客户端",
        badgeEn: "macOS",
        badgeZh: "macOS",
        icon: Monitor,
      },
      {
        to: "/mcp",
        titleEn: "Rookie MCP",
        titleZh: "Rookie MCP",
        icon: Workflow,
      },
    ],
  },
] as const

export const PUBLIC_USE_CASE_COLUMNS: readonly PublicNavColumn[] = [
  {
    headingEn: "By video type",
    headingZh: "按成片场景",
    items: [
      {
        to: "/use-cases/product-launch",
        titleEn: "Product Launch Films",
        titleZh: "产品发布会大片",
        icon: Clapperboard,
      },
      {
        to: "/use-cases/talking-head",
        titleEn: "Talking-Head Cuts",
        titleZh: "口播与创作者精剪",
        icon: Mic,
      },
      {
        to: "/use-cases/explainers",
        titleEn: "Motion & Data Explainers",
        titleZh: "动效与数据科普",
        icon: Sparkles,
      },
      {
        to: "/use-cases/saas-demos",
        titleEn: "Surgical SaaS Demos",
        titleZh: "SaaS 演示五秒换镜",
        icon: Scan,
      },
    ],
  },
  {
    headingEn: "Explore",
    headingZh: "更多探索",
    items: [
      {
        to: "/gallery",
        titleEn: "Film Gallery",
        titleZh: "真实成片画廊",
        icon: Film,
      },
      {
        to: "/compare/ai-native-vs-editor-plugins",
        titleEn: "AI-Native vs. Plugins",
        titleZh: "原生引擎 vs 外挂插件",
        icon: Layers,
      },
    ],
  },
] as const

export const PUBLIC_RESOURCE_COLUMNS: readonly PublicNavColumn[] = [
  {
    headingEn: "Architecture & specs",
    headingZh: "架构与接入规范",
    items: [
      {
        to: "/compare/ai-native-vs-editor-plugins",
        titleEn: "AI-Native vs. Plugins",
        titleZh: "原生引擎 vs 外挂插件",
        icon: Layers,
      },
      {
        to: "/api/v1/agent/skill.md",
        titleEn: "Agent Skill Spec",
        titleZh: "公开 Skill 规范",
        badgeEn: "skill.md",
        badgeZh: "skill.md",
        icon: FileText,
      },
      {
        to: "/llms.txt",
        titleEn: "AI Summary",
        titleZh: "AI 摘要索引",
        badgeEn: "llms.txt",
        badgeZh: "llms.txt",
        icon: FileText,
      },
      {
        to: "/#faq",
        titleEn: "FAQ & Credits",
        titleZh: "常见问题与计费",
        icon: SlidersHorizontal,
      },
    ],
  },
] as const

const navMotionCss = /* css */ `
/* Sibling backdrop layer on header so <header> itself is NOT a backdrop-filter root
   (UI_GUIDELINES §5: ancestor backdrop-filter kills child overlay-surface blur). */
.pub-header {
  position: sticky;
  top: 0;
  z-index: 40;
  border-bottom: 1px solid var(--border-subtle);
}
.pub-header::before {
  content: "";
  position: absolute;
  inset: 0;
  z-index: -1;
  background: color-mix(in oklch, var(--background) 88%, transparent);
  backdrop-filter: blur(18px) saturate(1.25);
  -webkit-backdrop-filter: blur(18px) saturate(1.25);
  pointer-events: none;
}

.pub-nav-panel {
  --pub-ease: var(--aui-ease, cubic-bezier(0.22, 1, 0.36, 1));
  transform-origin: top left;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transform: translateY(-4px) scale(0.975);
  filter: blur(4px);
  transition:
    opacity 180ms var(--pub-ease),
    transform 220ms var(--pub-ease),
    filter 190ms var(--pub-ease),
    visibility 0ms linear 180ms;
}
.pub-nav-wrap[data-open="true"] > .pub-nav-panel {
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
  transform: translateY(0) scale(1);
  filter: blur(0);
  transition:
    opacity 180ms var(--pub-ease),
    transform 220ms var(--pub-ease),
    filter 190ms var(--pub-ease),
    visibility 0ms linear 0ms;
}
.pub-nav-glow {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  border-radius: 7px;
  background: var(--accent);
  pointer-events: none;
  transition:
    transform 220ms var(--aui-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    height 220ms var(--aui-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    opacity 140ms ease;
}
.pub-nav-glow[data-instant="true"] {
  transition: opacity 140ms ease;
}
.pub-faq-body {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
  filter: blur(3px);
  transition:
    grid-template-rows 280ms var(--aui-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    opacity 220ms ease,
    filter 240ms ease;
}
.pub-faq-body[data-open="true"] {
  grid-template-rows: 1fr;
  opacity: 1;
  filter: blur(0);
}
@media (prefers-reduced-motion: reduce) {
  .pub-nav-panel,
  .pub-nav-glow,
  .pub-faq-body {
    transition-duration: 1ms;
    filter: none;
    transform: none;
  }
}
`

function MegaMenuRow({
  item,
  isZh,
  active,
  onNavigate,
  onHover,
  useGlidingGlow = false,
}: {
  item: PublicNavItem
  isZh: boolean
  active: boolean
  onNavigate?: () => void
  onHover?: (el: HTMLElement) => void
  useGlidingGlow?: boolean
}) {
  const Icon = item.icon
  const title = isZh ? item.titleZh : item.titleEn
  const badge = isZh ? item.badgeZh : item.badgeEn

  const body = (
    <span className="relative z-10 flex items-center justify-between gap-2.5">
      <span className="flex min-w-0 items-center gap-2.5">
        <Icon
          className={cn(
            "size-4 shrink-0 text-muted-foreground transition-colors",
            active && "text-foreground",
          )}
        />
        <span
          className={cn(
            "truncate text-[13.5px] leading-5 text-foreground/85 transition-colors",
            active && "font-medium text-foreground",
          )}
        >
          {title}
        </span>
      </span>
      {badge && (
        <span className="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 font-mono text-[10px] leading-none font-normal text-muted-foreground">
          {badge}
        </span>
      )}
    </span>
  )

  const cls = cn(
    "relative block rounded-md px-2.5 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
    !useGlidingGlow && "hover:bg-accent",
    !useGlidingGlow && active && "bg-accent",
  )

  const handlers = {
    onPointerEnter: (e: React.PointerEvent<HTMLElement>) => onHover?.(e.currentTarget),
    onFocus: (e: React.FocusEvent<HTMLElement>) => onHover?.(e.currentTarget),
  }

  if (
    item.to === "/#faq" ||
    item.to === "/api/v1/agent/skill.md" ||
    item.to === "/llms.txt"
  ) {
    return (
      <a href={item.to} onClick={onNavigate} className={cls} data-nav-item="" {...handlers}>
        {body}
      </a>
    )
  }

  return (
    <Link to={item.to} onClick={onNavigate} className={cls} data-nav-item="" {...handlers}>
      {body}
    </Link>
  )
}

function MegaMenuColumn({
  column,
  isZh,
  currentPath,
  onNavigate,
}: {
  column: PublicNavColumn
  isZh: boolean
  currentPath?: string
  onNavigate: () => void
}) {
  const [glow, setGlow] = useState<{ top: number; height: number; instant: boolean } | null>(null)

  const moveGlowTo = (el: HTMLElement) => {
    setGlow((prev) => ({
      top: el.offsetTop,
      height: el.offsetHeight,
      instant: prev === null,
    }))
  }

  return (
    <div className="min-w-0 space-y-1.5" onPointerLeave={() => setGlow(null)}>
      <div className="px-2.5 font-mono text-[11px] uppercase tracking-[0.08em] text-meta-foreground">
        {isZh ? column.headingZh : column.headingEn}
      </div>
      <div className="relative space-y-0.5">
        <span
          aria-hidden="true"
          className="pub-nav-glow"
          data-instant={glow?.instant ? "true" : undefined}
          style={
            glow
              ? {
                  transform: `translateY(${glow.top}px)`,
                  height: `${glow.height}px`,
                  opacity: 1,
                }
              : { transform: "translateY(0px)", height: "0px", opacity: 0 }
          }
        />
        {column.items.map((item) => (
          <MegaMenuRow
            key={item.to}
            item={item}
            isZh={isZh}
            active={currentPath === item.to}
            useGlidingGlow
            onHover={moveGlowTo}
            onNavigate={onNavigate}
          />
        ))}
      </div>
    </div>
  )
}

/**
 * Expo-inspired multi-column AffectUI Mega-Menu.
 * - Pure label-first columns with independent gliding row highlights.
 * - Dismisses cleanly on click, Escape, pointer leave, and focus exit.
 * - Keeps all <a href> links permanently in SSR HTML for search and LLM crawlers.
 */
export function PublicMegaMenu({
  label,
  columns,
  isZh,
  currentPath,
  triggerClassName,
}: {
  label: string
  columns: readonly PublicNavColumn[]
  isZh: boolean
  currentPath?: string
  triggerClassName?: string
}) {
  const uid = useId()
  const menuId = `${uid}-menu`
  const hasActive = columns.some((col) => col.items.some((item) => item.to === currentPath))
  const wrapRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const closeTimer = useRef(0)

  const [open, setOpen] = useState(false)

  useEffect(() => () => window.clearTimeout(closeTimer.current), [])

  const openNow = () => {
    window.clearTimeout(closeTimer.current)
    setOpen(true)
  }

  const scheduleClose = () => {
    window.clearTimeout(closeTimer.current)
    closeTimer.current = window.setTimeout(() => setOpen(false), 110)
  }

  const closeImmediate = (refocusTrigger = false) => {
    window.clearTimeout(closeTimer.current)
    setOpen(false)
    if (refocusTrigger) triggerRef.current?.focus({ preventScroll: true })
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const anchors = Array.from(
      panelRef.current?.querySelectorAll<HTMLElement>("[data-nav-item]") ?? [],
    )
    if (e.key === "Escape" && open) {
      e.preventDefault()
      closeImmediate(true)
      return
    }
    if (e.key === "ArrowDown") {
      e.preventDefault()
      if (!open) openNow()
      const idx = anchors.indexOf(document.activeElement as HTMLElement)
      anchors[(idx + 1 + anchors.length) % anchors.length]?.focus()
      return
    }
    if (e.key === "ArrowUp" && open) {
      e.preventDefault()
      const idx = anchors.indexOf(document.activeElement as HTMLElement)
      anchors[(idx - 1 + anchors.length) % anchors.length]?.focus()
    }
  }

  const multiCol = columns.length > 1

  return (
    <div
      ref={wrapRef}
      className="pub-nav-wrap relative"
      data-open={open ? "true" : "false"}
      onPointerEnter={openNow}
      onPointerLeave={scheduleClose}
      onFocusCapture={openNow}
      onBlurCapture={(e) => {
        if (!wrapRef.current?.contains(e.relatedTarget as Node | null)) {
          closeImmediate(false)
        }
      }}
      onKeyDown={handleKeyDown}
    >
      <style href="rookie-public-nav-motion" precedence="default">
        {navMotionCss}
      </style>
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => (open ? closeImmediate(false) : openNow())}
        className={cn(
          "inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-sm font-normal text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
          (hasActive || open) && "text-foreground",
          open && "bg-accent",
          triggerClassName,
        )}
      >
        <span>{label}</span>
        <ChevronDown
          className={cn("size-3.5 transition-transform duration-200", open && "rotate-180")}
        />
      </button>

      <div
        id={menuId}
        ref={panelRef}
        className={cn(
          "pub-nav-panel absolute top-full left-0 z-50 pt-2",
          multiCol ? "w-[460px]" : "w-[260px]",
        )}
      >
        <div
          className={cn(
            "overlay-surface rounded-xl border border-subtle p-3",
            multiCol && "grid grid-cols-2 gap-4",
          )}
        >
          {columns.map((col) => (
            <MegaMenuColumn
              key={col.headingEn}
              column={col}
              isZh={isZh}
              currentPath={currentPath}
              onNavigate={() => closeImmediate(false)}
            />
          ))}
        </div>
      </div>
    </div>
  )
}

/**
 * Smooth AffectUI-eased FAQ accordion.
 * Answers stay in the SSR DOM (animated via CSS grid-rows + soft blur) so crawlers index full text.
 */
export function PublicFaqAccordion({
  items,
  defaultOpenIndex = 0,
}: {
  items: readonly { q: string; a: string }[]
  defaultOpenIndex?: number
}) {
  const [openIndex, setOpenIndex] = useState<number | null>(defaultOpenIndex)

  return (
    <div className="divide-y divide-subtle border-t border-b border-subtle">
      <style href="rookie-public-nav-motion" precedence="default">
        {navMotionCss}
      </style>
      {items.map((item, idx) => {
        const isOpen = openIndex === idx
        return (
          <div key={item.q} className="py-4 sm:py-5">
            <button
              type="button"
              aria-expanded={isOpen}
              onClick={() => setOpenIndex(isOpen ? null : idx)}
              className="flex w-full cursor-pointer items-center justify-between gap-4 text-left text-sm font-medium text-foreground focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
            >
              <span>{item.q}</span>
              <Plus
                className={cn(
                  "size-4 shrink-0 text-muted-foreground transition-transform duration-200",
                  isOpen && "rotate-45 text-foreground",
                )}
              />
            </button>
            <div className="pub-faq-body" data-open={isOpen ? "true" : "false"}>
              <div className="overflow-hidden">
                <p className="pt-2.5 pr-8 text-sm leading-relaxed text-muted-foreground">
                  {item.a}
                </p>
              </div>
            </div>
          </div>
        )
      })}
    </div>
  )
}

export function PublicSiteHeader({
  currentPath,
  maxWidthClass = "max-w-5xl",
}: {
  currentPath?: PublicRoutePath
  maxWidthClass?: "max-w-5xl" | "max-w-6xl"
}) {
  const { t, i18n } = useTranslation()
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? "en").toLowerCase().startsWith("zh")
  const { isAuthenticated, setLoginOpen } = useAuth()
  const navigate = useNavigate()
  const [mobileOpen, setMobileOpen] = useState(false)

  useEffect(() => {
    if (!mobileOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMobileOpen(false)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [mobileOpen])

  const handleOpenStudio = () => {
    setMobileOpen(false)
    if (isAuthenticated) void navigate({ to: "/home" })
    else setLoginOpen(true)
  }

  return (
    <header className="pub-header">
      <style href="rookie-public-nav-motion" precedence="default">
        {navMotionCss}
      </style>
      <div
        className={cn(
          "mx-auto flex h-14 items-center justify-between gap-4 px-5 sm:px-8",
          maxWidthClass,
        )}
      >
        <div className="flex items-center gap-6">
          <Link
            to="/"
            className="inline-flex shrink-0 items-center gap-2 text-sm font-semibold tracking-tight text-foreground transition-opacity hover:opacity-80"
          >
            <LogoMark className="size-5" />
            <span>Rookie</span>
          </Link>

          <nav aria-label="Public site navigation" className="hidden items-center gap-1 md:flex">
            <PublicMegaMenu
              label={t("landing.publicNav.product")}
              columns={PUBLIC_PRODUCT_COLUMNS}
              isZh={isZh}
              currentPath={currentPath}
            />
            <PublicMegaMenu
              label={t("landing.publicNav.useCases")}
              columns={PUBLIC_USE_CASE_COLUMNS}
              isZh={isZh}
              currentPath={currentPath}
            />
            <Link
              to="/gallery"
              className={cn(
                "inline-flex h-8 items-center rounded-full px-2.5 text-sm font-normal text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
                currentPath === "/gallery" && "text-foreground",
              )}
            >
              {t("landing.footerItems.gallery")}
            </Link>
            <PublicMegaMenu
              label={t("landing.publicNav.resources")}
              columns={PUBLIC_RESOURCE_COLUMNS}
              isZh={isZh}
              currentPath={currentPath}
            />
          </nav>
        </div>

        <div className="flex items-center gap-2">
          <div className="hidden items-center gap-0.5 sm:flex">
            <ThemeToggle />
            <LanguageSwitcher />
          </div>

          <Button variant="primary" size="sm" onClick={handleOpenStudio}>
            {isAuthenticated
              ? isZh
                ? "打开 Studio"
                : "Open Studio"
              : isZh
                ? "开始创作"
                : "Get started"}
          </Button>

          <div className="md:hidden">
            <IconButton
              size="sm"
              label={mobileOpen ? (isZh ? "关闭导航" : "Close menu") : (isZh ? "打开导航" : "Open menu")}
              icon={mobileOpen ? <X /> : <Menu />}
              onClick={() => setMobileOpen((v) => !v)}
            />
          </div>
        </div>
      </div>

      {mobileOpen && (
        <div className="border-t border-subtle bg-background px-5 py-4 md:hidden">
          <div className="space-y-4">
            <div className="space-y-1">
              <div className="px-2.5 font-mono text-xs uppercase tracking-wider text-muted-foreground">
                {t("landing.publicNav.product")}
              </div>
              {PUBLIC_PRODUCT_COLUMNS.flatMap((c) => c.items).map((item) => (
                <MegaMenuRow
                  key={item.to}
                  item={item}
                  isZh={isZh}
                  active={currentPath === item.to}
                  onNavigate={() => setMobileOpen(false)}
                />
              ))}
            </div>
            <div className="space-y-1 border-t border-subtle pt-3">
              <div className="px-2.5 font-mono text-xs uppercase tracking-wider text-muted-foreground">
                {t("landing.publicNav.useCases")}
              </div>
              {PUBLIC_USE_CASE_COLUMNS[0].items.map((item) => (
                <MegaMenuRow
                  key={item.to}
                  item={item}
                  isZh={isZh}
                  active={currentPath === item.to}
                  onNavigate={() => setMobileOpen(false)}
                />
              ))}
            </div>
            <div className="space-y-1 border-t border-subtle pt-3">
              <div className="px-2.5 font-mono text-xs uppercase tracking-wider text-muted-foreground">
                {t("landing.publicNav.resources")}
              </div>
              <MegaMenuRow
                item={PUBLIC_USE_CASE_COLUMNS[1].items[0]}
                isZh={isZh}
                active={currentPath === "/gallery"}
                onNavigate={() => setMobileOpen(false)}
              />
              {PUBLIC_RESOURCE_COLUMNS[0].items.map((item) => (
                <MegaMenuRow
                  key={item.to}
                  item={item}
                  isZh={isZh}
                  active={currentPath === item.to}
                  onNavigate={() => setMobileOpen(false)}
                />
              ))}
            </div>
            <div className="flex items-center justify-between border-t border-subtle pt-3">
              <div className="flex items-center gap-1">
                <ThemeToggle />
                <LanguageSwitcher />
              </div>
              <Link
                to="/"
                onClick={() => setMobileOpen(false)}
                className="text-xs text-muted-foreground transition-colors hover:text-foreground"
              >
                {t("nav.home")}
              </Link>
            </div>
          </div>
        </div>
      )}
    </header>
  )
}

/**
 * Expo-inspired 4-column public directory footer:
 * Product · Use Cases · Resources · Legal — distributing domain authority evenly across all SSR pages.
 */
export function PublicSiteFooter({
  maxWidthClass = "max-w-5xl",
}: {
  maxWidthClass?: "max-w-5xl" | "max-w-6xl"
}) {
  const { t, i18n } = useTranslation()
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? "en").toLowerCase().startsWith("zh")

  const socials = [
    { label: "X", href: SOCIAL_CHANNELS.x },
    { label: "Discord", href: SOCIAL_CHANNELS.discord },
    { label: "YouTube", href: SOCIAL_CHANNELS.youtube },
    { label: "TikTok", href: SOCIAL_CHANNELS.tiktok },
  ].filter((item) => Boolean(item.href))

  return (
    <footer className="border-t border-subtle bg-background">
      <div className={cn("mx-auto px-5 py-14 sm:px-8", maxWidthClass)}>
        <div className="grid grid-cols-2 gap-8 sm:grid-cols-4 lg:grid-cols-[1.35fr_1fr_1fr_1fr_0.9fr]">
          <div className="col-span-2 space-y-3 sm:col-span-4 lg:col-span-1">
            <Link
              to="/"
              className="inline-flex items-center gap-2 text-sm font-semibold tracking-tight text-foreground"
            >
              <LogoMark className="size-5" />
              <span>Rookie</span>
            </Link>
            <p className="max-w-xs text-xs leading-relaxed text-muted-foreground">
              {isZh
                ? "AI 原生专业视频剪辑引擎。开剪前先看情绪与故事蓝图，在云端 Studio 或 Mac 桌面逐帧精修。"
                : "AI-native professional video editing engine. Align on the story and emotional arc before the cut, then refine down to the frame."}
            </p>
            {socials.length > 0 && (
              <div className="flex flex-wrap items-center gap-3.5 pt-1 text-xs text-muted-foreground">
                {socials.map((s) => (
                  <a
                    key={s.label}
                    href={s.href}
                    target="_blank"
                    rel="noreferrer"
                    className="transition-colors hover:text-foreground"
                  >
                    {s.label}
                  </a>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-3">
            <div className="font-mono text-xs uppercase tracking-wider text-muted-foreground">
              {t("landing.publicNav.product")}
            </div>
            <ul className="space-y-2.5 text-sm text-muted-foreground">
              <li>
                <Link to="/engine" className="transition-colors hover:text-foreground">
                  {t("landing.footerItems.engine")}
                </Link>
              </li>
              <li>
                <Link to="/studio" className="transition-colors hover:text-foreground">
                  {t("landing.footerItems.studio")}
                </Link>
              </li>
              <li>
                <Link to="/desktop" className="transition-colors hover:text-foreground">
                  {t("landing.footerItems.desktop")}
                </Link>
              </li>
              <li>
                <Link to="/mcp" className="transition-colors hover:text-foreground">
                  {t("landing.footerItems.mcp")}
                </Link>
              </li>
            </ul>
          </div>

          <div className="space-y-3">
            <div className="font-mono text-xs uppercase tracking-wider text-muted-foreground">
              {t("landing.publicNav.useCases")}
            </div>
            <ul className="space-y-2.5 text-sm text-muted-foreground">
              <li>
                <Link to="/use-cases/product-launch" className="transition-colors hover:text-foreground">
                  {t("landing.footerItems.useCaseLaunch")}
                </Link>
              </li>
              <li>
                <Link to="/use-cases/talking-head" className="transition-colors hover:text-foreground">
                  {t("landing.footerItems.useCaseTalkingHead")}
                </Link>
              </li>
              <li>
                <Link to="/use-cases/explainers" className="transition-colors hover:text-foreground">
                  {t("landing.footerItems.useCaseExplainers")}
                </Link>
              </li>
              <li>
                <Link to="/use-cases/saas-demos" className="transition-colors hover:text-foreground">
                  {t("landing.footerItems.useCaseSaasDemos")}
                </Link>
              </li>
            </ul>
          </div>

          <div className="space-y-3">
            <div className="font-mono text-xs uppercase tracking-wider text-muted-foreground">
              {t("landing.publicNav.resources")}
            </div>
            <ul className="space-y-2.5 text-sm text-muted-foreground">
              <li>
                <Link to="/gallery" className="transition-colors hover:text-foreground">
                  {t("landing.footerItems.gallery")}
                </Link>
              </li>
              <li>
                <Link
                  to="/compare/ai-native-vs-editor-plugins"
                  className="transition-colors hover:text-foreground"
                >
                  {t("landing.footerItems.compare")}
                </Link>
              </li>
              <li>
                <a href="/api/v1/agent/skill.md" className="transition-colors hover:text-foreground">
                  skill.md
                </a>
              </li>
              <li>
                <a href="/llms.txt" className="transition-colors hover:text-foreground">
                  llms.txt
                </a>
              </li>
            </ul>
          </div>

          <div className="space-y-3">
            <div className="font-mono text-xs uppercase tracking-wider text-muted-foreground">
              {t("landing.publicNav.legal")}
            </div>
            <ul className="space-y-2.5 text-sm text-muted-foreground">
              <li>
                <Link to={LEGAL_LINKS.terms as "/terms"} className="transition-colors hover:text-foreground">
                  {t("landing.footerItems.terms")}
                </Link>
              </li>
              <li>
                <Link to={LEGAL_LINKS.privacy as "/privacy"} className="transition-colors hover:text-foreground">
                  {t("landing.footerItems.privacy")}
                </Link>
              </li>
            </ul>
          </div>
        </div>

        <div className="mt-10 flex flex-wrap items-center justify-between gap-3 border-t border-subtle pt-6 text-xs text-muted-foreground">
          <span>© {new Date().getFullYear()} Rookie</span>
          <span>{isZh ? "AI 原生视频剪辑引擎" : "AI-Native Video Editor"}</span>
        </div>
      </div>
    </footer>
  )
}
