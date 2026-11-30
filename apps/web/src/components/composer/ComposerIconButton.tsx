"use client"

import type { AppIcon } from "@/components/ui/icons"
import { IconButton, type IconButtonProps } from "@/components/ui/icon-button-clean"
import { cn } from "@/lib/utils"

export function ComposerIconButton({
  icon: Icon,
  variant = "ghost",
  className,
  ...props
}: Omit<IconButtonProps, "icon"> & { icon: AppIcon }) {
  return (
    <IconButton
      variant={variant}
      {...props}
      className={cn("composer-control", className)}
      icon={<Icon className="size-4" />}
    />
  )
}
