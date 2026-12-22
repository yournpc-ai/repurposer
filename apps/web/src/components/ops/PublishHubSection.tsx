import { useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { Badge, type BadgeTone } from "@/components/ui/badge-clean"
import { Button } from "@/components/ui/button-clean"
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card-clean"
import { Checkbox } from "@/components/ui/checkbox-clean"
import { Dialog } from "@/components/ui/dialog-clean"
import { EmptyState } from "@/components/ui/empty-state-clean"
import {
  FilterMenu,
  type FilterGroup,
  type FilterValue,
} from "@/components/ui/filter-menu-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import {
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Film,
  FolderOpen,
  Image,
  Save,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "@/components/ui/icons"
import { Popover } from "@/components/ui/popover-clean"
import { Select } from "@/components/ui/select-clean"
import { Switch } from "@/components/ui/switch-clean"
import { TagInput } from "@/components/ui/tag-input-clean"
import { TextArea } from "@/components/ui/text-area-clean"
import { TextField } from "@/components/ui/text-field-clean"
import { ThinkingLoader } from "@/components/ui/thinking-loader-clean"
import { Tooltip } from "@/components/ui/tooltip-clean"
import { apiFetch } from "@/lib/api"
import {
  SOCIAL_PLATFORM_CATALOG,
  getSocialPlatformMeta,
  type DesktopGeneratedPlatformCopy,
  type DesktopOpsBridge,
  type DesktopPublicationRecord,
  type DesktopPublicationStatus,
  type SocialPlatformId,
} from "@/lib/opsTypes"
import { cn } from "@/lib/utils"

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
  tags: string[]
  aiLabeled: boolean
}

const DEFAULT_SELECTED_PLATFORMS: SocialPlatformId[] = [
  "xiaohongshu",
  "douyin",
  "youtube",
  "x",
]

