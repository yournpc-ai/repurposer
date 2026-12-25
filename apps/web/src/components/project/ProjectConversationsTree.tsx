"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useNavigate } from "@tanstack/react-router"
import {
  CircleHelp,
  EllipsisVertical,
  Folder,
  FolderOpen,
  History,
  Minimize2,
  Pencil,
  Plus,
  Trash2,
} from "@/components/ui/icons"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { ConversationActivityDots, ProjectFolderLabel } from "@/components/StudioSidebar"
import { DeleteProjectDialog } from "@/components/project/project-dialogs"
import { Button } from "@/components/ui/button-clean"
import { AlertDialog, Dialog } from "@/components/ui/dialog-clean"
import { DropdownMenu } from "@/components/ui/dropdown-menu-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import { Loading, Skeleton } from "@/components/ui/skeleton-clean"
import { TextField } from "@/components/ui/text-field-clean"
import { Tooltip } from "@/components/ui/tooltip-clean"
import { apiFetch } from "@/lib/api"
import { desktopBridge, isLocalSessionId } from "@/lib/desktop"
import {
  compactConversation,
  CONVERSATION_ACTIVITY_EVENT,
  CONVERSATIONS_CHANGED_EVENT,
  createProjectConversation,
  deleteConversation,
  getConversationActivitySnapshot,
  listProjectConversations,
  markConversationCompleted,
  markConversationSeen,
  notifyConversationsChanged,
  renameConversation,
  settleBackgroundBusyConversations,
  type ProjectConversationSummary,
} from "@/lib/workbench"
import { cn } from "@/lib/utils"

interface SidebarProject {
  id: string
  title: string
  status?: string | null
  language?: string | null
  created_at?: string | null
  updated_at?: string | null
}

export interface ProjectConversationsTreeProps {
  tree: ReturnType<typeof useSidebarProjects>
  projectId?: string
  activeConversationId?: string
  /** When the sidebar is folded into its 48px icon rail, show compact project folder icons. */
  collapsed?: boolean
  onNavigate?: () => void
}

function conversationState(
  conv: ProjectConversationSummary,
  activity: ReturnType<typeof getConversationActivitySnapshot>,
  active: boolean,
) {
  const fallback = `${conv.project_id}:__active__`
  if (conv.session_state === "working" || conv.has_active_job ||
      activity.busy.has(conv.id) || (active && activity.busy.has(fallback))) return "working"
  const pending = activity.pendingQuestion.get(conv.id) ??
    (active ? activity.pendingQuestion.get(fallback) : undefined) ??
    (conv.session_state === "awaiting_input" || conv.has_pending_question)
  if (pending) return "awaiting_input"
  if (conv.session_state === "awaiting_approval") return "awaiting_approval"
  return conv.session_state === "failed" ? "failed" : "idle"
}

const IDLE_PROJECT_LIMIT = 5
const RUNNING_REFRESH_MS = 15_000
const HANDOFF_CONFIRM_MS = 1_500

interface ConversationRow {
  proj: SidebarProject
  conv: ProjectConversationSummary
  active: boolean
  state: ReturnType<typeof conversationState>
}

function formatHoverTimestamp(
  iso: string | null | undefined,
  isZh: boolean,
): string {
  if (!iso) return ""
  const parsed = Date.parse(iso)
  if (Number.isNaN(parsed)) return ""
  const d = new Date(parsed)
  const now = new Date()
  const hh = String(d.getHours()).padStart(2, "0")
  const mm = String(d.getMinutes()).padStart(2, "0")
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  if (sameDay) return `${hh}:${mm}`
  if (d.getFullYear() === now.getFullYear()) {
    return isZh
      ? `${d.getMonth() + 1}月${d.getDate()}日 ${hh}:${mm}`
      : `${d.toLocaleString("en-US", { month: "short" })} ${d.getDate()}, ${hh}:${mm}`
  }
  return isZh
    ? `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`
    : `${d.toLocaleString("en-US", { month: "short" })} ${d.getDate()}, ${d.getFullYear()}`
}

