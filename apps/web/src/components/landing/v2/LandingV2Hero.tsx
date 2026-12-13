import { useNavigate } from "@tanstack/react-router"
import { useEffect, useRef, useState } from "react"

import { Play, X } from "@/components/ui/icons"
import { useAuth } from "@/lib/auth-context"
import { useLandingV2Copy } from "./copy"

export function LandingV2Hero() {
  const { copy, locale } = useLandingV2Copy()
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
    <section className="pt-12 pb-8 md:pt-16 lg:pt-[87px] lg:pb-12">
      <div className="lv2-container">
        <div className="lv2-inner">
          <div className="grid items-end gap-8 md:grid-cols-[minmax(0,1fr)_clamp(256px,32%,328px)] lg:gap-12">
            <div className="min-w-0" lang={locale}>
              <h1 className="max-w-[568px] font-sans text-[clamp(1.875rem,3.5vw,2.25rem)] leading-[1.2] font-normal tracking-[-0.03em] whitespace-pre-line text-foreground lg:[&:lang(en)]:text-[min(3.1vw,2.0625rem)] lg:[&:lang(en)]:leading-[43.2px] lg:[&:lang(en)]:tracking-[-0.036em]">
                {copy.hero.title}
              </h1>
              <p className="mt-4 max-w-[448px] text-balance text-[15px] leading-[1.5] tracking-[-0.01em] text-[var(--lv2-muted)] lg:[&:lang(en)]:max-w-[420px] lg:[&:lang(en)]:text-[14.5px] lg:[&:lang(en)]:leading-[22.5px] lg:[&:lang(en)]:tracking-[-0.015em]">
                {copy.hero.subtitle}
              </p>
              <div className="mt-7 flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={handlePrimary}
                  className="inline-flex h-[42px] items-center justify-center rounded-full bg-foreground px-4 sm:px-5 text-[16px] font-normal tracking-[-0.01em] text-background transition-opacity hover:opacity-88 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  {copy.hero.primaryCta}
                </button>
                <a
                  href="#films"
                  className="inline-flex h-[42px] items-center justify-center rounded-full border border-[var(--lv2-card-border)] bg-[var(--lv2-card-bg)] px-4 sm:px-5 text-[16px] font-normal tracking-[-0.01em] text-foreground transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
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
              className="lv2-trailer group flex w-full items-center gap-3 rounded-lg p-1.5 text-left focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring lg:gap-4"
            >
              <span className="lv2-trailer-frame relative w-[34%] shrink-0 overflow-hidden rounded">
                <img
                  src={copy.hero.promoPosterUrl}
                  alt=""
                  className="size-full object-contain grayscale invert"
                />
              </span>
              <span className="flex flex-1 flex-col gap-0.5">
                <span className="text-[15px] leading-5 tracking-[-0.02em]">
                  {copy.hero.promoTitle}
                </span>
                <span className="text-xs tabular-nums opacity-70">
                  {copy.hero.promoDuration}
                </span>
              </span>
              <span className="mr-3 flex size-8 shrink-0 items-center justify-center rounded-full bg-black/85 text-white transition-colors group-hover:bg-black max-lg:mr-1">
                <Play aria-hidden="true" className="ml-0.5 size-3.5 fill-current" />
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
