import { useTranslation } from "react-i18next"
import { useEffect, useState } from "react"

import { Check, Copy } from "@/components/ui/icons"
import { publicApiOrigin, rookieMcpConfig } from "@/lib/mcpConfig"
import { useLandingV2Copy } from "./copy"
import { EditorialHeading } from "./EditorialHeading"
import { RackFocusReveal } from "./scroll-motion"

export function RemoteMcpSection() {
  const { copy: { mcp } } = useLandingV2Copy()
  const [status, setStatus] = useState<"copy" | "copied" | "manual">("copy")
  const { t } = useTranslation()
  const [mode, setMode] = useState<"install" | "config">("install")
  const origin = publicApiOrigin()
  const config = mode === "install"
    ? t("apiKeys.installPrompt", { skillUrl: origin + "/api/v1/agent/skill.md", mcpUrl: origin + "/api/v1/mcp" })
    : rookieMcpConfig(origin)

  useEffect(() => {
    if (status !== "copied") return
    const timer = window.setTimeout(() => setStatus("copy"), 2200)
    return () => window.clearTimeout(timer)
  }, [status])

  async function copyConfig() {
    try {
      await navigator.clipboard.writeText(config)
      setStatus("copied")
    } catch {
      setStatus("manual")
    }
  }

  return (
    <section id="mcp" aria-labelledby="lv2-mcp-title" className="lv2-container scroll-mt-20 py-14 lg:py-[90px]">
      <div className="lv2-inner grid items-center gap-8 lg:grid-cols-2 lg:gap-14">
        <div>
          <EditorialHeading id="lv2-mcp-title" titleLead={mcp.titleLead} titleMuted={mcp.titleMuted} />
          <p className="mt-5 max-w-[52ch] text-[16px] leading-relaxed text-[var(--lv2-muted)]">
            {mcp.description}
          </p>
          <a href={`${origin}/api/v1/agent/skill.md`} className="mt-3 inline-block text-sm underline underline-offset-4">
            {mcp.skill}
          </a>
        </div>
        <RackFocusReveal className="min-w-0">
          <div className="overflow-hidden rounded-2xl border border-[var(--lv2-card-border)] bg-[var(--lv2-card-bg)]">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--lv2-card-border)] bg-[var(--lv2-wash)] px-4 py-2 text-xs">
              <div className="flex gap-3">
                {(["install", "config"] as const).map((item) => (
                  <button key={item} type="button" aria-pressed={mode === item}
                    className={mode === item ? "font-semibold" : "text-muted-foreground"}
                    onClick={() => { setMode(item); setStatus("copy") }}>
                    {item === "install" ? "Codex" : "mcp.json"}
                  </button>
                ))}
              </div>
              <button type="button" onClick={copyConfig} className="inline-flex items-center gap-2 rounded-lg px-2 py-2 font-medium hover:bg-foreground/5" aria-live="polite">
                {status === "copied" ? <Check className="size-4" /> : <Copy className="size-4" />}
                {mode === "install" && status === "copy" ? t("apiKeys.copyInstall") : mcp[status]}
              </button>
            </div>
            <pre className="select-all p-4 font-mono text-[11px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] sm:p-6 sm:text-[13px]"><code>{config}</code></pre>
          </div>
        </RackFocusReveal>
      </div>
    </section>
  )
}