const STATUS_VALUES: DesktopPublicationStatus[] = [
  "draft",
  "prefilled",
  "awaiting_user",
  "published",
  "failed",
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

function isLikelyUuidTitle(name: string): boolean {
  return /^[0-9a-f]{8}[\s_-]?[0-9a-f]{4}[\s_-]?[0-9a-f]{4}[\s_-]?[0-9a-f]{4}[\s_-]?[0-9a-f]{12}$/i.test(
    name.trim(),
  )
}

function normalizeTag(tag: string): string {
  return tag.trim().replace(/^#+/, "")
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
  const [baseTags, setBaseTags] = useState<string[]>([])
  const [localVideoPath, setLocalVideoPath] = useState<string | null>(null)
  const [coverPath, setCoverPath] = useState<string | null>(null)
  const [selectedPlatforms, setSelectedPlatforms] = useState<SocialPlatformId[]>(
    DEFAULT_SELECTED_PLATFORMS,
  )
  const [draftCopies, setDraftCopies] = useState<EditableDraftCopy[]>([])
  const [activeDraftPlatform, setActiveDraftPlatform] =
    useState<SocialPlatformId | null>(null)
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
        const data = (await res.json()) as
          | { items?: Array<{ id?: string; title?: string }> }
          | Array<{ id?: string; title?: string }>
        const rows = Array.isArray(data) ? data : (data.items ?? [])
        const cleaned = rows
          .filter(
            (r): r is { id: string; title: string } =>
              Boolean(r && typeof r.id === "string" && typeof r.title === "string" && r.title.trim()),
          )
          .map((r) => ({ id: r.id, title: r.title.trim() }))
        if (active) setRecentProjects(cleaned)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [])

  // Keep activeDraftPlatform valid whenever draftCopies changes
  useEffect(() => {
    if (draftCopies.length === 0) {
      if (activeDraftPlatform !== null) setActiveDraftPlatform(null)
      return
    }
    if (!draftCopies.some((c) => c.platform === activeDraftPlatform)) {
      setActiveDraftPlatform(draftCopies[0]!.platform)
    }
  }, [activeDraftPlatform, draftCopies])

  // Ledger filters & actions
  const [filterOpen, setFilterOpen] = useState(false)
  const [filterValue, setFilterValue] = useState<FilterValue>({})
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
          const inferredTitle = fileBasename(picked)
            .replace(/\.[^.]+$/, "")
            .replace(/[_-]+/g, " ")
            .trim()
          if (inferredTitle && !isLikelyUuidTitle(inferredTitle)) {
            setSourceTitle(inferredTitle)
          }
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
        baseTags: baseTags.map(normalizeTag).filter(Boolean),
        language: lang,
      })
      const minSpinMs = typeof window !== "undefined" && !import.meta.env.VITEST ? 320 : 0
      const remaining = minSpinMs - (Date.now() - startedAt)
      if (remaining > 0) {
        await new Promise((resolve) => setTimeout(resolve, remaining))
      }
      const nextCopies = generated.map((item) => ({
        platform: item.platform,
        title: item.title,
        body: item.body,
        tags: item.tags.map(normalizeTag).filter(Boolean),
        aiLabeled: Boolean(item.aiLabeled),
      }))
      setDraftCopies(nextCopies)
      setActiveDraftPlatform(nextCopies[0]?.platform ?? null)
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
          tags: copy.tags.map(normalizeTag).filter(Boolean),
          aiLabeled: copy.aiLabeled,
        })),
      })
      toast.success(t("ops.publish.batchSaved", { count: saved.length }))
      setDraftCopies([])
      setActiveDraftPlatform(null)
      setSourceTitle("")
      setSourceSummary("")
      setBaseTags([])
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
    } else if (res.fileAttached && Array.isArray(res.fieldsFilled) && res.fieldsFilled.length > 0) {
      toast.success(t("ops.publish.prefillStartedWithVideo", { platform: platformLabel }))
    } else if (res.fileAttached) {
      toast.info(t("ops.publish.prefillVideoOnly", { platform: platformLabel }))
    } else if (Array.isArray(res.fieldsFilled) && res.fieldsFilled.length > 0) {
      toast.success(t("ops.publish.prefillStarted", { platform: platformLabel }))
    } else {
      toast.info(t("ops.publish.prefillAwaitVideo", { platform: platformLabel }))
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
            tags: copy.tags.map(normalizeTag).filter(Boolean),
            aiLabeled: copy.aiLabeled,
          },
        ],
      })
      const created = saved[0]
      if (created) {
        await launchPrefillAndToast(created)
      }
      setDraftCopies((prev) => {
        const idx = prev.findIndex((item) => item.platform === copy.platform)
        const next = prev.filter((item) => item.platform !== copy.platform)
        if (next.length === 0) {
          setActiveDraftPlatform(null)
        } else {
          const nextIdx = Math.min(Math.max(idx, 0), next.length - 1)
          setActiveDraftPlatform(next[nextIdx]!.platform)
        }
        return next
      })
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

  const selectedPlatformFilters = useMemo(
    () => (Array.isArray(filterValue.platform) ? filterValue.platform : []),
    [filterValue.platform],
  )
  const selectedStatusFilters = useMemo(
    () => (Array.isArray(filterValue.status) ? filterValue.status : []),
    [filterValue.status],
  )
  const activeFilterCount = selectedPlatformFilters.length + selectedStatusFilters.length

  const filteredPublications = useMemo(() => {
    return publications.filter((pub) => {
      if (
        selectedPlatformFilters.length > 0 &&
        !selectedPlatformFilters.includes(pub.platform)
      ) {
        return false
      }
      if (
        selectedStatusFilters.length > 0 &&
        !selectedStatusFilters.includes(pub.status)
      ) {
        return false
      }
      return true
    })
  }, [publications, selectedPlatformFilters, selectedStatusFilters])

  const filterGroups = useMemo<FilterGroup[]>(
    () => [
      {
        id: "platform",
        label: t("ops.publish.filterPlatform"),
        options: SOCIAL_PLATFORM_CATALOG.map((p) => ({
          id: p.id,
          label: t(`ops.platforms.${p.id}`),
        })),
      },
      {
        id: "status",
        label: t("ops.publish.filterStatus"),
        options: STATUS_VALUES.map((st) => ({
          id: st,
          label: t(`ops.publish.status.${st}`),
        })),
      },
    ],
    [t],
  )

  const removeSingleFilter = (groupId: "platform" | "status", id: string) => {
    setFilterValue((prev) => {
      const current = Array.isArray(prev[groupId]) ? prev[groupId] : []
      return {
        ...prev,
        [groupId]: current.filter((item) => item !== id),
      }
    })
  }

  const activeIdx = useMemo(() => {
    if (draftCopies.length === 0) return -1
    const idx = draftCopies.findIndex((c) => c.platform === activeDraftPlatform)
    return idx >= 0 ? idx : 0
  }, [activeDraftPlatform, draftCopies])
  const activeDraft = activeIdx >= 0 ? draftCopies[activeIdx]! : null
  const activeDraftMeta = activeDraft ? getSocialPlatformMeta(activeDraft.platform) : null

  return (
    <div className="flex flex-col gap-6">
      {/* Streamlined Pack Composer */}
      <Card>
        <CardHeader
          title={t("ops.publish.composerTitle")}
          description={t("ops.publish.composerDesc")}
        />
        <CardContent className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
            {/* Visual Video Picker Surface */}
            <div
              className={cn(
                "flex flex-col gap-1.5",
                recentProjects.length > 0 ? "md:col-span-7" : "md:col-span-12",
              )}
            >
              <span className="text-xs font-medium text-foreground">
                {t("ops.publish.videoFileLabel")}
              </span>
              <div
                role="button"
                tabIndex={0}
                onClick={() => void handlePickMedia("video")}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault()
                    void handlePickMedia("video")
                  }
                }}
                className={cn(
                  "group flex min-h-[60px] cursor-pointer items-center justify-between gap-3 rounded-xl border border-dashed px-3.5 py-2.5 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2",
                  localVideoPath
                    ? "border-primary/40 bg-primary/[0.04]"
                    : "border-subtle bg-muted/20 hover:border-foreground/25 hover:bg-muted/35",
                )}
              >
                <div className="flex min-w-0 items-center gap-3">
                  <div
                    className={cn(
                      "flex size-9 shrink-0 items-center justify-center rounded-lg border",
                      localVideoPath
                        ? "border-primary/25 bg-primary/10 text-primary"
                        : "border-subtle bg-background text-muted-foreground group-hover:text-foreground",
                    )}
                  >
                    <Film className="size-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="truncate text-[13px] font-medium text-foreground">
                      {localVideoPath
                        ? fileBasename(localVideoPath)
                        : t("ops.publish.dropVideoHint")}
                    </div>
                    <div className="truncate text-[11.5px] text-muted-foreground">
                      {localVideoPath
                        ? t("ops.publish.dropVideoAttached")
                        : t("ops.publish.noFileSelected")}
                    </div>
                  </div>
                </div>
                <div
                  className="flex shrink-0 items-center gap-1"
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => e.stopPropagation()}
                >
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

            {recentProjects.length > 0 ? (
              <div className="md:col-span-5">
                <Select
                  label={t("ops.publish.importProjectLabel")}
                  placeholder={t("ops.publish.importProjectPlaceholder")}
                  value={selectedProjectId}
                  onChange={handleSelectProject}
                  options={recentProjects.map((p) => ({ value: p.id, label: p.title }))}
                />
              </div>
            ) : null}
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
                  <TagInput
                    label={t("ops.publish.baseTagsLabel")}
                    placeholder={t("ops.publish.baseTagsPlaceholder")}
                    value={baseTags}
                    onChange={setBaseTags}
                    normalize={normalizeTag}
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

        <CardFooter className="flex flex-wrap items-center justify-between gap-3">
          {generating ? (
            <ThinkingLoader
              size="md"
              variant="pill"
              interval={900}
              phases={[
                t("ops.publish.thinkingPhase1"),
                t("ops.publish.thinkingPhase2"),
                t("ops.publish.thinkingPhase3"),
              ]}
              doneLabel={(s) => t("ops.publish.thinkingDone", { seconds: s })}
            />
          ) : (
            <span className="text-[11.5px] text-muted-foreground">
              {canGenerate
                ? t("ops.publish.composerPrefillHint")
                : t("ops.publish.readyHint")}
            </span>
          )}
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

      {/* Focused Platform-by-Platform Review Stage */}
      {draftCopies.length > 0 && activeDraft && activeDraftMeta ? (
        <div ref={draftsSectionRef}>
          <Card>
            <CardHeader
              title={
                <span className="flex flex-wrap items-center gap-2">
                  <span>{t("ops.publish.reviewStageTitle")}</span>
                  <Badge tone="info">
                    {t("ops.publish.reviewStageProgress", {
                      current: activeIdx + 1,
                      total: draftCopies.length,
                    })}
                  </Badge>
                </span>
              }
              description={t("ops.publish.generatedTitle")}
              action={
                <Button
                  variant="secondary"
                  size="sm"
                  loading={savingBatch}
                  icon={<Save className="size-3.5" />}
                  onClick={() => void handleSaveBatch()}
                >
                  {savingBatch
                    ? t("ops.publish.savingBatch")
                    : t("ops.publish.saveBatch")}
                </Button>
              }
            />

            <CardContent className="flex flex-col gap-4">
              {/* Platform Switcher Rail */}
              <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-subtle bg-muted/20 p-1.5">
                {draftCopies.map((copy) => {
                  const isActive = copy.platform === activeDraft.platform
                  return (
                    <Button
                      key={copy.platform}
                      variant={isActive ? "primary" : "secondary"}
                      size="sm"
                      onClick={() => setActiveDraftPlatform(copy.platform)}
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <span>{t(`ops.platforms.${copy.platform}`)}</span>
                        <span
                          className={cn(
                            "font-mono text-[10.5px]",
                            isActive ? "opacity-80" : "text-muted-foreground",
                          )}
                        >
                          {copy.body.length}
                        </span>
                      </span>
                    </Button>
                  )
                })}
              </div>

              {/* Active Platform Editor Pane */}
              <div className="flex flex-col gap-3 rounded-xl border border-subtle bg-background p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-subtle pb-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[14px] font-semibold text-foreground">
                      {t(`ops.platforms.${activeDraft.platform}`)}
                    </span>
                    <Badge tone="neutral">{activeDraftMeta.aspectRatioHint}</Badge>
                    <Badge tone="neutral">
                      {t("ops.publish.charCount", { count: activeDraft.body.length })}
                    </Badge>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={activeIdx <= 0}
                      icon={<ChevronLeft className="size-3.5" />}
                      onClick={() => {
                        const prev = draftCopies[activeIdx - 1]
                        if (prev) setActiveDraftPlatform(prev.platform)
                      }}
                    >
                      {t("ops.publish.prevPlatform")}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={activeIdx >= draftCopies.length - 1}
                      icon={<ChevronRight className="size-3.5" />}
                      onClick={() => {
                        const next = draftCopies[activeIdx + 1]
                        if (next) setActiveDraftPlatform(next.platform)
                      }}
                    >
                      {t("ops.publish.nextPlatform")}
                    </Button>
                  </div>
                </div>

                <TextField
                  label={t("ops.publish.copyTitleLabel")}
                  value={activeDraft.title}
                  onChange={(e) =>
                    updateDraftCopy(activeDraft.platform, { title: e.target.value })
                  }
                />
                <TextArea
                  label={t("ops.publish.copyBodyLabel")}
                  minRows={4}
                  maxRows={10}
                  value={activeDraft.body}
                  onChange={(e) =>
                    updateDraftCopy(activeDraft.platform, { body: e.target.value })
                  }
                />
                <TagInput
                  label={t("ops.publish.copyTagsLabel")}
                  placeholder={t("ops.publish.copyTagsPlaceholder")}
                  value={activeDraft.tags}
                  onChange={(tags) => updateDraftCopy(activeDraft.platform, { tags })}
                  normalize={normalizeTag}
                />
                <div className="pt-1">
                  <Switch
                    placement="end"
                    size="sm"
                    label={t("ops.publish.aiDisclosureLabel")}
                    description={t("ops.publish.aiDisclosureDesc")}
                    checked={activeDraft.aiLabeled}
                    onChange={(e) =>
                      updateDraftCopy(activeDraft.platform, {
                        aiLabeled: e.target.checked,
                      })
                    }
                  />
                </div>
              </div>
            </CardContent>

            <CardFooter className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11.5px] text-muted-foreground">
                {t("ops.publish.generatedDesc")}
              </span>
              <Button
                variant="primary"
                size="sm"
                loading={savingPrefillPlatform === activeDraft.platform}
                disabled={savingBatch}
                icon={<Upload className="size-3.5" />}
                onClick={() => void handleSaveAndPrefillCard(activeDraft)}
              >
                {savingPrefillPlatform === activeDraft.platform
                  ? t("ops.publish.savingAndPrefilling")
                  : t("ops.publish.saveAndPrefill")}
              </Button>
            </CardFooter>
          </Card>
        </div>
      ) : null}

      {/* Publish Ledger with Popover + FilterMenu */}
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
            {selectedPlatformFilters.map((platformId) => (
              <Badge key={`plat-${platformId}`} tone="info" className="gap-1 pr-1">
                <span>{t(`ops.platforms.${platformId}`)}</span>
                <IconButton
                  variant="ghost"
                  size="sm"
                  className="size-4 p-0"
                  icon={<X className="size-3" />}
                  label={t("ops.publish.clearFilters")}
                  onClick={() => removeSingleFilter("platform", platformId)}
                />
              </Badge>
            ))}
            {selectedStatusFilters.map((st) => (
              <Badge key={`st-${st}`} tone="neutral" className="gap-1 pr-1">
                <span>{t(`ops.publish.status.${st}`)}</span>
                <IconButton
                  variant="ghost"
                  size="sm"
                  className="size-4 p-0"
                  icon={<X className="size-3" />}
                  label={t("ops.publish.clearFilters")}
                  onClick={() => removeSingleFilter("status", st)}
                />
              </Badge>
            ))}
            {activeFilterCount > 0 ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setFilterValue({})}
              >
                {t("ops.publish.clearFilters")}
              </Button>
            ) : null}
            <div className="relative">
              <Button
                variant="secondary"
                size="sm"
                icon={<SlidersHorizontal className="size-3.5" />}
                onClick={() => setFilterOpen((open) => !open)}
              >
                <span className="inline-flex items-center gap-1.5">
                  <span>{t("ops.publish.filterButton")}</span>
                  {activeFilterCount > 0 ? (
                    <Badge tone="info" count={activeFilterCount} />
                  ) : null}
                </span>
              </Button>
              <Popover
                unstyled
                open={filterOpen}
                onClose={() => setFilterOpen(false)}
                align="end"
              >
                <FilterMenu
                  groups={filterGroups}
                  value={filterValue}
                  onChange={setFilterValue}
                  title={t("ops.publish.filterButton")}
                  hints={false}
                />
              </Popover>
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
          <div className="flex flex-col gap-2.5">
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
