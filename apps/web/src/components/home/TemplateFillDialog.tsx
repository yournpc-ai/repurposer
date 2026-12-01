import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button-clean"
import { Dialog } from "@/components/ui/dialog-clean"
import { TextField } from "@/components/ui/text-field-clean"
import { fetchSlotPreview, type ExternalSkillReference, type SlotPreviewResponse } from "@/lib/skills"
import { stagedFileKey } from "@/lib/stagedFiles"
import { useStagingUploads } from "@/lib/stagingUploads"
import { useProjectLaunch, type LaunchInput } from "@/lib/useProjectLaunch"

const uploadTypes: Record<string, string | undefined> = {
  image: "image/png,image/jpeg,image/webp",
  video: "video/mp4,video/quicktime,video/webm",
}

export function TemplateFillDialog({ reference, onClose }: { reference: ExternalSkillReference; onClose: () => void }) {
  const { t, i18n } = useTranslation()
  const locale = i18n.language.startsWith("zh") ? "zh" : "en"
  const [preview, setPreview] = useState<SlotPreviewResponse>()
  const [error, setError] = useState<string>()
  const [files, setFiles] = useState<Record<string, string>>({})
  const { staged, addFiles, retryStaged } = useStagingUploads()
  const { launching, launch } = useProjectLaunch()
  useEffect(() => {
    const controller = new AbortController()
    setError(undefined)
    fetchSlotPreview(reference.skill_version_id, { locale }, controller.signal)
      .then(data => { if (!controller.signal.aborted) setPreview(data) })
      .catch((reason: Error) => { if (!controller.signal.aborted) setError(reason.message) })
    return () => controller.abort()
  }, [reference.skill_version_id, locale])

  const selected = staged.filter(item => Object.values(files).includes(stagedFileKey(item.file)))
  return (
    <Dialog open title={preview?.name || t("recipes.shelf.useTemplate")} onOpenChange={open => { if (!open && !launching) onClose() }}>
      {error ? <p role="alert">{error}</p> : !preview ? <p role="status">{t("common.loading")}</p> : (
        <form className="grid gap-4" onSubmit={event => {
          event.preventDefault()
          const data = new FormData(event.currentTarget)
          const slots: NonNullable<LaunchInput["templateSlots"]> = {}
          for (const slot of preview.slots) {
            if (uploadTypes[slot.kind]) {
              const upload = selected.find(item => stagedFileKey(item.file) === files[slot.code])
              if (upload?.status !== "done") return
              slots[slot.code] = { uploadId: upload.localId }
            } else {
              const value = data.get(slot.code + "-value")
              slots[slot.code] = { text: String(data.get(slot.code)), ...(value !== null && { value: String(value) }) }
            }
          }
          void launch({ prompt: t("recipes.shelf.applyNamed", { name: preview.name }), mentions: [],
            staged: selected, skill: reference, templateSlots: slots })
        }}>
          {preview.slots.map(slot => {
            const translated = locale === "zh" ? slot.label_zh : slot.label_en
            const label = translated.includes(slot.code) ? translated : `${slot.code} ${translated}`
            const upload = selected.find(item => stagedFileKey(item.file) === files[slot.code])
            return <div key={slot.code} className="grid gap-2">
              {uploadTypes[slot.kind] ? <>
                <TextField type="file" required label={label} accept={uploadTypes[slot.kind]} onChange={event => {
                  const file = event.target.files?.[0]
                  setFiles(previous => ({ ...previous, [slot.code]: file ? stagedFileKey(file) : "" }))
                  if (file) addFiles([file])
                }} />
                {upload?.status === "uploading" && <span role="status">{Math.round(upload.progress * 100)}%</span>}
                {upload?.status === "error" && <Button type="button" onClick={() => retryStaged(upload)}>{t("common.retry")}</Button>}
              </> : <>
                <TextField label={label} name={slot.code} required maxLength={320} />
                {slot.value_kind &&
                  <TextField label={t(slot.value_kind === "detail" ? "recipes.shelf.slotDetail" : "recipes.shelf.slotValue")}
                    type={slot.value_kind === "number" ? "number" : "text"} step="any" name={slot.code + "-value"} required />}
              </>}
            </div>
          })}
          <Button type="submit" variant="primary" loading={launching}
            disabled={!preview.slots.length || selected.some(item => item.status !== "done")}>
            {t("recipes.shelf.createTemplate")}
          </Button>
        </form>
      )}
    </Dialog>
  )
}
