"use client"

import type { ReactNode } from "react"
import type { Demo } from "@/lib/showcase"
import { Button } from "@/components/ui/button-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import { Spinner } from "@/components/ui/spinner-clean"
import { X } from "@/components/ui/icons"
import { useTranslation } from "react-i18next"

import {
  fileFormatLabel,
  fileIconFor,
  formatChipDuration,
  useStagedFileMeta,
} from "@/lib/stagedFiles"
import { cn } from "@/lib/utils"

export interface ReferenceChipItem {
  demo: Demo
  remove: () => void
}

export interface StagedChipItem {
  localId: string
  file: File
  status: "uploading" | "done" | "error"
  progress: number
}

/** Staged asset chips — the composer's TOP band (the "what I have" list
 * reads above the "what I want" text). Typed anatomy: video = thumbnail
 * sliver + duration, audio = waveform-family icon + duration, image =
 * thumbnail, doc/slides = icon tile + format label; × removes the file.
 * Batch A lifecycle (2026-09-18): each chip carries its upload state —
 * uploading = spinner + real %, error = a retry affordance, done = the
 * typed meta label as before. */
export function AssetChips<T extends StagedChipItem>({
  items,
  onRemove,
  onRetry,
  className,
  reference,
}: {
  items: T[]
  onRemove: (item: T) => void
  onRetry: (item: T) => void
  reference?: ReferenceChipItem
  className?: string
}) {
  const { t, i18n } = useTranslation()
  if (!reference && items.length === 0) return null
  const demo = reference?.demo
  const isTemplate = Boolean(demo && (demo.templateId || demo.templateReference))
  const title = demo && ((i18n.resolvedLanguage ?? i18n.language).startsWith("zh") ? demo.titleZh || demo.title : demo.title)
  return (
    <div className={cn("mb-3 flex flex-wrap gap-2", className)}>
      {reference && demo && title && (
        <ChipFrame name={title} onRemove={reference.remove} kind={isTemplate ? "template" : "reference"}>
          {demo.poster
            ? <img src={demo.poster} className={thumbClass} alt="" />
            : <video src={demo.src + "#t=0.001"} className={thumbClass} muted playsInline preload="metadata" aria-hidden />}
          <span className="min-w-0 truncate" title={title}>{title}</span>
          {isTemplate && (
            <span className="shrink-0 rounded bg-background/70 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
              {t("recipes.shelf.template")}
            </span>
          )}
        </ChipFrame>
      )}
      {items.map((item) => (
        <AssetChip
          key={item.localId}
          item={item}
          onRemove={() => onRemove(item)}
          onRetry={() => onRetry(item)}
        />
      ))}
    </div>
  )
}

const thumbClass = "h-6 w-6 flex-none rounded-[5px] object-cover"

function ChipFrame({ name, onRemove, state, kind, children }: {
  name: string; onRemove: () => void; state?: StagedChipItem["status"]; kind?: string; children: ReactNode
}) {
  const { t } = useTranslation()
  return (
    <span data-upload-state={state} data-chip-kind={kind}
      className="inline-flex h-8 max-w-52 min-w-0 items-center gap-1.5 rounded-md bg-muted py-0 pr-1.5 pl-1 text-xs text-foreground">
      {children}
      <IconButton label={`${t("common.remove")} ${name}`} size="sm" icon={<X />} onClick={onRemove} />
    </span>
  )
}

function AssetChip({
  item,
  onRemove,
  onRetry,
}: {
  item: StagedChipItem
  onRemove: () => void
  onRetry: () => void
}) {
  const { t } = useTranslation()
  const { file } = item
  const meta = useStagedFileMeta(file)
  const Icon = fileIconFor(file)
  const isAv = file.type.startsWith("video/") || file.type.startsWith("audio/")
  const metaLabel = isAv
    ? meta.duration !== undefined
      ? formatChipDuration(meta.duration)
      : null
    : fileFormatLabel(file)

  return (
    <ChipFrame name={file.name} onRemove={onRemove} state={item.status}>
      {meta.thumbUrl ? (
        <img
          src={meta.thumbUrl}
          alt=""
          className={thumbClass}
        />
      ) : (
        <span className="flex h-6 w-6 flex-none items-center justify-center rounded-[5px] bg-icon-chip">
          <Icon className="h-3.5 w-3.5 text-muted-foreground" />
        </span>
      )}
      <span className="min-w-0 truncate" title={file.name}>{file.name}</span>
      {item.status === "uploading" ? (
        <span className="flex flex-none items-center gap-1 text-[10px] text-meta-foreground">
          <Spinner size={12} />
          {Math.round(item.progress * 100)}%
        </span>
      ) : item.status === "error" ? (
        <Button variant="ghost" size="sm" onClick={onRetry}>{t("composer.uploadRetry")}</Button>
      ) : metaLabel ? (
        <span className="flex-none text-[10px] text-meta-foreground">{metaLabel}</span>
      ) : null}
    </ChipFrame>
  )
}
