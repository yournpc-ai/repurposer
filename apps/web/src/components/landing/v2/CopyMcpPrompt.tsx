import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"

import { Check, Copy } from "@/components/ui/icons"
import { ROOKIE_ORIGIN } from "@/lib/publicSite"
import { cn } from "@/lib/utils"
import { useLandingV2Copy } from "./copy"

export function CopyMcpPrompt({ className }: { className: string }) {
  const { t } = useTranslation()
  const { copy: { nav } } = useLandingV2Copy()
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 2200)
    return () => window.clearTimeout(timer)
  }, [copied])

  async function copyPrompt() {
    const prompt = t("apiKeys.installPrompt", {
      skillUrl: `${ROOKIE_ORIGIN}/api/v1/agent/skill.md`,
      mcpUrl: `${ROOKIE_ORIGIN}/api/v1/mcp`,
    })
    try {
      await navigator.clipboard.writeText(prompt)
      setCopied(true)
    } catch {
      setCopied(false)
      window.prompt(nav.manualCopy, prompt)
    }
  }

  return (
    <button
      type="button"
      className={cn("inline-flex items-center gap-1.5 whitespace-nowrap text-foreground/80 transition-colors hover:bg-accent hover:text-foreground", className)}
      onClick={copyPrompt}
      aria-live="polite"
    >
      {copied ? <Check aria-hidden className="size-3.5" /> : <Copy aria-hidden className="size-3.5" />}
      <span className="grid">
        <span className={cn("col-start-1 row-start-1", copied && "invisible")}>{nav.copyPrompt}</span>
        {copied && <span className="col-start-1 row-start-1">{t("apiKeys.copied")}</span>}
      </span>
    </button>
  )
}
