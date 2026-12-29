import { createFileRoute, useLocation } from "@tanstack/react-router"
import { useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import { toast } from "sonner"
import { demoPrompt, fetchShowcaseDemo, isTemplateDemo, type Demo } from "@/lib/showcase"
import type { ExistingAssetAttachment } from "@/lib/libraryMaterials"
import { MAX_ATTACHMENTS_PER_TURN } from "@/lib/stagedFiles"
import type { ChatMention } from "@/lib/mentions"
import { fetchChatSkills, skillOptionForReference, type SkillOption } from "@/lib/skills"
import { consumeLandingCreate, type LandingCreateHandoff } from "@/lib/landingCreate"

import { DemoGallery } from "@/components/home/DemoGallery"
import { HomeComposer } from "@/components/home/HomeComposer"
import type { MentionEditorHandle } from "@/components/mentions/MentionEditor"

export const Route = createFileRoute("/_app/home")({
  component: Home,
})

function Home() {
  const { t, i18n } = useTranslation()
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? "").startsWith("zh")
  const location = useLocation()
  const scrollRef = useRef<HTMLDivElement>(null)
  // The draft (prompt + mentions) is the editor's reported mirror — the DOM
  // owns the text; Home keeps it as the send payload and acts on the editor
  // through `editorRef`.
  const [prompt, setPrompt] = useState("")
  const [mentions, setMentions] = useState<ChatMention[]>([])
  const [skillOptions, setSkillOptions] = useState<SkillOption[]>([])
  const [selectedSkill, setSelectedSkill] = useState<SkillOption | null>(null)
  const [referenceDemo, setReferenceDemo] = useState<Demo | null>(null)
  const [fileCount, setFileCount] = useState(0)
  const [handoff, setHandoff] = useState<LandingCreateHandoff | { demo: Demo | null } | null>(null)
  const editorRef = useRef<MentionEditorHandle>(null)
  useEffect(() => {
    fetchChatSkills()
      .then(({ items }) => setSkillOptions(items))
      .catch(() => {})
  }, [])

  const lastPrefillRef = useRef<string | null>(null)
  const handlePrefill = useCallback(
    (prefillKeyOrText: string, skill: SkillOption | null, literal = false) => {
      const editor = editorRef.current
      if (!editor) return
      const text = literal ? prefillKeyOrText : t(prefillKeyOrText)
      const draft = prompt.trim()
      const replaceable = mentions.length === 0 && (draft === "" || draft === lastPrefillRef.current)
      if (replaceable) editor.clear({ preserveSkill: true })
      const insertion = replaceable ? text : `\n\n${text}`
      editor.insertText(insertion)
      lastPrefillRef.current = replaceable ? text.trim() : null
      editor.focus()
      setSelectedSkill(skill)
    },
    [t, prompt, mentions],
  )

  const selectDemo = useCallback((demo: Demo) => {
    if (!isTemplateDemo(demo) && fileCount >= MAX_ATTACHMENTS_PER_TURN) {
      toast.error(t("composer.attachmentLimit", { limit: MAX_ATTACHMENTS_PER_TURN }))
      return
    }
    if (selectedSkill?.capabilities.includes("composition_template_v1")) {
      setSelectedSkill(null)
    }
    setReferenceDemo(demo)
    const editor = editorRef.current
    const starter = demoPrompt(demo, isZh)
    if (editor && starter) {
      const replaced = editor.replacePlainText(starter, {
        expectedPrevious: lastPrefillRef.current,
        allowEmpty: true,
      })
      if (replaced) {
        lastPrefillRef.current = starter.trim()
      } else {
        editor.focus()
      }
    } else {
      editor?.focus()
    }
    scrollRef.current?.scrollTo({ top: 0, behavior: "instant" })
  }, [isZh, selectedSkill, fileCount, t])

  function removeReference() {
    setReferenceDemo(null)
    if (lastPrefillRef.current) {
      editorRef.current?.replacePlainText("", {
        expectedPrevious: lastPrefillRef.current,
        focus: false,
      })
    }
    lastPrefillRef.current = null
  }

  useEffect(() => {
    const pending = consumeLandingCreate()
    if (pending) setHandoff(pending)
  }, [])

  const sharing = handoff && "referenceDemoSlug" in handoff ? handoff : null
  useEffect(() => {
    if (!sharing) return
    const controller = new AbortController()
    fetchShowcaseDemo(sharing.referenceDemoSlug, controller.signal)
      .catch(() => null)
      .then((demo) => {
        if (!controller.signal.aborted) setHandoff({ demo })
      })
    return () => controller.abort()
  }, [sharing])

  useEffect(() => {
    if (!handoff || "referenceDemoSlug" in handoff) return
    if ("demo" in handoff) {
      setHandoff(null)
      if (handoff.demo) selectDemo(handoff.demo)
      else toast.error(t("recipes.shelf.unavailable"))
      return
    }
    if ("prompt" in handoff) {
      setHandoff(null)
      handlePrefill(handoff.prompt, null, true)
      return
    }
    if (handoff.skill && !skillOptions.length) return
    setHandoff(null)
    handlePrefill(handoff.promptKey, handoff.skill ? skillOptionForReference(handoff.skill, skillOptions) : null)
  }, [handlePrefill, handoff, selectDemo, skillOptions, t])

  // Prefill prompt, mention, template, or saved skill when arriving from /presets or /assets.
  const navState = location.state as
    | {
        prefillPrompt?: string
        prefillMention?: ChatMention
        prefillAttachments?: ExistingAssetAttachment[]
        prefillFiles?: File[]
        prefillSkillVersionId?: string
        prefillTemplate?: Demo
      }
    | undefined
  const presetPrefill = navState?.prefillPrompt
  const mentionPrefill = navState?.prefillMention
  const skillVersionPrefill = navState?.prefillSkillVersionId
  const templatePrefill = navState?.prefillTemplate
  const consumedPresetRef = useRef<string | null>(null)
  useEffect(() => {
    if (!presetPrefill || consumedPresetRef.current === presetPrefill) return
    const editor = editorRef.current
    if (!editor) return
    consumedPresetRef.current = presetPrefill
    editor.clear({ preserveSkill: true })
    editor.insertText(presetPrefill + " ")
    editor.focus()
  }, [presetPrefill])

  const consumedMentionRef = useRef<string | null>(null)
  useEffect(() => {
    if (!mentionPrefill) return
    const key = `${mentionPrefill.type}:${mentionPrefill.id}`
    if (consumedMentionRef.current === key) return
    const editor = editorRef.current
    if (!editor) return
    consumedMentionRef.current = key
    editor.clear({ preserveSkill: true })
    editor.insertMention(mentionPrefill)
    editor.insertText(" ")
    editor.focus()
  }, [mentionPrefill])

  const consumedTemplateRef = useRef<string | null>(null)
  useEffect(() => {
    if (!templatePrefill) return
    const key = templatePrefill.templateId || templatePrefill.slug
    if (consumedTemplateRef.current === key) return
    consumedTemplateRef.current = key
    selectDemo(templatePrefill)
  }, [templatePrefill, selectDemo])

  const consumedSkillRef = useRef<string | null>(null)
  useEffect(() => {
    if (!skillVersionPrefill || skillOptions.length === 0) return
    if (consumedSkillRef.current === skillVersionPrefill) return
    const match = skillOptions.find(
      (option) =>
        option.reference.kind === "external" &&
        option.reference.skill_version_id === skillVersionPrefill,
    )
    if (!match) return
    consumedSkillRef.current = skillVersionPrefill
    if (match.capabilities.includes("composition_template_v1")) {
      handlePrefill(t("recipes.shelf.applyNamed", { name: match.name }), match, true)
    } else {
      setSelectedSkill(match)
      editorRef.current?.focus()
    }
  }, [skillVersionPrefill, skillOptions, handlePrefill, t])

  return (
    <div ref={scrollRef} inert={!!sharing} aria-busy={!!sharing} className="h-full overflow-y-auto [scrollbar-gutter:stable]">
      <section className="ui-as-start">
        <h1 className="ui-as-start__title">
          <span>{t("home.heroGreeting")}</span>
          <br className="sm:hidden" />
          {!isZh && <span className="hidden sm:inline"> </span>}
          <span>{t("home.heroPrompt")}</span>
        </h1>
        <div className="ui-as-start__composer">
          <HomeComposer
            reference={referenceDemo ? { demo: referenceDemo, remove: removeReference } : undefined}
            prefillAttachments={navState?.prefillAttachments}
            prefillFiles={navState?.prefillFiles}
            onFileCountChange={setFileCount}
            prompt={prompt}
            mentions={mentions}
            onPromptChange={setPrompt}
            onMentionsChange={setMentions}
            selectedSkill={selectedSkill}
            onSkillChange={setSelectedSkill}
            editorRef={editorRef}
          />
        </div>
      </section>
      <DemoGallery scrollRef={scrollRef} onSelect={selectDemo} />
    </div>
  )
}
