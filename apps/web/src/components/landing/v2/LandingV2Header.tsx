import "./landing-v2.css"

import { useEffect, useState } from "react"

import { LanguageSwitcher } from "@/components/language-switcher"
import { LogoMark } from "@/components/LogoMark"
import { ThemeToggle } from "@/components/theme-toggle"
import { Menu, X } from "@/components/ui/icons"
import { useAuth } from "@/lib/auth-context"
import { cn } from "@/lib/utils"
import { useLandingCreate } from "../useLandingCreate"
import { useLandingV2Copy } from "./copy"

export function LandingV2Header() {
  const { copy } = useLandingV2Copy()
  const create = useLandingCreate()
  const { isAuthenticated, setLoginOpen } = useAuth()
  const [scrolled, setScrolled] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)

  useEffect(() => {
    let raf = 0
    const onScroll = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => setScrolled(window.scrollY > 12))
    }
    onScroll()
    window.addEventListener("scroll", onScroll, { passive: true })
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener("scroll", onScroll)
    }
  }, [])

  useEffect(() => {
    if (!mobileOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMobileOpen(false)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [mobileOpen])

  const links = [
    { href: "#showcase", label: copy.nav.showcase },
    { href: "#films", label: copy.nav.films },
    { href: "#craft", label: copy.nav.craft },
    { href: "#capabilities", label: copy.nav.capabilities },
    { href: "#workflow", label: copy.nav.workflow },
    { href: "#mcp", label: copy.nav.mcp },
    { href: "#faq", label: copy.nav.faq },
  ]

  return (
    <header
      className={cn(
        "sticky top-0 z-50 transition-colors duration-200",
        scrolled
          ? "lv2-header-bar border-b border-[var(--lv2-card-border)]"
          : "border-b border-transparent bg-transparent",
      )}
    >
      <div className="lv2-container">
        <div className="lv2-inner flex h-[52px] items-center justify-between gap-4">
          {/* Left: Brand + Primary Nav (Devin gap-10 rhythm) */}
          <div className="flex items-center gap-10">
            <a
              href="#top"
              className="inline-flex shrink-0 items-center gap-2 text-[16px] font-semibold tracking-[-0.02em] text-foreground"
            >
              <LogoMark className="size-5" />
              <span>Rookie</span>
            </a>

            <nav aria-label="Primary" className="hidden items-center gap-1 min-[56rem]:flex">
              {links.map((link) => (
                <a
                  key={link.href}
                  href={link.href}
                  className="inline-flex h-7 items-center rounded-full px-3 text-[14px] leading-[1.4] font-normal text-foreground/80 transition-colors hover:bg-accent hover:text-foreground"
                >
                  {link.label}
                </a>
              ))}
            </nav>
          </div>

          {/* Right: Theme + Language + Log in + Get started */}
          <div className="flex items-center gap-1.5">
            <div className="hidden items-center gap-0.5 sm:flex">
              <ThemeToggle />
              <LanguageSwitcher />
            </div>

            {!isAuthenticated && (
              <button
                type="button"
                onClick={() => setLoginOpen(true)}
                className="hidden h-[28px] items-center justify-center rounded-full border border-[var(--lv2-card-border)] bg-[var(--lv2-card-bg)] px-3 text-[14px] leading-[1.4] font-normal text-foreground transition-colors hover:bg-accent sm:inline-flex"
              >
                {copy.nav.login}
              </button>
            )}

            <button
              type="button"
              onClick={() => create()}
              className="inline-flex h-[28px] items-center justify-center rounded-full bg-foreground px-3 text-[14px] leading-[1.4] font-normal text-background transition-opacity hover:opacity-88"
            >
              {copy.nav.cta}
            </button>

            <button
              type="button"
              aria-label={mobileOpen ? copy.nav.closeMenu : copy.nav.menu}
              aria-expanded={mobileOpen}
              onClick={() => setMobileOpen((v) => !v)}
              className="inline-flex size-8 items-center justify-center rounded-full border border-[var(--lv2-card-border)] bg-[var(--lv2-card-bg)] text-foreground min-[56rem]:hidden"
            >
              {mobileOpen ? <X className="size-4" /> : <Menu className="size-4" />}
            </button>
          </div>
        </div>
      </div>

      {mobileOpen && (
        <div className="lv2-header-bar border-b border-[var(--lv2-card-border)] px-5 py-4 min-[56rem]:hidden">
          <nav className="flex flex-col gap-1" aria-label="Mobile navigation">
            {links.map((link) => (
              <a
                key={link.href}
                href={link.href}
                onClick={() => setMobileOpen(false)}
                className="flex h-10 items-center rounded-lg px-2 text-[15px] text-foreground transition-colors hover:bg-accent"
              >
                {link.label}
              </a>
            ))}
          </nav>
          <div className="mt-3 flex items-center justify-between border-t border-[var(--lv2-card-border)] pt-3">
            <div className="flex items-center gap-1.5">
              <ThemeToggle />
              <LanguageSwitcher />
            </div>
            <button
              type="button"
              onClick={() => {
                setMobileOpen(false)
                create()
              }}
              className="inline-flex h-8 items-center justify-center rounded-full bg-foreground px-4 text-[14px] text-background"
            >
              {copy.nav.cta}
            </button>
          </div>
        </div>
      )}
    </header>
  )
}
