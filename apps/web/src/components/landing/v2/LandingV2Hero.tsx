import { useNavigate } from "@tanstack/react-router"

import { Play } from "@/components/ui/icons"
import { useAuth } from "@/lib/auth-context"
import { useLandingV2Copy } from "./copy"

export function LandingV2Hero() {
  const { copy } = useLandingV2Copy()
  const { isAuthenticated, setLoginOpen } = useAuth()
  const navigate = useNavigate()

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
            <div className="max-w-[580px]">
              <h1 className="font-display text-[32px] leading-[1.2] font-normal tracking-[-0.03em] text-balance text-foreground md:text-[36px]">
                {copy.hero.title}
              </h1>
              <p className="mt-4 max-w-[46ch] text-[16px] leading-[1.45] tracking-[-0.01em] text-[var(--lv2-muted)]">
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

            {/* Subtle right-aligned floating promo card (mirrors Devin's Meet Devin Bots pill card) */}
            <a
              href="#crew"
              className="group inline-flex w-fit max-w-full items-center gap-3.5 rounded-[14px] border border-[var(--lv2-card-border)] bg-[var(--lv2-wash)] p-2 pr-5 transition-colors hover:bg-accent lg:mb-1"
            >
              <div className="relative h-[52px] w-[72px] shrink-0 overflow-hidden rounded-[8px] bg-black">
                <img
                  src="/gallery/showcase/product-promo.webp"
                  alt=""
                  className="h-full w-full object-cover opacity-90 transition-transform duration-300 group-hover:scale-105"
                />
                <span className="absolute inset-0 grid place-items-center bg-black/25 text-white">
                  <Play className="ml-0.5 size-3.5 fill-current" />
                </span>
              </div>
              <div className="min-w-0">
                <p className="text-[14px] leading-[1.3] font-medium text-foreground">
                  {copy.hero.promoTitle}
                </p>
                <p className="mt-0.5 truncate text-[12px] leading-[1.35] text-[var(--lv2-muted)]">
                  {copy.hero.promoSubtitle}
                </p>
              </div>
            </a>
          </div>
        </div>
      </div>
    </section>
  )
}
