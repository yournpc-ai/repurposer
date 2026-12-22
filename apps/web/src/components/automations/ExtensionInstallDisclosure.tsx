import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { Button } from "@/components/ui/button-clean"
import { Check, Copy, FolderOpen } from "@/components/ui/icons"
import { desktopBridge } from "@/lib/desktop"
import { cn } from "@/lib/utils"

interface ExtensionInstallDisclosureProps {
  open: boolean
  extensionPath?: string
  connected?: boolean
  onAutoCollapse?: () => void
  className?: string
}

/**
 * Clean inline expandable 3-step guide for connecting the Rookie Chrome Companion extension.
 * Lives directly inside Rookie Desktop (no redundant browser tabs); highlights the unpacked
 * extension folder in Finder for direct drag-and-drop onto chrome://extensions, or opens
 * the Chrome Web Store directly once ROOKIE_CHROME_EXTENSION_STORE_URL is configured.
 */
export function ExtensionInstallDisclosure({
  open,
  extensionPath,
  connected = false,
  onAutoCollapse,
  className,
}: ExtensionInstallDisclosureProps) {
  const { t } = useTranslation()
  const bridge = desktopBridge()
  const [copiedUrl, setCopiedUrl] = useState(false)
  const prevConnectedRef = useRef(connected)

  useEffect(() => {
    const justConnected = !prevConnectedRef.current && connected
    prevConnectedRef.current = connected
    if (justConnected && open) {
      onAutoCollapse?.()
    }
  }, [connected, onAutoCollapse, open])

  const handleCopyExtensionsUrl = async () => {
    try {
      await navigator.clipboard.writeText("chrome://extensions")
      setCopiedUrl(true)
      toast.success(t("automations.browser.extUrlCopied"))
      window.setTimeout(() => setCopiedUrl(false), 1800)
    } catch {
      toast.error(t("common.requestFailed"))
    }
  }

  const handleRevealFolder = async () => {
    if (!bridge?.browser?.installExtension) return
    try {
      const res = await bridge.browser.installExtension()
      toast.success(
        res.mode === "store"
          ? t("automations.browser.extStoreOpened")
          : t("automations.browser.extFolderRevealed"),
      )
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    }
  }

  return (
    <div
      className={cn(
        "grid transition-[grid-template-rows,opacity] duration-300 ease-out",
        open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        className,
      )}
      aria-hidden={!open}
    >
      <div className="min-h-0 overflow-hidden">
        <div className="flex flex-col gap-2.5 rounded-lg border border-subtle bg-muted/35 p-3">
          <div className="flex items-start gap-2.5">
            <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-foreground text-[11px] font-semibold text-background">
              1
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-medium text-foreground">
                  {t("automations.browser.step1Title")}
                </p>
                <div className="flex items-center gap-1.5">
                  <code className="rounded bg-background/80 px-2 py-0.5 font-mono text-[11px] text-foreground/90">
                    chrome://extensions
                  </code>
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={copiedUrl ? <Check className="size-3" /> : <Copy className="size-3" />}
                    onClick={() => void handleCopyExtensionsUrl()}
                  >
                    {copiedUrl
                      ? t("automations.browser.copiedShort")
                      : t("automations.browser.copyUrl")}
                  </Button>
                </div>
              </div>
              <p className="mt-0.5 text-[11.5px] leading-relaxed text-muted-foreground">
                {t("automations.browser.step1Desc")}
              </p>
            </div>
          </div>

          <div className="flex items-start gap-2.5">
            <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-foreground text-[11px] font-semibold text-background">
              2
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-foreground">
                {t("automations.browser.step2Title")}
              </p>
              <p className="mt-0.5 text-[11.5px] leading-relaxed text-muted-foreground">
                {t("automations.browser.step2Desc")}
              </p>
            </div>
          </div>

          <div className="flex items-start gap-2.5">
            <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-foreground text-[11px] font-semibold text-background">
              3
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-medium text-foreground">
                  {t("automations.browser.step3Title")}
                </p>
                {bridge?.browser?.installExtension ? (
                  <Button
                    variant="primary"
                    size="sm"
                    icon={<FolderOpen className="size-3.5" />}
                    onClick={() => void handleRevealFolder()}
                  >
                    {t("automations.browser.revealInFinder")}
                  </Button>
                ) : null}
              </div>
              <p className="mt-0.5 text-[11.5px] leading-relaxed text-muted-foreground">
                {t("automations.browser.step3Desc")}
              </p>
              {extensionPath ? (
                <code className="mt-1.5 block truncate rounded bg-background/80 px-2 py-1 font-mono text-[11px] text-muted-foreground">
                  {extensionPath}
                </code>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
