"use client"

import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"

import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import type { DirectorScriptBlock } from "@/components/chat/domainTypes"
import { useIsMobile } from "@/hooks/use-mobile"
import { WorkbenchContext } from "./workbench-context-key"
import type { ChatMention } from "@/lib/mentions"
import {
  fetchProjectWorkbench,
  type WorkbenchData,
  type WorkbenchOutput,
} from "@/lib/workbench"

export type WorkbenchTab =
  | "player"
  | "inspector"
  | "slots"
  | "sounds"

export type AudioLibrarySection = "music" | "voices" | "sounds"

export type WorkbenchArtifact =
  | {
      key: string
      kind: "movie"
      compositionId?: string
      versionId?: string
      outputId?: string
      pinned?: boolean
      preferDraft?: boolean
      title?: string
      selectRegion?: boolean
      autoPlay?: boolean
      seekSeconds?: number
      seekNonce?: number
      startSeconds?: number
      endSeconds?: number
    }
  | {
      key: string
      kind: "asset"
      assetId: string
      title?: string
    }
  | {
      key: string
      kind: "frame"
      snapshotId: string
      title?: string
      width?: number | null
      height?: number | null
    }
  | {
      key: string
      kind: "skill"
      skillVersionId: string
      title?: string
    }
  | (RegisteredMarkdownDocument & { key: string; kind: "markdown" })
  | {
      key: "sounds"
      kind: "sounds"
      section?: AudioLibrarySection
      title?: string
    }
  | {
      key: string
      kind: "community"
      runId: string
      taskId?: string
      platform?: "youtube" | "x" | "web"
      needsLoginPlatform?: "youtube" | "x"
      title?: string
    }

export type MovieArtifact = Extract<WorkbenchArtifact, { kind: "movie" }>
type MovieTarget = Omit<MovieArtifact, "key" | "kind">

export type WorkbenchOpenTarget =
  | {
      tab: "player"
      versionId?: string
      outputId?: string
      preferOutput?: boolean
      selectRegion?: boolean
      autoPlay?: boolean
      title?: string
      startSeconds?: number
      endSeconds?: number
    }
  | { tab: "inspector"; assetId?: string; outputId?: string; title?: string }
  | { tab: "slots"; skillVersionId?: string; title?: string }
  | { tab: "sounds"; title?: string }
  | { tab: "document"; documentId: string; title?: string }

export interface RegisteredMarkdownDocument
  extends Pick<DirectorScriptBlock, "frames" | "review_scope" | "arc_beats"> {
  id: string
  title: string
  subtitle?: string
  content: string
  awaitingApproval?: boolean
}

export function scriptDocument(block: DirectorScriptBlock): RegisteredMarkdownDocument {
  return {
    id: block.id,
    title: block.title,
    subtitle: block.subtitle ?? undefined,
    content: block.content,
    awaitingApproval: block.awaiting_approval,
    frames: block.frames,
    review_scope: block.review_scope,
    arc_beats: block.arc_beats,
  }
}

export type WorkbenchLiveDomain =
  | "visual"
  | "motion"
  | "music"
  | "voice"
  | "subtitles"
  | "export"
  | "review"
  | "general"

export interface WorkbenchLiveActivity {
  active: boolean
  label: string
  domain: WorkbenchLiveDomain
}

