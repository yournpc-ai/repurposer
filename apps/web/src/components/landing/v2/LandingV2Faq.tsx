import { useEffect, useRef } from "react"

import { Plus } from "@/components/ui/icons"
import { useLandingV2Copy } from "./copy"
import { RackFocusReveal } from "./scroll-motion"

export function LandingV2Faq() {
  const { copy } = useLandingV2Copy()
  const pricingRef = useRef<HTMLDetailsElement>(null)
  const mcpRef = useRef<HTMLDetailsElement>(null)

  useEffect(() => {
    const revealByHash = () => {
      if (window.location.hash === "#pricing" && pricingRef.current) {
        pricingRef.current.open = true
      } else if (window.location.hash === "#mcp" && mcpRef.current) {
        mcpRef.current.open = true
      }
    }
    revealByHash()
    window.addEventListener("hashchange", revealByHash)
    return () => window.removeEventListener("hashchange", revealByHash)
  }, [])

  return (
    <section
      id="faq"
      aria-labelledby="lv2-faq-title"
      className="scroll-mt-20 py-14 lg:py-[72px]"
    >
      <div className="lv2-container">
        <div className="lv2-inner">
          <div className="grid gap-10 lg:grid-cols-[minmax(0,0.38fr)_minmax(0,0.62fr)] lg:gap-16">
            <RackFocusReveal>
              <h2
                id="lv2-faq-title"
                className="font-display text-[30px] leading-[1.2] font-normal tracking-[-0.03em] text-foreground md:text-[36px]"
              >
                {copy.faq.title}
              </h2>
              <p className="mt-3 max-w-[34ch] text-[16px] leading-[1.45] tracking-[-0.01em] text-[var(--lv2-muted)]">
                {copy.faq.subtitle}
              </p>
            </RackFocusReveal>

            <div className="divide-y divide-[var(--lv2-card-border)] border-t border-b border-[var(--lv2-card-border)]">
              {copy.faq.items.map((item, idx) => (
                <details
                  key={item.id}
                  name="lv2-faq"
                  ref={
                    item.id === "pricing"
                      ? pricingRef
                      : item.id === "mcp"
                        ? mcpRef
                        : undefined
                  }
                  id={
                    item.id === "pricing"
                      ? "pricing"
                      : item.id === "mcp"
                        ? "mcp"
                        : undefined
                  }
                  open={idx === 0}
                  className="lv2-faq-item group scroll-mt-28 py-5 sm:py-6"
                >
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-[16px] leading-[1.4] font-normal text-foreground [&::-webkit-details-marker]:hidden">
                    <span>{item.question}</span>
                    <Plus className="size-4 shrink-0 text-[var(--lv2-subtle)] transition-transform duration-200 group-open:rotate-45 group-open:text-foreground" />
                  </summary>
                  <p className="mt-3 pr-8 text-[15px] leading-[1.6] text-[var(--lv2-muted)]">
                    {item.answer}
                  </p>
                </details>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
