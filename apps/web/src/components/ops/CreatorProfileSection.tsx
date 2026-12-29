import { useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge-clean"
import { Button } from "@/components/ui/button-clean"
import { Checkbox } from "@/components/ui/checkbox-clean"
import { Dialog } from "@/components/ui/dialog-clean"
import { EmptyState } from "@/components/ui/empty-state-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import { Lock, Pencil, Plus, Trash2, User } from "@/components/ui/icons"
import { SegmentedControl } from "@/components/ui/segmented-control-clean"
import { Select } from "@/components/ui/select-clean"
import { Switch } from "@/components/ui/switch-clean"
import { TextArea } from "@/components/ui/text-area-clean"
import { TextField } from "@/components/ui/text-field-clean"
import { MarkdownDocEditor } from "@/components/assets/MarkdownDocEditor"
import { listLibraryDocs, type LibraryDocRecord } from "@/lib/libraryDocs"
import {
  SOCIAL_PLATFORM_CATALOG,
  parseTagsInput,
  type DesktopCreatorGuardrailConfig,
  type DesktopCreatorProfile,
  type DesktopGuardrailPolicyMode,
  type DesktopOpsBridge,
  type SocialPlatformId,
} from "@/lib/opsTypes"
import { PlatformIcon } from "@/components/publish/PlatformIcon"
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
  playbookMarkdown: string
  linkedDocIds: string[]
  keywordsText: string
  bannedWordsText: string
  guardrails: DesktopCreatorGuardrailConfig
  primaryPlatforms: SocialPlatformId[]
  isDefault: boolean
}

const DEFAULT_GUARDRAILS: DesktopCreatorGuardrailConfig = {
  aiDisclosure: "enforce",
  lengthLimit: "enforce",
  noHype: "enforce",
}

const DEFAULT_FORM: ProfileFormState = {
  name: "",
  niche: "",
  targetAudience: "",
  toneRules: "",
  ctaGoal: "",
  playbookMarkdown: "",
  linkedDocIds: [],
  keywordsText: "",
  bannedWordsText: "",
  guardrails: { ...DEFAULT_GUARDRAILS },
  primaryPlatforms: ["xiaohongshu", "douyin", "youtube", "x"],
  isDefault: false,
}

function toFormState(profile: DesktopCreatorProfile): ProfileFormState {
  return {
    id: profile.id,
    name: profile.name,
    niche: profile.niche,
    targetAudience: profile.targetAudience,
    toneRules: profile.toneRules,
    ctaGoal: profile.ctaGoal,
    playbookMarkdown: profile.playbookMarkdown ?? "",
    linkedDocIds: [...(profile.linkedDocIds ?? [])],
    keywordsText: profile.keywords.join(", "),
    bannedWordsText: (profile.bannedWords ?? []).join(", "),
    guardrails: {
      ...DEFAULT_GUARDRAILS,
      ...(profile.guardrails ?? {}),
    },
    primaryPlatforms: [...profile.primaryPlatforms],
    isDefault: profile.isDefault,
  }
}

