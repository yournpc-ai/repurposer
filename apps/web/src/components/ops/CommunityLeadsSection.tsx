import { useCallback, useEffect, useMemo, useState } from "react"
import { useNavigate } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge-clean"
import { Button } from "@/components/ui/button-clean"
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card-clean"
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

export function CommunityLeadsSection({ onSummaryChange }: CommunityLeadsSectionProps) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const bridge = desktopBridge()

  const [day, setDay] = useState<string>(() => formatLocalDay())
  const [leadFilter, setLeadFilter] = useState<LeadFilter>("all")
  const [leads, setLeads] = useState<DesktopLeadRecord[]>([])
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

  const handleCopyDraft = async (lead: DesktopLeadRecord) => {
    try {
      await navigator.clipboard.writeText(lead.commentDraft)
      toast.success(t("ops.leads.copiedDraft"))
    } catch {
      toast.error(t("common.requestFailed"))
    }
  }

  const handleOpenLeadReply = async (lead: DesktopLeadRecord) => {
    const replyPlatform = detectReplyPlatform(lead.postUrl)
    if (replyPlatform && bridge?.browser) {
      setOpeningReplyLeadId(lead.id)
      try {
        const res = await bridge.browser.openReply({
          platform: replyPlatform,
          url: lead.postUrl,
          commentDraft: lead.commentDraft,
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
    await handleCopyDraft(lead)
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
    try {
      const updated = await bridge.leads.update(lead.id, { skipped: !lead.skipped })
      if (updated) {
        setLeads((prev) => prev.map((l) => (l.id === updated.id ? updated : l)))
        void refreshLeads(day)
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    }
  }

  const openCommentModal = (lead: DesktopLeadRecord) => {
    setCommentLead(lead)
    setActualComment(lead.actualComment ?? lead.commentDraft)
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
      <EmptyState
        icon={<Clock className="size-6" />}
        title={t("ops.leads.title")}
        text={t("ops.leads.desktopOnly")}
      />
    )
  }

  const isToday = day === formatLocalDay()

  return (
    <div className="flex flex-col gap-5">
      {/* Section Header & Date Selector */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold tracking-tight text-foreground">
            {t("ops.leads.title")}
          </h2>
          <p className="mt-0.5 text-[13px] text-muted-foreground">
            {t("ops.leads.subtitle")}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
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

      {/* Daily Summary KPI Bar */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { key: "leads", label: t("automations.stats.leads"), value: summary.leads },
          { key: "videos", label: t("automations.stats.videos"), value: summary.videos },
          { key: "commented", label: t("automations.stats.commented"), value: summary.comments },
          { key: "skipped", label: t("automations.stats.skipped"), value: summary.skipped },
        ].map((stat) => (
          <Card key={stat.key} className="gap-1">
            <span className="text-xs text-muted-foreground">{stat.label}</span>
            <span className="text-2xl font-semibold tracking-tight text-foreground">
              {stat.value}
            </span>
          </Card>
        ))}
      </div>

      {/* Filter Pills */}
      <SegmentedControl<LeadFilter>
        size="sm"
        variant="underline"
        value={leadFilter}
        onChange={setLeadFilter}
        options={(["all", "pending", "videos", "commented", "skipped"] as const).map((f) => ({
          value: f,
          label: t(`automations.filters.${f}`),
        }))}
      />

      {/* Leads List */}
      {!loading && filteredLeads.length === 0 ? (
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
      ) : (
        <div className="flex flex-col gap-3">
          {filteredLeads.map((lead) => (
            <Card key={lead.id} className={cn(lead.skipped && "opacity-60")}>
              <CardHeader
                title={
                  <span className="flex flex-wrap items-center gap-2">
                    <span>{lead.productName}</span>
                    {lead.platform ? (
                      <Badge tone="neutral">{lead.platform}</Badge>
                    ) : null}
                    {lead.videoCreated ? (
                      <Badge tone="info" dot>
                        {t("automations.lead.statusVideo")}
                      </Badge>
                    ) : null}
                    {lead.commented ? (
                      <Badge tone="success" dot>
                        {t("automations.lead.statusCommented")}
                      </Badge>
                    ) : null}
                    {lead.skipped ? (
                      <Badge tone="neutral">{t("automations.lead.statusSkipped")}</Badge>
                    ) : null}
                  </span>
                }
                description={
                  <span className="flex flex-wrap items-center gap-3">
                    <a
                      href={lead.postUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 hover:text-foreground hover:underline"
                    >
                      <ExternalLink className="size-3" />
                      <span>{t("automations.actions.openPost")}</span>
                    </a>
                    {lead.websiteUrl ? (
                      <a
                        href={lead.websiteUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 hover:text-foreground hover:underline"
                      >
                        <Globe className="size-3" />
                        <span>{t("automations.actions.openWebsite")}</span>
                      </a>
                    ) : null}
                    {typeof lead.commentCount === "number" ? (
                      <span>
                        {t("automations.lead.commentsCount", { count: lead.commentCount })}
                      </span>
                    ) : null}
                    {lead.publishedAt ? <span>{lead.publishedAt}</span> : null}
                  </span>
                }
                action={
                  <Button
                    variant={lead.projectId ? "secondary" : "primary"}
                    size="sm"
                    loading={creatingLeadId === lead.id}
                    icon={<Clapperboard className="size-3.5" />}
                    onClick={() => void handleStartVideo(lead)}
                  >
                    {lead.projectId
                      ? t("automations.actions.openProject")
                      : t("automations.actions.startVideo")}
                  </Button>
                }
              />

              <CardContent className="flex flex-col gap-3">
                {lead.visualAngle ? (
                  <div className="rounded-lg bg-muted/50 px-3 py-2 text-[13px] text-foreground/90">
                    <span className="mr-1.5 text-[11px] font-medium text-muted-foreground">
                      {t("automations.lead.visualAngle")}:
                    </span>
                    {lead.visualAngle}
                  </div>
                ) : null}

                <div className="rounded-lg border border-subtle bg-background/70 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-muted-foreground">
                      {t("automations.lead.commentDraft")}
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={<Copy className="size-3.5" />}
                      onClick={() => void handleCopyDraft(lead)}
                    >
                      {t("ops.leads.copyDraft")}
                    </Button>
                  </div>
                  <p className="mt-1.5 whitespace-pre-wrap text-[13px] leading-relaxed text-foreground">
                    {lead.commentDraft}
                  </p>
                </div>
              </CardContent>

              <CardFooter className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  {lead.commentUrl ? (
                    <a
                      href={lead.commentUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-foreground/80 hover:underline"
                    >
                      <ExternalLink className="size-3" />
                      <span>{lead.commentUrl}</span>
                    </a>
                  ) : null}
                  {lead.notes ? <span>· {lead.notes}</span> : null}
                </div>

                <div className="ml-auto flex flex-wrap items-center gap-1.5">
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={openingReplyLeadId === lead.id}
                    icon={<ExternalLink className="size-3.5" />}
                    onClick={() => void handleOpenLeadReply(lead)}
                  >
                    {t("ops.leads.openAndPrefill")}
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<Check className="size-3.5" />}
                    onClick={() => openCommentModal(lead)}
                  >
                    {lead.commented
                      ? t("automations.actions.editComment")
                      : t("automations.actions.markCommented")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void handleToggleSkip(lead)}
                  >
                    {lead.skipped
                      ? t("automations.actions.unskip")
                      : t("automations.actions.skip")}
                  </Button>
                </div>
              </CardFooter>
            </Card>
          ))}
        </div>
      )}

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
