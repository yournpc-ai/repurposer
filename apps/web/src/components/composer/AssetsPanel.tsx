"use client"

import { useRef, useState } from "react"
import { Button } from "@/components/ui/button-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import { Spinner } from "@/components/ui/spinner-clean"
import { useTranslation } from "react-i18next"
import { Plus, X } from "@/components/ui/icons"

import {
  ASSETS_ACCEPT,
  fileFormatLabel,
  fileIconFor,
  formatChipDuration,
  formatFileSize,
  useStagedFileMeta,
} from "@/lib/stagedFiles"
import { useLibraryMaterials, uploadLibraryMaterial } from "@/lib/libraryMaterials"
import type { EntityMention } from "@/lib/mentions"
import type { StagingUpload } from "@/lib/stagingUploads"

/** Assets picker panel — the frosted Popover the Assets pill opens
 * (side="bottom"). Picker weight, not manager: upload row + typed file rows
 * + ×; deep asset management belongs to a future asset-center page.
 * Row anatomy (the 2026-08-21 mock, promoted): a square typed tile (file
 * column = SQUARE, identity column stays round) + name / typed-meta two
 * lines + a vertically-centered ×. Batch A lifecycle (2026-09-18): rows
 * carry the same upload state as the chips band (spinner + % / retry). */
export function AssetsPanel({
  items,
  onAdd,
  onMention,
  onRemove,
  onRetry,
}: {
  onMention: (mention: EntityMention) => void
  items: StagingUpload[]
  onAdd: (picked: File[]) => void
  onRemove: (item: StagingUpload) => void
  onRetry: (item: StagingUpload) => void
}) {
  const { t } = useTranslation()
  const library = useLibraryMaterials()
  const libraryInput = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  return (
    <div className="flex flex-col gap-1">
      <input
        ref={inputRef}
        type="file"
        multiple
        className="hidden"
        accept={ASSETS_ACCEPT}
        onChange={(e) => {
          onAdd(Array.from(e.target.files ?? []))
          // Reset so picking the same file again after removal still fires.
          e.target.value = ""
        }}
      />

      <h3 className="px-1 text-xs font-medium">{t("composer.projectMaterials")}</h3>
      <Button
        variant="secondary"
        onClick={() => inputRef.current?.click()}
        icon={<Plus />}
      >
        {t("composer.assetsUpload")}
      </Button>

      {items.length > 0 && (
        <div className="mt-1 flex max-h-56 flex-col gap-0.5 overflow-y-auto no-scrollbar">
          {items.map((item) => (
            <AssetPanelRow
              key={item.localId}
              item={item}
              onRemove={() => onRemove(item)}
              onRetry={() => onRetry(item)}
            />
          ))}
        </div>
      )}

      <p className="mt-1 px-0.5 text-[10px] leading-relaxed text-meta-foreground">
        {t("composer.assetsFormats")}
      </p>
      <h3 className="mt-2 px-1 text-xs font-medium">{t("composer.assetLibrary")}</h3>
      <input type="file" accept={ASSETS_ACCEPT} hidden ref={libraryInput} onChange={async (event) => {
        const file = event.currentTarget.files?.[0]
        event.currentTarget.value = ""
        if (!file) return
        setUploading(true)
        try {
          const asset = await uploadLibraryMaterial(file)
          onMention({ type: "asset", id: asset.id, label: asset.title })
        } catch {
          // apiFetch displays the upload error. Keep the picker open for retry.
        } finally {
          setUploading(false)
        }
      }} />
      <Button variant="secondary" disabled={uploading} onClick={() => libraryInput.current?.click()}
        icon={uploading ? <Spinner size={12} /> : <Plus />}>
        {t("composer.libraryUpload")}
      </Button>
      {library.state !== "ready" && <span role="status" className="px-1 text-xs text-muted-foreground">
        {t(library.state === "error" ? "composer.libraryUnavailable" : "composer.libraryLoading")}
      </span>}
      <div className="max-h-40 overflow-y-auto">
        {library.items.map((asset) => <button key={asset.id} type="button"
          className="block w-full truncate rounded-md px-2 py-2 text-left text-xs hover:bg-accent"
          onClick={() => onMention({ type: "asset", id: asset.id, label: asset.title })}>
          {asset.title}
        </button>)}
      </div>
    </div>
  )
}

function AssetPanelRow({
  item,
  onRemove,
  onRetry,
}: {
  item: StagingUpload
  onRemove: () => void
  onRetry: () => void
}) {
  const { t } = useTranslation()
  const { file } = item
  const meta = useStagedFileMeta(file)
  const Icon = fileIconFor(file)
  const isVideo = file.type.startsWith("video/")
  const isAudio = file.type.startsWith("audio/")
  const isImage = file.type.startsWith("image/")

  // Typed meta line: AV = "Video · 12:34 · 480 MB" (duration joins when the
  // probe lands), image = "Image · 480 KB", doc = "PDF · 12 MB" (the format
  // ext is the informative bit — page counts would take pdf.js, never worth
  // a row). Upload state replaces the whole line while it matters.
  const size = formatFileSize(file.size)
  const metaLine =
    isVideo || isAudio
      ? [
          t(isVideo ? "composer.fileKinds.video" : "composer.fileKinds.audio"),
          meta.duration !== undefined ? formatChipDuration(meta.duration) : null,
          size,
        ]
          .filter(Boolean)
          .join(" · ")
      : isImage
        ? [t("composer.fileKinds.image"), size].join(" · ")
        : [fileFormatLabel(file), size].join(" · ")

  return (
    <div className="flex items-center gap-2.5 rounded-md px-1.5 py-1.5">
      {meta.thumbUrl ? (
        <img
          src={meta.thumbUrl}
          alt=""
          className="h-9 w-9 flex-none rounded-md object-cover"
        />
      ) : (
        <span className="flex h-9 w-9 flex-none items-center justify-center rounded-md bg-icon-chip">
          <Icon className="h-3.5 w-3.5 text-muted-foreground" />
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xs font-medium text-foreground">
          {file.name}
        </span>
        {item.status === "uploading" ? (
          <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
            <Spinner size={12} />
            {Math.round(item.progress * 100)}%
          </span>
        ) : item.status === "error" ? (
          <Button variant="ghost" size="sm" onClick={onRetry}>
            {t("composer.uploadFailed")}
          </Button>
        ) : (
          <span className="block truncate text-[11px] text-muted-foreground">
            {metaLine}
          </span>
        )}
      </span>
      <IconButton
        icon={<X />}
        label={`${t("common.remove")} ${file.name}`}
        size="sm"
        onClick={onRemove}
      />
    </div>
  )
}