export interface WorkbenchContextValue {
  projectId: string
  workbench: WorkbenchData | null
  loading: boolean
  refresh: () => Promise<void>
  isOpen: boolean
  /** Open artifact tabs currently pinned in the right-hand viewer. */
  openArtifacts: WorkbenchArtifact[]
  activeArtifactKey: string | null
  activeArtifact: WorkbenchArtifact | null
  openArtifact: (artifact: WorkbenchArtifact) => void
  closeArtifact: (key: string) => void
  activateArtifact: (key: string | null) => void
  /** Selections exposed to viewers and the shared composer. */
  activeTab: WorkbenchTab
  selectedOutputId: string | null
  selectedAssetId: string | null
  selectedSkillVersionId: string | null
  openWorkbench: (target?: WorkbenchOpenTarget) => void
  closeWorkbench: () => void
  toggleWorkbench: () => void
  setActiveTab: (tab: WorkbenchTab) => void
  setSelectedOutputId: (id: string | null) => void
  setSelectedAssetId: (id: string | null) => void
  setSelectedSkillVersionId: (id: string | null) => void
  /** Registered desktop pane width (px) so outer header tabs align flush over the pane. */
  paneWidth: number
  setPaneWidth: (width: number) => void
  /** True when the Movie timeline drawer is expanded and pushes the desktop pane wider. */
  paneExpanded: boolean
  setPaneExpanded: (expanded: boolean) => void
  /** Real-time active AI editing status pushed from the active Chat turn or background jobs. */
  liveActivity?: WorkbenchLiveActivity | null
  setLiveActivity?: (activity: WorkbenchLiveActivity | null) => void
  /** Live composer draft snapshot for bidirectional Director Pins (① ② ③) on the Workbench. */
  composerDraft?: { text: string; mentions: ChatMention[] }
  setComposerDraft?: (text: string, mentions: ChatMention[]) => void
  registerRemoveMentionHandler?: (handler: ((index: number) => void) | null) => void
  removeComposerMention?: (index: number) => boolean
  registerSubmitComposerHandler?: (handler: (() => boolean) | null) => void
  submitComposer?: () => boolean
  /** Register an atomic handler that composes a new mention+note with any existing Composer draft and sends them together. */
  registerCiteAndSendHandler?: (handler: ((mention: ChatMention, note?: string) => boolean) | null) => void
  /** Append a mention+note to any queued Composer pins and send the entire composed batch in one turn. */
  citeAndSendMention?: (mention: ChatMention, note?: string) => boolean
  /** Register the active Chat composer mention-injection handler. */
  registerMentionHandler: (handler: ((mention: ChatMention, note?: string) => void) | null) => void
  /** Register a chat-message send handler (e.g. approving a director script or sending an inline annotation). */
  registerSendHandler?: (handler: ((message: string, mentions?: ChatMention[]) => void) | null) => void
  /** Send a chat message from a side-pane action button. Returns true if delivered. */
  sendChatMessage?: (message: string, mentions?: ChatMention[]) => boolean
  /** Register a markdown document block so inline #workbench:document/<id> links resolve cleanly. */
  documentIds?: ReadonlySet<string>
  documents?: ReadonlyMap<string, RegisteredMarkdownDocument>
  registerDocument?: (doc: RegisteredMarkdownDocument) => void
  retractDocuments?: (ids: string[]) => void
  /** Inject a mention (+ optional region selection and trailing note) into the active composer. */
  registerTextHandler: (handler: ((text: string) => void) | null) => void
  citeText: (text: string) => boolean
  citeMention: (mention: ChatMention, note?: string) => boolean
}

export function useOptionalWorkbench(): WorkbenchContextValue | null {
  return useContext(WorkbenchContext)
}

export function useWorkbench(): WorkbenchContextValue {
  const ctx = useContext(WorkbenchContext)
  if (!ctx) throw new Error("useWorkbench must be used inside WorkbenchProvider")
  return ctx
}

/** Parse internal Markdown artifact links (#workbench:version/<id>, etc.). */
export function parseWorkbenchHref(
  href: string | undefined | null,
): WorkbenchOpenTarget | null {
  if (!href) return null
  const trimmed = href.trim()
  if (/^#workbench:sounds$/i.test(trimmed)) {
    return { tab: "sounds" }
  }
  const match =
    /^#workbench:(version|output|asset|skill|storyboard|document|script)\/([^/?#\s]+)(?:\?t=(\d+(?:\.\d+)?))?$/i.exec(
      trimmed,
    )
  if (!match) return null
  const kind = match[1].toLowerCase()
  let id: string
  try {
    id = decodeURIComponent(match[2])
  } catch {
    return null
  }
  if (!id) return null
  if (match[3] !== undefined) {
    const startSeconds = Number(match[3])
    if (!Number.isFinite(startSeconds)) return null
    if (kind === "output") return { tab: "player", outputId: id, startSeconds }
    if (kind === "version") return { tab: "player", versionId: id, startSeconds }
    return null
  }
  switch (kind) {
    case "version":
      return { tab: "player", versionId: id }
    case "output":
      return { tab: "player", outputId: id }
    case "storyboard":
      return { tab: "player", versionId: id, preferOutput: true }
    case "asset":
      return { tab: "inspector", assetId: id }
    case "skill":
      return { tab: "slots", skillVersionId: id }
    case "document":
    case "script":
      return { tab: "document", documentId: id }
    default:
      return null
  }
}

function firstExternalSkillVersionId(
  data: WorkbenchData | null | undefined,
): string | null {
  for (const s of data?.skills ?? []) {
    if (s.reference.kind === "external" && s.reference.skill_version_id) {
      return s.reference.skill_version_id
    }
  }
  return null
}

function resolveOutputVideoUrl(output: WorkbenchOutput | undefined): string | null {
  if (output?.type !== "video" || !output.files) return null
  for (const key of ["video", "mp4", "stream", "url", "final"]) {
    const value = output.files[key]
    if (typeof value === "string" && value.trim()) return value
  }
  return Object.values(output.files).find(
    (v): v is string => typeof v === "string" && /\.(mp4|webm|mov)(\?|$)/i.test(v),
  ) ?? null
}

// The workbench lists exports newest first. Only a file from this exact cut can stand in for it.
function outputForVersion(data: WorkbenchData | null, versionId?: string) {
  if (!versionId) return undefined
  return data?.outputs.find(o => o.composition_version_id === versionId && resolveOutputVideoUrl(o))
}

