import { createFileRoute, useNavigate } from "@tanstack/react-router"
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import { Badge } from "@/components/ui/badge-clean"
import { Button } from "@/components/ui/button-clean"
import { AlertDialog, Dialog } from "@/components/ui/dialog-clean"
import { EmptyState } from "@/components/ui/empty-state-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import {
  ArrowUpRight, Download, FileText, Folder, FolderOpen, Globe, Layers, LayoutGrid, Library, Lock, MessageSquarePlus, Mic, Music2, Pencil, Plus, Save, Search, Sparkles, Trash2, Upload, Video,
} from "@/components/ui/icons"
import { Pagination } from "@/components/ui/pagination-clean"
import { SegmentedControl } from "@/components/ui/segmented-control-clean"
import { Loading, Skeleton } from "@/components/ui/skeleton-clean"
import { TextField } from "@/components/ui/text-field-clean"
import { toast } from "sonner"
import { apiFetch, downloadFile } from "@/lib/api"
import { desktopBridge, type DesktopLocalRecording } from "@/lib/desktop"
import { uploadLibraryMaterial, type ExistingAssetAttachment } from "@/lib/libraryMaterials"
import { assetIcons, assetTypeKind, type MentionFileKind } from "@/lib/mentions"
import { ASSETS_ACCEPT } from "@/lib/stagedFiles"
import {
  fetchTemplates,
  templateToDemo,
  type CompositionTemplateSummary,
} from "@/lib/templates"
import { LibraryDocModal, MarkdownDocEditor } from "@/components/assets/MarkdownDocEditor"
import { getLibraryDoc, updateLibraryDoc, type LibraryDocRecord } from "@/lib/libraryDocs"
import { formatDuration, formatRelativeTime } from "@/lib/utils"

const LazySlotPreviewDialog = lazy(() =>
  import("@/components/skills/SlotPreviewDialog").then((m) => ({
    default: m.SlotPreviewDialog,
  })),
)

export const Route = createFileRoute("/_app/assets")({
  component: AssetsPage,
})

interface StoredMedia {
  id: string
  title: string
  project_id: string | null
  project_title: string | null
  duration_seconds: number | null
  created_at: string | null
}

interface LibraryGalleryItemDto {
  category: "uploads" | "exports" | "audio" | "skills"
  id: string
  title: string
  media_kind: string
  created_at: string | null
  project_id?: string | null
  project_title?: string | null
  preview_url?: string | null
  poster_url?: string | null
  duration_seconds?: number | null
  description?: string | null
  audio_kind?: "music" | "voice" | null
  tags?: string[]
}

interface AssetLibrary {
  uploads: (StoredMedia & { type: string; stream_url: string; thumbnail_url?: string | null })[]
  exports: (StoredMedia & { video_url: string; poster_url: string | null })[]
  audio: {
    id: string
    kind: "music" | "voice"
    title: string
    subtitle: string | null
    stream_url: string | null
    tags: string[]
    duration_seconds: number | null
    created_at: string | null
  }[]
  skills: {
    skill_version_id: string
    name: string
    description: string
    duration_s: number | null
    created_at: string | null
  }[]
  items?: LibraryGalleryItemDto[]
  total?: number
  page?: number
  page_size?: number
  has_any?: boolean
}

const PAGE_SIZE = 24
const baseCategories = ["all", "exports", "uploads", "audio", "skills"] as const
const desktopCategories = ["all", "local", "exports", "uploads", "audio", "skills"] as const
type Category = (typeof desktopCategories)[number]

type Entry = {
  id: string
  title: string
  mediaKind: MentionFileKind
  createdAt: string | null
  projectId?: string | null
  projectTitle?: string | null
  previewUrl?: string | null
  posterUrl?: string | null
  durationSeconds?: number | null
  description?: string | null
} & (
  | { category: "uploads" | "exports" }
  | { category: "local"; filename: string; filePath: string; sizeBytes: number }
  | { category: "audio"; audioKind: "music" | "voice"; tags: string[] }
  | { category: "skills" }
)

function mapLocalRecordingToEntry(rec: DesktopLocalRecording): Entry {
  return {
    category: "local",
    id: rec.id,
    filename: rec.filename,
    filePath: rec.filePath,
    sizeBytes: rec.sizeBytes,
    title: rec.title,
    mediaKind: rec.mediaKind === "image" ? "image" : "video",
    createdAt: rec.createdAt,
    previewUrl: rec.streamUrl,
    posterUrl: rec.posterUrl,
    durationSeconds: rec.durationSeconds,
  }
}

function mapDtoToEntry(item: LibraryGalleryItemDto): Entry {
  const base = {
    id: item.id,
    title: item.title,
    mediaKind: assetTypeKind(item.media_kind),
    createdAt: item.created_at,
    projectId: item.project_id ?? null,
    projectTitle: item.project_title ?? null,
    previewUrl: item.preview_url ?? null,
    posterUrl: item.poster_url ?? null,
    durationSeconds: item.duration_seconds ?? null,
    description: item.description ?? null,
  }
  if (item.category === "audio") {
    return { ...base, category: "audio", audioKind: item.audio_kind ?? "music", tags: item.tags ?? [] }
  }
  if (item.category === "skills") {
    return { ...base, category: "skills" }
  }
  return { ...base, category: item.category }
}

