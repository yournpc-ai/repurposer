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
      kind: "output"
      outputId: string
      followHead?: boolean
      title?: string
      selectRegion?: boolean
      seekSeconds?: number
      seekNonce?: number
    }
  | {
      key: string
      kind: "version"
      versionId: string
      pinned?: boolean
      title?: string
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

export type WorkbenchOpenTarget =
  | {
      tab: "player"
      versionId?: string
      outputId?: string
      preferOutput?: boolean
      title?: string
      startSeconds?: number
      endSeconds?: number
    }
  | { tab: "inspector"; assetId?: string; outputId?: string; title?: string }
  | { tab: "slots"; skillVersionId?: string; title?: string }
  | { tab: "sounds"; title?: string }
  | { tab: "document"; documentId: string; title?: string }

export interface RegisteredMarkdownDocument extends Pick<DirectorScriptBlock, "frames" | "review_scope"> {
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
  }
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
  /** Register the active Chat composer mention-injection handler. */
  registerMentionHandler: (handler: ((mention: ChatMention) => void) | null) => void
  /** Register a chat-message send handler (e.g. approving a director script from the side pane). */
  registerSendHandler?: (handler: ((message: string) => void) | null) => void
  /** Send a chat message from a side-pane action button. Returns true if delivered. */
  sendChatMessage?: (message: string) => boolean
  /** Register a markdown document block so inline #workbench:document/<id> links resolve cleanly. */
  documentIds?: ReadonlySet<string>
  documents?: ReadonlyMap<string, RegisteredMarkdownDocument>
  registerDocument?: (doc: RegisteredMarkdownDocument) => void
  retractDocuments?: (ids: string[]) => void
  /** Inject a mention (+ optional region selection) into the active composer. */
  registerTextHandler: (handler: ((text: string) => void) | null) => void
  citeText: (text: string) => boolean
  citeMention: (mention: ChatMention) => boolean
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
    return kind === "version" && Number.isFinite(startSeconds)
      ? { tab: "player", versionId: id, startSeconds }
      : null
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

function hasPlayableVideoOutput(
  files: Record<string, string | null | undefined> | undefined,
): boolean {
  if (!files) return false
  for (const key of ["video", "mp4", "stream", "url", "final"]) {
    const val = files[key]
    if (typeof val === "string" && val.trim()) return true
  }
  return Object.values(files).some(
    (v): v is string =>
      typeof v === "string" && /\.(mp4|webm|mov)(\?|$)/i.test(v),
  )
}

function pickPrimaryArtifact(data: WorkbenchData | null): WorkbenchArtifact | null {
  if (!data) return null
  const headComp = data.compositions[0]
  const headVersionId =
    headComp?.current_version_id ?? headComp?.versions[0]?.version_id ?? null

  // A previous delivery must never mask an updated, playable draft.
  const playableOutputs = data.outputs.filter((o) =>
    hasPlayableVideoOutput(o.files),
  )
  const headOutput =
    headVersionId
      ? playableOutputs.find((o) => o.composition_version_id === headVersionId)
      : playableOutputs[0]

  if (headOutput) {
    return {
      key: `output:${headOutput.id}`,
      kind: "output",
      outputId: headOutput.id,
      followHead: true,
      title: headComp?.name ?? undefined,
    }
  }
  const head = headComp?.versions.find((v) => v.version_id === headVersionId)
  if (headVersionId && head && head.duration_seconds > 0) {
    return {
      key: `version:${headVersionId}`,
      kind: "version",
      versionId: headVersionId,
      title: headComp?.name ?? undefined,
    }
  }
  if (data.documents?.length) return null
  const visualAsset = data.assets.find(
    (a) =>
      a.file_url &&
      (a.type === "image" || a.type === "video" || a.type === "web_page"),
  )
  if (visualAsset) {
    return {
      key: `asset:${visualAsset.id}`,
      kind: "asset",
      assetId: visualAsset.id,
      title: visualAsset.title ?? undefined,
    }
  }
  return null
}

function compositionForVersion(data: WorkbenchData | null, id: string) {
  return data?.compositions.find((comp) =>
    comp.current_version_id === id || comp.versions.some((v) => v.version_id === id),
  )
}

function followDraft(artifact: WorkbenchArtifact, data: WorkbenchData) {
  const id = artifact.kind === "version" && !artifact.pinned
    ? artifact.versionId
    : artifact.kind === "output" && artifact.followHead
      ? data.outputs.find((o) => o.id === artifact.outputId)?.composition_version_id
      : null
  if (!id) return artifact
  const comp = compositionForVersion(data, id)
  const head = comp?.current_version_id
  if (!head || id === head) return artifact
  return {
    key: `version:${head}`, kind: "version" as const, versionId: head,
    title: comp.name ?? undefined,
  }
}

function artifactToTab(artifact: WorkbenchArtifact | null): WorkbenchTab {
  if (!artifact) return "player"
  switch (artifact.kind) {
    case "output":
    case "version":
    case "markdown":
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
  onCiteMention?: (mention: ChatMention) => void
  children: ReactNode
}) {
  const { t } = useTranslation()
  const [workbench, setWorkbench] = useState<WorkbenchData | null>(initialData)
  const [loading, setLoading] = useState(initialData == null)
  const [isOpen, setIsOpen] = useState(defaultOpen)
  const [paneWidth, setPaneWidth] = useState(480)
  const [openArtifacts, setOpenArtifacts] = useState<WorkbenchArtifact[]>(() => {
    if (!defaultOpen) return []
    const primary = pickPrimaryArtifact(initialData)
    return primary ? [primary] : []
  })
  const [activeArtifactKey, setActiveArtifactKey] = useState<string | null>(() => {
    if (!defaultOpen) return null
    return pickPrimaryArtifact(initialData)?.key ?? null
  })
  const paneStorageKey = `repurposer.workbench:${projectId}`
  const [restored, setRestored] = useState(false)
  useEffect(() => {
    try {
      const value = sessionStorage.getItem(paneStorageKey)
      if (value) {
        const pane = JSON.parse(value)
        setIsOpen(pane.open === true)
        if (Array.isArray(pane.artifacts)) {
          const valid: WorkbenchArtifact[] = pane.artifacts.filter(
            (item: unknown): item is WorkbenchArtifact =>
              Boolean(
                item &&
                  typeof item === "object" &&
                  "kind" in item &&
                  (item as { kind?: unknown }).kind !== "storyboard",
              ),
          )
          // Older sessions could have one tab per script revision.
          const script = valid.find(a => a.kind === "markdown" && a.key === pane.active)
            ?? [...valid].reverse().find(a => a.kind === "markdown")
          setOpenArtifacts(valid.filter(a => a.kind !== "markdown" || a === script))
          const active =
            typeof pane.active === "string" && valid.some((a) => a.key === pane.active)
              ? pane.active
              : (valid[valid.length - 1]?.key ?? null)
          setActiveArtifactKey(pane.active === null ? null : active)
        } else {
          setActiveArtifactKey(pane.active ?? null)
        }
      }
    } catch { /* Storage may be unavailable. */ }
    setRestored(true)
  }, [paneStorageKey])
  useEffect(() => {
    if (!restored) return
    try {
      sessionStorage.setItem(paneStorageKey, JSON.stringify({ open: isOpen, artifacts: openArtifacts, active: activeArtifactKey }))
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

  const mentionHandlerRef = useRef<((mention: ChatMention) => void) | null>(null)
  const textRef = useRef<((text: string) => void) | null>(null)
  const sendHandlerRef = useRef<((message: string) => void) | null>(null)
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
    setOpenArtifacts(prev => prev.flatMap(item => item.key === tab.key ? replacement ?? [] : item))
    if (active) setActiveArtifactKey(replacement?.key ?? null)
  }, [activeArtifactKey, documents, openArtifacts])
  const registerTextHandler = useCallback(
    (handler: ((text: string) => void) | null) => {
      textRef.current = handler
    },
    [],
  )
  const registerSendHandler = useCallback(
    (handler: ((message: string) => void) | null) => {
      sendHandlerRef.current = handler
    },
    [],
  )
  const sendChatMessage = useCallback((message: string): boolean => {
    if (!sendHandlerRef.current) return false
    sendHandlerRef.current(message)
    if (mobileRef.current) setIsOpen(false)
    return true
  }, [])
  const registerDocument = useCallback((doc: RegisteredMarkdownDocument) => {
    // A delivery can register and open its link in the same event.
    const previous = documentsRef.current.get(doc.id)
    if (previous && previous.content === doc.content && previous.title === doc.title &&
        previous.subtitle === doc.subtitle && previous.frames === doc.frames &&
        previous.review_scope === doc.review_scope && previous.awaitingApproval === doc.awaitingApproval) return
    documentsRef.current = new Map(documentsRef.current).set(doc.id, doc)
    setLiveDocuments(documentsRef.current)
    setOpenArtifacts((prev) => {
      const idx = prev.findIndex(
        (a) => a.kind === "markdown" && a.id === doc.id,
      )
      if (idx < 0) return prev
      const current = prev[idx]
      if (current.kind !== "markdown") return prev
      const next = [...prev]
      next[idx] = {
        ...current,
        ...doc,
      }
      return next
    })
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

  const hydrateDefaults = useCallback((data: WorkbenchData) => {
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
      setWorkbench(data)
      hydrateDefaults(data)
    } catch {
      // Best-effort refresh; keep previous projection visible
    } finally {
      if (seq === request.current) setLoading(false)
    }
  }, [projectId, hydrateDefaults])

  useEffect(() => {
    if (initialData) {
      ++request.current
      setWorkbench(initialData)
      hydrateDefaults(initialData)
      setLoading(false)
      return
    }
    setLoading(true)
    void refresh()
  }, [projectId, initialData, hydrateDefaults, refresh])

  useEffect(() => {
    const sync = () => { if (document.visibilityState === "visible") void refresh() }
    window.addEventListener("focus", sync)
    return () => window.removeEventListener("focus", sync)
  }, [refresh])

  useEffect(() => {
    if (!restored || !workbench) return
    const updated = openArtifacts.map((item) => followDraft(item, workbench))
    if (updated.every((item, i) => item === openArtifacts[i])) return
    const active = updated[openArtifacts.findIndex((item) => item.key === activeArtifactKey)]
    if (active?.kind === "version") {
      setActiveArtifactKey(active.key)
    }
    setOpenArtifacts([...new Map(updated.map((item) => [item.key, item])).values()])
  }, [restored, workbench, openArtifacts, activeArtifactKey])

  // Poll every 3s ONLY while active_jobs.length > 0 (zero polling when idle).
  const hasActiveJobs = (workbench?.active_jobs.length ?? 0) > 0
  useEffect(() => {
    if (!hasActiveJobs) return
    const timer = window.setInterval(() => {
      void refresh()
    }, 3000)
    return () => window.clearInterval(timer)
  }, [hasActiveJobs, refresh])

  const openArtifact = useCallback((artifact: WorkbenchArtifact) => {
    setIsOpen(true)
    if (artifact.kind === "version") {
      // An explicit historical version (including a timed citation) stays put
      // across refreshes. Opening the current draft resumes following edits.
      const comp = compositionForVersion(workbenchRef.current, artifact.versionId)
      artifact = { ...artifact, pinned: artifact.pinned ?? (
        artifact.startSeconds != null || Boolean(comp && comp.current_version_id !== artifact.versionId)
      ) }
    } else if (artifact.kind === "output") {
      artifact = { ...artifact, followHead: artifact.followHead ?? false }
    }
    setOpenArtifacts((prev) => {
      if (artifact.kind === "markdown") {
        const index = prev.findIndex(item => item.kind === "markdown")
        if (index < 0) return [...prev, artifact]
        const next = [...prev]
        next[index] = artifact
        return next
      }
      const idx = prev.findIndex((item) => item.key === artifact.key)
      if (idx >= 0) {
        const existing = prev[idx]
        const merged = {
          ...existing,
          ...artifact,
          title: artifact.title ?? existing.title,
        } as WorkbenchArtifact
        const next = [...prev]
        next[idx] = merged
        return next
      }
      // Deduplicate version tabs belonging to the same composition: the player
      // already has an inline version selector, so opening v23 while v24 is open
      // should update that composition's tab in place rather than spawning two
      // identical-looking tabs.
      if (artifact.kind === "version") {
        const compIdOf = (id: string) => compositionForVersion(workbenchRef.current, id)?.composition_id
        const targetCompId = compIdOf(artifact.versionId)
        const sameCompIdx = prev.findIndex((item) => {
          if (item.kind !== "version") return false
          if (targetCompId) return compIdOf(item.versionId) === targetCompId
          return Boolean(artifact.title && item.title && artifact.title === item.title)
        })
        if (sameCompIdx >= 0) {
          const existing = prev[sameCompIdx]
          const next = [...prev]
          next[sameCompIdx] = {
            ...artifact,
            title: artifact.title ?? existing.title,
          }
          return next
        }
      }
      return [...prev, artifact]
    })
    setActiveArtifactKey(artifact.key)

    if (artifact.kind === "output") {
      setSelectedOutputIdState(artifact.outputId)
    } else if (artifact.kind === "asset") {
      setSelectedAssetIdState(artifact.assetId)
    } else if (artifact.kind === "skill") {
      setSelectedSkillVersionIdState(artifact.skillVersionId)
    }
  }, [])

  const activateArtifact = useCallback((key: string | null) => {
    setActiveArtifactKey(key)
    setIsOpen(true)
  }, [])

  const closeArtifact = useCallback((key: string) => {
    setOpenArtifacts((prev) => {
      const idx = prev.findIndex((item) => item.key === key)
      if (idx < 0) return prev
      const next = prev.filter((item) => item.key !== key)
      setActiveArtifactKey((curr) => {
        if (curr !== key) return curr
        if (next.length === 0) return null
        return (next[Math.min(idx, next.length - 1)] ?? next[0]).key
      })
      return next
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

  const openWorkbench = useCallback(
    (target?: WorkbenchOpenTarget) => {
      if (!target) {
        setIsOpen(true)
        setOpenArtifacts((prev) => {
          if (prev.length > 0 || workbenchRef.current?.documents?.length || documentsRef.current.size) return prev
          const primary = pickPrimaryArtifact(workbenchRef.current)
          if (primary) {
            setActiveArtifactKey(primary.key)
            return [primary]
          }
          return prev
        })
        return
      }
      if (target.tab === "player") {
        if (target.outputId) {
          openArtifact({
            key: `output:${target.outputId}`,
            kind: "output",
            outputId: target.outputId,
            title: target.title,
          })
          return
        }
        if (target.versionId) {
          if (target.preferOutput) {
            const matchingOutput = workbenchRef.current?.outputs.find(
              (o) =>
                o.composition_version_id === target.versionId &&
                hasPlayableVideoOutput(o.files),
            )
            if (matchingOutput) {
              openArtifact({
                key: `output:${matchingOutput.id}`,
                kind: "output",
                outputId: matchingOutput.id,
                title: target.title,
              })
              return
            }
          }
          openArtifact({
            key: `version:${target.versionId}`,
            kind: "version",
            versionId: target.versionId,
            title: target.title,
            startSeconds: target.startSeconds,
            endSeconds: target.endSeconds,
          })
          return
        }
        const primary = pickPrimaryArtifact(workbenchRef.current)
        if (primary) {
          openArtifact(primary)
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
          openArtifact({
            key: `output:${target.outputId}`,
            kind: "output",
            outputId: target.outputId,
            title: target.title,
            selectRegion: true,
          })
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
    [documents, openArtifact, resolveDefaultArtifactForTab, selectedSkillVersionId, t],
  )

  const closeWorkbench = useCallback(() => setIsOpen(false), [])

  const toggleWorkbench = useCallback(() => {
    setIsOpen((prev) => {
      const next = !prev
      if (next) {
        setOpenArtifacts((existing) => {
          if (existing.length > 0 || workbenchRef.current?.documents?.length || documentsRef.current.size) return existing
          const primary = pickPrimaryArtifact(workbenchRef.current)
          if (primary) {
            setActiveArtifactKey(primary.key)
            return [primary]
          }
          return existing
        })
      }
      return next
    })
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
      setOpenArtifacts((prev) => {
        const activeIdx = prev.findIndex((a) => a.key === activeArtifactKey)
        if (activeIdx >= 0 && prev[activeIdx].kind === "asset") {
          const nextKey = `asset:${id}`
          const dupIdx = prev.findIndex((a) => a.key === nextKey)
          if (dupIdx >= 0) {
            setActiveArtifactKey(nextKey)
            return prev
          }
          const next = [...prev]
          next[activeIdx] = { key: nextKey, kind: "asset", assetId: id }
          setActiveArtifactKey(nextKey)
          return next
        }
        return prev
      })
    },
    [activeArtifactKey],
  )

  const setSelectedSkillVersionId = useCallback((id: string | null) => {
    setSelectedSkillVersionIdState(id)
  }, [])

  const registerMentionHandler = useCallback(
    (handler: ((mention: ChatMention) => void) | null) => {
      mentionHandlerRef.current = handler
    },
    [],
  )

  const citeMention = useCallback((mention: ChatMention): boolean => {
    const handler = mentionHandlerRef.current ?? propCiteRef.current
    if (!handler) return false
    handler(mention)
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
    activeArtifact?.kind === "output"
      ? activeArtifact.outputId
      : selectedOutputId
  const effectiveAssetId =
    activeArtifact?.kind === "asset" ? activeArtifact.assetId : selectedAssetId
  const effectiveSkillVersionId =
    activeArtifact?.kind === "skill"
      ? activeArtifact.skillVersionId
      : selectedSkillVersionId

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
