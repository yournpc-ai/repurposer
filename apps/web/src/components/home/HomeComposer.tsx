"use client"

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import { LayoutGrid, Upload, X } from "@/components/ui/icons"

import { useProjectLaunch } from "@/lib/useProjectLaunch"
import { hasPendingLandingCreate } from "@/lib/landingCreate"
import { useStagingUploads } from "@/lib/stagingUploads"
import { additionsForComposer, MAX_ATTACHMENTS_PER_TURN, acceptsStagedFile } from "@/lib/stagedFiles"
import { useFileDrop } from "@/lib/useFileDrop"
import { fileKindOf, type ChatMention, type MentionContext } from "@/lib/mentions"
import { existingKey, type ExistingAssetAttachment } from "@/lib/libraryMaterials"
import { demoPrompt, isTemplateDemo, type Demo } from "@/lib/showcase"
import type { SkillOption } from "@/lib/skills"
import { useSettingsDialog } from "@/components/settings/settings-dialog-context"
import { useAuth } from "@/lib/auth-context"
import { useDesktopShell } from "@/lib/desktop"
import {
  MentionEditor,
  type MentionEditorHandle,
} from "@/components/mentions/MentionEditor"

import { Card } from "@/components/ui/card-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import { AssetChips } from "@/components/home/AssetChips"
import { ComposerUploadButton } from "@/components/composer/ComposerUploadButton"
import { ComposerSendButton } from "@/components/composer/ComposerSendButton"
import { ComposerSnowOverlay } from "@/components/composer/ComposerSnowOverlay"
import { ComposerModelPicker } from "@/components/composer/ComposerModelPicker"
import { VoiceDictationControl } from "@/components/ui/voice-recorder-clean"
import { useComposerModels } from "@/lib/composerModels"
import { useReasoningEffort } from "@/lib/reasoningEffort"
import { Tour, type TourStep } from "@/components/ui/tour"
import {
  canOpenTour,
  shouldAutoOpenTour,
  tourCopy,
  tourVersionOf,
  type TourStepDef,
} from "@/lib/tour"


interface DemoReference {
  demo: Demo
  remove: () => void
}

