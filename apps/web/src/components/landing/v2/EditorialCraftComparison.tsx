import { useInView } from "motion/react"
import { useEffect, useRef, useState } from "react"

import { LogoMark } from "@/components/LogoMark"
import { SegmentedControl } from "@/components/ui/segmented-control-clean"
import { useReducedMotion } from "../motion"
import { useLandingV2Copy } from "./copy"
import { EditorialHeading } from "./EditorialHeading"
import { PORTRAIT_CUTOUT_URL } from "./portrait"

type Cut = "original" | "revised"

export function EditorialCraftComparison() {
  const { copy: { craft } } = useLandingV2Copy()
  const frame = useRef<HTMLDivElement>(null)
  const portrait = useRef<HTMLImageElement>(null)
  const inView = useInView(frame, { amount: 0.6 })
  const reduce = useReducedMotion()
  const [loaded, setLoaded] = useState(false)
  const [choice, setChoice] = useState<Cut | null>(null)
  const cut = choice ?? (reduce ? "revised" : "original")

  // Show the change once. Focusing either option keeps the comparison manual.
  useEffect(() => {
    if (!inView || reduce || choice) return
    // A cached portrait may have finished loading before hydration.
    if (!loaded && !portrait.current?.naturalWidth) return
    const timer = window.setTimeout(() => setChoice("revised"), 3400)
    return () => window.clearTimeout(timer)
  }, [loaded, inView, reduce, choice])

  return (
    <section id="craft" aria-labelledby="lv2-craft-title" className="lv2-chapter">
      <div className="lv2-chapter-body">
        <EditorialHeading
          id="lv2-craft-title"
          titleLead={craft.titleLead}
          titleMuted={craft.titleMuted}
        />
        <div className="mt-[var(--lv2-heading-gap)] grid items-center gap-7 md:grid-cols-[2fr_3fr] md:gap-[5%]">
          <dl className="grid max-w-[44ch] gap-5 text-[15px] leading-[1.5] text-pretty lg:gap-7">
            <div>
              <dt className="mb-1.5 flex items-center gap-1.5 text-sm font-medium">
                <LogoMark className="size-4" /> Rookie
              </dt>
              <dd className="text-[var(--lv2-muted)]">{craft.proposal}</dd>
            </div>
            <div className="ml-6 justify-self-end rounded-2xl bg-[var(--lv2-well)] px-4 py-3 md:ml-10">
              <dt className="sr-only">{craft.speaker}</dt>
              <dd>{craft.note}</dd>
            </div>
            <div>
              <dt className="mb-1.5 flex items-center gap-1.5 text-sm font-medium">
                <LogoMark className="size-4" /> Rookie
              </dt>
              <dd>{craft.response}</dd>
            </div>
          </dl>

          <figure className="min-w-0">
            <div
              ref={frame}
              className="lv2-craft-frame"
              data-cut={cut}
              role="img"
              aria-label={cut === "original" ? craft.originalAlt : craft.revisedAlt}
            >
              <span aria-hidden="true" className="lv2-craft-back">
                <span>{craft.headline.slice(0, 3)}</span>
                <span>{craft.headline.slice(3)}</span>
              </span>
              <img
                ref={portrait}
                src={PORTRAIT_CUTOUT_URL}
                alt=""
                loading="lazy"
                onLoad={() => setLoaded(true)}
              />
              <span aria-hidden="true" className="lv2-craft-front">{craft.headline}</span>
            </div>
            <figcaption className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <span className="text-[13px] text-[var(--lv2-muted)]">{craft.frame}</span>
              <div onFocusCapture={() => setChoice(current => current ?? cut)}>
                <SegmentedControl<Cut>
                  variant="tray"
                  aria-label={craft.frame}
                  value={cut}
                  onChange={setChoice}
                  options={[
                    { value: "original", label: craft.original },
                    { value: "revised", label: craft.revised },
                  ]}
                />
              </div>
            </figcaption>
          </figure>
        </div>
      </div>
    </section>
  )
}
