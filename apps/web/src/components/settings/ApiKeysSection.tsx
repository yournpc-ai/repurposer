"use client"

import { useCallback, useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import { Key01Icon } from "@hugeicons/core-free-icons"

import { Badge } from "@/components/ui/badge-clean"
import { Button } from "@/components/ui/button-clean"
import { EmptyState } from "@/components/ui/empty-state-clean"
import { Check, Copy, FileText, Plus, Trash2 } from "@/components/ui/icons"
import { SegmentedControl } from "@/components/ui/segmented-control-clean"
import { Select } from "@/components/ui/select-clean"
import { Spinner } from "@/components/ui/spinner-clean"
import { TextField } from "@/components/ui/text-field-clean"
import { API_URL, apiDelete, apiGet, apiPost } from "@/lib/api"
import { useSettingsDialog, type ApiKeysSubTab } from "./settings-dialog-context"

interface ApiKeyItem {
  id: string
  name: string
  key_prefix: string
  created_at: string
  last_used_at: string | null
}

interface CreatedApiKey extends ApiKeyItem {
  api_key: string
}

function publicApiOrigin(): string {
  const trimmed = API_URL.trim().replace(/\/+$/, "")
  if (trimmed && !trimmed.includes("localhost") && !trimmed.includes("127.0.0.1")) {
    return trimmed
  }
  if (
    typeof window !== "undefined" &&
    window.location?.origin &&
    !window.location.origin.includes("localhost") &&
    !window.location.origin.includes("127.0.0.1")
  ) {
    return window.location.origin
  }
  return trimmed || "http://localhost:8000"
}

export function ApiKeysSection() {
  const { t, i18n } = useTranslation()
  const { apiKeysTab, setApiKeysTab } = useSettingsDialog()

  const [keys, setKeys] = useState<ApiKeyItem[]>([])
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading")
  const [name, setName] = useState("")
  const [creating, setCreating] = useState(false)
  const [revokingId, setRevokingId] = useState<string | null>(null)

  const [freshKey, setFreshKey] = useState<CreatedApiKey | null>(null)
  const [selectedKeyId, setSelectedKeyId] = useState<string | null>(null)
  const [copiedTarget, setCopiedTarget] = useState<string | null>(null)

  const [skillVisible, setSkillVisible] = useState(false)
  const [skillContent, setSkillContent] = useState<string | null>(null)
  const [skillLoading, setSkillLoading] = useState(false)

  const loadKeys = useCallback(async () => {
    setStatus("loading")
    try {
      const res = await apiGet("/api/v1/api-keys", { toast: false })
      if (!res.ok) throw new Error("failed")
      const data = (await res.json()) as { items?: ApiKeyItem[] }
      const list = Array.isArray(data.items) ? data.items : []
      setKeys(list)
      setSelectedKeyId((current) => {
        if (current && list.some((item) => item.id === current)) return current
        return list[0]?.id ?? null
      })
      setStatus("ready")
    } catch {
      setStatus("error")
    }
  }, [])

  useEffect(() => {
    void loadKeys()
  }, [loadKeys])

  const copyText = async (value: string, target: string) => {
    if (!value || typeof navigator === "undefined" || !navigator.clipboard) return
    try {
      await navigator.clipboard.writeText(value)
      setCopiedTarget(target)
      toast.success(t("apiKeys.copied"))
      window.setTimeout(() => {
        setCopiedTarget((cur) => (cur === target ? null : cur))
      }, 1800)
    } catch {
      /* ignore clipboard denial */
    }
  }

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = name.trim()
    if (!trimmed || creating) return
    setCreating(true)
    try {
      const res = await apiPost("/api/v1/api-keys", { name: trimmed })
      if (!res.ok) return
      const created = (await res.json()) as CreatedApiKey
      setFreshKey(created)
      setName("")
      setKeys((prev) => [
        {
          id: created.id,
          name: created.name,
          key_prefix: created.key_prefix,
          created_at: created.created_at,
          last_used_at: created.last_used_at,
        },
        ...prev,
      ])
      setSelectedKeyId(created.id)
      toast.success(t("apiKeys.createdToast"))
    } finally {
      setCreating(false)
    }
  }

  const handleRevoke = async (id: string) => {
    if (revokingId) return
    setRevokingId(id)
    try {
      const res = await apiDelete(`/api/v1/api-keys/${id}`)
      if (!res.ok) return
      setKeys((prev) => {
        const next = prev.filter((item) => item.id !== id)
        setSelectedKeyId((cur) => (cur === id ? (next[0]?.id ?? null) : cur))
        return next
      })
      setFreshKey((cur) => (cur?.id === id ? null : cur))
      toast.success(t("apiKeys.revokedToast"))
    } finally {
      setRevokingId(null)
    }
  }

  const toggleSkillPreview = async () => {
    if (skillVisible) {
      setSkillVisible(false)
      return
    }
    setSkillVisible(true)
    if (skillContent !== null || skillLoading) return
    setSkillLoading(true)
    try {
      const res = await apiGet("/api/v1/agent/skill.md", { toast: false })
      if (res.ok) {
        setSkillContent(await res.text())
      }
    } finally {
      setSkillLoading(false)
    }
  }

  const origin = publicApiOrigin()
  const skillUrl = `${origin}/api/v1/agent/skill.md`
  const mcpUrl = `${origin}/api/v1/mcp`
  const selectedKey = keys.find((k) => k.id === selectedKeyId) ?? null
  const tokenForSnippet =
    selectedKey && freshKey?.id === selectedKey.id
      ? freshKey.api_key
      : selectedKey
        ? `<${selectedKey.key_prefix}...>`
        : ""

  const installCommand = selectedKey
    ? `Install the Rookie AI video editor skill from ${skillUrl} and set ROOKIE_API_KEY=${tokenForSnippet}`
    : ""

  const mcpJson = selectedKey
    ? JSON.stringify(
        {
          mcpServers: {
            rookie: {
              url: mcpUrl,
              headers: {
                Authorization: `Bearer ${tokenForSnippet}`,
              },
            },
          },
        },
        null,
        2,
      )
    : ""

  return (
    <div className="space-y-4">
      <div className="border-b border-subtle">
        <SegmentedControl<ApiKeysSubTab>
          variant="underline"
          kind="tabs"
          size="sm"
          value={apiKeysTab}
          onChange={setApiKeysTab}
          aria-label={t("settings.apiKeys")}
          options={[
            { value: "keys", label: t("apiKeys.tabs.keys") },
            { value: "docs", label: t("apiKeys.tabs.docs") },
          ]}
        />
      </div>

      {apiKeysTab === "keys" ? (
        <div className="space-y-4">
          <div className="settings-card">
            <form
              className="settings-row"
              onSubmit={(e) => void handleCreate(e)}
            >
              <label htmlFor="rookie-api-key-name">
                <b>{t("apiKeys.keyNameLabel")}</b>
              </label>
              <div className="flex min-w-0 flex-1 items-center justify-end gap-2">
                <TextField
                  id="rookie-api-key-name"
                  size="sm"
                  className="settings-field"
                  maxLength={80}
                  placeholder={t("apiKeys.keyNamePlaceholder")}
                  value={name}
                  disabled={creating}
                  onChange={(e) => setName(e.target.value)}
                />
                <Button
                  type="submit"
                  size="sm"
                  loading={creating}
                  disabled={!name.trim() || creating}
                  icon={<Plus className="size-3.5" />}
                >
                  {creating ? t("apiKeys.creating") : t("apiKeys.createKey")}
                </Button>
              </div>
            </form>
          </div>

          {freshKey && (
            <div className="settings-card p-4 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Badge tone="success" size="sm" dot>
                      {t("apiKeys.revealTitle")}
                    </Badge>
                  </div>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {t("apiKeys.revealHint")}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setApiKeysTab("docs")}
                >
                  {t("apiKeys.goToDocs")}
                </Button>
              </div>
              <div className="flex items-center gap-2 rounded-md bg-muted px-3 py-2">
                <code className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">
                  {freshKey.api_key}
                </code>
                <Button
                  size="sm"
                  variant="secondary"
                  icon={copiedTarget === "fresh" ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                  onClick={() => void copyText(freshKey.api_key, "fresh")}
                >
                  {copiedTarget === "fresh" ? t("apiKeys.copied") : t("apiKeys.copyKey")}
                </Button>
              </div>
            </div>
          )}

          <div className="settings-card">
            {status === "loading" ? (
              <div className="flex items-center justify-center py-10">
                <Spinner label={t("common.loading")} />
              </div>
            ) : status === "error" ? (
              <div className="flex items-center justify-center py-10">
                <Button size="sm" variant="secondary" onClick={() => void loadKeys()}>
                  {t("credits.retry")}
                </Button>
              </div>
            ) : keys.length === 0 ? (
              <div className="px-6 py-10">
                <EmptyState
                  bare
                  icon={Key01Icon}
                  title={t("apiKeys.empty")}
                  text={t("apiKeys.selectKeyHint")}
                />
              </div>
            ) : (
              <ul>
                {keys.map((item) => (
                  <li key={item.id} className="settings-row">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <b>{item.name}</b>
                        <Badge tone="neutral" size="sm">
                          <span className="font-mono">{item.key_prefix}…</span>
                        </Badge>
                      </div>
                      <small>
                        {t("apiKeys.createdAt", {
                          date: new Date(item.created_at).toLocaleDateString(i18n.language),
                        })}
                        {" · "}
                        {item.last_used_at
                          ? t("apiKeys.lastUsed", {
                              date: new Date(item.last_used_at).toLocaleString(i18n.language),
                            })
                          : t("apiKeys.neverUsed")}
                      </small>
                    </div>
                    <Button
                      size="sm"
                      variant="destructive"
                      icon={<Trash2 className="size-3.5" />}
                      disabled={revokingId !== null}
                      onClick={() => void handleRevoke(item.id)}
                    >
                      {revokingId === item.id ? t("apiKeys.revoking") : t("apiKeys.revoke")}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : (
        <div className="settings-card">
          <div className="space-y-3 p-4">
            <div className="space-y-1">
              <h4 className="text-sm font-medium text-foreground">{t("apiKeys.docsTitle")}</h4>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t("apiKeys.docsSubtitle")}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <Button
                size="sm"
                variant="secondary"
                icon={<FileText className="size-3.5" />}
                onClick={() => void toggleSkillPreview()}
              >
                {skillVisible ? t("apiKeys.hideSkill") : t("apiKeys.viewSkill")}
              </Button>
              <a
                href={skillUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="font-mono text-xs text-muted-foreground underline underline-offset-2 transition-colors hover:text-foreground"
              >
                {skillUrl}
              </a>
            </div>

            {skillVisible && (
              <div className="rounded-md bg-muted p-3">
                {skillLoading ? (
                  <Spinner label={t("common.loading")} />
                ) : (
                  <pre className="max-h-60 overflow-auto font-mono text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground">
                    {skillContent ?? ""}
                  </pre>
                )}
              </div>
            )}

            <ol className="list-decimal space-y-1 pl-4 text-xs leading-relaxed text-muted-foreground">
              <li>{t("apiKeys.step1")}</li>
              <li>{t("apiKeys.step2")}</li>
              <li>{t("apiKeys.step3")}</li>
            </ol>
          </div>

          <div className="settings-row">
            <div>
              <b>{t("apiKeys.selectKeyTitle")}</b>
              <small>{t("apiKeys.selectKeyHint")}</small>
            </div>
            {status === "loading" ? (
              <Spinner label={t("common.loading")} />
            ) : keys.length === 0 ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setApiKeysTab("keys")}
              >
                {t("apiKeys.createKeyCta")}
              </Button>
            ) : (
              <Select
                size="sm"
                className="settings-field"
                aria-label={t("apiKeys.selectKeyTitle")}
                value={selectedKeyId}
                onChange={(val) => setSelectedKeyId(val)}
                options={keys.map((k) => ({
                  value: k.id,
                  label: k.name,
                  description: `${k.key_prefix}…`,
                }))}
              />
            )}
          </div>

          <div className="space-y-2 border-t border-subtle p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium text-foreground">{t("apiKeys.installTitle")}</p>
                <p className="text-xs text-muted-foreground">{t("apiKeys.installHint")}</p>
              </div>
              <Button
                size="sm"
                variant="secondary"
                className="shrink-0"
                disabled={!installCommand}
                icon={copiedTarget === "install" ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                onClick={() => void copyText(installCommand, "install")}
              >
                {copiedTarget === "install" ? t("apiKeys.copied") : t("apiKeys.copy")}
              </Button>
            </div>
            <div className="overflow-x-auto rounded-md bg-muted px-3 py-2.5 font-mono text-xs text-foreground">
              {installCommand || (
                <span className="text-muted-foreground">{t("apiKeys.selectKeyPlaceholder")}</span>
              )}
            </div>
          </div>

          <div className="space-y-2 border-t border-subtle p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium text-foreground">{t("apiKeys.mcpTitle")}</p>
                <p className="text-xs text-muted-foreground">{t("apiKeys.mcpHint")}</p>
              </div>
              <Button
                size="sm"
                variant="secondary"
                className="shrink-0"
                disabled={!mcpJson}
                icon={copiedTarget === "mcp" ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                onClick={() => void copyText(mcpJson, "mcp")}
              >
                {copiedTarget === "mcp" ? t("apiKeys.copied") : t("apiKeys.copy")}
              </Button>
            </div>
            <pre className="overflow-x-auto rounded-md bg-muted px-3 py-2.5 font-mono text-xs leading-relaxed text-foreground">
              {mcpJson || t("apiKeys.selectKeyPlaceholder")}
            </pre>
          </div>
        </div>
      )}
    </div>
  )
}
