import { useEffect, useRef } from "react"

import { Plus } from "@/components/ui/icons"
import { LANDING_CONTAINER } from "../layout"
import { useLandingV2Copy } from "./copy"

export function LandingV2Faq() {
  const { copy } = useLandingV2Copy()
  const pricingRef = useRef<HTMLDetailsElement>(null)

  useEffect(() => {
    const revealPricing = () => {
      if (window.location.hash === "#pricing" && pricingRef.current) {
        pricingRef.current.open = true
      }
    }
    revealPricing()
    window.addEventListener("hashchange", revealPricing)
    return () => window.removeEventListener("hashchange", revealPricing)
  }, [])

  return (
    <section
      id="faq"
      aria-labelledby="lv2-faq-title"
      className="scroll-mt-24 py-20 sm:py-28"
    >
      <div className={LANDING_CONTAINER}>
        <div className="grid gap-8 lg:grid-cols-[minmax(0,0.4fr)_minmax(0,0.6fr)] lg:gap-14">
          <div>
            <p className="text-xs font-medium tracking-[0.12em] uppercase text-meta-foreground">
              {copy.faq.eyebrow}
            </p>
            <h2
              id="lv2-faq-title"
              className="mt-2 font-display text-3xl font-normal tracking-tight text-foreground sm:text-4xl"
            >
              {copy.faq.title}
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-muted-foreground sm:text-base">
              {copy.faq.subtitle}
            </p>
          </div>

          <div className="divide-y divide-border overflow-hidden rounded-3xl border border-subtle bg-card">
            {copy.faq.items.map((item, idx) => (
              <details
                key={item.id}
                name="lv2-faq"
                ref={item.id === "pricing" ? pricingRef : undefined}
                id={item.id === "pricing" ? "pricing" : undefined}
                open={idx === 0}
                className="group scroll-mt-28 px-5 py-5 sm:px-7 sm:py-6"
              >
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-[15px] font-medium text-foreground sm:text-base [&::-webkit-details-marker]:hidden">
                  <span>{item.question}</span>
                  <Plus className="size-4 shrink-0 text-meta-foreground transition-transform duration-200 group-open:rotate-45 group-open:text-foreground" />
                </summary>
                <p className="mt-3 pr-6 text-sm leading-7 text-muted-foreground">
                  {item.answer}
                </p>
              </details>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}