export function resolveMovie(data: WorkbenchData | null, target: MovieTarget) {
  const explicit = target.outputId ? data?.outputs.find(o => o.id === target.outputId) : undefined
  const requestedVersion = explicit?.composition_version_id ?? target.versionId
  const knownId = explicit?.composition_id ?? target.compositionId
  const composition = data?.compositions.find(c => {
    if (knownId) return c.composition_id === knownId
    return requestedVersion && (c.current_version_id === requestedVersion ||
      c.versions.some(v => v.version_id === requestedVersion))
  })
  const head = composition?.current_version_id ?? composition?.versions[0]?.version_id
  const versionId = requestedVersion ?? (target.outputId ? undefined : head)
  const latestOutput = outputForVersion(data, versionId)
  const resolvedOutput = target.outputId ? explicit : latestOutput
  const compositionId = knownId ?? composition?.composition_id ?? resolvedOutput?.composition_id ?? undefined
  const resolvedVersion = composition?.versions.find(v => v.version_id === versionId)
  const videoUrl = resolveOutputVideoUrl(resolvedOutput)
  const effectiveMode: "mp4" | "live" = videoUrl && !target.preferDraft ? "mp4" : "live"
  const hasNewerDraft = Boolean(head && versionId && head !== versionId)
  return {
    composition, compositionId, head, versionId, resolvedVersion, resolvedOutput, latestOutput,
    videoUrl, hasNewerDraft, effectiveMode,
  }
}

function movieArtifact(data: WorkbenchData | null, target: MovieTarget): MovieArtifact {
  const { compositionId, head, versionId, resolvedOutput, latestOutput, hasNewerDraft } = resolveMovie(data, target)
  const outputId = target.outputId ?? resolvedOutput?.id
  const seekSeconds = target.seekSeconds ?? target.startSeconds
  // Keep pinning undecided until an early link can be checked against the first snapshot.
  const historical = head && versionId
    ? hasNewerDraft || Boolean(target.outputId && latestOutput && target.outputId !== latestOutput.id)
    : undefined
  return {
    ...target, kind: "movie", compositionId, versionId, outputId, seekSeconds,
    key: compositionId ? `movie:${compositionId}`
      : outputId ? `movie:output:${outputId}` : `movie:version:${versionId}`,
    pinned: seekSeconds != null || target.endSeconds != null ? true : target.pinned ?? historical,
  }
}

export function primaryMovies(data: WorkbenchData): MovieArtifact[] {
  const movies: MovieArtifact[] = []
  for (const comp of data.compositions) {
    const versionId = comp.current_version_id ?? comp.versions[0]?.version_id
    if (!versionId) continue
    const head = comp.versions.find(v => v.version_id === versionId)
    const movie = movieArtifact(data, { compositionId: comp.composition_id, versionId })
    if (movie.outputId || (head && head.duration_seconds > 0)) movies.push(movie)
  }
  for (const output of data.outputs) {
    if (output.composition_id || !resolveOutputVideoUrl(output)) continue
    const movie = movieArtifact(data, { outputId: output.id })
    if (!movie.compositionId) movies.push(movie)
  }
  return movies
}

function pickPrimaryArtifact(data: WorkbenchData | null): WorkbenchArtifact | null {
  if (!data) return null
  return primaryMovies(data)[0] ?? null
}

function followDraft(movie: MovieArtifact, data: WorkbenchData) {
  const { head, latestOutput } = resolveMovie(data, movie)
  if (!head || !movie.versionId) return movie
  if (movie.versionId !== head) {
    return movieArtifact(data, {
      compositionId: movie.compositionId, versionId: head, title: movie.title,
      preferDraft: movie.preferDraft, seekNonce: movie.seekNonce,
    })
  }
  return { ...movie, outputId: latestOutput?.id }
}

type Tabs = { items: WorkbenchArtifact[]; active: string | null }

function sameTab(a: WorkbenchArtifact, b: WorkbenchArtifact) {
  if (a.key === b.key || (a.kind === "markdown" && b.kind === "markdown")) return true
  if (a.kind === "community" && b.kind === "community" && a.runId === b.runId) return true
  return a.kind === "movie" && b.kind === "movie" && Boolean(
    (a.compositionId && a.compositionId === b.compositionId) ||
    (a.versionId && a.versionId === b.versionId) ||
    (a.outputId && a.outputId === b.outputId),
  )
}

// Rekey provisional links and collapse old sessions in tab order. The active cut wins.
function reconcileTabs(tabs: Tabs, data: WorkbenchData | null): Tabs {
  const items: WorkbenchArtifact[] = []
  let active: string | null = null
  for (const item of tabs.items) {
    let next = item
    if (item.kind === "movie") {
      next = movieArtifact(data, item)
      if (data && !next.pinned) next = followDraft(next, data)
    }
    const index = items.findIndex(other => sameTab(other, next))
    if (index < 0) items.push(next)
    else if (items[index].key !== active) items[index] = next
    if (item.key === tabs.active) active = next.key
  }
  return { items, active: tabs.active === null ? null : active ?? items.at(-1)?.key ?? null }
}

