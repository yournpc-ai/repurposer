interface SectionHeadingProps {
  id: string
  title: string
  subtitle: string
}

export function SectionHeading({ id, title, subtitle }: SectionHeadingProps) {
  return (
    <div className="max-w-[680px]">
      <h2
        id={id}
        className="font-display text-[26px] leading-[1.2] font-normal tracking-[-0.03em] text-foreground md:text-[32px]"
      >
        {title}
      </h2>
      <p className="mt-2 text-[15px] leading-[1.45] text-balance text-[var(--lv2-muted)]">{subtitle}</p>
    </div>
  )
}
