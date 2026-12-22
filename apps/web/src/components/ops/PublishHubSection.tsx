import { useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { Badge, type BadgeTone } from "@/components/ui/badge-clean"
import {
  StudioSidePanelPortal,
  useOptionalStudioSidePanel,
} from "@/components/StudioSidePanelContext"
import { Button } from "@/components/ui/button-clean"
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
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  Film,
  FolderOpen,
  Image,
  LayoutGrid,
  List,
  Plus,
  Save,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  TriangleAlert,
  Upload,
  X,
} from "@/components/ui/icons"
import { Popover } from "@/components/ui/popover-clean"
import { SegmentedControl } from "@/components/ui/segmented-control-clean"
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

type PrefillBlockerKind =
  | "needs_login"
  | "captcha"
  | "video_only"
  | "awaiting_publish"
  | "error"

interface PrefillRunTrace {
  kind: PrefillBlockerKind
  message?: string
  fileAttached?: boolean
  fieldsFilled?: string[]
  updatedAt: string
}

type ViewMode = "board" | "list"
type RightPaneMode = "inspector" | "composer"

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
    case "awaiting_user":
      return "warning"
    case "failed":
      return "danger"
    default:
      return "neutral"
  }
}

function platformMonogram(platform: SocialPlatformId): string {
  switch (platform) {
    case "youtube":
      return "YT"
    case "x":
      return "X"
    case "tiktok":
      return "TT"
    case "instagram":
      return "IG"
    case "xiaohongshu":
      return "XH"
    case "douyin":
      return "DY"
    case "bilibili":
      return "BL"
    case "channels":
      return "WX"
  }
}