function restoreArtifact(value: unknown): WorkbenchArtifact | null {
  if (!value || typeof value !== "object" || !("key" in value) || typeof value.key !== "string") return null
  const item = value as Record<string, unknown>
  if (item.title != null && typeof item.title !== "string") return null
  if (item.kind === "output" || item.kind === "version" || item.kind === "movie") {
    const { followHead, ...fields } = item
    if (typeof item.outputId !== "string" && typeof item.versionId !== "string") return null
    for (const key of ["seekSeconds", "startSeconds", "endSeconds", "seekNonce"]) {
      if (!Number.isFinite(fields[key])) delete fields[key]
    }
    return {
      ...fields, key: value.key, kind: "movie",
      pinned: typeof item.pinned === "boolean" ? item.pinned : followHead === true ? false : undefined,
    }
  }
  return ["asset", "frame", "skill", "markdown", "sounds", "community"].includes(String(item.kind))
    ? value as WorkbenchArtifact : null
}

function artifactToTab(artifact: WorkbenchArtifact | null): WorkbenchTab {
  if (!artifact) return "player"
  switch (artifact.kind) {
    case "movie":
    case "markdown":
    case "community":
      return "player"
    case "asset":
    case "frame":
      return "inspector"
    case "skill":
      return "slots"
    case "sounds":
      return "sounds"
  }
}

