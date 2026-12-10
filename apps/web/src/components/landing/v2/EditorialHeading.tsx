import { RackFocusReveal } from "./scroll-motion"

export function EditorialHeading({
  id,
  titleLead,
  titleMuted,
}: {
  id: string
  titleLead: string
  titleMuted: string
}) {
  return (
    <RackFocusReveal>
      <h2
        id={id}
        className="max-w-[780px] font-display text-[30px] leading-[1.2] font-normal tracking-[-0.03em] md:text-[36px]"
      >
        <span className="block text-foreground">{titleLead}</span>
        <span className="block text-balance text-[var(--lv2-muted)]">{titleMuted}</span>
      </h2>
    </RackFocusReveal>
  )
}
