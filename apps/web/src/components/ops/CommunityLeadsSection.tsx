import { useCallback, useEffect, useMemo, useState } from "react"
import { useNavigate } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge-clean"
import { StudioSidePanelPortal } from "@/components/StudioSidePanelContext"
import { Button } from "@/components/ui/button-clean"
import { Dialog } from "@/components/ui/dialog-clean"
import { EmptyState } from "@/components/ui/empty-state-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Clock,
  Copy,
  ExternalLink,
  Globe,
  Play,
  Settings,
} from "@/components/ui/icons"
import { SegmentedControl } from "@/components/ui/segmented-control-clean"
import { TextArea } from "@/components/ui/text-area-clean"
import { TextField } from "@/components/ui/text-field-clean"
import { apiFetch } from "@/lib/api"
import {
  desktopBridge,
  type DesktopAutomation,
  type DesktopCommunityPlatform,
  type DesktopDaySummary,
  type DesktopLeadRecord,
} from "@/lib/desktop"
import { cn } from "@/lib/utils"

interface CommunityLeadsSectionProps {
  onSummaryChange?: (summary: DesktopDaySummary) => void
}

type LeadFilter = "all" | "pending" | "videos" | "commented" | "skipped"
type ReplyTone = "original" | "concise" | "warm"

const BUILTIN_PRIMARY_ID = "builtin-youtube-scout"

function formatLocalDay(date = new Date()): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, "0")
  const d = String(date.getDate()).padStart(2, "0")
  return `${y}-${m}-${d}`
}

function shiftDay(day: string, delta: number): string {
  const [y, m, d] = day.split("-").map(Number)
  const dt = new Date(y!, (m! || 1) - 1, (d! || 1) + delta)
  return formatLocalDay(dt)
}

function detectReplyPlatform(url: string): DesktopCommunityPlatform | null {
  const lower = url.toLowerCase()
  if (lower.includes("youtube.com") || lower.includes("youtu.be")) return "youtube"
  if (lower.includes("x.com") || lower.includes("twitter.com")) return "x"
  return null
}

function buildToneDraft(lead: DesktopLeadRecord, tone: ReplyTone): string {
  const base = (lead.commentDraft ?? "").trim()
  if (tone === "original" || !base) return base
  const sentences = base
    .split(/(?<=[.!?。！？])\s+/)
    .map((s) => s.trim())
    .filter(Boolean)
  if (tone === "concise") {
    const tight = sentences.slice(0, 2).join(" ")
    if (tight.length <= 180) return tight
    return `${tight.slice(0, 177).trimEnd()}...`
  }
  const core = sentences[0] ?? base
  if (/[\u4e00-\u9fff]/.test(base)) {
    return `很认同你对「${lead.productName}」的分享。${core} 如果有需要，随时可以一起交流实操细节！`
  }
  return `Really appreciate how clearly you framed ${lead.productName}. ${core} Happy to swap quick notes if helpful!`
}

