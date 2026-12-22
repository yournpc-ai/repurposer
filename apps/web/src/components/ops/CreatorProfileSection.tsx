import { useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge-clean"
import { StudioSidePanelPortal } from "@/components/StudioSidePanelContext"
import { Button } from "@/components/ui/button-clean"
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card-clean"
import { Checkbox } from "@/components/ui/checkbox-clean"
import { Dialog } from "@/components/ui/dialog-clean"
import { EmptyState } from "@/components/ui/empty-state-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import {
  Check,
  CheckCircle2,
  Lock,
  Pencil,
  Plus,
  Trash2,
  TriangleAlert,
  User,
} from "@/components/ui/icons"
import { Switch } from "@/components/ui/switch-clean"
import { TextArea } from "@/components/ui/text-area-clean"
import { TextField } from "@/components/ui/text-field-clean"
import {
  SOCIAL_PLATFORM_CATALOG,
  parseTagsInput,
  type DesktopCreatorProfile,
  type DesktopOpsBridge,
  type SocialPlatformId,
} from "@/lib/opsTypes"
import { cn } from "@/lib/utils"

interface CreatorProfileSectionProps {
  ops: DesktopOpsBridge
  profiles: DesktopCreatorProfile[]
  activeProfileId: string | null
  onChanged: () => Promise<void> | void
}

interface ProfileFormState {
  id?: string
  name: string
  niche: string
  targetAudience: string
  toneRules: string
  ctaGoal: string
  keywordsText: string
  primaryPlatforms: SocialPlatformId[]
  isDefault: boolean
}

interface GuardrailFlags {
  aiDisclosure: boolean
  lengthLimit: boolean
  noHype: boolean
}

interface GuardrailIssue {
  id: string
  severity: "danger" | "warning"
  message: string
}

const GUARDRAILS_STORAGE_KEY = "rookie.ops.guardrails.v1"

const DEFAULT_GUARDRAILS: GuardrailFlags = {
  aiDisclosure: true,
  lengthLimit: true,
  noHype: true,
}

const HYPE_PATTERN = /100%|绝对第一|全网最强|guaranteed|best ever|必火/gi
const AI_DISCLOSURE_PATTERN = /ai[\s-]*(generated|assisted|created|创作|生成|声明|标注)|aigc|人工智能/i

const DEFAULT_FORM: ProfileFormState = {
  name: "",
  niche: "",
  targetAudience: "",
  toneRules: "",
  ctaGoal: "",
  keywordsText: "",
  primaryPlatforms: ["xiaohongshu", "douyin", "youtube", "x"],
  isDefault: false,
}

function loadGuardrails(): GuardrailFlags {
  if (typeof window === "undefined") return DEFAULT_GUARDRAILS
  try {
    const raw = window.localStorage.getItem(GUARDRAILS_STORAGE_KEY)
    if (!raw) return DEFAULT_GUARDRAILS
    const parsed = JSON.parse(raw) as Partial<GuardrailFlags>
    return {
      aiDisclosure:
        typeof parsed.aiDisclosure === "boolean"
          ? parsed.aiDisclosure
          : DEFAULT_GUARDRAILS.aiDisclosure,
      lengthLimit:
        typeof parsed.lengthLimit === "boolean"
          ? parsed.lengthLimit
          : DEFAULT_GUARDRAILS.lengthLimit,
      noHype:
        typeof parsed.noHype === "boolean"
          ? parsed.noHype
          : DEFAULT_GUARDRAILS.noHype,
    }
  } catch {
    return DEFAULT_GUARDRAILS
  }
}

