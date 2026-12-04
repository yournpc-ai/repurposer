import { useId, type ReactNode } from "react"
import { Button } from "./button-clean"
import { ChevronRight } from "./icons"

/** Controlled affectUI Clean ToolCallGroup. The server supplies the group summary. */
export function ToolCallGroup({
  open,
  label,
  onOpenChange,
  children,
}: {
  open: boolean
  label?: string
  onOpenChange: (open: boolean) => void
  children: ReactNode
}) {
  const id = useId()
  return (
    <section data-slot="work-fold" className="ui-tclc-group" data-open={open || undefined} data-collapsed={!open}>
      {label && (
        <Button
          variant="ghost"
          size="sm"
          iconRight={<ChevronRight className={open ? "size-3 rotate-90" : "size-3"} />}
          aria-controls={id}
          aria-expanded={open}
          onClick={() => onOpenChange(!open)}
        >
          {label}
        </Button>
      )}
      <div id={id} className="ui-tclc__body" inert={!open} aria-hidden={!open}>
        <div className="ui-tclc__clip">{children}</div>
      </div>
    </section>
  )
}