function ReferenceDemoPill({ reference, disabled }: { reference: DemoReference; disabled: boolean }) {
  const { t, i18n } = useTranslation()
  const { demo } = reference
  const isTemplate = isTemplateDemo(demo)
  const isZh = (i18n.resolvedLanguage ?? i18n.language).startsWith("zh")
  const title = isZh ? demo.titleZh || demo.title : demo.title
  const thumb = "size-4 shrink-0 rounded object-cover"

  return (
    <span
      data-chip-kind={isTemplate ? "template" : "reference"}
      className="composer-control inline-flex min-w-0 items-center gap-1 rounded-full bg-muted pl-1 text-xs text-foreground"
    >
      {demo.poster
        ? <img src={demo.poster} className={thumb} alt="" />
        : demo.src
          ? <video src={demo.src + "#t=0.001"} className={thumb} muted playsInline preload="metadata" aria-hidden />
          : <LayoutGrid className="ml-1 size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
      <span className="min-w-0 max-w-44 truncate sm:max-w-56" title={title}>{title}</span>
      {isTemplate && (
        <span className="shrink-0 rounded bg-background/70 px-1 text-[10px] font-medium text-muted-foreground">
          {t("recipes.shelf.template")}
        </span>
      )}
      <IconButton
        label={`${t("common.remove")} ${title}`}
        icon={<X />}
        size="sm"
        className="rounded-full after:absolute after:-inset-1.5"
        disabled={disabled}
        onClick={(event) => {
          event.stopPropagation()
          reference.remove()
        }}
      />
    </span>
  )
}

interface HomeComposerProps {
  reference?: DemoReference
  prefillAttachments?: ExistingAssetAttachment[]
  prefillFiles?: File[]
  onFileCountChange?: (count: number) => void
  onGenerateStart?: () => void
  /** The draft (prompt + mentions) is the editor's reported mirror — the DOM
   * owns the text (MentionEditor); Home keeps it only as the send payload. */
  prompt: string
  onPromptChange: (value: string) => void
  mentions: ChatMention[]
  onMentionsChange: (value: ChatMention[]) => void
  selectedSkill: SkillOption | null
  onSkillChange: (option: SkillOption | null) => void
  editorRef: RefObject<MentionEditorHandle | null>
}


/** First-visit composer tour: the seen flag stores the tour's content hash
 * (version = a pure function of content, lib/tour.ts) — any step or copy
 * change replays the tour exactly once per user, zero manual versioning.
 * Read/write inside effects only — localStorage is never touched during SSR. */
const TOUR_SEEN_KEY = "repurposer-tour-seen"

const COMPOSER_TOUR_STEPS: TourStepDef[] = [
  {
    target: "[data-tour='composer-prompt']",
    titleKey: "tour.composer.promptTitle",
    descKey: "tour.composer.promptDesc",
    side: "bottom",
  },
  {
    target: "[data-tour='composer-assets']",
    titleKey: "tour.composer.assetsTitle",
    descKey: "tour.composer.assetsDesc",
    side: "bottom",
  },
  {
    target: "[data-tour='composer-effort']",
    titleKey: "tour.composer.effortTitle",
    descKey: "tour.composer.effortDesc",
    side: "bottom",
  },
]

const TOUR_VERSION = tourVersionOf(COMPOSER_TOUR_STEPS, tourCopy.composer)

/** Rotating placeholder cadence (Lovart-style): one full example prompt
 * cycles every this-many ms — no prefix, the whole line rolls. */
const PLACEHOLDER_ROTATE_MS = 3500

export function HomeComposer({
  reference,
  prefillAttachments,
  prefillFiles,
  onFileCountChange,
  onGenerateStart,
  prompt,
  onPromptChange,
  mentions,
  onMentionsChange,
  selectedSkill,
  onSkillChange,
  editorRef,
}: HomeComposerProps) {
  const { t, i18n } = useTranslation()
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? "").startsWith("zh")
  const isRefTemplate = !!reference && isTemplateDemo(reference.demo)
  const { isAuthenticated, loginOpen } = useAuth()
  const { isDesktop } = useDesktopShell()
  const { launching: isGenerating, launch } = useProjectLaunch()
  const { modalOpen } = useSettingsDialog()
  const tourAllowed = !modalOpen && canOpenTour(isAuthenticated, loginOpen)

  // Batch A (2026-09-18): picked files upload IMMEDIATELY into a pre-project
  // staging session (useStagingUploads) — Generate never waits on the wire;
  // the chips carry the upload lifecycle (spinner+% / retry / ×).
  const { staged, addFiles, removeStaged, retryStaged, clearStaged } = useStagingUploads()
  const [existing, setExisting] = useState<ExistingAssetAttachment[]>([])
  const referenceCount = Number(!!reference && !isRefTemplate)
  const fileCount = staged.length + existing.length
  useEffect(() => onFileCountChange?.(fileCount), [fileCount, onFileCountChange])
  const addExisting = useCallback((items: ExistingAssetAttachment[]) => {
    const merged = new Map(existing.map(item => [existingKey(item), item]))
    for (const item of items) merged.set(existingKey(item), item)
    if (staged.length + merged.size + referenceCount > MAX_ATTACHMENTS_PER_TURN) {
      toast.error(t("composer.attachmentLimit", { limit: MAX_ATTACHMENTS_PER_TURN }))
      return false
    }
    setExisting([...merged.values()])
    return true
  }, [existing, staged.length, referenceCount, t])
  const consumedPrefill = useRef<ExistingAssetAttachment[] | undefined>(undefined)
  useEffect(() => {
    if (!prefillAttachments?.length || consumedPrefill.current === prefillAttachments) return
    consumedPrefill.current = prefillAttachments
    if (addExisting(prefillAttachments)) editorRef.current?.focus()
  }, [prefillAttachments, addExisting, editorRef])
  const consumedPrefillFiles = useRef<File[] | undefined>(undefined)
  useEffect(() => {
    if (!prefillFiles?.length || consumedPrefillFiles.current === prefillFiles) return
    consumedPrefillFiles.current = prefillFiles
    const accepted = prefillFiles.filter(acceptsStagedFile)
    if (accepted.length > 0) {
      addFiles(accepted)
      editorRef.current?.focus()
    }
  }, [prefillFiles, addFiles, editorRef])
  const selection = useComposerModels()
  const [reasoningEffort, setReasoningEffort] = useReasoningEffort()
  const [dictating, setDictating] = useState(false)
  const [tourOpen, setTourOpen] = useState(false)
  // Remember the entry before Home consumes it. The tour would steal the draft's caret.
  const [arrivedWithDraft] = useState(
    () => !!prefillAttachments?.length || !!prefillFiles?.length || hasPendingLandingCreate(),
  )

  // Drag-drop upload (2026-09-24, user ruling — MiniMax/Lovart parity): the
  // shell IS the drop target in BOTH forms (expanded card / docked bar);
  // dropping is just a second entry into addFiles — the chips lifecycle
  // (spinner+% → done/error) rides unchanged. The gesture machinery
  // (depth-counted enter/leave, files-only arming, the browser-default
  // guard) is the shared useFileDrop — the dock rides the same hook.
  function pickFiles(files: File[]) {
    const accepted = files.filter(acceptsStagedFile)
    if (accepted.length === 0) {
      if (files.length > 0) toast.error(t("composer.dropInvalid"))
      return
    }
    const additions = additionsForComposer(accepted, staged.map(s => s.file), existing.length + referenceCount)
    if (!additions) {
      toast.error(t("composer.attachmentLimit", { limit: MAX_ATTACHMENTS_PER_TURN }))
      return
    }
    addFiles(additions)
  }
  const { dragging, dropProps } = useFileDrop(pickFiles, isGenerating)

  // First-visit teaching: open the composer tour once per tour version, but
  // only behind the signed-in studio boundary. Read in an effect only —
  // localStorage is never touched during SSR.
  useEffect(() => {
    if (isDesktop || !tourAllowed || arrivedWithDraft) return
    try {
      const seenVersion = window.localStorage.getItem(TOUR_SEEN_KEY)
      if (shouldAutoOpenTour(seenVersion, TOUR_VERSION, isAuthenticated, loginOpen)) setTourOpen(true)
    } catch {
      // storage unavailable (private mode) — tour simply never auto-opens
    }
  }, [arrivedWithDraft, isAuthenticated, isDesktop, loginOpen, tourAllowed])

  // The tour never shares the screen with the login dialog: auth loss or a
  // reopened login flow closes it immediately (401 / logout mid-tour).
  useEffect(() => {
    if (!tourAllowed) setTourOpen(false)
  }, [tourAllowed])

  // Manual replay (account console → 帮助): two delivery paths — a
  // sessionStorage flag consumed on mount (covers the not-on-home case: the
  // console navigates here, this effect fires), and an event for when the
  // composer is already mounted. First consumer wins; both clear the flag.
  useEffect(() => {
    const consume = () => {
      if (!tourAllowed) return
      try {
        if (window.sessionStorage.getItem("repurposer-replay-tour") !== "1") return
        window.sessionStorage.removeItem("repurposer-replay-tour")
      } catch {
        return
      }
      setTourOpen(true)
    }
    consume()
    window.addEventListener("repurposer:replay-tour", consume)
    return () => window.removeEventListener("repurposer:replay-tour", consume)
  }, [tourAllowed])

  const markTourSeen = () => {
    try {
      window.localStorage.setItem(TOUR_SEEN_KEY, TOUR_VERSION)
    } catch {
      // ignore — worst case the tour shows again next visit
    }
  }

  const mentionContext = useMemo<MentionContext>(() => ({
    files: [
      ...staged.map(s => ({ name: s.file.name, kind: fileKindOf(s.file.type) })),
      ...existing.map(item => ({
        id: existingKey(item), name: item.title, kind: item.mediaKind,
        thumbnailUrl: item.mediaKind === "image" ? item.previewUrl : item.posterUrl,
      })),
    ],
    onPickLibrary: item => addExisting([item]) ? existingKey(item) : null,
  }), [staged, existing, addExisting])

  // Mention chip laws (MENTIONS §4): visible (inline chip in the sentence,
  // MentionEditor), consumed on send (onSent clears the draft, before
  // navigating), × purifies (removing the chip removes every trace — no
  // residual pin).
  const handleGenerate = () => {
    if (editorRef.current?.selectFirstRequired()) {
      toast.message(t("recipes.shelf.requiredSlot"))
      return
    }
    const legacySkillTemplate =
      selectedSkill?.reference.kind === "external" && selectedSkill.capabilities.includes("composition_template_v1")
        ? selectedSkill.reference
        : undefined
    const refTemplateId = reference?.demo.templateId
    const refLegacyTemplateVersionId = reference?.demo.templateReference?.skill_version_id
    const referencePrompt = reference ? demoPrompt(reference.demo, isZh) : ""
    const rawPrompt = (editorRef.current?.getSubmitText() ?? prompt).trim()
    const submitPrompt = rawPrompt || (isRefTemplate ? referencePrompt : "")
    launch({
      prompt: submitPrompt,
      mentions,
      templateId: refTemplateId,
      templateVersionId: refTemplateId ? undefined : (refLegacyTemplateVersionId ?? legacySkillTemplate?.skill_version_id),
      skill: legacySkillTemplate ? undefined : selectedSkill?.reference,
      skillOption: legacySkillTemplate ? undefined : selectedSkill ?? undefined,
      staged,
      existing,
      referenceDemoSlug: isRefTemplate ? undefined : reference?.demo.slug,
      chatModel: selection.model ?? undefined,
      mediaModels: selection.mediaModels ?? undefined,
      reasoningEffort,
      onStart: onGenerateStart,
      onSent: () => {
        editorRef.current?.clear()
        clearStaged()
        setExisting([])
        reference?.remove()
      },
    })
  }

  // Rotating placeholder (Lovart-style): three first-person example prompts
  // cycling with NO prefix — each line is a complete request in the user's
  // own voice, i.e. an ANSWER to the hero question above ("What should we
  // make today?"): teaching by example, inside the placeholder (the tour
  // stays the how-to surface). Rendered as an overlay (React-rendered, so
  // it can animate — the CSS attr() placeholder can't); visible ONLY while
  // the editor is empty. The cycle runs on an interval gated on emptiness;
  // SSR and the first paint show example 0. The transition is a ROLLING
  // WINDOW (2026-08-31 user ruling — the first pass was a blink-swap): the
  // outgoing prompt rolls up and out while the incoming rolls in from
  // below, same direction, so the motion reads as one continuous scroll;
  // `prev` keeps the outgoing line mounted for the animation.
  const placeholderPrompts = t("home.placeholderPrompts", { returnObjects: true }) as string[]
  const promptEmpty = prompt.trim() === "" && mentions.length === 0 && !selectedSkill
  const [placeholderRoll, setPlaceholderRoll] = useState<{
    idx: number
    prev: number | null
  }>({ idx: 0, prev: null })
  useEffect(() => {
    if (!promptEmpty || placeholderPrompts.length < 2) return
    const id = window.setInterval(
      () =>
        setPlaceholderRoll(({ idx }) => ({
          idx: (idx + 1) % placeholderPrompts.length,
          prev: idx,
        })),
      PLACEHOLDER_ROTATE_MS,
    )
    return () => window.clearInterval(id)
  }, [promptEmpty, placeholderPrompts.length])

  // Composer teaching tour: built per render from the static config so a
  // language switch re-labels the steps (Tour reads via ref).
  const tourSteps: TourStep[] = COMPOSER_TOUR_STEPS.map((step) => ({
    target: step.target,
    side: step.side,
    align: step.align,
    title: t(step.titleKey),
    description: t(step.descKey),
  }))

  // Click-to-focus (the input-group addon contract): clicks on a band's
  // padding focus the editor; clicks on real buttons pass through. Native
  // clicks INSIDE the editable already place the caret — focusing again here
  // would run MentionEditor.focus() and force that caret to the end.
  const focusEditor = (e: React.MouseEvent<HTMLElement>) => {
    const target = e.target as HTMLElement
    if (target.closest("button") || target.closest("[contenteditable]")) return
    editorRef.current?.focus()
  }
  return (
    <>
      <Card
        role="group"
        data-slot="home-composer"
        className={
          dragging
            ? "relative w-full rounded-[22px] border border-subtle bg-card outline-2 outline-dashed outline-ring"
            : "relative w-full rounded-[22px] border border-subtle bg-card"
        }
        style={{
          ["--ui-crdc-radius" as string]: "22px",
          ["--ui-crdc-shadow" as string]: "none",
          ["--ui-crdc-pad" as string]: "14px 16px 12px",
        }}
        {...dropProps}
      >
        <ComposerSnowOverlay />
        {/* Drop affordance — the floating pill (screenshot parity): centered
            over the card, pointer-events-none so the drop always lands on
            the shell. Frosted floating layer (overlay-surface family) with
            the subtle border; icon + plain-weight label per the pill law. */}
        {dragging && (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
            <div className="overlay-surface flex items-center gap-2.5 rounded-2xl px-5 py-3 border border-subtle">
              <Upload className="size-4.5" />
              <span className="text-base">{t("composer.dropHint")}</span>
            </div>
          </div>
        )}
        <AssetChips items={staged} onRemove={removeStaged} onRetry={retryStaged}
          existing={existing} onRemoveExisting={item => {
            editorRef.current?.removeAssetMention(existingKey(item))
            setExisting(prev => prev.filter(other => existingKey(other) !== existingKey(item)))
          }} />
        <div
          className="relative flex min-h-7 min-w-0 cursor-text flex-col"
          data-tour="composer-prompt"
          onClick={focusEditor}
        >
          {promptEmpty && (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-0 overflow-hidden text-sm text-meta-foreground"
            >
              <span className="relative block truncate">
                {placeholderRoll.prev !== null && (
                  <span
                    key={`out-${placeholderRoll.prev}`}
                    className="placeholder-roll-out absolute left-0 top-0"
                  >
                    {placeholderPrompts[placeholderRoll.prev]}
                  </span>
                )}
                <span key={`in-${placeholderRoll.idx}`} className="placeholder-roll-in inline-block">
                  {placeholderPrompts[placeholderRoll.idx % placeholderPrompts.length]}
                </span>
              </span>
            </div>
          )}
          <MentionEditor
            ref={editorRef}
            disabled={isGenerating}
            mentionContext={mentionContext}
            selectedSkill={selectedSkill}
            onSkillChange={onSkillChange}
            className="max-h-36 p-0 text-sm [&_[data-skill-chip]]:bg-muted [&_[data-skill-chip]]:text-foreground"
            onChange={(text, ms) => {
              onPromptChange(text)
              onMentionsChange(ms)
            }}
            onSubmit={handleGenerate}
          />
        </div>
        <div className="flex items-center justify-between gap-2" onClick={focusEditor}>
          <div className="flex min-w-0 items-center gap-1.5">
            <ComposerUploadButton label={t("composer.assetsUpload")} onFiles={pickFiles}
              disabled={isGenerating} data-tour="composer-assets" />
            {reference && <ReferenceDemoPill reference={reference} disabled={isGenerating} />}
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {!dictating && (
              <ComposerModelPicker selection={selection} effort={reasoningEffort} onEffortChange={setReasoningEffort}
                disabled={isGenerating} side="bottom" data-tour="composer-effort" />
            )}
            <VoiceDictationControl
              disabled={isGenerating}
              onActiveChange={setDictating}
              onTranscript={(spoken) => {
                const editor = editorRef.current
                if (!editor) return
                const existing = editor.getSubmitText()
                const prefix = existing && !/\s$/.test(existing) ? " " : ""
                editor.insertText(`${prefix}${spoken}`)
                requestAnimationFrame(() => editor.focus())
              }}
            />
            <ComposerSendButton
              data-tour="composer-send"
              disabled={isGenerating || staged.some(item => item.status !== "done" || !item.key)}
              generating={isGenerating}
              onClick={handleGenerate}
              label={t("chat.send")}
            />
          </div>
        </div>
      </Card>

      <Tour
        steps={tourSteps}
        open={tourOpen && tourAllowed}
        onOpenChange={setTourOpen}
        onComplete={markTourSeen}
        onSkip={markTourSeen}
      />
    </>
  )
}
