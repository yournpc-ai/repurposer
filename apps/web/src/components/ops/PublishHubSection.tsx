import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useNavigate } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { Badge, type BadgeTone } from "@/components/ui/badge-clean"
import {
  StudioSidePanelPortal,
  useOptionalStudioSidePanel,
} from "@/components/StudioSidePanelContext"
import { Button } from "@/components/ui/button-clean"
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
  ArrowUpRight,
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
  Play,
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
  type DesktopCreatorProfile,
  type DesktopGeneratedPlatformCopy,
  type DesktopGuardrailPolicyMode,
  type DesktopOpsBridge,
  type DesktopProjectOutputSummary,
  type DesktopPublicationRecord,
  type DesktopPublicationStatus,
  type SocialPlatformId,
} from "@/lib/opsTypes"
import { PlatformIcon, PlatformTile } from "@/components/publish/PlatformIcon"
import { PlatformPhonePreview } from "@/components/ops/PlatformPhonePreview"
import {
  exportPlatformVariants,
  type VariantAdaptMode,
  type VariantPlatformId,
} from "@/lib/libraryDocs"
import type { SafeZonePreviewPlatform } from "@/lib/platformSafeZones"
import { cn } from "@/lib/utils"

interface PublishHubSectionProps {
  ops: DesktopOpsBridge
  publications: DesktopPublicationRecord[]
  activeProfileId: string | null
  activeProfile?: DesktopCreatorProfile | null
  initialProjectId?: string | null
  initialOutputId?: string | null
  onConsumedHandoff?: () => void
  onReturnToProject?: () => void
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

type RightPaneMode = "inspector" | "composer"
type InlineVariantMode = "source" | "subtle_dedup" | "reframe_pad" | "reframe_crop"

function toVariantPlatformId(
  platform: SocialPlatformId,
  stagedAspect: string | null,
): VariantPlatformId {
  if (platform === "instagram") return "instagram_reels"
  if (platform === "youtube") {
    return stagedAspect === "9:16" ? "youtube_shorts" : "youtube"
  }
  return platform
}

function defaultTargetAspectForPlatform(
  platform: VariantPlatformId,
  mode: VariantAdaptMode,
): "source" | "9:16" | "16:9" | "3:4" {
  if (mode === "subtle_dedup" || mode === "exact") return "source"
  switch (platform) {
    case "youtube":
    case "bilibili":
    case "x":
      return "16:9"
    case "xiaohongshu":
      return "3:4"
    default:
      return "9:16"
  }
}

interface GuardrailViolation {
  id: string
  mode: "enforce" | "monitor"
  message: string
}

interface ReleasePackGroup {
  groupKey: string
  batchId: string | null
  projectId: string | null
  outputId: string | null
  primaryTitle: string
  localVideoPath: string | null
  coverPath: string | null
  items: DesktopPublicationRecord[]
  publishedCount: number
  needsYouCount: number
  readyCount: number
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

const PLATFORM_CAPS: Record<SocialPlatformId, { titleMax: number; bodyMax: number }> = {
  youtube: { titleMax: 100, bodyMax: 5000 },
  x: { titleMax: 100, bodyMax: 280 },
  tiktok: { titleMax: 100, bodyMax: 2200 },
  instagram: { titleMax: 100, bodyMax: 2200 },
  xiaohongshu: { titleMax: 20, bodyMax: 1000 },
  douyin: { titleMax: 30, bodyMax: 1000 },
  bilibili: { titleMax: 80, bodyMax: 2000 },
  channels: { titleMax: 16, bodyMax: 1000 },
}

const DEFAULT_HYPE_WORDS = ["100%", "绝对第一", "全网最强", "必火", "guaranteed", "best ever"]

const UUID_LIKE_RE =
  /^[\da-f]{8}[\s-][\da-f]{1,4}(?:[\s-][\da-f]{1,4})*(?:[\s-][\da-f]{1,12})?(?:\.[a-z0-9]{2,5})?(?:\.{3}|…)?$/i

function isUuidLikeText(raw: string | null | undefined): boolean {
  const s = (raw ?? "").trim()
  return Boolean(s) && UUID_LIKE_RE.test(s)
}

function cleanDisplayTitle(
  rawTitle: string | null | undefined,
  fallbackTitle: string,
): string {
  const trimmed = (rawTitle ?? "").trim()
  if (!trimmed || isUuidLikeText(trimmed)) return fallbackTitle
  return trimmed
}

function cleanDisplaySnippet(rawBody: string | null | undefined): string {
  const compact = (rawBody ?? "").replace(/\s+/g, " ").trim()
  if (!compact) return ""
  return compact
    .replace(
      /[\da-f]{8}[\s-][\da-f]{4}(?:[\s-][\da-f]{1,12})*(?:\.{3}|…)?/gi,
      "",
    )
    .replace(/^[\s—·|,，。:：-]+/, "")
    .replace(/\s*[—·|]\s*(?=[—·|]|$)/g, "")
    .replace(/\s{2,}/g, " ")
    .trim()
}

interface RecentCloudExportCard {
  id: string
  projectId: string
  projectTitle: string | null
  title: string
  posterUrl: string | null
  durationSeconds: number | null
  parentOutputId: string | null
}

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

function evaluateCopyGuardrails(
  platform: SocialPlatformId,
  title: string,
  body: string,
  profile: DesktopCreatorProfile | null | undefined,
  t: (key: string, vars?: Record<string, unknown>) => string,
): GuardrailViolation[] {
  const out: GuardrailViolation[] = []
  const caps = PLATFORM_CAPS[platform]
  const platformLabel = t(`ops.platforms.${platform}`)
  const lengthMode: DesktopGuardrailPolicyMode = profile?.guardrails?.lengthLimit ?? "enforce"
  const hypeMode: DesktopGuardrailPolicyMode = profile?.guardrails?.noHype ?? "enforce"

  if (lengthMode !== "off") {
    if (title.trim().length > caps.titleMax) {
      out.push({
        id: "title-cap",
        mode: lengthMode,
        message: t("ops.v2.guardrailTitleCap", {
          platform: platformLabel,
          len: title.trim().length,
          max: caps.titleMax,
        }),
      })
    }
    if (body.trim().length > caps.bodyMax) {
      out.push({
        id: "body-cap",
        mode: lengthMode,
        message: t("ops.v2.guardrailBodyCap", {
          platform: platformLabel,
          len: body.trim().length,
          max: caps.bodyMax,
        }),
      })
    }
  }

  if (hypeMode !== "off") {
    const combined = `${title}\n${body}`.toLowerCase()
    const terms = [...(profile?.bannedWords ?? []), ...DEFAULT_HYPE_WORDS]
    for (const term of terms) {
      const clean = term.trim()
      if (!clean) continue
      if (combined.includes(clean.toLowerCase())) {
        out.push({
          id: `banned-${clean}`,
          mode: hypeMode,
          message: t("ops.v2.guardrailBannedHit", { word: clean }),
        })
        break
      }
    }
  }

  return out
}

export function PublishHubSection({
  ops,
  publications,
  activeProfileId,
  activeProfile,
  initialProjectId,
  initialOutputId,
  onConsumedHandoff,
  onReturnToProject,
  onChanged,
}: PublishHubSectionProps) {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const sidePanel = useOptionalStudioSidePanel()

  const [rightMode, setRightMode] = useState<RightPaneMode>(() =>
    initialProjectId || publications.length === 0 ? "composer" : "inspector",
  )
  const userToggledModeRef = useRef(Boolean(initialProjectId))
  const [selectedPubId, setSelectedPubId] = useState<string | null>(
    () => publications[0]?.id ?? null,
  )
  const [runTraces, setRunTraces] = useState<Record<string, PrefillRunTrace>>({})
  const [recentExports, setRecentExports] = useState<RecentCloudExportCard[]>([])

  // When async SQLite publications hydrate after mount, auto-focus the inspector so the
  // existing publish packs and an empty composer form never fight for attention on first load.
  useEffect(() => {
    if (
      publications.length > 0 &&
      !initialProjectId &&
      !userToggledModeRef.current &&
      rightMode === "composer"
    ) {
      setRightMode("inspector")
      setSelectedPubId((prev) => prev ?? publications[0]!.id)
    }
  }, [initialProjectId, publications, rightMode])

  useEffect(() => {
    let active = true
    void Promise.resolve(
      apiFetch("/api/v1/assets/library?category=exports&page=1&page_size=12", {
        toast: false,
      }),
    )
      .then(async (res) => {
        if (!active || !res || !res.ok) return
        const data = (await res.json()) as {
          exports?: Array<{
            id?: string
            project_id?: string
            project_title?: string | null
            title?: string
            poster_url?: string | null
            duration_seconds?: number | null
            parent_output_id?: string | null
          }>
        }
        const rows = Array.isArray(data.exports) ? data.exports : []
        const masters = rows
          .filter(
            (r): r is NonNullable<typeof r> & { id: string; project_id: string } =>
              Boolean(r?.id && r?.project_id && !r.parent_output_id),
          )
          .slice(0, 6)
          .map((r) => ({
            id: r.id,
            projectId: r.project_id,
            projectTitle: r.project_title ?? null,
            title: cleanDisplayTitle(r.title, r.project_title || t("ops.publish.untitledVideo")),
            posterUrl: r.poster_url ?? null,
            durationSeconds:
              typeof r.duration_seconds === "number" ? r.duration_seconds : null,
            parentOutputId: r.parent_output_id ?? null,
          }))
        if (active) setRecentExports(masters)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [t])

  // Composer state
  const [recentProjects, setRecentProjects] = useState<Array<{ id: string; title: string }>>([])
  const [selectedProjectId, setSelectedProjectId] = useState<string>(initialProjectId ?? "")
  const [projectOutputs, setProjectOutputs] = useState<DesktopProjectOutputSummary[]>([])
  const [selectedOutputId, setSelectedOutputId] = useState<string>(initialOutputId ?? "")
  const [playbackUrlByOutputId, setPlaybackUrlByOutputId] = useState<Record<string, string>>({})
  const [variantMode, setVariantMode] = useState<InlineVariantMode>("source")
  const [exportingVariants, setExportingVariants] = useState(false)
  const [stagingCloud, setStagingCloud] = useState(false)
  const [stagedAspect, setStagedAspect] = useState<string | null>(null)
  const [composerPreviewPlatform, setComposerPreviewPlatform] =
    useState<SafeZonePreviewPlatform>("tiktok")
  const [showComposerPreview, setShowComposerPreview] = useState(false)
  const [showSourcePicker, setShowSourcePicker] = useState(false)
  const [showDevicePreview, setShowDevicePreview] = useState(false)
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
  const [refiningDraft, setRefiningDraft] = useState(false)
  const [savingBatch, setSavingBatch] = useState(false)
  const [savingPrefillPlatform, setSavingPrefillPlatform] =
    useState<SocialPlatformId | null>(null)

  // Inspector state
  const [inspTitle, setInspTitle] = useState("")
  const [inspBody, setInspBody] = useState("")
  const [inspTags, setInspTags] = useState<string[]>([])
  const [inspAiLabeled, setInspAiLabeled] = useState(false)
  const [savingInspector, setSavingInspector] = useState(false)
  const [refiningInspector, setRefiningInspector] = useState(false)
  const [attachingVideo, setAttachingVideo] = useState(false)
  const [copiedFallbackId, setCopiedFallbackId] = useState<string | null>(null)

  // Filters & prefill actions
  const [filterOpen, setFilterOpen] = useState(false)
  const [filterValue, setFilterValue] = useState<FilterValue>({})
  const [prefillingId, setPrefillingId] = useState<string | null>(null)
  const [batchPrefillingKey, setBatchPrefillingKey] = useState<string | null>(null)
  const [deletingTarget, setDeletingTarget] = useState<DesktopPublicationRecord | null>(null)
  const [deleting, setDeleting] = useState(false)

  // Mark published dialog
  const [publishDialogTarget, setPublishDialogTarget] =
    useState<DesktopPublicationRecord | null>(null)
  const [publishedUrl, setPublishedUrl] = useState("")
  const [publishNotes, setPublishNotes] = useState("")
  const [markingPublished, setMarkingPublished] = useState(false)

  const consumedHandoffKeyRef = useRef<string | null>(null)

  useEffect(() => {
    let active = true
    void Promise.resolve(apiFetch("/api/v1/projects?limit=20", { toast: false }))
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

  const applyStagedCloudOutput = useCallback(
    async (projectId: string, outputId?: string | null) => {
      if (!ops.stageCloudOutput) return
      setStagingCloud(true)
      try {
        const [outputsList, staged] = await Promise.all([
          ops.listProjectOutputs ? ops.listProjectOutputs(projectId).catch(() => []) : Promise.resolve([]),
          ops.stageCloudOutput({ projectId, outputId }),
        ])
        setProjectOutputs(outputsList)
        setSelectedProjectId(staged.projectId)
        setSelectedOutputId(staged.outputId)
        setSourceTitle(staged.title)
        if (staged.summary) {
          setSourceSummary(staged.summary)
          setShowOptionalDetails(true)
        }
        if (staged.localVideoPath) setLocalVideoPath(staged.localVideoPath)
        if (staged.coverPath) setCoverPath(staged.coverPath)
        setStagedAspect(staged.aspectRatio)
        if (staged.recommendedPlatforms.length > 0) {
          setSelectedPlatforms(staged.recommendedPlatforms)
        }
        toast.success(
          t("ops.v2.stagedOutputToast", {
            title: staged.title,
            aspect: staged.aspectRatio,
          }),
        )
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
      } finally {
        setStagingCloud(false)
      }
    },
    [ops, t],
  )

  // Auto-consume Workbench / Assets "Distribute" deep link handoff
  useEffect(() => {
    if (!initialProjectId) return
    const key = `${initialProjectId}:${initialOutputId ?? ""}`
    if (consumedHandoffKeyRef.current === key) return
    consumedHandoffKeyRef.current = key
    setRightMode("composer")
    sidePanel?.setIsOpen(true)
    void applyStagedCloudOutput(initialProjectId, initialOutputId).finally(() => {
      onConsumedHandoff?.()
    })
  }, [initialProjectId, initialOutputId, applyStagedCloudOutput, onConsumedHandoff, sidePanel])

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

  const isPubNeedsYou = useCallback(
    (pub: DesktopPublicationRecord) =>
      pub.status === "awaiting_user" ||
      pub.status === "failed" ||
      Boolean(runTraces[pub.id]),
    [runTraces],
  )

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

  // Group publications into Single-Video Release Packs!
  const releasePacks = useMemo<ReleasePackGroup[]>(() => {
    const groups = new Map<string, DesktopPublicationRecord[]>()
    for (const pub of filteredPublications) {
      const key =
        pub.batchId ||
        (pub.outputId ? `out:${pub.outputId}` : null) ||
        (pub.localVideoPath ? `file:${pub.localVideoPath}` : null) ||
        `single:${pub.id}`
      const list = groups.get(key) ?? []
      list.push(pub)
      groups.set(key, list)
    }

    const out: ReleasePackGroup[] = []
    for (const [groupKey, items] of groups.entries()) {
      const lead = items[0]!
      let publishedCount = 0
      let needsYouCount = 0
      let readyCount = 0
      for (const item of items) {
        if (item.status === "published") publishedCount += 1
        else if (isPubNeedsYou(item)) needsYouCount += 1
        else readyCount += 1
      }
      const matchedExport = lead.outputId
        ? recentExports.find((e) => e.id === lead.outputId)
        : null
      const matchedProject = lead.projectId
        ? recentProjects.find((p) => p.id === lead.projectId)
        : null
      const rawBasename = fileBasename(lead.localVideoPath)
      const safeFileLabel =
        rawBasename && !isUuidLikeText(rawBasename) ? rawBasename : null
      const fallbackTitle =
        matchedExport?.title ||
        matchedProject?.title ||
        safeFileLabel ||
        t("ops.publish.untitledVideo")
      out.push({
        groupKey,
        batchId: lead.batchId,
        projectId: lead.projectId,
        outputId: lead.outputId,
        primaryTitle: cleanDisplayTitle(lead.title, fallbackTitle),
        localVideoPath: items.find((i) => i.localVideoPath)?.localVideoPath ?? null,
        coverPath: items.find((i) => i.coverPath)?.coverPath ?? null,
        items,
        publishedCount,
        needsYouCount,
        readyCount,
      })
    }
    return out
  }, [filteredPublications, isPubNeedsYou, recentExports, recentProjects, t])

  const [foldedGroups, setFoldedGroups] = useState<Record<string, boolean>>({})

  const toggleFoldGroup = useCallback((groupKey: string) => {
    setFoldedGroups((prev) => ({ ...prev, [groupKey]: !prev[groupKey] }))
  }, [])

  const selectedPub = useMemo(() => {
    if (selectedPubId) {
      const exact = filteredPublications.find((p) => p.id === selectedPubId)
      if (exact) return exact
    }
    return filteredPublications[0] ?? null
  }, [filteredPublications, selectedPubId])

  const fetchedPlaybackIdsRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    const ids = [selectedOutputId, selectedPub?.outputId].filter(
      (id): id is string => Boolean(id) && !fetchedPlaybackIdsRef.current.has(id!),
    )
    if (ids.length === 0) return
    let active = true
    for (const id of ids) {
      fetchedPlaybackIdsRef.current.add(id)
      void Promise.resolve(apiFetch(`/api/v1/outputs/${id}/playback`, { toast: false }))
        .then(async (res) => {
          if (!active || !res || !res.ok) return
          const data = (await res.json()) as { url?: string | null }
          const resolved = typeof data?.url === "string" ? data.url.trim() : ""
          if (!active || !resolved) return
          setPlaybackUrlByOutputId((prev) =>
            prev[id] === resolved ? prev : { ...prev, [id]: resolved },
          )
        })
        .catch(() => {})
    }
    return () => {
      active = false
    }
  }, [selectedOutputId, selectedPub?.outputId])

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
        setShowSourcePicker(false)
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

  const handleSelectProject = async (projectId: string, preferredOutputId?: string) => {
    setSelectedProjectId(projectId)
    setSelectedOutputId(preferredOutputId ?? "")
    setShowSourcePicker(false)
    setProjectOutputs([])
    const found = recentProjects.find((p) => p.id === projectId)
    if (found) setSourceTitle(found.title)
    if (ops.listProjectOutputs) {
      try {
        const list = await ops.listProjectOutputs(projectId)
        setProjectOutputs(list)
        const targetId =
          (preferredOutputId && list.some((o) => o.id === preferredOutputId)
            ? preferredOutputId
            : list[0]?.id) ?? preferredOutputId
        if (targetId) {
          await applyStagedCloudOutput(projectId, targetId)
        }
      } catch {
        // fallback to title only when offline
      }
    } else if (preferredOutputId) {
      await applyStagedCloudOutput(projectId, preferredOutputId)
    }
  }

  const handleSelectOutput = async (outputId: string) => {
    setSelectedOutputId(outputId)
    setShowSourcePicker(false)
    if (selectedProjectId) {
      await applyStagedCloudOutput(selectedProjectId, outputId)
    }
  }

  const resolvedTitle =
    sourceTitle.trim() ||
    (localVideoPath
      ? (() => {
          const base = fileBasename(localVideoPath).replace(/\.[^.]+$/, "").trim()
          return isLikelyUuidTitle(base) ? "" : base
        })()
      : "")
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
      const mapped: EditableDraftCopy[] = generated.map((c) => ({
        platform: c.platform,
        title: c.title,
        body: c.body,
        tags: c.tags.map(normalizeTag).filter(Boolean),
        aiLabeled: Boolean(c.aiLabeled),
      }))
      setDraftCopies(mapped)
      setActiveDraftPlatform(mapped[0]?.platform ?? null)
      toast.success(t("ops.publish.generatedSuccess", { count: mapped.length }))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setGenerating(false)
    }
  }

  const updateDraftCopy = (
    platform: SocialPlatformId,
    patch: Partial<Omit<EditableDraftCopy, "platform">>,
  ) => {
    setDraftCopies((prev) =>
      prev.map((c) => (c.platform === platform ? { ...c, ...patch } : c)),
    )
  }

  const handleRefineDraftCopy = async (draft: EditableDraftCopy) => {
    if (!ops.refinePlatformCopy) return
    setRefiningDraft(true)
    try {
      const lang: "zh" | "en" = i18n.language.startsWith("zh") ? "zh" : "en"
      const refined = await ops.refinePlatformCopy({
        platform: draft.platform,
        title: draft.title,
        body: draft.body,
        tags: draft.tags,
        profileId: activeProfileId,
        mode: "shorten",
        language: lang,
      })
      updateDraftCopy(draft.platform, {
        title: refined.title,
        body: refined.body,
        tags: refined.tags,
      })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setRefiningDraft(false)
    }
  }

  const handleRefineInspectorCopy = async () => {
    if (!selectedPub || !ops.refinePlatformCopy) return
    setRefiningInspector(true)
    try {
      const lang: "zh" | "en" = i18n.language.startsWith("zh") ? "zh" : "en"
      const refined = await ops.refinePlatformCopy({
        platform: selectedPub.platform,
        title: inspTitle,
        body: inspBody,
        tags: inspTags,
        profileId: activeProfileId,
        mode: "shorten",
        language: lang,
      })
      setInspTitle(refined.title)
      setInspBody(refined.body)
      setInspTags(refined.tags)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setRefiningInspector(false)
    }
  }

  const recordPrefillTrace = useCallback(
    (
      pub: DesktopPublicationRecord,
      res: Awaited<ReturnType<DesktopOpsBridge["launchPublishPrefill"]>>,
    ) => {
      const platformLabel = t(`ops.platforms.${pub.platform}`)
      if (res.captchaDetected) {
        setRunTraces((prev) => ({
          ...prev,
          [pub.id]: {
            kind: "captcha",
            message: res.error,
            updatedAt: new Date().toISOString(),
          },
        }))
        toast.error(t("ops.publish.prefillCaptcha", { platform: platformLabel }))
        return
      }
      if (res.needsLogin) {
        setRunTraces((prev) => ({
          ...prev,
          [pub.id]: {
            kind: "needs_login",
            message: res.error,
            updatedAt: new Date().toISOString(),
          },
        }))
        toast.error(t("ops.publish.prefillNeedsLogin", { platform: platformLabel }))
        return
      }
      if (!res.ok) {
        setRunTraces((prev) => ({
          ...prev,
          [pub.id]: {
            kind: "error",
            message: res.error,
            updatedAt: new Date().toISOString(),
          },
        }))
        toast.error(res.error || t("common.requestFailed"))
        return
      }

      if (res.via === "extension") {
        const filled = res.fieldsFilled ?? []
        if (res.fileAttached && filled.length === 0) {
          setRunTraces((prev) => ({
            ...prev,
            [pub.id]: {
              kind: "video_only",
              fileAttached: true,
              fieldsFilled: [],
              updatedAt: new Date().toISOString(),
            },
          }))
          toast.info(t("ops.publish.prefillVideoOnly", { platform: platformLabel }))
        } else {
          setRunTraces((prev) => ({
            ...prev,
            [pub.id]: {
              kind: "awaiting_publish",
              fileAttached: Boolean(res.fileAttached),
              fieldsFilled: filled,
              updatedAt: new Date().toISOString(),
            },
          }))
          toast.success(
            t(
              res.fileAttached
                ? "ops.publish.prefillStartedWithVideo"
                : "ops.publish.prefillStarted",
              { platform: platformLabel },
            ),
          )
        }
      } else if (res.via === "external") {
        toast.success(t("ops.publish.prefillExternal", { platform: platformLabel }))
      } else {
        toast.success(t("ops.publish.prefillClipboard"))
      }
    },
    [t],
  )

  const syncCopiesToCloudOutput = useCallback(
    (
      outputId: string | null | undefined,
      entries: Array<{
        platform: SocialPlatformId
        title: string
        body: string
        tags: string[]
        aiLabeled: boolean
      }>,
    ) => {
      if (!outputId || entries.length === 0) return
      const copies: Record<
        string,
        { title: string; body: string; tags: string[]; ai_labeled: boolean }
      > = {}
      for (const item of entries) {
        copies[item.platform] = {
          title: item.title.trim(),
          body: item.body.trim(),
          tags: item.tags.map(normalizeTag).filter(Boolean),
          ai_labeled: Boolean(item.aiLabeled),
        }
      }
      void Promise.resolve(
        apiFetch(`/api/v1/outputs/${outputId}/platform-copies`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ copies }),
          toast: false,
        }),
      ).catch(() => {})
    },
    [],
  )