function galleryEntries(data: AssetLibrary): Entry[] {
  const entries: Entry[] = []
  for (const item of data.uploads) {
    entries.push({
      category: "uploads", id: item.id, title: item.title, mediaKind: assetTypeKind(item.type),
      projectId: item.project_id, projectTitle: item.project_title, previewUrl: item.stream_url,
      posterUrl: item.type === "video" ? item.thumbnail_url ?? null : null,
      durationSeconds: item.duration_seconds, createdAt: item.created_at,
    })
  }
  for (const item of data.exports) {
    entries.push({
      category: "exports", id: item.id, title: item.title, mediaKind: "video",
      projectId: item.project_id, projectTitle: item.project_title, previewUrl: item.video_url,
      posterUrl: item.poster_url, durationSeconds: item.duration_seconds, createdAt: item.created_at,
    })
  }
  for (const item of data.audio) {
    entries.push({
      category: "audio", id: item.id, title: item.title, mediaKind: "audio", audioKind: item.kind,
      description: item.subtitle, tags: item.tags, previewUrl: item.stream_url,
      durationSeconds: item.duration_seconds, createdAt: item.created_at,
    })
  }
  for (const item of data.skills) {
    entries.push({
      category: "skills", id: item.skill_version_id, title: item.name, mediaKind: "document",
      description: item.description, durationSeconds: item.duration_s, createdAt: item.created_at,
    })
  }
  return entries.sort((a, b) => (Date.parse(b.createdAt ?? "") || 0) - (Date.parse(a.createdAt ?? "") || 0))
}

function deletePath(entry: Entry) {
  if (entry.category === "uploads") {
    return entry.projectId
      ? `/api/v1/projects/${entry.projectId}/assets/${entry.id}`
      : `/api/v1/assets/library/materials/${entry.id}`
  }
  if (entry.category === "exports") return `/api/v1/outputs/${entry.id}`
  if (entry.category === "audio" && entry.audioKind === "music") return `/api/v1/music/${entry.id}`
  return null
}

async function downloadEntry(entry: Entry) {
  if (entry.category === "audio") return downloadFile(entry.previewUrl, entry.title)
  const isExport = entry.category === "exports"
  const response = await apiFetch(isExport
    ? `/api/v1/outputs/${entry.id}/playback?download=true`
    : `/api/v1/assets/${entry.id}/download`)
  if (!response.ok) return
  const { url } = await response.json()
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = isExport ? `${entry.title}.mp4` : entry.title
  anchor.rel = "noopener noreferrer"
  anchor.click()
}

const grid = "grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-[repeat(auto-fill,minmax(min(100%,236px),1fr))]"

