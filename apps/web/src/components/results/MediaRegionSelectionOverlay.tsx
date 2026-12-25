"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import type { PointerEvent as ReactPointerEvent, RefObject } from "react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button-clean"
import { ViewfinderCorners } from "@/components/workbench/RegionNotePopover"
import {
  formatMediaTimeMs,
  makeMediaPointSelection,
  makeMediaRegionSelection,
  REGION_DRAG_THRESHOLD_PX,
  videoContentRect,
} from "@/lib/mediaRegionSelection"
import type {
  MediaRegionSelectionControl,
  MediaRegionSelection,
  PixelRect,
} from "./mediaRegionSelection"

const SPOTLIGHT_SHADOW =
  "0 0 0 1px rgba(0, 0, 0, 0.45), 0 0 0 9999px rgba(0, 0, 0, 0.48)"

export function MediaRegionSelectionOverlay({
  videoRef,
  mediaRef,
  control,
  autoCommit = false,
  allowDirectDrag = false,
  hideDefaultControls = false,
  onClickTogglePlay,
  onDraggingChange,
}: {
  videoRef?: RefObject<HTMLVideoElement | null>
  mediaRef?: RefObject<HTMLVideoElement | HTMLImageElement | null>
  control: MediaRegionSelectionControl
  autoCommit?: boolean
  /** When true, dragging >= 6px directly on the canvas starts a box selection without toggling annotate first; clicking (< 6px) calls onClickTogglePlay. */
  allowDirectDrag?: boolean
  /** Hide the built-in bottom confirmation bar when the host renders an inline RegionNotePopover instead. */
  hideDefaultControls?: boolean
  onClickTogglePlay?: () => void
  onDraggingChange?: (dragging: boolean) => void
}) {
  const { t } = useTranslation()
  const overlayRef = useRef<HTMLDivElement>(null)
  const pointerIdRef = useRef<number | null>(null)
  const originRef = useRef<{
    x: number
    y: number
    clientX: number
    clientY: number
    dragged: boolean
    directDrag: boolean
  } | null>(null)
  const mediaTimeRef = useRef(0)
  const [content, setContent] = useState<PixelRect>({ x: 0, y: 0, width: 0, height: 0 })
  const [draft, setDraft] = useState<PixelRect | null>(null)
  const [draftSelection, setDraftSelection] = useState<MediaRegionSelection | null>(null)
  const [stageHovered, setStageHovered] = useState(false)

  const getMediaElement = useCallback(
    () => mediaRef?.current ?? videoRef?.current ?? null,
    [mediaRef, videoRef],
  )

  const getSourceSize = useCallback((el: HTMLVideoElement | HTMLImageElement | null) => {
    if (!el) return { width: 0, height: 0 }
    if ("videoWidth" in el) {
      return { width: el.videoWidth, height: el.videoHeight }
    }
    return { width: el.naturalWidth, height: el.naturalHeight }
  }, [])

  const measure = useCallback(() => {
    const overlay = overlayRef.current
    const media = getMediaElement()
    if (!overlay || !media) return
    const bounds = overlay.getBoundingClientRect()
    setContent(videoContentRect(
      { width: bounds.width, height: bounds.height },
      getSourceSize(media),
    ))
  }, [getMediaElement, getSourceSize])

  useEffect(() => {
    const media = getMediaElement()
    measure()
    if (control.enabled && media && "pause" in media) media.pause()
    window.addEventListener("resize", measure)
    media?.addEventListener("loadedmetadata", measure)
    media?.addEventListener("load", measure)
    media?.addEventListener("resize", measure)
    const ro = typeof ResizeObserver !== "undefined" && overlayRef.current
      ? new ResizeObserver(measure)
      : null
    if (overlayRef.current) ro?.observe(overlayRef.current)
    return () => {
      window.removeEventListener("resize", measure)
      media?.removeEventListener("loadedmetadata", measure)
      media?.removeEventListener("load", measure)
      media?.removeEventListener("resize", measure)
      ro?.disconnect()
    }
  }, [control.enabled, getMediaElement, measure])

  const pointInContent = (event: ReactPointerEvent<HTMLDivElement>) => {
    const overlay = overlayRef.current
    if (!overlay) return null
    const bounds = overlay.getBoundingClientRect()
    const media = getMediaElement()
    const measured =
      content.width > 0 && content.height > 0
        ? content
        : videoContentRect(
            { width: bounds.width, height: bounds.height },
            getSourceSize(media),
          )
    if (measured.width <= 0 || measured.height <= 0) return null
    if (content.width <= 0 || content.height <= 0) setContent(measured)
    return {
      x: Math.min(measured.width, Math.max(0, event.clientX - bounds.left - measured.x)),
      y: Math.min(measured.height, Math.max(0, event.clientY - bounds.top - measured.y)),
      measured,
    }
  }

  const clearDrag = () => {
    pointerIdRef.current = null
    originRef.current = null
    setDraft(null)
    setDraftSelection(null)
    onDraggingChange?.(false)
  }

  const canInteract = control.enabled || allowDirectDrag

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!canInteract || (event.pointerType === "mouse" && event.button !== 0)) return
    const hit = pointInContent(event)
    if (!hit) return
    const overlay = overlayRef.current
    const media = getMediaElement()
    const sourceSize = getSourceSize(media)
    if (!overlay || !media || sourceSize.width <= 0 || sourceSize.height <= 0) return
    const directDrag = !control.enabled
    event.preventDefault()
    event.stopPropagation()
    if (!directDrag && "pause" in media) media.pause()
    mediaTimeRef.current = "currentTime" in media ? media.currentTime : 0
    pointerIdRef.current = event.pointerId
    originRef.current = {
      x: hit.x,
      y: hit.y,
      clientX: event.clientX,
      clientY: event.clientY,
      dragged: false,
      directDrag,
    }
    setDraft(null)
    setDraftSelection(null)
    overlay.setPointerCapture?.(event.pointerId)
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (pointerIdRef.current !== event.pointerId || !originRef.current) return
    const origin = originRef.current
    // On touch screens outside explicit annotate mode, tap toggles playback without accidental drag boxes.
    if (origin.directDrag && event.pointerType === "touch") return
    const hit = pointInContent(event)
    if (!hit) return
    event.preventDefault()
    event.stopPropagation()
    if (!origin.dragged && Math.hypot(event.clientX - origin.clientX, event.clientY - origin.clientY) < REGION_DRAG_THRESHOLD_PX) {
      return
    }
    if (!origin.dragged && origin.directDrag) {
      const media = getMediaElement()
      if (media && "pause" in media) {
        media.pause()
        mediaTimeRef.current = "currentTime" in media ? media.currentTime : 0
      }
    }
    if (!origin.dragged) onDraggingChange?.(true)
    origin.dragged = true
    const next = {
      x: Math.min(origin.x, hit.x),
      y: Math.min(origin.y, hit.y),
      width: Math.abs(hit.x - origin.x),
      height: Math.abs(hit.y - origin.y),
    }
    setDraft(next)
    setDraftSelection(next.width > 0 && next.height > 0
      ? makeMediaRegionSelection({
          viewportRect: next,
          viewportSize: { width: hit.measured.width, height: hit.measured.height },
          sourceSize: getSourceSize(getMediaElement()),
          mediaTimeSeconds: mediaTimeRef.current,
        })
      : null)
  }

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const origin = originRef.current
    if (pointerIdRef.current !== event.pointerId || !origin) return
    event.preventDefault()
    event.stopPropagation()
    const media = getMediaElement()
    const sourceSize = getSourceSize(media)
    const distance = Math.hypot(event.clientX - origin.clientX, event.clientY - origin.clientY)
    const isDrag = !(origin.directDrag && event.pointerType === "touch") && (origin.dragged || distance >= REGION_DRAG_THRESHOLD_PX)
    const hit = pointInContent(event)
    const viewport = hit?.measured ?? content

    if (origin.directDrag && !isDrag) {
      if (overlayRef.current?.hasPointerCapture?.(event.pointerId)) {
        overlayRef.current.releasePointerCapture(event.pointerId)
      }
      clearDrag()
      onClickTogglePlay?.()
      return
    }

    let selection: MediaRegionSelection | null = null
    if (isDrag && sourceSize.width > 0 && sourceSize.height > 0 && hit) {
      const next = {
        x: Math.min(origin.x, hit.x),
        y: Math.min(origin.y, hit.y),
        width: Math.abs(hit.x - origin.x),
        height: Math.abs(hit.y - origin.y),
      }
      if (next.width > 0 && next.height > 0) {
        selection = makeMediaRegionSelection({
          viewportRect: next,
          viewportSize: { width: viewport.width, height: viewport.height },
          sourceSize,
          mediaTimeSeconds: mediaTimeRef.current,
        })
      }
    }
    if (!selection && !origin.directDrag && sourceSize.width > 0 && sourceSize.height > 0) {
      selection = makeMediaPointSelection({
        point: origin,
        viewportSize: { width: viewport.width, height: viewport.height },
        sourceSize,
        mediaTimeSeconds: mediaTimeRef.current,
      })
    }
    if (selection && selection.sourceRect.width > 0 && selection.sourceRect.height > 0) {
      control.onChange(selection)
      if (autoCommit) control.onDone(selection)
    }
    if (overlayRef.current?.hasPointerCapture?.(event.pointerId)) {
      overlayRef.current.releasePointerCapture(event.pointerId)
    }
    clearDrag()
  }

  const selectedRect = control.value && content.width > 0 && content.height > 0 ? {
    x: control.value.normalizedRect.x * content.width,
    y: control.value.normalizedRect.y * content.height,
    width: control.value.normalizedRect.width * content.width,
    height: control.value.normalizedRect.height * content.height,
  } : null
  const visibleRect = draft ?? selectedRect
  const value = control.value
  const summaryValue = draftSelection ?? value
  const summary = summaryValue ? t("chat.outputViewer.regionSummary", {
    time: formatMediaTimeMs(summaryValue.mediaTimeMs),
    sourceWidth: summaryValue.sourceSize.width,
    sourceHeight: summaryValue.sourceSize.height,
    x: summaryValue.sourceRect.x,
    y: summaryValue.sourceRect.y,
    width: summaryValue.sourceRect.width,
    height: summaryValue.sourceRect.height,
  }) : null
  const maskRect = visibleRect && visibleRect.width > 0 && visibleRect.height > 0 ? visibleRect : null
  const isPointMarker = Boolean(maskRect && maskRect.width <= 24 && maskRect.height <= 24)

  return (
    <div
      ref={overlayRef}
      className={`absolute inset-0 z-10 overflow-hidden select-none ${
        control.enabled
          ? "cursor-crosshair touch-none"
          : allowDirectDrag
            ? "cursor-pointer sm:touch-none"
            : "pointer-events-none"
      }`}
      data-no-viewer-gesture
      onPointerEnter={() => setStageHovered(true)}
      onPointerLeave={() => setStageHovered(false)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={(event) => {
        if (pointerIdRef.current !== event.pointerId) return
        event.stopPropagation()
        clearDrag()
      }}
    >
      {control.enabled && !maskRect ? (
        <>
          <div
            aria-hidden="true"
            data-slot="annotate-mask"
            className="pointer-events-none absolute inset-0 bg-black/38 transition-opacity duration-150 motion-reduce:transition-none"
          />
          <ViewfinderCorners />
        </>
      ) : null}

      {maskRect && isPointMarker ? (
        <>
          <div
            aria-hidden="true"
            data-slot="annotate-mask"
            className="pointer-events-none absolute inset-0 bg-black/38"
          />
          <div
            data-media-annotation="point"
            className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2"
            style={{
              left: content.x + maskRect.x + maskRect.width / 2,
              top: content.y + maskRect.y + maskRect.height / 2,
            }}
          >
            <span className="flex size-5 items-center justify-center rounded-full border-[1.5px] border-white bg-black/35 shadow-[0_0_0_1px_rgba(0,0,0,0.45)]">
              <span className="size-1.5 rounded-full bg-white" />
            </span>
          </div>
        </>
      ) : maskRect ? (
        <div
          data-media-annotation="box"
          className="pointer-events-none absolute rounded-sm border border-white/95"
          style={{
            left: content.x + maskRect.x,
            top: content.y + maskRect.y,
            width: maskRect.width,
            height: maskRect.height,
            boxShadow: SPOTLIGHT_SHADOW,
          }}
        >
          {draftSelection ? (
            <span className="pointer-events-none absolute -top-6 left-0 whitespace-nowrap rounded-sm bg-black/75 px-1.5 py-0.5 font-mono text-xs tabular-nums text-white">
              {`${Math.round(draftSelection.sourceRect.width)}×${Math.round(draftSelection.sourceRect.height)}`}
            </span>
          ) : null}
        </div>
      ) : null}

      {control.enabled && !hideDefaultControls ? (
        <div
          className={`overlay-surface absolute bottom-3 left-1/2 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 flex-wrap items-center justify-center gap-x-3 gap-y-2 rounded-lg border border-subtle px-3 py-2 text-center text-xs text-foreground transition-all duration-200 ease-out motion-reduce:transition-none ${
            !value && (stageHovered || draft)
              ? "pointer-events-none translate-y-4 opacity-0"
              : "translate-y-0 opacity-100"
          }`}
          onPointerDown={(event) => event.stopPropagation()}
          onPointerMove={(event) => event.stopPropagation()}
          onPointerUp={(event) => event.stopPropagation()}
        >
          <span className="min-w-0" aria-live="polite">
            {summary ?? t(content.width > 0
              ? "chat.outputViewer.annotateHint"
              : "chat.outputViewer.regionLoading")}
          </span>
          <div className="flex shrink-0 items-center gap-1">
            {value ? (
              <>
                <Button variant="ghost" size="sm" onClick={control.onReselect}>
                  {t("chat.outputViewer.reselectRegion")}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => control.onDone()}>
                  {t("chat.outputViewer.referenceRegion")}
                </Button>
              </>
            ) : null}
            <Button variant="ghost" size="sm" onClick={control.onCancel}>
              {t("common.cancel")}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
