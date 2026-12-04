import { useId, type ReactNode } from "react"

/** Controlled affectUI Clean ToolCallGroup. The server supplies the group summary. */
export function ToolCallGroup({
  open,
  label,
  expandable = true,
  onOpenChange,
  children,
}: {
  open: boolean
  label?: string
  expandable?: boolean
  onOpenChange: (open: boolean) => void
  children: ReactNode
}) {
  const id = useId()
  if (!expandable) {
    return (
      <section data-slot="work-fold" className="ui-tclc-group" data-collapsed="true">
        {label && (
          <div className="ui-tclc__head">
            <span className="ui-tclc__title">{label}</span>
          </div>
        )}
      </section>
    )
  }
  return (
    <section data-slot="work-fold" className="ui-tclc-group" data-open={open || undefined} data-collapsed={!open}>
      {label && (
        <button
          type="button"
          className="ui-tclc__head"
          aria-controls={id}
          aria-expanded={open}
          onClick={() => onOpenChange(!open)}
        >
          <span className="ui-tclc__title">{label}</span>
          <span className="ui-tclc__chevron" aria-hidden="true">
            <svg viewBox="0 0 16 16">
              <path d="M4.5 6.25 8 9.75l3.5-3.5" />
            </svg>
          </span>
        </button>
      )}
      <div id={id} className="ui-tclc__body" inert={!open} aria-hidden={!open}>
        <div className="ui-tclc__clip">{children}</div>
      </div>
    </section>
  )
}
