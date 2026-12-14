import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button-clean"
import { Checkbox } from "@/components/ui/checkbox-clean"
import { Dialog } from "@/components/ui/dialog-clean"
import { apiFetch } from "@/lib/api"

type RewindComposition = {
  composition_id: string
  name: string
  current_version: number
  current_version_id: string
  current_clip_count: number
  target_version: number
  target_version_id: string
  target_clip_count: number
  edit_count: number
}

type RewindPreview = {
  can_rewind: boolean
  blocked_reason: string | null
  retracted_turns: number
  compositions: RewindComposition[]
  documents: { id: string; title: string; frame_count: number }[]
  has_billed_artifacts: boolean
}

export type RewindResult = {
  restored_user_text: string
  retracted_turn_count: number
  retracted_document_ids: string[]
  reverted_compositions: RewindComposition[]
}

export function RewindConfirmDialog({
  conversationId, turnId, onCancel, onRewound,
}: {
  conversationId: string
  turnId: string
  onCancel: () => void
  onRewound: (result: RewindResult) => void
}) {
  const { t } = useTranslation()
  const path = `/api/v1/chat/conversations/${conversationId}/turns/${turnId}/rewind`
  const [preview, setPreview] = useState<RewindPreview | null>()
  const [attempt, setAttempt] = useState(0)
  const [restore, setRestore] = useState(true)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function load() {
      const res = await apiFetch(`${path}-preview`, { signal, toast: false })
      const data = res.ok ? await res.json() : null
      if (!signal.aborted) setPreview(data)
    }
    void load().catch(() => {
      if (!signal.aborted) setPreview(null)
    })
    return () => controller.abort()
  }, [path, attempt])

  function retry() {
    setPreview(undefined)
    setAttempt(n => n + 1)
  }

  async function confirm() {
    if (saving || !preview?.can_rewind) return
    setSaving(true)
    try {
      const res = await apiFetch(path, {
        method: "POST",
        body: { revert_timeline: restore && preview.compositions.length > 0 },
      })
      if (res.ok) onRewound(await res.json())
      else if (res.status === 409 || res.status === 404) retry()
    } catch {
      // apiFetch reports transport errors. Leave the draft and history intact.
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={open => { if (!open && !saving) onCancel() }}
      closeLabel={t("common.close")}
      closeButton={!saving}
      closeOnBackdrop={!saving}
      title={t("chat.rewind.title")}
      footer={
        <>
          <Button variant="secondary" disabled={saving} onClick={onCancel}>{t("common.cancel")}</Button>
          <Button loading={saving} disabled={!preview?.can_rewind} onClick={confirm}>
            {t("chat.rewind.confirm")}
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-sm leading-relaxed [overflow-wrap:anywhere]">
        {preview === undefined && <p role="status" className="text-muted-foreground">{t("chat.rewind.loading")}</p>}
        {preview && (
          <>
            <p>{t("chat.rewind.turns", { count: preview.retracted_turns })}</p>
            {preview.compositions.length > 0 && (
              <div className="space-y-2">
                <Checkbox
                  label={t("chat.rewind.timeline")}
                  checked={restore}
                  disabled={saving || !preview.can_rewind}
                  onChange={event => setRestore(event.target.checked)}
                />
                {restore ? (
                  <ul className="space-y-2 ps-6">
                    {preview.compositions.map(work => (
                      <li key={work.composition_id}>
                        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                          <span dir="auto">{work.name || t("common.untitled")}</span>
                          <span className="tabular-nums">v{work.current_version} → v{work.target_version}</span>
                        </div>
                        <p className="text-xs text-muted-foreground tabular-nums">
                          {work.target_clip_count === 0
                            ? t("chat.rewind.blank")
                            : <>{t("chat.rewind.edits", { count: work.edit_count })} · {t("chat.rewind.clips", {
                                current: work.current_clip_count, target: work.target_clip_count,
                              })}</>}
                        </p>
                      </li>
                    ))}
                  </ul>
                ) : <p className="ps-6 text-xs text-muted-foreground">{t("chat.rewind.keep")}</p>}
              </div>
            )}
            {preview.documents.length > 0 && (
              <div className="space-y-1">
                <p className="font-medium">{t("chat.rewind.documents")}</p>
                <ul className="list-disc space-y-1 ps-5 text-muted-foreground">
                  {preview.documents.map(doc => (
                    <li key={doc.id}>
                      <bdi>{doc.title || t("common.untitled")}</bdi>
                      {doc.frame_count > 0 && <> · {t("chat.rewind.frames", { count: doc.frame_count })}</>}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {preview.has_billed_artifacts && (
              <p className="text-xs leading-relaxed text-muted-foreground">{t("chat.rewind.billed")}</p>
            )}
          </>
        )}
        {preview !== undefined && !preview?.can_rewind && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p role="alert" className="min-w-32 flex-1">
              {preview ? preview.blocked_reason || t("chat.rewind.blocked") : t("chat.rewind.failed")}
            </p>
            <Button size="sm" variant="secondary" onClick={retry}>{t("common.retry")}</Button>
          </div>
        )}
      </div>
    </Dialog>
  )
}
