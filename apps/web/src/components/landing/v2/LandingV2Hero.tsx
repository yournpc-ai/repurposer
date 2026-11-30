import { useNavigate } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button-clean"
import { useAuth } from "@/lib/auth-context"
import { LANDING_CONTAINER } from "../layout"

const HERO_SUBTITLE = {
  zh: "一起挑镜头、定节奏，再用电影调色、分层画面和声音完成精剪。",
  en: "Choose the shots and pace together. Refine the cut with film color, layered visuals and studio sound.",
} as const

export function LandingV2Hero() {
  const { t, i18n } = useTranslation()
  const { isAuthenticated, setLoginOpen } = useAuth()
  const navigate = useNavigate()
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? "en")
    .toLowerCase()
    .startsWith("zh")

  return (
    <section className="pt-10 pb-12 text-center sm:pt-14 sm:pb-16 lg:pt-10 lg:pb-12">
      <div className={LANDING_CONTAINER}>
        <p className="text-sm text-muted-foreground sm:text-base">
          {t("landing.heroEyebrow")}
        </p>
        <h1 className="mx-auto mt-6 max-w-6xl font-hero text-[clamp(40px,6.3vw,72px)] leading-[1.06] font-normal tracking-tight text-balance">
          {t("landing.heroTitle")}
        </h1>
        <p className="mx-auto mt-6 mb-10 max-w-xl text-base leading-7 text-balance whitespace-pre-line text-muted-foreground sm:mt-7 sm:mb-12 sm:text-lg">
          {isZh ? HERO_SUBTITLE.zh : HERO_SUBTITLE.en}
        </p>
        <Button
          size="lg"
          className="landing-cta"
          onClick={() => {
            if (isAuthenticated) void navigate({ to: "/home" })
            else setLoginOpen(true)
          }}
        >
          {t("landing.heroCta")}
        </Button>
      </div>
    </section>
  )
}
