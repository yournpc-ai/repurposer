"use client"

import { useCallback, useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import { Check, ExternalLink, Lock, LogIn, Plus, RefreshCw, Trash2 } from "@/components/ui/icons"

import { Button } from "@/components/ui/button-clean"
import { TextField } from "@/components/ui/text-field-clean"
import {
  desktopBridge,
  type DesktopCliProviderView,
  type DesktopLocalProviderView,
  type DesktopRelayStatus,
} from "@/lib/desktop"
import { cn } from "@/lib/utils"

function RelayBadge({ status }: { status: DesktopRelayStatus }) {
  const { t } = useTranslation()
  const config =
    status.state === "connected"
      ? { dot: "bg-emerald-400", label: t("localModels.relayConnected") }
      : status.state === "connecting"
        ? { dot: "bg-amber-400 animate-pulse", label: t("localModels.relayConnecting") }
        : status.state === "error"
          ? { dot: "bg-red-400", label: status.error || t("localModels.relayError") }
          : { dot: "bg-muted-foreground/45", label: t("localModels.relayDisconnected") }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-subtle bg-white/[0.03] px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
      <span className={cn("size-1.5 rounded-full", config.dot)} aria-hidden="true" />
      <span>{config.label}</span>
    </span>
  )
}

function CliProviderCard({
  provider,
  onUpdated,
}: {
  provider: DesktopCliProviderView
  onUpdated: (next: DesktopCliProviderView) => void
}) {
  const { t } = useTranslation()
  const [testing, setTesting] = useState(false)
  const [customModel, setCustomModel] = useState("")
  const modelsBridge = desktopBridge()?.models

  const toggleModel = async (modelId: string) => {
    if (!modelsBridge) return
    const exists = provider.enabledModels.includes(modelId)
    const nextModels = exists
      ? provider.enabledModels.filter((m) => m !== modelId)
      : [...provider.enabledModels, modelId]
    try {
      const updated = await modelsBridge.saveCliProvider({ provider: provider.id, enabledModels: nextModels })
      onUpdated(updated)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    }
  }

  const addCustom = async () => {
    const trimmed = customModel.trim()
    if (!trimmed || !modelsBridge) return
    if (provider.enabledModels.includes(trimmed)) {
      setCustomModel("")
      return
    }
    try {
      const updated = await modelsBridge.saveCliProvider({
        provider: provider.id,
        enabledModels: [...provider.enabledModels, trimmed],
      })
      setCustomModel("")
      onUpdated(updated)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    }
  }

  const testCli = async () => {
    if (!modelsBridge) return
    setTesting(true)
    try {
      const res = await modelsBridge.testCliProvider(provider.id)
      const list = await modelsBridge.listCliProviders(false)
      const fresh = list.find((p) => p.id === provider.id)
      if (fresh) onUpdated(fresh)
      if (res.ok) {
        toast.success(t("localModels.testPassedToast", { provider: provider.name, ms: res.latencyMs }))
      } else {
        toast.error(t("localModels.testFailedToast", { provider: provider.name, error: res.error ?? "Unknown error" }))
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setTesting(false)
    }
  }

  const launchLogin = async () => {
    if (!modelsBridge) return
    try {
      await modelsBridge.launchCliLogin(provider.id)
      toast.info(t("localModels.cliLoginLaunched", { cmd: provider.loginCommand }))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    }
  }

  const knownIds = new Set(provider.availableModels.map((m) => m.id))
  const extraModels = provider.enabledModels.filter((id) => !knownIds.has(id))

  const statusPill = !provider.installed ? (
    <span className="text-[11px] text-muted-foreground/75">{t("localModels.cliMissing")}</span>
  ) : provider.lastTest && !provider.lastTest.ok ? (
    <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-red-400" title={provider.lastTest.error}>
      <span className="size-1.5 rounded-full bg-red-400" aria-hidden="true" />
      {t("localModels.testFailed")}
    </span>
  ) : !provider.lastTest?.ok ? (
    <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-400/90">
      <span className="size-1.5 rounded-full bg-emerald-400/90" aria-hidden="true" />
      {t("localModels.cliInstalled")}
    </span>
  ) : null

  return (
    <div className="settings-card overflow-hidden">
      <div className="settings-row">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <b>{provider.name}</b>
            {statusPill}
          </div>
          <small className="truncate font-mono text-[11px]">
            {provider.installed
              ? [provider.version, provider.path].filter(Boolean).join(" · ")
              : provider.loginCommand}
          </small>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {provider.installed ? (
            provider.lastTest?.ok ? (
              <button
                type="button"
                disabled={testing}
                onClick={() => void testCli()}
                title={t("localModels.testConnection")}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 text-xs font-medium text-emerald-600 transition-colors hover:bg-emerald-500/15 dark:text-emerald-400"
              >
                <Check className="size-3.5" />
                {t(testing ? "localModels.testing" : "localModels.connected")}
              </button>
            ) : (
              <>
                {provider.lastTest && !provider.lastTest.ok ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<LogIn className="size-3.5" />}
                    disabled={testing}
                    onClick={() => void launchLogin()}
                  >
                    {t("localModels.cliSignIn")}
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="primary"
                  loading={testing}
                  onClick={() => void testCli()}
                >
                  {t(testing ? "localModels.testing" : "localModels.testConnection")}
                </Button>
              </>
            )
          ) : (
            <a
              href={provider.installUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-subtle px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-foreground/[0.06]"
            >
              <ExternalLink className="size-3.5" />
              <span>{t("localModels.cliInstallGuide")}</span>
            </a>
          )}
        </div>
      </div>

      {provider.lastTest && !provider.lastTest.ok && provider.lastTest.error ? (
        <div className="border-t border-subtle px-4 py-2 text-[11px] text-red-400/90">
          {provider.lastTest.error}
        </div>
      ) : null}

      {provider.installed && provider.quotas && provider.quotas.length > 0 ? (
        <div className="border-t border-subtle px-4 py-3">
          <div className="mb-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            {t("localModels.quotaTitle")}
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {provider.quotas.map((bucket) => {
              const fiveHour = bucket.fiveHourPct
              const weekly = bucket.weeklyPct
              const barColor = (pct: number) =>
                pct <= 10 ? "bg-red-500" : pct <= 30 ? "bg-amber-500" : "bg-emerald-500"
              const textColor = (pct: number) =>
                pct <= 10
                  ? "text-red-500 dark:text-red-400"
                  : pct <= 30
                    ? "text-amber-600 dark:text-amber-400"
                    : "text-foreground"
              return (
                <div
                  key={bucket.group}
                  className="rounded-lg border border-subtle bg-foreground/[0.02] px-3 py-2.5"
                >
                  <div className="truncate text-xs font-medium text-foreground">{bucket.group}</div>
                  <div className="mt-2 flex flex-col gap-1.5">
                    {typeof fiveHour === "number" ? (
                      <div>
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-muted-foreground">{t("localModels.quotaFiveHour")}</span>
                          <span className={cn("font-medium tabular-nums", textColor(fiveHour))}>
                            {fiveHour}%
                          </span>
                        </div>
                        <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-foreground/[0.08]">
                          <div
                            className={cn("h-full rounded-full transition-all", barColor(fiveHour))}
                            style={{ width: `${fiveHour}%` }}
                          />
                        </div>
                      </div>
                    ) : null}
                    {typeof weekly === "number" ? (
                      <div>
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-muted-foreground">{t("localModels.quotaWeekly")}</span>
                          <span className={cn("font-medium tabular-nums", textColor(weekly))}>
                            {weekly}%
                          </span>
                        </div>
                        <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-foreground/[0.08]">
                          <div
                            className={cn("h-full rounded-full transition-all", barColor(weekly))}
                            style={{ width: `${weekly}%` }}
                          />
                        </div>
                      </div>
                    ) : null}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      ) : null}

      {provider.installed ? (
        <div className="border-t border-subtle px-4 py-3">
          <div className="mb-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            {t("localModels.enabledModels")}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {provider.availableModels.map((m) => {
              const active = provider.enabledModels.includes(m.id)
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => void toggleModel(m.id)}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors",
                    active
                      ? "border-foreground/30 bg-foreground/10 text-foreground"
                      : "border-subtle bg-transparent text-muted-foreground hover:border-foreground/20 hover:text-foreground",
                  )}
                >
                  {active ? <Check className="size-3" /> : <Plus className="size-3 opacity-60" />}
                  <span>{m.name}</span>
                </button>
              )
            })}
            {extraModels.map((modelId) => (
              <button
                key={modelId}
                type="button"
                onClick={() => void toggleModel(modelId)}
                className="inline-flex items-center gap-1.5 rounded-md border border-foreground/30 bg-foreground/10 px-2.5 py-1 font-mono text-xs text-foreground transition-colors"
              >
                <Check className="size-3" />
                <span>{modelId}</span>
              </button>
            ))}
          </div>
          <form
            className="mt-2.5 flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              void addCustom()
            }}
          >
            <div className="max-w-[240px] flex-1">
              <TextField
                size="sm"
                placeholder={t("localModels.addCustomModel")}
                value={customModel}
                onChange={(e) => setCustomModel(e.target.value)}
              />
            </div>
            <Button type="submit" size="sm" variant="secondary" disabled={!customModel.trim()}>
              {t("localModels.add")}
            </Button>
          </form>
        </div>
      ) : null}
    </div>
  )
}

