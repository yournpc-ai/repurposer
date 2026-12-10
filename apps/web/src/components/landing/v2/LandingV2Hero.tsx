import { useNavigate } from "@tanstack/react-router"
import { useEffect, useRef, useState } from "react"

import { Play, X } from "@/components/ui/icons"
import { useAuth } from "@/lib/auth-context"
import { useLandingV2Copy } from "./copy"

export function LandingV2Hero() {
  const { copy } = useLandingV2Copy()
  const { isAuthenticated, setLoginOpen } = useAuth()
  const navigate = useNavigate()
  const dialog = useRef<HTMLDialogElement>(null)
  const [promoOpen, setPromoOpen] = useState(false)

  useEffect(() => {
    const modal = dialog.current
    if (!promoOpen || !modal) return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = "hidden"
    modal.showModal()
    return () => {
      modal.close()
      document.body.style.overflow = prevOverflow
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
    <section className="pt-12 pb-10 md:pt-16 lg:py-16 xl:py-20">
      <div className="lv2-container">
        <div className="lv2-inner">
          <div className="grid items-center gap-8 md:grid-cols-[minmax(0,1fr)_42%] lg:gap-12 xl:gap-16">
            <div className="min-w-0">
              <h1 className="font-display text-[clamp(1.75rem,4vw,2.625rem)] leading-[1.15] font-medium tracking-[-0.04em] text-balance whitespace-pre-line text-foreground">
                {copy.hero.title}
              </h1>
              <p className="mt-4 max-w-[56ch] text-pretty text-[15.5px] leading-[1.6] tracking-[-0.01em] text-[var(--lv2-muted)]">
                {copy.hero.subtitle}
              </p>
              <div className="mt-7 flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={handlePrimary}
                  className="inline-flex h-11 items-center justify-center rounded-full bg-foreground px-5 text-[16px] font-normal tracking-[-0.01em] text-background transition-opacity hover:opacity-88 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  {copy.hero.primaryCta}
                </button>
                <a
                  href="#films"
                  className="inline-flex h-11 items-center justify-center rounded-full border border-[var(--lv2-card-border)] bg-[var(--lv2-card-bg)] px-5 text-[16px] font-normal tracking-[-0.01em] text-foreground transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  {copy.hero.secondaryCta}
                </a>
              </div>
            </div>

            <button
              type="button"
              aria-haspopup="dialog"
              aria-label={`${copy.hero.promoTitle} · ${copy.hero.promoDuration}`}
              onClick={() => setPromoOpen(true)}
              className="group relative isolate aspect-video w-full overflow-hidden rounded-2xl bg-[var(--lv2-wash)] text-white ring-1 ring-inset ring-[var(--lv2-card-border)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
            >
              <img
                src={copy.hero.promoPosterUrl}
                alt=""
                fetchPriority="high"
                className="absolute inset-0 size-full object-cover motion-safe:transition-[filter] motion-safe:duration-300 group-hover:brightness-95"
              />
              <span className="absolute inset-x-3 bottom-3 flex items-center justify-between gap-2 lg:inset-x-4 lg:bottom-4">
                <span className="inline-flex h-9 items-center gap-2 rounded-full bg-black/80 px-4 text-[13px] font-medium backdrop-blur-sm transition-colors group-hover:bg-black lg:h-10 lg:text-sm">
                  <Play aria-hidden="true" className="size-3.5 fill-current" />
                  {copy.hero.promoTitle}
                </span>
                <span className="rounded-md bg-black/70 px-2 py-1 text-xs font-medium tabular-nums">
                  {copy.hero.promoDuration}
                </span>
              </span>
            </button>
          </div>
        </div>
      </div>

      <dialog
        ref={dialog}
        aria-label={copy.hero.promoTag}
        onClose={() => setPromoOpen(false)}
        onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.close()
        }}
        className="m-auto w-[min(1120px,94vw,150svh)] max-w-none overflow-visible rounded-2xl bg-black text-white shadow-2xl backdrop:bg-black/80 backdrop:backdrop-blur-md"
      >
        {promoOpen && (
          <div className="relative">
            <button
              type="button"
              onClick={() => dialog.current?.close()}
              aria-label={copy.hero.promoClose}
              className="absolute top-2 right-2 z-10 grid size-11 place-items-center rounded-full bg-black/60 text-white hover:bg-black/85 focus-visible:outline-2 focus-visible:outline-white"
            >
              <X className="size-5" />
            </button>
            <video
              src={copy.hero.promoVideoUrl}
              poster={copy.hero.promoPosterUrl}
              aria-label={copy.hero.promoTag}
              controls
              autoPlay
              playsInline
              className="aspect-video w-full rounded-2xl"
            />
          </div>
        )}
      </dialog>
    </section>
  )
}
