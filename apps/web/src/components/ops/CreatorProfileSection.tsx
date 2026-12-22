import { useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge-clean"
import { Button } from "@/components/ui/button-clean"
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card-clean"
import { Checkbox } from "@/components/ui/checkbox-clean"
import { Dialog } from "@/components/ui/dialog-clean"
import { EmptyState } from "@/components/ui/empty-state-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import { Check, Pencil, Plus, Trash2, User } from "@/components/ui/icons"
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

export function CreatorProfileSection({
  ops,
  profiles,
  activeProfileId,
  onChanged,
}: CreatorProfileSectionProps) {
  const { t } = useTranslation()
  const [modalOpen, setModalOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [form, setForm] = useState<ProfileFormState>(DEFAULT_FORM)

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

  return (
    <div className="flex flex-col gap-4">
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
            const isBuiltin = Boolean(profile.isBuiltin || profile.id === "preset-rookie-growth")
            const isSelected = activeProfileId === profile.id
            return (
              <Card key={profile.id} selected={isSelected}>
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
                        onClick={() => openEditModal(profile)}
                      />
                      {!isBuiltin ? (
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
                  }
                />

                <CardContent className="flex flex-col gap-2.5 text-[12.5px]">
                  {profile.targetAudience ? (
                    <div>
                      <span className="font-medium text-muted-foreground">
                        {t("ops.profiles.audienceMeta")}:{" "}
                      </span>
                      <span className="text-foreground/90">{profile.targetAudience}</span>
                    </div>
                  ) : null}
                  {profile.toneRules ? (
                    <div>
                      <span className="font-medium text-muted-foreground">
                        {t("ops.profiles.toneMeta")}:{" "}
                      </span>
                      <span className="text-foreground/90">{profile.toneRules}</span>
                    </div>
                  ) : null}
                  {profile.ctaGoal ? (
                    <div>
                      <span className="font-medium text-muted-foreground">
                        {t("ops.profiles.ctaMeta")}:{" "}
                      </span>
                      <span className="text-foreground/90">{profile.ctaGoal}</span>
                    </div>
                  ) : null}
                  {profile.keywords.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5 pt-0.5">
                      {profile.keywords.map((kw) => (
                        <Badge key={kw} tone="neutral">
                          {kw}
                        </Badge>
                      ))}
                    </div>
                  ) : null}
                  {profile.primaryPlatforms.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {profile.primaryPlatforms.map((pid) => (
                        <Badge key={pid} tone="info">
                          {t(`ops.platforms.${pid}`)}
                        </Badge>
                      ))}
                    </div>
                  ) : null}
                </CardContent>

                <CardFooter className="flex items-center justify-end gap-2">
                  {!profile.isDefault ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      loading={busyId === profile.id}
                      icon={<Check className="size-3.5" />}
                      onClick={() => void handleSetDefault(profile)}
                    >
                      {t("ops.profiles.setDefault")}
                    </Button>
                  ) : null}
                </CardFooter>
              </Card>
            )
          })}
        </div>
      )}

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
