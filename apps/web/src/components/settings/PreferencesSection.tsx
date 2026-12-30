import { useTranslation } from "react-i18next"
import { REPLAY_DESKTOP_ONBOARDING_EVENT } from "@/components/DesktopOnboarding"
import { AppearanceChoice, LanguageChoice } from "./PreferenceChoices"
import { AssistantSection } from "./AssistantSection"
import { useAccountSettings } from "./account-settings-context"
import { Button } from "@/components/ui/button-clean"
import { AssistantPreferencesSkeleton } from "./SettingsSkeletons"
import { useDesktopShell } from "@/lib/desktop"

export function PreferencesSection() {
  const { t } = useTranslation()
  const { isDesktop } = useDesktopShell()
  const { data, failed, reload } = useAccountSettings()
  return (
    <>
      <section aria-label={t("settings.appearanceGroup")} className="settings-card">
        <div className="settings-row">
          <div>
            <b>{t("common.language")}</b>
            <small>{t("settings.languageHint")}</small>
          </div>
          <LanguageChoice />
        </div>
        <div className="settings-row">
          <div>
            <b>{t("common.theme")}</b>
            <small>{t("settings.themeHint")}</small>
          </div>
          <AppearanceChoice />
        </div>
        {isDesktop ? (
          <div className="settings-row">
            <div>
              <b>{t("desktopOnboarding.replayTitle")}</b>
              <small>{t("desktopOnboarding.replayHint")}</small>
            </div>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => window.dispatchEvent(new Event(REPLAY_DESKTOP_ONBOARDING_EVENT))}
            >
              {t("desktopOnboarding.replayAction")}
            </Button>
          </div>
        ) : null}
      </section>
      {data ? (
        <AssistantSection />
      ) : failed ? (
        <section className="settings-group">
          <Button size="sm" variant="secondary" onClick={reload}>
            {t("credits.retry")}
          </Button>
        </section>
      ) : (
        <AssistantPreferencesSkeleton label={t("common.loading")} />
      )}
    </>
  )
}
