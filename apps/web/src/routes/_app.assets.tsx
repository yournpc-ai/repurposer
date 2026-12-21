import { createFileRoute, useNavigate } from "@tanstack/react-router"
import { useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button-clean"
import { AlertDialog, Dialog } from "@/components/ui/dialog-clean"
import { EmptyState } from "@/components/ui/empty-state-clean"
import {
  ArrowUpRight, Download, Library, MessageSquarePlus, Mic, Music2, Search, Sparkles, Trash2, Upload,
} from "@/components/ui/icons"
import { Pagination } from "@/components/ui/pagination-clean"
import { SegmentedControl } from "@/components/ui/segmented-control-clean"
import { Loading, Skeleton } from "@/components/ui/skeleton-clean"
import { TextField } from "@/components/ui/text-field-clean"
import { apiFetch, downloadFile } from "@/lib/api"
import { uploadLibraryMaterial, type ExistingAssetAttachment } from "@/lib/libraryMaterials"
import { assetIcons, assetTypeKind, type MentionFileKind } from "@/lib/mentions"
import { ASSETS_ACCEPT } from "@/lib/stagedFiles"
import { formatDuration, formatRelativeTime } from "@/lib/utils"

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
const categories = ["all", "exports", "uploads", "audio", "skills"] as const
type Category = typeof categories[number]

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
  | { category: "audio"; audioKind: "music" | "voice"; tags: string[] }
  | { category: "skills" }
)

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
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [entries, setEntries] = useState<Entry[] | null>(null)
  const [total, setTotal] = useState(0)
  const [hasAny, setHasAny] = useState(false)
  const [loadingPage, setLoadingPage] = useState(false)
  const [failed, setFailed] = useState(false)
  const [tab, setTab] = useState<Category>("all")
  const [query, setQuery] = useState("")
  const [debouncedQuery, setDebouncedQuery] = useState("")
  const [page, setPage] = useState(1)
  const [preview, setPreview] = useState<Entry | null>(null)
  const [uploading, setUploading] = useState(false)
  const uploadInput = useRef<HTMLInputElement>(null)
  const request = useRef<AbortController | null>(null)
  const pageRoot = useRef<HTMLDivElement>(null)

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

  useEffect(() => {
    void fetchLibrary()
    return () => request.current?.abort()
  }, [fetchLibrary])

  function handleUseInChat(entry: Entry) {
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

  const visible = entries ?? []

  return (
    <div ref={pageRoot} className="projects-page grid-cols-1">
      <h1 className="text-2xl font-medium leading-8">{t("assetsPage.title")}</h1>
      <section className="min-w-0">
        <div className="project-toolbar mb-5">
          <SegmentedControl kind="tabs" variant="buttons" aria-label={t("assetsPage.filterTabs")}
            value={tab} onChange={handleTabChange}
            options={categories.map(value => ({ value, label: t(`assetsPage.tabs.${value}`), controls: "assets-panel" }))} />
          <div className="project-tools">
            <TextField type="search" className="project-search" size="sm" prefix={<Search size={16} aria-hidden />}
              value={query} onChange={event => setQuery(event.target.value)}
              aria-label={t("assetsPage.searchPlaceholder")} placeholder={t("assetsPage.searchPlaceholder")} />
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
          {failed ? (
            <EmptyState title={t("common.requestFailed")}
              action={<Button variant="secondary" onClick={() => void fetchLibrary()}>{t("credits.retry")}</Button>} />
          ) : !entries ? (
            <Loading label={t("common.loading")} className={grid}>
              {[120, 96, 136, 108].map(width => (
                <div key={width} aria-hidden className="grid gap-2">
                  <div className="aspect-video"><Skeleton width="100%" height="100%" radius={12} /></div>
                  <Skeleton width={width} height={12} />
                  <Skeleton width={88} height={9} />
                </div>
              ))}
            </Loading>
          ) : !hasAny && tab === "all" && !debouncedQuery ? (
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
                    onPreview={() => setPreview(entry)} onUse={() => handleUseInChat(entry)} />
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
        <AssetPreview entry={preview} onClose={() => setPreview(null)} onUse={() => handleUseInChat(preview)}
          onDelete={() => {
            const nextPage = visible.length <= 1 && page > 1 ? page - 1 : page
            setPreview(null)
            setEntries(prev => prev?.filter(item => item !== preview) ?? null)
            setTotal(prev => Math.max(0, prev - 1))
            if (nextPage !== page) setPage(nextPage)
            else void fetchLibrary({ page: nextPage })
          }} />
      )}
    </div>
  )
}

function GalleryCard({ entry, onPreview, onUse }: { entry: Entry; onPreview: () => void; onUse: () => void }) {
  const { t, i18n } = useTranslation()
  const image = entry.mediaKind === "image" ? entry.previewUrl : entry.posterUrl
  const Icon = entry.category === "skills" ? Sparkles : entry.category === "audio"
    ? entry.audioKind === "voice" ? Mic : Music2
    : assetIcons[entry.mediaKind]
  const origin = entry.projectTitle || (entry.category === "audio" ? t(`assetsPage.kinds.${entry.audioKind}`)
    : entry.category === "skills" ? t("assetsPage.kinds.skill") : t("mentions.library"))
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

function AssetPreview({ entry, onClose, onUse, onDelete }: {
  entry: Entry
  onClose: () => void
  onUse: () => void
  onDelete: () => void
}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [downloading, setDownloading] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const path = deletePath(entry)
  const projectId = entry.projectId

  return (
    <>
      <Dialog open onOpenChange={open => { if (!open) onClose() }} width={820}
        title={<span className="block truncate" title={entry.title}>{entry.title}</span>}
        closeLabel={t("common.close")}
        footer={
          <div className="flex w-full flex-wrap items-center justify-end gap-2">
            {path && (
              <div className="mr-auto">
                <Button size="sm" variant="ghost" icon={<Trash2 />} onClick={() => setConfirm(true)}>
                  {t("common.delete")}
                </Button>
              </div>
            )}
            {projectId && (
              <Button size="sm" variant="ghost" icon={<ArrowUpRight />}
                onClick={() => void navigate({ to: "/projects/$id", params: { id: projectId } })}>
                {t("assetsPage.openProject")}
              </Button>
            )}
            {entry.previewUrl && (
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
        ) : (
          <p className="text-sm text-muted-foreground">{entry.description || t(`mentions.fileType.${entry.mediaKind}`)}</p>
        )}
      </Dialog>
      {path && (
        <AlertDialog danger open={confirm} onOpenChange={setConfirm} title={t("assetsPage.deleteTitle")}
          description={t("assetsPage.deleteDescription", { name: entry.title })}
          confirmLabel={t("common.delete")} cancelLabel={t("common.cancel")}
          onConfirm={async () => {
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
