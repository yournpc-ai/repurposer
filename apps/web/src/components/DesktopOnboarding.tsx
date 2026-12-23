"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { toast } from "sonner"
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ExternalLink,
  Lock,
  LogIn,
  Monitor,
  Moon,
  RefreshCw,
  Sun,
} from "@/components/ui/icons"

import { LogoMark } from "@/components/LogoMark"
import { ModelBrandIcon } from "@/components/composer/ModelBrandIcons"
import { useAccountSettings } from "@/components/settings/account-settings-context"
import { Button } from "@/components/ui/button-clean"
import { useAuth } from "@/lib/auth-context"
import { useComposerModels } from "@/lib/composerModels"
import {
  desktopBridge,
  useDesktopShell,
  type DesktopCliProviderView,
  type DesktopEnabledLocalModel,
} from "@/lib/desktop"
import type { Locale } from "@/lib/i18n"
import { useTheme, type Theme } from "@/lib/theme/ThemeProvider"
import { cn } from "@/lib/utils"

const ONBOARDING_STORAGE_PREFIX = "rookie-desktop-onboarding-v1:"
export const REPLAY_DESKTOP_ONBOARDING_EVENT = "rookie:replay-desktop-onboarding"

type StepId = "appearance" | "agents" | "model" | "reveal"

function readOnboardingDone(storageKey: string | null): boolean {
  if (!storageKey || typeof window === "undefined") return true
  try {
    return window.localStorage.getItem(storageKey) === "done"
  } catch {
    return true
  }
}

function ThemePreviewThumb({ mode }: { mode: Theme }) {
  if (mode === "system") {
    return (
      <div className="relative flex h-16 w-full overflow-hidden rounded-lg border border-border/70">
        <div className="flex w-1/2 flex-col bg-[#f5f5f7] p-1.5">
          <div className="flex gap-1">
            <span className="size-1.5 rounded-full bg-black/20" />
            <span className="size-1.5 rounded-full bg-black/20" />
            <span className="size-1.5 rounded-full bg-black/20" />
          </div>
          <div className="mt-1.5 flex flex-1 gap-1">
            <div className="w-4 rounded bg-black/[0.07]" />
            <div className="flex-1 rounded bg-white shadow-[0_0_0_0.5px_rgba(0,0,0,0.08)]" />
          </div>
        </div>
        <div className="flex w-1/2 flex-col bg-[#0c0c0e] p-1.5">
          <div className="flex gap-1 opacity-0">
            <span className="size-1.5" />
          </div>
          <div className="mt-1.5 flex flex-1 gap-1">
            <div className="flex-1 rounded bg-[#16161a] shadow-[0_0_0_0.5px_rgba(255,255,255,0.08)]" />
          </div>
        </div>
      </div>
    )
  }
  const dark = mode === "dark"
  return (
    <div
      className={cn(
        "flex h-16 w-full flex-col rounded-lg border p-1.5",
        dark ? "border-white/10 bg-[#0c0c0e]" : "border-black/10 bg-[#f5f5f7]",
      )}
    >
      <div className="flex gap-1">
        <span className={cn("size-1.5 rounded-full", dark ? "bg-white/25" : "bg-black/20")} />
        <span className={cn("size-1.5 rounded-full", dark ? "bg-white/25" : "bg-black/20")} />
        <span className={cn("size-1.5 rounded-full", dark ? "bg-white/25" : "bg-black/20")} />
      </div>
      <div className="mt-1.5 flex flex-1 gap-1.5">
        <div className={cn("w-6 rounded", dark ? "bg-white/[0.06]" : "bg-black/[0.06]")} />
        <div
          className={cn(
            "flex-1 rounded",
            dark
              ? "bg-[#151518] shadow-[0_0_0_0.5px_rgba(255,255,255,0.08)]"
              : "bg-white shadow-[0_0_0_0.5px_rgba(0,0,0,0.08)]",
          )}
        />
      </div>
    </div>
  )
}

