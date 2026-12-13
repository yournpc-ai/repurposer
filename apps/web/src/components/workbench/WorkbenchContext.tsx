"use client"

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"

import { useIsMobile } from "@/hooks/use-mobile"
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
      title?: string
      selectRegion?: boolean
      seekSeconds?: number
      seekNonce?: number
    }
  | {
      key: string
      kind: "version"
      versionId: string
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
      kind: "skill"
      skillVersionId: string
      title?: string
    }
  | {
      key: string
      kind: "markdown"
      id: string
      title: string
      content: string
      subtitle?: string
      awaitingApproval?: boolean
    }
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

export interface RegisteredMarkdownDocument {
  id: string
  title: string
  subtitle?: string
  content: string
  awaitingApproval?: boolean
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
  activateArtifact: (key: string) => void
  /** Selections exposed to viewers and the shared composer. */
  activeTab: WorkbenchTab
  selectedVersionId: string | null
  selectedOutputId: string | null
  selectedAssetId: string | null
  selectedSkillVersionId: string | null
  openWorkbench: (target?: WorkbenchOpenTarget) => void
  closeWorkbench: () => void
  toggleWorkbench: () => void
  setActiveTab: (tab: WorkbenchTab) => void
  setSelectedVersionId: (id: string | null) => void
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
  registerDocument?: (doc: RegisteredMarkdownDocument) => void
  /** Inject a mention (+ optional region selection) into the active composer. */
  registerTextHandler: (handler: ((text: string) => void) | null) => void
  citeText: (text: string) => boolean
  citeMention: (mention: ChatMention) => boolean
}

const WorkbenchContext = createContext<WorkbenchContextValue | null>(null)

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

  // Prefer the rendered 1080p MP4 matching the current head, or the latest delivered video.
  const playableOutputs = data.outputs.filter((o) =>
    hasPlayableVideoOutput(o.files),
  )
  const headOutput =
    (headVersionId
      ? playableOutputs.find((o) => o.composition_version_id === headVersionId)
      : null) ?? playableOutputs[0] ?? null

  if (headOutput) {
    return {
      key: `output:${headOutput.id}`,
      kind: "output",
      outputId: headOutput.id,
      title: headComp?.name ?? undefined,
    }
  }
  if (headVersionId) {
    return {
      key: `version:${headVersionId}`,
      kind: "version",
      versionId: headVersionId,
      title: headComp?.name ?? undefined,
    }
  }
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