export function CreatorProfileSection({
  ops,
  profiles,
  activeProfileId,
  onChanged,
}: CreatorProfileSectionProps) {
  const { t } = useTranslation()
  const [editingForm, setEditingForm] = useState<ProfileFormState | null>(null)
  const [saving, setSaving] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [libraryDocs, setLibraryDocs] = useState<LibraryDocRecord[]>([])

  useEffect(() => {
    if (!editingForm) return
    let active = true
    void listLibraryDocs().then((docs) => {
      if (active) setLibraryDocs(docs)
    })
    return () => {
      active = false
    }
  }, [Boolean(editingForm)])

  const orderedProfiles = useMemo(
    () =>
      [...profiles].sort(
        (a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name),
      ),
    [profiles],
  )

  useEffect(() => {
    if (editingForm && editingForm.id && !profiles.some((p) => p.id === editingForm.id)) {
      setEditingForm(null)
    }
  }, [editingForm, profiles])

  const openCreate = () => {
    setEditingForm({
      ...DEFAULT_FORM,
      isDefault: profiles.length === 0,
    })
  }

  const openEdit = (profile: DesktopCreatorProfile) => {
    setEditingForm(toFormState(profile))
  }

  const togglePlatform = (platformId: SocialPlatformId) => {
    setEditingForm((prev) => {
      if (!prev) return prev
      const exists = prev.primaryPlatforms.includes(platformId)
      return {
        ...prev,
        primaryPlatforms: exists
          ? prev.primaryPlatforms.filter((id) => id !== platformId)
          : [...prev.primaryPlatforms, platformId],
      }
    })
  }

  const updateGuardrail = (
    key: keyof DesktopCreatorGuardrailConfig,
    mode: DesktopGuardrailPolicyMode,
  ) => {
    setEditingForm((prev) =>
      prev
        ? {
            ...prev,
            guardrails: {
              ...prev.guardrails,
              [key]: mode,
            },
          }
        : prev,
    )
  }

  const handleSave = async () => {
    if (!editingForm) return
    if (!editingForm.name.trim()) {
      toast.error(t("ops.profiles.nameRequired"))
      return
    }
    setSaving(true)
    try {
      await ops.upsertProfile({
        id: editingForm.id,
        name: editingForm.name.trim(),
        niche: editingForm.niche.trim(),
        targetAudience: editingForm.targetAudience.trim(),
        toneRules: editingForm.toneRules.trim(),
        ctaGoal: editingForm.ctaGoal.trim(),
        playbookMarkdown: editingForm.playbookMarkdown.trim(),
        linkedDocIds: editingForm.linkedDocIds,
        keywords: parseTagsInput(editingForm.keywordsText),
        bannedWords: parseTagsInput(editingForm.bannedWordsText),
        guardrails: editingForm.guardrails,
        primaryPlatforms: editingForm.primaryPlatforms,
        isDefault: editingForm.isDefault,
      })
      toast.success(t("ops.profiles.saved"))
      setEditingForm(null)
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
    if (profile.isBuiltin) {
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

  const modeOptions: Array<{ value: DesktopGuardrailPolicyMode; label: string }> = [
    { value: "enforce", label: t("ops.profiles.guardrailsEnforced") },
    { value: "monitor", label: t("ops.profiles.guardrailsMonitor") },
    { value: "off", label: t("common.close") },
  ]

  if (editingForm) {
    return (
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <TextField
            label={t("ops.profiles.nameLabel")}
            placeholder={t("ops.profiles.namePlaceholder")}
            value={editingForm.name}
            onChange={(e) => setEditingForm({ ...editingForm, name: e.target.value })}
          />
          <TextField
            label={t("ops.profiles.nicheLabel")}
            placeholder={t("ops.profiles.nichePlaceholder")}
            value={editingForm.niche}
            onChange={(e) => setEditingForm({ ...editingForm, niche: e.target.value })}
          />
        </div>

        <TextField
          label={t("ops.profiles.audienceLabel")}
          placeholder={t("ops.profiles.audiencePlaceholder")}
          value={editingForm.targetAudience}
          onChange={(e) => setEditingForm({ ...editingForm, targetAudience: e.target.value })}
        />

        <TextArea
          label={t("ops.profiles.toneLabel")}
          placeholder={t("ops.profiles.tonePlaceholder")}
          minRows={2}
          maxRows={4}
          value={editingForm.toneRules}
          onChange={(e) => setEditingForm({ ...editingForm, toneRules: e.target.value })}
        />

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <TextField
            label={t("ops.profiles.ctaLabel")}
            placeholder={t("ops.profiles.ctaPlaceholder")}
            value={editingForm.ctaGoal}
            onChange={(e) => setEditingForm({ ...editingForm, ctaGoal: e.target.value })}
          />
          <TextField
            label={t("ops.profiles.keywordsLabel")}
            placeholder={t("ops.profiles.keywordsPlaceholder")}
            value={editingForm.keywordsText}
            onChange={(e) => setEditingForm({ ...editingForm, keywordsText: e.target.value })}
          />
        </div>

        <TextField
          label={t("ops.v2.bannedWordsLabel")}
          placeholder={t("ops.v2.bannedWordsPlaceholder")}
          hint={t("ops.v2.bannedWordsHint")}
          value={editingForm.bannedWordsText}
          onChange={(e) => setEditingForm({ ...editingForm, bannedWordsText: e.target.value })}
        />

        {/* Channel Operating Playbook (Markdown + Streamdown Live Preview) */}
        <div className="flex flex-col gap-2 border-t border-subtle pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-col gap-0.5">
              <span className="text-xs font-medium text-foreground">
                {t("ops.v2.playbookLabel")}
              </span>
              <span className="text-xs text-muted-foreground">
                {t("ops.v2.playbookHint")}
              </span>
            </div>
            {libraryDocs.length > 0 ? (
              <div className="w-52">
                <Select
                  size="sm"
                  aria-label={t("ops.v2.playbookImportDoc")}
                  placeholder={t("ops.v2.playbookImportDoc")}
                  value=""
                  options={libraryDocs.map((d) => ({ value: d.id, label: d.title }))}
                  onChange={(docId) => {
                    const picked = libraryDocs.find((d) => d.id === docId)
                    if (!picked) return
                    setEditingForm((prev) => {
                      if (!prev) return prev
                      const nextLinked = prev.linkedDocIds.includes(picked.id)
                        ? prev.linkedDocIds
                        : [...prev.linkedDocIds, picked.id]
                      return {
                        ...prev,
                        playbookMarkdown: picked.content,
                        linkedDocIds: nextLinked,
                      }
                    })
                    toast.success(t("ops.v2.playbookImportedToast", { title: picked.title }))
                  }}
                />
              </div>
            ) : null}
          </div>
          <MarkdownDocEditor
            compact
            defaultMode="edit"
            minRows={5}
            maxHeightClassName="max-h-[240px]"
            placeholder={t("ops.v2.playbookPlaceholder")}
            value={editingForm.playbookMarkdown}
            onChange={(next) => setEditingForm({ ...editingForm, playbookMarkdown: next })}
          />
        </div>

        {/* Flat AffectUI agent-permissions Guardrail Rows (Zero Boxed Card) */}
        <div className="flex flex-col gap-1.5 border-y border-subtle py-3">
          <div className="flex items-center justify-between gap-2 pb-1">
            <span className="text-xs font-medium text-muted-foreground">
              {t("ops.profiles.guardrailsTitle")}
            </span>
            <span className="inline-flex items-center gap-1 text-xs text-success">
              <Lock className="size-3" />
              <span>{t("ops.profiles.ruleHumanPublishName")}</span>
            </span>
          </div>

          <div className="flex flex-col divide-y divide-border-subtle">
            {(
              [
                ["lengthLimit", "ops.profiles.ruleLengthLimitName"],
                ["noHype", "ops.profiles.ruleNoHypeName"],
                ["aiDisclosure", "ops.profiles.ruleAiDisclosureName"],
              ] as const
            ).map(([key, labelKey]) => (
              <div
                key={key}
                className="flex min-h-10 flex-wrap items-center justify-between gap-2 py-1.5"
              >
                <span className="text-xs text-foreground">{t(labelKey)}</span>
                <SegmentedControl<DesktopGuardrailPolicyMode>
                  size="sm"
                  variant="buttons"
                  value={editingForm.guardrails[key]}
                  onChange={(mode) => updateGuardrail(key, mode)}
                  options={modeOptions}
                />
              </div>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            {t("ops.profiles.platformsLabel")}
          </span>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {SOCIAL_PLATFORM_CATALOG.map((p) => (
              <Checkbox
                key={p.id}
                label={
                  <span className="inline-flex items-center gap-1.5 text-xs">
                    <PlatformIcon platform={p.id} className="size-3.5" />
                    <span>{t(`ops.platforms.${p.id}`)}</span>
                  </span>
                }
                checked={editingForm.primaryPlatforms.includes(p.id)}
                onChange={() => togglePlatform(p.id)}
              />
            ))}
          </div>
        </div>

        <Switch
          placement="end"
          size="sm"
          label={t("ops.profiles.isDefaultLabel")}
          checked={editingForm.isDefault}
          onChange={(e) => setEditingForm({ ...editingForm, isDefault: e.target.checked })}
        />

        <div className="flex items-center justify-end gap-2 border-t border-subtle pt-3">
          <Button variant="secondary" size="sm" onClick={() => setEditingForm(null)}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" size="sm" loading={saving} onClick={() => void handleSave()}>
            {t("common.save")}
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">{t("ops.profiles.desc")}</p>
        <Button
          variant="primary"
          size="sm"
          icon={<Plus className="size-3.5" />}
          onClick={openCreate}
        >
          {t("ops.profiles.newProfile")}
        </Button>
      </div>

      {orderedProfiles.length === 0 ? (
        <EmptyState
          bare
          icon={<User className="size-5" />}
          title={t("ops.profiles.emptyTitle")}
          text={t("ops.profiles.emptyText")}
        />
      ) : (
        <div className="flex flex-col divide-y divide-border-subtle border-t border-subtle">
          {orderedProfiles.map((profile) => {
            const isActive =
              activeProfileId === profile.id || (!activeProfileId && profile.isDefault)
            return (
              <div
                key={profile.id}
                className={cn(
                  "flex flex-col gap-1.5 rounded-md px-2.5 py-3 transition-colors",
                  isActive ? "bg-muted" : "hover:bg-accent",
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-sm font-medium text-foreground">
                      {profile.name}
                    </span>
                    {profile.isBuiltin ? (
                      <span className="text-xs text-muted-foreground">
                        {t("ops.profiles.builtinBadge")}
                      </span>
                    ) : null}
                    {profile.isDefault ? (
                      <Badge tone="success" dot>
                        {t("ops.profiles.defaultBadge")}
                      </Badge>
                    ) : null}
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {!profile.isDefault ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        loading={busyId === profile.id}
                        onClick={() => void handleSetDefault(profile)}
                      >
                        {t("ops.profiles.setDefault")}
                      </Button>
                    ) : null}
                    <IconButton
                      variant="ghost"
                      size="sm"
                      icon={<Pencil className="size-3.5" />}
                      label={t("ops.profiles.editProfile")}
                      onClick={() => openEdit(profile)}
                    />
                    {!profile.isBuiltin ? (
                      <IconButton
                        variant="ghost"
                        size="sm"
                        disabled={busyId === profile.id}
                        icon={<Trash2 className="size-3.5" />}
                        label={t("common.delete")}
                        onClick={() => void handleRemove(profile)}
                      />
                    ) : null}
                  </div>
                </div>

                {(profile.niche || profile.targetAudience) ? (
                  <p className="text-xs text-muted-foreground">
                    {[profile.niche, profile.targetAudience].filter(Boolean).join(" · ")}
                  </p>
                ) : null}

                {profile.primaryPlatforms.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-2 pt-0.5 text-xs text-muted-foreground">
                    {profile.primaryPlatforms.map((pid) => (
                      <span key={pid} className="inline-flex items-center gap-1">
                        <PlatformIcon platform={pid} className="size-3" />
                        <span>{t(`ops.platforms.${pid}`)}</span>
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

export function BrandProfileDialog({
  open,
  onOpenChange,
  ops,
  profiles,
  activeProfileId,
  onChanged,
}: CreatorProfileSectionProps & {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useTranslation()
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      width={760}
      title={t("ops.v2.profileDrawerTitle")}
      description={t("ops.profiles.guardrailsDesc")}
      closeLabel={t("common.close")}
    >
      <CreatorProfileSection
        ops={ops}
        profiles={profiles}
        activeProfileId={activeProfileId}
        onChanged={onChanged}
      />
    </Dialog>
  )
}