export function CommunityLeadsSection({ onSummaryChange }: CommunityLeadsSectionProps) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const bridge = desktopBridge()

  const [day, setDay] = useState<string>(() => formatLocalDay())
  const [leadFilter, setLeadFilter] = useState<LeadFilter>("all")
  const [leads, setLeads] = useState<DesktopLeadRecord[]>([])
  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(null)
  const [draftEdits, setDraftEdits] = useState<Record<string, string>>({})
  const [draftTones, setDraftTones] = useState<Record<string, ReplyTone>>({})
  const [summary, setSummary] = useState<DesktopDaySummary>({
    day: formatLocalDay(),
    leads: 0,
    videos: 0,
    comments: 0,
    skipped: 0,
  })
  const [automations, setAutomations] = useState<DesktopAutomation[]>([])
  const [loading, setLoading] = useState(true)
  const [runningScout, setRunningScout] = useState(false)
  const [creatingLeadId, setCreatingLeadId] = useState<string | null>(null)
  const [openingReplyLeadId, setOpeningReplyLeadId] = useState<string | null>(null)

  // Comment log dialog state
  const [commentLead, setCommentLead] = useState<DesktopLeadRecord | null>(null)
  const [actualComment, setActualComment] = useState("")
  const [commentUrl, setCommentUrl] = useState("")
  const [commentNotes, setCommentNotes] = useState("")
  const [savingComment, setSavingComment] = useState(false)

  const refreshLeads = useCallback(
    async (targetDay: string) => {
      if (!bridge?.leads) {
        setLoading(false)
        return
      }
      setLoading(true)
      try {
        const [list, sum] = await Promise.all([
          bridge.leads.list(targetDay),
          bridge.leads.summary(targetDay),
        ])
        setLeads(list)
        setSummary(sum)
        if (targetDay === formatLocalDay()) {
          onSummaryChange?.(sum)
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
      } finally {
        setLoading(false)
      }
    },
    [bridge, onSummaryChange, t],
  )

  useEffect(() => {
    void refreshLeads(day)
  }, [day, refreshLeads])

  useEffect(() => {
    if (!bridge?.automations) return
    let active = true
    void bridge.automations
      .list()
      .then((list) => {
        if (active) setAutomations(list)
      })
      .catch(() => {})
    const off = bridge.automations.onRunEvent((ev) => {
      if (ev.type === "finished") {
        void refreshLeads(day)
      }
    })
    return () => {
      active = false
      off()
    }
  }, [bridge, day, refreshLeads])

  const leadsTask = useMemo(
    () =>
      automations.find((a) => a.id === BUILTIN_PRIMARY_ID) ??
      automations.find((a) => a.kind === "leads") ??
      null,
    [automations],
  )

  const filteredLeads = useMemo(() => {
    return leads.filter((lead) => {
      if (leadFilter === "all") return true
      if (leadFilter === "pending") return !lead.commented && !lead.skipped
      if (leadFilter === "videos") return lead.videoCreated
      if (leadFilter === "commented") return lead.commented
      if (leadFilter === "skipped") return lead.skipped
      return true
    })
  }, [leads, leadFilter])

  // Synchronously derive selected lead so the workbench is never blank for a frame
  const effectiveSelectedLeadId = useMemo(() => {
    if (filteredLeads.length === 0) return null
    if (selectedLeadId && filteredLeads.some((l) => l.id === selectedLeadId)) {
      return selectedLeadId
    }
    const firstPending = filteredLeads.find((l) => !l.commented && !l.skipped)
    return (firstPending ?? filteredLeads[0])!.id
  }, [filteredLeads, selectedLeadId])

  const counts = useMemo(() => {
    let pending = 0
    let videos = 0
    let commented = 0
    let skipped = 0
    for (const l of leads) {
      if (!l.commented && !l.skipped) pending += 1
      if (l.videoCreated) videos += 1
      if (l.commented) commented += 1
      if (l.skipped) skipped += 1
    }
    return {
      all: leads.length,
      pending,
      videos,
      commented,
      skipped,
    }
  }, [leads])

  const selectedIdx = useMemo(
    () => filteredLeads.findIndex((l) => l.id === effectiveSelectedLeadId),
    [filteredLeads, effectiveSelectedLeadId],
  )
  const selectedLead = selectedIdx >= 0 ? filteredLeads[selectedIdx]! : null
  const activeTone: ReplyTone = selectedLead ? (draftTones[selectedLead.id] ?? "original") : "original"
  const activeDraftText = selectedLead
    ? (draftEdits[selectedLead.id] ?? selectedLead.commentDraft)
    : ""

  const handleToneChange = (lead: DesktopLeadRecord, tone: ReplyTone) => {
    setDraftTones((prev) => ({ ...prev, [lead.id]: tone }))
    setDraftEdits((prev) => ({ ...prev, [lead.id]: buildToneDraft(lead, tone) }))
  }

  const handleRunScout = async () => {
    if (!bridge?.automations || !leadsTask) return
    setRunningScout(true)
    try {
      await bridge.automations.runNow(leadsTask.id)
      toast.success(t("ops.leads.scoutStarted", { name: leadsTask.name }))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setRunningScout(false)
    }
  }

  const handleCopyDraft = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      toast.success(t("ops.leads.copiedDraft"))
    } catch {
      toast.error(t("common.requestFailed"))
    }
  }

  const handleOpenLeadReply = async (lead: DesktopLeadRecord, draftText: string) => {
    const replyPlatform = detectReplyPlatform(lead.postUrl)
    if (replyPlatform && bridge?.browser) {
      setOpeningReplyLeadId(lead.id)
      try {
        const res = await bridge.browser.openReply({
          platform: replyPlatform,
          url: lead.postUrl,
          commentDraft: draftText,
        })
        if (res.via === "extension") {
          toast.success(t("ops.leads.replyOpenedExtension"))
        } else if (res.via === "external") {
          toast.success(t("ops.leads.replyOpenedExternal"))
        } else {
          toast.success(t("ops.leads.replyOpenedBuiltin"))
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
      } finally {
        setOpeningReplyLeadId(null)
      }
      return
    }
    await handleCopyDraft(draftText)
    window.open(lead.postUrl, "_blank", "noopener,noreferrer")
  }

  const handleStartVideo = async (lead: DesktopLeadRecord) => {
    if (lead.projectId) {
      void navigate({ to: "/projects/$id", params: { id: lead.projectId } })
      return
    }
    setCreatingLeadId(lead.id)
    try {
      const res = await apiFetch("/api/v1/projects", {
        method: "POST",
        body: JSON.stringify({ title: `${lead.productName} Promo` }),
      })
      if (!res.ok) throw new Error(t("automations.lead.projectCreateFailed"))
      const created = (await res.json()) as { id: string }
      const updated = await bridge?.leads?.update(lead.id, {
        projectId: created.id,
        videoCreated: true,
        skipped: false,
      })
      if (updated) {
        setLeads((prev) => prev.map((l) => (l.id === updated.id ? updated : l)))
        void refreshLeads(day)
      }
      const promptParts = [lead.composerPrompt.trim()]
      if (lead.websiteUrl && !lead.composerPrompt.includes(lead.websiteUrl)) {
        promptParts.push(`Website: ${lead.websiteUrl}`)
      }
      const prefillPrompt = promptParts.filter(Boolean).join("\n\n")
      toast.success(t("automations.lead.projectCreated"))
      void navigate({
        to: "/projects/$id",
        params: { id: created.id },
        state: { prefillPrompt } as never,
      })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("automations.lead.projectCreateFailed"))
    } finally {
      setCreatingLeadId(null)
    }
  }

  const handleToggleSkip = async (lead: DesktopLeadRecord) => {
    if (!bridge?.leads) return
    const nextSkipped = !lead.skipped
    const currentIndex = filteredLeads.findIndex((l) => l.id === lead.id)
    const fallbackNext =
      filteredLeads[currentIndex + 1] ?? filteredLeads[currentIndex - 1] ?? null
    try {
      const updated = await bridge.leads.update(lead.id, { skipped: nextSkipped })
      if (updated) {
        setLeads((prev) => prev.map((l) => (l.id === updated.id ? updated : l)))
        if (nextSkipped && fallbackNext) {
          setSelectedLeadId(fallbackNext.id)
        }
        void refreshLeads(day)
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    }
  }

  const openCommentModal = (lead: DesktopLeadRecord, draftText: string) => {
    setCommentLead(lead)
    setActualComment(draftEdits[lead.id] ?? lead.actualComment ?? draftText)
    setCommentUrl(lead.commentUrl ?? "")
    setCommentNotes(lead.notes ?? "")
  }

  const handleSaveCommentLog = async () => {
    if (!commentLead || !bridge?.leads) return
    setSavingComment(true)
    try {
      const updated = await bridge.leads.update(commentLead.id, {
        commented: true,
        skipped: false,
        actualComment: actualComment.trim() || null,
        commentUrl: commentUrl.trim() || null,
        notes: commentNotes.trim() || null,
      })
      if (updated) {
        setLeads((prev) => prev.map((l) => (l.id === updated.id ? updated : l)))
        void refreshLeads(day)
      }
      setCommentLead(null)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setSavingComment(false)
    }
  }

  if (!bridge?.leads) {
    return (
      <div className="flex h-full min-h-0 flex-1 items-center justify-center p-6">
        <EmptyState
          icon={<Clock className="size-6" />}
          title={t("ops.leads.title")}
          text={t("ops.leads.desktopOnly")}
        />
      </div>
    )
  }

  const isToday = day === formatLocalDay()

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
      {/* Center Pane: Compact Toolbar + Flat Hairline-Divided Lead Queue */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/45 px-5 py-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-1">
              <IconButton
                variant="secondary"
                size="sm"
                icon={<ChevronLeft className="size-4" />}
                label={t("automations.date.prevDay")}
                onClick={() => setDay((d) => shiftDay(d, -1))}
              />
              <Button
                variant="secondary"
                size="sm"
                className="font-mono text-xs"
                onClick={() => setDay(formatLocalDay())}
              >
                {isToday ? `${t("automations.date.today")} · ${day}` : day}
              </Button>
              <IconButton
                variant="secondary"
                size="sm"
                disabled={isToday}
                icon={<ChevronRight className="size-4" />}
                label={t("automations.date.nextDay")}
                onClick={() => setDay((d) => shiftDay(d, 1))}
              />
            </div>

            <SegmentedControl<LeadFilter>
              size="sm"
              variant="underline"
              value={leadFilter}
              onChange={setLeadFilter}
              options={(["all", "pending", "videos", "commented", "skipped"] as const).map((f) => ({
                value: f,
                label: t(`automations.filters.${f}`),
                count: counts[f],
              }))}
            />
          </div>

          <div className="flex items-center gap-1.5">
            {leadsTask ? (
              <Button
                variant="secondary"
                size="sm"
                loading={runningScout}
                icon={<Play className="size-3.5" />}
                onClick={() => void handleRunScout()}
              >
                {t("ops.leads.runScoutNow")}
              </Button>
            ) : null}

            <Button
              variant="ghost"
              size="sm"
              icon={<Settings className="size-3.5" />}
              onClick={() => void navigate({ to: "/automations" })}
            >
              {t("ops.leads.manageSchedule")}
            </Button>
          </div>
        </div>

        <div className="flex flex-1 flex-col gap-3 overflow-y-auto px-5 py-4">
          {/* Queue Header + Compact Daily Tallies */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/45 px-2.5 pb-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11.5px] font-medium text-muted-foreground/70">
                {t("ops.leads.inboxQueueTitle")}
              </span>
              <Badge tone={counts.pending > 0 ? "warning" : "neutral"}>
                {t("ops.leads.remainingCount", { count: counts.pending })}
              </Badge>
            </div>
            <div className="flex flex-wrap items-center gap-3.5 text-[11.5px] text-muted-foreground tabular-nums">
              <span>
                {t("automations.stats.leads")}:{" "}
                <span className="font-medium text-foreground">{summary.leads}</span>
              </span>
              <span>
                {t("automations.stats.videos")}:{" "}
                <span className="font-medium text-foreground">{summary.videos}</span>
              </span>
              <span>
                {t("automations.stats.commented")}:{" "}
                <span className="font-medium text-foreground">{summary.comments}</span>
              </span>
              <span>
                {t("automations.stats.skipped")}:{" "}
                <span className="font-medium text-foreground">{summary.skipped}</span>
              </span>
            </div>
          </div>

          {!loading && filteredLeads.length === 0 ? (
            <div className="flex flex-1 items-center justify-center py-8">
              <EmptyState
                icon={<Clock className="size-6" />}
                title={t("ops.leads.emptyTitle", { day })}
                text={t("ops.leads.emptyText")}
                action={
                  <div className="flex items-center gap-2">
                    {leadsTask ? (
                      <Button
                        variant="primary"
                        size="sm"
                        loading={runningScout}
                        icon={<Play className="size-3.5" />}
                        onClick={() => void handleRunScout()}
                      >
                        {t("ops.leads.runScoutNow")}
                      </Button>
                    ) : null}
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<Settings className="size-3.5" />}
                      onClick={() => void navigate({ to: "/automations" })}
                    >
                      {t("ops.leads.manageSchedule")}
                    </Button>
                  </div>
                }
              />
            </div>
          ) : (
            <div className="flex flex-col">
              {filteredLeads.map((lead) => {
                const isSelected = lead.id === effectiveSelectedLeadId
                const snippet =
                  lead.visualAngle || lead.composerPrompt || lead.commentDraft
                const initials = (lead.platform || lead.productName || "?")
                  .slice(0, 2)
                  .toUpperCase()
                return (
                  <div
                    key={lead.id}
                    className="border-b border-border/45 py-0.5 last:border-b-0"
                  >
                    <div
                      role="button"
                      tabIndex={0}
                      aria-pressed={isSelected}
                      onClick={() => setSelectedLeadId(lead.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault()
                          setSelectedLeadId(lead.id)
                        }
                      }}
                      className={cn(
                        "flex min-h-[56px] cursor-pointer items-center gap-3 rounded-[10px] px-2.5 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-1",
                        isSelected
                          ? "bg-foreground/[0.05]"
                          : "hover:bg-foreground/[0.03]",
                        lead.skipped && "opacity-60",
                      )}
                    >
                      <span
                        aria-hidden="true"
                        className="grid size-[22px] shrink-0 place-items-center rounded-[6px] bg-background text-[9px] font-semibold tracking-tight text-muted-foreground shadow-[0_0_0_0.5px_rgba(0,0,0,0.09),0_1px_1.5px_rgba(0,0,0,0.06)]"
                      >
                        {initials}
                      </span>
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="truncate text-[13px] font-medium text-foreground">
                              {lead.productName}
                            </span>
                            {lead.platform ? (
                              <span className="shrink-0 text-[11.5px] text-muted-foreground/75">
                                {lead.platform}
                              </span>
                            ) : null}
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            {lead.videoCreated ? (
                              <Badge tone="neutral" dot>
                                {t("automations.lead.statusVideo")}
                              </Badge>
                            ) : null}
                            {lead.commented ? (
                              <Badge tone="success" dot>
                                {t("automations.lead.statusCommented")}
                              </Badge>
                            ) : null}
                            {lead.skipped ? (
                              <Badge tone="neutral">
                                {t("automations.lead.statusSkipped")}
                              </Badge>
                            ) : null}
                          </div>
                        </div>
                        {snippet ? (
                          <p className="line-clamp-1 text-[12px] text-muted-foreground">
                            {snippet}
                          </p>
                        ) : null}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

      {/* Right Persistent Inspector: Focused Reply & Video Workbench */}
      <StudioSidePanelPortal fallbackClassName="lg:w-[400px] xl:w-[430px]">
        {!selectedLead ? (
          <div className="flex flex-1 items-center justify-center p-6">
            <EmptyState
              icon={<Clock className="size-6" />}
              title={t("ops.leads.selectLeadHint")}
            />
          </div>
        ) : (
          <div
            className={cn(
              "flex min-h-0 flex-1 flex-col overflow-hidden",
              selectedLead.skipped && "opacity-80",
            )}
          >
            {/* Sticky Inspector Header */}
            <div className="flex shrink-0 items-start justify-between gap-2 border-b border-border/45 px-5 py-3.5">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="truncate text-[13px] font-medium text-foreground">
                    {selectedLead.platform
                      ? `${selectedLead.productName} · ${selectedLead.platform}`
                      : `${selectedLead.productName} · ${t("ops.leads.replyWorkbenchTitle")}`}
                  </h3>
                  {selectedLead.videoCreated ? (
                    <Badge tone="neutral" dot>
                      {t("automations.lead.statusVideo")}
                    </Badge>
                  ) : null}
                  {selectedLead.commented ? (
                    <Badge tone="success" dot>
                      {t("automations.lead.statusCommented")}
                    </Badge>
                  ) : null}
                  {selectedLead.skipped ? (
                    <Badge tone="neutral">
                      {t("automations.lead.statusSkipped")}
                    </Badge>
                  ) : null}
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-muted-foreground">
                  <a
                    href={selectedLead.postUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 hover:text-foreground hover:underline"
                  >
                    <ExternalLink className="size-3" />
                    <span>{t("automations.actions.openPost")}</span>
                  </a>
                  {selectedLead.websiteUrl ? (
                    <a
                      href={selectedLead.websiteUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 hover:text-foreground hover:underline"
                    >
                      <Globe className="size-3" />
                      <span>{t("automations.actions.openWebsite")}</span>
                    </a>
                  ) : null}
                  {typeof selectedLead.commentCount === "number" ? (
                    <span className="tabular-nums">
                      {t("automations.lead.commentsCount", {
                        count: selectedLead.commentCount,
                      })}
                    </span>
                  ) : null}
                  {selectedLead.publishedAt ? (
                    <span>{selectedLead.publishedAt}</span>
                  ) : null}
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-0.5">
                <IconButton
                  variant="ghost"
                  size="sm"
                  disabled={selectedIdx <= 0}
                  icon={<ChevronLeft className="size-4" />}
                  label={t("ops.leads.prevLead")}
                  onClick={() => {
                    const prev = filteredLeads[selectedIdx - 1]
                    if (prev) setSelectedLeadId(prev.id)
                  }}
                />
                <IconButton
                  variant="ghost"
                  size="sm"
                  disabled={selectedIdx >= filteredLeads.length - 1}
                  icon={<ChevronRight className="size-4" />}
                  label={t("ops.leads.nextLead")}
                  onClick={() => {
                    const next = filteredLeads[selectedIdx + 1]
                    if (next) setSelectedLeadId(next.id)
                  }}
                />
              </div>
            </div>

            {/* Scrollable Context & Editor */}
            <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-5 py-4">
              {selectedLead.visualAngle || selectedLead.composerPrompt ? (
                <dl className="flex flex-col gap-3 rounded-[10px] bg-foreground/[0.025] px-3.5 py-3 text-[12px] leading-relaxed">
                  {selectedLead.visualAngle ? (
                    <div className="flex flex-col gap-0.5">
                      <dt className="text-[11.5px] font-medium text-muted-foreground/70">
                        {t("ops.leads.sourceContext")}
                      </dt>
                      <dd className="text-foreground/90">{selectedLead.visualAngle}</dd>
                    </div>
                  ) : null}
                  {selectedLead.composerPrompt ? (
                    <div
                      className={cn(
                        "flex flex-col gap-0.5",
                        selectedLead.visualAngle && "border-t border-border/45 pt-2.5",
                      )}
                    >
                      <dt className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-muted-foreground/70">
                        <Clapperboard className="size-3.5 shrink-0" />
                        <span>{t("ops.leads.videoPitch")}</span>
                      </dt>
                      <dd className="text-muted-foreground">{selectedLead.composerPrompt}</dd>
                    </div>
                  ) : null}
                </dl>
              ) : null}

              <div className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11.5px] font-medium text-muted-foreground/70">
                    {t("ops.leads.replyWorkbenchTitle")}
                  </span>
                  <SegmentedControl<ReplyTone>
                    size="sm"
                    variant="tray"
                    value={activeTone}
                    onChange={(tone) => handleToneChange(selectedLead, tone)}
                    options={[
                      { value: "original", label: t("ops.leads.toneOriginal") },
                      { value: "concise", label: t("ops.leads.toneConcise") },
                      { value: "warm", label: t("ops.leads.toneWarm") },
                    ]}
                  />
                </div>
                <TextArea
                  label={t("ops.leads.replyDraftLabel")}
                  minRows={5}
                  maxRows={12}
                  value={activeDraftText}
                  onChange={(e) =>
                    setDraftEdits((prev) => ({
                      ...prev,
                      [selectedLead.id]: e.target.value,
                    }))
                  }
                />
              </div>

              {selectedLead.commentUrl || selectedLead.notes ? (
                <div className="flex flex-wrap items-center gap-2 border-t border-border/45 pt-3.5 text-[12px] text-muted-foreground">
                  {selectedLead.commentUrl ? (
                    <a
                      href={selectedLead.commentUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-foreground/80 hover:underline"
                    >
                      <ExternalLink className="size-3" />
                      <span className="truncate">{selectedLead.commentUrl}</span>
                    </a>
                  ) : null}
                  {selectedLead.notes ? <span>· {selectedLead.notes}</span> : null}
                </div>
              ) : null}
            </div>

            {/* Sticky Action Footer */}
            <div className="flex shrink-0 flex-col gap-2 border-t border-border/45 px-5 py-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  variant="primary"
                  size="sm"
                  loading={openingReplyLeadId === selectedLead.id}
                  icon={<ExternalLink className="size-3.5" />}
                  onClick={() => void handleOpenLeadReply(selectedLead, activeDraftText)}
                >
                  {t("ops.leads.openAndPrefill")}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  loading={creatingLeadId === selectedLead.id}
                  icon={<Clapperboard className="size-3.5" />}
                  onClick={() => void handleStartVideo(selectedLead)}
                >
                  {selectedLead.projectId
                    ? t("automations.actions.openProject")
                    : t("automations.actions.startVideo")}
                </Button>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<Check className="size-3.5" />}
                    onClick={() => openCommentModal(selectedLead, activeDraftText)}
                  >
                    {selectedLead.commented
                      ? t("automations.actions.editComment")
                      : t("automations.actions.markCommented")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<Copy className="size-3.5" />}
                    onClick={() => void handleCopyDraft(activeDraftText)}
                  >
                    {t("ops.leads.copyDraft")}
                  </Button>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void handleToggleSkip(selectedLead)}
                >
                  {selectedLead.skipped
                    ? t("automations.actions.unskip")
                    : t("automations.actions.skip")}
                </Button>
              </div>
            </div>
          </div>
        )}
      </StudioSidePanelPortal>

      {/* Mark Commented Dialog */}
      <Dialog
        open={Boolean(commentLead)}
        onOpenChange={(open) => {
          if (!open) setCommentLead(null)
        }}
        title={t("automations.lead.commentDialogTitle")}
        closeLabel={t("common.close")}
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setCommentLead(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={savingComment}
              onClick={() => void handleSaveCommentLog()}
            >
              {t("common.save")}
            </Button>
          </div>
        }
      >
        <div className="flex flex-col gap-4">
          <TextArea
            label={t("automations.lead.actualCommentLabel")}
            optional
            minRows={3}
            value={actualComment}
            onChange={(e) => setActualComment(e.target.value)}
            placeholder={t("automations.lead.actualCommentPlaceholder")}
          />
          <TextField
            label={t("automations.lead.commentUrlLabel")}
            optional
            value={commentUrl}
            onChange={(e) => setCommentUrl(e.target.value)}
            placeholder={t("automations.lead.commentUrlPlaceholder")}
          />
          <TextArea
            label={t("automations.lead.notesLabel")}
            optional
            minRows={2}
            value={commentNotes}
            onChange={(e) => setCommentNotes(e.target.value)}
            placeholder={t("automations.lead.notesPlaceholder")}
          />
        </div>
      </Dialog>
    </div>
  )
}