export function DesktopOnboarding() {
  const { t, i18n } = useTranslation()
  const { isDesktop } = useDesktopShell()
  const { isAuthenticated, user } = useAuth()
  const { theme } = useTheme()
  const { busy: prefBusy, save: savePref } = useAccountSettings()
  const selection = useComposerModels()
  const reduceMotion = useReducedMotion()

  const [replaying, setReplaying] = useState(false)
  const [dismissedForKey, setDismissedForKey] = useState<string | null>(null)
  const [step, setStep] = useState<StepId>("appearance")
  const [revealingOut, setRevealingOut] = useState(false)
  const timersRef = useRef<number[]>([])

  // Clear pending reveal timers on unmount.
  useEffect(() => {
    return () => {
      for (const id of timersRef.current) window.clearTimeout(id)
      timersRef.current = []
    }
  }, [])

  // Step 2: authorized local agent detection state
  const [scanned, setScanned] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [cliProviders, setCliProviders] = useState<DesktopCliProviderView[]>([])
  const [testingCli, setTestingCli] = useState<string | null>(null)
  const [localModels, setLocalModels] = useState<DesktopEnabledLocalModel[]>([])

  const storageKey = user?.id ? `${ONBOARDING_STORAGE_PREFIX}${user.id}` : null
  // Computed synchronously on render so the onboarding canvas covers the screen on the
  // exact same commit that LoginDialog closes — zero flash of /home underneath.
  const needsInitial =
    isDesktop &&
    isAuthenticated &&
    Boolean(storageKey) &&
    dismissedForKey !== storageKey &&
    !readOnboardingDone(storageKey)
  const open = replaying || needsInitial || step === "reveal"

  const syncExistingScanState = useCallback(async () => {
    const models = desktopBridge()?.models
    if (!models) return
    try {
      const list = await models.listCliProviders(false)
      if (list.some((p) => p.scanned)) {
        setCliProviders(list)
        setScanned(true)
      } else {
        setCliProviders([])
        setScanned(false)
      }
    } catch {
      setCliProviders([])
      setScanned(false)
    }
  }, [])

  // Sync existing scan status whenever onboarding is shown.
  useEffect(() => {
    if (!open || step === "reveal") return
    void syncExistingScanState()
  }, [open, step, syncExistingScanState])

  // Allow replaying anytime from Settings → Preferences.
  useEffect(() => {
    if (!isDesktop) return
    const onReplay = () => {
      setStep("appearance")
      setRevealingOut(false)
      setReplaying(true)
      void syncExistingScanState()
    }
    window.addEventListener(REPLAY_DESKTOP_ONBOARDING_EVENT, onReplay)
    return () => window.removeEventListener(REPLAY_DESKTOP_ONBOARDING_EVENT, onReplay)
  }, [isDesktop, syncExistingScanState])

  const refreshEnabledModels = useCallback(async () => {
    const models = desktopBridge()?.models
    if (!models) return
    try {
      setLocalModels(await models.listEnabled())
    } catch {
      // Ignore
    }
  }, [])

  useEffect(() => {
    if (open && step === "model") {
      void refreshEnabledModels()
    }
  }, [open, step, refreshEnabledModels])

  const markDone = useCallback(() => {
    if (storageKey) {
      try {
        window.localStorage.setItem(storageKey, "done")
      } catch {
        // Ignore
      }
    }
  }, [storageKey])

  const runScan = async () => {
    const models = desktopBridge()?.models
    if (!models) return
    setScanning(true)
    try {
      const list = await models.listCliProviders(true)
      setCliProviders(list)
      setScanned(true)
      await refreshEnabledModels()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setScanning(false)
    }
  }

  const testCli = async (provider: DesktopCliProviderView) => {
    const models = desktopBridge()?.models
    if (!models) return
    setTestingCli(provider.id)
    try {
      const res = await models.testCliProvider(provider.id)
      const list = await models.listCliProviders(false)
      setCliProviders(list)
      if (res.ok) {
        toast.success(t("localModels.testPassedToast", { provider: provider.name, ms: res.latencyMs }))
      } else {
        toast.error(t("localModels.testFailedToast", { provider: provider.name, error: res.error ?? "Failed" }))
      }
    } finally {
      setTestingCli(null)
    }
  }

  const finishWithReveal = () => {
    markDone()
    setDismissedForKey(storageKey)
    setReplaying(false)
    if (reduceMotion) {
      setStep("appearance")
      return
    }
    for (const id of timersRef.current) window.clearTimeout(id)
    timersRef.current = []
    setStep("reveal")
    timersRef.current.push(
      window.setTimeout(() => setRevealingOut(true), 620),
      window.setTimeout(() => {
        setStep("appearance")
        setRevealingOut(false)
      }, 1120),
    )
  }

  if (!isDesktop || !isAuthenticated || !open) return null

  const currentLocale: Locale = i18n.language.startsWith("zh") ? "zh" : "en"
  const stepIndex = step === "appearance" ? 0 : step === "agents" ? 1 : 2
  const installedCount = cliProviders.filter((p) => p.installed).length

  const cloudModels = (selection.catalog?.models ?? []).map((id) => ({
    id,
    name:
      id === "MiniMax-M4"
        ? "MiniMax M4"
        : id === "DeepSeek-Flash"
          ? "DeepSeek Flash"
          : id === "MiniMax-M3.1-Flash"
            ? "MiniMax M3.1 Flash"
            : id,
    desc:
      id === "MiniMax-M4"
        ? t("composer.modelPicker.m4")
        : id === "DeepSeek-Flash"
          ? t("composer.modelPicker.deepseekFlash")
          : t("composer.modelPicker.flash"),
  }))

  const cliList = localModels.filter((m) => m.kind === "cli" || m.id.startsWith("cli:"))
  const apiKeyList = localModels.filter((m) => m.kind !== "cli" && !m.id.startsWith("cli:"))

  return (
    <motion.div
      data-slot="desktop-onboarding"
      initial={{ opacity: 1 }}
      animate={
        revealingOut
          ? { opacity: 0, scale: reduceMotion ? 1 : 1.025 }
          : { opacity: 1, scale: 1 }
      }
      transition={{ duration: 0.48, ease: [0.22, 1, 0.36, 1] }}
      className="fixed inset-0 z-[60] flex flex-col bg-background text-foreground select-none"
    >
      {/* Draggable macOS top bar */}
      <div className="desktop-drag-region h-10 shrink-0" />

      {/* Main centered stage */}
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-6 py-8">
        <AnimatePresence mode="wait" initial={false}>
          {step === "reveal" ? (
            <motion.div
              key="reveal"
              initial={{ opacity: 0, scale: reduceMotion ? 1 : 0.94 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.38, ease: [0.22, 1, 0.36, 1] }}
              className="flex flex-col items-center text-center"
            >
              <motion.div
                initial={{ scale: reduceMotion ? 1 : 0.88 }}
                animate={{ scale: 1 }}
                transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
              >
                <LogoMark className="size-14" />
              </motion.div>
              <h2 className="mt-5 text-xl font-medium tracking-tight text-foreground">
                Rookie
              </h2>
              <p className="mt-1.5 text-sm text-muted-foreground">
                {t("desktopOnboarding.revealTagline")}
              </p>
            </motion.div>
          ) : (
            <motion.div
              key={step}
              initial={{ opacity: 0, y: reduceMotion ? 0 : 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: reduceMotion ? 0 : -10 }}
              transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
              className="w-full max-w-[520px]"
            >
              {/* Step header */}
              <div className="mb-7 flex flex-col items-center text-center">
                {step === "appearance" ? <LogoMark className="mb-4 size-10" /> : null}
                <span className="text-[11px] font-medium tracking-wider uppercase text-muted-foreground">
                  {t(
                    step === "appearance"
                      ? "desktopOnboarding.step1Badge"
                      : step === "agents"
                        ? "desktopOnboarding.step2Badge"
                        : "desktopOnboarding.step3Badge",
                  )}
                </span>
                <h1 className="mt-2 text-2xl font-semibold tracking-tight text-foreground">
                  {t(
                    step === "appearance"
                      ? "desktopOnboarding.step1Title"
                      : step === "agents"
                        ? "desktopOnboarding.step2Title"
                        : "desktopOnboarding.step3Title",
                  )}
                </h1>
                <p className="mt-2 max-w-[440px] text-sm leading-relaxed text-muted-foreground">
                  {t(
                    step === "appearance"
                      ? "desktopOnboarding.step1Subtitle"
                      : step === "agents"
                        ? "desktopOnboarding.step2Subtitle"
                        : "desktopOnboarding.step3Subtitle",
                  )}
                </p>
              </div>

              {/* Step 1: Appearance & Language */}
              {step === "appearance" ? (
                <div className="flex flex-col gap-6">
                  <div>
                    <div className="mb-2.5 text-xs font-medium text-muted-foreground">
                      {t("desktopOnboarding.themeLabel")}
                    </div>
                    <div className="grid grid-cols-3 gap-3">
                      {(
                        [
                          { id: "dark", label: t("common.themeDark"), Icon: Moon },
                          { id: "light", label: t("common.themeLight"), Icon: Sun },
                          { id: "system", label: t("common.themeSystem"), Icon: Monitor },
                        ] as const
                      ).map(({ id, label, Icon }) => {
                        const active = theme === id
                        return (
                          <button
                            key={id}
                            type="button"
                            disabled={prefBusy}
                            onClick={() => void savePref({ theme: id })}
                            className={cn(
                              "flex flex-col gap-2.5 rounded-xl border p-2.5 text-left transition-colors",
                              active
                                ? "border-foreground/45 bg-foreground/[0.05]"
                                : "border-subtle bg-card/50 hover:border-foreground/20 hover:bg-foreground/[0.03]",
                            )}
                          >
                            <ThemePreviewThumb mode={id} />
                            <div className="flex items-center justify-between px-0.5 text-xs font-medium text-foreground">
                              <span className="inline-flex items-center gap-1.5">
                                <Icon className="size-3.5 text-muted-foreground" />
                                {label}
                              </span>
                              {active ? <Check className="size-3.5" /> : null}
                            </div>
                          </button>
                        )
                      })}
                    </div>
                  </div>

                  <div>
                    <div className="mb-2.5 text-xs font-medium text-muted-foreground">
                      {t("desktopOnboarding.languageLabel")}
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      {(
                        [
                          { id: "zh", label: "中文（简体）", sub: "Chinese" },
                          { id: "en", label: "English", sub: "英文" },
                        ] as const
                      ).map(({ id, label, sub }) => {
                        const active = currentLocale === id
                        return (
                          <button
                            key={id}
                            type="button"
                            disabled={prefBusy}
                            onClick={() => void savePref({ locale: id })}
                            className={cn(
                              "flex items-center justify-between rounded-xl border px-4 py-3 text-left transition-colors",
                              active
                                ? "border-foreground/45 bg-foreground/[0.05]"
                                : "border-subtle bg-card/50 hover:border-foreground/20 hover:bg-foreground/[0.03]",
                            )}
                          >
                            <div>
                              <div className="text-sm font-medium text-foreground">{label}</div>
                              <div className="text-xs text-muted-foreground">{sub}</div>
                            </div>
                            {active ? <Check className="size-4 text-foreground" /> : null}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                </div>
              ) : null}

              {/* Step 2: Authorized Local Agent Detection */}
              {step === "agents" ? (
                <div className="flex flex-col gap-4">
                  {!scanned ? (
                    <div className="flex flex-col gap-3">
                      <div className="flex flex-col items-center rounded-2xl border border-subtle bg-card/60 px-6 py-7 text-center">
                        <div className="grid size-11 place-items-center rounded-xl border border-subtle bg-background text-foreground">
                          <Lock className="size-5" />
                        </div>
                        <p className="mt-4 max-w-[390px] text-xs leading-relaxed text-muted-foreground">
                          {t("desktopOnboarding.scanPrivacyNote")}
                        </p>
                        <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                          <Button
                            size="md"
                            variant="primary"
                            loading={scanning}
                            onClick={() => void runScan()}
                          >
                            {t(scanning ? "desktopOnboarding.scanning" : "desktopOnboarding.scanButton")}
                          </Button>
                          <Button
                            size="md"
                            variant="secondary"
                            disabled={scanning}
                            onClick={() => setStep("model")}
                          >
                            {t("desktopOnboarding.skipAgents")}
                          </Button>
                        </div>
                      </div>
                      <p className="px-2 text-center text-xs leading-relaxed text-muted-foreground">
                        {t("desktopOnboarding.skipAgentsNote")}
                      </p>
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-col gap-2.5">
                        {cliProviders.map((provider) => (
                          <div
                            key={provider.id}
                            className="flex items-center justify-between gap-3 rounded-xl border border-subtle bg-card/60 px-4 py-3.5"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span
                                  aria-hidden="true"
                                  className={cn(
                                    "size-2 shrink-0 rounded-full",
                                    provider.installed ? "bg-emerald-500" : "bg-muted-foreground/35",
                                  )}
                                />
                                <ModelBrandIcon model={provider.name} provider={provider.id} className="size-4" />
                                <span className="truncate text-sm font-medium text-foreground">
                                  {provider.name}
                                </span>
                              </div>
                              <div className="mt-0.5 truncate text-xs text-muted-foreground">
                                {provider.installed
                                  ? [
                                      provider.version,
                                      provider.enabledModels.length > 0
                                        ? t("desktopOnboarding.agentReadyCount", { count: provider.enabledModels.length })
                                        : null,
                                    ]
                                      .filter(Boolean)
                                      .join(" · ")
                                  : t("localModels.cliMissing")}
                              </div>
                              {provider.lastTest && !provider.lastTest.ok && provider.lastTest.error ? (
                                <div className="mt-1 truncate text-[11px] text-red-500 dark:text-red-400" title={provider.lastTest.error}>
                                  {provider.lastTest.error}
                                </div>
                              ) : null}
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              {provider.installed ? (
                                provider.lastTest?.ok ? (
                                  <span className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                                    <Check className="size-3.5" />
                                    {t("localModels.connected")}
                                  </span>
                                ) : (
                                  <>
                                    {provider.lastTest && !provider.lastTest.ok ? (
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        icon={<LogIn className="size-3.5" />}
                                        disabled={testingCli === provider.id}
                                        onClick={() => {
                                          void desktopBridge()?.models?.launchCliLogin(provider.id)
                                          toast.info(t("localModels.cliLoginLaunched", { cmd: provider.loginCommand }))
                                        }}
                                      >
                                        {t("localModels.cliSignIn")}
                                      </Button>
                                    ) : null}
                                    <Button
                                      size="sm"
                                      variant="secondary"
                                      loading={testingCli === provider.id}
                                      onClick={() => void testCli(provider)}
                                    >
                                      {t("localModels.testConnection")}
                                    </Button>
                                  </>
                                )
                              ) : (
                                <a
                                  href={provider.installUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-subtle px-2.5 text-xs text-muted-foreground hover:text-foreground"
                                >
                                  <ExternalLink className="size-3.5" />
                                  {t("localModels.cliInstallGuide")}
                                </a>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                      <div className="flex items-center justify-between gap-4 text-xs text-muted-foreground">
                        <span className="min-w-0 leading-relaxed">
                          {installedCount === 0
                            ? t("desktopOnboarding.noAgentsHint")
                            : t("desktopOnboarding.scanPrivacyNote")}
                        </span>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="shrink-0"
                          icon={<RefreshCw className={cn("size-3.5", scanning && "animate-spin")} />}
                          disabled={scanning}
                          onClick={() => void runScan()}
                        >
                          {t("desktopOnboarding.rescan")}
                        </Button>
                      </div>
                    </>
                  )}
                </div>
              ) : null}

              {/* Step 3: Default Chat Model (Optional) */}
              {step === "model" ? (
                <div className="flex flex-col gap-3">
                  <div className="flex max-h-[min(460px,54vh)] flex-col gap-4 overflow-y-auto px-0.5 py-1 pr-1.5">
                    {cliList.length > 0 ? (
                      <div>
                        <div className="mb-2 text-[11px] font-medium tracking-wider uppercase text-muted-foreground">
                          {t("desktopOnboarding.cliSection")}
                        </div>
                        <div className="grid gap-2">
                          {cliList.map((m) => {
                            const active = selection.model === m.id
                            const fiveHourWin = m.quota?.windows.find((w) => /5h/i.test(w.label)) ?? m.quota?.windows[0]
                            const weeklyWin = m.quota?.windows.find((w) => /week|7d/i.test(w.label))
                            const quotaBadge =
                              fiveHourWin && weeklyWin && weeklyWin !== fiveHourWin
                                ? `5h ${fiveHourWin.remainingPct}% · ${currentLocale === "zh" ? "周" : "7d"} ${weeklyWin.remainingPct}%`
                                : fiveHourWin
                                  ? t("composer.modelPicker.leftPct", { pct: fiveHourWin.remainingPct })
                                  : null
                            return (
                              <button
                                key={m.id}
                                type="button"
                                onClick={() => selection.selectModel(m.id)}
                                className={cn(
                                  "flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-colors",
                                  active
                                    ? "border-foreground/45 bg-foreground/[0.06]"
                                    : "border-subtle bg-card/50 hover:border-foreground/20 hover:bg-foreground/[0.03]",
                                )}
                              >
                                <div className="min-w-0">
                                  <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                                    <ModelBrandIcon model={m.name || m.model} provider={m.provider} className="size-3.5" />
                                    <span className="truncate">{m.name}</span>
                                    {quotaBadge ? (
                                      <span className="shrink-0 rounded-full border border-subtle bg-foreground/[0.04] px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-muted-foreground">
                                        {quotaBadge}
                                      </span>
                                    ) : null}
                                  </div>
                                  <div className="mt-0.5 truncate text-xs text-muted-foreground">{m.description}</div>
                                </div>
                                {active ? <Check className="size-4 shrink-0 text-foreground" /> : null}
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    ) : null}

                    {apiKeyList.length > 0 ? (
                      <div>
                        <div className="mb-2 text-[11px] font-medium tracking-wider uppercase text-muted-foreground">
                          {t("desktopOnboarding.apiKeySection")}
                        </div>
                        <div className="grid gap-2">
                          {apiKeyList.map((m) => {
                            const active = selection.model === m.id
                            return (
                              <button
                                key={m.id}
                                type="button"
                                onClick={() => selection.selectModel(m.id)}
                                className={cn(
                                  "flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-colors",
                                  active
                                    ? "border-foreground/45 bg-foreground/[0.06]"
                                    : "border-subtle bg-card/50 hover:border-foreground/20 hover:bg-foreground/[0.03]",
                                )}
                              >
                                <div className="min-w-0">
                                  <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                                    <ModelBrandIcon model={m.name || m.model} provider={m.provider} className="size-3.5" />
                                    <span className="truncate">{m.name}</span>
                                  </div>
                                  <div className="mt-0.5 truncate text-xs text-muted-foreground">{m.description}</div>
                                </div>
                                {active ? <Check className="size-4 shrink-0 text-foreground" /> : null}
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    ) : null}

                    {cloudModels.length > 0 ? (
                      <div>
                        <div className="mb-2 text-[11px] font-medium tracking-wider uppercase text-muted-foreground">
                          {t("desktopOnboarding.cloudSection")}
                        </div>
                        <div className="grid gap-2">
                          {cloudModels.map((m) => {
                            const active = selection.model === m.id
                            return (
                              <button
                                key={m.id}
                                type="button"
                                onClick={() => selection.selectModel(m.id)}
                                className={cn(
                                  "flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-colors",
                                  active
                                    ? "border-foreground/45 bg-foreground/[0.06]"
                                    : "border-subtle bg-card/50 hover:border-foreground/20 hover:bg-foreground/[0.03]",
                                )}
                              >
                                <div className="min-w-0">
                                  <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                                    <ModelBrandIcon model={m.name || m.id} className="size-3.5" />
                                    <span className="truncate">{m.name}</span>
                                  </div>
                                  <div className="mt-0.5 truncate text-xs text-muted-foreground">{m.desc}</div>
                                </div>
                                {active ? <Check className="size-4 shrink-0 text-foreground" /> : null}
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    ) : null}
                  </div>

                  <p className="px-2 text-center text-xs leading-relaxed text-muted-foreground">
                    {t("desktopOnboarding.manageLaterHint")}
                  </p>
                </div>
              ) : null}

              {/* Footer navigation */}
              <div className="mt-8 grid grid-cols-[1fr_auto_1fr] items-center gap-3">
                <div className="justify-self-start">
                  {step !== "appearance" ? (
                    <Button
                      size="md"
                      variant="ghost"
                      icon={<ArrowLeft className="size-4" />}
                      onClick={() => setStep(step === "model" ? "agents" : "appearance")}
                    >
                      {t("desktopOnboarding.back")}
                    </Button>
                  ) : null}
                </div>

                {/* Progress dots */}
                <div className="flex items-center gap-1.5" aria-hidden="true">
                  {[0, 1, 2].map((dot) => (
                    <span
                      key={dot}
                      className={cn(
                        "h-1.5 rounded-full transition-all duration-200",
                        dot === stepIndex ? "w-5 bg-foreground" : "w-1.5 bg-foreground/20",
                      )}
                    />
                  ))}
                </div>

                <div className="justify-self-end">
                  {step === "appearance" ? (
                    <Button
                      size="md"
                      variant="primary"
                      iconRight={<ArrowRight className="size-4" />}
                      onClick={() => setStep("agents")}
                    >
                      {t("desktopOnboarding.next")}
                    </Button>
                  ) : step === "agents" ? (
                    scanned ? (
                      <Button
                        size="md"
                        variant="primary"
                        iconRight={<ArrowRight className="size-4" />}
                        onClick={() => setStep("model")}
                      >
                        {t("desktopOnboarding.next")}
                      </Button>
                    ) : null
                  ) : (
                    <Button
                      size="md"
                      variant="primary"
                      iconRight={<ArrowRight className="size-4" />}
                      onClick={finishWithReveal}
                    >
                      {t("desktopOnboarding.enterApp")}
                    </Button>
                  )}
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </motion.div>
  )
}
