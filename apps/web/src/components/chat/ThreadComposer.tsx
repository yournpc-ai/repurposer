import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import { Upload } from "@/components/ui/icons"
import { apiFetch } from "@/lib/api"
import { attachExistingAsset } from "@/lib/libraryMaterials"
import { chatAttachmentFromAsset, type FirstMessageHandoff } from "@/lib/chatAttachments"
import { inferAssetType } from "@/lib/asset-type"
import {
  assetTypeKind,
  outputMentionLabel,
  outputMentionName,
  type ChatMention,
  type MentionContext,
} from "@/lib/mentions"
import { MentionEditor, type MentionEditorHandle } from "@/components/mentions/MentionEditor"
import { ComposerFrame } from "@/components/composer/ComposerFrame"
import { useOptionalWorkbench } from "@/components/workbench/WorkbenchContext"
import { ContextRing } from "@/components/composer/ContextRing"
import { ThreadComposerBody } from "@/components/composer/ThreadComposerBody"
import { ComposerSnowOverlay } from "@/components/composer/ComposerSnowOverlay"
import { ComposerModelPicker } from "@/components/composer/ComposerModelPicker"
import { VoiceDictationControl } from "@/components/ui/voice-recorder-clean"
import type { useComposerModels } from "@/lib/composerModels"
import type { ReasoningEffort } from "@/lib/reasoningEffort"
import { AssetChips } from "@/components/home/AssetChips"
import type { Output } from "@/lib/types"
import { additionsForComposer, MAX_ATTACHMENTS_PER_TURN, acceptsStagedFile, probeMediaDims } from "@/lib/stagedFiles"
import { putWithProgress } from "@/lib/stagingUploads"
import { useFileDrop } from "@/lib/useFileDrop"
import type { ProjectAsset } from "./domainTypes"
interface StagedUpload {
  localId: string
  file: File
  status: "uploading" | "done" | "error"

  progress: number
  asset?: ProjectAsset

  size?: number
}

