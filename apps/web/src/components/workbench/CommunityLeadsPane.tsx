import { useCallback, useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { ExtensionInstallDisclosure } from "@/components/automations/ExtensionInstallDisclosure"
import { Badge } from "@/components/ui/badge-clean"
import { Button } from "@/components/ui/button-clean"
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card-clean"
import { EmptyState } from "@/components/ui/empty-state-clean"
import {
  Check,
  ChevronDown,
  Clapperboard,
  Copy,
  ExternalLink,
  Globe,
  LogIn,
  Play,
  RefreshCw,
} from "@/components/ui/icons"
import { Spinner } from "@/components/ui/spinner-clean"
import {
  desktopBridge,
  type DesktopAutomationPlatform,
  type DesktopCommunityBrowserStatus,
  type DesktopCommunityPlatform,
  type DesktopLeadRecord,
} from "@/lib/desktop"
import { cn } from "@/lib/utils"
import { useWorkbench } from "./WorkbenchContext"

function detectReplyPlatform(
  url: string,
  platformHint?: string,
): DesktopCommunityPlatform | null {
  const lowerUrl = url.toLowerCase()
  if (lowerUrl.includes("youtube.com") || lowerUrl.includes("youtu.be")) return "youtube"
  if (lowerUrl.includes("x.com") || lowerUrl.includes("twitter.com")) return "x"
  const p = (platformHint ?? "").toLowerCase()
  if (p === "youtube") return "youtube"
  if (p === "x" || p === "twitter") return "x"
  return null
}

export function CommunityLeadsPane({
  runId,
  taskId,
  platform,
  needsLoginPlatform,
}: {
  runId: string
  taskId?: string
  platform?: DesktopAutomationPlatform
  needsLoginPlatform?: DesktopCommunityPlatform
}) {
  const { t } = useTranslation()
  const { citeText, projectId } = useWorkbench()
  const bridge = desktopBridge()
  const [leads, setLeads] = useState<DesktopLeadRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [browserStatus, setBrowserStatus] = useState<DesktopCommunityBrowserStatus | null>(null)
  const [extGuideOpen, setExtGuideOpen] = useState(false)
  const [openingLeadId, setOpeningLeadId] = useState<string | null>(null)
  const [rerunning, setRerunning] = useState(false)

  const load = useCallback(async () => {
    if (!bridge?.leads) {
      setLoading(false)
      return
    }
    try {
      const [list, bStatus] = await Promise.all([
        bridge.leads.listByRun ? bridge.leads.listByRun(runId) : bridge.leads.list(),
        bridge.browser?.getStatus().catch(() => null) ?? Promise.resolve(null),
      ])
      setLeads(list)
      setBrowserStatus(bStatus)
    } finally {
      setLoading(false)
    }
  }, [bridge, runId])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    const unsubAuto = bridge?.automations?.onRunEvent((ev) => {
      if (ev.type === "finished" && ev.run.id === runId) {
        void load()
      }
    })
    const unsubBrowser = bridge?.browser?.onChanged((next) => {
      setBrowserStatus(next)
    })
    return () => {
      unsubAuto?.()
      unsubBrowser?.()
    }
  }, [bridge, load, runId])

  const handleOpenLogin = async (target: DesktopCommunityPlatform) => {
    if (!bridge?.browser) return
    try {
      const next = await bridge.browser.openLogin(target)
      setBrowserStatus(next)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    }
  }

  const handleToggleExtGuide = () => {
    setExtGuideOpen((prev) => !prev)
  }

  const handleRerunTask = async () => {
    if (!taskId || !bridge?.automations) return
    setRerunning(true)
    try {
      await bridge.automations.runNow(taskId)
      toast.success(t("automations.community.rerunStarted"))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setRerunning(false)
    }
  }

  const handleOpenReplyInBrowser = async (lead: DesktopLeadRecord) => {
    const replyPlatform = detectReplyPlatform(lead.postUrl, lead.platform)
    if (replyPlatform && bridge?.browser) {
      setOpeningLeadId(lead.id)
      try {
        const res = await bridge.browser.openReply({
          platform: replyPlatform,
          url: lead.postUrl,
          commentDraft: lead.commentDraft,
        })
        if (res.via === "extension") {
          toast.success(t("automations.community.replyOpenedExtension"))
        } else if (res.via === "external") {
          toast.success(t("automations.community.replyOpenedExternal"))
        } else {
          toast.success(t("automations.community.replyOpenedToast"))
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
      } finally {
        setOpeningLeadId(null)
      }
      return
    }
    try {
      await navigator.clipboard.writeText(lead.commentDraft)
      window.open(lead.postUrl, "_blank", "noopener,noreferrer")
      toast.success(t("automations.actions.copiedDraft"))
    } catch {
      toast.error(t("common.requestFailed"))
    }
  }

  const handleFillComposer = async (lead: DesktopLeadRecord) => {
    const parts = [lead.composerPrompt.trim()]
    if (lead.postUrl && !lead.composerPrompt.includes(lead.postUrl)) {
      parts.push(`Reference: ${lead.postUrl}`)
    }
    if (lead.websiteUrl && !lead.composerPrompt.includes(lead.websiteUrl)) {
      parts.push(`Website: ${lead.websiteUrl}`)
    }
    const text = parts.filter(Boolean).join("\n\n")
    citeText(text)
    if (bridge?.leads) {
      const updated = await bridge.leads.update(lead.id, {
        videoCreated: true,
        projectId,
        skipped: false,
      })
      if (updated) {
        setLeads((prev) => prev.map((item) => (item.id === updated.id ? updated : item)))
      }
    }
    toast.success(t("automations.community.prefilledInComposer"))
  }

  const handleToggleCommented = async (lead: DesktopLeadRecord) => {
    if (!bridge?.leads) return
    const updated = await bridge.leads.update(lead.id, {
      commented: !lead.commented,
      skipped: false,
    })
    if (updated) {
      setLeads((prev) => prev.map((item) => (item.id === updated.id ? updated : item)))
    }
  }

  const handleToggleSkip = async (lead: DesktopLeadRecord) => {
    if (!bridge?.leads) return
    const updated = await bridge.leads.update(lead.id, { skipped: !lead.skipped })
    if (updated) {
      setLeads((prev) => prev.map((item) => (item.id === updated.id ? updated : item)))
    }
  }

  const handleCopyDraft = async (lead: DesktopLeadRecord) => {
    try {
      await navigator.clipboard.writeText(lead.commentDraft)
      toast.success(t("automations.actions.copiedDraft"))
    } catch {
      toast.error(t("common.requestFailed"))
    }
  }

  const loginPlatform = needsLoginPlatform ?? (platform === "x" && browserStatus && !browserStatus.x.signedIn ? "x" : undefined)
  const loginPlatformLabel = loginPlatform === "youtube" ? "YouTube" : loginPlatform === "x" ? "X" : ""
  const loginSatisfied =
    loginPlatform === "youtube"
      ? Boolean(browserStatus?.youtube.signedIn)
      : loginPlatform === "x"
        ? Boolean(browserStatus?.x.signedIn)
        : false

  return (
    <div className="rookie-semantic-badges flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
      <div className="flex flex-col gap-3">
        {loginPlatform ? (
          <Card>
            <CardHeader
              title={
                <span className="flex items-center gap-2">
                  <span>{t("automations.community.loginCardTitle", { platform: loginPlatformLabel })}</span>
                  <Badge tone={loginSatisfied ? "success" : "warning"} dot>
                    {loginSatisfied
                      ? t("automations.browser.signedIn")
                      : t("automations.browser.signedOut")}
                  </Badge>
                </span>
              }
              description={t("automations.community.loginCardDesc", { platform: loginPlatformLabel })}
            />
            {!browserStatus?.extensionConnected ? (
              <ExtensionInstallDisclosure
                open={extGuideOpen}
                extensionPath={browserStatus?.extensionPath}
                connected={Boolean(browserStatus?.extensionConnected)}
                onAutoCollapse={() => setExtGuideOpen(false)}
                className={cn("px-4", extGuideOpen && "pb-3")}
              />
            ) : null}
            <CardFooter className="flex flex-wrap items-center gap-2">
              {!browserStatus?.extensionConnected && bridge?.browser?.installExtension ? (
                <Button
                  variant={loginSatisfied ? "secondary" : "primary"}
                  size="sm"
                  icon={
                    <ChevronDown
                      className={cn(
                        "size-3.5 transition-transform duration-200",
                        extGuideOpen && "rotate-180",
                      )}
                    />
                  }
                  onClick={handleToggleExtGuide}
                >
                  {t("automations.browser.installExt")}
                </Button>
              ) : null}
              <Button
                variant={
                  loginSatisfied || (!browserStatus?.extensionConnected && Boolean(bridge?.browser?.installExtension))
                    ? "secondary"
                    : "primary"
                }
                size="sm"
                icon={<LogIn className="size-3.5" />}
                onClick={() => void handleOpenLogin(loginPlatform)}
              >
                {t("automations.browser.builtinLogin", { platform: loginPlatformLabel })}
              </Button>
              {taskId ? (
                <Button
                  variant={loginSatisfied ? "primary" : "secondary"}
                  size="sm"
                  loading={rerunning}
                  icon={<Play className="size-3.5" />}
                  onClick={() => void handleRerunTask()}
                >
                  {t("automations.community.rerunNow")}
                </Button>
              ) : null}
            </CardFooter>
          </Card>
        ) : null}

        {loading ? (
          <div className="flex items-center justify-center py-12">
            <Spinner size={18} />
          </div>
        ) : leads.length === 0 ? (
          !loginPlatform ? (
            <EmptyState
              icon={<Globe className="size-6" />}
              title={t("automations.community.emptyTitle")}
              text={t("automations.community.emptyText")}
              action={
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<RefreshCw className="size-3.5" />}
                  onClick={() => void load()}
                >
                  {t("automations.community.refresh")}
                </Button>
              }
            />
          ) : null
        ) : (
          leads.map((lead) => {
            const replyPlatform = detectReplyPlatform(lead.postUrl, lead.platform)
            return (
              <Card key={lead.id} className={cn(lead.skipped && "opacity-60")}>
                <CardHeader
                  title={
                    <span className="flex flex-wrap items-center gap-1.5">
                      <span className="break-words">{lead.productName}</span>
                      {lead.platform ? <Badge tone="neutral">{lead.platform}</Badge> : null}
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
                    </span>
                  }
                  description={
                    <a
                      href={lead.postUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 hover:text-foreground hover:underline"
                    >
                      <ExternalLink className="size-3" />
                      <span className="truncate">{lead.postUrl}</span>
                    </a>
                  }
                />

                <CardContent className="flex flex-col gap-2.5">
                  {lead.visualAngle ? (
                    <div className="rounded-lg bg-muted/50 px-2.5 py-2 text-xs leading-relaxed text-foreground/90">
                      <span className="mr-1 font-medium text-muted-foreground">
                        {t("automations.lead.visualAngle")}:
                      </span>
                      {lead.visualAngle}
                    </div>
                  ) : null}

                  <div className="rounded-lg border border-subtle bg-background/70 p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-muted-foreground">
                        {t("automations.lead.commentDraft")}
                      </span>
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={<Copy className="size-3" />}
                        onClick={() => void handleCopyDraft(lead)}
                      >
                        {t("automations.actions.copyDraft")}
                      </Button>
                    </div>
                    <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-foreground">
                      {lead.commentDraft}
                    </p>
                  </div>
                </CardContent>

                <CardFooter className="flex flex-wrap items-center gap-1.5">
                  <Button
                    variant="primary"
                    size="sm"
                    loading={openingLeadId === lead.id}
                    icon={<ExternalLink className="size-3.5" />}
                    onClick={() => void handleOpenReplyInBrowser(lead)}
                  >
                    {replyPlatform
                      ? t("automations.community.openAndPrefill")
                      : t("automations.actions.openPost")}
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<Clapperboard className="size-3.5" />}
                    onClick={() => void handleFillComposer(lead)}
                  >
                    {t("automations.community.fillComposer")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<Check className="size-3.5" />}
                    onClick={() => void handleToggleCommented(lead)}
                  >
                    {lead.commented
                      ? t("automations.lead.statusCommented")
                      : t("automations.actions.markCommented")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void handleToggleSkip(lead)}
                  >
                    {lead.skipped ? t("automations.actions.unskip") : t("automations.actions.skip")}
                  </Button>
                </CardFooter>
              </Card>
            )
          })
        )}
      </div>
    </div>
  )
}
