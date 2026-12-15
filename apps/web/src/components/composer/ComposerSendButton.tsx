"use client"

import { ArrowUp, Square } from "@/components/ui/icons"
import { IconButton, type IconButtonProps } from "@/components/ui/icon-button-clean"
import { Spinner } from "@/components/ui/spinner-clean"
import { Tooltip } from "@/components/ui/tooltip-clean"
import { cn } from "@/lib/utils"

type ComposerSendButtonProps = Omit<IconButtonProps, "icon"> & {
  generating?: boolean
  stop?: boolean
}

export function ComposerSendButton({
  generating,
  stop,
  label,
  title,
  className,
  ...props
}: ComposerSendButtonProps) {
  const icon = stop ? (
    <Square fill="currentColor" strokeWidth={0} className="size-3" />
  ) : generating ? (
    <Spinner />
  ) : (
    <ArrowUp className="size-4" />
  )
  return (
    <Tooltip className="composer-tip" content={title || label} side="top">
      <IconButton
        variant="primary"
        icon={icon}
        label={label}
        title=""
        data-stop={stop ? "" : undefined}
        className={cn("composer-control", className)}
        {...props}
      />
    </Tooltip>
  )
}
