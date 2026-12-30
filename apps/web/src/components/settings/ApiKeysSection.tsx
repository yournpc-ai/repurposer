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
import { Loading, Skeleton } from "@/components/ui/skeleton-clean"
import { TextField } from "@/components/ui/text-field-clean"
import { publicApiOrigin, rookieMcpConfig } from "@/lib/mcpConfig"
import { apiDelete, apiGet, apiPost } from "@/lib/api"
import { useSettingsDialog, type ApiKeysSubTab } from "./settings-dialog-context"
import { SettingsCardRowsSkeleton, SkillPreviewSkeleton } from "./SettingsSkeletons"

interface ApiKeyItem {
  mcp_project_id?: string | null
  id: string
  name: string
  key_prefix: string
  created_at: string
  last_used_at: string | null
}

interface CreatedApiKey extends ApiKeyItem {
  api_key: string
}

export function ApiKeysSection() {
  const { t, i18n } = useTranslation()
  const { apiKeysTab, setApiKeysTab } = useSettingsDialog()

  const [keys, setKeys] = useState<ApiKeyItem[]>([])
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading")
  const [access, setAccess] = useState("account")
  const [project, setProject] = useState("new")
  const [projects, setProjects] = useState<{ id: string; title: string }[]>([])
  const [projectsLoaded, setProjectsLoaded] = useState(false)
  const [projectsLoading, setProjectsLoading] = useState(false)
  const projectOnly = access !== "account"
  useEffect(() => {
    if (!projectOnly || apiKeysTab !== "keys") return
    let active = true
    if (!projectsLoaded) setProjectsLoading(true)
    void apiGet("/api/v1/projects?include_thumbnail=false").then(async (res) => {
      if (!res.ok) return
      const items = await res.json()
      if (active && Array.isArray(items)) {
        // Keep an empty project just created here until its first edit makes it listable.
        setProjects((prev) => [...items, ...prev.filter((p) => !items.some((item) => item.id === p.id))])
        if (items.length > 0) {
          setProject((cur) => (cur === "new" ? items[0].id : cur))
        }
      }
    }).catch(() => {}).finally(() => {
      if (active) {
        setProjectsLoaded(true)
        setProjectsLoading(false)
      }
    })
    return () => { active = false }
  }, [projectOnly, apiKeysTab, projectsLoaded])
  const [name, setName] = useState("")
  const [creating, setCreating] = useState(false)
  const [revokingId, setRevokingId] = useState<string | null>(null)

  const [freshKey, setFreshKey] = useState<CreatedApiKey | null>(null)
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
      let projectId = project
      if (projectOnly && projectId === "new") {
        const response = await apiPost("/api/v1/projects", { title: trimmed, language: i18n.language })
        if (!response.ok) return
        const createdProject = await response.json()
        projectId = createdProject.id
        setProjects((prev) => [createdProject, ...prev.filter((p) => p.id !== projectId)])
        setProject(projectId)
      }
      const res = await apiPost("/api/v1/api-keys", {
        name: trimmed,
        ...(projectOnly ? { mcp_project_id: projectId } : {}),
      })
      if (!res.ok) return
      const created = (await res.json()) as CreatedApiKey
      setFreshKey(created)
      setName("")
      setKeys((prev) => [
        {
          mcp_project_id: created.mcp_project_id,
          id: created.id,
          name: created.name,
          key_prefix: created.key_prefix,
          created_at: created.created_at,
          last_used_at: created.last_used_at,
        },
        ...prev,
      ])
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
      setKeys((prev) => prev.filter((item) => item.id !== id))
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
  const installCommand = t("apiKeys.installPrompt", { skillUrl, mcpUrl: `${origin}/api/v1/mcp` })
  const mcpJson = rookieMcpConfig(origin)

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
            <div className="grid gap-3 p-4">
              <Select
                label={t("apiKeys.scope")}
                disabled={creating}
                value={access}
                onChange={(value) => { setAccess(value); setFreshKey(null) }}
                options={[
                  { value: "account", label: t("apiKeys.account") },
                  { value: "project", label: t("apiKeys.projectAccess") },
                ]}
              />
              {projectOnly && (
                projectsLoading ? (
                  <Loading label={t("common.loading")} className="space-y-1.5">
                    <Skeleton line width={56} height={11} />
                    <Skeleton width="100%" height={36} radius={8} />
                  </Loading>
                ) : (
                  <Select
                    disabled={creating}
                    label={t("apiKeys.project")}
                    value={project}
                    onChange={(value) => { setProject(value); setFreshKey(null) }}
                    options={[
                      ...projects.map((p) => ({ value: p.id, label: p.title, description: p.id })),
                      { value: "new", label: t("conversations.newProject") },
                    ]}
                  />
                )
              )}
              <p className="text-xs leading-relaxed text-muted-foreground">
                {projectOnly ? t("apiKeys.projectHint") : t("apiKeys.accountHint")}
              </p>
            </div>
            <form
              className="settings-row"
              onSubmit={(e) => void handleCreate(e)}
            >
              <label htmlFor="rookie-api-key-name">
                <b>{projectOnly && project === "new" ? t("apiKeys.projectName") : t("apiKeys.keyNameLabel")}</b>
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

          {status === "loading" ? (
            <SettingsCardRowsSkeleton
              label={t("common.loading")}
              rows={3}
              hasBadge
              rightControl="button"
            />
          ) : (
            <div className="settings-card">
              {status === "error" ? (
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
                          {item.mcp_project_id && <span className="text-xs text-muted-foreground">
                            {t("apiKeys.projectAccess")}
                          </span>}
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
          )}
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
                  <SkillPreviewSkeleton label={t("common.loading")} />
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
              <li>{t("apiKeys.approval")}</li>
            </ol>
          </div>

          {status === "ready" && (
            <div className="px-4 pb-4">
              <Button size="sm" variant="secondary" onClick={() => { setAccess("project"); setFreshKey(null); setApiKeysTab("keys") }}>
                {t("apiKeys.createKeyCta")}
              </Button>
            </div>
          )}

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
                icon={copiedTarget === "install" ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                onClick={() => void copyText(installCommand, "install")}
              >
                {copiedTarget === "install" ? t("apiKeys.copied") : t("apiKeys.copy")}
              </Button>
            </div>
            <div className="rounded-md bg-muted px-3 py-2.5 font-mono text-xs leading-relaxed text-foreground [overflow-wrap:anywhere]">
              {installCommand}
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
                icon={copiedTarget === "mcp" ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                onClick={() => void copyText(mcpJson, "mcp")}
              >
                {copiedTarget === "mcp" ? t("apiKeys.copied") : t("apiKeys.copy")}
              </Button>
            </div>
            <pre className="overflow-x-auto rounded-md bg-muted px-3 py-2.5 font-mono text-xs leading-relaxed text-foreground">
              {mcpJson}
            </pre>
          </div>
        </div>
      )}
    </div>
  )
}
