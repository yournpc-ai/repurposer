import { useRef, useLayoutEffect } from "react"
import { useTranslation } from "react-i18next"
import {
  ComputerIcon,
  CreditCardIcon,
  Key01Icon,
  Notification01Icon,
  Share01Icon,
  Shield01Icon,
  SlidersHorizontalIcon,
  UserIcon,
} from "@hugeicons/core-free-icons"
import { AppShell } from "@/components/ui/app-shell"
import { Avatar } from "@/components/ui/avatar-clean"
import { Button } from "@/components/ui/button-clean"
import { useAuth } from "@/lib/auth-context"
import { useDesktopShell } from "@/lib/desktop"
import { cn } from "@/lib/utils"
import { useAccountSettings } from "./account-settings-context"
import { ProfileSection } from "./ProfileSection"
import { PreferencesSection } from "./PreferencesSection"
import { NotificationsSection, SessionsSection } from "./AccountActivity"
import { ChannelsSection } from "./ChannelsSection"
import { CreditsSection } from "./CreditsSection"
import { ApiKeysSection } from "./ApiKeysSection"
import { LocalModelsSection } from "./LocalModelsSection"
import { NotificationsSkeleton } from "./SettingsSkeletons"
import type { SettingsSectionId } from "./settings-dialog-context"

const sections = {
  profile: {
    title: "settings.profile",
    subtitle: "settings.profileDescription",
    icon: UserIcon,
    body: ProfileSection,
  },
  personal: {
    title: "common.preferences",
    subtitle: "settings.preferencesDescription",
    icon: SlidersHorizontalIcon,
    body: PreferencesSection,
  },
  notifications: {
    title: "settings.notifications",
    subtitle: "settings.notificationDescription",
    icon: Notification01Icon,
    body: NotificationsSection,
  },
  security: {
    title: "settings.security",
    subtitle: "settings.securityDescription",
    icon: Shield01Icon,
    body: SessionsSection,
  },
  channels: {
    title: "channels.title",
    subtitle: "channels.subtitle",
    icon: Share01Icon,
    body: ChannelsSection,
  },
  localModels: {
    title: "localModels.title",
    subtitle: "localModels.subtitle",
    icon: ComputerIcon,
    body: LocalModelsSection,
  },
  credits: {
    title: "credits.title",
    subtitle: "credits.subtitle",
    icon: CreditCardIcon,
    body: CreditsSection,
  },
  apiKeys: {
    title: "settings.apiKeys",
    subtitle: "settings.apiKeysDescription",
    icon: Key01Icon,
    body: ApiKeysSection,
  },
} as const

export default function SettingsScreen({
  section,
  onSectionChange,
}: {
  section: SettingsSectionId
  onSectionChange: (section: SettingsSectionId) => void
}) {
  const { t } = useTranslation()
  const { isDesktop } = useDesktopShell()
  const { user } = useAuth()
  const { data, failed, reload } = useAccountSettings()
  const page = useRef<HTMLDivElement>(null)
  const resolvedSection: SettingsSectionId = !isDesktop && section === "localModels" ? "personal" : section
  const active = sections[resolvedSection]
  const Body = active.body
  const visibleGroups = [
    {
      title: "settings.personalGroup",
      ids: (isDesktop
        ? ["personal", "notifications", "security"]
        : ["profile", "personal", "notifications", "security"]) as readonly SettingsSectionId[],
    },
    {
      title: "settings.studioGroup",
      ids: (isDesktop
        ? ["localModels", "channels", "credits", "apiKeys"]
        : ["channels", "credits", "apiKeys"]) as readonly SettingsSectionId[],
    },
  ]
  const navGroups = visibleGroups.map((group) => ({
    label: t(group.title),
    items: group.ids.map((id) => ({ id, label: t(sections[id].title), icon: sections[id].icon })),
  }))
  const userName = user?.name || user?.email || t("common.guest")
  const desktopUserFooter = isDesktop ? (
    <button
      type="button"
      onClick={() => onSectionChange("profile")}
      aria-current={resolvedSection === "profile" ? "page" : undefined}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-xl border px-2.5 py-2 text-left transition-colors",
        resolvedSection === "profile"
          ? "border-foreground/20 bg-foreground/[0.06] text-foreground"
          : "border-transparent text-foreground/85 hover:bg-foreground/[0.04]",
      )}
    >
      <Avatar name={userName} size={32} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] leading-tight font-medium text-foreground">
          {userName}
        </span>
        {user?.email ? (
          <span className="mt-0.5 block truncate text-[11px] leading-tight text-muted-foreground">
            {user.email}
          </span>
        ) : null}
      </span>
    </button>
  ) : undefined
  useLayoutEffect(() => {
    page.current?.closest("main")?.scrollTo({ top: 0 })
  }, [section])
  return (
    <AppShell
      nav={[]}
      groups={navGroups}
      layout="flat"
      className="settings-shell"
      projects={[]}
      setup={[]}
      dialogSidebarTitle={t("settings.title")}
      sidebarFooter={desktopUserFooter}
      active={t(active.title)}
      sidebarWidth={{ default: 220, min: 180, max: 300 }}
      labels={{
        empty: t("settings.searchEmpty"),
        navigateHint: t("settings.navigateHint"),
        openHint: t("settings.openHint"),
        search: t("settings.searchSections"),
        navigate: t("settings.title"),
        open: t("a11y.openSidebar"),
        close: t("a11y.closeSidebar"),
        collapse: t("a11y.toggleSidebar"),
        expand: t("a11y.openSidebar"),
        resize: t("settings.resizeSidebar"),
      }}
      onNavigate={(label) => {
        const item = navGroups.flatMap((group) => group.items).find((item) => item.label === label)
        if (item) onSectionChange(item.id)
      }}
    >
      <div ref={page} className="ui-au-shell-page settings-page" key={section}>
        <header className="settings-intro">
          <h3 className="ui-au-shell-page-title">{t(active.title)}</h3>
          <p className="ui-au-shell-page-sub">{t(active.subtitle)}</p>
        </header>
        {section === "notifications" && !data ? (
          failed ? (
            <Button size="sm" variant="secondary" onClick={reload}>
              {t("credits.retry")}
            </Button>
          ) : (
            <NotificationsSkeleton label={t("common.loading")} />
          )
        ) : (
          <Body />
        )}
      </div>
    </AppShell>
  )
}
