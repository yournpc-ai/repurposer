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
        className="lv2-chapter-title text-foreground"
      >
        {title}
      </h2>
      <p className="mt-2 lv2-chapter-description text-balance">{subtitle}</p>
    </div>
  )
}