function blockerBadgeTone(kind: PrefillBlockerKind): BadgeTone {
  switch (kind) {
    case "captcha":
    case "error":
      return "danger"
    default:
      return "warning"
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

function formatFallbackCopy(title: string, body: string, tags: string[]): string {
  const parts: string[] = []
  if (title.trim()) parts.push(title.trim())
  if (body.trim()) parts.push(body.trim())
  const cleanTags = tags.map(normalizeTag).filter(Boolean)
  if (cleanTags.length > 0) parts.push(cleanTags.map((tag) => `#${tag}`).join(" "))
  return parts.join("\n\n")
}

export function PublishHubSection({
  ops,
  publications,
  activeProfileId,
  onChanged,
}: PublishHubSectionProps) {
  const { t, i18n } = useTranslation()
  const sidePanel = useOptionalStudioSidePanel()

  // Studio layout & selection state
  const [viewMode, setViewMode] = useState<ViewMode>("board")
  const [rightMode, setRightMode] = useState<RightPaneMode>(() =>
    publications.length === 0 ? "composer" : "inspector",
  )
  const [selectedPubId, setSelectedPubId] = useState<string | null>(
    () => publications[0]?.id ?? null,
  )
  const [runTraces, setRunTraces] = useState<Record<string, PrefillRunTrace>>({})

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
  const [savingBatch, setSavingBatch] = useState(false)
  const [savingPrefillPlatform, setSavingPrefillPlatform] =
    useState<SocialPlatformId | null>(null)

  // Inspector editable fields
  const [inspTitle, setInspTitle] = useState("")
  const [inspBody, setInspBody] = useState("")
  const [inspTags, setInspTags] = useState<string[]>([])
  const [inspAiLabeled, setInspAiLabeled] = useState(false)
  const [savingInspector, setSavingInspector] = useState(false)
  const [attachingVideo, setAttachingVideo] = useState(false)
  const [copiedFallbackId, setCopiedFallbackId] = useState<string | null>(null)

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
              Boolean(
                r &&
                  typeof r.id === "string" &&
                  typeof r.title === "string" &&
                  r.title.trim(),
              ),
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

  // Auto-select first publication in filteredPublications if selection is null/missing
  const selectedPub = useMemo(() => {
    if (selectedPubId) {
      const exact = filteredPublications.find((p) => p.id === selectedPubId)
      if (exact) return exact
    }
    return filteredPublications[0] ?? null
  }, [filteredPublications, selectedPubId])

  useEffect(() => {
    if (!selectedPub) {
      setInspTitle("")
      setInspBody("")
      setInspTags([])
      setInspAiLabeled(false)
      return
    }
    setInspTitle(selectedPub.title)
    setInspBody(selectedPub.body)
    setInspTags(selectedPub.tags.map(normalizeTag).filter(Boolean))
    setInspAiLabeled(Boolean(selectedPub.aiLabeled))
  }, [selectedPub?.id, selectedPub?.updatedAt]) // eslint-disable-line react-hooks/exhaustive-deps

  const isInspectorDirty = useMemo(() => {
    if (!selectedPub) return false
    const normSavedTags = selectedPub.tags.map(normalizeTag).filter(Boolean)
    const normEditTags = inspTags.map(normalizeTag).filter(Boolean)
    return (
      inspTitle.trim() !== selectedPub.title.trim() ||
      inspBody.trim() !== selectedPub.body.trim() ||
      inspAiLabeled !== Boolean(selectedPub.aiLabeled) ||
      JSON.stringify(normEditTags) !== JSON.stringify(normSavedTags)
    )
  }, [inspAiLabeled, inspBody, inspTags, inspTitle, selectedPub])

  // Partition into 3 agent-inbox-board columns
  const { needsYouPubs, queuePubs, publishedPubs } = useMemo(() => {
    const needsYou: DesktopPublicationRecord[] = []
    const queue: DesktopPublicationRecord[] = []
    const published: DesktopPublicationRecord[] = []
    for (const pub of filteredPublications) {
      const hasTrace = Boolean(runTraces[pub.id])
      if (pub.status === "awaiting_user" || pub.status === "failed" || hasTrace) {
        needsYou.push(pub)
      } else if (pub.status === "published") {
        published.push(pub)
      } else {
        queue.push(pub)
      }
    }
    return { needsYouPubs: needsYou, queuePubs: queue, publishedPubs: published }
  }, [filteredPublications, runTraces])

  const effectiveRightMode: RightPaneMode =
    rightMode === "composer" || (publications.length === 0 && !selectedPub)
      ? "composer"
      : "inspector"

  const selectedPubIndex = selectedPub
    ? filteredPublications.findIndex((p) => p.id === selectedPub.id)
    : -1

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

  const handleAttachVideoToSelected = async () => {
    if (!selectedPub) return
    setAttachingVideo(true)
    try {
      const picked = await ops.pickMediaFile("video")
      if (!picked) return
      await ops.updatePublication(selectedPub.id, { localVideoPath: picked })
      toast.success(t("ops.publish.dropVideoAttached"))
      await onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setAttachingVideo(false)
    }
  }

  const handleSaveInspectorEdits = async (): Promise<boolean> => {
    if (!selectedPub) return false
    setSavingInspector(true)
    try {
      await ops.updatePublication(selectedPub.id, {
        title: inspTitle.trim(),
        body: inspBody.trim(),
        tags: inspTags.map(normalizeTag).filter(Boolean),
        aiLabeled: inspAiLabeled,
      })
      toast.success(t("ops.publish.editsSaved"))
      await onChanged()
      return true
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
      return false
    } finally {
      setSavingInspector(false)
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
      if (saved[0]) {
        setSelectedPubId(saved[0].id)
      }
      setRightMode("inspector")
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
    const updatedAt = new Date().toISOString()

    if (res.captchaDetected) {
      setRunTraces((prev) => ({
        ...prev,
        [pub.id]: { kind: "captcha", message: res.error, updatedAt },
      }))
      toast.error(t("ops.publish.prefillCaptcha", { platform: platformLabel }))
    } else if (res.needsLogin) {
      setRunTraces((prev) => ({
        ...prev,
        [pub.id]: { kind: "needs_login", message: res.error, updatedAt },
      }))
      toast.error(t("ops.publish.prefillNeedsLogin", { platform: platformLabel }))
    } else if (!res.ok) {
      setRunTraces((prev) => ({
        ...prev,
        [pub.id]: { kind: "error", message: res.error, updatedAt },
      }))
      toast.error(res.error || t("common.requestFailed"))
    } else if (
      res.fileAttached &&
      (!res.fieldsFilled || res.fieldsFilled.length === 0)
    ) {
      setRunTraces((prev) => ({
        ...prev,
        [pub.id]: {
          kind: "video_only",
          fileAttached: true,
          fieldsFilled: [],
          updatedAt,
        },
      }))
      toast.info(t("ops.publish.prefillVideoOnly", { platform: platformLabel }))
    } else if (res.via === "extension") {
      setRunTraces((prev) => ({
        ...prev,
        [pub.id]: {
          kind: "awaiting_publish",
          fileAttached: Boolean(res.fileAttached),
          fieldsFilled: res.fieldsFilled ?? [],
          updatedAt,
        },
      }))
      if (
        res.fileAttached &&
        Array.isArray(res.fieldsFilled) &&
        res.fieldsFilled.length > 0
      ) {
        toast.success(
          t("ops.publish.prefillStartedWithVideo", { platform: platformLabel }),
        )
      } else if (Array.isArray(res.fieldsFilled) && res.fieldsFilled.length > 0) {
        toast.success(t("ops.publish.prefillStarted", { platform: platformLabel }))
      } else {
        toast.info(t("ops.publish.prefillAwaitVideo", { platform: platformLabel }))
      }
    } else if (res.via === "clipboard") {
      toast.success(t("ops.publish.prefillClipboard"))
    } else if (res.via === "external") {
      toast.success(t("ops.publish.prefillExternal", { platform: platformLabel }))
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
        setSelectedPubId(created.id)
        await launchPrefillAndToast(created)
      }
      setDraftCopies((prev) => {
        const idx = prev.findIndex((item) => item.platform === copy.platform)
        const next = prev.filter((item) => item.platform !== copy.platform)
        if (next.length === 0) {
          setActiveDraftPlatform(null)
          setRightMode("inspector")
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
    setSelectedPubId(pub.id)
    setRightMode("inspector")
    try {
      if (selectedPub?.id === pub.id && isInspectorDirty) {
        await ops.updatePublication(pub.id, {
          title: inspTitle.trim(),
          body: inspBody.trim(),
          tags: inspTags.map(normalizeTag).filter(Boolean),
          aiLabeled: inspAiLabeled,
        })
      }
      await launchPrefillAndToast(pub)
      await onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setPrefillingId(null)
    }
  }

  const handleCopyFallback = async (pub: DesktopPublicationRecord) => {
    const isCurrent = selectedPub?.id === pub.id
    const payload = formatFallbackCopy(
      isCurrent ? inspTitle : pub.title,
      isCurrent ? inspBody : pub.body,
      isCurrent ? inspTags : pub.tags,
    )
    try {
      await navigator.clipboard.writeText(payload)
      setCopiedFallbackId(pub.id)
      toast.success(t("ops.publish.copiedFallback"))
      window.setTimeout(() => {
        setCopiedFallbackId((prev) => (prev === pub.id ? null : prev))
      }, 1800)
    } catch {
      toast.error(t("common.requestFailed"))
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
      setRunTraces((prev) => {
        if (!(publishDialogTarget.id in prev)) return prev
        const next = { ...prev }
        delete next[publishDialogTarget.id]
        return next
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
      setRunTraces((prev) => {
        if (!(deletingTarget.id in prev)) return prev
        const next = { ...prev }
        delete next[deletingTarget.id]
        return next
      })
      if (selectedPubId === deletingTarget.id) {
        setSelectedPubId(null)
      }
      toast.success(t("ops.publish.deleted"))
      setDeletingTarget(null)
      await onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setDeleting(false)
    }
  }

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

  const selectPublication = (pub: DesktopPublicationRecord) => {
    setSelectedPubId(pub.id)
    setRightMode("inspector")
    sidePanel?.setIsOpen(true)
  }

  const renderCardStatusBadge = (pub: DesktopPublicationRecord) => {
    const trace = runTraces[pub.id]
    if (trace) {
      const label =
        trace.kind === "needs_login"
          ? t("ops.statusStrip.signedOut")
          : trace.kind === "captcha"
            ? t("ops.publish.interventionTitleCaptcha", {
                platform: t(`ops.platforms.${pub.platform}`),
              })
            : trace.kind === "video_only"
              ? t("ops.publish.status.awaiting_user")
              : trace.kind === "awaiting_publish"
                ? t("ops.publish.status.awaiting_user")
                : t("ops.publish.status.failed")
      return (
        <Badge tone={blockerBadgeTone(trace.kind)} dot>
          {label}
        </Badge>
      )
    }
    return (
      <Badge tone={statusBadgeTone(pub.status)} dot>
        {t(`ops.publish.status.${pub.status}`)}
      </Badge>
    )
  }

  const renderPlatformTile = (platform: SocialPlatformId) => (
    <span
      aria-hidden="true"
      className="grid size-[22px] shrink-0 place-items-center rounded-[6px] bg-background text-[9px] font-semibold tracking-tight text-muted-foreground shadow-[0_0_0_0.5px_rgba(0,0,0,0.09),0_1px_1.5px_rgba(0,0,0,0.06)]"
    >
      {platformMonogram(platform)}
    </span>
  )

  const renderBoardRow = (pub: DesktopPublicationRecord) => {
    const isSelected = effectiveRightMode === "inspector" && selectedPub?.id === pub.id
    return (
      <div
        key={pub.id}
        role="button"
        tabIndex={0}
        aria-pressed={isSelected}
        onClick={() => selectPublication(pub)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault()
            selectPublication(pub)
          }
        }}
        className={cn(
          "relative flex cursor-pointer flex-col gap-2 rounded-[10px] px-3 py-3.5 text-left transition-colors before:pointer-events-none before:absolute before:top-0 before:right-3 before:left-3 before:h-px before:bg-border before:transition-opacity first:before:hidden [&:hover]:before:opacity-0 [&:hover+*]:before:opacity-0 focus-visible:outline-2 focus-visible:outline-offset-2",
          isSelected
            ? "bg-background shadow-[0_0_0_0.5px_rgba(0,0,0,0.09),0_1px_2px_rgba(0,0,0,0.05)] before:opacity-0 [&+*]:before:opacity-0"
            : "hover:bg-foreground/[0.035]",
        )}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            {renderPlatformTile(pub.platform)}
            <span className="truncate text-[12px] font-medium text-muted-foreground">
              {t(`ops.platforms.${pub.platform}`)}
            </span>
          </div>
          {renderCardStatusBadge(pub)}
        </div>

        <div className="line-clamp-2 text-[13px] font-medium leading-snug text-foreground">
          {pub.title || t("common.untitled")}
        </div>

        {pub.body ? (
          <div className="line-clamp-1 text-[12px] leading-relaxed text-muted-foreground">
            {pub.body}
          </div>
        ) : null}

        {(pub.localVideoPath || pub.aiLabeled || pub.tags.length > 0) ? (
          <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px] text-muted-foreground/75">
            {pub.localVideoPath ? (
              <span className="inline-flex max-w-[140px] items-center gap-1">
                <Film className="size-3 shrink-0" />
                <span className="truncate">{fileBasename(pub.localVideoPath)}</span>
              </span>
            ) : null}
            {pub.aiLabeled ? (
              <span className="font-medium text-muted-foreground">
                {t("ops.publish.aiLabeledBadge")}
              </span>
            ) : null}
            {pub.tags.length > 0 ? (
              <span className="ml-auto font-mono text-[10.5px] tabular-nums">
                #{pub.tags.length}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    )
  }

  const renderBoardColumn = (
    key: string,
    title: string,
    dotClass: string,
    items: DesktopPublicationRecord[],
  ) => (
    <div
      key={key}
      className="flex min-h-[220px] flex-col gap-2 rounded-xl bg-foreground/[0.025] p-3"
    >
      <div className="flex items-center justify-between border-b border-border px-2 pb-2.5 pt-0.5">
        <div className="flex items-center gap-2">
          <span aria-hidden="true" className={cn("size-1.5 rounded-full", dotClass)} />
          <span className="text-[12px] font-medium text-foreground/80">{title}</span>
        </div>
        <span className="text-[11.5px] font-medium text-muted-foreground tabular-nums">
          {items.length}
        </span>
      </div>

      {items.length === 0 ? (
        <div className="flex flex-1 items-center justify-center px-3 py-10 text-center text-[12px] text-muted-foreground/60">
          {t("ops.publish.colEmpty")}
        </div>
      ) : (
        <div className="flex flex-col">{items.map(renderBoardRow)}</div>
      )}
    </div>
  )

  const selectedMeta = selectedPub ? getSocialPlatformMeta(selectedPub.platform) : null
  const activeTrace = selectedPub ? runTraces[selectedPub.id] : undefined
  const showIntervention =
    Boolean(selectedPub) &&
    (Boolean(activeTrace) ||
      selectedPub?.status === "awaiting_user" ||
      selectedPub?.status === "failed")
  const effectiveBlockerKind: PrefillBlockerKind | null = showIntervention
    ? (activeTrace?.kind ??
      (selectedPub?.status === "failed" ? "error" : "awaiting_publish"))
    : null
  const isDangerIntervention =
    effectiveBlockerKind === "captcha" || effectiveBlockerKind === "error"

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
      {/* Center Column — Board / List Canvas */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {/* Compact Toolbar */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-5 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl<ViewMode>
              size="sm"
              variant="tray"
              value={viewMode}
              onChange={setViewMode}
              options={[
                {
                  value: "board",
                  label: t("ops.publish.viewBoard"),
                  icon: <LayoutGrid className="size-3.5" />,
                },
                {
                  value: "list",
                  label: t("ops.publish.viewList"),
                  icon: <List className="size-3.5" />,
                },
              ]}
            />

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
                align="start"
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
              <Button variant="ghost" size="sm" onClick={() => setFilterValue({})}>
                {t("ops.publish.clearFilters")}
              </Button>
            ) : null}
          </div>

          <Button
            variant={effectiveRightMode === "composer" ? "secondary" : "primary"}
            size="sm"
            icon={<Plus className="size-3.5" />}
            onClick={() => {
              setRightMode("composer")
              sidePanel?.setIsOpen(true)
            }}
          >
            {t("ops.publish.newPackButton")}
          </Button>
        </div>

        {/* Top 6px Segmented Status Bar */}
        {publications.length > 0 && filteredPublications.length > 0 ? (
          <div className="shrink-0 px-5 pt-4">
            <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-foreground/[0.06]">
              {needsYouPubs.length > 0 ? (
                <div
                  className="h-full bg-amber-500 transition-[width] duration-300"
                  style={{
                    width: `${(needsYouPubs.length / filteredPublications.length) * 100}%`,
                  }}
                />
              ) : null}
              {queuePubs.length > 0 ? (
                <div
                  className="h-full bg-foreground/25 transition-[width] duration-300"
                  style={{
                    width: `${(queuePubs.length / filteredPublications.length) * 100}%`,
                  }}
                />
              ) : null}
              {publishedPubs.length > 0 ? (
                <div
                  className="h-full bg-emerald-500 transition-[width] duration-300"
                  style={{
                    width: `${(publishedPubs.length / filteredPublications.length) * 100}%`,
                  }}
                />
              ) : null}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-muted-foreground tabular-nums">
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="size-1.5 rounded-full bg-amber-500" />
                <span>{t("ops.publish.colNeedsYou")}</span>
                <span className="font-medium text-foreground">{needsYouPubs.length}</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="size-1.5 rounded-full bg-foreground/30" />
                <span>{t("ops.publish.colQueue")}</span>
                <span className="font-medium text-foreground">{queuePubs.length}</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="size-1.5 rounded-full bg-emerald-500" />
                <span>{t("ops.publish.colPublished")}</span>
                <span className="font-medium text-foreground">{publishedPubs.length}</span>
              </span>
            </div>
          </div>
        ) : null}

        {/* Canvas Content */}
        {publications.length === 0 ? (
          <div className="flex min-h-0 flex-1 items-center justify-center p-8">
            <EmptyState
              icon={<Upload className="size-6" />}
              title={t("ops.publish.emptyTitle")}
              text={t("ops.publish.emptyText")}
            />
          </div>
        ) : filteredPublications.length === 0 ? (
          <div className="flex min-h-0 flex-1 items-center justify-center p-8">
            <EmptyState
              icon={<SlidersHorizontal className="size-6" />}
              title={t("ops.publish.emptyTitle")}
              text={t("ops.publish.clearFilters")}
            />
          </div>
        ) : viewMode === "board" ? (
          <div className="grid flex-1 grid-cols-1 items-start gap-4 overflow-y-auto px-5 py-4 md:grid-cols-3">
            {renderBoardColumn(
              "needs-you",
              t("ops.publish.colNeedsYou"),
              "bg-amber-500",
              needsYouPubs,
            )}
            {renderBoardColumn(
              "queue",
              t("ops.publish.colQueue"),
              "bg-foreground/30",
              queuePubs,
            )}
            {renderBoardColumn(
              "published",
              t("ops.publish.colPublished"),
              "bg-emerald-500",
              publishedPubs,
            )}
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto px-5 py-4">
            <div className="hidden grid-cols-[minmax(140px,180px)_minmax(0,1fr)_auto_auto] items-center gap-3 border-b border-border px-2.5 pb-2 text-[11.5px] font-medium text-muted-foreground/70 sm:grid">
              <span>{t("ops.publish.filterPlatform")}</span>
              <span>{t("ops.publish.copyTitleLabel")}</span>
              <span className="text-right">{t("ops.publish.videoFileLabel")}</span>
              <span className="text-right">{t("ops.publish.filterStatus")}</span>
            </div>
            <div className="flex flex-col">
              {filteredPublications.map((pub) => {
                const isSelected =
                  effectiveRightMode === "inspector" && selectedPub?.id === pub.id
                return (
                  <div
                    key={pub.id}
                    className="border-b border-border py-0.5 last:border-b-0"
                  >
                    <div
                      role="button"
                      tabIndex={0}
                      aria-pressed={isSelected}
                      onClick={() => selectPublication(pub)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault()
                          selectPublication(pub)
                        }
                      }}
                      className={cn(
                        "grid min-h-[56px] cursor-pointer grid-cols-1 items-center gap-2 rounded-[10px] px-2.5 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 sm:grid-cols-[minmax(140px,180px)_minmax(0,1fr)_auto_auto] sm:gap-3",
                        isSelected
                          ? "bg-foreground/[0.05]"
                          : "hover:bg-foreground/[0.03]",
                      )}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        {renderPlatformTile(pub.platform)}
                        <span className="truncate text-[13px] font-medium text-foreground">
                          {t(`ops.platforms.${pub.platform}`)}
                        </span>
                      </div>

                      <div className="min-w-0">
                        <div className="truncate text-[13px] font-medium text-foreground">
                          {pub.title || t("common.untitled")}
                        </div>
                        {pub.body ? (
                          <div className="truncate text-[12px] text-muted-foreground">
                            {pub.body}
                          </div>
                        ) : null}
                      </div>

                      <div className="flex shrink-0 items-center gap-2 text-[11.5px] text-muted-foreground/80">
                        {pub.localVideoPath ? (
                          <span className="inline-flex max-w-[140px] items-center gap-1">
                            <Film className="size-3 shrink-0" />
                            <span className="truncate">
                              {fileBasename(pub.localVideoPath)}
                            </span>
                          </span>
                        ) : null}
                        {pub.aiLabeled ? (
                          <span>{t("ops.publish.aiLabeledBadge")}</span>
                        ) : null}
                        {pub.tags.length > 0 ? (
                          <span className="font-mono text-[11px] tabular-nums">
                            #{pub.tags.length}
                          </span>
                        ) : null}
                      </div>

                      <div className="flex shrink-0 items-center sm:justify-end">
                        {renderCardStatusBadge(pub)}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </div>

      {/* Right Column — Native Floating Right Sidebar (matches Chat WorkbenchPane) */}
      <StudioSidePanelPortal fallbackClassName="lg:w-[420px] xl:w-[450px]">
        {effectiveRightMode === "composer" ? (
          <>
            {/* Composer Sticky Top Bar */}
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-5 py-3">
              <div className="min-w-0">
                <h2 className="truncate text-[13px] font-medium text-foreground">
                  {t("ops.publish.composerTitle")}
                </h2>
              </div>
              {publications.length > 0 ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setRightMode("inspector")}
                >
                  {t("ops.publish.closeComposer")}
                </Button>
              ) : null}
            </div>

            {/* Composer Scrollable Body */}
            <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-5 py-4">
              {/* MP4 Picker Surface */}
              <div className="flex flex-col gap-2">
                <span className="text-[11.5px] font-medium text-muted-foreground/70">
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
                    "group flex min-h-[58px] cursor-pointer items-center justify-between gap-2 rounded-xl px-3.5 py-2.5 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2",
                    localVideoPath
                      ? "bg-foreground/[0.05]"
                      : "bg-foreground/[0.025] hover:bg-foreground/[0.04]",
                  )}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <div
                      className={cn(
                        "grid size-[28px] shrink-0 place-items-center rounded-[7px] bg-background shadow-[0_0_0_0.5px_rgba(0,0,0,0.09),0_1px_1.5px_rgba(0,0,0,0.06)]",
                        localVideoPath
                          ? "text-foreground"
                          : "text-muted-foreground group-hover:text-foreground",
                      )}
                    >
                      <Film className="size-3.5" />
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
                <Select
                  label={t("ops.publish.importProjectLabel")}
                  placeholder={t("ops.publish.importProjectPlaceholder")}
                  value={selectedProjectId}
                  onChange={handleSelectProject}
                  options={recentProjects.map((p) => ({ value: p.id, label: p.title }))}
                />
              ) : null}

              <TextField
                label={t("ops.publish.sourceTitleLabel")}
                placeholder={t("ops.publish.sourceTitlePlaceholder")}
                value={sourceTitle}
                onChange={(e) => setSourceTitle(e.target.value)}
              />

              <div className="border-t border-border pt-3">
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
                  <div className="mt-3 flex flex-col gap-4 rounded-xl bg-foreground/[0.025] p-3.5">
                    <TextArea
                      label={t("ops.publish.sourceSummaryLabel")}
                      placeholder={t("ops.publish.sourceSummaryPlaceholder")}
                      minRows={2}
                      maxRows={5}
                      value={sourceSummary}
                      onChange={(e) => setSourceSummary(e.target.value)}
                    />
                    <TagInput
                      label={t("ops.publish.baseTagsLabel")}
                      placeholder={t("ops.publish.baseTagsPlaceholder")}
                      value={baseTags}
                      onChange={setBaseTags}
                      normalize={normalizeTag}
                    />
                    <div className="flex flex-col gap-1.5">
                      <span className="text-[11.5px] font-medium text-muted-foreground/70">
                        {t("ops.publish.coverFileLabel")}
                      </span>
                      <div className="flex min-h-[38px] items-center justify-between gap-2 rounded-[9px] bg-background/70 px-3 py-1.5">
                        <span className="inline-flex min-w-0 items-center gap-1.5 truncate text-[12px] text-muted-foreground">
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
                ) : null}
              </div>

              <div className="flex flex-col gap-2.5 border-t border-border pt-4">
                <span className="text-[11.5px] font-medium text-muted-foreground/70">
                  {t("ops.publish.targetPlatformsLabel")}
                </span>
                <div className="grid grid-cols-2 gap-x-4 gap-y-2.5">
                  {SOCIAL_PLATFORM_CATALOG.map((platform) => (
                    <Checkbox
                      key={platform.id}
                      label={t(`ops.platforms.${platform.id}`)}
                      description={platform.aspectRatioHint}
                      checked={selectedPlatforms.includes(platform.id)}
                      onChange={() => togglePlatform(platform.id)}
                    />
                  ))}
                </div>
              </div>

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
              ) : null}

              {draftCopies.length > 0 && activeDraft && activeDraftMeta ? (
                <div className="flex flex-col gap-4 border-t border-border pt-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-medium text-foreground">
                        {t("ops.publish.generatedTitle")}
                      </span>
                      <span className="text-[11.5px] text-muted-foreground tabular-nums">
                        {t("ops.publish.reviewStageProgress", {
                          current: activeIdx + 1,
                          total: draftCopies.length,
                        })}
                      </span>
                    </div>
                    <div className="flex items-center gap-0.5">
                      <IconButton
                        variant="ghost"
                        size="sm"
                        disabled={activeIdx <= 0}
                        icon={<ChevronLeft className="size-3.5" />}
                        label={t("ops.publish.prevPlatform")}
                        onClick={() => {
                          const prev = draftCopies[activeIdx - 1]
                          if (prev) setActiveDraftPlatform(prev.platform)
                        }}
                      />
                      <IconButton
                        variant="ghost"
                        size="sm"
                        disabled={activeIdx >= draftCopies.length - 1}
                        icon={<ChevronRight className="size-3.5" />}
                        label={t("ops.publish.nextPlatform")}
                        onClick={() => {
                          const next = draftCopies[activeIdx + 1]
                          if (next) setActiveDraftPlatform(next.platform)
                        }}
                      />
                    </div>
                  </div>

                  {/* Platform Switcher Pills */}
                  <div className="flex flex-wrap gap-1.5">
                    {draftCopies.map((copy) => {
                      const isActive = copy.platform === activeDraft.platform
                      return (
                        <Button
                          key={copy.platform}
                          variant={isActive ? "primary" : "secondary"}
                          size="sm"
                          onClick={() => setActiveDraftPlatform(copy.platform)}
                        >
                          <span className="inline-flex items-center gap-1">
                            <span>{t(`ops.platforms.${copy.platform}`)}</span>
                            <span
                              className={cn(
                                "font-mono text-[10px] tabular-nums",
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

                  <div className="flex flex-wrap items-center gap-3 text-[11.5px] text-muted-foreground tabular-nums">
                    <span>{activeDraftMeta.aspectRatioHint}</span>
                    <span>
                      {t("ops.publish.charCount", { count: activeDraft.body.length })}
                    </span>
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
                    maxRows={8}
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

                  <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3.5">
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
                  </div>
                </div>
              ) : null}
            </div>

            {/* Composer Sticky Footer */}
            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border px-5 py-3">
              <span className="min-w-0 truncate text-[11px] text-muted-foreground">
                {canGenerate ? t("ops.publish.inspectorTitle") : t("ops.publish.readyHint")}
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
            </div>
          </>
        ) : !selectedPub || !selectedMeta ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
            <p className="text-[13px] text-muted-foreground">
              {t("ops.publish.selectCardHint")}
            </p>
            <Button
              variant="secondary"
              size="sm"
              icon={<Plus className="size-3.5" />}
              onClick={() => setRightMode("composer")}
            >
              {t("ops.publish.newPackButton")}
            </Button>
          </div>
        ) : (
          <>
            {/* Inspector Sticky Top Bar */}
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-5 py-3">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                {renderPlatformTile(selectedPub.platform)}
                <span className="text-[13px] font-medium text-foreground">
                  {t(`ops.platforms.${selectedPub.platform}`)}
                </span>
                <span className="text-[11.5px] text-muted-foreground/70">
                  {selectedMeta.aspectRatioHint}
                </span>
                {renderCardStatusBadge(selectedPub)}
              </div>

              <div className="flex shrink-0 items-center gap-0.5">
                <IconButton
                  variant="ghost"
                  size="sm"
                  disabled={selectedPubIndex <= 0}
                  icon={<ChevronLeft className="size-3.5" />}
                  label={t("ops.publish.prevPlatform")}
                  onClick={() => {
                    const prev = filteredPublications[selectedPubIndex - 1]
                    if (prev) setSelectedPubId(prev.id)
                  }}
                />
                <IconButton
                  variant="ghost"
                  size="sm"
                  disabled={
                    selectedPubIndex < 0 ||
                    selectedPubIndex >= filteredPublications.length - 1
                  }
                  icon={<ChevronRight className="size-3.5" />}
                  label={t("ops.publish.nextPlatform")}
                  onClick={() => {
                    const next = filteredPublications[selectedPubIndex + 1]
                    if (next) setSelectedPubId(next.id)
                  }}
                />
                <IconButton
                  variant="ghost"
                  size="sm"
                  icon={<Trash2 className="size-3.5" />}
                  label={t("common.delete")}
                  onClick={() => setDeletingTarget(selectedPub)}
                />
              </div>
            </div>

            {/* Inspector Scrollable Body */}
            <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-5 py-4">
              {/* Persistent Action-Required Intervention Block */}
              {showIntervention && effectiveBlockerKind ? (
                <div
                  className={cn(
                    "flex flex-col gap-3 rounded-[10px] p-3.5",
                    isDangerIntervention
                      ? "bg-red-500/[0.07]"
                      : "bg-amber-500/[0.08]",
                  )}
                >
                  <div className="flex items-start gap-2">
                    {isDangerIntervention ? (
                      <AlertCircle className="mt-0.5 size-4 shrink-0 text-red-500" />
                    ) : (
                      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-500" />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="text-[13px] font-medium text-foreground">
                        {effectiveBlockerKind === "needs_login"
                          ? t("ops.publish.interventionTitleLogin", {
                              platform: t(`ops.platforms.${selectedPub.platform}`),
                            })
                          : effectiveBlockerKind === "captcha"
                            ? t("ops.publish.interventionTitleCaptcha", {
                                platform: t(`ops.platforms.${selectedPub.platform}`),
                              })
                            : effectiveBlockerKind === "video_only"
                              ? t("ops.publish.interventionTitleVideoOnly", {
                                  platform: t(`ops.platforms.${selectedPub.platform}`),
                                })
                              : effectiveBlockerKind === "awaiting_publish"
                                ? t("ops.publish.interventionTitleAwaiting", {
                                    platform: t(`ops.platforms.${selectedPub.platform}`),
                                  })
                                : t("ops.publish.interventionTitleFailed", {
                                    platform: t(`ops.platforms.${selectedPub.platform}`),
                                  })}
                      </p>
                      {activeTrace?.message ? (
                        <p className="mt-0.5 text-[12px] text-muted-foreground">
                          {activeTrace.message}
                        </p>
                      ) : null}
                    </div>
                  </div>

                  {/* 3-Step Trace */}
                  <div className="flex flex-col gap-1.5 pl-6 text-[12px]">
                    <div className="flex items-center gap-2 text-foreground/85">
                      <CheckCircle2 className="size-3.5 shrink-0 text-emerald-500" />
                      <span>{t("ops.publish.interventionStepCopy")}</span>
                    </div>
                    <div className="flex items-center gap-2 text-foreground/85">
                      <CheckCircle2 className="size-3.5 shrink-0 text-emerald-500" />
                      <span>
                        {activeTrace?.fileAttached || selectedPub.localVideoPath
                          ? t("ops.publish.interventionStepMedia")
                          : t("ops.publish.interventionStepTab")}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 font-medium text-foreground">
                      {isDangerIntervention ? (
                        <AlertCircle className="size-3.5 shrink-0 text-red-500" />
                      ) : (
                        <TriangleAlert className="size-3.5 shrink-0 text-amber-500" />
                      )}
                      <span>
                        {effectiveBlockerKind === "needs_login"
                          ? t("ops.publish.interventionStepLoginWait")
                          : effectiveBlockerKind === "captcha"
                            ? t("ops.publish.interventionStepCaptchaWait")
                            : effectiveBlockerKind === "video_only"
                              ? t("ops.publish.interventionStepFieldsWait")
                              : effectiveBlockerKind === "awaiting_publish"
                                ? t("ops.publish.interventionStepPublishWait")
                                : activeTrace?.message ||
                                  t("ops.publish.interventionTitleFailed", {
                                    platform: t(`ops.platforms.${selectedPub.platform}`),
                                  })}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <Button
                      variant="primary"
                      size="sm"
                      loading={prefillingId === selectedPub.id}
                      icon={<Upload className="size-3.5" />}
                      onClick={() => void handleLaunchPrefill(selectedPub)}
                    >
                      {t("ops.publish.actionRetryPrefill")}
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={
                        copiedFallbackId === selectedPub.id ? (
                          <Check className="size-3.5" />
                        ) : (
                          <Copy className="size-3.5" />
                        )
                      }
                      onClick={() => void handleCopyFallback(selectedPub)}
                    >
                      {copiedFallbackId === selectedPub.id
                        ? t("common.copied")
                        : t("ops.publish.actionCopyFallback")}
                    </Button>
                    {effectiveBlockerKind === "awaiting_publish" &&
                    selectedPub.status !== "published" ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={<CheckCircle2 className="size-3.5" />}
                        onClick={() => openMarkPublished(selectedPub)}
                      >
                        {t("ops.publish.markPublished")}
                      </Button>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {/* Single-Platform Copy Workbench */}
              <div className="flex flex-col gap-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11.5px] font-medium text-muted-foreground/70">
                    {t("ops.publish.inspectorTitle")}
                  </span>
                  <span className="text-[11.5px] text-muted-foreground/70 tabular-nums">
                    {t("ops.publish.charCount", { count: inspBody.length })}
                  </span>
                </div>

                <TextField
                  label={t("ops.publish.copyTitleLabel")}
                  value={inspTitle}
                  onChange={(e) => setInspTitle(e.target.value)}
                />
                <TextArea
                  label={t("ops.publish.copyBodyLabel")}
                  minRows={5}
                  maxRows={12}
                  value={inspBody}
                  onChange={(e) => setInspBody(e.target.value)}
                />
                <TagInput
                  label={t("ops.publish.copyTagsLabel")}
                  placeholder={t("ops.publish.copyTagsPlaceholder")}
                  value={inspTags}
                  onChange={setInspTags}
                  normalize={normalizeTag}
                />

                <div className="border-t border-border pt-4">
                  <Switch
                    placement="end"
                    size="sm"
                    label={t("ops.publish.aiDisclosureLabel")}
                    description={t("ops.publish.aiDisclosureDesc")}
                    checked={inspAiLabeled}
                    onChange={(e) => setInspAiLabeled(e.target.checked)}
                  />
                </div>

                {/* Local MP4 Row */}
                <div className="flex items-center justify-between gap-2 border-t border-border pt-4">
                  <span className="inline-flex min-w-0 items-center gap-2 text-[12px] text-muted-foreground">
                    <span
                      aria-hidden="true"
                      className="grid size-[22px] shrink-0 place-items-center rounded-[6px] bg-background text-muted-foreground shadow-[0_0_0_0.5px_rgba(0,0,0,0.09),0_1px_1.5px_rgba(0,0,0,0.06)]"
                    >
                      <Film className="size-3" />
                    </span>
                    <span className="truncate">
                      {selectedPub.localVideoPath
                        ? fileBasename(selectedPub.localVideoPath)
                        : t("ops.publish.noFileSelected")}
                    </span>
                  </span>
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={attachingVideo}
                    icon={<FolderOpen className="size-3.5" />}
                    onClick={() => void handleAttachVideoToSelected()}
                  >
                    {selectedPub.localVideoPath
                      ? t("ops.publish.pickVideo")
                      : t("ops.publish.attachVideoNow")}
                  </Button>
                </div>

                {isInspectorDirty ? (
                  <div className="flex justify-end pt-1">
                    <Button
                      variant="primary"
                      size="sm"
                      loading={savingInspector}
                      icon={<Save className="size-3.5" />}
                      onClick={() => void handleSaveInspectorEdits()}
                    >
                      {t("ops.publish.saveEdits")}
                    </Button>
                  </div>
                ) : null}
              </div>
            </div>

            {/* Inspector Sticky Footer */}
            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border px-5 py-3">
              <div>
                {selectedPub.publishedUrl ? (
                  <a
                    href={selectedPub.publishedUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground hover:underline"
                  >
                    <ExternalLink className="size-3.5" />
                    <span>{t("ops.publish.openPublished")}</span>
                  </a>
                ) : selectedPub.status !== "published" ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<CheckCircle2 className="size-3.5" />}
                    onClick={() => openMarkPublished(selectedPub)}
                  >
                    {t("ops.publish.markPublished")}
                  </Button>
                ) : null}
              </div>

              <Tooltip content={t("ops.publish.prefillHelper")}>
                <Button
                  variant="primary"
                  size="sm"
                  loading={prefillingId === selectedPub.id}
                  icon={<Upload className="size-3.5" />}
                  onClick={() => void handleLaunchPrefill(selectedPub)}
                >
                  {t("ops.publish.prefillUpload")}
                </Button>
              </Tooltip>
            </div>
          </>
        )}
      </StudioSidePanelPortal>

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
