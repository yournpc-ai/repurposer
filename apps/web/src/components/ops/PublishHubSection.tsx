import { useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { Badge, type BadgeTone } from "@/components/ui/badge-clean"
import { Button } from "@/components/ui/button-clean"
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card-clean"
import { Checkbox } from "@/components/ui/checkbox-clean"
import { Dialog } from "@/components/ui/dialog-clean"
import { EmptyState } from "@/components/ui/empty-state-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import {
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  Film,
  FolderOpen,
  Image,
  Save,
  Sparkles,
  Trash2,
  Upload,
} from "@/components/ui/icons"
import { Select, type SelectOption } from "@/components/ui/select-clean"
import { Switch } from "@/components/ui/switch-clean"
import { TextArea } from "@/components/ui/text-area-clean"
import { TextField } from "@/components/ui/text-field-clean"
import { Tooltip } from "@/components/ui/tooltip-clean"
import { apiFetch } from "@/lib/api"
import {
  SOCIAL_PLATFORM_CATALOG,
  getSocialPlatformMeta,
  parseTagsInput,
  type DesktopGeneratedPlatformCopy,
  type DesktopOpsBridge,
  type DesktopPublicationRecord,
  type DesktopPublicationStatus,
  type SocialPlatformId,
} from "@/lib/opsTypes"

interface PublishHubSectionProps {
  ops: DesktopOpsBridge
  publications: DesktopPublicationRecord[]
  activeProfileId: string | null
  onChanged: () => Promise<void> | void
}

interface EditableDraftCopy {
  platform: SocialPlatformId
  title: string
  body: string
  tagsText: string
  aiLabeled: boolean
}

const DEFAULT_SELECTED_PLATFORMS: SocialPlatformId[] = [
  "xiaohongshu",
  "douyin",
  "youtube",
  "x",
]

function statusBadgeTone(status: DesktopPublicationStatus): BadgeTone {
  switch (status) {
    case "published":
      return "success"
    case "prefilled":
      return "info"
    case "awaiting_user":
      return "warning"
    case "failed":
      return "danger"
    default:
      return "neutral"
  }
}

function fileBasename(filePath: string | null): string {
  if (!filePath) return ""
  const parts = filePath.split(/[/\\]/)
  return parts[parts.length - 1] ?? filePath
}

