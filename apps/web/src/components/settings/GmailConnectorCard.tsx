import { useCallback, useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge-clean"
import { Button } from "@/components/ui/button-clean"
import { Card, CardContent, CardHeader } from "@/components/ui/card-clean"
import { ChevronDown, ChevronRight, ExternalLink, Mail } from "@/components/ui/icons"
import { TextField } from "@/components/ui/text-field-clean"
import { desktopBridge, type DesktopGmailStatus } from "@/lib/desktop"

export function GmailConnectorCard({
  onStatusChange,
}: {
  onStatusChange?: (status: DesktopGmailStatus) => void
}) {
  const { t } = useTranslation()
  const bridge = desktopBridge()
  const [status, setStatus] = useState<DesktopGmailStatus | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [disconnecting, setDisconnecting] = useState(false)
  const [testing, setTesting] = useState(false)
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [clientId, setClientId] = useState("")
  const [clientSecret, setClientSecret] = useState("")
  const [savingClient, setSavingClient] = useState(false)

  const load = useCallback(async () => {
    if (!bridge?.gmail) return
    try {
      const next = await bridge.gmail.getStatus()
      setStatus(next)
      setClientId(next.customClientId ?? "")
      onStatusChange?.(next)
    } catch {
      // ignore
    }
  }, [bridge, onStatusChange])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (!bridge?.gmail) return
    return bridge.gmail.onChanged((next) => {
      setStatus(next)
      setClientId(next.customClientId ?? "")
      onStatusChange?.(next)
    })
  }, [bridge, onStatusChange])

  if (!bridge?.gmail) return null

  const handleConnect = async () => {
    setConnecting(true)
    try {
      const next = await bridge.gmail!.connect()
      setStatus(next)
      onStatusChange?.(next)
      toast.success(t("automations.gmail.connectedToast", { email: next.email ?? "Gmail" }))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setConnecting(false)
    }
  }

  const handleDisconnect = async () => {
    setDisconnecting(true)
    try {
      const next = await bridge.gmail!.disconnect()
      setStatus(next)
      onStatusChange?.(next)
      toast.success(t("automations.gmail.disconnectedToast"))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setDisconnecting(false)
    }
  }

  const handleTest = async () => {
    setTesting(true)
    try {
      const res = await bridge.gmail!.sendTestEmail()
      toast.success(t("automations.gmail.testSentToast", { email: res.to }))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setTesting(false)
    }
  }

  const handleSaveCustomClient = async () => {
    setSavingClient(true)
    try {
      const next = await bridge.gmail!.saveCustomClient({
        clientId: clientId.trim() || null,
        ...(clientSecret.trim() ? { clientSecret: clientSecret.trim() } : {}),
      })
      setStatus(next)
      setClientSecret("")
      onStatusChange?.(next)
      toast.success(t("automations.gmail.customClientSaved"))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setSavingClient(false)
    }
  }

  const handleClearCustomClient = async () => {
    setSavingClient(true)
    try {
      const next = await bridge.gmail!.saveCustomClient({ clientId: null, clientSecret: null })
      setStatus(next)
      setClientId("")
      setClientSecret("")
      onStatusChange?.(next)
      toast.success(t("automations.gmail.customClientCleared"))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setSavingClient(false)
    }
  }

  const connected = Boolean(status?.connected && status.email)

  return (
    <Card>
      <CardHeader
        icon={<Mail className="size-4 text-muted-foreground" />}
        title={
          <span className="flex flex-wrap items-center gap-2">
            <span>{t("automations.gmail.title")}</span>
            {connected ? (
              <Badge tone="success" dot>
                {status?.email}
              </Badge>
            ) : (
              <Badge tone="neutral">{t("automations.gmail.notConnected")}</Badge>
            )}
            {status?.hasCustomClient ? (
              <Badge tone="info">{t("automations.gmail.customClientBadge")}</Badge>
            ) : null}
          </span>
        }
        description={t("automations.gmail.subtitle")}
        action={
          <div className="flex items-center gap-1.5">
            {connected ? (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  loading={testing}
                  onClick={() => void handleTest()}
                >
                  {t("automations.gmail.sendTest")}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  loading={disconnecting}
                  onClick={() => void handleDisconnect()}
                >
                  {t("automations.gmail.disconnect")}
                </Button>
              </>
            ) : (
              <Button
                variant="primary"
                size="sm"
                loading={connecting}
                icon={<ExternalLink className="size-3.5" />}
                onClick={() => void handleConnect()}
              >
                {t("automations.gmail.connect")}
              </Button>
            )}
          </div>
        }
      />

      <CardContent className="flex flex-col gap-3">
        {status?.lastError ? (
          <p className="text-xs text-destructive">{status.lastError}</p>
        ) : null}

        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="inline-flex w-fit items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
        >
          {showAdvanced ? (
            <ChevronDown className="size-3.5" />
          ) : (
            <ChevronRight className="size-3.5" />
          )}
          <span>{t("automations.gmail.advancedToggle")}</span>
        </button>

        {showAdvanced ? (
          <div className="flex flex-col gap-3 rounded-lg border border-subtle bg-background/70 p-3">
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t("automations.gmail.advancedDesc")}
            </p>
            <TextField
              label={t("automations.gmail.clientIdLabel")}
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="1234567890-xxxx.apps.googleusercontent.com"
            />
            <TextField
              label={t("automations.gmail.clientSecretLabel")}
              optional
              type="password"
              value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)}
              placeholder={t("automations.gmail.clientSecretPlaceholder")}
            />
            <div className="flex items-center justify-end gap-2">
              {status?.hasCustomClient ? (
                <Button
                  variant="ghost"
                  size="sm"
                  loading={savingClient}
                  onClick={() => void handleClearCustomClient()}
                >
                  {t("automations.gmail.resetClient")}
                </Button>
              ) : null}
              <Button
                variant="secondary"
                size="sm"
                loading={savingClient}
                onClick={() => void handleSaveCustomClient()}
              >
                {t("common.save")}
              </Button>
            </div>
          </div>
        ) : null}
      </CardContent>
    </Card>
  )
}