export function WorkbenchProvider({
  projectId,
  initialData = null,
  defaultOpen = false,
  onCiteMention,
  children,
}: {
  projectId: string
  initialData?: WorkbenchData | null
  defaultOpen?: boolean
  onCiteMention?: (mention: ChatMention, note?: string) => void
  children: ReactNode
}) {
  const { t } = useTranslation()
  const [workbench, setWorkbench] = useState<WorkbenchData | null>(initialData)
  const [loading, setLoading] = useState(initialData == null)
  const [isOpen, setIsOpen] = useState(defaultOpen)
  const [paneWidth, setPaneWidth] = useState(480)
  const [paneExpanded, setPaneExpanded] = useState(false)
  const [liveActivityState, setLiveActivityState] = useState<WorkbenchLiveActivity | null>(null)
  const [composerDraft, setComposerDraftState] = useState<{ text: string; mentions: ChatMention[] }>({
    text: "",
    mentions: [],
  })
  const setComposerDraft = useCallback((text: string, mentions: ChatMention[]) => {
    setComposerDraftState((prev) =>
      prev.text === text &&
      prev.mentions.length === mentions.length &&
      prev.mentions.every(
        (m, i) =>
          m.type === mentions[i]?.type &&
          m.id === mentions[i]?.id &&
          m.label === mentions[i]?.label &&
          m.quote === mentions[i]?.quote,
      )
        ? prev
        : { text, mentions },
    )
  }, [])
  const removeMentionHandlerRef = useRef<((index: number) => void) | null>(null)
  const registerRemoveMentionHandler = useCallback(
    (handler: ((index: number) => void) | null) => {
      removeMentionHandlerRef.current = handler
    },
    [],
  )
  const removeComposerMention = useCallback((index: number): boolean => {
    const handler = removeMentionHandlerRef.current
    if (!handler) return false
    handler(index)
    return true
  }, [])
  const submitComposerHandlerRef = useRef<(() => boolean) | null>(null)
  const registerSubmitComposerHandler = useCallback(
    (handler: (() => boolean) | null) => {
      submitComposerHandlerRef.current = handler
    },
    [],
  )
  const submitComposer = useCallback((): boolean => {
    const handler = submitComposerHandlerRef.current
    if (!handler) return false
    return handler()
  }, [])
  const citeAndSendHandlerRef = useRef<((mention: ChatMention, note?: string) => boolean) | null>(null)
  const registerCiteAndSendHandler = useCallback(
    (handler: ((mention: ChatMention, note?: string) => boolean) | null) => {
      citeAndSendHandlerRef.current = handler
    },
    [],
  )
  const citeAndSendMention = useCallback((mention: ChatMention, note?: string): boolean => {
    if (citeAndSendHandlerRef.current) {
      const ok = citeAndSendHandlerRef.current(mention, note)
      if (ok && mobileRef.current) setIsOpen(false)
      return ok
    }
    if (!sendHandlerRef.current) return false
    const trimmed = note?.trim()
    sendHandlerRef.current(trimmed ? `@${mention.label} ${trimmed}` : `@${mention.label}`, [mention])
    if (mobileRef.current) setIsOpen(false)
    return true
  }, [])
  const setLiveActivity = useCallback((next: WorkbenchLiveActivity | null) => {
    setLiveActivityState((prev) => {
      if (!prev && !next) return prev
      if (
        prev &&
        next &&
        prev.active === next.active &&
        prev.label === next.label &&
        prev.domain === next.domain
      ) {
        return prev
      }
      return next
    })
  }, [])
  const [{ items: openArtifacts, active: activeArtifactKey }, setTabs] = useState<Tabs>(() => {
    const primary = defaultOpen ? pickPrimaryArtifact(initialData) : null
    return { items: primary ? [primary] : [], active: primary?.key ?? null }
  })
  const paneStorageKey = `repurposer.workbench:${projectId}`
  const [restored, setRestored] = useState(false)
  useEffect(() => {
    // Wait for project metadata so no pair of legacy tabs flashes before deduplication.
    if (loading || restored) return
    try {
      const value = sessionStorage.getItem(paneStorageKey)
      if (value) {
        const pane = JSON.parse(value)
        setIsOpen(open => (!defaultOpen && open) || pane.open === true)
        if (Array.isArray(pane.artifacts)) {
          const saved = (pane.artifacts as unknown[]).map(restoreArtifact).filter(item => item !== null)
          const active = typeof pane.active === "string" || pane.active === null
            ? pane.active : saved.at(-1)?.key ?? null
          setTabs(current => {
            // A route hash or chat link opened during hydration takes precedence.
            if (!defaultOpen && current.items.length) {
              return reconcileTabs({ items: [...current.items, ...saved], active: current.active }, workbench)
            }
            return reconcileTabs({ items: saved, active }, workbench)
          })
        }
      }
    } catch { /* Storage may be unavailable. */ }
    setRestored(true)
  }, [paneStorageKey, loading, restored, workbench, defaultOpen])
  useEffect(() => {
    if (!restored) return
    try {
      const persisted = openArtifacts.map((item) =>
        item.kind === "movie" && item.autoPlay ? { ...item, autoPlay: undefined } : item,
      )
      sessionStorage.setItem(paneStorageKey, JSON.stringify({ open: isOpen, artifacts: persisted, active: activeArtifactKey }))
    } catch { /* Storage is optional in a private browsing session. */ }
  }, [paneStorageKey, restored, isOpen, openArtifacts, activeArtifactKey])
  const [selectedOutputId, setSelectedOutputIdState] = useState<string | null>(
    () => initialData?.outputs[0]?.id ?? null,
  )
  const [selectedAssetId, setSelectedAssetIdState] = useState<string | null>(
    () => {
      const visual = initialData?.assets.find(
        (a) =>
          a.file_url &&
          (a.type === "image" || a.type === "video" || a.type === "web_page"),
      )
      return visual?.id ?? initialData?.assets[0]?.id ?? null
    },
  )
  const [selectedSkillVersionId, setSelectedSkillVersionIdState] = useState<
    string | null
  >(() => {
    const first = initialData?.skills.find(
      (s) => s.reference.kind === "external" && s.reference.skill_version_id,
    )
    return first && first.reference.kind === "external"
      ? first.reference.skill_version_id
      : null
  })

  const mobile = useIsMobile()
  const mobileRef = useRef(mobile)
  mobileRef.current = mobile

  const mentionHandlerRef = useRef<((mention: ChatMention, note?: string) => void) | null>(null)
  const textRef = useRef<((text: string) => void) | null>(null)
  const sendHandlerRef = useRef<((message: string, mentions?: ChatMention[]) => void) | null>(null)
  const documentsRef = useRef(new Map<string, RegisteredMarkdownDocument>())
  const [liveDocuments, setLiveDocuments] = useState(documentsRef.current)
  const documents = useMemo(() => {
    const docs = new Map<string, RegisteredMarkdownDocument>()
    for (const block of workbench?.documents ?? []) docs.set(block.id, scriptDocument(block))
    // Saved scripts arrive newest first. Live deliveries append in chat order.
    const pending = [...liveDocuments].filter(([id]) => !docs.has(id)).reverse()
    for (const [id, doc] of liveDocuments) {
      if (docs.has(id)) docs.set(id, doc)
    }
    return new Map([...pending, ...docs])
  }, [workbench?.documents, liveDocuments])
  const documentIds = useMemo(() => new Set(documents.keys()), [documents])
  const retractDocuments = useCallback((ids: string[]) => {
    if (!ids.length) return
    const removed = new Set(ids)
    // The live registry otherwise reintroduces withdrawn scripts on refresh.
    documentsRef.current = new Map([...documentsRef.current].filter(([id]) => !removed.has(id)))
    setLiveDocuments(documentsRef.current)
    setWorkbench(prev => prev && ({
      ...prev, documents: prev.documents?.filter(doc => !removed.has(doc.id)),
    }))
    const tab = openArtifacts.find(item => item.kind === "markdown" && removed.has(item.id))
    if (!tab) return
    const active = tab.key === activeArtifactKey
    const prior = active && [...documents.values()].find(doc => !removed.has(doc.id))
    const replacement: WorkbenchArtifact | null = prior
      ? { key: `document:${prior.id}`, kind: "markdown", ...prior }
      : null
    setTabs(prev => ({
      items: prev.items.flatMap(item => item.key === tab.key ? replacement ?? [] : item),
      active: prev.active === tab.key ? replacement?.key ?? null : prev.active,
    }))
  }, [activeArtifactKey, documents, openArtifacts])
  const registerTextHandler = useCallback(
    (handler: ((text: string) => void) | null) => {
      textRef.current = handler
    },
    [],
  )
  const registerSendHandler = useCallback(
    (handler: ((message: string, mentions?: ChatMention[]) => void) | null) => {
      sendHandlerRef.current = handler
    },
    [],
  )
  const sendChatMessage = useCallback((message: string, mentions?: ChatMention[]): boolean => {
    if (!sendHandlerRef.current) return false
    sendHandlerRef.current(message, mentions)
    if (mobileRef.current) setIsOpen(false)
    return true
  }, [])
  const registerDocument = useCallback((doc: RegisteredMarkdownDocument) => {
    // A delivery can register and open its link in the same event.
    const previous = documentsRef.current.get(doc.id)
    if (previous && previous.content === doc.content && previous.title === doc.title &&
        previous.subtitle === doc.subtitle && previous.frames === doc.frames &&
        previous.review_scope === doc.review_scope && previous.arc_beats === doc.arc_beats &&
        previous.awaitingApproval === doc.awaitingApproval) return
    documentsRef.current = new Map(documentsRef.current).set(doc.id, doc)
    setLiveDocuments(documentsRef.current)
    setTabs(prev => ({
      ...prev,
      items: prev.items.map(item => item.kind === "markdown" && item.id === doc.id ? { ...item, ...doc } : item),
    }))
  }, [])
  const citeText = useCallback((text: string) => {
    if (!textRef.current) return false
    textRef.current(text)
    if (mobileRef.current) setIsOpen(false)
    return true
  }, [])
  const propCiteRef = useRef(onCiteMention)
  propCiteRef.current = onCiteMention

  const workbenchRef = useRef<WorkbenchData | null>(workbench)
  workbenchRef.current = workbench

  const applyWorkbench = useCallback((data: WorkbenchData) => {
    workbenchRef.current = data
    setWorkbench(data)
    setTabs(prev => reconcileTabs(prev, data))
    setSelectedOutputIdState((prev) => {
      if (prev && data.outputs.some((o) => o.id === prev)) return prev
      return data.outputs[0]?.id ?? null
    })
    setSelectedAssetIdState((prev) => {
      if (prev && data.assets.some((a) => a.id === prev)) return prev
      const visual = data.assets.find(
        (a) =>
          a.file_url &&
          (a.type === "image" || a.type === "video" || a.type === "web_page"),
      )
      return visual?.id ?? data.assets[0]?.id ?? null
    })
    setSelectedSkillVersionIdState((prev) => {
      const versionIds = data.skills
        .map((s) =>
          s.reference.kind === "external" ? s.reference.skill_version_id : null,
        )
        .filter((id): id is string => Boolean(id))
      if (prev && versionIds.includes(prev)) return prev
      return versionIds[0] ?? null
    })
  }, [])

  const request = useRef(0)
  const refresh = useCallback(async () => {
    const seq = ++request.current
    try {
      const data = await fetchProjectWorkbench(projectId)
      if (seq !== request.current) return
      applyWorkbench(data)
    } catch {
      // Best-effort refresh; keep previous projection visible
    } finally {
      if (seq === request.current) setLoading(false)
    }
  }, [projectId, applyWorkbench])

  useEffect(() => {
    if (initialData) {
      ++request.current
      applyWorkbench(initialData)
      setLoading(false)
      return
    }
    setLoading(true)
    void refresh()
  }, [projectId, initialData, applyWorkbench, refresh])

  useEffect(() => {
    const sync = () => { if (document.visibilityState === "visible") void refresh() }
    window.addEventListener("focus", sync)
    return () => window.removeEventListener("focus", sync)
  }, [refresh])

  // Poll every 3s ONLY while active_jobs.length > 0 (zero polling when idle).
  const hasActiveJobs = (workbench?.active_jobs.length ?? 0) > 0
  useEffect(() => {
    if (!hasActiveJobs) return
    const timer = window.setInterval(() => {
      void refresh()
    }, 3000)
    return () => window.clearInterval(timer)
  }, [hasActiveJobs, refresh])

  const openArtifact = useCallback((target: WorkbenchArtifact | Omit<MovieArtifact, "key">) => {
    setIsOpen(true)
    const artifact = target.kind === "movie" ? movieArtifact(workbenchRef.current, target) : target
    setTabs(({ items }) => {
      const index = items.findIndex(item => sameTab(item, artifact))
      const existing = items[index]
      const next = [...items]
      // Replace the movie's entire playback request. An old seek, selection or draft
      // preference must not leak into a new request for the same composition.
      let updated = artifact
      if (artifact.kind === "movie") {
        const lastSeek = existing?.kind === "movie" ? existing.seekNonce : undefined
        updated = { ...artifact, title: artifact.title ?? existing?.title, seekNonce: (lastSeek ?? 0) + 1 }
      } else if (existing && artifact.kind !== "markdown") {
        updated = { ...existing, ...artifact, title: artifact.title ?? existing.title } as WorkbenchArtifact
      }
      if (index < 0) next.push(updated)
      else next[index] = updated
      return { items: next, active: artifact.key }
    })

    if (artifact.kind === "movie") {
      setSelectedOutputIdState(artifact.outputId ?? null)
    } else if (artifact.kind === "asset") {
      setSelectedAssetIdState(artifact.assetId)
    } else if (artifact.kind === "skill") {
      setSelectedSkillVersionIdState(artifact.skillVersionId)
    }
  }, [])

  const activateArtifact = useCallback((key: string | null) => {
    setTabs(prev => ({ ...prev, active: key }))
    setIsOpen(true)
  }, [])

  const closeArtifact = useCallback((key: string) => {
    setTabs(prev => {
      const index = prev.items.findIndex(item => item.key === key)
      if (index < 0) return prev
      const items = prev.items.filter(item => item.key !== key)
      const active = prev.active === key ? items[Math.min(index, items.length - 1)]?.key ?? null : prev.active
      return { items, active }
    })
  }, [])

  const resolveDefaultArtifactForTab = useCallback(
    (tab: WorkbenchTab): WorkbenchArtifact | null => {
      const data = workbenchRef.current
      if (tab === "sounds") {
        return { key: "sounds", kind: "sounds", section: "sounds" }
      }
      if (tab === "inspector") {
        const assetId =
          selectedAssetId ??
          data?.assets.find(
            (a) =>
              a.file_url &&
              (a.type === "image" || a.type === "video" || a.type === "web_page"),
          )?.id ??
          data?.assets[0]?.id ??
          null
        if (assetId) {
          return { key: `asset:${assetId}`, kind: "asset", assetId }
        }
        return null
      }
      if (tab === "slots") {
        const skillVersionId =
          selectedSkillVersionId ?? firstExternalSkillVersionId(data)
        if (skillVersionId) {
          return { key: `skill:${skillVersionId}`, kind: "skill", skillVersionId }
        }
        return { key: "skill:__empty__", kind: "skill", skillVersionId: "" }
      }
      return pickPrimaryArtifact(data)
    },
    [selectedAssetId, selectedSkillVersionId],
  )

  const openDefault = useCallback(() => {
    setTabs(prev => {
      const data = workbenchRef.current
      if (prev.items.length || data?.documents?.length || documentsRef.current.size) return prev
      const primary = pickPrimaryArtifact(data)
      return primary ? { items: [primary], active: primary.key } : prev
    })
  }, [])

  const openWorkbench = useCallback(
    (target?: WorkbenchOpenTarget) => {
      if (!target) {
        setIsOpen(true)
        openDefault()
        return
      }
      if (target.tab === "player") {
        const { versionId, outputId, title, startSeconds, endSeconds, selectRegion, autoPlay } = target
        if (outputId || versionId) {
          openArtifact({ kind: "movie", versionId, outputId, title, startSeconds, endSeconds, selectRegion, autoPlay })
          return
        }
        const primary = pickPrimaryArtifact(workbenchRef.current)
        if (primary) {
          openArtifact(autoPlay && primary.kind === "movie" ? { ...primary, autoPlay: true } : primary)
        } else {
          setIsOpen(true)
        }
        return
      }
      if (target.tab === "inspector") {
        if (target.assetId) {
          openArtifact({
            key: `asset:${target.assetId}`,
            kind: "asset",
            assetId: target.assetId,
            title: target.title,
          })
          return
        }
        if (target.outputId) {
          openArtifact({ kind: "movie", outputId: target.outputId, title: target.title, selectRegion: true })
          return
        }
        const fallback = resolveDefaultArtifactForTab("inspector")
        if (fallback) openArtifact(fallback)
        else setIsOpen(true)
        return
      }
      if (target.tab === "slots") {
        const skillVersionId =
          target.skillVersionId ??
          selectedSkillVersionId ??
          firstExternalSkillVersionId(workbenchRef.current) ??
          ""
        openArtifact({
          key: skillVersionId ? `skill:${skillVersionId}` : "skill:__empty__",
          kind: "skill",
          skillVersionId,
          title: target.title,
        })
        return
      }
      if (target.tab === "sounds") {
        openArtifact({
          key: "sounds",
          kind: "sounds",
          section: "sounds",
          title: target.title,
        })
        return
      }
      if (target.tab === "document") {
        const doc = documentsRef.current.get(target.documentId) ?? documents.get(target.documentId)
        if (doc) {
          openArtifact({
            key: `document:${doc.id}`,
            kind: "markdown",
            ...doc,
          })
          return
        }
        setIsOpen(false)
        toast.error(t("workbench.missingDocument"))
      }
    },
    [documents, openArtifact, openDefault, resolveDefaultArtifactForTab, selectedSkillVersionId, t],
  )

  const closeWorkbench = useCallback(() => {
    setPaneExpanded(false)
    setIsOpen(false)
  }, [])

  const toggleWorkbench = useCallback(() => {
    setIsOpen(prev => !prev)
  }, [])

  const setActiveTab = useCallback(
    (tab: WorkbenchTab) => {
      const target = resolveDefaultArtifactForTab(tab)
      if (target) openArtifact(target)
      else setIsOpen(true)
    },
    [openArtifact, resolveDefaultArtifactForTab],
  )

  const setSelectedOutputId = useCallback((id: string | null) => {
    setSelectedOutputIdState(id)
  }, [])

  const setSelectedAssetId = useCallback(
    (id: string | null) => {
      setSelectedAssetIdState(id)
      if (!id) return
      setTabs(prev => {
        const index = prev.items.findIndex(a => a.key === prev.active && a.kind === "asset")
        if (index < 0) return prev
        const key = `asset:${id}`
        if (prev.items.some(a => a.key === key)) return { ...prev, active: key }
        const items = [...prev.items]
        items[index] = { key, kind: "asset", assetId: id }
        return { items, active: key }
      })
    },
    [],
  )

  const setSelectedSkillVersionId = useCallback((id: string | null) => {
    setSelectedSkillVersionIdState(id)
  }, [])

  const registerMentionHandler = useCallback(
    (handler: ((mention: ChatMention, note?: string) => void) | null) => {
      mentionHandlerRef.current = handler
    },
    [],
  )

  const citeMention = useCallback((mention: ChatMention, note?: string): boolean => {
    const handler = mentionHandlerRef.current ?? propCiteRef.current
    if (!handler) return false
    if (note !== undefined) handler(mention, note)
    else handler(mention)
    if (mobileRef.current) setIsOpen(false)
    return true
  }, [])

  const activeArtifact = useMemo<WorkbenchArtifact | null>(() => {
    if (activeArtifactKey === null) return null
    return (
      openArtifacts.find((a) => a.key === activeArtifactKey) ??
      openArtifacts[openArtifacts.length - 1] ??
      null
    )
  }, [openArtifacts, activeArtifactKey])

  const activeTab = useMemo(
    () => artifactToTab(activeArtifact),
    [activeArtifact],
  )

  // Sync active artifact's ids back to convenience selectors
  const effectiveOutputId =
    activeArtifact?.kind === "movie"
      ? activeArtifact.outputId ?? outputForVersion(workbench, activeArtifact.versionId)?.id ?? null
      : selectedOutputId
  const effectiveAssetId =
    activeArtifact?.kind === "asset" ? activeArtifact.assetId : selectedAssetId
  const effectiveSkillVersionId =
    activeArtifact?.kind === "skill"
      ? activeArtifact.skillVersionId
      : selectedSkillVersionId

  const effectiveLiveActivity = useMemo<WorkbenchLiveActivity | null>(() => {
    if (liveActivityState?.active) return liveActivityState
    const job = workbench?.active_jobs?.[0]
    if (!job) return null
    const domain: WorkbenchLiveDomain =
      job.kind === "music"
        ? "music"
        : job.kind === "voice"
          ? "voice"
          : job.kind === "export"
            ? "export"
            : job.kind === "image"
              ? "visual"
              : "general"
    return {
      active: true,
      label: job.label_key ? t(job.label_key, { defaultValue: job.kind }) : job.kind,
      domain,
    }
  }, [liveActivityState, workbench?.active_jobs, t])

  const value = useMemo<WorkbenchContextValue>(
    () => ({
      projectId,
      workbench,
      loading,
      refresh,
      isOpen,
      openArtifacts,
      activeArtifactKey: activeArtifact?.key ?? null,
      activeArtifact,
      openArtifact,
      closeArtifact,
      activateArtifact,
      activeTab,
      selectedOutputId: effectiveOutputId,
      selectedAssetId: effectiveAssetId,
      selectedSkillVersionId: effectiveSkillVersionId,
      openWorkbench,
      closeWorkbench,
      toggleWorkbench,
      setActiveTab,
      setSelectedOutputId,
      setSelectedAssetId,
      setSelectedSkillVersionId,
      paneWidth,
      setPaneWidth,
      paneExpanded,
      setPaneExpanded,
      liveActivity: effectiveLiveActivity,
      setLiveActivity,
      composerDraft,
      setComposerDraft,
      registerRemoveMentionHandler,
      removeComposerMention,
      registerSubmitComposerHandler,
      submitComposer,
      registerCiteAndSendHandler,
      citeAndSendMention,
      registerMentionHandler,
      registerTextHandler,
      registerSendHandler,
      sendChatMessage,
      documentIds,
      documents,
      registerDocument,
      retractDocuments,
      citeText,
      citeMention,
    }),
    [
      projectId,
      workbench,
      loading,
      refresh,
      isOpen,
      paneWidth,
      paneExpanded,
      effectiveLiveActivity,
      setLiveActivity,
      composerDraft,
      setComposerDraft,
      registerRemoveMentionHandler,
      removeComposerMention,
      registerSubmitComposerHandler,
      submitComposer,
      registerCiteAndSendHandler,
      citeAndSendMention,
      openArtifacts,
      activeArtifact,
      openArtifact,
      closeArtifact,
      activateArtifact,
      activeTab,
      effectiveOutputId,
      effectiveAssetId,
      effectiveSkillVersionId,
      openWorkbench,
      closeWorkbench,
      toggleWorkbench,
      setActiveTab,
      setSelectedOutputId,
      setSelectedAssetId,
      setSelectedSkillVersionId,
      registerMentionHandler,
      registerTextHandler,
      registerSendHandler,
      sendChatMessage,
      documentIds,
      documents,
      registerDocument,
      retractDocuments,
      citeText,
      citeMention,
    ],
  )

  return (
    <WorkbenchContext.Provider value={value}>
      {children}
    </WorkbenchContext.Provider>
  )
}
