"use client"

import { lazy, Suspense, useEffect, useId, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge-clean"
import { Button } from "@/components/ui/button-clean"
import { Checkbox } from "@/components/ui/checkbox-clean"
import { Dialog } from "@/components/ui/dialog-clean"
import {
  AlertCircle,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  Layers,
  LayoutGrid,
} from "@/components/ui/icons"
import { SegmentedControl } from "@/components/ui/segmented-control-clean"
import { Select } from "@/components/ui/select-clean"
import { TextArea } from "@/components/ui/text-area-clean"
import { TextField } from "@/components/ui/text-field-clean"
import { Tooltip } from "@/components/ui/tooltip-clean"
import {
  createOrUpdateTemplate,
  TemplatePublishError,
  type CompositionTemplateSummary,
  type TemplateBlockingIssue,
  type TemplateVisibility,
} from "@/lib/templates"
import { cn } from "@/lib/utils"

const LazySlotPreviewDialog = lazy(() =>
  import("@/components/skills/SlotPreviewDialog").then((m) => ({
    default: m.SlotPreviewDialog,
  })),
)

const SYNC_NONE = "__none__"
const CJK_RE = /[\u3400-\u9fff]/

export interface PublishTemplateActionProps {
  compositionVersionId: string
  defaultName?: string | null
  videoClipIds?: string[]
  linkedTemplate?: CompositionTemplateSummary | null
  tourId?: string
  onPublished?: (template: CompositionTemplateSummary) => void
}

export function PublishTemplateAction({
  compositionVersionId,
  defaultName,
  videoClipIds = [],
  linkedTemplate = null,
  tourId,
  onPublished,
}: PublishTemplateActionProps) {
  const { t, i18n } = useTranslation()
  const formId = useId()
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? "").startsWith("zh")

  const isOverwrite = Boolean(linkedTemplate)
  const [open, setOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [published, setPublished] = useState<CompositionTemplateSummary | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [blockingIssues, setBlockingIssues] = useState<TemplateBlockingIssue[]>([])
  const [slotPreviewOpen, setSlotPreviewOpen] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)

  const [name, setName] = useState("")
  const [nameZh, setNameZh] = useState("")
  const [slug, setSlug] = useState("")
  const [description, setDescription] = useState("")
  const [visibility, setVisibility] = useState<TemplateVisibility>("private")
  const [durationSyncSlot, setDurationSyncSlot] = useState<string>(SYNC_NONE)
  const [includeSampleCopy, setIncludeSampleCopy] = useState(false)

  const syncSlotChoices = useMemo(() => {
    const merged = new Set<string>(videoClipIds)
    for (const cid of linkedTemplate?.video_slots ?? []) merged.add(cid)
    if (linkedTemplate?.duration_sync_slot) merged.add(linkedTemplate.duration_sync_slot)
    return Array.from(merged)
  }, [videoClipIds, linkedTemplate])

  useEffect(() => {
    if (!open) return
    setPublished(null)
    setErrorMessage(null)
    setBlockingIssues([])
    if (linkedTemplate) {
      setName(linkedTemplate.name || defaultName || "")
      setNameZh(linkedTemplate.name_zh || "")
      setSlug(linkedTemplate.slug || "")
      setDescription(linkedTemplate.description || "")
      setVisibility(linkedTemplate.visibility === "public" ? "public" : "private")
      setDurationSyncSlot(linkedTemplate.duration_sync_slot || SYNC_NONE)
      setIncludeSampleCopy(Boolean(linkedTemplate.include_public_sample_copy))
      setAdvancedOpen(true)
    } else {
      const rawDefault = defaultName?.trim() || ""
      if (CJK_RE.test(rawDefault)) {
        setNameZh(rawDefault)
        setName("")
      } else {
        setName(rawDefault)
        setNameZh("")
      }
      setSlug("")
      setDescription("")
      setVisibility("private")
      const autoSync = syncSlotChoices.includes("final_video") ? "final_video" : SYNC_NONE
      setDurationSyncSlot(autoSync)
      setIncludeSampleCopy(false)
      setAdvancedOpen(false)
    }
  }, [open, linkedTemplate, defaultName, syncSlotChoices])

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    setSubmitting(true)
    setErrorMessage(null)
    setBlockingIssues([])
    try {
      const resolvedName = name.trim() || nameZh.trim() || undefined
      const saved = await createOrUpdateTemplate({
        composition_version_id: compositionVersionId,
        template_id: linkedTemplate?.id ?? null,
        name: resolvedName,
        name_zh: nameZh.trim() || null,
        slug: slug.trim() || undefined,
        description: description.trim() || null,
        visibility,
        include_public_sample_copy: visibility === "public" ? includeSampleCopy : false,
        duration_sync_slot: durationSyncSlot === SYNC_NONE ? "" : durationSyncSlot,
      })
      setPublished(saved)
      onPublished?.(saved)
      const displayName = isZh ? saved.name_zh || saved.name : saved.name
      toast.success(
        t(
          isOverwrite
            ? "workbench.templatePublish.updatedToast"
            : "workbench.templatePublish.savedToast",
          { name: displayName },
        ),
      )
    } catch (err) {
      if (err instanceof TemplatePublishError) {
        setErrorMessage(err.message)
        setBlockingIssues(err.blockingIssues)
      } else {
        setErrorMessage(
          err instanceof Error ? err.message : t("workbench.templatePublish.failed"),
        )
      }
    } finally {
      setSubmitting(false)
    }
  }

  const triggerLabel = t(
    isOverwrite
      ? "workbench.templatePublish.updateAction"
      : "workbench.templatePublish.saveAction",
  )

  const nameEnField = (
    <TextField
      size="md"
      label={t(
        isZh
          ? "workbench.templatePublish.nameEnOptionalLabel"
          : "workbench.templatePublish.nameEnLabel",
      )}
      value={name}
      onChange={(e) => setName(e.target.value)}
      placeholder={t("workbench.templatePublish.nameEnPlaceholder")}
      required={!isZh && !nameZh.trim()}
    />
  )

  const nameZhField = (
    <TextField
      size="md"
      label={t("workbench.templatePublish.nameZhLabel")}
      optional={!isZh}
      value={nameZh}
      onChange={(e) => setNameZh(e.target.value)}
      placeholder={t("workbench.templatePublish.nameZhPlaceholder")}
      required={isZh && !name.trim()}
    />
  )

  const advancedSummary =
    durationSyncSlot !== SYNC_NONE
      ? t("workbench.templatePublish.advancedSummarySync", { slot: durationSyncSlot })
      : t("workbench.templatePublish.advancedSummaryDefault")

  const dialogFooter = published ? (
    <>
      <Button
        size="sm"
        variant="secondary"
        icon={<Layers className="size-3.5" />}
        onClick={() => setSlotPreviewOpen(true)}
      >
        {t("workbench.templatePublish.viewSlotsAction")}
      </Button>
      <a href="/assets?tab=skills" className="inline-flex">
        <Button
          type="button"
          size="sm"
          variant="secondary"
          icon={<ArrowUpRight className="size-3.5" />}
        >
          {t("workbench.templatePublish.openLibraryAction")}
        </Button>
      </a>
      <Button size="sm" variant="primary" onClick={() => setOpen(false)}>
        {t("common.done")}
      </Button>
    </>
  ) : (
    <>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        disabled={submitting}
        onClick={() => setOpen(false)}
      >
        {t("common.cancel")}
      </Button>
      <Button
        type="submit"
        form={formId}
        size="sm"
        variant="primary"
        loading={submitting}
      >
        {submitting
          ? t("workbench.templatePublish.submitting")
          : t(
              isOverwrite
                ? "workbench.templatePublish.submitUpdate"
                : "workbench.templatePublish.submitSave",
            )}
      </Button>
    </>
  )

  return (
    <>
      <Tooltip
        content={t(
          isOverwrite
            ? "workbench.templatePublish.updateTitle"
            : "workbench.templatePublish.saveTitle",
        )}
        side="bottom"
        delay={250}
      >
        <Button
          size="sm"
          variant={isOverwrite ? "secondary" : "ghost"}
          icon={<LayoutGrid className="size-3.5" />}
          data-tour={tourId}
          onClick={() => setOpen(true)}
        >
          {triggerLabel}
        </Button>
      </Tooltip>

      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next && !submitting) setOpen(false)
        }}
        title={t(
          isOverwrite
            ? "workbench.templatePublish.updateTitle"
            : "workbench.templatePublish.saveTitle",
        )}
        description={t(
          isOverwrite
            ? "workbench.templatePublish.updateDescription"
            : "workbench.templatePublish.saveDescription",
        )}
        closeLabel={t("common.close")}
        width={520}
        footer={dialogFooter}
      >
        {published ? (
          <div className="flex items-start gap-3 rounded-lg border border-subtle bg-muted p-3.5">
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" />
            <div className="min-w-0 flex-1 space-y-1.5 text-xs">
              <div className="text-sm font-medium text-foreground">
                {isZh ? published.name_zh || published.name : published.name}
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
                <Badge tone="neutral" size="sm">
                  {published.aspect}
                </Badge>
                <Badge tone="neutral" size="sm">
                  {t(
                    published.visibility === "public"
                      ? "assetsPage.templates.publicBadge"
                      : "assetsPage.templates.privateBadge",
                  )}
                </Badge>
                <span>
                  {t("assetsPage.templates.slotsMeta", {
                    slots: published.slot_count,
                    texts: published.text_slot_count,
                  })}
                </span>
                {published.duration_sync_slot ? (
                  <Badge tone="neutral" size="sm">
                    {t("assetsPage.templates.syncBadge", {
                      slot: published.duration_sync_slot,
                    })}
                  </Badge>
                ) : null}
              </div>
              {published.slug ? (
                <div className="font-mono text-xs text-muted-foreground">
                  {published.slug}
                </div>
              ) : null}
            </div>
          </div>
        ) : (
          <form id={formId} onSubmit={handleSubmit} className="space-y-4">
            {linkedTemplate ? (
              <div className="rounded-lg border border-subtle bg-muted px-3.5 py-2.5 text-xs leading-relaxed text-muted-foreground">
                {t("workbench.templatePublish.linkedNotice", {
                  name: isZh ? linkedTemplate.name_zh || linkedTemplate.name : linkedTemplate.name,
                  slug: linkedTemplate.slug || linkedTemplate.id.slice(0, 8),
                })}
              </div>
            ) : null}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {isZh ? (
                <>
                  {nameZhField}
                  {nameEnField}
                </>
              ) : (
                <>
                  {nameEnField}
                  {nameZhField}
                </>
              )}
            </div>

            <TextArea
              label={t("workbench.templatePublish.descriptionLabel")}
              optional={!isZh}
              minRows={2}
              maxRows={4}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t("workbench.templatePublish.descriptionPlaceholder")}
            />

            <div className="space-y-2">
              <span className="block text-xs font-medium text-foreground">
                {t("workbench.templatePublish.visibilityLabel")}
              </span>
              <SegmentedControl<TemplateVisibility>
                variant="tray"
                size="md"
                fullWidth
                value={visibility}
                aria-label={t("workbench.templatePublish.visibilityLabel")}
                onChange={setVisibility}
                options={[
                  { value: "private", label: t("workbench.templatePublish.visibilityPrivate") },
                  { value: "public", label: t("workbench.templatePublish.visibilityPublic") },
                ]}
              />
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t(
                  visibility === "public"
                    ? "workbench.templatePublish.visibilityPublicHint"
                    : "workbench.templatePublish.visibilityPrivateHint",
                )}
              </p>
            </div>

            {visibility === "public" ? (
              <Checkbox
                variant="card"
                checked={includeSampleCopy}
                onChange={(e) => setIncludeSampleCopy(e.target.checked)}
                label={t("workbench.templatePublish.sampleCopyLabel")}
                description={t("workbench.templatePublish.sampleCopyDesc")}
              />
            ) : null}

            <div className="border-t border-subtle pt-3">
              <button
                type="button"
                aria-expanded={advancedOpen}
                onClick={() => setAdvancedOpen((prev) => !prev)}
                className="flex w-full items-center justify-between gap-2 rounded-md py-1 text-left text-xs transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                <span className="font-medium text-foreground">
                  {t("workbench.templatePublish.advancedToggle")}
                </span>
                <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                  {!advancedOpen ? (
                    <span className="truncate">{advancedSummary}</span>
                  ) : null}
                  <ChevronDown
                    className={cn(
                      "size-3.5 shrink-0 transition-transform duration-200",
                      advancedOpen && "rotate-180",
                    )}
                  />
                </span>
              </button>

              {advancedOpen ? (
                <div className="mt-3 space-y-3.5">
                  <Select
                    size="md"
                    label={t("workbench.templatePublish.durationSyncLabel")}
                    hint={t("workbench.templatePublish.durationSyncHint")}
                    aria-label={t("workbench.templatePublish.durationSyncLabel")}
                    value={durationSyncSlot}
                    onChange={setDurationSyncSlot}
                    options={[
                      { value: SYNC_NONE, label: t("workbench.templatePublish.durationSyncNone") },
                      ...syncSlotChoices.map((cid) => ({ value: cid, label: cid })),
                    ]}
                  />

                  <TextField
                    size="md"
                    label={t("workbench.templatePublish.slugLabel")}
                    hint={t("workbench.templatePublish.slugHint")}
                    optional={!isZh}
                    inputClassName="font-mono"
                    value={slug}
                    onChange={(e) => setSlug(e.target.value)}
                    placeholder={t("workbench.templatePublish.slugPlaceholder")}
                  />
                </div>
              ) : null}
            </div>

            {errorMessage ? (
              <div
                role="alert"
                className="space-y-1.5 rounded-lg border border-destructive bg-muted p-3 text-xs text-destructive"
              >
                <div className="flex items-center gap-1.5 font-medium">
                  <AlertCircle className="size-3.5 shrink-0" />
                  <span>
                    {blockingIssues.length > 0
                      ? t("workbench.templatePublish.auditBlockedTitle")
                      : errorMessage}
                  </span>
                </div>
                {blockingIssues.length > 0 ? (
                  <ul className="list-disc space-y-0.5 pl-5 text-xs">
                    {blockingIssues.slice(0, 6).map((issue, idx) => (
                      <li key={`${issue.clip_id}:${idx}`}>
                        <span className="font-mono">{issue.clip_id}</span>
                        {issue.slot_code ? ` ${issue.slot_code}` : ""}: {issue.reason}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
          </form>
        )}
      </Dialog>

      {slotPreviewOpen && published ? (
        <Suspense fallback={null}>
          <LazySlotPreviewDialog
            open
            onOpenChange={setSlotPreviewOpen}
            templateId={published.id}
            skillName={isZh ? published.name_zh || published.name : published.name}
          />
        </Suspense>
      ) : null}
    </>
  )
}
