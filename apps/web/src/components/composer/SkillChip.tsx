"use client"

import { useTranslation } from "react-i18next"

import { skillDisplayName, type SkillOption } from "@/lib/skills"
import { cn } from "@/lib/utils"

/** Shared by the React history chip and MentionEditor's DOM-owned inline chip. */
export const SKILL_CHIP_CLASS_NAME =
  "mx-0.5 inline-flex max-w-full items-center gap-1 rounded-md bg-success-subtle px-1.5 py-0.5 text-success"

export function skillChipLabel(
  option: SkillOption,
  externalLabel: string,
  displayName?: string,
): string {
  const name = displayName || option.name || externalLabel
  const version = option.version_number != null ? ` v${option.version_number}` : ""
  return `${name}${version}`
}

/** Localized label for a version bound by a Home card. */
export function SkillChip({
  option,
  className,
}: {
  option: SkillOption
  className?: string
}) {
  const { t } = useTranslation()
  return (
    <span className={cn(SKILL_CHIP_CLASS_NAME, "text-xs", className)}>
      <span className="max-w-56 truncate">
        {skillChipLabel(
          option,
          t("skills.external"),
          skillDisplayName(option, t),
        )}
      </span>
    </span>
  )
}
