import "./landing-v2.css"

import { useEffect, useState } from "react"

import { LanguageSwitcher } from "@/components/language-switcher"
import { LogoMark } from "@/components/LogoMark"
import { ThemeToggle } from "@/components/theme-toggle"
import { Button } from "@/components/ui/button-clean"
import { Menu, X } from "@/components/ui/icons"
import { cn } from "@/lib/utils"
import { useLandingCreate } from "../useLandingCreate"
import { useLandingV2Copy } from "./copy"

export function LandingV2Header() {
  const { copy } = useLandingV2Copy()
  const create = useLandingCreate()
  const [scrolled, setScrolled] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)

  useEffect(() => {
    let raf = 0
    const onScroll = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => setScrolled(window.scrollY > 24))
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
    { href: "#presets", label: copy.nav.skills },
    { href: "#faq", label: copy.nav.faq },
  ]

  return (
    <header className="pointer-events-none sticky top-0 z-50 px-3 pt-3 sm:px-6 sm:pt-4">
      <div
        className={cn(
          "pointer-events-auto mx-auto flex h-13 max-w-[1160px] items-center justify-between gap-3 rounded-full px-3.5 transition-all duration-300 motion-reduce:transition-none sm:h-14 sm:px-5",
          scrolled
            ? "lv2-header-pill"
            : "border border-transparent bg-transparent",
        )}
      >
        <a
          href="#top"
          className="inline-flex shrink-0 items-center gap-2 text-base font-semibold tracking-tight text-foreground sm:text-lg"
        >
          <LogoMark className="size-6" />
          <span>Rookie</span>
        </a>

        <nav
          aria-label="Primary"
          className="hidden items-center gap-7 md:flex"
        >
          {links.map((link) => (
            <a
              key={link.href}
              href={link.href}
              className="text-sm text-muted-foreground transition-colors hover:text-foreground"
            >
              {link.label}
            </a>
          ))}
        </nav>

        <div className="flex items-center gap-1.5 sm:gap-2.5">
          <div className="hidden items-center gap-1 sm:flex">
            <ThemeToggle />
            <LanguageSwitcher />
          </div>
          <Button
            size="md"
            className="landing-cta rounded-full"
            onClick={() => create()}
          >
            {copy.nav.cta}
          </Button>
          <button
            type="button"
            aria-label={mobileOpen ? copy.nav.closeMenu : copy.nav.menu}
            aria-expanded={mobileOpen}
            onClick={() => setMobileOpen((v) => !v)}
            className="inline-flex size-9 items-center justify-center rounded-full border border-subtle bg-card/80 text-foreground backdrop-blur-md md:hidden"
          >
            {mobileOpen ? <X className="size-4" /> : <Menu className="size-4" />}
          </button>
        </div>
      </div>

      {mobileOpen && (
        <div className="lv2-header-pill pointer-events-auto mx-auto mt-2 max-w-[1160px] rounded-2xl p-4 md:hidden">
          <nav className="flex flex-col gap-1" aria-label="Mobile navigation">
            {links.map((link) => (
              <a
                key={link.href}
                href={link.href}
                onClick={() => setMobileOpen(false)}
                className="flex h-11 items-center rounded-xl px-3 text-sm font-medium text-foreground transition-colors hover:bg-accent"
              >
                {link.label}
              </a>
            ))}
          </nav>
          <div className="mt-3 flex items-center justify-between border-t border-subtle pt-3">
            <div className="flex items-center gap-1.5">
              <ThemeToggle />
              <LanguageSwitcher />
            </div>
            <Button
              size="md"
              className="landing-cta rounded-full"
              onClick={() => {
                setMobileOpen(false)
                create()
              }}
            >
              {copy.nav.cta}
            </Button>
          </div>
        </div>
      )}
    </header>
  )
}
