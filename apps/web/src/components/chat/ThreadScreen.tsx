import { useCallback, useEffect, useEffectEvent, useMemo, useReducer, useRef, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import { apiFetch, WALLET_REFRESH_EVENT } from "@/lib/api"
import { clearContextUsage, rememberContextUsage } from "@/lib/contextUsage"
import {
  desktopBridge,
  isLocalSessionId,
} from "@/lib/desktop"
import type { FirstMessageHandoff } from "@/lib/chatAttachments"
import { useSettingsDialog } from "@/components/settings/settings-dialog-context"
import { asCreditsInsufficient } from "@/lib/credits"
import { streamTurns, TurnRequestError } from "@/lib/chat-stream"
import {
  getCachedConversationModel,
  rememberConversationModel,
  useComposerModels,
} from "@/lib/composerModels"
import {
  getCachedConversationEffort,
  parseReasoningEffort,
  rememberConversationEffort,
  useReasoningEffort,
  type ReasoningEffort,
} from "@/lib/reasoningEffort"
import { handoffConversationBusy, notifyConversationsChanged, setConversationBusy, setConversationPendingQuestion, transferConversationBusy, type MessageFeedbackSummary } from "@/lib/workbench"
import { useIsMobile } from "@/hooks/use-mobile"
import {
  useOptionalWorkbench,
  type WorkbenchLiveDomain,
} from "@/components/workbench/WorkbenchContext"
import { Button } from "@/components/ui/button-clean"
import type { ChatOutputEntry } from "@/lib/types"
import { ChatOutputViewer } from "./ChatOutputViewer"
import { TurnMinimap } from "./TurnMinimap"
import { TurnView } from "./TurnView"
import { matchOptionByText } from "./optionMatch"
import type { MentionEditorHandle } from "@/components/mentions/MentionEditor"
import type { ChatMention } from "@/lib/mentions"
import { QuestionDock } from "./QuestionDock"
import { ThreadLoadingSkeleton } from "./ThreadLoadingSkeleton"
import { loadQuestionGroupDrafts, saveQuestionGroupDrafts } from "./questionGroupDrafts"
import { ThreadComposer } from "./ThreadComposer"
import { RewindConfirmDialog, type RewindResult } from "./RewindConfirmDialog"
import {
  MessageScrollerProvider,
  MessageScroller,
  MessageScrollerViewport,
  MessageScrollerContent,
  MessageScrollerButton,
  useMessageScroller,
} from "./MessageScroller"
import { threadReducer, type Turn, type Frame } from "./store/threadReducer"
import type { BriefAnswerItem } from "./domainTypes"

function Journal({
  turns,
  loading,
  body,
  footer,
  history,
  restored,
  onOpen,
  send,
  resume,
  onUndo,
  onFeedbackChange,
}: {
  turns: Turn[]
  loading: boolean
  body?: ReactNode
  footer: ReactNode
  history: Set<string>
  restored?: Turn
  onOpen: (id: string) => void
  send: (message: string) => void
  resume?: () => void
  onUndo?: (turnId: string) => void
  onFeedbackChange: (messageId: string, next: MessageFeedbackSummary | null) => void
}) {
  const { viewport, scrollToEnd } = useMessageScroller()
  const newestId = turns.at(-1)?.turn_id
  useEffect(() => {
    if (!loading && newestId) scrollToEnd()
  }, [loading, newestId, scrollToEnd])
  const workbench = useOptionalWorkbench()
  return (
    <MessageScroller>
      <MessageScrollerViewport className="ui-th-lane scroll-fade-top thin-scroll">
        <div className="flex min-h-full flex-col">
          {body ? (
            <div className="min-h-0 flex-1">{body}</div>
          ) : (
            <MessageScrollerContent
              role="log"
              aria-live="off"
              data-has-minimap={(turns.length > 1 && !workbench?.isOpen) || undefined}
              className="ui-th-col min-h-0 flex-1"
            >
              {turns.map((turn, i) => (
                <TurnView
                  key={turn.turn_id}
                  turn={turn}
                  hydrated={history.has(turn.turn_id)}
                  restored={restored?.turn_id === turn.turn_id ? restored : undefined}
                  isLatestTurn={i === turns.length - 1}
                  onOpen={onOpen}
                  onSelect={send}
                  onUndo={onUndo && (() => onUndo(turn.turn_id))}
                  onRetry={i === turns.length - 1 ? resume : undefined}
                  onFeedbackChange={onFeedbackChange}
                />
              ))}
            </MessageScrollerContent>
          )}
          <div
            data-slot="thread-composer-dock"
            className="pointer-events-none sticky bottom-0 z-10 mt-auto w-full"
          >
            <div
              className="pointer-events-auto relative w-full pt-5"
              style={{
                background:
                  "linear-gradient(to bottom, transparent 0%, var(--background) 24px, var(--background) 100%)",
              }}
            >
              <div className="relative mx-auto w-full max-w-3xl px-4 pb-4 md:px-6">
                <MessageScrollerButton className="bottom-[calc(100%+18px)]" />
                {footer}
              </div>
            </div>
          </div>
        </div>
      </MessageScrollerViewport>
      {!body && (
        <TurnMinimap
          turns={turns.map((t, i) => ({ id: t.turn_id, index: i + 1, preview: t.user.text ?? "" }))}
          viewportRef={viewport}
        />
      )}
    </MessageScroller>
  )
}

export function ThreadScreen({
  projectId,
  conversationId,
  firstMessage,
  prefillPrompt,
  onProjectChanged,
}: {
  projectId: string
  conversationId?: string
  firstMessage?: FirstMessageHandoff | null
  prefillPrompt?: string | null
  onProjectChanged: () => void
}) {
  const { t } = useTranslation()
  const workbench = useOptionalWorkbench()
  const { openCreditTopup } = useSettingsDialog()
  const [turns, dispatch] = useReducer(threadReducer, [])
  const [cid, setCid] = useState<string | null>(conversationId ?? null)
  const [conversationModel, setConversationModel] = useState<string | null>(
    () => firstMessage?.chatModel ?? getCachedConversationModel(conversationId),
  )
  const [conversationEffort, setConversationEffort] = useState<ReasoningEffort | null>(
    () => firstMessage?.reasoningEffort ?? getCachedConversationEffort(conversationId),
  )
  const [loading, setLoading] = useState(true)
  const [loadingHistory, setLoadingHistory] = useState(Boolean(conversationId) && !firstMessage)
  const [showSkeleton, setShowSkeleton] = useState(false)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const [reconnecting, setReconnecting] = useState(false)
  const [entries, setEntries] = useState<ChatOutputEntry[]>([])
  const [viewing, setViewing] = useState<string | null>(null)
  const [answers, setAnswers] = useState<BriefAnswerItem[]>([])
  const handleSelectConversationModel = useCallback(
    (id: string) => {
      setConversationModel(id)
      if (cid) rememberConversationModel(cid, id)
    },
    [cid],
  )
  const handleSelectConversationEffort = useCallback(
    (next: ReasoningEffort) => {
      setConversationEffort(next)
      if (cid) rememberConversationEffort(cid, next)
    },
    [cid],
  )
  const selection = useComposerModels({
    scoped: true,
    boundModel: conversationModel,
    onBoundModelChange: handleSelectConversationModel,
    modelPending: loading && !conversationModel,
  })
  const [reasoningEffort, setReasoningEffort] = useReasoningEffort({
    scoped: true,
    boundEffort: conversationEffort,
    onBoundEffortChange: handleSelectConversationEffort,
  })
  const selectedModelRef = useRef<string | null>(null)
  selectedModelRef.current = conversationModel ?? selection.model ?? null
  const selectedEffortRef = useRef<ReasoningEffort>(reasoningEffort)
  selectedEffortRef.current = reasoningEffort
  const prevConversationIdRef = useRef<string | undefined>(conversationId)
  useEffect(() => {
    if (prevConversationIdRef.current === conversationId) return
    prevConversationIdRef.current = conversationId
    setCid(conversationId ?? null)
    setConversationModel(firstMessage?.chatModel ?? getCachedConversationModel(conversationId))
    setConversationEffort(firstMessage?.reasoningEffort ?? getCachedConversationEffort(conversationId))
  }, [conversationId, firstMessage])
  const live = useRef<AbortController | null>(null)
  const announcedCid = useRef<string | null>(conversationId ?? null)
  const editorRef = useRef<MentionEditorHandle>(null)
  const [rewindId, setRewindId] = useState<string | null>(null)
  const rewindText = useRef<string | null>(null)
  const refreshing = useRef<AbortController | null>(null)
  const pendingStop = useRef(false)
  const [stopRequested, setStopRequested] = useState(false)
  const history = useRef(new Set<string>())
  const restored = useRef<Turn | undefined>(undefined)
  const firstSent = useRef(false)
  const prefillApplied = useRef(false)
  useEffect(() => {
    if (!prefillPrompt || prefillApplied.current || loading) return
    prefillApplied.current = true
    requestAnimationFrame(() => {
      editorRef.current?.replacePlainText(prefillPrompt, { focus: true })
    })
  }, [prefillPrompt, loading])
  const stopping = useRef<string | null>(null)
  const latest = turns.at(-1)
  const openedAutomationRunRef = useRef<string | null>(null)
  useEffect(() => {
    if (!workbench) return
    const autoTurn = [...turns].reverse().find((item) => item.automation_meta?.run_id)
    const meta = autoTurn?.automation_meta
    if (!meta?.run_id) return
    const sig = `${meta.run_id}:${meta.needs_login_platform ?? ""}`
    if (openedAutomationRunRef.current === sig) return
    openedAutomationRunRef.current = sig
    workbench.openArtifact({
      key: `community:${meta.run_id}`,
      kind: "community",
      runId: meta.run_id,
      taskId: meta.task_id,
      platform: meta.platform,
      needsLoginPlatform: meta.needs_login_platform,
      title: meta.task_name || t("automations.community.tabTitle"),
    })
  }, [turns, workbench, t])
  const dockTurn = [...turns].reverse().find((turn) => turn.active_dock)
  const dock = dockTurn?.active_dock
  const [dockFolded, setDockFolded] = useState(false)
  useEffect(() => {
    setDockFolded(false)
  }, [dock?.id])
  const isMobile = useIsMobile()
  const showDock = Boolean(dock)
  const showComposer = !isMobile || !dock || (showDock && dockFolded)
  const active = latest?.status === "working" || latest?.status === "streaming_final"
  const canRewind = cid && !isLocalSessionId(cid) && !busy && !stopRequested && !turns.some(
    turn => turn.status === "working" || turn.status === "streaming_final" || turn.active_dock?.inline,
  )
  const activeLocalSessionRef = useRef<string | null>(isLocalSessionId(conversationId) ? conversationId : null)
  const receive = useCallback((frame: Frame) => {
    if (stopping.current === frame.turn_id && frame.turn?.status !== "stopped") return
    if (frame.conversation_id) {
      setCid(frame.conversation_id)
      if (selectedModelRef.current) {
        rememberConversationModel(frame.conversation_id, selectedModelRef.current)
      }
      rememberConversationEffort(frame.conversation_id, selectedEffortRef.current)
      if (isLocalSessionId(frame.conversation_id)) {
        activeLocalSessionRef.current = frame.conversation_id
      }
      if (announcedCid.current !== frame.conversation_id) {
        announcedCid.current = frame.conversation_id
        notifyConversationsChanged(projectId)
      }
    }
    dispatch({ type: "frame", frame })
    if (frame.turn?.status === "working" && !pendingStop.current) {
      notifyConversationsChanged(projectId)
    }
    if (pendingStop.current && frame.turn?.status === "working") {
      pendingStop.current = false
      void stopTurn(frame.turn)
    }
  }, [projectId])

  const loadHistory = useCallback(async (id: string, signal: AbortSignal) => {
    if (isLocalSessionId(id)) {
      const bridge = desktopBridge()?.agents
      const [rawTurns, localSessions] = await Promise.all([
        bridge?.getSessionTurns?.(id) ?? Promise.resolve([]),
        bridge?.listSessions?.(projectId).catch(() => []) ?? Promise.resolve([]),
      ])
      if (signal.aborted) return
      const matched = localSessions.find((item) => item.id === id)
      if (matched?.model) {
        const localModelId =
          matched.model.startsWith("cli:") || matched.model.startsWith("local:")
            ? matched.model
            : matched.providerId
              ? `cli:${matched.providerId}:${matched.model}`
              : matched.model
        rememberConversationModel(id, localModelId)
        setConversationModel(localModelId)
      }
      const loaded = rawTurns as unknown as Turn[]
      const tail = loaded.at(-1)
      restored.current = tail?.status === "working" || tail?.status === "streaming_final" ? tail : undefined
      history.current = new Set(
        loaded.filter((t) => t.status !== "working" && t.status !== "streaming_final").map((t) => t.turn_id),
      )
      activeLocalSessionRef.current = id
      dispatch({ type: "history", turns: loaded })
      return
    }
    const res = await apiFetch(`/api/v1/chat/conversations/${id}`, { signal, toast: false })
    if (!res.ok) throw new Error(res.statusText)
    const snapshot = await res.json()
    if (signal.aborted) return
    const snapshotModel =
      typeof snapshot.chat_model === "string" && snapshot.chat_model.trim()
        ? snapshot.chat_model.trim()
        : null
    const snapshotEffort = parseReasoningEffort(snapshot.reasoning_effort)
    if (snapshotModel) {
      rememberConversationModel(id, snapshotModel)
      setConversationModel(snapshotModel)
    }
    if (snapshotEffort) {
      rememberConversationEffort(id, snapshotEffort)
      setConversationEffort(snapshotEffort)
    }
    const loaded: Turn[] = snapshot.turns
    // Reattach to the live tail only. Its saved notes and reply prefix
    // were already visible, even though the turn itself hasn't settled.
    const tail = loaded.at(-1)
    restored.current = tail?.status === "working" || tail?.status === "streaming_final" ? tail : undefined
    history.current = new Set(
      loaded.filter((t) => t.status !== "working" && t.status !== "streaming_final").map((t) => t.turn_id),
    )
    dispatch({ type: "history", turns: loaded })
    if (snapshot.context_usage) rememberContextUsage(snapshot.context_usage)
  }, [projectId])

  useEffect(() => {
    if (!loading || !loadingHistory || Boolean(firstMessage)) {
      setShowSkeleton(false)
      return
    }
    const timer = window.setTimeout(() => setShowSkeleton(true), 120)
    return () => window.clearTimeout(timer)
  }, [loading, loadingHistory, firstMessage])

  useEffect(() => {
    announcedCid.current = conversationId ?? null
    const controller = new AbortController()
    const options = { signal: controller.signal, toast: false as const }
    async function load() {
      setLoading(true)
      setLoadingHistory(Boolean(conversationId) && !firstMessage)
      setFailed(false)
      let id = conversationId
      if (!id) {
        const res = await apiFetch(`/api/v1/chat/conversation?project_id=${projectId}`, options)
        if (res.status === 404) {
          const localList = await desktopBridge()?.agents?.listSessions?.(projectId).catch(() => [])
          if (localList && localList.length > 0) {
            id = localList[0]!.id
          } else {
            setLoadingHistory(false)
            setLoading(false)
            return
          }
        } else {
          if (!res.ok) throw new Error(res.statusText)
          id = (await res.json()).id as string
        }
      }
      if (!firstMessage) setLoadingHistory(true)
      await loadHistory(id, controller.signal)
      if (controller.signal.aborted) return
      announcedCid.current = id
      setCid(id)
      setLoadingHistory(false)
      setLoading(false)
    }
    void load().catch(() => {
      if (!controller.signal.aborted) {
        setFailed(true)
        setLoadingHistory(false)
        setLoading(false)
      }
    })
    return () => controller.abort()
  }, [projectId, conversationId, attempt, firstMessage, loadHistory])

  const cursor = useRef(0)
  cursor.current = Math.max(0, ...turns.map((t) => t.seq))
  function syncProject() {
    void workbench?.refresh()
    onProjectChanged()
    notifyConversationsChanged(projectId)
    window.dispatchEvent(new Event(WALLET_REFRESH_EVENT))
  }

  function finishRewind(result: RewindResult) {
    if (!cid || !rewindId) return
    // Keep the journal mounted and drop the acknowledged tail immediately.
    // A fresh projection also restores the last remaining turn's dock/status.
    firstSent.current = true
    const kept = turns.slice(0, turns.findIndex(turn => turn.turn_id === rewindId))
    history.current = new Set(kept.map(turn => turn.turn_id))
    restored.current = undefined
    dispatch({ type: "history", turns: kept })
    rewindText.current = result.restored_user_text
    setRewindId(null)
    workbench?.retractDocuments?.(result.retracted_document_ids)
    syncProject()
    clearContextUsage(cid)
    refreshing.current?.abort()
    const controller = new AbortController()
    refreshing.current = controller
    void loadHistory(cid, controller.signal).catch(() => {
      if (!controller.signal.aborted) toast.error(t("common.requestFailed"))
    })
  }
  useEffect(() => {
    // Wait for the native modal to release focus and a mobile composer to mount.
    if (rewindId || !showComposer || rewindText.current === null || !editorRef.current) return
    const editor = editorRef.current
    editor.clear()
    if (rewindText.current) editor.insertText(rewindText.current)
    editor.focus()
    rewindText.current = null
  }, [rewindId, showComposer])
  // A second device (or a reloaded tab) only observes the GET stream. It
  // won't run the sender's POST completion handler to refresh the workbench.
  const syncObservedTurn = useEffectEvent((frame: Frame) => {
    if (!frame.turn || !latest || !active || frame.turn_id !== latest.turn_id || frame.seq < latest.seq) return
    if (frame.turn.status !== "working" && frame.turn.status !== "streaming_final") syncProject()
  })
  useEffect(() => {
    if (!cid || isLocalSessionId(cid) || !active || busy || loading) {
      setReconnecting(false)
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    let retry: ReturnType<typeof setTimeout>
    let delay = 400
    async function subscribe() {
      try {
        await streamTurns(
          `/api/v1/chat/conversations/${cid}/events?after_seq=${cursor.current}`,
          undefined,
          signal,
          frame => {
            if (signal.aborted) return
            setReconnecting(false)
            if (frame.seq > cursor.current) delay = 400
            receive(frame)
            syncObservedTurn(frame)
          },
        )
      } catch (error) {
        if (signal.aborted) return
        if (error instanceof TurnRequestError) {
          setAttempt(n => n + 1)
          return
        }
      }
      // A proxy may close cleanly without a terminal frame. A settled turn
      // cancels this timer in the effect cleanup. Never resend the POST.
      if (signal.aborted) return
      retry = setTimeout(() => {
        setReconnecting(true)
        void subscribe()
      }, delay)
      delay = Math.min(8000, delay * 2)
    }
    void subscribe()
    return () => {
      clearTimeout(retry)
      controller.abort()
    }
  }, [cid, active, busy, loading, receive])

  const isBusyRef = useRef(false)
  isBusyRef.current = busy || active

  // Beam live AI working telemetry from the active chat turn straight to the right Workbench stage.
  const setWorkbenchLiveActivity = workbench?.setLiveActivity
  useEffect(() => {
    if (!setWorkbenchLiveActivity) return
    const isWorking = busy || active
    if (!isWorking) {
      setWorkbenchLiveActivity(null)
      return
    }
    const items = latest?.work?.items ?? []
    let rawLabel = latest?.work?.live_label?.trim() || ""
    let rawKey = ""
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i]
      if (item.kind === "action_run" && (item.status === "running" || item.status === "thinking")) {
        const runningCall = [...item.calls].reverse().find((c) => c.status === "running")
        rawLabel = runningCall?.label || item.active_label || item.summary || rawLabel
        rawKey = runningCall?.key || ""
        break
      }
    }
    if (!rawLabel) {
      const inProgressStep = latest?.work?.steps?.find((s) => s.status === "in_progress")
      if (inProgressStep?.title) rawLabel = inProgressStep.title
    }
    const haystack = `${rawKey} ${rawLabel}`.toLowerCase()
    const domain: WorkbenchLiveDomain = /music|arrange_music|配乐|曲|bgm|stem|音乐/.test(haystack)
      ? "music"
      : /voice|narration|tts|旁白|配音|语音|音色/.test(haystack)
        ? "voice"
        : /subtitle|caption|字幕/.test(haystack)
          ? "subtitles"
          : /export|render|导出|成片|渲染/.test(haystack)
            ? "export"
            : /review|审片|检查/.test(haystack)
              ? "review"
              : /animate|program|keyframe|motion|动效|关键帧/.test(haystack)
                ? "motion"
                : /visual|image|frame|scene|画面|风格帧|素材|镜头/.test(haystack)
                  ? "visual"
                  : "general"
    setWorkbenchLiveActivity({
      active: true,
      label: rawLabel || t("workbench.monitor.liveEditing"),
      domain,
    })
  }, [busy, active, latest, setWorkbenchLiveActivity, t])

  useEffect(() => () => {
    setWorkbenchLiveActivity?.(null)
  }, [setWorkbenchLiveActivity])

  useEffect(() => () => {
    live.current?.abort()
    refreshing.current?.abort()
  }, [])
  // The opening POST starts under a temporary project key. Release it
  // when the server assigns the conversation, also on navigation.
  // If the user switches away while a known conversation is still running,
  // hand off to the sidebar's server-backed `working` refresh so it stays
  // continuously under Running instead of dropping into Idle.
  const prevBusyRef = useRef<{ projectId: string; cid: string | null | undefined; wasBusy: boolean }>({
    projectId,
    cid,
    wasBusy: false,
  })

  useEffect(() => {
    const prev = prevBusyRef.current
    const currentBusy = busy || active
    if (prev.projectId === projectId && !prev.cid && cid && prev.wasBusy) {
      transferConversationBusy(projectId, undefined, cid)
      notifyConversationsChanged(projectId)
    } else if (prev.projectId !== projectId || prev.cid !== cid) {
      if (prev.cid && prev.wasBusy) {
        handoffConversationBusy(prev.projectId, prev.cid)
      } else {
        setConversationBusy(prev.projectId, prev.cid, false, { markCompleted: false })
        if (!prev.cid && prev.wasBusy) {
          notifyConversationsChanged(prev.projectId)
        }
      }
    }
    prevBusyRef.current = { projectId, cid, wasBusy: currentBusy }
    setConversationBusy(projectId, cid, currentBusy)
    setConversationPendingQuestion(projectId, cid, !!dock)
  }, [projectId, cid, busy, active, dock])

  useEffect(() => () => {
    const { projectId: lastProjectId, cid: lastCid, wasBusy } = prevBusyRef.current
    if (lastCid && (wasBusy || isBusyRef.current)) {
      handoffConversationBusy(lastProjectId, lastCid)
      return
    }
    setConversationBusy(lastProjectId, lastCid, false, { markCompleted: false })
    if (!lastCid && (wasBusy || isBusyRef.current)) {
      notifyConversationsChanged(lastProjectId)
    }
  }, [])
  const draftKey = dock && `${dock.id}:${dock.question.group_digest ?? ""}`
  useEffect(() => {
    setAnswers(draftKey ? (loadQuestionGroupDrafts(projectId)[draftKey] ?? []) : [])
  }, [draftKey, projectId])
  function changeAnswers(next: BriefAnswerItem[]) {
    setAnswers(next)
    if (draftKey) saveQuestionGroupDrafts(projectId, { [draftKey]: next })
  }
  const chatOutputs = useMemo(() => entries.flatMap((e) => (e.output ? [e.output] : [])), [entries])
  const outputIds = turns.flatMap((turn) => turn.delivery?.outputs.map((o) => o.id) ?? []).join(",")
  useEffect(() => {
    const controller = new AbortController()
    void apiFetch(`/api/v1/projects/${projectId}/chat/outputs`, { signal: controller.signal, toast: false })
      .then(async (r) => {
        if (r.ok) setEntries(await r.json())
      })
      .catch(() => {})
    return () => controller.abort()
  }, [projectId, outputIds])

  async function execute(path: string, body: object, optimisticId?: string) {
    if (live.current) {
      if (optimisticId) dispatch({ type: "drop_optimistic", id: optimisticId })
      return false
    }
    refreshing.current?.abort()
    const controller = new AbortController()
    stopping.current = null
    pendingStop.current = false
    live.current = controller
    setStopRequested(false)
    setBusy(true)
    let acknowledged = false
    try {
      await streamTurns(path, body, controller.signal, frame => {
        if (controller.signal.aborted) return
        if (frame.turn) acknowledged = true
        receive(frame)
      })
      if (!acknowledged && optimisticId) {
        dispatch({ type: "drop_optimistic", id: optimisticId })
      }
      syncProject()
      return true
    } catch (error) {
      if (!acknowledged && optimisticId) {
        dispatch({ type: "drop_optimistic", id: optimisticId })
      }
      if (controller.signal.aborted) {
        return true
      }
      if (acknowledged && !(error instanceof TurnRequestError)) {
        // Keep the mounted journal and resume through the active subscription.
        setReconnecting(true)
        return true
      }
      const shortfall = error instanceof TurnRequestError && asCreditsInsufficient(error.detail)
      if (shortfall) openCreditTopup(shortfall)
      else toast.error(error instanceof Error ? error.message : t("common.requestFailed"))
      setAttempt((n) => n + 1)
      return acknowledged
    } finally {
      if (live.current === controller) {
        live.current = null
        setBusy(false)
      }
    }
  }
  const syncProjectEvent = useEffectEvent(() => {
    syncProject()
  })

  useEffect(() => {
    const onAgentEvent = desktopBridge()?.agents?.onEvent
    if (!onAgentEvent) return
    return onAgentEvent((ev) => {
      if (ev.projectId !== projectId) return
      if (ev.type === "workbench_version_updated") {
        syncProjectEvent()
        return
      }
      if (ev.type === "sessions_changed") {
        notifyConversationsChanged(projectId)
        return
      }
      const targetSessionId = activeLocalSessionRef.current ?? (isLocalSessionId(cid) ? cid : null)
      if (ev.type === "context_usage") {
        if (!targetSessionId || ev.sessionId === targetSessionId) {
          rememberContextUsage(ev.usage)
        }
        return
      }
      if (ev.type === "frame") {
        if (targetSessionId && ev.sessionId !== targetSessionId) return
        activeLocalSessionRef.current = ev.sessionId
        const frame = ev.frame as unknown as Frame
        receive(frame)
        const settled =
          frame.turn?.status === "completed" ||
          frame.turn?.status === "stopped" ||
          frame.turn?.status === "failed"
        if (settled) {
          setBusy(false)
          syncProjectEvent()
        }
      }
    })
  }, [projectId, cid, receive])

  function send(draft: FirstMessageHandoff, opening = false) {
    const objects = draft.mentions?.flatMap(m =>
      m.type === "runtime_object" ? [m.target, ...(m.additionalTargets ?? [])] : [])
    const targetModel = draft.chatModel ?? selection.model ?? undefined
    const targetEffort = draft.reasoningEffort ?? reasoningEffort
    if (targetModel) {
      setConversationModel(targetModel)
      if (cid) rememberConversationModel(cid, targetModel)
    }
    if (targetEffort) {
      setConversationEffort(targetEffort)
      if (cid) rememberConversationEffort(cid, targetEffort)
    }
    const clientRequestId = crypto.randomUUID()
    const optimisticId = `optimistic:${clientRequestId}`
    const nowMs = Date.now()
    if (!live.current) {
      dispatch({
        type: "optimistic",
        turn: {
          turn_id: optimisticId,
          run_id: optimisticId,
          seq: -1,
          status: "working",
          user: {
            text: draft.text,
            assets: draft.attachments,
            skill: draft.skill,
            at: nowMs,
          },
          work: {
            collapsed: false,
            started_at_ms: nowMs,
            elapsed_ms: 0,
            items: [],
          },
        },
      })
    }
    return execute("/api/v1/chat", {
      project_id: projectId,
      conversation_id: isLocalSessionId(cid) ? null : cid,
      first_message: opening,
      client_request_id: clientRequestId,
      message: objects?.length ? draft.text + "\n\n" + JSON.stringify({ runtime_objects: objects }) : draft.text,
      mentions: draft.mentions?.filter((m) => m.type !== "runtime_object"),
      attachments: draft.attachments,
      skill: draft.skill,
      template_id: draft.templateId,
      template_version_id: draft.templateVersionId,
      persona_id: draft.personaId,
      reasoning_effort: draft.reasoningEffort ?? reasoningEffort,
      chat_model: targetModel,
      media_models: draft.mediaModels ?? selection.mediaModels ?? undefined,
    }, optimisticId)
  }
  useEffect(() => {
    if (loading || failed || firstSent.current || turns.length || !firstMessage) return
    firstSent.current = true
    void send(firstMessage, true)
  }, [loading, failed, firstMessage, turns.length])

  async function stopTurn(latest: Turn) {
    if (stopping.current === latest.turn_id) return
    stopping.current = latest.turn_id
    const reply = latest.final_reply
    const visible =
      reply?.message_id && document.querySelector<HTMLElement>(`[data-reply-id="${CSS.escape(reply.message_id)}"]`)
    const length = visible ? Number(visible.dataset.visibleChars) : 0
    dispatch({
      type: "stop",
      at: Date.now(),
      id: latest.turn_id,
      text: Array.from(reply?.text ?? "")
        .slice(0, length)
        .join(""),
    })
    if (isLocalSessionId(cid)) {
      try {
        await desktopBridge()?.agents?.cancelTurn?.(cid, latest.turn_id)
      } finally {
        stopping.current = null
        setStopRequested(false)
        setBusy(false)
      }
      return
    }
    try {
      const r = await apiFetch(`/api/v1/chat/turns/${latest.turn_id}/stop`, {
        method: "POST",
        body: { reply_id: reply?.message_id, visible_chars: length },
      })
      if (!r.ok) throw new Error(r.statusText)
      const { turn } = await r.json()
      live.current?.abort()
      dispatch({ type: "frame", frame: { turn_id: turn.turn_id, seq: turn.seq, turn } })
    } catch {
      setAttempt((n) => n + 1)
    } finally {
      stopping.current = null
      setStopRequested(false)
    }
  }
  const answer = (body: object) =>
    dock && execute(`/api/v1/chat/messages/${dock.id}/answer`, { ...body, reasoning_effort: reasoningEffort, chat_model: selection.model ?? undefined, media_models: selection.mediaModels ?? undefined })
  const open = (id: string) =>
    workbench ? workbench.openWorkbench({ tab: "player", outputId: id, autoPlay: true }) : setViewing(id)
  const sendTextRef = useRef((text: string, mentions?: ChatMention[]) => void send({ text, mentions }))
  sendTextRef.current = (text: string, mentions?: ChatMention[]) => void send({ text, mentions })
  useEffect(() => {
    if (!workbench?.registerSendHandler) return
    workbench.registerSendHandler((text, mentions) => sendTextRef.current(text, mentions))
    return () => workbench.registerSendHandler?.(null)
  }, [workbench])
  const dockFooter = (
    <>
      {active && reconnecting && (
        <div role="status" className="pb-2 text-center text-xs text-muted-foreground">{t("chat.reconnecting")}</div>
      )}
      {showDock && dock && (
        <div data-slot="question-dock" className="-mx-2 px-2 pb-2.5 pt-1">
          <QuestionDock
            key={dock.id}
            kind="question"
            projectId={projectId}
            answering={busy}
            question={dock.question.question ?? ""}
            inputKind={dock.question.input_kind}
            upload={dock.question.upload}
            options={dock.question.options ?? []}
            items={dock.question.items}
            mediaApproval={dock.approval}
            recommendedId={dock.question.recommended_id}
            referenceImages={dock.question.reference_images}
            groupDigest={dock.question.group_digest}
            groupAnswers={answers}
            onGroupAnswersChange={changeAnswers}
            onAnswer={(option_id) => void answer({ kind: "option", option_id })}
            onUploadAnswer={(asset_ids, text) =>
              void answer({ kind: "upload", asset_ids, ...(text ? { text } : {}) })
            }
            onBail={() => void answer({ kind: "bail", answers, group_digest: dock.question.group_digest })}
            onGroupSubmit={(items) =>
              void answer({ kind: "group", answers: items, group_digest: dock.question.group_digest })
            }
            onFoldedChange={setDockFolded}
            onFreeform={
              dock.question.allow_freeform
                ? (text) => {
                    const option = matchOptionByText(text, dock.question.options ?? [])
                    void answer(option ? { kind: "option", option_id: option.id } : { kind: "freeform", text })
                  }
                : undefined
            }
          />
        </div>
      )}
      {showComposer && (
        <ThreadComposer
          projectId={projectId}
          conversationId={cid}
          empty={!turns.length}
          chatBusy={busy || active}
          canStop={(busy || active) && !stopRequested}
          editorRef={editorRef}
          selection={selection}
          reasoningEffort={reasoningEffort}
          setReasoningEffort={setReasoningEffort}
          chatOutputs={chatOutputs}
          handleStop={() => {
            setStopRequested(true)
            if (active && latest && !latest.turn_id.startsWith("optimistic:")) void stopTurn(latest)
            else pendingStop.current = true
          }}
          send={send}
        />
      )}
    </>
  )
  const fallbackBody = loading
    ? (showSkeleton ? <ThreadLoadingSkeleton label={t("common.loading")} /> : <div className="min-h-0 flex-1" />)
    : failed
      ? (
        <div className="flex h-full items-center justify-center p-6">
          <Button onClick={() => setAttempt((n) => n + 1)}>{t("common.retryHistory")}</Button>
        </div>
      )
      : undefined
  return (
    <div className="ui-th-body" data-slot="agent-thread">
      <div className="min-h-0 flex-1">
        <MessageScrollerProvider>
          <Journal
            turns={turns}
            loading={loading}
            body={fallbackBody}
            footer={dockFooter}
            history={history.current}
            restored={restored.current}
            onOpen={open}
            onUndo={canRewind ? setRewindId : undefined}
            send={(text) => void send({ text })}
            resume={busy || active ? undefined : () => {
              if (latest) history.current.delete(latest.turn_id)
              void execute(`/api/v1/chat/conversations/${cid}/resume`, {})
            }}
            onFeedbackChange={(messageId, feedback) => dispatch({ type: "feedback", messageId, feedback })}
          />
        </MessageScrollerProvider>
      </div>
      {cid && rewindId && (
        <RewindConfirmDialog
          key={rewindId}
          conversationId={cid}
          turnId={rewindId}
          onCancel={() => setRewindId(null)}
          onRewound={finishRewind}
        />
      )}
      <ChatOutputViewer
        onMention={(output, region) => {
          editorRef.current?.insertMention({
            type: "output",
            id: output.id,
            label: output.type,
            ...(region ? { region } : {}),
          })
          setViewing(null)
        }}
        outputId={viewing}
        entries={entries}
        onOpenChange={(open) => {
          if (!open) setViewing(null)
        }}
      />
    </div>
  )
}