function ProviderCard({
  provider,
  onUpdated,
}: {
  provider: DesktopLocalProviderView
  onUpdated: (next: DesktopLocalProviderView) => void
}) {
  const { t } = useTranslation()
  const [keyInput, setKeyInput] = useState("")
  const [customModel, setCustomModel] = useState("")
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)

  const modelsBridge = desktopBridge()?.models

  const saveKey = async () => {
    const trimmed = keyInput.trim()
    if (!trimmed || !modelsBridge) return
    setSaving(true)
    try {
      const updated = await modelsBridge.saveProvider({ provider: provider.id, apiKey: trimmed })
      setKeyInput("")
      onUpdated(updated)
      toast.success(t("localModels.keySavedToast", { provider: provider.name }))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setSaving(false)
    }
  }

  const removeKey = async () => {
    if (!modelsBridge) return
    setSaving(true)
    try {
      const updated = await modelsBridge.saveProvider({ provider: provider.id, apiKey: null })
      onUpdated(updated)
      toast.success(t("localModels.keyRemovedToast", { provider: provider.name }))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setSaving(false)
    }
  }

  const testConnection = async () => {
    if (!modelsBridge) return
    setTesting(true)
    try {
      const res = await modelsBridge.testProvider(provider.id)
      const list = await modelsBridge.listProviders()
      const fresh = list.find((p) => p.id === provider.id)
      if (fresh) onUpdated(fresh)
      if (res.ok) {
        toast.success(t("localModels.testPassedToast", { provider: provider.name, ms: res.latencyMs }))
      } else {
        toast.error(t("localModels.testFailedToast", { provider: provider.name, error: res.error ?? "Unknown error" }))
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setTesting(false)
    }
  }

  const toggleModel = async (modelId: string) => {
    if (!modelsBridge) return
    const exists = provider.enabledModels.includes(modelId)
    const nextModels = exists
      ? provider.enabledModels.filter((m) => m !== modelId)
      : [...provider.enabledModels, modelId]
    try {
      const updated = await modelsBridge.saveProvider({ provider: provider.id, enabledModels: nextModels })
      onUpdated(updated)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    }
  }

  const addCustom = async () => {
    const trimmed = customModel.trim()
    if (!trimmed || !modelsBridge) return
    if (provider.enabledModels.includes(trimmed)) {
      setCustomModel("")
      return
    }
    try {
      const updated = await modelsBridge.saveProvider({
        provider: provider.id,
        enabledModels: [...provider.enabledModels, trimmed],
      })
      setCustomModel("")
      onUpdated(updated)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    }
  }

  const knownIds = new Set(provider.availableModels.map((m) => m.id))
  const extraModels = provider.enabledModels.filter((id) => !knownIds.has(id))

  const statusPill = !provider.hasKey ? (
    <span className="text-[11px] text-muted-foreground/75">{t("localModels.notConfigured")}</span>
  ) : provider.lastTest?.ok ? (
    <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-400">
      <span className="size-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
      {t("localModels.connectedMs", { ms: provider.lastTest.latencyMs })}
    </span>
  ) : provider.lastTest && !provider.lastTest.ok ? (
    <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-red-400" title={provider.lastTest.error}>
      <span className="size-1.5 rounded-full bg-red-400" aria-hidden="true" />
      {t("localModels.testFailed")}
    </span>
  ) : (
    <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
      <span className="size-1.5 rounded-full bg-foreground/60" aria-hidden="true" />
      {t("localModels.saved")}
    </span>
  )

  return (
    <div className="settings-card overflow-hidden">
      <div className="settings-row">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <b>{provider.name}</b>
            {statusPill}
          </div>
          <small className="truncate font-mono text-[11px]">
            {provider.hasKey && provider.keyHint ? `${provider.keyHint} · ${provider.baseUrl}` : provider.baseUrl}
          </small>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {provider.hasKey ? (
            <>
              <Button
                size="sm"
                variant="secondary"
                loading={testing}
                disabled={saving}
                onClick={() => void testConnection()}
              >
                {t(testing ? "localModels.testing" : "localModels.testConnection")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={<Trash2 className="size-3.5" />}
                disabled={saving || testing}
                onClick={() => void removeKey()}
                aria-label={t("localModels.removeKey")}
              />
            </>
          ) : null}
        </div>
      </div>

      <div className="settings-row">
        <form
          className="flex w-full items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            void saveKey()
          }}
        >
          <div className="min-w-0 flex-1">
            <TextField
              type="password"
              size="sm"
              autoComplete="off"
              aria-label={`${provider.name} ${t("localModels.apiKeyLabel")}`}
              placeholder={provider.hasKey ? provider.keyHint ?? provider.keyPlaceholder : provider.keyPlaceholder}
              value={keyInput}
              onChange={(e) => setKeyInput(e.target.value)}
              disabled={saving}
            />
          </div>
          <Button
            type="submit"
            size="sm"
            variant="primary"
            loading={saving}
            disabled={!keyInput.trim() || saving}
          >
            {t(provider.hasKey ? "localModels.updateKey" : "localModels.saveKey")}
          </Button>
        </form>
      </div>

      {provider.lastTest && !provider.lastTest.ok && provider.lastTest.error ? (
        <div className="border-t border-subtle px-4 py-2 text-[11px] text-red-400/90">
          {provider.lastTest.error}
        </div>
      ) : null}

      {provider.hasKey ? (
        <div className="border-t border-subtle px-4 py-3">
          <div className="mb-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            {t("localModels.enabledModels")}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {provider.availableModels.map((m) => {
              const active = provider.enabledModels.includes(m.id)
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => void toggleModel(m.id)}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors",
                    active
                      ? "border-foreground/30 bg-foreground/10 text-foreground"
                      : "border-subtle bg-transparent text-muted-foreground hover:border-foreground/20 hover:text-foreground",
                  )}
                >
                  {active ? <Check className="size-3" /> : <Plus className="size-3 opacity-60" />}
                  <span>{m.name}</span>
                </button>
              )
            })}
            {extraModels.map((modelId) => (
              <button
                key={modelId}
                type="button"
                onClick={() => void toggleModel(modelId)}
                className="inline-flex items-center gap-1.5 rounded-md border border-foreground/30 bg-foreground/10 px-2.5 py-1 font-mono text-xs text-foreground transition-colors"
              >
                <Check className="size-3" />
                <span>{modelId}</span>
              </button>
            ))}
          </div>
          <form
            className="mt-2.5 flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              void addCustom()
            }}
          >
            <div className="max-w-[240px] flex-1">
              <TextField
                size="sm"
                placeholder={t("localModels.addCustomModel")}
                value={customModel}
                onChange={(e) => setCustomModel(e.target.value)}
              />
            </div>
            <Button type="submit" size="sm" variant="secondary" disabled={!customModel.trim()}>
              {t("localModels.add")}
            </Button>
          </form>
        </div>
      ) : null}
    </div>
  )
}

