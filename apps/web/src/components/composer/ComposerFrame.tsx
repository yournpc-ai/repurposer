import { Card, type CardProps } from "@/components/ui/card-clean"
import { cn } from "@/lib/utils"

/** Shared surface for the project thread and the public Studio walkthrough. */
export function ComposerFrame({ className, ...props }: CardProps) {
  return (
    <Card
      data-slot="chat-composer"
      className={cn("relative w-full rounded-[22px] border border-subtle bg-card", className)}
      style={{
        ["--ui-crdc-radius" as string]: "22px",
        ["--ui-crdc-shadow" as string]: "none",
        ["--ui-crdc-pad" as string]: "14px 16px 12px",
      }}
      {...props}
    />
  )
}
