import { useNavigate } from "@tanstack/react-router"
import { useEffect, useState } from "react"
import { createPortal } from "react-dom"

import { Play, X } from "@/components/ui/icons"
import { useAuth } from "@/lib/auth-context"
import { useLandingV2Copy } from "./copy"

export function LandingV2Hero() {
  const { copy } = useLandingV2Copy()
  const { isAuthenticated, setLoginOpen } = useAuth()
  const navigate = useNavigate()
  const [promoOpen, setPromoOpen] = useState(false)

  useEffect(() => {
    if (!promoOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPromoOpen(false)
    }
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = "hidden"
    window.addEventListener("keydown", onKey)
    return () => {
      document.body.style.overflow = prevOverflow
      window.removeEventListener("keydown", onKey)
    }
  }, [promoOpen])

  function handlePrimary() {
    if (isAuthenticated) {
      void navigate({ to: "/home" })
    } else {
      setLoginOpen(true)
    }
  }

  return (
    <section className="pt-[100px] pb-12 lg:pt-[140px] lg:pb-[60px]">
      <div className="lv2-container">
        <div className="lv2-inner">
          <div className="flex flex-col justify-between gap-10 lg:flex-row lg:items-end">
            {/* Left-aligned Devin-proportioned Hero lockup */}
            <div className="max-w-[680px]">
              <h1 className="font-display text-[32px] leading-[1.2] font-normal tracking-[-0.03em] text-balance text-foreground md:text-[36px]">
                {copy.hero.title}
              </h1>
              <p className="mt-4 max-w-[58ch] text-[15.5px] leading-[1.6] tracking-[-0.01em] text-[var(--lv2-muted)]">
                {copy.hero.subtitle}
              </p>
              <div className="mt-7 flex flex-wrap items-center gap-[10px]">
                <button
                  type="button"
                  onClick={handlePrimary}
                  className="inline-flex h-[42px] items-center justify-center rounded-full bg-foreground px-5 text-[16px] font-normal tracking-[-0.01em] text-background transition-opacity hover:opacity-88 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  {copy.hero.primaryCta}
                </button>
                <a
                  href="#films"
                  className="inline-flex h-[42px] items-center justify-center rounded-full border border-[var(--lv2-card-border)] bg-[var(--lv2-card-bg)] px-5 text-[16px] font-normal tracking-[-0.01em] text-foreground transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  {copy.hero.secondaryCta}
                </a>
              </div>
            </div>

            {/* Right-aligned floating promo film card — opens sound-on Lightbox */}
            <button
              type="button"
              onClick={() => setPromoOpen(true)}
              className="group inline-flex w-fit max-w-full items-center gap-3.5 rounded-[14px] border border-[var(--lv2-card-border)] bg-[var(--lv2-wash)] p-2 pr-5 text-left transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:mb-1"
            >
              <div className="relative h-[52px] w-[78px] shrink-0 overflow-hidden rounded-[8px] bg-black">
                <img
                  src={copy.hero.promoPosterUrl}
                  alt=""
                  className="h-full w-full object-cover opacity-90 transition-transform duration-300 group-hover:scale-105"
                />
                <span className="absolute inset-0 grid place-items-center bg-black/25 text-white">
                  <Play className="ml-0.5 size-3.5 fill-current" />
                </span>
              </div>
              <div className="min-w-0">
                <p className="text-[11px] font-medium tracking-[0.04em] uppercase text-[var(--lv2-subtle)]">
                  {copy.hero.promoTag}
                </p>
                <p className="mt-0.5 text-[14px] leading-[1.3] font-medium text-foreground">
                  {copy.hero.promoTitle}
                </p>
                <p className="mt-0.5 truncate text-[12px] leading-[1.35] text-[var(--lv2-muted)]">
                  {copy.hero.promoSubtitle}
                </p>
              </div>
            </button>
          </div>
        </div>
      </div>

      {promoOpen &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={copy.hero.promoTitle}
            onClick={() => setPromoOpen(false)}
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 p-4 backdrop-blur-xl sm:p-8"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="relative flex max-h-[90svh] w-full max-w-[960px] flex-col overflow-hidden rounded-3xl border border-white/15 bg-[#121214] text-white shadow-2xl"
            >
              <div className="flex items-center justify-between gap-4 border-b border-white/10 px-4 py-3 sm:px-5">
                <div className="flex min-w-0 items-center gap-2 text-sm">
                  <span className="shrink-0 rounded-full bg-white/10 px-2.5 py-0.5 text-xs text-white/80">
                    {copy.hero.promoTag}
                  </span>
                  <span className="truncate font-medium">{copy.hero.promoTitle}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setPromoOpen(false)}
                  aria-label={copy.hero.promoClose}
                  className="grid size-8 shrink-0 place-items-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20"
                >
                  <X className="size-4" />
                </button>
              </div>
              <div className="flex min-h-0 flex-1 items-center justify-center bg-black p-3 sm:p-5">
                <video
                  src={copy.hero.promoVideoUrl}
                  poster={copy.hero.promoPosterUrl}
                  controls
                  autoPlay
                  playsInline
                  className="aspect-video max-h-[70svh] w-full rounded-xl bg-black"
                />
              </div>
            </div>
          </div>,
          document.body,
        )}
    </section>
  )
}