function formatCompactAge(
  iso: string | null | undefined,
  nowMs: number,
  isZh: boolean,
): string {
  if (!iso) return ""
  const parsed = Date.parse(iso)
  if (Number.isNaN(parsed)) return ""
  const diffSec = Math.max(0, Math.floor((nowMs - parsed) / 1000))
  if (diffSec < 60) return isZh ? "刚刚" : "now"
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h`
  const diffDays = Math.floor(diffHr / 24)
  return `${diffDays}d`
}

export function useSidebarProjects(projectId: string | undefined, collapsed: boolean, enabled: boolean) {
  const [projects, setProjects] = useState<SidebarProject[]>([])
  const [projectsLoaded, setProjectsLoaded] = useState(false)
  const initialLoadedRef = useRef(false)
  const collapsedRef = useRef(collapsed)
  collapsedRef.current = collapsed
  const activeProjectIdRef = useRef(projectId)
  activeProjectIdRef.current = projectId
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() =>
    projectId ? new Set([projectId]) : new Set(),
  )
  const [conversationsByProject, setConversationsByProject] = useState<
    Record<string, ProjectConversationSummary[]>
  >({})
  const projectRequest = useRef(0)
  const conversationRequests = useRef(new Map<string, number>())
  const loadConversations = useCallback(async (pid: string, refresh = false) => {
    if (!enabled || (!refresh && conversationRequests.current.has(pid))) return
    const sequence = (conversationRequests.current.get(pid) ?? 0) + 1
    conversationRequests.current.set(pid, sequence)
    try {
      const [cloudList, localList] = await Promise.all([
        listProjectConversations(pid),
        desktopBridge()?.agents?.listSessions?.(pid).catch(() => []) ?? Promise.resolve([]),
      ])
      const localMapped: ProjectConversationSummary[] = (localList ?? []).map((s) => ({
        id: s.id,
        project_id: s.projectId,
        title: s.title,
        created_at: s.createdAt,
        updated_at: s.updatedAt,
        message_count: 1,
        has_active_job: s.running,
        session_state: s.running ? "working" : "idle",
        compacted: false,
        compacted_at: null,
      }))
      const list = [...localMapped, ...(Array.isArray(cloudList) ? cloudList : [])].sort((a, b) =>
        (b.updated_at ?? b.created_at).localeCompare(a.updated_at ?? a.created_at),
      )
      if (conversationRequests.current.get(pid) === sequence) {
        setConversationsByProject((prev) => ({ ...prev, [pid]: list }))
        settleBackgroundBusyConversations(pid, list)
      }
    } catch {
      if (conversationRequests.current.get(pid) === sequence) conversationRequests.current.delete(pid)
    }
  }, [enabled])

  // Load recent projects for the sidebar Projects list.
  const loadProjects = useCallback(async () => {
    if (!enabled) return
    const sequence = ++projectRequest.current
    try {
      const [res, localSessions] = await Promise.all([
        apiFetch(
          "/api/v1/projects?skip=0&limit=50&include_thumbnail=false",
          { toast: false },
        ),
        desktopBridge()?.agents?.listSessions?.().catch(() => []) ?? Promise.resolve([]),
      ])
      if (!res.ok) return
      const rows = (await res.json()) as {
        id?: string
        title?: string
        status?: string | null
        language?: string | null
        created_at?: string | null
        updated_at?: string | null
      }[]
      if (sequence !== projectRequest.current || !Array.isArray(rows)) return
      const parsed: SidebarProject[] = rows
        .filter((r): r is { id: string } & typeof r => Boolean(r?.id))
        .map((r) => ({
          id: r.id,
          title: r.title || "",
          status: r.status ?? null,
          language: r.language ?? null,
          created_at: r.created_at ?? null,
          updated_at: r.updated_at ?? null,
        }))

      const localLatestByProject = new Map<string, { title: string; updatedAt: string; createdAt: string }>()
      for (const s of localSessions ?? []) {
        const prev = localLatestByProject.get(s.projectId)
        if (!prev || s.updatedAt > prev.updatedAt) {
          localLatestByProject.set(s.projectId, {
            title: s.title,
            updatedAt: s.updatedAt,
            createdAt: s.createdAt,
          })
        }
      }
      if (localLatestByProject.size === 0) {
        if (!initialLoadedRef.current && !collapsedRef.current && parsed.length > 0) {
          const initialIds = parsed.slice(0, IDLE_PROJECT_LIMIT).map((p) => p.id)
          const activePid = activeProjectIdRef.current
          if (activePid && !initialIds.includes(activePid)) initialIds.push(activePid)
          await Promise.all(initialIds.map((pid) => loadConversations(pid)))
        }
        if (sequence === projectRequest.current) setProjects(parsed)
        return
      }

      const merged = parsed.map((p) => {
        const local = localLatestByProject.get(p.id)
        if (!local) return p
        const cloudTs = p.updated_at ?? p.created_at ?? ""
        return local.updatedAt > cloudTs ? { ...p, updated_at: local.updatedAt } : p
      })
      const existingIds = new Set(merged.map((p) => p.id))
      for (const [pid, local] of localLatestByProject.entries()) {
        if (!existingIds.has(pid)) {
          merged.push({
            id: pid,
            title: local.title,
            created_at: local.createdAt,
            updated_at: local.updatedAt,
          })
        }
      }
      merged.sort((a, b) => {
        const ta = Date.parse(a.updated_at ?? a.created_at ?? "") || 0
        const tb = Date.parse(b.updated_at ?? b.created_at ?? "") || 0
        return tb - ta
      })
      if (!initialLoadedRef.current && !collapsedRef.current && merged.length > 0) {
        const initialIds = merged.slice(0, IDLE_PROJECT_LIMIT).map((p) => p.id)
        const activePid = activeProjectIdRef.current
        if (activePid && !initialIds.includes(activePid)) initialIds.push(activePid)
        await Promise.all(initialIds.map((pid) => loadConversations(pid)))
      }
      if (sequence === projectRequest.current) setProjects(merged)
    } catch {
      // Keep existing project list on transient fetch error
    } finally {
      if (sequence === projectRequest.current) {
        initialLoadedRef.current = true
        setProjectsLoaded(true)
      }
    }
  }, [enabled, loadConversations])

  useEffect(() => {
    void loadProjects()
  }, [loadProjects])

  useEffect(() => {
    const onFocus = () => {
      void loadProjects()
    }
    window.addEventListener("focus", onFocus)
    return () => window.removeEventListener("focus", onFocus)
  }, [loadProjects])

  const firstProjectId = projects[0]?.id
  useEffect(() => {
    if (!projectId && firstProjectId) setExpandedIds(prev => prev.size ? prev : new Set([firstProjectId]))
  }, [firstProjectId, projectId])

  // Always keep the active project expanded.
  useEffect(() => {
    if (!projectId) return
    setExpandedIds((prev) => {
      if (prev.has(projectId)) return prev
      const next = new Set(prev)
      next.add(projectId)
      return next
    })
  }, [projectId])

  useEffect(() => {
    if (collapsed) return
    for (const pid of expandedIds) void loadConversations(pid)
  }, [expandedIds, collapsed, loadConversations])

  useEffect(() => {
    const onChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ projectId?: string }>).detail
      void loadProjects()
      if (detail?.projectId) {
        void loadConversations(detail.projectId, true)
      }
    }
    window.addEventListener(CONVERSATIONS_CHANGED_EVENT, onChanged)
    return () =>
      window.removeEventListener(CONVERSATIONS_CHANGED_EVENT, onChanged)
  }, [loadConversations, loadProjects])

  return {
    projects, setProjects, expandedIds, setExpandedIds,
    conversationsByProject, setConversationsByProject, loadConversations,
    loadingProjects: enabled && !projectsLoaded,
  }
}

export function ProjectConversationsTree({
  projectId,
  activeConversationId,
  collapsed = false,
  onNavigate,
  tree,
}: ProjectConversationsTreeProps) {
  const { t, i18n } = useTranslation()
  const isZh = Boolean(i18n?.language?.startsWith("zh"))
  const navigate = useNavigate()
  const {
    projects, setProjects, expandedIds, setExpandedIds,
    conversationsByProject, setConversationsByProject, loadConversations,
    loadingProjects,
  } = tree
  const [creatingForProject, setCreatingForProject] = useState<string | null>(
    null,
  )
  const [renamingConv, setRenamingConv] =
    useState<ProjectConversationSummary | null>(null)
  const [renamingProject, setRenamingProject] =
    useState<SidebarProject | null>(null)
  const [deletingProject, setDeletingProject] =
    useState<SidebarProject | null>(null)
  const [deletingConv, setDeletingConv] =
    useState<ProjectConversationSummary | null>(null)
  const [showAllIdle, setShowAllIdle] = useState(false)
  const [renameDraft, setRenameDraft] = useState("")
  const [renameBusy, setRenameBusy] = useState(false)
  const [nowMs, setNowMs] = useState<number | null>(null)
  const [activityState, setActivityState] = useState(() =>
    getConversationActivitySnapshot(),
  )

  useEffect(() => {
    const sync = () => setActivityState(getConversationActivitySnapshot())
    sync()
    window.addEventListener(CONVERSATION_ACTIVITY_EVENT, sync)
    return () => window.removeEventListener(CONVERSATION_ACTIVITY_EVENT, sync)
  }, [projectId])

  useEffect(() => {
    setNowMs(Date.now())
    const timer = window.setInterval(() => setNowMs(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  const currentItems = projectId ? conversationsByProject[projectId] : undefined
  const currentId = activeConversationId ?? currentItems?.[0]?.id
  const current = currentItems?.find(item => item.id === currentId)
  const currentUpdate = current?.updated_at ?? current?.created_at
  useEffect(() => {
    if (projectId && currentId && currentUpdate) {
      markConversationSeen(projectId, currentId, currentUpdate)
    }
  }, [projectId, currentId, currentUpdate])

  // Keep projects in true server-returned recency order (last chat timestamp desc).
  // Never hoist a clicked/active project to index 0; only append if deep-linked
  // outside the fetched top-N window.
  const orderedProjects = useMemo<SidebarProject[]>(() => {
    const list: SidebarProject[] = []
    const seen = new Set<string>()
    for (const p of projects) {
      if (seen.has(p.id)) continue
      seen.add(p.id)
      list.push(p.title ? p : { ...p, title: t("common.untitled") })
    }
    if (projectId && !seen.has(projectId)) {
      const latestConv = conversationsByProject[projectId]?.[0]
      const entry: SidebarProject = {
        id: projectId,
        title: latestConv?.title || t("nav.myProjects"),
        created_at: latestConv?.created_at,
        updated_at: latestConv?.updated_at ?? latestConv?.created_at,
      }
      if (latestConv && isLocalSessionId(latestConv.id)) {
        list.unshift(entry)
      } else {
        list.push(entry)
      }
    }
    return list
  }, [projects, projectId, conversationsByProject, t])

  // Running conversations can belong to an unopened folder, even beyond the first five.
  // The recent-project request is bounded, and loadConversations deduplicates by project.
  useEffect(() => {
    if (collapsed) return
    for (const { id } of projects) void loadConversations(id)
  }, [projects, collapsed, loadConversations])

  // While a recently switched-away chat is waiting for its opening POST to commit
  // `in_flight` on the server, poll quickly until the server confirms `working` or
  // the short handoff grace window expires.
  useEffect(() => {
    if (collapsed) return
    const handoffProjectIds = orderedProjects
      .filter(({ id }) => {
        const keys = activityState.busyByProject.get(id)
        if (!keys) return false
        for (const key of keys) {
          if (activityState.backgroundBusy.has(key)) return true
        }
        return false
      })
      .map(({ id }) => id)
    if (!handoffProjectIds.length) return
    const timer = window.setInterval(() => {
      if (document.hidden) return
      for (const id of handoffProjectIds) void loadConversations(id, true)
    }, HANDOFF_CONFIRM_MS)
    return () => window.clearInterval(timer)
  }, [collapsed, orderedProjects, activityState.busyByProject, activityState.backgroundBusy, loadConversations])

  // Once a conversation leaves the open thread it no longer has a live subscription.
  // Recheck only projects with a running server snapshot until they settle.
  useEffect(() => {
    if (collapsed) return
    const pending = orderedProjects.filter(({ id }) => conversationsByProject[id]?.some(
      (conv) => (conv.session_state === "working" || conv.has_active_job) && !activityState.busy.has(conv.id),
    ))
    if (!pending.length) return
    const timer = window.setInterval(() => {
      if (document.hidden) return
      for (const id of pending.map((p) => p.id)) void loadConversations(id, true)
    }, RUNNING_REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [collapsed, orderedProjects, conversationsByProject, activityState.busy, loadConversations])

  const prevRunningRef = useRef<Map<string, string>>(new Map())

  // Mark any background conversation that just transitioned from Running -> Idle as unread
  // so its blue dot lights up even if the user never visited it before (e.g. automations / home launch).
  useEffect(() => {
    const nextRunning = new Map<string, string>()
    for (const proj of orderedProjects) {
      const conversations = conversationsByProject[proj.id] ?? []
      for (const conv of conversations) {
        const active = proj.id === projectId && conv.id === currentId
        if (conversationState(conv, activityState, active) === "working") {
          nextRunning.set(conv.id, proj.id)
        }
      }
    }
    const prev = prevRunningRef.current
    if (prev.size > 0) {
      const activeId = projectId ? currentId : undefined
      for (const [cid, pid] of prev.entries()) {
        if (nextRunning.has(cid)) continue
        if (cid === activeId) continue
        const settled = conversationsByProject[pid]?.find((c) => c.id === cid)
        if (settled && settled.session_state !== "failed") {
          markConversationCompleted(pid, cid)
        }
      }
    }
    prevRunningRef.current = nextRunning
  }, [orderedProjects, conversationsByProject, activityState, projectId, currentId])

  const toggleProject = (pid: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (next.has(pid)) next.delete(pid)
      else next.add(pid)
      return next
    })
  }

  const handleNewChat = async (pid: string) => {
    if (creatingForProject) return
    setCreatingForProject(pid)
    try {
      const created = await createProjectConversation(pid)
      setConversationsByProject((prev) => {
        const current = prev[pid] ?? []
        return {
          ...prev,
          [pid]: [created, ...current.filter((c) => c.id !== created.id)],
        }
      })
      setExpandedIds((prev) => new Set(prev).add(pid))
      onNavigate?.()
      await navigate({
        to: "/projects/$id",
        params: { id: pid },
        search: { c: created.id },
      })
    } catch {
      // apiFetch displays toast
    } finally {
      setCreatingForProject(null)
    }
  }

  const handleSelect = (pid: string, conv: ProjectConversationSummary) => {
    const conversationId = conv.id
    markConversationSeen(pid, conversationId, conv.updated_at ?? conv.created_at)
    onNavigate?.()
    void navigate({
      to: "/projects/$id",
      params: { id: pid },
      search: { c: conversationId },
    })
  }

  const openRenameConv = (conv: ProjectConversationSummary) => {
    setRenamingProject(null)
    setRenamingConv(conv)
    setRenameDraft(conv.title)
  }

  const openRenameProject = (proj: SidebarProject) => {
    setRenamingConv(null)
    setRenamingProject(proj)
    setRenameDraft(proj.title)
  }

  const handleRenameSubmit = async () => {
    if (renameBusy) return
    const trimmed = renameDraft.trim()
    if (!trimmed) return
    setRenameBusy(true)
    try {
      if (renamingConv) {
        const updated = await renameConversation(renamingConv.id, trimmed)
        setConversationsByProject((prev) => ({
          ...prev,
          [updated.project_id]: (prev[updated.project_id] ?? []).map((c) =>
            c.id === updated.id ? updated : c,
          ),
        }))
        setRenamingConv(null)
      } else if (renamingProject) {
        const res = await apiFetch(`/api/v1/projects/${renamingProject.id}`, {
          method: "PUT",
          body: { title: trimmed },
        })
        if (res.ok) {
          setProjects((prev) =>
            prev.map((p) =>
              p.id === renamingProject.id ? { ...p, title: trimmed } : p,
            ),
          )
          notifyConversationsChanged()
          setRenamingProject(null)
        }
      }
    } catch {
      // apiFetch displays toast
    } finally {
      setRenameBusy(false)
    }
  }

  const handleCompact = async (conv: ProjectConversationSummary) => {
    try {
      const res = await compactConversation(conv.id, conv.project_id)
      setConversationsByProject((prev) => ({
        ...prev,
        [conv.project_id]: (prev[conv.project_id] ?? []).map((c) =>
          c.id === conv.id
            ? { ...c, compacted: true, compacted_at: res.compacted_at }
            : c,
        ),
      }))
      toast.success(
        t("conversations.compactSuccess", { count: res.message_count }),
      )
    } catch {
      // apiFetch displays toast
    }
  }

  const renderProjectHoverCard = (proj: SidebarProject) => {
    const convs = conversationsByProject[proj.id]
    const latestConv = convs?.[0]
    const latestIso =
      latestConv?.updated_at ??
      latestConv?.created_at ??
      proj.updated_at ??
      proj.created_at
    const formattedTime = formatHoverTimestamp(latestIso, isZh)
    const states = convs?.map((conv) =>
      conversationState(conv, activityState, proj.id === projectId && conv.id === currentId),
    )
    const hasBusy = states?.includes("working")
    const hasPending = states?.includes("awaiting_input")

    return (
      <span className="flex flex-col gap-1.5 text-left">
        <span className="text-[13px] leading-[1.35] font-medium text-foreground">
          {proj.title}
        </span>
        <span className="flex flex-col gap-1 text-[11.5px] leading-4 text-muted-foreground">
          {convs ? (
            <span className="flex items-center gap-1.5">
              <Folder className="size-3.5 shrink-0 opacity-75" aria-hidden="true" />
              <span className="truncate">
                {convs.length > 0
                  ? t("conversations.chatsCount", { count: convs.length })
                  : t("conversations.empty")}
                {latestConv?.title
                  ? ` · ${t("conversations.latestChat", { title: latestConv.title })}`
                  : ""}
              </span>
            </span>
          ) : (
            <span className="flex items-center gap-1.5">
              <Folder className="size-3.5 shrink-0 opacity-75" aria-hidden="true" />
              <span>{t("conversations.sectionTitle")}</span>
            </span>
          )}
          {(formattedTime || hasBusy || hasPending) && (
            <span className="flex items-center gap-1.5 tabular-nums">
              <History className="size-3.5 shrink-0 opacity-75" aria-hidden="true" />
              <span className="truncate">
                {[
                  formattedTime
                    ? t("conversations.updatedAt", { time: formattedTime })
                    : null,
                  hasBusy
                    ? t("conversations.activeJob")
                    : hasPending
                      ? t("conversations.awaitingInput")
                      : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </span>
          )}
        </span>
      </span>
    )
  }

  const renderConversationHoverCard = (
    proj: SidebarProject,
    conv: ProjectConversationSummary,
    statusLabel: string,
  ) => {
    const formattedTime = formatHoverTimestamp(
      conv.updated_at ?? conv.created_at,
      isZh,
    )
    return (
      <span className="flex flex-col gap-1.5 text-left">
        <span className="text-[13px] leading-[1.35] font-medium text-foreground">
          {conv.title || t("conversations.defaultTitle")}
        </span>
        <span className="flex flex-col gap-1 text-[11.5px] leading-4 text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <Folder className="size-3.5 shrink-0 opacity-75" aria-hidden="true" />
            <span className="truncate">{proj.title}</span>
          </span>
          {(formattedTime || conv.message_count > 0) && (
            <span className="flex items-center gap-1.5 tabular-nums">
              <History className="size-3.5 shrink-0 opacity-75" aria-hidden="true" />
              <span className="truncate">
                {[
                  formattedTime
                    ? t("conversations.updatedAt", { time: formattedTime })
                    : null,
                  conv.message_count > 0
                    ? t("conversations.messagesCount", {
                        count: conv.message_count,
                      })
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </span>
          )}
          {statusLabel && <span className="text-foreground/85">{statusLabel}</span>}
        </span>
      </span>
    )
  }

  const statusLabels = {
    working: t("conversations.activeJob"),
    awaiting_approval: t("conversations.awaitingApproval"),
    awaiting_input: t("conversations.awaitingInput"),
    failed: t("conversations.failed"),
    idle: "",
  }

  if (orderedProjects.length === 0) {
    if (!loadingProjects) return null
    if (collapsed) {
      return (
        <Loading
          label={t("common.loading")}
          data-slot="sidebar-projects-skeleton"
          className="mt-1 flex min-h-0 flex-1 flex-col gap-1 overflow-hidden"
        >
          {[0, 1, 2, 3, 4].map((i) => (
            <span key={i} className="ui-as-side__item pointer-events-none">
              <Skeleton width={16} height={16} radius={4} />
            </span>
          ))}
        </Loading>
      )
    }
    return (
      <Loading
        label={t("common.loading")}
        data-slot="sidebar-projects-skeleton"
        className="mt-1 flex min-h-0 flex-1 flex-col gap-1 overflow-hidden"
      >
        <div className="px-2 pb-1 pt-2">
          <Skeleton width={40} height={8} />
        </div>
        {[136, 112, 152, 100, 126].map((w, i) => (
          <div key={i} className="flex h-8 shrink-0 items-center px-2">
            <Skeleton width={w} height={11} />
          </div>
        ))}
      </Loading>
    )
  }

  // Collapsed 48px icon rail: cap to IDLE_PROJECT_LIMIT folder icons (keeping the active project visible)
  if (collapsed) {
    const railProjects = orderedProjects.slice(0, IDLE_PROJECT_LIMIT)
    if (orderedProjects.length > IDLE_PROJECT_LIMIT) {
      const currentIndex = orderedProjects.findIndex((proj) => proj.id === projectId)
      if (currentIndex >= IDLE_PROJECT_LIMIT) {
        railProjects[IDLE_PROJECT_LIMIT - 1] = orderedProjects[currentIndex]
      }
    }
    return (
      <div
        data-slot="project-conversations-tree"
        className="mt-1 flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto no-scrollbar"
      >
        {railProjects.map((proj) => {
          const isCurrent = proj.id === projectId
          return (
            <Tooltip
              key={proj.id}
              content={renderProjectHoverCard(proj)}
              side="right"
              offset={10}
              delay={200}
              className="ui-sidebar-hover-card"
            >
              <button
                type="button"
                aria-label={proj.title}
                aria-current={isCurrent ? "page" : undefined}
                onPointerEnter={() => void loadConversations(proj.id)}
                onClick={() => {
                  onNavigate?.()
                  void navigate({
                    to: "/projects/$id",
                    params: { id: proj.id },
                  })
                }}
                className="ui-as-side__item"
              >
                {isCurrent ? (
                  <FolderOpen size={16} aria-hidden="true" />
                ) : (
                  <Folder size={16} aria-hidden="true" />
                )}
              </button>
            </Tooltip>
          )
        })}
      </div>
    )
  }

  const running: ConversationRow[] = []
  const idleProjects: { proj: SidebarProject; items: ConversationRow[] }[] = []
  const projectBusyKeys = projectId ? activityState.busyByProject.get(projectId) : undefined
  const hasUnlistedActiveBusy = Boolean(
    projectId
    && projectBusyKeys
    && Array.from(projectBusyKeys).some(
      (key) => key === `${projectId}:__active__` || !currentItems?.some((c) => c.id === key),
    ),
  )
  const pendingFirstChat = Boolean(projectId && hasUnlistedActiveBusy)
  for (const proj of orderedProjects) {
    if (pendingFirstChat && proj.id === projectId && !currentItems?.length) continue
    const conversations = conversationsByProject[proj.id] ?? []
    const items: ConversationRow[] = []
    for (const conv of conversations) {
      const active = proj.id === projectId && conv.id === currentId
      const state = conversationState(conv, activityState, active)
      const group = state === "working" ? running : items
      group.push({ proj, conv, active, state })
    }
    // Keep empty folders available for a first chat, without listing running-only projects twice.
    if (!conversations.length || items.length) idleProjects.push({ proj, items })
  }
  const hiddenCount = idleProjects.length - IDLE_PROJECT_LIMIT
  const visibleProjects = idleProjects.slice(0, showAllIdle ? undefined : IDLE_PROJECT_LIMIT)
  if (!showAllIdle && hiddenCount > 0) {
    const currentIndex = idleProjects.findIndex(({ proj }) => proj.id === projectId)
    if (currentIndex >= IDLE_PROJECT_LIMIT) visibleProjects[IDLE_PROJECT_LIMIT - 1] = idleProjects[currentIndex]
  }

  const renderConversation = (
    { proj, conv, active, state }: ConversationRow,
    { flat = false }: { flat?: boolean } = {},
  ) => {
    const statusLabel = statusLabels[state]
    const seen = activityState.seenUpdates.get(conv.id)
    const unread =
      !active &&
      (activityState.completed.has(conv.id) ||
        (seen != null && typeof conv.updated_at === "string" && Date.parse(conv.updated_at) > seen))
    const relTime =
      nowMs != null
        ? formatCompactAge(
            conv.updated_at ?? conv.created_at,
            nowMs,
            isZh,
          )
        : ""
    const displayTitle = conv.title || proj.title || t("conversations.defaultTitle")

    return (
      <div
        key={conv.id}
        data-conversation-id={conv.id}
        data-flat-project={flat ? proj.id : undefined}
        data-active={active || undefined}
        className={cn(
          "group relative flex h-8 shrink-0 items-center rounded-lg border transition-colors",
          active
            ? "border-foreground/15 bg-[var(--select)] text-foreground"
            : "border-transparent text-muted-foreground hover:bg-[var(--hover)] hover:text-foreground",
        )}
      >
        <Tooltip
          content={renderConversationHoverCard(
            proj,
            conv,
            statusLabel,
          )}
          side="right"
          offset={28}
          delay={380}
          className="ui-sidebar-hover-card"
        >
          <button
            type="button"
            onClick={() => handleSelect(proj.id, conv)}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex h-full min-w-0 flex-1 items-center justify-between gap-2 rounded-lg pr-2.5 text-left focus-visible:outline-2 focus-visible:outline-ring max-md:pr-10",
              flat || state === "working" ? "pl-2" : "pl-8",
            )}
          >
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-[13px] leading-5",
                active
                  ? "font-medium text-foreground"
                  : "font-normal",
              )}
            >
              {displayTitle}
            </span>
            <span className="flex shrink-0 items-center gap-1.5 text-[11px] tabular-nums text-muted-foreground/65 transition-opacity group-hover:opacity-0 group-focus-within:opacity-0 group-has-[[aria-expanded='true']]:opacity-0">
              {state === "working" ? (
                <ConversationActivityDots />
              ) : state === "awaiting_input" ? (
                <span
                  data-slot="awaiting-input-indicator"
                  aria-label={statusLabel}
                  className="relative inline-flex size-5 items-center justify-center text-foreground/80"
                >
                  <CircleHelp
                    className="size-3.5"
                    aria-hidden="true"
                  />
                  <span
                    aria-hidden="true"
                    className="absolute right-0 top-0 size-1.5 rounded-full bg-foreground/80"
                  />
                </span>
              ) : unread ? (
                <span
                  data-slot="unread-indicator"
                  aria-label={t("conversations.unread")}
                  className="inline-flex size-4 items-center justify-center rounded-full bg-blue-500/18"
                >
                  <span className="size-1.5 rounded-full bg-blue-500" />
                </span>
              ) : (
                relTime
              )}
            </span>
          </button>
        </Tooltip>
        <div className="pointer-events-none absolute inset-y-0.5 right-0.5 flex items-center rounded-r-lg bg-gradient-to-l from-[var(--page)] via-[var(--page)]/90 to-transparent pl-5 pr-1 opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-has-[[aria-expanded='true']]:pointer-events-auto group-has-[[aria-expanded='true']]:opacity-100 max-md:pointer-events-auto max-md:opacity-100">
          <DropdownMenu
            align="start"
            trigger={({ triggerProps }) => (
              <IconButton
                {...triggerProps}
                size="sm"
                variant="ghost"
                className="rounded-full"
                icon={<EllipsisVertical className="size-3.5" />}
                label={t("conversations.moreActions")}
              />
            )}
            items={[
              ...(flat
                ? [
                    {
                      label: t("conversations.newChat"),
                      icon: <Plus className="size-3.5" />,
                      onSelect: () => {
                        void handleNewChat(proj.id)
                      },
                    },
                  ]
                : []),
              {
                label: t("conversations.rename"),
                icon: <Pencil className="size-3.5" />,
                onSelect: () => openRenameConv(conv),
              },
              {
                label: t("conversations.compact"),
                icon: <Minimize2 className="size-3.5" />,
                onSelect: () => {
                  void handleCompact(conv)
                },
              },
              {
                label: flat ? t("common.delete") : t("conversations.deleteConversation"),
                icon: <Trash2 className="size-3.5" />,
                danger: true,
                divider: true,
                onSelect: () => (flat ? setDeletingProject(proj) : setDeletingConv(conv)),
              },
            ]}
          />
        </div>
      </div>
    )
  }

  const hasRunning = running.length > 0 || pendingFirstChat
  const headingClass = "px-2 pb-0.5 text-xs font-medium text-muted-foreground/75"
  const linkClass = "flex h-7 w-full shrink-0 items-center rounded-lg px-2 text-xs text-muted-foreground/80 transition-colors hover:bg-[var(--hover)] hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"

  return (
    <div
      data-slot="project-conversations-tree"
      className="mt-3 flex min-h-0 flex-1 flex-col gap-1"
    >
      {hasRunning && (
        <section className="mb-2 flex shrink-0 flex-col gap-1" aria-label={t("conversations.running")}>
          <h3 className={headingClass}>{t("conversations.running")}</h3>
          {pendingFirstChat && (
            <div
              data-slot="pending-conversation-row"
              data-active="true"
              className="flex h-8 shrink-0 items-center justify-between gap-2 rounded-lg border border-foreground/15 bg-[var(--select)] pl-2 pr-2.5 text-foreground"
            >
              <span className="min-w-0 flex-1 truncate text-[13px] leading-5 font-medium">
                {orderedProjects.find((p) => p.id === projectId)?.title || t("conversations.defaultTitle")}
              </span>
              <ConversationActivityDots />
            </div>
          )}
          {running.map((row) => renderConversation(row, { flat: true }))}
        </section>
      )}
      {idleProjects.length > 0 && <h3 className={cn(headingClass, "shrink-0")}>{t("conversations.idle")}</h3>}
      <div className="thin-scroll flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto">
        {visibleProjects.map(({ proj, items }) => {
          const isExpanded = expandedIds.has(proj.id)
          const isLoaded = conversationsByProject[proj.id] !== undefined
          const totalConversations = conversationsByProject[proj.id]?.length ?? 0
          // Single-conversation projects flatten directly to a clean conversation row;
          // multi-conversation projects automatically show the folder hierarchy.
          if (isLoaded && totalConversations === 1 && items.length === 1) {
            return renderConversation(items[0], { flat: true })
          }
          return (
            <div key={proj.id} className="flex shrink-0 flex-col gap-1">
              {/* Project Folder Row — owns expand/collapse with AppShell hover chevron, hover ⋮ menu, and + new chat */}
              <div className="group/proj relative flex h-8 shrink-0 items-center rounded-lg border border-transparent text-muted-foreground transition-colors hover:bg-[var(--hover)] hover:text-foreground">
                <Tooltip
                  content={renderProjectHoverCard(proj)}
                  side="right"
                  offset={28}
                  delay={400}
                  className="ui-sidebar-hover-card"
                >
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    onPointerEnter={() => void loadConversations(proj.id)}
                    onClick={() => toggleProject(proj.id)}
                    className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-left focus-visible:outline-2 focus-visible:outline-ring max-md:pr-14"
                  >
                    <ProjectFolderLabel title={proj.title} isExpanded={isExpanded} />
                  </button>
                </Tooltip>
                <div className="pointer-events-none absolute inset-y-0.5 right-0.5 flex items-center rounded-r-lg bg-gradient-to-l from-[var(--page)] via-[var(--page)]/90 to-transparent pl-5 pr-0.5 opacity-0 transition-opacity group-hover/proj:pointer-events-auto group-hover/proj:opacity-100 group-focus-within/proj:pointer-events-auto group-focus-within/proj:opacity-100 group-has-[[aria-expanded='true']]:pointer-events-auto group-has-[[aria-expanded='true']]:opacity-100 max-md:pointer-events-auto max-md:opacity-100">
                  <DropdownMenu
                    align="end"
                    items={[
                      {
                        label: t("conversations.openProject"),
                        icon: <FolderOpen className="size-3.5" />,
                        onSelect: () => {
                          onNavigate?.()
                          void navigate({
                            to: "/projects/$id",
                            params: { id: proj.id },
                          })
                        },
                      },
                      {
                        label: t("conversations.newChat"),
                        icon: <Plus className="size-3.5" />,
                        onSelect: () => {
                          void handleNewChat(proj.id)
                        },
                      },
                      {
                        label: t("conversations.renameProject"),
                        icon: <Pencil className="size-3.5" />,
                        onSelect: () => openRenameProject(proj),
                      },
                      {
                        label: t("common.delete"),
                        icon: <Trash2 className="size-3.5" />,
                        danger: true,
                        divider: true,
                        onSelect: () => setDeletingProject(proj),
                      },
                    ]}
                    trigger={({ triggerProps }) => (
                      <IconButton
                        {...triggerProps}
                        size="sm"
                        variant="ghost"
                        icon={<EllipsisVertical className="size-3.5" />}
                        label={t("conversations.projectActions")}
                      />
                    )}
                  />
                  <Tooltip content={t("conversations.newChat")} side="right">
                    <IconButton
                      size="sm"
                      variant="ghost"
                      icon={<Plus className="size-3.5" />}
                      label={t("conversations.newChat")}
                      disabled={creatingForProject === proj.id}
                      onClick={(e) => {
                        e.stopPropagation()
                        void handleNewChat(proj.id)
                      }}
                    />
                  </Tooltip>
                </div>
              </div>

              {/* Indented Conversations under this Project — pl-8 + 1px border aligns flush with project title (1px + px-2 + size-4 + gap-2 = 33px) */}
              {isExpanded ? (
                <div className="flex shrink-0 flex-col gap-1">
                  {!isLoaded ? (
                    <Loading label={t("common.loading")} className="flex flex-col gap-1">
                      {[118, 92].map((w, i) => (
                        <div key={i} className="flex h-8 shrink-0 items-center pl-8 pr-2">
                          <Skeleton width={w} height={10} />
                        </div>
                      ))}
                    </Loading>
                  ) : items.length === 0 ? (
                    <p className="py-1 pl-[33px] pr-2 text-xs text-muted-foreground/60">
                      {t("conversations.empty")}
                    </p>
                  ) : (
                    items.map((row) => renderConversation(row))
                  )}
                </div>
              ) : null}
            </div>
          )
        })}
        {hiddenCount > 0 && (
          <button
            type="button"
            aria-expanded={showAllIdle}
            onClick={() => setShowAllIdle((expanded) => !expanded)}
            className={linkClass}
          >
            {showAllIdle ? t("conversations.showLess") : t("conversations.showMore", { count: hiddenCount })}
          </button>
        )}
      </div>

      <Dialog
        open={renamingConv != null || renamingProject != null}
        onOpenChange={(open) => {
          if (!open) {
            setRenamingConv(null)
            setRenamingProject(null)
          }
        }}
        title={
          renamingProject
            ? t("conversations.renameProject")
            : t("conversations.renameTitle")
        }
        closeLabel={t("common.close")}
        width={400}
        footer={
          <div className="flex justify-end gap-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setRenamingConv(null)
                setRenamingProject(null)
              }}
            >
              {t("common.cancel")}
            </Button>
            <Button
              size="sm"
              variant="primary"
              loading={renameBusy}
              disabled={!renameDraft.trim()}
              onClick={() => {
                void handleRenameSubmit()
              }}
            >
              {t("common.save")}
            </Button>
          </div>
        }
      >
        <TextField
          value={renameDraft}
          onChange={(e) => setRenameDraft(e.target.value)}
          placeholder={t("conversations.renamePlaceholder")}
          aria-label={t("conversations.renamePlaceholder")}
          autoFocus
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void handleRenameSubmit()
            }
          }}
        />
      </Dialog>

      {deletingProject ? (
        <DeleteProjectDialog
          projectId={deletingProject.id}
          title={deletingProject.title}
          open={Boolean(deletingProject)}
          onOpenChange={(open) => {
            if (!open) setDeletingProject(null)
          }}
          onDeleted={() => {
            const deletedId = deletingProject.id
            setDeletingProject(null)
            setProjects((prev) => prev.filter((p) => p.id !== deletedId))
            setConversationsByProject((prev) => {
              const next = { ...prev }
              delete next[deletedId]
              return next
            })
            if (deletedId === projectId) {
              onNavigate?.()
              void navigate({ to: "/home" })
            }
          }}
        />
      ) : null}

      <AlertDialog
        open={deletingConv != null}
        onOpenChange={(open) => {
          if (!open) setDeletingConv(null)
        }}
        danger
        title={t("conversations.deleteConversationConfirm")}
        description={t("conversations.deleteConversationDesc", {
          title: deletingConv?.title || t("conversations.defaultTitle"),
        })}
        cancelLabel={t("common.cancel")}
        confirmLabel={t("common.delete")}
        onConfirm={async () => {
          if (!deletingConv) return
          const target = deletingConv
          if (isLocalSessionId(target.id)) {
            await desktopBridge()?.agents?.deleteSession?.(target.id)
          } else {
            await deleteConversation(target.id, target.project_id)
          }
          const remaining = (
            conversationsByProject[target.project_id] ?? []
          ).filter((c) => c.id !== target.id)
          setConversationsByProject((prev) => ({
            ...prev,
            [target.project_id]: remaining,
          }))
          setDeletingConv(null)
          if (
            target.project_id === projectId &&
            (activeConversationId === target.id || !activeConversationId)
          ) {
            onNavigate?.()
            if (remaining[0]) {
              void navigate({
                to: "/projects/$id",
                params: { id: target.project_id },
                search: { c: remaining[0].id },
              })
            } else {
              void navigate({
                to: "/projects/$id",
                params: { id: target.project_id },
              })
            }
          }
        }}
      />
    </div>
  )
}
