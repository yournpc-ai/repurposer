import { useEffect, useState } from "react"
import { createFileRoute } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"

import { LogoMark } from "@/components/LogoMark"
import { Button } from "@/components/ui/button-clean"
import { ExternalLink } from "@/components/ui/icons"
import { desktopCallbackUrl } from "@/lib/desktop"

// Browser-side end of Rookie Desktop sign-in. The API redirects here after OAuth with a
// short-lived, PKCE-bound code; this page hands it to the desktop app's rookie:// handler.
export const Route = createFileRoute("/desktop/auth-complete")({
  component: DesktopAuthComplete,
  head: () => ({ meta: [{ title: "Rookie" }, { name: "robots", content: "noindex" }] }),
})

function DesktopAuthComplete() {
  const { t } = useTranslation()
  const [target, setTarget] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const url = desktopCallbackUrl(window.location.search)
    setFailed(new URLSearchParams(window.location.search).has("error"))
    setTarget(url)
    // Keep the one-time code out of the address bar and history.
    window.history.replaceState({}, "", window.location.pathname)
    window.location.href = url
  }, [])

  return (
    <main className="grid min-h-dvh place-items-center bg-background px-6 text-foreground">
      <div className="flex max-w-sm flex-col items-center text-center">
        <LogoMark className="h-10 w-10" />
        <h1 className="mt-6 text-xl font-semibold tracking-tight">
          {t(failed ? "desktopAuth.failedTitle" : "desktopAuth.title")}
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          {t(failed ? "desktopAuth.failedBody" : "desktopAuth.body")}
        </p>
        <Button
          className="mt-6"
          size="lg"
          icon={<ExternalLink className="size-4" />}
          disabled={!target}
          onClick={() => {
            if (target) window.location.href = target
          }}
        >
          {t("desktopAuth.open")}
        </Button>
        <p className="mt-4 text-xs text-muted-foreground">{t("desktopAuth.closeHint")}</p>
      </div>
    </main>
  )
}