  const triggerInlineVariantExport = useCallback(
    async (outputId: string, platforms: SocialPlatformId[], mode: InlineVariantMode) => {
      if (mode === "source" || platforms.length === 0) return
      setExportingVariants(true)
      try {
        const targets = platforms.map((pid) => {
          const vpid = toVariantPlatformId(pid, stagedAspect)
          return {
            platform: vpid,
            mode,
            target_aspect: defaultTargetAspectForPlatform(vpid, mode),
          }
        })
        const res = await exportPlatformVariants(outputId, targets)
        toast.success(t("assetsPage.variants.doneToast", { count: res.variants.length }))
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("assetsPage.variants.failed"))
      } finally {
        setExportingVariants(false)
      }
    },
    [stagedAspect, t],
  )

  const handleSaveBatch = async () => {
    if (draftCopies.length === 0) {
      toast.error(t("ops.publish.copiesRequired"))
      return
    }
    setSavingBatch(true)
    try {
      const normalizedCopies = draftCopies.map((c) => ({
        platform: c.platform,
        title: c.title.trim(),
        body: c.body.trim(),
        tags: c.tags.map(normalizeTag).filter(Boolean),
        aiLabeled: c.aiLabeled,
      }))
      const saved = await ops.createPublishBatch({
        profileId: activeProfileId,
        projectId: selectedProjectId || null,
        outputId: selectedOutputId || null,
        localVideoPath,
        coverPath,
        copies: normalizedCopies,
      })
      syncCopiesToCloudOutput(selectedOutputId, normalizedCopies)
      if (selectedOutputId && variantMode !== "source") {
        void triggerInlineVariantExport(
          selectedOutputId,
          normalizedCopies.map((c) => c.platform),
          variantMode,
        )
      }
      toast.success(t("ops.publish.batchSaved", { count: saved.length }))
      setDraftCopies([])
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

  const handleSaveAndPrefillCard = async (draft: EditableDraftCopy) => {
    const violations = evaluateCopyGuardrails(
      draft.platform,
      draft.title,
      draft.body,
      activeProfile,
      t,
    )
    if (violations.some((v) => v.mode === "enforce")) {
      toast.error(t("ops.v2.guardrailEnforcedBlock"))
      return
    }

    setSavingPrefillPlatform(draft.platform)
    try {
      const singleCopy = {
        platform: draft.platform,
        title: draft.title.trim(),
        body: draft.body.trim(),
        tags: draft.tags.map(normalizeTag).filter(Boolean),
        aiLabeled: draft.aiLabeled,
      }
      const saved = await ops.createPublishBatch({
        profileId: activeProfileId,
        projectId: selectedProjectId || null,
        outputId: selectedOutputId || null,
        localVideoPath,
        coverPath,
        copies: [singleCopy],
      })
      syncCopiesToCloudOutput(selectedOutputId, [singleCopy])
      if (selectedOutputId && variantMode !== "source") {
        void triggerInlineVariantExport(selectedOutputId, [singleCopy.platform], variantMode)
      }
      const created = saved[0]
      if (created) {
        const res = await ops.launchPublishPrefill(created.id)
        recordPrefillTrace(created, res)
        setSelectedPubId(created.id)
      }
      await onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setSavingPrefillPlatform(null)
    }
  }

  const handleSaveInspectorEdits = async (): Promise<boolean> => {
    if (!selectedPub) return false
    setSavingInspector(true)
    try {
      const updatedCopy = {
        platform: selectedPub.platform,
        title: inspTitle.trim(),
        body: inspBody.trim(),
        tags: inspTags.map(normalizeTag).filter(Boolean),
        aiLabeled: inspAiLabeled,
      }
      await ops.updatePublication(selectedPub.id, {
        title: updatedCopy.title,
        body: updatedCopy.body,
        tags: updatedCopy.tags,
        aiLabeled: updatedCopy.aiLabeled,
      })
      syncCopiesToCloudOutput(selectedPub.outputId, [updatedCopy])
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

  const handleLaunchPrefill = async (pub: DesktopPublicationRecord) => {
    const checkTitle = selectedPub?.id === pub.id ? inspTitle : pub.title
    const checkBody = selectedPub?.id === pub.id ? inspBody : pub.body
    const violations = evaluateCopyGuardrails(
      pub.platform,
      checkTitle,
      checkBody,
      activeProfile,
      t,
    )
    if (violations.some((v) => v.mode === "enforce")) {
      toast.error(t("ops.v2.guardrailEnforcedBlock"))
      return
    }

    if (selectedPub?.id === pub.id && isInspectorDirty) {
      const ok = await handleSaveInspectorEdits()
      if (!ok) return
    }

    setPrefillingId(pub.id)
    try {
      const res = await ops.launchPublishPrefill(pub.id)
      recordPrefillTrace(pub, res)
      await onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setPrefillingId(null)
    }
  }

  const handleLaunchPackPrefill = async (pack: ReleasePackGroup) => {
    const readyItems = pack.items.filter((i) => i.status !== "published")
    if (readyItems.length === 0) return

    for (const item of readyItems) {
      const violations = evaluateCopyGuardrails(
        item.platform,
        item.title,
        item.body,
        activeProfile,
        t,
      )
      if (violations.some((v) => v.mode === "enforce")) {
        setSelectedPubId(item.id)
        setRightMode("inspector")
        sidePanel?.setIsOpen(true)
        toast.error(t("ops.v2.guardrailEnforcedBlock"))
        return
      }
    }

    setBatchPrefillingKey(pack.groupKey)
    try {
      if (ops.launchBatchPrefill) {
        const res = await ops.launchBatchPrefill({
          publicationIds: readyItems.map((i) => i.id),
        })
        toast.success(
          t("ops.v2.batchPrefillDone", {
            opened: res.openedCount,
            blocked: res.blockedCount,
          }),
        )
      } else {
        for (const item of readyItems) {
          const res = await ops.launchPublishPrefill(item.id)
          recordPrefillTrace(item, res)
        }
      }
      await onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setBatchPrefillingKey(null)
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

  const handleCopyFallback = async (pub: DesktopPublicationRecord) => {
    const text = formatFallbackCopy(
      selectedPub?.id === pub.id ? inspTitle : pub.title,
      selectedPub?.id === pub.id ? inspBody : pub.body,
      selectedPub?.id === pub.id ? inspTags : pub.tags,
    )
    try {
      await navigator.clipboard.writeText(text)
      setCopiedFallbackId(pub.id)
      toast.success(t("ops.publish.copiedFallback"))
      window.setTimeout(() => setCopiedFallbackId(null), 1600)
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

  const activeDraftViolations = useMemo(
    () =>
      activeDraft
        ? evaluateCopyGuardrails(
            activeDraft.platform,
            activeDraft.title,
            activeDraft.body,
            activeProfile,
            t,
          )
        : [],
    [activeDraft, activeProfile, t],
  )

  const inspectorViolations = useMemo(
    () =>
      selectedPub
        ? evaluateCopyGuardrails(
            selectedPub.platform,
            inspTitle,
            inspBody,
            activeProfile,
            t,
          )
        : [],
    [activeProfile, inspBody, inspTitle, selectedPub, t],
  )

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

  const selectedMeta = selectedPub ? getSocialPlatformMeta(selectedPub.platform) : null
  const activeTrace = selectedPub ? runTraces[selectedPub.id] : undefined
  const showIntervention =
    Boolean(selectedPub) &&
    (Boolean(activeTrace) || selectedPub?.status === "failed")
  const effectiveBlockerKind: PrefillBlockerKind | null = showIntervention
    ? (activeTrace?.kind ?? "error")
    : null
  const isDangerIntervention =
    effectiveBlockerKind === "captcha" || effectiveBlockerKind === "error"

  const sidePanelTitle =
    effectiveRightMode === "composer"
      ? t("ops.publish.composerTitle")
      : selectedPub
        ? `${t(`ops.platforms.${selectedPub.platform}`)} · ${selectedMeta?.aspectRatioHint ?? ""}`
        : t("ops.publish.inspectorTitle")

  const sidePanelActions =
    effectiveRightMode === "composer" ? (
      onReturnToProject ? (
        <Button variant="ghost" size="sm" onClick={onReturnToProject}>
          {t("ops.publish.closeComposer")}
        </Button>
      ) : publications.length > 0 ? (
        <Button variant="ghost" size="sm" onClick={() => setRightMode("inspector")}>
          {t("ops.publish.closeComposer")}
        </Button>
      ) : null
    ) : selectedPub ? (
      <div className="flex items-center gap-0.5">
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
    ) : null

  const newPackButton = (
    <Button
      variant={effectiveRightMode === "composer" ? "secondary" : "primary"}
      size="sm"
      icon={<Plus className="size-3.5" />}
      onClick={() => {
        userToggledModeRef.current = true
        setRightMode("composer")
        sidePanel?.setIsOpen(true)
      }}
    >
      {t("ops.publish.newPackButton")}
    </Button>
  )

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
      {/* Center Column — Flat AffectUI agent-tasks Foldable Grouped Tree (Zero Cards) */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {/* Quick-launch strip: recent cloud master exports with crisp 16:9 cover thumbnails */}
        {recentExports.length > 0 ? (
          <div className="shrink-0 border-b border-subtle px-5 py-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">
                {t("ops.publish.recentExportsTitle")}
              </span>
              {newPackButton}
            </div>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              {recentExports.slice(0, 3).map((exp) => {
                const isActive = selectedOutputId === exp.id && effectiveRightMode === "composer"
                return (
                  <div
                    key={exp.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      userToggledModeRef.current = true
                      setRightMode("composer")
                      sidePanel?.setIsOpen(true)
                      void handleSelectProject(exp.projectId, exp.id)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault()
                        userToggledModeRef.current = true
                        setRightMode("composer")
                        sidePanel?.setIsOpen(true)
                        void handleSelectProject(exp.projectId, exp.id)
                      }
                    }}
                    className={cn(
                      "group flex min-w-0 cursor-pointer flex-col gap-1.5 rounded-lg p-1.5 text-left transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2",
                      isActive ? "bg-muted" : "hover:bg-accent",
                    )}
                  >
                    <div className="relative aspect-video w-full overflow-hidden rounded-md bg-muted">
                      {exp.posterUrl ? (
                        <img
                          src={exp.posterUrl}
                          alt=""
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <span className="flex h-full w-full items-center justify-center">
                          <Film className="size-4 text-muted-foreground" />
                        </span>
                      )}
                      {exp.durationSeconds ? (
                        <span className="absolute right-1.5 bottom-1.5 rounded bg-black/75 px-1.5 py-0.5 text-xs leading-none font-medium text-white tabular-nums">
                          {`${Math.round(exp.durationSeconds)}s`}
                        </span>
                      ) : null}
                    </div>
                    <span className="truncate px-0.5 text-xs font-medium text-foreground">
                      {exp.title}
                    </span>
                  </div>
                )
              })}
            </div>
          </div>
        ) : null}

        {/* Publish Queue section header — title & active chips left, Filters right */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-5 pt-3 pb-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              {t("ops.publish.queueTitle")}
            </span>

            {selectedPlatformFilters.map((platformId) => (
              <Badge key={`plat-${platformId}`} tone="neutral" className="gap-1.5 pr-1">
                <PlatformIcon platform={platformId} className="size-3" />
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

          <div className="flex items-center gap-1.5">
            {publications.length > 0 ? (
              <div className="relative">
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<SlidersHorizontal className="size-3.5" />}
                  onClick={() => setFilterOpen((open) => !open)}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <span>{t("ops.publish.filterButton")}</span>
                    {activeFilterCount > 0 ? (
                      <span className="text-xs text-muted-foreground tabular-nums">
                        {activeFilterCount}
                      </span>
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
            ) : null}
            {recentExports.length === 0 ? newPackButton : null}
          </div>
        </div>

        {publications.length === 0 ? (
          <EmptyState
            bare
            tall
            icon={<Upload className="size-6" />}
            title={t("ops.publish.emptyTitle")}
            text={t("ops.publish.emptyText")}
          />
        ) : releasePacks.length === 0 ? (
          <EmptyState
            bare
            tall
            icon={<SlidersHorizontal className="size-6" />}
            title={t("ops.publish.emptyTitle")}
            text={t("ops.publish.clearFilters")}
          />
        ) : (
          <div className="flex flex-1 flex-col gap-3 overflow-y-auto px-3 py-2.5">
            {releasePacks.map((pack) => {
              const isOpen = !foldedGroups[pack.groupKey]
              const unpubCount = pack.items.length - pack.publishedCount
              const packPosterUrl =
                (pack.outputId
                  ? recentExports.find((e) => e.id === pack.outputId)?.posterUrl
                  : null) ?? null
              const packBasename = fileBasename(pack.localVideoPath)
              const showCleanFilename =
                Boolean(packBasename) && !isUuidLikeText(packBasename)
              return (
                <section key={pack.groupKey} className="flex flex-col">
                  {/* Flat GroupHead (AffectUI agent-tasks .ui-at-ghead) */}
                  <div className="flex min-h-10 items-center justify-between gap-2 rounded-md px-2 py-1 transition-colors hover:bg-accent">
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      onClick={() => toggleFoldGroup(pack.groupKey)}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-0.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2"
                    >
                      <ChevronDown
                        className={cn(
                          "size-3.5 shrink-0 text-muted-foreground transition-transform",
                          !isOpen && "-rotate-90",
                        )}
                      />
                      {packPosterUrl ? (
                        <img
                          src={packPosterUrl}
                          alt=""
                          className="h-7 w-10 shrink-0 rounded-sm bg-muted object-cover"
                        />
                      ) : (
                        <span className="flex h-7 w-10 shrink-0 items-center justify-center rounded-sm bg-muted">
                          <Film className="size-3.5 text-muted-foreground" />
                        </span>
                      )}
                      <span className="truncate text-xs font-medium text-foreground">
                        {pack.primaryTitle}
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                        {`${pack.publishedCount}/${pack.items.length}`}
                      </span>
                      {showCleanFilename ? (
                        <span className="hidden truncate text-xs text-muted-foreground sm:inline">
                          {`· ${packBasename}`}
                        </span>
                      ) : null}
                    </button>

                    <div className="flex shrink-0 items-center gap-1">
                      {pack.projectId ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={<ArrowUpRight className="size-3" />}
                          onClick={() =>
                            void navigate({
                              to: "/projects/$id",
                              params: { id: pack.projectId! },
                            })
                          }
                        >
                          {t("ops.v2.openSourceProject")}
                        </Button>
                      ) : null}
                      {unpubCount > 1 ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          loading={batchPrefillingKey === pack.groupKey}
                          icon={<Upload className="size-3.5" />}
                          onClick={() => void handleLaunchPackPrefill(pack)}
                        >
                          {batchPrefillingKey === pack.groupKey
                            ? t("ops.v2.prefillingBatch", { count: unpubCount })
                            : t("ops.v2.prefillAllReady", { count: unpubCount })}
                        </Button>
                      ) : null}
                    </div>
                  </div>

                  {/* Flat Aligned TaskRows (AffectUI agent-tasks .ui-at-row — zero borders, zero cards) */}
                  {isOpen ? (
                    <div className="flex flex-col">
                      {pack.items.map((pub) => {
                        const isSelected =
                          effectiveRightMode === "inspector" && selectedPub?.id === pub.id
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
                              "flex min-h-10 cursor-pointer items-center gap-3 rounded-md py-1.5 pr-3 pl-7 text-left transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2",
                              isSelected ? "bg-muted" : "hover:bg-accent",
                            )}
                          >
                            <div className="flex w-36 shrink-0 items-center gap-2">
                              <PlatformTile platform={pub.platform} />
                              <span className="truncate text-xs font-medium text-foreground">
                                {t(`ops.platforms.${pub.platform}`)}
                              </span>
                            </div>

                            <div className="flex min-w-0 flex-1 items-baseline gap-2 overflow-hidden">
                              <span className="truncate text-xs text-foreground">
                                {cleanDisplayTitle(pub.title, pack.primaryTitle)}
                              </span>
                              {cleanDisplaySnippet(pub.body) ? (
                                <span className="hidden truncate text-xs text-muted-foreground sm:inline">
                                  {cleanDisplaySnippet(pub.body)}
                                </span>
                              ) : null}
                            </div>

                            <div className="flex shrink-0 items-center gap-2">
                              {renderCardStatusBadge(pub)}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  ) : null}
                </section>
              )
            })}
          </div>
        )}
      </div>

      {/* Single-Header Right Panel — Flat AffectUI TaskPanel Anatomy (Zero Boxed Cards) */}
      <StudioSidePanelPortal
        title={sidePanelTitle}
        actions={sidePanelActions}
        fallbackClassName="lg:w-[420px] xl:w-[450px]"
      >
        {effectiveRightMode === "composer" ? (
          (() => {
            const hasStagedMedia = Boolean(selectedOutputId || localVideoPath)
            const stagedExportCard = selectedOutputId
              ? recentExports.find((e) => e.id === selectedOutputId) ?? null
              : null
            const matchedProjectOutput = selectedOutputId
              ? projectOutputs.find((o) => o.id === selectedOutputId) ?? null
              : null
            const stagedDisplayTitle =
              stagedExportCard?.title ||
              matchedProjectOutput?.title ||
              (localVideoPath
                ? cleanDisplayTitle(
                    fileBasename(localVideoPath),
                    t("ops.publish.untitledVideo"),
                  )
                : t("ops.publish.untitledVideo"))
            const stagedDuration =
              stagedExportCard?.durationSeconds ?? matchedProjectOutput?.durationSeconds ?? null
            const stagedMetaParts = [
              stagedAspect,
              stagedDuration ? `${Math.round(stagedDuration)}s` : null,
              localVideoPath ? "MP4" : null,
            ].filter(Boolean)

            return (
          <>
            <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
              {stagingCloud ? (
                <p className="border-l-2 border-subtle pl-3 text-xs text-muted-foreground">
                  {t("ops.v2.stagingOutput")}
                </p>
              ) : null}

              {/* Layer 1: Source Media — 1 crisp hero card when staged, compact picker otherwise */}
              {hasStagedMedia && !showSourcePicker ? (
                <div className="flex items-start gap-3 rounded-lg bg-muted p-2.5">
                  <button
                    type="button"
                    onClick={() => setShowComposerPreview((v) => !v)}
                    aria-label={
                      showComposerPreview
                        ? t("ops.publish.hidePreviewShort")
                        : t("ops.publish.previewShort")
                    }
                    className="group relative aspect-video w-24 shrink-0 cursor-pointer overflow-hidden rounded-md bg-background focus-visible:outline-2 focus-visible:-outline-offset-2"
                  >
                    {stagedExportCard?.posterUrl ? (
                      <img
                        src={stagedExportCard.posterUrl}
                        alt=""
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <span className="flex h-full w-full items-center justify-center">
                        <Film className="size-4 text-muted-foreground" />
                      </span>
                    )}
                    <span className="absolute inset-0 flex items-center justify-center bg-black/25 opacity-0 transition-opacity group-hover:opacity-100">
                      <Play className="size-4 text-white" />
                    </span>
                  </button>

                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="truncate text-xs font-medium text-foreground">
                      {stagedDisplayTitle}
                    </span>
                    {stagedMetaParts.length > 0 ? (
                      <span className="truncate text-xs text-muted-foreground tabular-nums">
                        {stagedMetaParts.join(" · ")}
                      </span>
                    ) : null}
                    <div className="mt-1 flex flex-wrap items-center gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setShowSourcePicker(true)}
                      >
                        {t("ops.publish.changeSource")}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={<Play className="size-3" />}
                        onClick={() => setShowComposerPreview((v) => !v)}
                      >
                        {showComposerPreview
                          ? t("ops.publish.hidePreviewShort")
                          : t("ops.publish.previewShort")}
                      </Button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-2.5 rounded-lg bg-muted p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-muted-foreground">
                      {t("ops.publish.sourceSectionLabel")}
                    </span>
                    <div className="flex items-center gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={<FolderOpen className="size-3.5" />}
                        onClick={() => void handlePickMedia("video")}
                      >
                        {t("ops.publish.pickVideo")}
                      </Button>
                      {hasStagedMedia ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setShowSourcePicker(false)}
                        >
                          {t("common.cancel")}
                        </Button>
                      ) : null}
                    </div>
                  </div>

                  {recentProjects.length > 0 ? (
                    <Select
                      aria-label={t("ops.publish.importProjectLabel")}
                      placeholder={t("ops.publish.importProjectPlaceholder")}
                      value={selectedProjectId}
                      onChange={(id) => void handleSelectProject(id)}
                      options={recentProjects.map((p) => ({ value: p.id, label: p.title }))}
                    />
                  ) : null}

                  {projectOutputs.length > 1 ? (
                    <Select
                      aria-label={t("ops.v2.selectOutputLabel")}
                      placeholder={t("ops.v2.selectOutputPlaceholder")}
                      value={selectedOutputId}
                      onChange={(id) => void handleSelectOutput(id)}
                      options={projectOutputs.map((o) => ({
                        value: o.id,
                        label: `${o.title} · ${o.aspectRatio}`,
                      }))}
                    />
                  ) : null}

                  {localVideoPath ? (
                    <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span className="flex min-w-0 items-center gap-1.5 truncate">
                        <Film className="size-3.5 shrink-0" />
                        <span className="truncate">{fileBasename(localVideoPath)}</span>
                      </span>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setLocalVideoPath(null)}
                      >
                        {t("ops.publish.clearFile")}
                      </Button>
                    </div>
                  ) : null}
                </div>
              )}

              {/* On-demand Live Device Preview (collapsed by default to keep form focused) */}
              {showComposerPreview && draftCopies.length === 0 && hasStagedMedia ? (
                <PlatformPhonePreview
                  platform={
                    selectedPlatforms.includes(composerPreviewPlatform as SocialPlatformId)
                      ? composerPreviewPlatform
                      : (selectedPlatforms[0] ?? "tiktok")
                  }
                  onPlatformChange={setComposerPreviewPlatform}
                  platforms={selectedPlatforms}
                  videoUrl={
                    selectedOutputId
                      ? (playbackUrlByOutputId[selectedOutputId] ?? null)
                      : null
                  }
                  posterUrl={stagedExportCard?.posterUrl ?? null}
                  videoFilename={localVideoPath ? fileBasename(localVideoPath) : null}
                  aspectRatio={stagedAspect}
                  title={sourceTitle}
                  body={sourceSummary}
                  tags={baseTags}
                  accountHandle={activeProfile?.name}
                />
              ) : null}

              {/* Layer 2: Headline & Optional Details */}
              <div className="flex flex-col gap-2.5">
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
                </div>

                {showOptionalDetails ? (
                  <div className="flex flex-col gap-3 pt-0.5">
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
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                        <Image className="size-3.5 shrink-0" />
                        <span className="truncate">
                          {coverPath
                            ? fileBasename(coverPath)
                            : t("ops.publish.coverFileLabel")}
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
                          variant="ghost"
                          size="sm"
                          icon={<FolderOpen className="size-3.5" />}
                          onClick={() => void handlePickMedia("image")}
                        >
                          {t("ops.publish.pickCover")}
                        </Button>
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>

              {/* Layer 3: Target Platforms — Compact 2-Column Toggle Chips */}
              <div className="flex flex-col gap-2 border-t border-subtle pt-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-muted-foreground">
                    {t("ops.publish.targetPlatformsLabel")}
                  </span>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {`${selectedPlatforms.length}/${SOCIAL_PLATFORM_CATALOG.length}`}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {SOCIAL_PLATFORM_CATALOG.map((platform) => {
                    const checked = selectedPlatforms.includes(platform.id)
                    return (
                      <button
                        key={platform.id}
                        type="button"
                        role="checkbox"
                        aria-checked={checked}
                        title={platform.aspectRatioHint}
                        onClick={() => togglePlatform(platform.id)}
                        className={cn(
                          "flex h-9 min-w-0 cursor-pointer items-center gap-2 rounded-md px-2.5 text-left text-xs transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2",
                          checked
                            ? "bg-accent font-medium text-foreground ring-1 ring-inset ring-foreground/20"
                            : "bg-transparent text-muted-foreground ring-1 ring-inset ring-border-subtle hover:bg-muted hover:text-foreground",
                        )}
                      >
                        <PlatformIcon platform={platform.id} className="size-3.5 shrink-0" />
                        <span className="truncate">{t(`ops.platforms.${platform.id}`)}</span>
                        {checked ? (
                          <Check className="ml-auto size-3.5 shrink-0 text-foreground" />
                        ) : null}
                      </button>
                    )
                  })}
                </div>

                {/* Unified Video Adaptation — reuses Target platforms directly (no duplicate modal) */}
                {selectedOutputId ? (
                  <div className="mt-1 flex flex-col gap-1.5">
                    <Select
                      size="sm"
                      label={t("ops.publish.videoAdaptLabel")}
                      value={variantMode}
                      onChange={(val) => setVariantMode(val as InlineVariantMode)}
                      options={[
                        { value: "source", label: t("ops.publish.videoAdaptSource") },
                        { value: "subtle_dedup", label: t("ops.publish.videoAdaptDedup") },
                        { value: "reframe_pad", label: t("ops.publish.videoAdaptPad") },
                        { value: "reframe_crop", label: t("ops.publish.videoAdaptCrop") },
                      ]}
                    />
                    {variantMode !== "source" && selectedPlatforms.length > 0 ? (
                      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                        <span className="truncate">
                          {t("ops.publish.videoAdaptAutoHint", {
                            count: selectedPlatforms.length,
                          })}
                        </span>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="shrink-0"
                          loading={exportingVariants}
                          onClick={() =>
                            void triggerInlineVariantExport(
                              selectedOutputId,
                              selectedPlatforms,
                              variantMode,
                            )
                          }
                        >
                          {exportingVariants
                            ? t("ops.publish.videoAdaptExporting")
                            : t("ops.publish.videoAdaptExportNow")}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ) : null}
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
                <div className="flex flex-col gap-3.5 border-t border-subtle pt-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-foreground">
                      {t("ops.publish.generatedTitle")}
                    </span>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {t("ops.publish.reviewStageProgress", {
                        current: activeIdx + 1,
                        total: draftCopies.length,
                      })}
                    </span>
                  </div>

                  <SegmentedControl<SocialPlatformId>
                    size="sm"
                    variant="underline"
                    value={activeDraft.platform}
                    onChange={setActiveDraftPlatform}
                    options={draftCopies.map((copy) => ({
                      value: copy.platform,
                      icon: <PlatformIcon platform={copy.platform} className="size-3" />,
                      label: t(`ops.platforms.${copy.platform}`),
                    }))}
                  />

                  {stagedAspect &&
                  !activeDraftMeta.aspectRatioHint.includes(stagedAspect) ? (
                    <p className="text-xs text-muted-foreground">
                      {t("ops.v2.aspectMismatchHint", {
                        videoAspect: stagedAspect,
                        platform: t(`ops.platforms.${activeDraft.platform}`),
                        platformAspect: activeDraftMeta.aspectRatioHint,
                      })}
                    </p>
                  ) : null}

                  {activeDraftViolations.length > 0 ? (
                    <div className="flex flex-col gap-2 border-l-2 border-warning pl-3">
                      {activeDraftViolations.map((v) => (
                        <div key={v.id} className="flex items-center gap-2 text-xs">
                          <span
                            className={cn(
                              "font-medium",
                              v.mode === "enforce" ? "text-destructive" : "text-warning",
                            )}
                          >
                            {v.mode === "enforce"
                              ? t("ops.profiles.guardrailsEnforced")
                              : t("ops.profiles.guardrailsMonitor")}
                          </span>
                          <span className="text-foreground">{v.message}</span>
                        </div>
                      ))}
                      {ops.refinePlatformCopy ? (
                        <div>
                          <Button
                            variant="ghost"
                            size="sm"
                            loading={refiningDraft}
                            icon={<Sparkles className="size-3.5" />}
                            onClick={() => void handleRefineDraftCopy(activeDraft)}
                          >
                            {refiningDraft
                              ? t("ops.v2.aiShortening")
                              : t("ops.v2.aiShorten")}
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {showComposerPreview ? (
                    <PlatformPhonePreview
                      platform={activeDraft.platform}
                      onPlatformChange={(pid) => {
                        if (pid !== "clean" && draftCopies.some((c) => c.platform === pid)) {
                          setActiveDraftPlatform(pid as SocialPlatformId)
                        }
                      }}
                      platforms={draftCopies.map((c) => c.platform)}
                      videoUrl={
                        selectedOutputId
                          ? (playbackUrlByOutputId[selectedOutputId] ?? null)
                          : null
                      }
                      posterUrl={stagedExportCard?.posterUrl ?? null}
                      videoFilename={localVideoPath ? fileBasename(localVideoPath) : null}
                      aspectRatio={stagedAspect}
                      title={activeDraft.title}
                      body={activeDraft.body}
                      tags={activeDraft.tags}
                      accountHandle={activeProfile?.name}
                    />
                  ) : null}

                  <TextField
                    label={`${t("ops.publish.copyTitleLabel")} (${activeDraft.title.length}/${PLATFORM_CAPS[activeDraft.platform].titleMax})`}
                    value={activeDraft.title}
                    onChange={(e) =>
                      updateDraftCopy(activeDraft.platform, { title: e.target.value })
                    }
                  />
                  <TextArea
                    label={`${t("ops.publish.copyBodyLabel")} (${activeDraft.body.length}/${PLATFORM_CAPS[activeDraft.platform].bodyMax})`}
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

                  <div className="flex flex-wrap items-center justify-end gap-2 border-t border-subtle pt-3">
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

            <div className="flex shrink-0 items-center justify-between gap-3 border-t border-subtle px-5 py-3">
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground tabular-nums">
                {canGenerate
                  ? t("ops.publish.selectedPlatformsCount", {
                      count: selectedPlatforms.length,
                    })
                  : t("ops.publish.readyHint")}
              </span>
              <Button
                variant="primary"
                size="sm"
                className="shrink-0"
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
            )
          })()
        ) : !selectedPub || !selectedMeta ? (
          <EmptyState
            bare
            tall
            icon={<Upload className="size-5" />}
            title={t("ops.publish.inspectorTitle")}
            text={t("ops.publish.selectCardHint")}
            action={
              <Button
                variant="secondary"
                size="sm"
                icon={<Plus className="size-3.5" />}
                onClick={() => setRightMode("composer")}
              >
                {t("ops.publish.newPackButton")}
              </Button>
            }
          />
        ) : (
          <>
            <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
              {/* Compact 1-Row Status & Media Bar */}
              <div className="flex items-center justify-between gap-2 border-b border-subtle pb-3 text-xs">
                <div className="flex min-w-0 items-center gap-2">
                  <PlatformTile platform={selectedPub.platform} />
                  <span className="font-medium text-foreground">
                    {t(`ops.platforms.${selectedPub.platform}`)}
                  </span>
                  {renderCardStatusBadge(selectedPub)}
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  className="shrink-0"
                  loading={attachingVideo}
                  icon={<FolderOpen className="size-3.5" />}
                  onClick={() => void handleAttachVideoToSelected()}
                >
                  {selectedPub.localVideoPath
                    ? t("ops.publish.pickVideo")
                    : t("ops.publish.attachVideoNow")}
                </Button>
              </div>

              {/* Flat 2px Left-Line Action-Required Intervention (Zero Boxed Card) */}
              {showIntervention && effectiveBlockerKind ? (
                <div
                  className={cn(
                    "flex flex-col gap-2.5 border-l-2 py-0.5 pl-3.5",
                    isDangerIntervention ? "border-destructive" : "border-warning",
                  )}
                >
                  <div className="flex items-start gap-2">
                    {isDangerIntervention ? (
                      <AlertCircle className="mt-0.5 size-4 shrink-0 text-destructive" />
                    ) : (
                      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-foreground">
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
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {activeTrace.message}
                        </p>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex flex-col gap-1 text-xs">
                    <div className="flex items-center gap-2 text-muted-foreground">
                      <CheckCircle2 className="size-3.5 shrink-0 text-success" />
                      <span>{t("ops.publish.interventionStepCopy")}</span>
                    </div>
                    <div className="flex items-center gap-2 text-muted-foreground">
                      <CheckCircle2 className="size-3.5 shrink-0 text-success" />
                      <span>
                        {activeTrace?.fileAttached || selectedPub.localVideoPath
                          ? t("ops.publish.interventionStepMedia")
                          : t("ops.publish.interventionStepTab")}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 font-medium text-foreground">
                      {isDangerIntervention ? (
                        <AlertCircle className="size-3.5 shrink-0 text-destructive" />
                      ) : (
                        <TriangleAlert className="size-3.5 shrink-0 text-warning" />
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

                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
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
                      variant="ghost"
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

              {/* Flat 2px Left-Line Guardrail Notice in Inspector */}
              {inspectorViolations.length > 0 ? (
                <div className="flex flex-col gap-2 border-l-2 border-warning pl-3">
                  {inspectorViolations.map((v) => (
                    <div key={v.id} className="flex items-center gap-2 text-xs">
                      <span
                        className={cn(
                          "font-medium",
                          v.mode === "enforce" ? "text-destructive" : "text-warning",
                        )}
                      >
                        {v.mode === "enforce"
                          ? t("ops.profiles.guardrailsEnforced")
                          : t("ops.profiles.guardrailsMonitor")}
                      </span>
                      <span className="text-foreground">{v.message}</span>
                    </div>
                  ))}
                  {ops.refinePlatformCopy ? (
                    <div>
                      <Button
                        variant="ghost"
                        size="sm"
                        loading={refiningInspector}
                        icon={<Sparkles className="size-3.5" />}
                        onClick={() => void handleRefineInspectorCopy()}
                      >
                        {refiningInspector
                          ? t("ops.v2.aiShortening")
                          : t("ops.v2.aiShorten")}
                      </Button>
                    </div>
                  ) : null}
                </div>
              ) : null}

              <div className="flex flex-col gap-3.5">
                <TextField
                  label={`${t("ops.publish.copyTitleLabel")} (${inspTitle.length}/${PLATFORM_CAPS[selectedPub.platform].titleMax})`}
                  value={inspTitle}
                  onChange={(e) => setInspTitle(e.target.value)}
                />
                <TextArea
                  label={`${t("ops.publish.copyBodyLabel")} (${inspBody.length}/${PLATFORM_CAPS[selectedPub.platform].bodyMax})`}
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

                <div className="border-t border-subtle pt-2.5">
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={
                      <ChevronDown
                        className={cn(
                          "size-3.5 transition-transform",
                          !showDevicePreview && "-rotate-90",
                        )}
                      />
                    }
                    onClick={() => setShowDevicePreview((v) => !v)}
                  >
                    {showDevicePreview
                      ? t("ops.publish.hidePhonePreview")
                      : t("ops.publish.showPhonePreview")}
                  </Button>
                  {showDevicePreview ? (
                    <div className="mt-2.5">
                      <PlatformPhonePreview
                        platform={selectedPub.platform}
                        videoUrl={
                          selectedPub.outputId
                            ? (playbackUrlByOutputId[selectedPub.outputId] ?? null)
                            : null
                        }
                        posterUrl={
                          selectedPub.outputId
                            ? (recentExports.find((e) => e.id === selectedPub.outputId)
                                ?.posterUrl ?? null)
                            : null
                        }
                        videoFilename={
                          selectedPub.localVideoPath &&
                          !isUuidLikeText(fileBasename(selectedPub.localVideoPath))
                            ? fileBasename(selectedPub.localVideoPath)
                            : null
                        }
                        title={inspTitle}
                        body={inspBody}
                        tags={inspTags}
                        accountHandle={activeProfile?.name}
                      />
                    </div>
                  ) : null}
                </div>

                <div className="border-t border-subtle pt-3.5">
                  <Switch
                    placement="end"
                    size="sm"
                    label={t("ops.publish.aiDisclosureLabel")}
                    description={t("ops.publish.aiDisclosureDesc")}
                    checked={inspAiLabeled}
                    onChange={(e) => setInspAiLabeled(e.target.checked)}
                  />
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

            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-subtle px-5 py-3">
              <div>
                {selectedPub.publishedUrl ? (
                  <a
                    href={selectedPub.publishedUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground hover:underline"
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
