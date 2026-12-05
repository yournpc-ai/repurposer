import { useRef } from "react"
import { Plus } from "@/components/ui/icons"
import { Tooltip } from "@/components/ui/tooltip-clean"
import { ASSETS_ACCEPT } from "@/lib/stagedFiles"
import { ComposerIconButton } from "./ComposerIconButton"

export function ComposerUploadButton({ label, onFiles, disabled, "data-tour": tour }: {
  label: string
  onFiles: (files: File[]) => void
  disabled?: boolean
  "data-tour"?: string
}) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <Tooltip className="composer-tip" content={label} side="top">
        <ComposerIconButton icon={Plus} label={label} title="" disabled={disabled}
          data-tour={tour} onClick={() => input.current?.click()} />
      </Tooltip>
      <input ref={input} type="file" accept={ASSETS_ACCEPT} multiple hidden
        onChange={event => {
          const files = Array.from(event.currentTarget.files ?? [])
          event.currentTarget.value = ""
          if (files.length) onFiles(files)
        }} />
    </>
  )
}
