import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import { Plus, Upload } from "@/components/ui/icons"
import { apiFetch } from "@/lib/api"
import { chatAttachmentFromAsset, type FirstMessageHandoff } from "@/lib/chatAttachments"
import { inferAssetType } from "@/lib/asset-type"
import { type SkillOption } from "@/lib/skills"
import { cn } from "@/lib/utils"
import {
  assetTypeKind,
  outputMentionLabel,
  outputMentionName,
  type ChatMention,
  type MentionContext,
} from "@/lib/mentions"
import { MentionEditor, type MentionEditorHandle } from "@/components/mentions/MentionEditor"
import { Card } from "@/components/ui/card-clean"
import { useOptionalWorkbench } from "@/components/workbench/WorkbenchContext"
import { ContextRing } from "@/components/composer/ContextRing"
import { AssetsPanel } from "@/components/composer/AssetsPanel"
import { ComposerPanelButton } from "@/components/composer/ComposerPanelButton"
import { ComposerSendButton } from "@/components/composer/ComposerSendButton"
import { ReasoningEffortPill } from "@/components/composer/ReasoningEffortPill"
import type { ReasoningEffort } from "@/lib/reasoningEffort"
import { AssetChips } from "@/components/home/AssetChips"
import type { Output } from "@/lib/types"
import { acceptsStagedFile, probeMediaDims } from "@/lib/stagedFiles"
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
  reasoningEffort: ReasoningEffort
  setReasoningEffort: (value: ReasoningEffort) => void
}) {
  const { t } = useTranslation()
  const workbench = useOptionalWorkbench()
  const [input, setInput] = useState("")
  const [mentions, setMentions] = useState<ChatMention[]>([])
  const [selectedSkill, setSelectedSkill] = useState<SkillOption | null>(null)
  const inputMirrorRef = useRef("")
  const handleEditorChange = useCallback((text: string, ms: ChatMention[]) => {
    inputMirrorRef.current = text
    setInput(text)
    setMentions(ms)
  }, [])

  const [staged, setStaged] = useState<StagedUpload[]>([])

  const [assetsOpen, setAssetsOpen] = useState(false)
  const [assets, setAssets] = useState<ProjectAsset[]>([])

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
    workbench.registerMentionHandler((mention) => {
      editorRef.current?.insertMention(mention)
      requestAnimationFrame(() => editorRef.current?.focus())
    })
    workbench.registerTextHandler((text) => {
      editorRef.current?.insertText(text)
      requestAnimationFrame(() => editorRef.current?.focus())
    })
    return () => {
      workbench.registerMentionHandler(null)
      workbench.registerTextHandler(null)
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
    return {
      assets: assets.map((asset) => {
        const kind = assetTypeKind(asset.type)
        const name = asset.title || assetNames.get(asset.id)
        return { id: asset.id, kind, name: name && name !== asset.id ? name : t(`mentions.fileType.${kind}`) }
      }),
      outputs: [
        ...new Map(
          [
            ...globalReferences.outputs.map((o) => ({
              id: o.id,
              label: o.name || t("chat.videoStoryboard.title"),
              chipLabel: o.name || t("chat.videoStoryboard.title"),
              kind: o.type,
            })),
            ...chatOutputs.map((o) => ({
              id: o.id,
              label: outputMentionName(o, t(`chat.anchorCards.types.${o.type}`)),
              chipLabel: outputMentionLabel(o, t(`chat.anchorCards.types.${o.type}`)),
              kind: o.type,
            })),
          ].map((o) => [o.id, o]),
        ).values(),
      ].filter((o) => currentOutputIds.has(o.id) && ["clip", "film", "video"].includes(o.kind)),
    }
  }, [assets, chatOutputs, globalReferences, t])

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

  const { dragging: fileDragging, dropProps: fileDropProps } = useFileDrop((files) => {
    const accepted = files.filter(acceptsStagedFile)
    if (accepted.length === 0) {
      if (files.length > 0) toast.error(t("composer.dropInvalid"))
      return
    }
    handleFilesPicked(accepted)
  })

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

  const handleSend = async () => {
    const ready = staged.filter(
      (s): s is StagedUpload & { asset: ProjectAsset } => s.status === "done" && !!s.asset,
    )
    if ((!input.trim() && !ready.length) || chatBusy || staged.some((s) => s.status === "uploading")) return
    const draft = {
      text: input.trim(),
      mentions,
      skill: selectedSkill?.reference,
      attachments: ready.map((s) =>
        chatAttachmentFromAsset(s.asset, { name: s.file.name, size: s.size ?? s.file.size }),
      ),
    }
    editorRef.current?.clear()
    setStaged((prev) => prev.filter((s) => s.status !== "done"))
    if (!(await send(draft)) && !inputMirrorRef.current) {
      editorRef.current?.insertText(draft.text)
      for (const mention of mentions) editorRef.current?.insertMention(mention)
      setSelectedSkill(selectedSkill)
      setStaged((prev) => [...ready, ...prev])
    } else if (ready.length) {
      void fetchAssets()
    }
  }
  const inputBody = (
    <>
      {staged.length > 0 && (
        <AssetChips items={staged} onRetry={retryStaged} onRemove={removeStaged} className="mb-0 px-1 pb-2" />
      )}

      <div>
        <MentionEditor
          ref={editorRef}
          placeholder={
            (mentionContext.outputs?.length ?? 0) > 0
              ? t("generationOverlay.chatPlaceholder")
              : t("generationOverlay.chatPlaceholderAssets")
          }
          mentionContext={mentionContext}
          selectedSkill={selectedSkill}
          onSkillChange={setSelectedSkill}
          onChange={handleEditorChange}
          onSubmit={handleSend}
          className="block max-h-48 min-h-11 w-full px-1 py-1 text-sm thin-scroll"
        />
        <div className="mt-1 flex items-center gap-1 px-1">
          <ComposerPanelButton
            icon={Plus}
            label={t("generationOverlay.attachFiles")}
            open={assetsOpen}
            onOpenChange={setAssetsOpen}
            popoverSide="top"
            align="start"
          >
            <AssetsPanel
              items={staged}
              onAdd={handleFilesPicked}
              onRemove={removeStaged}
              onRetry={retryStaged}
              onMention={(mention) => {
                setAssetsOpen(false)
                editorRef.current?.insertMention(mention)
              }}
            />
          </ComposerPanelButton>
          <ReasoningEffortPill
            value={reasoningEffort}
            onChange={setReasoningEffort}
            disabled={chatBusy}
            side="top"
          />
          <span className="min-w-0 flex-1" />
          <ContextRing conversationId={conversationId} newConversation={empty} />
          <ComposerSendButton
            stop={canStop}
            disabled={
              canStop
                ? false
                : chatBusy ||
                  (!input.trim() && !staged.some((s) => s.status === "done")) ||
                  staged.some((s) => s.status === "uploading")
            }
            onClick={canStop ? handleStop : handleSend}
            label={t(canStop ? "chat.stop" : "chat.send")}
          />
        </div>
      </div>
    </>
  )

  return (
    <Card
      data-slot="chat-composer"
      className={cn(
        "relative w-full rounded-[22px] border border-subtle bg-card",
        fileDragging && "outline-2 outline-dashed outline-ring",
      )}
      style={{
        ["--ui-crdc-radius" as string]: "22px",
        ["--ui-crdc-shadow" as string]: "none",
        ["--ui-crdc-pad" as string]: "12px 14px",
      }}
      {...fileDropProps}
    >
      {fileDragging && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
          <div className="overlay-surface flex items-center gap-2.5 rounded-2xl px-5 py-3 border border-subtle">
            <Upload className="size-4.5" />
            <span className="text-base">{t("composer.dropHint")}</span>
          </div>
        </div>
      )}
      {inputBody}
    </Card>
  )
}