export function PublishHubSection({
  ops,
  publications,
  activeProfileId,
  onChanged,
}: PublishHubSectionProps) {
  const { t, i18n } = useTranslation()

  // Pack composer state
  const [recentProjects, setRecentProjects] = useState<Array<{ id: string; title: string }>>([])
  const [selectedProjectId, setSelectedProjectId] = useState<string>("")
  const [showOptionalDetails, setShowOptionalDetails] = useState(false)
  const [sourceTitle, setSourceTitle] = useState("")
  const [sourceSummary, setSourceSummary] = useState("")
  const [baseTagsText, setBaseTagsText] = useState("")
  const [localVideoPath, setLocalVideoPath] = useState<string | null>(null)
  const [coverPath, setCoverPath] = useState<string | null>(null)
  const [selectedPlatforms, setSelectedPlatforms] = useState<SocialPlatformId[]>(
    DEFAULT_SELECTED_PLATFORMS,
  )
  const [draftCopies, setDraftCopies] = useState<EditableDraftCopy[]>([])
  const [generating, setGenerating] = useState(false)
  const draftsSectionRef = useRef<HTMLDivElement | null>(null)
  const [savingBatch, setSavingBatch] = useState(false)
  const [savingPrefillPlatform, setSavingPrefillPlatform] =
    useState<SocialPlatformId | null>(null)

  useEffect(() => {
    let active = true
    void Promise.resolve(apiFetch("/api/v1/projects?limit=15", { toast: false }))
      .then(async (res) => {
        if (!res || !res.ok) return
        const data = (await res.json()) as { items?: Array<{ id?: string; title?: string }> } | Array<{ id?: string; title?: string }>
        const rows = Array.isArray(data) ? data : (data.items ?? [])
        const cleaned = rows
          .filter((r): r is { id: string; title: string } => Boolean(r && typeof r.id === "string" && typeof r.title === "string" && r.title.trim()))
          .map((r) => ({ id: r.id, title: r.title.trim() }))
        if (active) setRecentProjects(cleaned)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [])

  // Ledger filters & actions
  const [platformFilter, setPlatformFilter] = useState<string>("all")
  const [statusFilter, setStatusFilter] = useState<string>("all")
  const [prefillingId, setPrefillingId] = useState<string | null>(null)
  const [deletingTarget, setDeletingTarget] = useState<DesktopPublicationRecord | null>(null)
  const [deleting, setDeleting] = useState(false)

  // Mark published dialog
  const [publishDialogTarget, setPublishDialogTarget] =
    useState<DesktopPublicationRecord | null>(null)
  const [publishedUrl, setPublishedUrl] = useState("")
  const [publishNotes, setPublishNotes] = useState("")
  const [markingPublished, setMarkingPublished] = useState(false)

  const togglePlatform = (platformId: SocialPlatformId) => {
    setSelectedPlatforms((prev) =>
      prev.includes(platformId)
        ? prev.filter((id) => id !== platformId)
        : [...prev, platformId],
    )
  }

  const handlePickMedia = async (kind: "video" | "image") => {
    try {
      const picked = await ops.pickMediaFile(kind)
      if (!picked) return
      if (kind === "video") {
        setLocalVideoPath(picked)
        if (!sourceTitle.trim()) {
          const inferredTitle = fileBasename(picked).replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim()
          if (inferredTitle) setSourceTitle(inferredTitle)
        }
      } else {
        setCoverPath(picked)
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    }
  }

  const handleSelectProject = (projectId: string) => {
    setSelectedProjectId(projectId)
    const found = recentProjects.find((p) => p.id === projectId)
    if (found) {
      setSourceTitle(found.title)
    }
  }

  const resolvedTitle =
    sourceTitle.trim() ||
    (localVideoPath ? fileBasename(localVideoPath).replace(/\.[^.]+$/, "").trim() : "")
  const canGenerate = Boolean(resolvedTitle) && selectedPlatforms.length > 0

  const handleGenerateCopies = async () => {
    const cleanTitle = resolvedTitle
    const cleanSummary = sourceSummary.trim() || cleanTitle
    if (!cleanTitle) {
      toast.error(t("ops.publish.titleAndSummaryRequired"))
      return
    }
    if (selectedPlatforms.length === 0) {
      toast.error(t("ops.publish.platformRequired"))
      return
    }
    setGenerating(true)
    const startedAt = Date.now()
    try {
      const lang: "zh" | "en" = i18n.language.startsWith("zh") ? "zh" : "en"
      const generated: DesktopGeneratedPlatformCopy[] = await ops.generatePlatformCopies({
        sourceTitle: cleanTitle,
        sourceSummary: cleanSummary,
        platforms: selectedPlatforms,
        profileId: activeProfileId,
        baseTags: parseTagsInput(baseTagsText),
        language: lang,
      })
      const minSpinMs = typeof window !== "undefined" && !import.meta.env.VITEST ? 320 : 0
      const remaining = minSpinMs - (Date.now() - startedAt)
      if (remaining > 0) {
        await new Promise((resolve) => setTimeout(resolve, remaining))
      }
      setDraftCopies(
        generated.map((item) => ({
          platform: item.platform,
          title: item.title,
          body: item.body,
          tagsText: item.tags.join(", "),
          aiLabeled: Boolean(item.aiLabeled),
        })),
      )
      toast.success(t("ops.publish.generatedSuccess", { count: generated.length }))
      if (typeof window !== "undefined") {
        requestAnimationFrame(() => {
          draftsSectionRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" })
        })
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setGenerating(false)
    }
  }

  const updateDraftCopy = (
    platform: SocialPlatformId,
    patch: Partial<EditableDraftCopy>,
  ) => {
    setDraftCopies((prev) =>
      prev.map((copy) => (copy.platform === platform ? { ...copy, ...patch } : copy)),
    )
  }

  const handleSaveBatch = async () => {
    if (draftCopies.length === 0) {
      toast.error(t("ops.publish.copiesRequired"))
      return
    }
    setSavingBatch(true)
    try {
      const saved = await ops.createPublishBatch({
        profileId: activeProfileId,
        projectId: selectedProjectId || null,
        localVideoPath,
        coverPath,
        copies: draftCopies.map((copy) => ({
          platform: copy.platform,
          title: copy.title.trim(),
          body: copy.body.trim(),
          tags: parseTagsInput(copy.tagsText),
          aiLabeled: copy.aiLabeled,
        })),
      })
      toast.success(t("ops.publish.batchSaved", { count: saved.length }))
      setDraftCopies([])
      setSourceTitle("")
      setSourceSummary("")
      setBaseTagsText("")
      setLocalVideoPath(null)
      setCoverPath(null)
      await onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setSavingBatch(false)
    }
  }

  const launchPrefillAndToast = async (pub: DesktopPublicationRecord) => {
    const platformLabel = t(`ops.platforms.${pub.platform}`)
    const res = await ops.launchPublishPrefill(pub.id)
    if (res.captchaDetected) {
      toast.error(t("ops.publish.prefillCaptcha", { platform: platformLabel }))
    } else if (res.needsLogin) {
      toast.error(t("ops.publish.prefillNeedsLogin", { platform: platformLabel }))
    } else if (!res.ok && res.error) {
      toast.error(res.error)
    } else if (res.via === "clipboard") {
      toast.success(t("ops.publish.prefillClipboard"))
    } else if (res.via === "external") {
      toast.success(t("ops.publish.prefillExternal", { platform: platformLabel }))
    } else if (res.fileAttached) {
      toast.success(t("ops.publish.prefillStartedWithVideo", { platform: platformLabel }))
    } else if (Array.isArray(res.fieldsFilled) && res.fieldsFilled.length === 0) {
      toast.info(t("ops.publish.prefillAwaitVideo", { platform: platformLabel }))
    } else {
      toast.success(t("ops.publish.prefillStarted", { platform: platformLabel }))
    }
  }

  const handleSaveAndPrefillCard = async (copy: EditableDraftCopy) => {
    setSavingPrefillPlatform(copy.platform)
    try {
      const saved = await ops.createPublishBatch({
        profileId: activeProfileId,
        projectId: selectedProjectId || null,
        localVideoPath,
        coverPath,
        copies: [
          {
            platform: copy.platform,
            title: copy.title.trim(),
            body: copy.body.trim(),
            tags: parseTagsInput(copy.tagsText),
            aiLabeled: copy.aiLabeled,
          },
        ],
      })
      const created = saved[0]
      if (created) {
        await launchPrefillAndToast(created)
      }
      setDraftCopies((prev) => prev.filter((item) => item.platform !== copy.platform))
      await onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setSavingPrefillPlatform(null)
    }
  }

  const handleLaunchPrefill = async (pub: DesktopPublicationRecord) => {
    setPrefillingId(pub.id)
    try {
      await launchPrefillAndToast(pub)
      await onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setPrefillingId(null)
    }
  }

  const openMarkPublished = (pub: DesktopPublicationRecord) => {
    setPublishDialogTarget(pub)
    setPublishedUrl(pub.publishedUrl ?? "")
    setPublishNotes(pub.notes ?? "")
  }

  const handleConfirmPublished = async () => {
    if (!publishDialogTarget) return
    setMarkingPublished(true)
    try {
      await ops.updatePublication(publishDialogTarget.id, {
        status: "published",
        publishedUrl: publishedUrl.trim() || null,
        publishedAt: publishDialogTarget.publishedAt ?? new Date().toISOString(),
        notes: publishNotes.trim() || null,
      })
      toast.success(t("ops.publish.markedPublished"))
      setPublishDialogTarget(null)
      await onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setMarkingPublished(false)
    }
  }

  const handleConfirmDelete = async () => {
    if (!deletingTarget) return
    setDeleting(true)
    try {
      await ops.removePublication(deletingTarget.id)
      toast.success(t("ops.publish.deleted"))
      setDeletingTarget(null)
      await onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setDeleting(false)
    }
  }

  const filteredPublications = useMemo(() => {
    return publications.filter((pub) => {
      if (platformFilter !== "all" && pub.platform !== platformFilter) return false
      if (statusFilter !== "all" && pub.status !== statusFilter) return false
      return true
    })
  }, [platformFilter, publications, statusFilter])

  const platformFilterOptions: SelectOption[] = [
    { value: "all", label: t("ops.publish.allPlatforms") },
    ...SOCIAL_PLATFORM_CATALOG.map((p) => ({
      value: p.id,
      label: t(`ops.platforms.${p.id}`),
    })),
  ]

  const statusFilterOptions: SelectOption[] = [
    { value: "all", label: t("ops.publish.allStatuses") },
    ...(["draft", "prefilled", "awaiting_user", "published", "failed"] as const).map(
      (st) => ({
        value: st,
        label: t(`ops.publish.status.${st}`),
      }),
    ),
  ]

  return (
    <div className="flex flex-col gap-6">
      {/* Pack Composer */}
      <Card>
        <CardHeader
          title={t("ops.publish.composerTitle")}
          description={t("ops.publish.composerDesc")}
        />
        <CardContent className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {recentProjects.length > 0 ? (
              <Select
                label={t("ops.publish.importProjectLabel")}
                placeholder={t("ops.publish.importProjectPlaceholder")}
                value={selectedProjectId}
                onChange={handleSelectProject}
                options={recentProjects.map((p) => ({ value: p.id, label: p.title }))}
              />
            ) : null}

            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-foreground">
                {t("ops.publish.videoFileLabel")}
              </span>
              <div className="flex min-h-[36px] items-center justify-between gap-2 rounded-lg border border-subtle bg-muted/25 px-3 py-1.5">
                <span className="inline-flex min-w-0 items-center gap-1.5 truncate text-xs text-muted-foreground">
                  <Film className="size-3.5 shrink-0" />
                  <span className="truncate">
                    {localVideoPath
                      ? fileBasename(localVideoPath)
                      : t("ops.publish.noFileSelected")}
                  </span>
                </span>
                <div className="flex shrink-0 items-center gap-1">
                  {localVideoPath ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setLocalVideoPath(null)}
                    >
                      {t("ops.publish.clearFile")}
                    </Button>
                  ) : null}
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<FolderOpen className="size-3.5" />}
                    onClick={() => void handlePickMedia("video")}
                  >
                    {t("ops.publish.pickVideo")}
                  </Button>
                </div>
              </div>
            </div>
          </div>

          <TextField
            label={t("ops.publish.sourceTitleLabel")}
            placeholder={t("ops.publish.sourceTitlePlaceholder")}
            value={sourceTitle}
            onChange={(e) => setSourceTitle(e.target.value)}
          />

          <div>
            <Button
              variant="ghost"
              size="sm"
              icon={
                <ChevronDown
                  className={
                    showOptionalDetails
                      ? "size-3.5 rotate-180 transition-transform"
                      : "size-3.5 transition-transform"
                  }
                />
              }
              onClick={() => setShowOptionalDetails((prev) => !prev)}
            >
              {showOptionalDetails
                ? t("ops.publish.toggleDetailsHide")
                : t("ops.publish.toggleDetailsShow")}
            </Button>

            {showOptionalDetails ? (
              <div className="mt-3 flex flex-col gap-3 rounded-lg border border-subtle bg-muted/15 p-3">
                <TextArea
                  label={t("ops.publish.sourceSummaryLabel")}
                  placeholder={t("ops.publish.sourceSummaryPlaceholder")}
                  minRows={2}
                  maxRows={5}
                  value={sourceSummary}
                  onChange={(e) => setSourceSummary(e.target.value)}
                />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <TextField
                    label={t("ops.publish.baseTagsLabel")}
                    placeholder={t("ops.publish.baseTagsPlaceholder")}
                    value={baseTagsText}
                    onChange={(e) => setBaseTagsText(e.target.value)}
                  />
                  <div className="flex flex-col gap-1.5">
                    <span className="text-xs font-medium text-foreground">
                      {t("ops.publish.coverFileLabel")}
                    </span>
                    <div className="flex min-h-[36px] items-center justify-between gap-2 rounded-lg border border-subtle bg-background px-3 py-1.5">
                      <span className="inline-flex min-w-0 items-center gap-1.5 truncate text-xs text-muted-foreground">
                        <Image className="size-3.5 shrink-0" />
                        <span className="truncate">
                          {coverPath
                            ? fileBasename(coverPath)
                            : t("ops.publish.noFileSelected")}
                        </span>
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        {coverPath ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setCoverPath(null)}
                          >
                            {t("ops.publish.clearFile")}
                          </Button>
                        ) : null}
                        <Button
                          variant="secondary"
                          size="sm"
                          icon={<FolderOpen className="size-3.5" />}
                          onClick={() => void handlePickMedia("image")}
                        >
                          {t("ops.publish.pickCover")}
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            ) : null}
          </div>

          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-foreground">
              {t("ops.publish.targetPlatformsLabel")}
            </span>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {SOCIAL_PLATFORM_CATALOG.map((platform) => (
                <Checkbox
                  key={platform.id}
                  variant="card"
                  label={t(`ops.platforms.${platform.id}`)}
                  description={platform.aspectRatioHint}
                  checked={selectedPlatforms.includes(platform.id)}
                  onChange={() => togglePlatform(platform.id)}
                />
              ))}
            </div>
          </div>
        </CardContent>

        <CardFooter className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11.5px] text-muted-foreground">
            {canGenerate
              ? t("ops.publish.composerPrefillHint")
              : t("ops.publish.readyHint")}
          </span>
          <Button
            variant="primary"
            size="sm"
            disabled={!canGenerate}
            loading={generating}
            icon={<Sparkles className="size-3.5" />}
            onClick={() => void handleGenerateCopies()}
          >
            {generating
              ? t("ops.publish.generatingCopies")
              : t("ops.publish.generateCopies")}
          </Button>
        </CardFooter>
      </Card>

      {/* Editable Generated Copies */}
      {draftCopies.length > 0 ? (
        <div ref={draftsSectionRef} className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-[14px] font-semibold text-foreground">
                {t("ops.publish.generatedTitle")}
              </h3>
              <p className="text-xs text-muted-foreground">
                {t("ops.publish.generatedDesc")}
              </p>
            </div>
            <Button
              variant="primary"
              size="sm"
              loading={savingBatch}
              icon={<Save className="size-3.5" />}
              onClick={() => void handleSaveBatch()}
            >
              {savingBatch
                ? t("ops.publish.savingBatch")
                : t("ops.publish.saveBatch")}
            </Button>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {draftCopies.map((copy) => {
              const meta = getSocialPlatformMeta(copy.platform)
              return (
                <Card key={copy.platform}>
                  <CardHeader
                    title={
                      <span className="flex items-center gap-2">
                        <span>{t(`ops.platforms.${copy.platform}`)}</span>
                        <Badge tone="neutral">{meta.aspectRatioHint}</Badge>
                      </span>
                    }
                  />
                  <CardContent className="flex flex-col gap-3">
                    <TextField
                      label={t("ops.publish.copyTitleLabel")}
                      value={copy.title}
                      onChange={(e) =>
                        updateDraftCopy(copy.platform, { title: e.target.value })
                      }
                    />
                    <TextArea
                      label={t("ops.publish.copyBodyLabel")}
                      minRows={3}
                      maxRows={8}
                      value={copy.body}
                      onChange={(e) =>
                        updateDraftCopy(copy.platform, { body: e.target.value })
                      }
                    />
                    <TextField
                      label={t("ops.publish.copyTagsLabel")}
                      value={copy.tagsText}
                      onChange={(e) =>
                        updateDraftCopy(copy.platform, { tagsText: e.target.value })
                      }
                    />
                    <Switch
                      placement="end"
                      size="sm"
                      label={t("ops.publish.aiDisclosureLabel")}
                      description={t("ops.publish.aiDisclosureDesc")}
                      checked={copy.aiLabeled}
                      onChange={(e) =>
                        updateDraftCopy(copy.platform, { aiLabeled: e.target.checked })
                      }
                    />
                  </CardContent>
                  <CardFooter className="flex items-center justify-end gap-2">
                    <Button
                      variant="primary"
                      size="sm"
                      loading={savingPrefillPlatform === copy.platform}
                      disabled={savingBatch}
                      icon={<Upload className="size-3.5" />}
                      onClick={() => void handleSaveAndPrefillCard(copy)}
                    >
                      {savingPrefillPlatform === copy.platform
                        ? t("ops.publish.savingAndPrefilling")
                        : t("ops.publish.saveAndPrefill")}
                    </Button>
                  </CardFooter>
                </Card>
              )
            })}
          </div>
        </div>
      ) : null}

      {/* Publish Ledger */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold tracking-tight text-foreground">
              {t("ops.publish.ledgerTitle")}
            </h2>
            <p className="mt-0.5 text-[13px] text-muted-foreground">
              {t("ops.publish.ledgerDesc")}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-40">
              <Select
                size="sm"
                aria-label={t("ops.publish.filterPlatform")}
                options={platformFilterOptions}
                value={platformFilter}
                onChange={(val) => setPlatformFilter(val)}
              />
            </div>
            <div className="w-40">
              <Select
                size="sm"
                aria-label={t("ops.publish.filterStatus")}
                options={statusFilterOptions}
                value={statusFilter}
                onChange={(val) => setStatusFilter(val)}
              />
            </div>
          </div>
        </div>

        {filteredPublications.length === 0 ? (
          <EmptyState
            icon={<Upload className="size-6" />}
            title={t("ops.publish.emptyTitle")}
            text={t("ops.publish.emptyText")}
          />
        ) : (
          <div className="flex flex-col gap-3">
            {filteredPublications.map((pub) => (
              <Card key={pub.id}>
                <CardHeader
                  title={
                    <span className="flex flex-wrap items-center gap-2">
                      <Badge tone="info">{t(`ops.platforms.${pub.platform}`)}</Badge>
                      <Badge tone={statusBadgeTone(pub.status)} dot>
                        {t(`ops.publish.status.${pub.status}`)}
                      </Badge>
                      {pub.aiLabeled ? (
                        <Badge tone="purple">{t("ops.publish.aiLabeledBadge")}</Badge>
                      ) : null}
                      {pub.localVideoPath ? (
                        <Badge tone="neutral">{t("ops.publish.localFileAttached")}</Badge>
                      ) : null}
                      <span className="truncate">{pub.title || t("common.untitled")}</span>
                    </span>
                  }
                  description={
                    pub.body ? (
                      <span className="line-clamp-2">{pub.body}</span>
                    ) : undefined
                  }
                  action={
                    <IconButton
                      variant="ghost"
                      size="sm"
                      icon={<Trash2 className="size-3.5" />}
                      label={t("common.delete")}
                      onClick={() => setDeletingTarget(pub)}
                    />
                  }
                />

                {pub.tags.length > 0 || pub.publishedUrl ? (
                  <CardContent className="flex flex-wrap items-center gap-1.5">
                    {pub.tags.map((tag) => (
                      <Badge key={tag} tone="neutral">
                        #{tag}
                      </Badge>
                    ))}
                    {pub.publishedUrl ? (
                      <a
                        href={pub.publishedUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="ml-auto inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline"
                      >
                        <ExternalLink className="size-3" />
                        <span>{t("ops.publish.openPublished")}</span>
                      </a>
                    ) : null}
                  </CardContent>
                ) : null}

                <CardFooter className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11.5px] text-muted-foreground">
                    {t("ops.publish.prefillHelper")}
                  </span>
                  <div className="flex items-center gap-2">
                    <Tooltip content={t("ops.publish.prefillHelper")}>
                      <Button
                        variant="primary"
                        size="sm"
                        loading={prefillingId === pub.id}
                        icon={<Upload className="size-3.5" />}
                        onClick={() => void handleLaunchPrefill(pub)}
                      >
                        {t("ops.publish.prefillUpload")}
                      </Button>
                    </Tooltip>
                    {pub.status !== "published" ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        icon={<CheckCircle2 className="size-3.5" />}
                        onClick={() => openMarkPublished(pub)}
                      >
                        {t("ops.publish.markPublished")}
                      </Button>
                    ) : null}
                  </div>
                </CardFooter>
              </Card>
            ))}
          </div>
        )}
      </div>

      {/* Mark Published Dialog */}
      <Dialog
        open={Boolean(publishDialogTarget)}
        onOpenChange={(open) => {
          if (!open) setPublishDialogTarget(null)
        }}
        size="md"
        title={t("ops.publish.markPublishedTitle")}
        description={t("ops.publish.markPublishedDesc")}
        closeLabel={t("common.close")}
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setPublishDialogTarget(null)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={markingPublished}
              onClick={() => void handleConfirmPublished()}
            >
              {t("ops.publish.savePublished")}
            </Button>
          </div>
        }
      >
        <div className="flex flex-col gap-3">
          <TextField
            label={t("ops.publish.publishedUrlLabel")}
            placeholder={t("ops.publish.publishedUrlPlaceholder")}
            value={publishedUrl}
            onChange={(e) => setPublishedUrl(e.target.value)}
          />
          <TextArea
            label={t("ops.publish.notesLabel")}
            placeholder={t("ops.publish.notesPlaceholder")}
            minRows={2}
            maxRows={5}
            value={publishNotes}
            onChange={(e) => setPublishNotes(e.target.value)}
          />
        </div>
      </Dialog>

      {/* Delete Confirmation Dialog */}
      <Dialog
        open={Boolean(deletingTarget)}
        onOpenChange={(open) => {
          if (!open) setDeletingTarget(null)
        }}
        size="sm"
        title={t("ops.publish.deleteConfirmTitle")}
        description={t("ops.publish.deleteConfirmDesc")}
        closeLabel={t("common.close")}
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setDeletingTarget(null)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              variant="destructive"
              size="sm"
              loading={deleting}
              onClick={() => void handleConfirmDelete()}
            >
              {t("common.delete")}
            </Button>
          </div>
        }
      />
    </div>
  )
}
