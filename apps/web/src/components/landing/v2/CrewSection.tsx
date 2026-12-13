import { cn } from "@/lib/utils"
import { useLandingV2Copy } from "./copy"
import { CrewBadge } from "./CrewBadge"
import { EditorialHeading } from "./EditorialHeading"
import { RackFocusReveal } from "./scroll-motion"

// Offset the middle pair by one column on the six-column desktop grid.
const STAGGER_COLS = [
  "lg:col-start-1 lg:col-span-2",
  "lg:col-start-4 lg:col-span-2",
  "lg:col-start-2 lg:col-span-2",
  "lg:col-start-5 lg:col-span-2",
  "lg:col-start-1 lg:col-span-2",
  "lg:col-start-4 lg:col-span-2",
] as const

export function CrewSection() {
  const { copy } = useLandingV2Copy()

  return (
    <section
      id="crew"
      aria-labelledby="lv2-crew-title"
      className="lv2-chapter"
    >
      <div className="lv2-chapter-body">
        <EditorialHeading
          id="lv2-crew-title"
          titleLead={copy.crew.titleLead}
          titleMuted={copy.crew.titleMuted}
        />

        <div className="mt-[var(--lv2-heading-gap)] grid grid-cols-1 gap-y-8 md:grid-cols-2 md:gap-x-8 lg:grid-cols-6 lg:gap-x-6 lg:gap-y-6">
          {copy.crew.roles.map((role, index) => (
            <RackFocusReveal
              key={role.id}
              delay={(index % 2) * 0.08}
              className={cn(
                "grid grid-cols-[min(29vw,112px)_minmax(0,1fr)] items-start gap-5 sm:grid-cols-[136px_minmax(0,1fr)] lg:grid-cols-2 lg:gap-6",
                STAGGER_COLS[index],
              )}
            >
              <CrewBadge id={role.id} />
              <div className="min-w-0 pt-0.5">
                <h3 className="lv2-feature-title text-foreground">
                  {role.title}
                </h3>
                <p className="mt-1.5 max-w-[32ch] text-sm leading-[1.48] text-pretty text-[var(--lv2-muted)]">
                  {role.description}
                </p>
              </div>
            </RackFocusReveal>
          ))}
        </div>
      </div>
    </section>
  )
}
