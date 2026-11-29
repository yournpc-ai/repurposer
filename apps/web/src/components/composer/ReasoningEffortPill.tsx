"use client"

import { useTranslation } from "react-i18next"

import { DropdownMenu, type DropdownMenuItem } from "@/components/ui/dropdown-menu-clean"
import { ChevronDown, Sparkles } from "@/components/ui/icons"
import {
  REASONING_EFFORT_OPTIONS,
  type ReasoningEffort,
} from "@/lib/reasoningEffort"
import { cn } from "@/lib/utils"

interface ReasoningEffortPillProps {
  value: ReasoningEffort
  onChange: (next: ReasoningEffort) => void
  disabled?: boolean
  side?: "top" | "bottom"
  className?: string
  "data-tour"?: string
}

export function ReasoningEffortPill({
  value,
  onChange,
  disabled = false,
  side = "top",
  className,
  "data-tour": dataTour,
}: ReasoningEffortPillProps) {
  const { t } = useTranslation()

  const items: DropdownMenuItem[] = REASONING_EFFORT_OPTIONS.map((level) => ({
    label: t(`composer.reasoningEffort.options.${level}.label`),
    description: t(`composer.reasoningEffort.options.${level}.description`),
    type: "radio",
    checked: value === level,
    onSelect: () => onChange(level),
  }))

  return (
    <span
      className={cn("inline-flex", className)}
      onClick={(e) => e.stopPropagation()}
    >
      <DropdownMenu
        side={side}
        align="start"
        width={248}
        title={t("composer.reasoningEffort.title")}
        items={items}
        trigger={({ open, triggerProps }) => (
          <button
            type="button"
            disabled={disabled}
            data-tour={dataTour}
            {...triggerProps}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-full border border-transparent px-2.5 text-xs font-medium text-muted-foreground transition-colors",
              "hover:bg-muted/80 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring",
              open && "bg-muted text-foreground",
              disabled && "pointer-events-none opacity-50",
            )}
          >
            <Sparkles className="size-3.5 shrink-0" />
            <span className="truncate">
              {t(`composer.reasoningEffort.options.${value}.short`)}
            </span>
            <ChevronDown
              className={cn(
                "size-3 shrink-0 opacity-70 transition-transform duration-150",
                open && "rotate-180",
              )}
            />
          </button>
        )}
      />
    </span>
  )
}
