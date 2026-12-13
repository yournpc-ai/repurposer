import type { ComponentProps, ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { ComposerSendButton } from "./ComposerSendButton"
import { ComposerUploadButton } from "./ComposerUploadButton"

export function ThreadComposerBody({ children, onFiles, settings, send }: {
  children: ReactNode
  onFiles?: (files: File[]) => void
  settings?: ReactNode
  send: ComponentProps<typeof ComposerSendButton>
}) {
  const { t } = useTranslation()
  return (
    <>
      {children}
      <div className="flex items-center">
        <ComposerUploadButton
          label={t("generationOverlay.attachFiles")}
          disabled={!onFiles}
          onFiles={onFiles ?? (() => {})}
        />
        <span className="min-w-0 flex-1" />
        {settings}
        <ComposerSendButton {...send} />
      </div>
    </>
  )
}