export function AssetsPage() {
  const { t, i18n } = useTranslation()
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? "").startsWith("zh")
  const navigate = useNavigate()
  const bridge = desktopBridge()
  const recorderBridge = bridge?.recorder
  const filesBridge = bridge?.files
  const hasLocalRecordings = Boolean(recorderBridge?.listRecordings)
  const hasAuthorizedFolders = Boolean(filesBridge?.listAuthorizedFolders)
  const hasLocalTab = hasLocalRecordings || hasAuthorizedFolders
  const isMacDesktop = bridge?.env.platform === "darwin"
  const availableCategories = hasLocalTab ? desktopCategories : baseCategories
  const initialTab = (() => {
    const search = typeof window !== "undefined" ? window.location.search : ""
    if (!search) return "all" as Category
    const raw = new URLSearchParams(search).get("tab")
    if (raw === "templates" || raw === "skills") return "skills" as Category
    if (raw === "local" && hasLocalTab) return "local" as Category
    if (raw && (availableCategories as readonly string[]).includes(raw)) return raw as Category
    return "all" as Category
  })()
  const [entries, setEntries] = useState<Entry[] | null>(null)
  const [localEntries, setLocalEntries] = useState<Entry[]>([])
  const [localLoaded, setLocalLoaded] = useState(!hasLocalRecordings)
  const [authorizedFolders, setAuthorizedFolders] = useState<string[]>([])
  const [pickingFolder, setPickingFolder] = useState(false)
  const [total, setTotal] = useState(0)
  const [hasAny, setHasAny] = useState(false)
  const [loadingPage, setLoadingPage] = useState(false)
  const [failed, setFailed] = useState(false)
  const [tab, setTab] = useState<Category>(initialTab)
  const [query, setQuery] = useState("")
  const [debouncedQuery, setDebouncedQuery] = useState("")
  const [page, setPage] = useState(1)
  const [preview, setPreview] = useState<Entry | null>(null)
  const [newDocOpen, setNewDocOpen] = useState(false)
  const [templates, setTemplates] = useState<CompositionTemplateSummary[] | null>(null)
  const [templatesLoading, setTemplatesLoading] = useState(false)
  const [templatesFailed, setTemplatesFailed] = useState(false)
  const [slotPreviewTemplate, setSlotPreviewTemplate] = useState<CompositionTemplateSummary | null>(null)
  const [uploading, setUploading] = useState(false)
  const uploadInput = useRef<HTMLInputElement>(null)
  const request = useRef<AbortController | null>(null)
  const templatesRequest = useRef<AbortController | null>(null)
  const pageRoot = useRef<HTMLDivElement>(null)

  const loadLocalRecordings = useCallback(async () => {
    if (!recorderBridge?.listRecordings) return
    try {
      const list = await recorderBridge.listRecordings()
      setLocalEntries(list.map(mapLocalRecordingToEntry))
    } catch {
      // Keep existing local list on transient error.
    } finally {
      setLocalLoaded(true)
    }
  }, [recorderBridge])

  useEffect(() => {
    if (!filesBridge?.listAuthorizedFolders) return
    let active = true
    void filesBridge
      .listAuthorizedFolders()
      .then((folders) => {
        if (active) setAuthorizedFolders(folders)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [filesBridge])

  const handleAddAuthorizedFolder = useCallback(async () => {
    if (!filesBridge?.pickAuthorizedFolder) return
    setPickingFolder(true)
    try {
      const next = await filesBridge.pickAuthorizedFolder()
      setAuthorizedFolders(next)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setPickingFolder(false)
    }
  }, [filesBridge, t])

  const handleRemoveAuthorizedFolder = useCallback(
    async (folderPath: string) => {
      if (!filesBridge?.removeAuthorizedFolder) return
      try {
        const next = await filesBridge.removeAuthorizedFolder(folderPath)
        setAuthorizedFolders(next)
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
      }
    },
    [filesBridge, t],
  )

  useEffect(() => {
    if (!recorderBridge?.listRecordings) return
    void loadLocalRecordings()
    let prevPath: string | null = null
    const unsub = recorderBridge.onChanged?.((state) => {
      if (state.status === "idle" && state.lastRecordingPath && state.lastRecordingPath !== prevPath) {
        prevPath = state.lastRecordingPath
        void loadLocalRecordings()
      }
    })
    return () => {
      unsub?.()
    }
  }, [recorderBridge, loadLocalRecordings])

  useEffect(() => {
    const trimmed = query.trim()
    if (trimmed === debouncedQuery) return
    if (trimmed === "") {
      setDebouncedQuery("")
      setPage(1)
      return
    }
    const timer = window.setTimeout(() => {
      setDebouncedQuery(trimmed)
      setPage(1)
    }, 180)
    return () => window.clearTimeout(timer)
  }, [query, debouncedQuery])

  const fetchLibrary = useCallback(async (opts?: { category?: Category; q?: string; page?: number }) => {
    const targetCategory = opts?.category ?? tab
    if (targetCategory === "local") return
    const targetQuery = opts?.q ?? debouncedQuery
    const targetPage = opts?.page ?? page
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setFailed(false)
    setLoadingPage(true)
    try {
      const params = new URLSearchParams({
        category: targetCategory,
        page: String(targetPage),
        page_size: String(PAGE_SIZE),
      })
      if (targetQuery) params.set("q", targetQuery)
      const res = await apiFetch(`/api/v1/assets/library?${params.toString()}`, {
        signal: controller.signal,
        toast: false,
      })
      if (!res.ok) throw new Error("Failed to load assets")
      const data: AssetLibrary = await res.json()
      if (controller.signal.aborted) return

      if (Array.isArray(data.items)) {
        setEntries(data.items.map(mapDtoToEntry))
        setTotal(typeof data.total === "number" ? data.total : data.items.length)
        setHasAny(typeof data.has_any === "boolean" ? data.has_any : (data.total ?? data.items.length) > 0)
        if (typeof data.page === "number" && data.page !== targetPage) {
          setPage(data.page)
        }
      } else {
        // Fallback for legacy/unpaginated payloads (e.g. older mocks).
        const all = galleryEntries(data)
        const needle = targetQuery.toLowerCase()
        const filtered = all.filter((entry) => {
          if (targetCategory !== "all" && targetCategory !== entry.category) return false
          return !needle || [
            entry.title,
            entry.projectTitle,
            entry.description,
            ...(entry.category === "audio" ? entry.tags : []),
          ].some((value) => value?.toLowerCase().includes(needle))
        })
        const start = (targetPage - 1) * PAGE_SIZE
        setEntries(filtered.slice(start, start + PAGE_SIZE))
        setTotal(filtered.length)
        setHasAny(all.length > 0)
      }
    } catch {
      if (!controller.signal.aborted) setFailed(true)
    } finally {
      if (!controller.signal.aborted) setLoadingPage(false)
    }
  }, [tab, debouncedQuery, page])

  const loadTemplates = useCallback(async () => {
    templatesRequest.current?.abort()
    const controller = new AbortController()
    templatesRequest.current = controller
    setTemplatesFailed(false)
    setTemplatesLoading(true)
    try {
      const list = await fetchTemplates({ includePublic: true, signal: controller.signal })
      if (!controller.signal.aborted) setTemplates(list)
    } catch {
      if (!controller.signal.aborted) setTemplatesFailed(true)
    } finally {
      if (!controller.signal.aborted) setTemplatesLoading(false)
    }
  }, [])

  useEffect(() => {
    void fetchLibrary()
    return () => request.current?.abort()
  }, [fetchLibrary])

  useEffect(() => {
    if (tab !== "skills") return
    void loadTemplates()
    return () => templatesRequest.current?.abort()
  }, [tab, loadTemplates])

  const filteredTemplates = useMemo(() => {
    const list = templates ?? []
    const needle = debouncedQuery.toLowerCase()
    if (!needle) return list
    return list.filter((tpl) =>
      [tpl.name, tpl.name_zh, tpl.slug, tpl.description, tpl.aspect, tpl.duration_sync_slot].some(
        (v) => v?.toLowerCase().includes(needle),
      ),
    )
  }, [templates, debouncedQuery])

  function handleUseTemplate(tpl: CompositionTemplateSummary) {
    void navigate({
      to: "/home",
      state: { prefillTemplate: templateToDemo(tpl) } as Record<string, unknown>,
    })
  }

  function handleOpenTemplateMaster(tpl: CompositionTemplateSummary) {
    if (!tpl.source_project_id) return
    void navigate({
      to: "/projects/$id",
      params: { id: tpl.source_project_id },
      ...(tpl.source_conversation_id ? { search: { c: tpl.source_conversation_id } as never } : {}),
    })
  }

  const filteredLocalEntries = useMemo(() => {
    const needle = debouncedQuery.toLowerCase()
    if (!needle) return localEntries
    return localEntries.filter((entry) =>
      [entry.title, entry.category === "local" ? entry.filename : null].some((v) =>
        v?.toLowerCase().includes(needle),
      ),
    )
  }, [localEntries, debouncedQuery])

  async function handleUseInChat(entry: Entry) {
    if (entry.category === "local") {
      if (!entry.previewUrl) {
        toast.error(t("assetsPage.localLoadFileFailed"))
        return
      }
      try {
        const resp = await fetch(entry.previewUrl)
        if (!resp.ok) throw new Error("Failed to read local recording")
        const blob = await resp.blob()
        const file = new File([blob], entry.filename, {
          type: blob.type || (entry.filename.toLowerCase().endsWith(".mov") ? "video/quicktime" : "video/mp4"),
        })
        void navigate({ to: "/home", state: { prefillFiles: [file] } as Record<string, unknown> })
      } catch {
        toast.error(t("assetsPage.localLoadFileFailed"))
      }
      return
    }
    if (entry.category === "audio") {
      const prefillPrompt = t(entry.audioKind === "music" ? "assetsPage.musicPrompt" : "assetsPage.voicePrompt",
        { name: entry.title })
      void navigate({ to: "/home", state: { prefillPrompt } as Record<string, unknown> })
    } else if (entry.category === "skills") {
      void navigate({ to: "/home", state: { prefillSkillVersionId: entry.id } as Record<string, unknown> })
    } else {
      const item: ExistingAssetAttachment = {
        sourceKind: entry.category === "exports" ? "output" : "asset",
        sourceId: entry.id, title: entry.title, mediaKind: entry.mediaKind, previewUrl: entry.previewUrl,
        posterUrl: entry.posterUrl, durationSeconds: entry.durationSeconds,
      }
      void navigate({ to: "/home", state: { prefillAttachments: [item] } as Record<string, unknown> })
    }
  }

  function handleTabChange(nextTab: Category) {
    setTab(nextTab)
    setDebouncedQuery(query.trim())
    setPage(1)
  }

  function handlePageChange(nextPage: number) {
    setPage(nextPage)
    const scroller = pageRoot.current?.closest("main")?.firstElementChild
    if (scroller instanceof HTMLElement && typeof scroller.scrollTo === "function") {
      scroller.scrollTo({ top: 0, behavior: "smooth" })
    }
  }

  function resetFilters() {
    setQuery("")
    setDebouncedQuery("")
    setTab("all")
    setPage(1)
  }

  const visible = useMemo(() => {
    if (tab === "local") return filteredLocalEntries
    const cloud = entries ?? []
    if (tab === "all" && page === 1 && filteredLocalEntries.length > 0) {
      return [...filteredLocalEntries, ...cloud].sort(
        (a, b) => (Date.parse(b.createdAt ?? "") || 0) - (Date.parse(a.createdAt ?? "") || 0),
      )
    }
    return cloud
  }, [tab, page, entries, filteredLocalEntries])

  const effectiveHasAny = hasAny || localEntries.length > 0

  return (
    <div ref={pageRoot} className="projects-page grid-cols-1">
      <h1 className="text-2xl font-medium leading-8">{t("assetsPage.title")}</h1>
      <section className="min-w-0">
        <div className="project-toolbar mb-5">
          <SegmentedControl kind="tabs" variant="buttons" aria-label={t("assetsPage.filterTabs")}
            value={tab} onChange={handleTabChange}
            options={availableCategories.map(value => ({ value, label: t(`assetsPage.tabs.${value}`), controls: "assets-panel" }))} />
          <div className="project-tools">
            <TextField type="search" className="project-search" size="sm" prefix={<Search size={16} aria-hidden />}
              value={query} onChange={event => setQuery(event.target.value)}
              aria-label={t("assetsPage.searchPlaceholder")} placeholder={t("assetsPage.searchPlaceholder")} />
            {isMacDesktop && recorderBridge?.openOverlay ? (
              <Button size="sm" variant="secondary" icon={<Video />}
                onClick={() => void recorderBridge.openOverlay()}>
                {t("assetsPage.recordScreen")}
              </Button>
            ) : null}
            <Button size="sm" variant="secondary" icon={<FileText />}
              onClick={() => setNewDocOpen(true)}>
              {t("assetsPage.docs.newButton")}
            </Button>
            <Button size="sm" variant="primary" icon={<Upload />} loading={uploading}
              onClick={() => uploadInput.current?.click()}>{t("common.upload")}</Button>
            <input type="file" hidden ref={uploadInput} accept={ASSETS_ACCEPT} onChange={async event => {
              const file = event.currentTarget.files?.[0]
              event.currentTarget.value = ""
              if (!file) return
              setUploading(true)
              try {
                await uploadLibraryMaterial(file)
                resetFilters()
                await fetchLibrary({ category: "all", q: "", page: 1 })
              } catch {
                // apiFetch reports the upload failure.
              } finally {
                setUploading(false)
              }
            }} />
          </div>
        </div>

        <div role="tabpanel" id="assets-panel" aria-label={t(`assetsPage.tabs.${tab}`)}>
          {tab === "skills" ? (
            templatesFailed && failed ? (
              <EmptyState title={t("common.requestFailed")}
                action={<Button variant="secondary" onClick={() => { void loadTemplates(); void fetchLibrary() }}>{t("credits.retry")}</Button>} />
            ) : templates === null && templatesLoading ? (
              <Loading label={t("common.loading")} className={grid}>
                {[120, 96, 136, 108].map(width => (
                  <div key={width} aria-hidden className="grid gap-2">
                    <div className="aspect-video"><Skeleton width="100%" height="100%" radius={12} /></div>
                    <Skeleton width={width} height={12} />
                    <Skeleton width={88} height={9} />
                  </div>
                ))}
              </Loading>
            ) : filteredTemplates.length === 0 && visible.length === 0 ? (
              debouncedQuery ? (
                <EmptyState icon={<Search />} title={t("assetsPage.noResultsTitle")} text={t("assetsPage.noResultsDesc")}
                  action={<Button variant="secondary" onClick={resetFilters}>{t("projects.resetFilters")}</Button>} />
              ) : (
                <EmptyState icon={<LayoutGrid />} title={t("assetsPage.templates.emptyTitle")} text={t("assetsPage.templates.emptyDesc")}
                  action={<Button variant="secondary" onClick={() => void navigate({ to: "/home" })}>
                    {t("assetsPage.startCreating")}
                  </Button>} />
              )
            ) : (
              <div className="space-y-8">
                {filteredTemplates.length > 0 ? (
                  <div className={grid}>
                    {filteredTemplates.map((tpl) => (
                      <TemplateCard
                        key={tpl.id}
                        template={tpl}
                        isZh={isZh}
                        onUse={() => handleUseTemplate(tpl)}
                        onEditMaster={tpl.owned && tpl.source_project_id ? () => handleOpenTemplateMaster(tpl) : undefined}
                        onViewSlots={() => setSlotPreviewTemplate(tpl)}
                      />
                    ))}
                  </div>
                ) : null}

                {visible.length > 0 ? (
                  <div className="space-y-3">
                    {filteredTemplates.length > 0 ? (
                      <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                        {t("assetsPage.templates.legacySection")}
                      </h2>
                    ) : null}
                    <div className={grid}>
                      {visible.map(entry => (
                        <GalleryCard key={`${entry.category}:${entry.id}`} entry={entry}
                          onPreview={() => setPreview(entry)} onUse={() => handleUseInChat(entry)} />
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            )
          ) : tab === "local" ? (
            <div className="space-y-6">
              {hasAuthorizedFolders ? (
                <div className="border-b border-subtle pb-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-baseline gap-2">
                      <h2 className="text-xs font-medium text-foreground">
                        {t("automations.folders.title")}
                      </h2>
                      <span className="text-xs text-muted-foreground">
                        {t("automations.folders.subtitle")}
                      </span>
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      loading={pickingFolder}
                      icon={<Plus className="size-3.5" />}
                      onClick={() => void handleAddAuthorizedFolder()}
                    >
                      {t("automations.actions.addFolder")}
                    </Button>
                  </div>
                  {authorizedFolders.length === 0 ? (
                    <p className="mt-2 text-xs text-muted-foreground">
                      {t("automations.folders.empty")}
                    </p>
                  ) : (
                    <ul className="mt-2 divide-y divide-border-subtle">
                      {authorizedFolders.map((folderPath) => (
                        <li
                          key={folderPath}
                          className="flex min-h-9 items-center justify-between gap-3 rounded-md px-2 transition-colors hover:bg-accent"
                        >
                          <span className="inline-flex min-w-0 items-center gap-2 font-mono text-xs text-foreground">
                            <Folder className="size-3.5 shrink-0 text-muted-foreground" />
                            <span className="truncate" title={folderPath}>
                              {folderPath}
                            </span>
                          </span>
                          <IconButton
                            size="sm"
                            variant="ghost"
                            icon={<Trash2 className="size-3.5" />}
                            label={t("common.delete")}
                            onClick={() => void handleRemoveAuthorizedFolder(folderPath)}
                          />
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : null}

              {!localLoaded ? (
                <Loading label={t("common.loading")} className={grid}>
                  {[120, 96, 136, 108].map(width => (
                    <div key={width} aria-hidden className="grid gap-2">
                      <div className="aspect-video"><Skeleton width="100%" height="100%" radius={12} /></div>
                      <Skeleton width={width} height={12} />
                      <Skeleton width={88} height={9} />
                    </div>
                  ))}
                </Loading>
              ) : filteredLocalEntries.length === 0 ? (
                debouncedQuery ? (
                  <EmptyState icon={<Search />} title={t("assetsPage.noResultsTitle")} text={t("assetsPage.noResultsDesc")}
                    action={<Button variant="secondary" onClick={resetFilters}>{t("projects.resetFilters")}</Button>} />
                ) : (
                  <EmptyState icon={<Video />} title={t("assetsPage.localEmptyTitle")} text={t("assetsPage.localEmptyDesc")}
                    action={isMacDesktop && recorderBridge?.openOverlay ? (
                      <Button variant="primary" icon={<Video />} onClick={() => void recorderBridge.openOverlay()}>
                        {t("assetsPage.recordScreen")}
                      </Button>
                    ) : undefined} />
                )
              ) : (
                <div className={grid}>
                  {filteredLocalEntries.map(entry => (
                    <GalleryCard key={`local:${entry.id}`} entry={entry}
                      onPreview={() => setPreview(entry)} onUse={() => void handleUseInChat(entry)} />
                  ))}
                </div>
              )}
            </div>
          ) : failed && !(tab === "all" && filteredLocalEntries.length > 0) ? (
            <EmptyState title={t("common.requestFailed")}
              action={<Button variant="secondary" onClick={() => void fetchLibrary()}>{t("credits.retry")}</Button>} />
          ) : !entries && !(tab === "all" && filteredLocalEntries.length > 0) ? (
            <Loading label={t("common.loading")} className={grid}>
              {[120, 96, 136, 108].map(width => (
                <div key={width} aria-hidden className="grid gap-2">
                  <div className="aspect-video"><Skeleton width="100%" height="100%" radius={12} /></div>
                  <Skeleton width={width} height={12} />
                  <Skeleton width={88} height={9} />
                </div>
              ))}
            </Loading>
          ) : !effectiveHasAny && tab === "all" && !debouncedQuery ? (
            <EmptyState icon={<Library />} title={t("assetsPage.emptyTitle")} text={t("assetsPage.emptyDesc")}
              action={<Button variant="secondary" onClick={() => void navigate({ to: "/home" })}>
                {t("assetsPage.startCreating")}
              </Button>} />
          ) : !visible.length ? (
            <EmptyState icon={<Search />} title={t("assetsPage.noResultsTitle")} text={t("assetsPage.noResultsDesc")}
              action={<Button variant="secondary" onClick={resetFilters}>{t("projects.resetFilters")}</Button>} />
          ) : (
            <>
              <div className={grid}>
                {visible.map(entry => (
                  <GalleryCard key={`${entry.category}:${entry.id}`} entry={entry}
                    onPreview={() => setPreview(entry)} onUse={() => void handleUseInChat(entry)} />
                ))}
              </div>
              {total > PAGE_SIZE ? (
                <div className="mt-8 border-t border-subtle pt-4">
                  <Pagination
                    page={page}
                    total={total}
                    pageSize={PAGE_SIZE}
                    disabled={loadingPage}
                    onPageChange={handlePageChange}
                  />
                </div>
              ) : null}
            </>
          )}
        </div>
      </section>

      {preview && (
        <AssetPreview entry={preview} onClose={() => setPreview(null)} onUse={() => void handleUseInChat(preview)}
          onDocSaved={() => void fetchLibrary({ page })}
          onDelete={() => {
            if (preview.category === "local") {
              setPreview(null)
              setLocalEntries(prev => prev.filter(item => item.id !== preview.id))
              return
            }
            const nextPage = visible.length <= 1 && page > 1 ? page - 1 : page
            setPreview(null)
            setEntries(prev => prev?.filter(item => item !== preview) ?? null)
            setTotal(prev => Math.max(0, prev - 1))
            if (nextPage !== page) setPage(nextPage)
            else void fetchLibrary({ page: nextPage })
          }} />
      )}
      {newDocOpen ? (
        <LibraryDocModal
          open={newDocOpen}
          onOpenChange={setNewDocOpen}
          onSaved={async () => {
            resetFilters()
            await fetchLibrary({ category: "all", q: "", page: 1 })
          }}
        />
      ) : null}

      {slotPreviewTemplate ? (
        <Suspense fallback={null}>
          <LazySlotPreviewDialog
            open
            onOpenChange={(open) => {
              if (!open) setSlotPreviewTemplate(null)
            }}
            templateId={slotPreviewTemplate.id}
            skillName={isZh ? slotPreviewTemplate.name_zh || slotPreviewTemplate.name : slotPreviewTemplate.name}
          />
        </Suspense>
      ) : null}
    </div>
  )
}

function TemplateCard({
  template,
  isZh,
  onUse,
  onEditMaster,
  onViewSlots,
}: {
  template: CompositionTemplateSummary
  isZh: boolean
  onUse: () => void
  onEditMaster?: () => void
  onViewSlots: () => void
}) {
  const { t } = useTranslation()
  const title = isZh ? template.name_zh?.trim() || template.name : template.name
  const isPublic = template.visibility === "public"
  const isPortrait = template.aspect === "9:16" || template.aspect === "4:5"

  return (
    <article className="group flex min-w-0 flex-col rounded-xl border border-subtle bg-background p-2.5 transition-colors hover:border-border">
      <button
        type="button"
        onClick={onViewSlots}
        aria-label={`${t("assetsPage.templates.viewSlots")} ${title}`}
        className="relative grid aspect-video w-full cursor-pointer place-items-center overflow-hidden rounded-lg bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        {template.poster_url ? (
          <img src={template.poster_url} alt="" loading="lazy" className="absolute inset-0 size-full object-cover" />
        ) : template.preview_video_url ? (
          <video
            src={template.preview_video_url + "#t=0.001"}
            muted
            playsInline
            preload="metadata"
            aria-hidden
            className="absolute inset-0 size-full object-cover"
          />
        ) : (
          <div className="flex flex-col items-center justify-center gap-2 px-4 text-center">
            <div
              className={`flex items-center justify-center rounded-md border border-border bg-background/80 shadow-xs ${
                isPortrait ? "h-16 w-9" : "h-11 w-20"
              }`}
            >
              <LayoutGrid className="size-4 text-muted-foreground" aria-hidden />
            </div>
            <span className="font-mono text-[11px] font-medium text-muted-foreground">
              {template.aspect} · {formatDuration(template.duration_seconds)}
            </span>
          </div>
        )}
        <span className="pointer-events-none absolute top-2 left-2 inline-flex items-center gap-1 rounded-full bg-black/65 px-2 py-0.5 text-[10px] font-medium text-white backdrop-blur-xs">
          {isPublic ? <Globe className="size-2.5" aria-hidden /> : <Lock className="size-2.5" aria-hidden />}
          {t(isPublic ? "assetsPage.templates.publicBadge" : "assetsPage.templates.privateBadge")}
        </span>
        {(template.poster_url || template.preview_video_url) ? (
          <span className="pointer-events-none absolute right-2 bottom-2 rounded bg-black/70 px-1.5 py-0.5 text-[11px] leading-4 tabular-nums text-white">
            {template.aspect} · {formatDuration(template.duration_seconds)}
          </span>
        ) : null}
      </button>

      <div className="mt-2.5 min-w-0 flex-1 space-y-1">
        <div className="truncate text-sm font-medium text-foreground" title={title}>
          {title}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <span>
            {t("assetsPage.templates.slotsMeta", {
              slots: template.slot_count,
              texts: template.text_slot_count,
            })}
          </span>
          {template.duration_sync_slot ? (
            <Badge tone="neutral" size="sm">
              {t("assetsPage.templates.syncBadge", { slot: template.duration_sync_slot })}
            </Badge>
          ) : null}
        </div>
        {template.slug ? (
          <div className="truncate font-mono text-[11px] text-muted-foreground/80" title={template.slug}>
            {template.slug}
          </div>
        ) : null}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-subtle pt-2.5">
        <Button size="sm" variant="primary" onClick={onUse} className="flex-1">
          {t("assetsPage.templates.useTemplate")}
        </Button>
        {onEditMaster ? (
          <Button
            size="sm"
            variant="secondary"
            icon={<Pencil className="size-3.5" />}
            onClick={onEditMaster}
          >
            {t("assetsPage.templates.editMaster")}
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          icon={<Layers className="size-3.5" />}
          onClick={onViewSlots}
          aria-label={t("assetsPage.templates.viewSlots")}
          title={t("assetsPage.templates.viewSlots")}
        />
      </div>
    </article>
  )
}

function GalleryCard({ entry, onPreview, onUse }: { entry: Entry; onPreview: () => void; onUse: () => void }) {
  const { t, i18n } = useTranslation()
  const image = entry.mediaKind === "image" ? entry.previewUrl : entry.posterUrl
  const Icon = entry.category === "skills" ? Sparkles : entry.category === "audio"
    ? entry.audioKind === "voice" ? Mic : Music2
    : entry.category === "local" ? Video
    : assetIcons[entry.mediaKind]
  const origin = entry.projectTitle || (entry.category === "audio" ? t(`assetsPage.kinds.${entry.audioKind}`)
    : entry.category === "skills" ? t("assetsPage.kinds.skill")
    : entry.category === "local" ? t("assetsPage.kinds.local") : t("mentions.library"))
  const time = entry.createdAt && formatRelativeTime(entry.createdAt, i18n.language)
  return (
    <article className="group relative min-w-0">
      <button type="button" aria-label={`${t("assetsPage.preview")} ${entry.title}`} onClick={onPreview}
        className="block w-full cursor-pointer rounded-xl text-start focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring">
        <span className="relative grid aspect-video w-full place-items-center overflow-hidden rounded-xl bg-muted">
          {image ? (
            <img src={image} alt="" loading="lazy" className="absolute inset-0 size-full object-cover" />
          ) : entry.mediaKind === "video" && entry.previewUrl ? (
            <video src={entry.previewUrl + "#t=0.001"} muted playsInline preload="metadata" aria-hidden
              className="absolute inset-0 size-full object-cover" />
          ) : (
            <Icon className="size-8 text-muted-foreground" aria-hidden />
          )}
          {entry.category === "local" && (
            <span className="pointer-events-none absolute top-2 left-2 rounded-full bg-black/65 px-2 py-0.5 text-[10px] font-medium text-white backdrop-blur-xs">
              {t("assetsPage.localBadge")}
            </span>
          )}
          {entry.mediaKind === "video" && !!entry.durationSeconds && (
            <span className="absolute right-2 bottom-2 rounded bg-black/70 px-1.5 py-0.5 text-[11px] leading-4 tabular-nums text-white">
              {formatDuration(entry.durationSeconds)}
            </span>
          )}
        </span>
        <span className="mt-2 block truncate text-sm font-medium" title={entry.title}>{entry.title}</span>
        <span className="mt-0.5 block truncate text-xs text-muted-foreground" title={origin}>
          {[origin, time].filter(Boolean).join(" · ")}
        </span>
      </button>
      <div className="pointer-events-none absolute top-2 right-2 opacity-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 motion-safe:transition-opacity [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100">
        <Button size="sm" variant="secondary" onClick={onUse}>{t("assetsPage.useInNewChat")}</Button>
      </div>
    </article>
  )
}

function AssetPreview({ entry, onClose, onUse, onDocSaved, onDelete }: {
  entry: Entry
  onClose: () => void
  onUse: () => void
  onDocSaved?: () => void
  onDelete: () => void
}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [downloading, setDownloading] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const isLocal = entry.category === "local"
  const isEditableLibraryDoc = entry.category === "uploads" && entry.mediaKind === "document" && !entry.projectId
  const [docRecord, setDocRecord] = useState<LibraryDocRecord | null>(null)
  const [docLoading, setDocLoading] = useState(isEditableLibraryDoc)
  const [docTitle, setDocTitle] = useState(entry.title)
  const [docContent, setDocContent] = useState("")
  const [docSaving, setDocSaving] = useState(false)
  const path = deletePath(entry)
  const canDelete = Boolean(path) || (isLocal && Boolean(desktopBridge()?.recorder?.deleteRecording))
  const projectId = entry.projectId

  useEffect(() => {
    if (!isEditableLibraryDoc) return
    let active = true
    setDocLoading(true)
    void getLibraryDoc(entry.id)
      .then((doc) => {
        if (!active) return
        if (doc) {
          setDocRecord(doc)
          setDocTitle(doc.title)
          setDocContent(doc.content)
        }
      })
      .finally(() => {
        if (active) setDocLoading(false)
      })
    return () => {
      active = false
    }
  }, [entry.id, isEditableLibraryDoc])

  const docDirty =
    docRecord !== null && (docTitle.trim() !== docRecord.title || docContent !== docRecord.content)

  const handleSaveDoc = useCallback(async () => {
    if (!docRecord || !docTitle.trim()) return
    setDocSaving(true)
    try {
      const updated = await updateLibraryDoc(docRecord.id, {
        title: docTitle.trim(),
        content: docContent,
        mode: "replace",
      })
      setDocRecord(updated)
      setDocTitle(updated.title)
      setDocContent(updated.content)
      toast.success(t("assetsPage.docs.saved"))
      onDocSaved?.()
    } catch {
      // apiFetch reports error
    } finally {
      setDocSaving(false)
    }
  }, [docContent, docRecord, docTitle, onDocSaved, t])

  return (
    <>
      <Dialog open onOpenChange={open => { if (!open) onClose() }} width={isEditableLibraryDoc ? 880 : 820}
        title={<span className="block truncate" title={docTitle || entry.title}>{docTitle || entry.title}</span>}
        closeLabel={t("common.close")}
        footer={
          <div className="flex w-full flex-wrap items-center justify-end gap-2">
            {canDelete && (
              <div className="mr-auto">
                <Button size="sm" variant="ghost" icon={<Trash2 />} onClick={() => setConfirm(true)}>
                  {t("common.delete")}
                </Button>
              </div>
            )}
            {docRecord ? (
              <Button
                size="sm"
                variant={docDirty ? "primary" : "secondary"}
                icon={<Save className="size-3.5" />}
                loading={docSaving}
                disabled={!docDirty}
                onClick={() => void handleSaveDoc()}
              >
                {t("common.save")}
              </Button>
            ) : null}
            {isLocal && desktopBridge()?.recorder?.revealRecording && (
              <Button size="sm" variant="secondary" icon={<FolderOpen />}
                onClick={() => void desktopBridge()?.recorder?.revealRecording(entry.filename)}>
                {t("assetsPage.revealInFinder")}
              </Button>
            )}
            {projectId && (
              <Button size="sm" variant="ghost" icon={<ArrowUpRight />}
                onClick={() => void navigate({ to: "/projects/$id", params: { id: projectId } })}>
                {t("assetsPage.openProject")}
              </Button>
            )}
            {entry.category === "exports" && projectId && Boolean(desktopBridge()?.ops) && (
              <Button
                size="sm"
                variant="secondary"
                icon={<Layers />}
                onClick={() => {
                  onClose()
                  void navigate({
                    to: "/ops",
                    search: {
                      tab: "publish",
                      projectId,
                      outputId: entry.id,
                    } as never,
                  })
                }}
              >
                {t("workbench.player.sendToOps")}
              </Button>
            )}
            {!isLocal && entry.previewUrl && (
              <Button size="sm" variant="secondary" icon={<Download />} loading={downloading}
                onClick={async () => {
                  setDownloading(true)
                  try { await downloadEntry(entry) }
                  catch { /* apiFetch reports the failure. */ }
                  finally { setDownloading(false) }
                }}>
                {t("assetsPage.download")}
              </Button>
            )}
            <Button size="sm" variant="primary" icon={<MessageSquarePlus />} onClick={onUse}>
              {t("assetsPage.useInNewChat")}
            </Button>
          </div>
        }>
        {entry.mediaKind === "image" && entry.previewUrl ? (
          <img src={entry.previewUrl} alt={entry.title} className="max-h-[70svh] w-full object-contain" />
        ) : entry.mediaKind === "video" && entry.previewUrl ? (
          <video src={entry.previewUrl} poster={entry.posterUrl ?? undefined} controls playsInline
            aria-label={entry.title} className="max-h-[70svh] w-full bg-black object-contain" />
        ) : entry.mediaKind === "audio" && entry.previewUrl ? (
          <AudioPreview url={entry.previewUrl} title={entry.title} />
        ) : isEditableLibraryDoc ? (
          docLoading ? (
            <Loading label={t("common.loading")}><Skeleton width="100%" height={240} /></Loading>
          ) : docRecord ? (
            <div className="flex flex-col gap-3">
              <TextField
                label={t("assetsPage.docs.titleLabel")}
                value={docTitle}
                onChange={(e) => setDocTitle(e.target.value)}
              />
              <MarkdownDocEditor
                value={docContent}
                onChange={setDocContent}
                defaultMode="preview"
                minRows={12}
                onSaveShortcut={() => void handleSaveDoc()}
              />
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{entry.description || t(`mentions.fileType.${entry.mediaKind}`)}</p>
          )
        ) : (
          <p className="text-sm text-muted-foreground">{entry.description || t(`mentions.fileType.${entry.mediaKind}`)}</p>
        )}
      </Dialog>
      {canDelete && (
        <AlertDialog danger open={confirm} onOpenChange={setConfirm} title={t("assetsPage.deleteTitle")}
          description={t("assetsPage.deleteDescription", { name: entry.title })}
          confirmLabel={t("common.delete")} cancelLabel={t("common.cancel")}
          onConfirm={async () => {
            if (isLocal) {
              const ok = await desktopBridge()?.recorder?.deleteRecording(entry.filename)
              if (!ok) throw new Error("Local recording deletion failed")
              onDelete()
              return
            }
            if (!path) return
            const response = await apiFetch(path, { method: "DELETE" })
            if (!response.ok) throw new Error("Asset deletion failed")
            onDelete()
          }} />
      )}
    </>
  )
}

// Private voice and music endpoints require the same credentials as the library request.
function AudioPreview({ url, title }: { url: string; title: string }) {
  const { t } = useTranslation()
  const [src, setSrc] = useState<string | null>(url.startsWith("/api/") ? null : url)
  useEffect(() => {
    if (!url.startsWith("/api/")) return
    const controller = new AbortController()
    let objectUrl: string | undefined
    async function load() {
      try {
        const response = await apiFetch(url, { signal: controller.signal, toast: false })
        if (!response.ok) throw new Error("Audio unavailable")
        const blob = await response.blob()
        if (!controller.signal.aborted) {
          objectUrl = URL.createObjectURL(blob)
          setSrc(objectUrl)
        }
      } catch {
        if (!controller.signal.aborted) setSrc("")
      }
    }
    void load()
    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [url])
  if (src === null) return <Loading label={t("common.loading")}><Skeleton width="100%" height={48} /></Loading>
  if (!src) return <p role="status">{t("common.requestFailed")}</p>
  return <audio controls className="w-full" src={src} aria-label={title} />
}