function artifactToTab(artifact: WorkbenchArtifact | null): WorkbenchTab {
  if (!artifact) return "player"
  switch (artifact.kind) {
    case "output":
    case "version":
    case "markdown":
      return "player"
    case "asset":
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
          setOpenArtifacts(valid)
          const active =
            typeof pane.active === "string" && valid.some((a) => a.key === pane.active)
              ? pane.active
              : (valid[valid.length - 1]?.key ?? null)
          setActiveArtifactKey(active)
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
  const [selectedVersionId, setSelectedVersionIdState] = useState<string | null>(
    () =>
      initialData?.compositions[0]?.current_version_id ??
      initialData?.compositions[0]?.versions[0]?.version_id ??
      null,
  )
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
  const documentsRef = useRef<Map<string, RegisteredMarkdownDocument>>(new Map())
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
    documentsRef.current.set(doc.id, doc)
    setOpenArtifacts((prev) => {
      const idx = prev.findIndex(
        (a) => a.kind === "markdown" && a.id === doc.id,
      )
      if (idx < 0) return prev
      const current = prev[idx]
      if (current.kind !== "markdown") return prev
      if (
        current.title === doc.title &&
        current.subtitle === doc.subtitle &&
        current.content === doc.content &&
        current.awaitingApproval === doc.awaitingApproval
      ) {
        return prev
      }
      const next = [...prev]
      next[idx] = {
        ...current,
        title: doc.title,
        subtitle: doc.subtitle,
        content: doc.content,
        awaitingApproval: doc.awaitingApproval,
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
    const latestVersion =
      data.compositions[0]?.current_version_id ??
      data.compositions[0]?.versions[0]?.version_id ??
      null
    setSelectedVersionIdState((prev) => {
      if (
        prev &&
        data.compositions.some((c) =>
          c.versions.some((v) => v.version_id === prev),
        )
      ) {
        return prev
      }
      return latestVersion
    })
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

  const refresh = useCallback(async () => {
    try {
      const data = await fetchProjectWorkbench(projectId)
      setWorkbench(data)
      hydrateDefaults(data)
    } catch {
      // Best-effort refresh; keep previous projection visible
    } finally {
      setLoading(false)
    }
  }, [projectId, hydrateDefaults])

  useEffect(() => {
    if (initialData) {
      setWorkbench(initialData)
      hydrateDefaults(initialData)
      setLoading(false)
      return
    }
    setLoading(true)
    void refresh()
  }, [projectId, initialData, hydrateDefaults, refresh])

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
    setOpenArtifacts((prev) => {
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
        const comps = workbenchRef.current?.compositions ?? []
        const compIdOf = (versionId: string): string | null => {
          for (const comp of comps) {
            if (
              comp.current_version_id === versionId ||
              comp.versions.some((v) => v.version_id === versionId)
            ) {
              return comp.composition_id
            }
          }
          return null
        }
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
      setSelectedVersionIdState(null)
    } else if (artifact.kind === "version") {
      setSelectedVersionIdState(artifact.versionId)
    } else if (artifact.kind === "asset") {
      setSelectedAssetIdState(artifact.assetId)
    } else if (artifact.kind === "skill") {
      setSelectedSkillVersionIdState(artifact.skillVersionId)
    }
  }, [])

  const activateArtifact = useCallback((key: string) => {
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
          if (prev.length > 0) return prev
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
        const doc = documentsRef.current.get(target.documentId)
        if (doc) {
          openArtifact({
            key: `document:${doc.id}`,
            kind: "markdown",
            id: doc.id,
            title: doc.title,
            subtitle: doc.subtitle,
            content: doc.content,
            awaitingApproval: doc.awaitingApproval,
          })
          return
        }
        const existingKey = `document:${target.documentId}`
        setActiveArtifactKey(existingKey)
        setIsOpen(true)
      }
    },
    [openArtifact, resolveDefaultArtifactForTab, selectedSkillVersionId],
  )

  const closeWorkbench = useCallback(() => setIsOpen(false), [])

  const toggleWorkbench = useCallback(() => {
    setIsOpen((prev) => {
      const next = !prev
      if (next) {
        setOpenArtifacts((existing) => {
          if (existing.length > 0) return existing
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

  const setSelectedVersionId = useCallback(
    (id: string | null) => {
      setSelectedVersionIdState(id)
      if (!id) return
      // Replace the active version tab in-place when switching versions inside the player
      setOpenArtifacts((prev) => {
        const activeIdx = prev.findIndex((a) => a.key === activeArtifactKey)
        if (activeIdx >= 0 && prev[activeIdx].kind === "version") {
          const nextKey = `version:${id}`
          // Avoid duplicate tab keys
          const dupIdx = prev.findIndex((a) => a.key === nextKey)
          if (dupIdx >= 0) {
            setActiveArtifactKey(nextKey)
            return prev
          }
          const next = [...prev]
          next[activeIdx] = { key: nextKey, kind: "version", versionId: id }
          setActiveArtifactKey(nextKey)
          return next
        }
        return prev
      })
    },
    [activeArtifactKey],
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
    if (openArtifacts.length === 0) return null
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
  const effectiveVersionId =
    activeArtifact?.kind === "version"
      ? activeArtifact.versionId
      : selectedVersionId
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
      selectedVersionId: effectiveVersionId,
      selectedOutputId: effectiveOutputId,
      selectedAssetId: effectiveAssetId,
      selectedSkillVersionId: effectiveSkillVersionId,
      openWorkbench,
      closeWorkbench,
      toggleWorkbench,
      setActiveTab,
      setSelectedVersionId,
      setSelectedOutputId,
      setSelectedAssetId,
      setSelectedSkillVersionId,
      paneWidth,
      setPaneWidth,
      registerMentionHandler,
      registerTextHandler,
      registerSendHandler,
      sendChatMessage,
      registerDocument,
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
      effectiveVersionId,
      effectiveOutputId,
      effectiveAssetId,
      effectiveSkillVersionId,
      openWorkbench,
      closeWorkbench,
      toggleWorkbench,
      setActiveTab,
      setSelectedVersionId,
      setSelectedOutputId,
      setSelectedAssetId,
      setSelectedSkillVersionId,
      registerMentionHandler,
      registerTextHandler,
      registerSendHandler,
      sendChatMessage,
      registerDocument,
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
