import { useEffect, useRef } from "react"

import { Plus } from "@/components/ui/icons"
import { useReducedMotion } from "../motion"
import { useLandingV2Copy } from "./copy"
import { ScrollReveal } from "./ScrollReveal"

export function LandingV2Faq() {
  const { copy } = useLandingV2Copy()
  const pricingRef = useRef<HTMLDetailsElement>(null)
  const rows = useRef<HTMLDivElement>(null)
  const reduce = useReducedMotion()

  // Opening an answer can move other questions into view without a scroll.
  // Observe the stationary rows, and animate only their contents.
  useEffect(() => {
    const list = rows.current
    if (reduce || !list || typeof IntersectionObserver === "undefined") return
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const row = entry.target as HTMLElement
        if (entry.isIntersecting) delete row.dataset.edge
        else row.dataset.edge = entry.boundingClientRect.bottom <= 52 ? "top" : "bottom"
      }
    }, { rootMargin: "-52px 0px 0px" })
    const items = Array.from(list.children) as HTMLElement[]
    items.forEach(row => observer.observe(row))
    return () => {
      observer.disconnect()
      items.forEach(row => { delete row.dataset.edge })
    }
  }, [reduce])

  useEffect(() => {
    const revealByHash = () => {
      if (window.location.hash === "#pricing" && pricingRef.current) {
        pricingRef.current.open = true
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
      className="lv2-chapter"
    >
      <div className="lv2-container">
        <div className="lv2-inner">
          <div className="grid gap-10 lg:grid-cols-[minmax(0,0.38fr)_minmax(0,0.62fr)] lg:gap-16">
            <ScrollReveal className="self-start">
              <h2
                id="lv2-faq-title"
                className="lv2-chapter-title text-foreground"
              >
                {copy.faq.title}
              </h2>
              <p className="mt-2 max-w-[34ch] lv2-chapter-description">
                {copy.faq.subtitle}
              </p>
            </ScrollReveal>

            <div ref={rows} className="divide-y divide-[var(--lv2-card-border)] border-t border-b border-[var(--lv2-card-border)]">
              {copy.faq.items.map((item, idx) => (
                <div key={item.id}>
                  <details
                    name="lv2-faq"
                    ref={item.id === "pricing" ? pricingRef : undefined}
                    id={item.id === "pricing" ? "pricing" : undefined}
                    open={idx === 0}
                    className="lv2-faq-item group scroll-mt-28 py-5 sm:py-6"
                  >
                    <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-[16px] leading-[1.4] font-normal text-foreground [&::-webkit-details-marker]:hidden">
                      <span>{item.question}</span>
                      <Plus className="size-4 shrink-0 text-[var(--lv2-subtle)] transition-transform duration-200 group-open:rotate-45 group-open:text-foreground" />
                    </summary>
                    <p className="mt-3 pr-8 lv2-chapter-description">
                      {item.answer}
                    </p>
                  </details>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
