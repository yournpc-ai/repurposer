"use client"

import { useMemo, type CSSProperties } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { Button, type ButtonProps } from "@/components/ui/button-clean"
import { DropdownMenu, type DropdownMenuItem } from "@/components/ui/dropdown-menu-clean"
import { ChevronDown, Copy, FileText } from "@/components/ui/icons"
import {
  AGENT_TARGETS,
  buildAgentPrompt,
  createAgentPromptContext,
  launchAgentTarget,
  type AgentClientId,
  type AgentTarget,
} from "@/lib/agentHandoff"
import { cn } from "@/lib/utils"

import {
  AgentIconChip,
  AgentTriggerIcon,
  renderAgentBrandMark,
} from "./AgentBrandIcons"

export interface OpenInAgentMenuProps {
  /** Active project ID; when set, embeds project context in the handoff prompt. */
  projectId?: string | null
  /** Optional subset/order of agent clients to show. Defaults to all AGENT_TARGETS. */
  targets?: readonly AgentClientId[]
  /** Optional callback for the footer "API keys & docs" item. */
  onOpenDocs?: () => void
  /** Override the trigger label (defaults to i18n `apiKeys.openInAgent`). */
  label?: string
  align?: "start" | "end"
  size?: ButtonProps["size"]
  variant?: ButtonProps["variant"]
  className?: string
  /** Optional override for the API origin (useful in tests/previews). */
  origin?: string
}

const PILL_STYLE = {
  "--aui-radius": "999px",
  "--px": "12px",
  "--icon": "14px",
} as CSSProperties

async function copyPromptToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

/**
 * Reusable "Open in Agent ⌄" dropdown menu.
 * Launches web agents via `?q=` query params and desktop agents via custom URI
 * schemes (Codex, Claude Code, Cursor), with clipboard copy & docs fallback.
 */
export function OpenInAgentMenu({
  projectId,
  targets,
  onOpenDocs,
  label,
  align = "end",
  size = "md",
  variant = "secondary",
  className,
  origin,
}: OpenInAgentMenuProps) {
  const { t } = useTranslation()

  const resolvedTargets = useMemo<readonly AgentTarget[]>(() => {
    if (!targets?.length) return AGENT_TARGETS
    const byId = new Map(AGENT_TARGETS.map((item) => [item.id, item]))
    return targets
      .map((id) => byId.get(id))
      .filter((item): item is AgentTarget => Boolean(item))
  }, [targets])

  const triggerLabel = label ?? t("apiKeys.openInAgent")

  const items = useMemo<DropdownMenuItem[]>(() => {
    const getCtx = () => createAgentPromptContext(projectId, origin)

    const agentItems: DropdownMenuItem[] = resolvedTargets.map((target) => ({
      label: target.label,
      logo: <AgentIconChip>{renderAgentBrandMark(target.id)}</AgentIconChip>,
      onSelect: () => {
        const result = launchAgentTarget(target, getCtx())
        if (result.mode === "clipboard") {
          void copyPromptToClipboard(result.prompt).then((ok) => {
            if (ok) {
              toast.success(
                t("apiKeys.copiedForAgent", { agent: target.label }),
              )
            }
          })
        }
      },
    }))

    const utilityItems: DropdownMenuItem[] = [
      {
        label: projectId
          ? t("apiKeys.copyProjectPrompt")
          : t("apiKeys.copyPrompt"),
        divider: true,
        logo: (
          <AgentIconChip>
            <Copy size={11} strokeWidth={2} />
          </AgentIconChip>
        ),
        onSelect: () => {
          const prompt = buildAgentPrompt(getCtx())
          void copyPromptToClipboard(prompt).then((ok) => {
            if (ok) toast.success(t("apiKeys.promptCopied"))
          })
        },
      },
    ]

    if (onOpenDocs) {
      utilityItems.push({
        label: t("apiKeys.setupAndKeys"),
        logo: (
          <AgentIconChip>
            <FileText size={11} strokeWidth={2} />
          </AgentIconChip>
        ),
        onSelect: onOpenDocs,
      })
    }

    return [...agentItems, ...utilityItems]
  }, [onOpenDocs, origin, projectId, resolvedTargets, t])

  return (
    <DropdownMenu
      align={align}
      width={216}
      aria-label={triggerLabel}
      items={items}
      className={className}
      trigger={({ open, triggerProps }) => (
        <Button
          {...triggerProps}
          variant={variant}
          size={size}
          style={PILL_STYLE}
          className={cn(open && "ring-1 ring-foreground/15")}
          icon={<AgentTriggerIcon />}
          iconRight={
            <ChevronDown
              size={13}
              strokeWidth={2}
              className={cn(
                "opacity-70 transition-transform duration-150",
                open && "rotate-180 opacity-100",
              )}
            />
          }
        >
          {triggerLabel}
        </Button>
      )}
    />
  )
}