export function LocalModelsSection() {
  const { t } = useTranslation()
  const bridge = desktopBridge()
  const [providers, setProviders] = useState<DesktopLocalProviderView[]>([])
  const [cliProviders, setCliProviders] = useState<DesktopCliProviderView[]>([])
  const [relay, setRelay] = useState<DesktopRelayStatus>({ state: "disconnected" })
  const [scanningCli, setScanningCli] = useState(false)

  const loadAll = useCallback(
    async (forceCli = false) => {
      const models = bridge?.models
      if (!models) return
      setScanningCli(true)
      try {
        const [apiList, cliList, status] = await Promise.all([
          models.listProviders(),
          models.listCliProviders(forceCli),
          models.relayStatus(),
        ])
        setProviders(apiList)
        setCliProviders(cliList)
        setRelay(status)
      } finally {
        setScanningCli(false)
      }
    },
    [bridge],
  )

  useEffect(() => {
    void loadAll(false)
    const unsubscribe = bridge?.models?.onChanged(({ relay: nextRelay }) => {
      setRelay(nextRelay)
      void Promise.all([
        bridge.models?.listProviders().then(setProviders),
        bridge.models?.listCliProviders(false).then(setCliProviders),
      ]).catch(() => undefined)
    })
    return () => unsubscribe?.()
  }, [bridge, loadAll])

  if (!bridge?.models) {
    return (
      <div className="settings-card">
        <div className="settings-note">{t("localModels.desktopOnly")}</div>
      </div>
    )
  }

  return (
    <div>
      <div className="settings-note justify-between gap-3">
        <div className="flex items-start gap-2">
          <Lock className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <span>{t("localModels.securityNote")}</span>
        </div>
        <div className="shrink-0">
          <RelayBadge status={relay} />
        </div>
      </div>

      {/* CLI subscriptions first — zero API key required (Antigravity Gemini / Claude Code) */}
      <div className="settings-group">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div>
            <h4 className="!mb-0.5">{t("localModels.cliGroup")}</h4>
            <p className="text-xs text-muted-foreground">{t("localModels.cliHint")}</p>
          </div>
          <Button
            size="sm"
            variant="secondary"
            icon={<RefreshCw className={cn("size-3.5", scanningCli && "animate-spin")} />}
            disabled={scanningCli}
            onClick={() => void loadAll(true)}
          >
            {t("localModels.rescan")}
          </Button>
        </div>
        <div className="flex flex-col gap-3">
          {cliProviders.length > 0 && cliProviders.every((p) => p.scanned === false) ? (
            <div className="flex flex-col items-start justify-between gap-3 rounded-xl border border-subtle bg-white/[0.02] p-4 sm:flex-row sm:items-center">
              <div className="min-w-0">
                <div className="text-sm font-medium text-foreground">{t("localModels.cliNotScannedTitle")}</div>
                <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                  {t("localModels.cliNotScannedHint")}
                </p>
              </div>
              <Button
                size="sm"
                variant="primary"
                loading={scanningCli}
                onClick={() => void loadAll(true)}
              >
                {t("localModels.cliScanNow")}
              </Button>
            </div>
          ) : (
            cliProviders.map((provider) => (
              <CliProviderCard
                key={provider.id}
                provider={provider}
                onUpdated={(next) => setCliProviders((prev) => prev.map((p) => (p.id === next.id ? next : p)))}
              />
            ))
          )}
        </div>
      </div>

      {/* API Key providers (BYOK) */}
      <div className="settings-group">
        <h4>{t("localModels.apiKeysGroup")}</h4>
        <p className="mb-3 text-xs text-muted-foreground">{t("localModels.apiKeysHint")}</p>
        <div className="flex flex-col gap-3">
          {providers.map((provider) => (
            <ProviderCard
              key={provider.id}
              provider={provider}
              onUpdated={(next) => setProviders((prev) => prev.map((p) => (p.id === next.id ? next : p)))}
            />
          ))}
        </div>
      </div>
    </div>
  )
}
