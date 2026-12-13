import { RackFocusReveal } from "./scroll-motion"

type HeadingProps = {
  id: string
  titleLead: string
  titleMuted: string
}

export function EditorialTitle({ id, titleLead, titleMuted }: HeadingProps) {
  return (
    <h2 id={id} className="lv2-chapter-title max-w-[960px]">
      <span className="block text-foreground">{titleLead}</span>
      <span className="block text-balance text-[var(--lv2-muted)]">{titleMuted}</span>
    </h2>
  )
}

export function EditorialHeading(props: HeadingProps) {
  return (
    <RackFocusReveal>
      <EditorialTitle {...props} />
    </RackFocusReveal>
  )
}