export function ThreadComposer({
  editorRef,
  projectId,
  conversationId,
  chatOutputs,
  chatBusy,
  canStop,
  empty,
  handleStop,
  send,
  selection,
  reasoningEffort,
  setReasoningEffort,
}: {
  editorRef: RefObject<MentionEditorHandle | null>
  projectId: string
  conversationId: string | null
  chatOutputs: Output[]
  chatBusy: boolean
  canStop: boolean
  empty: boolean
  handleStop: () => void
  send: (draft: FirstMessageHandoff) => Promise<boolean>
  selection: ReturnType<typeof useComposerModels>
  reasoningEffort: ReasoningEffort
  setReasoningEffort: (value: ReasoningEffort) => void
}) {
  const { t } = useTranslation()
  const workbench = useOptionalWorkbench()
  const [input, setInput] = useState("")
  const [dictating, setDictating] = useState(false)
  const [mentions, setMentions] = useState<ChatMention[]>([])
  const inputMirrorRef = useRef("")
  const handleSendRef = useRef<(extra?: { mention: ChatMention; note?: string }) => Promise<void>>(async () => {})
  const handleEditorChange = useCallback(
    (text: string, ms: ChatMention[]) => {
      inputMirrorRef.current = text
      setInput(text)
      setMentions(ms)
      workbench?.setComposerDraft?.(text, ms)
    },
    [workbench],
  )

  const [staged, setStaged] = useState<StagedUpload[]>([])

  const [assets, setAssets] = useState<ProjectAsset[]>([])
  const [attaching, setAttaching] = useState(false)

  const fetchAssets = useCallback(async () => {
    try {
      const res = await apiFetch(`/api/v1/projects/${projectId}/assets`, {
        toast: false,
      })
      if (res.ok) setAssets((await res.json()) as ProjectAsset[])
    } catch {
      /* attachment refresh is best-effort */
    }
  }, [projectId])

  useEffect(() => {
    void fetchAssets()
  }, [fetchAssets])
  const [globalReferences, setGlobalReferences] = useState<{
    assets: { id: string; title: string; type: string }[]
    outputs: { id: string; name: string; type: string }[]
  }>({ assets: [], outputs: [] })
  useEffect(() => {
    if (!workbench) return
    workbench.registerMentionHandler((mention, note) => {
      const editor = editorRef.current
      if (!editor) return
      const trimmedNote = note?.trim()
      const existingText = editor.getSubmitText()
      if (existingText.trim()) {
        if (trimmedNote && editor.getMentions().length > 0) {
          editor.insertText("\n")
        } else if (!/[\s\n]$/.test(existingText)) {
          editor.insertText(" ")
        }
      }
      editor.insertMention(mention)
      if (trimmedNote) {
        editor.insertText(trimmedNote)
      }
      requestAnimationFrame(() => editor.focus())
    })
    workbench.registerTextHandler((text) => {
      editorRef.current?.insertText(text)
      requestAnimationFrame(() => editorRef.current?.focus())
    })
    workbench.registerRemoveMentionHandler?.((index) => {
      editorRef.current?.removeMentionAt(index)
    })
    workbench.registerSubmitComposerHandler?.(() => {
      void handleSendRef.current()
      return true
    })
    workbench.registerCiteAndSendHandler?.((mention, note) => {
      void handleSendRef.current({ mention, note })
      return true
    })
    return () => {
      workbench.registerMentionHandler(null)
      workbench.registerTextHandler(null)
      workbench.registerRemoveMentionHandler?.(null)
      workbench.registerSubmitComposerHandler?.(null)
      workbench.registerCiteAndSendHandler?.(null)
      workbench.setComposerDraft?.("", [])
    }
  }, [workbench])
  useEffect(() => {
    let cancelled = false
    void apiFetch("/api/v1/chat/references", { toast: false })
      .then(async (res) => {
        if (res.ok) {
          const data = await res.json()
          if (!cancelled) setGlobalReferences(data)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [projectId, chatOutputs])

  const mentionContext = useMemo<MentionContext>(() => {
    const assetNames = new Map(globalReferences.assets.map((asset) => [asset.id, asset.title]))
    const currentOutputIds = new Set(chatOutputs.map((output) => output.id))
    const mentionAssets = new Map(assets.map(asset => [asset.id, asset]))
    for (const item of staged) {
      if (item.asset) mentionAssets.set(item.asset.id, item.asset)
    }
    return {
      async onPickLibrary(item) {
        setAttaching(true)
        try {
          const asset = await attachExistingAsset(projectId, item)
          setAssets(prev => prev.some(row => row.id === asset.id) ? prev : [asset, ...prev])
          return asset.id
        } finally {
          setAttaching(false)
        }
      },
      assets: Array.from(mentionAssets.values(), (asset) => {
        const kind = assetTypeKind(asset.type)
        const name = asset.title || assetNames.get(asset.id)
        return {
          id: asset.id,
          kind,
          name: name && name !== asset.id ? name : t(`mentions.fileType.${kind}`),
          thumbnailUrl: kind === "image" ? asset.stream_url : null,
        }
      }),
      outputs: [
        ...new Map(
          [
            ...globalReferences.outputs.map((o) => ({
              id: o.id,
              label: o.name || t("chat.videoStoryboard.title"),
              chipLabel: o.name || t("chat.videoStoryboard.title"),
              kind: o.type,
              thumbnailUrl: null as string | null,
            })),
            ...chatOutputs.map((o) => {
              const payload = o.payload as { poster_url?: string; thumbnail_url?: string } | null
              return {
                id: o.id,
                label: outputMentionName(o, t(`chat.anchorCards.types.${o.type}`)),
                chipLabel: outputMentionLabel(o, t(`chat.anchorCards.types.${o.type}`)),
                kind: o.type,
                thumbnailUrl: payload?.poster_url ?? payload?.thumbnail_url ?? null,
              }
            }),
          ].map((o) => [o.id, o]),
        ).values(),
      ].filter((o) => currentOutputIds.has(o.id) && ["clip", "film", "video"].includes(o.kind)),
    }
  }, [assets, staged, chatOutputs, globalReferences, projectId, t])

  const uploadStaged = async (localId: string, material: File) => {
    try {
      const urlRes = await apiFetch(`/api/v1/projects/${projectId}/assets/upload-url`, {
        method: "POST",
        body: {
          filename: material.name,
          content_type: material.type || undefined,
        },
        toast: false,
      })
      if (!urlRes.ok) throw new Error("Failed to get upload URL")
      const { key, upload_url } = (await urlRes.json()) as {
        key: string
        upload_url: string
      }

      const [, dims] = await Promise.all([
        putWithProgress(upload_url, material, (ratio) =>
          setStaged((prev) => prev.map((s) => (s.localId === localId ? { ...s, progress: ratio } : s))),
        ),
        probeMediaDims(material),
      ])
      const assetRes = await apiFetch(`/api/v1/projects/${projectId}/assets`, {
        method: "POST",
        body: {
          type: inferAssetType(material),
          key,
          title: material.name,
          ...(dims ?? {}),
        },
        toast: false,
      })
      if (!assetRes.ok) throw new Error("Failed to create asset")
      const asset = (await assetRes.json()) as ProjectAsset
      setStaged((prev) =>
        prev.map((s) => (s.localId === localId ? { ...s, status: "done", progress: 1, asset } : s)),
      )
    } catch (err) {
      console.error("[staged-upload] failed:", err)
      setStaged((prev) => prev.map((s) => (s.localId === localId ? { ...s, status: "error" } : s)))
    }
  }

  const handleFilesPicked = (picked: FileList | File[] | null) => {
    const files = Array.from(picked ?? [])
    if (files.length === 0) return
    const additions: StagedUpload[] = files.map((file) => ({
      localId: crypto.randomUUID(),
      file,
      status: "uploading",
      progress: 0,
    }))
    setStaged((prev) => [...prev, ...additions])
    for (const s of additions) void uploadStaged(s.localId, s.file)
  }

  function pickFiles(files: File[]) {
    const accepted = files.filter(acceptsStagedFile)
    if (accepted.length === 0) {
      if (files.length > 0) toast.error(t("composer.dropInvalid"))
      return
    }
    const additions = additionsForComposer(accepted, staged.map((s) => s.file))
    if (!additions) {
      toast.error(t("composer.attachmentLimit", { limit: MAX_ATTACHMENTS_PER_TURN }))
      return
    }
    handleFilesPicked(additions)
  }
  const { dragging: fileDragging, dropProps: fileDropProps } = useFileDrop(pickFiles)

  const removeStaged = (item: StagedUpload) => {
    setStaged((prev) => prev.filter((s) => s.localId !== item.localId))
    if (item.asset) {
      const assetId = item.asset.id

      setAssets((prev) => prev.filter((a) => a.id !== assetId))
      void apiFetch(`/api/v1/projects/${projectId}/assets/${assetId}`, {
        method: "DELETE",
        toast: false,
      }).catch(() => {})
    }
  }

  const retryStaged = (item: StagedUpload) => {
    setStaged((prev) =>
      prev.map((s) => (s.localId === item.localId ? { ...s, status: "uploading", progress: 0 } : s)),
    )
    void uploadStaged(item.localId, item.file)
  }

  const handleSend = async (extra?: { mention: ChatMention; note?: string }) => {
    if (attaching) return
    if (staged.length > MAX_ATTACHMENTS_PER_TURN) {
      toast.error(t("composer.attachmentLimit", { limit: MAX_ATTACHMENTS_PER_TURN }))
      return
    }
    if (staged.some((s) => s.status === "error")) {
      toast.error(t("composer.retryUploadFirst"))
      return
    }
    const ready = staged.filter(
      (s): s is StagedUpload & { asset: ProjectAsset } => s.status === "done" && !!s.asset,
    )
    if (chatBusy || staged.some((s) => s.status === "uploading")) return
    const editor = editorRef.current
    if (extra && editor) {
      const trimmedNote = extra.note?.trim()
      if ((trimmedNote || extra.mention.region) && editor.getSubmitText().trim()) {
        editor.insertText("\n")
      }
      editor.insertMention(extra.mention)
      if (trimmedNote) {
        editor.insertText(trimmedNote)
      }
    }
    const liveText = (editor ? editor.getSubmitText() : input).trim()
    const liveMentions = editor ? editor.getMentions() : mentions
    if (!liveText && !ready.length) return
    const draft = {
      text: liveText,
      mentions: liveMentions,
      attachments: ready.map((s) =>
        chatAttachmentFromAsset(s.asset, { name: s.file.name, size: s.size ?? s.file.size }),
      ),
    }
    editor?.clear()
    setStaged((prev) => prev.filter((s) => s.status !== "done"))
    if (!(await send(draft))) {
      if (!inputMirrorRef.current) {
        editor?.insertText(draft.text)
        for (const mention of liveMentions) editor?.insertMention(mention)
      }
      setStaged((prev) => [...ready, ...prev])
    } else if (ready.length) {
      void fetchAssets()
    }
  }
  handleSendRef.current = handleSend
  const inputBody = (
    <ThreadComposerBody
      onFiles={pickFiles}
      settings={
        <>
          {!dictating && (
            <>
              <ContextRing
                conversationId={conversationId}
                newConversation={empty}
                modelId={selection.model ?? selection.catalog?.default_model}
              />
              <ComposerModelPicker selection={selection} effort={reasoningEffort} onEffortChange={setReasoningEffort} disabled={chatBusy} side="top" />
            </>
          )}
          <VoiceDictationControl
            disabled={chatBusy}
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
        </>
      }
      send={{
        stop: canStop,
        disabled: !canStop && (
          chatBusy || attaching ||
          (!input.trim() && !staged.some((s) => s.status === "done")) ||
          staged.some((s) => s.status !== "done" || !s.asset)
        ),
        onClick: canStop ? handleStop : () => { void handleSend() },
        label: t(canStop ? "chat.stop" : "chat.send"),
      }}
    >
      {staged.length > 0 && (
        <AssetChips items={staged} onRetry={retryStaged} onRemove={removeStaged} className="mb-0 pb-1" />
      )}

      <MentionEditor
        ref={editorRef}
        placeholder={
          (mentionContext.outputs?.length ?? 0) > 0
            ? t("generationOverlay.chatPlaceholder")
            : t("generationOverlay.chatPlaceholderAssets")
        }
        mentionContext={mentionContext}
        onChange={handleEditorChange}
        onSubmit={handleSend}
        className="block max-h-48 min-h-7 w-full p-0 text-sm thin-scroll"
      />
    </ThreadComposerBody>
  )

  return (
    <ComposerFrame
      className={fileDragging ? "outline-2 outline-dashed outline-ring" : undefined}
      {...fileDropProps}
    >
      <ComposerSnowOverlay />
      {fileDragging && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
          <div className="overlay-surface flex items-center gap-2.5 rounded-2xl px-5 py-3 border border-subtle">
            <Upload className="size-4.5" />
            <span className="text-base">{t("composer.dropHint")}</span>
          </div>
        </div>
      )}
      {inputBody}
    </ComposerFrame>
  )
}