export function CreatorProfileSection({
  ops,
  profiles,
  activeProfileId,
  onChanged,
}: CreatorProfileSectionProps) {
  const { t, i18n } = useTranslation()
  const isZh = i18n.language.startsWith("zh")

  const [guardrails, setGuardrails] = useState<GuardrailFlags>(() => loadGuardrails())
  const [testCopy, setTestCopy] = useState("")
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null)

  const [modalOpen, setModalOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [form, setForm] = useState<ProfileFormState>(DEFAULT_FORM)

  useEffect(() => {
    if (typeof window === "undefined") return
    try {
      window.localStorage.setItem(GUARDRAILS_STORAGE_KEY, JSON.stringify(guardrails))
    } catch {
      // ignore storage quota errors
    }
  }, [guardrails])

  const effectiveSelectedProfileId = useMemo(() => {
    if (profiles.length === 0) return null
    if (selectedProfileId && profiles.some((p) => p.id === selectedProfileId)) {
      return selectedProfileId
    }
    if (activeProfileId && profiles.some((p) => p.id === activeProfileId)) {
      return activeProfileId
    }
    return (profiles.find((p) => p.isDefault) ?? profiles[0])!.id
  }, [activeProfileId, profiles, selectedProfileId])

  const selectedProfile = useMemo(
    () => profiles.find((p) => p.id === effectiveSelectedProfileId) ?? null,
    [effectiveSelectedProfileId, profiles],
  )

  const guardrailIssues = useMemo<GuardrailIssue[]>(() => {
    const trimmed = testCopy.trim()
    if (!trimmed) return []
    const issues: GuardrailIssue[] = []
    const firstLine = trimmed.split(/\r?\n/)[0]?.trim() ?? ""

    if (guardrails.lengthLimit) {
      if (firstLine.length > 16) {
        issues.push({
          id: "len-channels",
          severity: "warning",
          message: isZh
            ? `首行标题 ${firstLine.length} 字，超出视频号 16 字上限`
            : `First line is ${firstLine.length} chars (WeChat Channels cap: 16).`,
        })
      }
      if (firstLine.length > 20) {
        issues.push({
          id: "len-xhs",
          severity: "warning",
          message: isZh
            ? `首行标题 ${firstLine.length} 字，超出小红书 20 字上限`
            : `First line is ${firstLine.length} chars (Xiaohongshu cap: 20).`,
        })
      }
      if (firstLine.length > 30) {
        issues.push({
          id: "len-douyin",
          severity: "danger",
          message: isZh
            ? `首行标题 ${firstLine.length} 字，超出抖音 30 字上限`
            : `First line is ${firstLine.length} chars (Douyin cap: 30).`,
        })
      }
      if (trimmed.length > 280) {
        issues.push({
          id: "len-x",
          severity: "warning",
          message: isZh
            ? `全文 ${trimmed.length} 字，超出 X 280 字符上限`
            : `Full copy is ${trimmed.length} chars (X cap: 280).`,
        })
      }
    }

    if (guardrails.noHype) {
      const matches = Array.from(new Set(trimmed.match(HYPE_PATTERN) ?? []))
      if (matches.length > 0) {
        issues.push({
          id: "no-hype",
          severity: "danger",
          message: isZh
            ? `检测到夸张承诺词：${matches.join("、")}`
            : `Exaggerated claim detected: ${matches.join(", ")}.`,
        })
      }
    }

    if (guardrails.aiDisclosure && !AI_DISCLOSURE_PATTERN.test(trimmed)) {
      issues.push({
        id: "ai-disclosure",
        severity: "warning",
        message: isZh
          ? "未检测到 AI 辅助创作声明，建议在发布包中保留标注"
          : "No AI disclosure mention found — keep the AI-assisted label enabled before publishing.",
      })
    }

    return issues
  }, [guardrails, isZh, testCopy])

  const openCreateModal = () => {
    setForm({ ...DEFAULT_FORM, isDefault: profiles.length === 0 })
    setModalOpen(true)
  }

  const openEditModal = (profile: DesktopCreatorProfile) => {
    setForm({
      id: profile.id,
      name: profile.name,
      niche: profile.niche,
      targetAudience: profile.targetAudience,
      toneRules: profile.toneRules,
      ctaGoal: profile.ctaGoal,
      keywordsText: profile.keywords.join(", "),
      primaryPlatforms: [...profile.primaryPlatforms],
      isDefault: profile.isDefault,
    })
    setModalOpen(true)
  }

  const togglePlatform = (platformId: SocialPlatformId) => {
    setForm((prev) => ({
      ...prev,
      primaryPlatforms: prev.primaryPlatforms.includes(platformId)
        ? prev.primaryPlatforms.filter((id) => id !== platformId)
        : [...prev.primaryPlatforms, platformId],
    }))
  }

  const handleSave = async () => {
    if (!form.name.trim()) {
      toast.error(t("ops.profiles.nameRequired"))
      return
    }
    setSaving(true)
    try {
      await ops.upsertProfile({
        id: form.id,
        name: form.name.trim(),
        niche: form.niche.trim(),
        targetAudience: form.targetAudience.trim(),
        toneRules: form.toneRules.trim(),
        ctaGoal: form.ctaGoal.trim(),
        keywords: parseTagsInput(form.keywordsText),
        primaryPlatforms: form.primaryPlatforms,
        isDefault: form.isDefault,
      })
      toast.success(t("ops.profiles.saved"))
      setModalOpen(false)
      await onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setSaving(false)
    }
  }

  const handleSetDefault = async (profile: DesktopCreatorProfile) => {
    setBusyId(profile.id)
    try {
      await ops.setDefaultProfile(profile.id)
      toast.success(t("ops.profiles.defaultUpdated"))
      await onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setBusyId(null)
    }
  }

  const handleRemove = async (profile: DesktopCreatorProfile) => {
    if (profile.isBuiltin || profile.id === "preset-rookie-growth") {
      toast.error(t("ops.profiles.removeBuiltinBlocked"))
      return
    }
    setBusyId(profile.id)
    try {
      await ops.removeProfile(profile.id)
      toast.success(t("ops.profiles.removed"))
      await onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setBusyId(null)
    }
  }

  const toggleableRules: Array<{
    key: keyof GuardrailFlags
    name: string
    desc: string
  }> = [
    {
      key: "aiDisclosure",
      name: t("ops.profiles.ruleAiDisclosureName"),
      desc: t("ops.profiles.ruleAiDisclosureDesc"),
    },
    {
      key: "lengthLimit",
      name: t("ops.profiles.ruleLengthLimitName"),
      desc: t("ops.profiles.ruleLengthLimitDesc"),
    },
    {
      key: "noHype",
      name: t("ops.profiles.ruleNoHypeName"),
      desc: t("ops.profiles.ruleNoHypeDesc"),
    },
  ]

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
      {/* Center Pane: Publishing Guardrails + Creator Profiles */}
      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-5">
        {/* 1. Publishing Guardrails (agent-guardrails inspired) */}
        <section className="flex flex-col gap-3">
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold tracking-tight text-foreground">
              {t("ops.profiles.guardrailsTitle")}
            </h2>
            <p className="mt-0.5 text-[13px] text-muted-foreground">
              {t("ops.profiles.guardrailsDesc")}
            </p>
          </div>

          <Card className="divide-y divide-subtle overflow-hidden p-0">
            {/* Hard Lock Rule: Human-in-the-loop */}
            <div className="flex items-start justify-between gap-4 px-4 py-3.5">
              <div className="flex min-w-0 items-start gap-2.5">
                <span className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                  <Lock className="size-3.5" />
                </span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13px] font-semibold text-foreground">
                      {t("ops.profiles.ruleHumanPublishName")}
                    </span>
                    <Badge tone="success" dot>
                      {t("ops.profiles.guardrailsLocked")}
                    </Badge>
                  </div>
                  <p className="mt-0.5 text-[12px] leading-relaxed text-muted-foreground">
                    {t("ops.profiles.ruleHumanPublishDesc")}
                  </p>
                </div>
              </div>
              <Switch
                size="sm"
                aria-label={t("ops.profiles.ruleHumanPublishName")}
                checked={true}
                disabled
              />
            </div>

            {/* Toggleable Guardrail Rules */}
            {toggleableRules.map((rule) => {
              const enabled = guardrails[rule.key]
              return (
                <div
                  key={rule.key}
                  className="flex items-start justify-between gap-4 px-4 py-3.5 transition-colors hover:bg-muted/20"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-semibold text-foreground">
                        {rule.name}
                      </span>
                      <Badge tone={enabled ? "info" : "neutral"} dot>
                        {enabled
                          ? t("ops.profiles.guardrailsEnforced")
                          : t("ops.profiles.guardrailsMonitor")}
                      </Badge>
                    </div>
                    <p className="mt-0.5 text-[12px] leading-relaxed text-muted-foreground">
                      {rule.desc}
                    </p>
                  </div>
                  <Switch
                    size="sm"
                    aria-label={rule.name}
                    checked={enabled}
                    onChange={(e) =>
                      setGuardrails((prev) => ({
                        ...prev,
                        [rule.key]: e.target.checked,
                      }))
                    }
                  />
                </div>
              )
            })}
          </Card>
        </section>

        {/* 2. Creator Profiles */}
        <section className="flex flex-col gap-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold tracking-tight text-foreground">
                {t("ops.profiles.title")}
              </h2>
              <p className="mt-0.5 text-[13px] text-muted-foreground">
                {t("ops.profiles.desc")}
              </p>
            </div>
            <Button
              variant="primary"
              size="sm"
              icon={<Plus className="size-3.5" />}
              onClick={openCreateModal}
            >
              {t("ops.profiles.newProfile")}
            </Button>
          </div>

          {profiles.length === 0 ? (
            <EmptyState
              icon={<User className="size-6" />}
              title={t("ops.profiles.emptyTitle")}
              text={t("ops.profiles.emptyText")}
              action={
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<Plus className="size-3.5" />}
                  onClick={openCreateModal}
                >
                  {t("ops.profiles.newProfile")}
                </Button>
              }
            />
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {profiles.map((profile) => {
                const isBuiltin = Boolean(
                  profile.isBuiltin || profile.id === "preset-rookie-growth",
                )
                const isSelected = effectiveSelectedProfileId === profile.id
                return (
                  <Card
                    key={profile.id}
                    interactive
                    selected={isSelected}
                    className="cursor-pointer"
                    onClick={() => setSelectedProfileId(profile.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault()
                        setSelectedProfileId(profile.id)
                      }
                    }}
                    tabIndex={0}
                  >
                    <CardHeader
                      title={
                        <span className="flex flex-wrap items-center gap-2">
                          <span>{profile.name}</span>
                          {isBuiltin ? (
                            <Badge tone="purple">{t("ops.profiles.builtinBadge")}</Badge>
                          ) : null}
                          {profile.isDefault ? (
                            <Badge tone="success" dot>
                              {t("ops.profiles.defaultBadge")}
                            </Badge>
                          ) : null}
                        </span>
                      }
                      description={profile.niche || undefined}
                      action={
                        <div className="flex items-center gap-1">
                          <IconButton
                            variant="ghost"
                            size="sm"
                            icon={<Pencil className="size-3.5" />}
                            label={t("ops.profiles.editProfile")}
                            onClick={(e) => {
                              e.stopPropagation()
                              openEditModal(profile)
                            }}
                          />
                          {!isBuiltin ? (
                            <IconButton
                              variant="ghost"
                              size="sm"
                              disabled={busyId === profile.id}
                              icon={<Trash2 className="size-3.5" />}
                              label={t("common.delete")}
                              onClick={(e) => {
                                e.stopPropagation()
                                void handleRemove(profile)
                              }}
                            />
                          ) : null}
                        </div>
                      }
                    />

                    <CardContent className="flex flex-col gap-2 text-[12px]">
                      {profile.targetAudience ? (
                        <p className="line-clamp-1 text-muted-foreground">
                          <span className="font-medium text-foreground/80">
                            {t("ops.profiles.audienceMeta")}:{" "}
                          </span>
                          {profile.targetAudience}
                        </p>
                      ) : null}
                      {profile.primaryPlatforms.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {profile.primaryPlatforms.slice(0, 4).map((pid) => (
                            <Badge key={pid} tone="info">
                              {t(`ops.platforms.${pid}`)}
                            </Badge>
                          ))}
                          {profile.primaryPlatforms.length > 4 ? (
                            <Badge tone="neutral">
                              {`+${profile.primaryPlatforms.length - 4}`}
                            </Badge>
                          ) : null}
                        </div>
                      ) : null}
                    </CardContent>

                    {!profile.isDefault ? (
                      <CardFooter className="flex items-center justify-end gap-2">
                        <Button
                          variant="secondary"
                          size="sm"
                          loading={busyId === profile.id}
                          icon={<Check className="size-3.5" />}
                          onClick={(e) => {
                            e.stopPropagation()
                            void handleSetDefault(profile)
                          }}
                        >
                          {t("ops.profiles.setDefault")}
                        </Button>
                      </CardFooter>
                    ) : null}
                  </Card>
                )
              })}
            </div>
          )}
        </section>
      </div>

      {/* Right Persistent Inspector: Live Copy Guardrail Tester + Profile Inspector */}
      <StudioSidePanelPortal fallbackClassName="lg:w-[400px] xl:w-[430px]">
        <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4">
          {/* 1. Live Copy Guardrail Tester */}
          <Card className="flex shrink-0 flex-col gap-3">
            <CardHeader
              title={t("ops.profiles.testerTitle")}
              description={t("ops.profiles.testerDesc")}
            />
            <CardContent className="flex flex-col gap-3">
              <TextArea
                placeholder={t("ops.profiles.testerPlaceholder")}
                minRows={3}
                maxRows={8}
                value={testCopy}
                onChange={(e) => setTestCopy(e.target.value)}
              />

              {testCopy.trim() ? (
                guardrailIssues.length === 0 ? (
                  <div className="flex items-center gap-2 rounded-lg border border-emerald-500/25 bg-emerald-500/[0.06] px-3 py-2">
                    <CheckCircle2 className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    <Badge tone="success" dot>
                      {t("ops.profiles.testerPass")}
                    </Badge>
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center gap-2">
                      <TriangleAlert className="size-3.5 text-amber-500" />
                      <Badge
                        tone={
                          guardrailIssues.some((i) => i.severity === "danger")
                            ? "danger"
                            : "warning"
                        }
                        dot
                      >
                        {t("ops.profiles.testerWarnings", {
                          count: guardrailIssues.length,
                        })}
                      </Badge>
                    </div>
                    <div className="flex flex-col gap-1.5">
                      {guardrailIssues.map((issue) => (
                        <div
                          key={issue.id}
                          className={cn(
                            "rounded-lg border px-2.5 py-2 text-[12px] leading-snug",
                            issue.severity === "danger"
                              ? "border-destructive/30 bg-destructive/[0.05] text-foreground"
                              : "border-amber-500/30 bg-amber-500/[0.06] text-foreground/90",
                          )}
                        >
                          {issue.message}
                        </div>
                      ))}
                    </div>
                  </div>
                )
              ) : null}
            </CardContent>
          </Card>

          {/* 2. Selected Profile Inspector Card */}
          {selectedProfile ? (
            <Card className="flex shrink-0 flex-col gap-3">
              <CardHeader
                title={selectedProfile.name}
                description={selectedProfile.niche || undefined}
                action={
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<Pencil className="size-3.5" />}
                    onClick={() => openEditModal(selectedProfile)}
                  >
                    {t("ops.profiles.editProfile")}
                  </Button>
                }
              />
              <CardContent className="flex flex-col gap-3 text-[12.5px]">
                {selectedProfile.targetAudience ? (
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                      {t("ops.profiles.audienceMeta")}
                    </p>
                    <p className="mt-1 leading-relaxed text-foreground/90">
                      {selectedProfile.targetAudience}
                    </p>
                  </div>
                ) : null}

                {selectedProfile.toneRules ? (
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                      {t("ops.profiles.toneMeta")}
                    </p>
                    <p className="mt-1 leading-relaxed text-foreground/90">
                      {selectedProfile.toneRules}
                    </p>
                  </div>
                ) : null}

                {selectedProfile.ctaGoal ? (
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                      {t("ops.profiles.ctaMeta")}
                    </p>
                    <p className="mt-1 leading-relaxed text-foreground/90">
                      {selectedProfile.ctaGoal}
                    </p>
                  </div>
                ) : null}

                {selectedProfile.keywords.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {selectedProfile.keywords.map((kw) => (
                      <Badge key={kw} tone="neutral">
                        {kw}
                      </Badge>
                    ))}
                  </div>
                ) : null}

                {selectedProfile.primaryPlatforms.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {selectedProfile.primaryPlatforms.map((pid) => (
                      <Badge key={pid} tone="info">
                        {t(`ops.platforms.${pid}`)}
                      </Badge>
                    ))}
                  </div>
                ) : null}
              </CardContent>
              {!selectedProfile.isDefault ? (
                <CardFooter className="flex items-center justify-end gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={busyId === selectedProfile.id}
                    icon={<Check className="size-3.5" />}
                    onClick={() => void handleSetDefault(selectedProfile)}
                  >
                    {t("ops.profiles.setDefault")}
                  </Button>
                </CardFooter>
              ) : null}
            </Card>
          ) : null}
        </div>
      </StudioSidePanelPortal>

      <Dialog
        open={modalOpen}
        onOpenChange={setModalOpen}
        size="lg"
        title={form.id ? t("ops.profiles.modalEditTitle") : t("ops.profiles.modalCreateTitle")}
        description={t("ops.profiles.modalDesc")}
        closeLabel={t("common.close")}
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button variant="secondary" size="sm" onClick={() => setModalOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={saving}
              onClick={() => void handleSave()}
            >
              {t("common.save")}
            </Button>
          </div>
        }
      >
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <TextField
              label={t("ops.profiles.nameLabel")}
              placeholder={t("ops.profiles.namePlaceholder")}
              value={form.name}
              onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
            />
            <TextField
              label={t("ops.profiles.nicheLabel")}
              placeholder={t("ops.profiles.nichePlaceholder")}
              value={form.niche}
              onChange={(e) => setForm((p) => ({ ...p, niche: e.target.value }))}
            />
          </div>

          <TextField
            label={t("ops.profiles.audienceLabel")}
            placeholder={t("ops.profiles.audiencePlaceholder")}
            value={form.targetAudience}
            onChange={(e) => setForm((p) => ({ ...p, targetAudience: e.target.value }))}
          />

          <TextArea
            label={t("ops.profiles.toneLabel")}
            placeholder={t("ops.profiles.tonePlaceholder")}
            minRows={2}
            maxRows={5}
            value={form.toneRules}
            onChange={(e) => setForm((p) => ({ ...p, toneRules: e.target.value }))}
          />

          <TextField
            label={t("ops.profiles.ctaLabel")}
            placeholder={t("ops.profiles.ctaPlaceholder")}
            value={form.ctaGoal}
            onChange={(e) => setForm((p) => ({ ...p, ctaGoal: e.target.value }))}
          />

          <TextField
            label={t("ops.profiles.keywordsLabel")}
            placeholder={t("ops.profiles.keywordsPlaceholder")}
            hint={t("ops.profiles.keywordsHint")}
            value={form.keywordsText}
            onChange={(e) => setForm((p) => ({ ...p, keywordsText: e.target.value }))}
          />

          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-foreground">
              {t("ops.profiles.platformsLabel")}
            </span>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {SOCIAL_PLATFORM_CATALOG.map((platform) => (
                <Checkbox
                  key={platform.id}
                  variant="card"
                  label={t(`ops.platforms.${platform.id}`)}
                  checked={form.primaryPlatforms.includes(platform.id)}
                  onChange={() => togglePlatform(platform.id)}
                />
              ))}
            </div>
          </div>

          <Switch
            placement="end"
            label={t("ops.profiles.isDefaultLabel")}
            checked={form.isDefault}
            onChange={(e) => setForm((p) => ({ ...p, isDefault: e.target.checked }))}
          />
        </div>
      </Dialog>
    </div>
  )
}
