import { useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import { MediaLightbox } from "@/components/results/MediaLightbox"
import { Button } from "@/components/ui/button-clean"
import { CoverFlow, type CoverFlowItem } from "@/components/ui/cover-flow"
import { useOptionalWorkbench } from "@/components/workbench/WorkbenchContext"
import { apiFetch } from "@/lib/api"
import type { ProposalFrame } from "../domainTypes"

type Surface = "chat" | "document" | "cover"

function formatTimecode(seconds: number): string {
  const total = Math.max(0, Math.round(seconds))
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
}

function parseFrameCaption(frame: ProposalFrame, index: number, total: number): { title: string; subtitle: string } {
  const raw = (frame.intent || "").trim()
  const parts = raw.split(/\s*[·•—–-]\s*/)
  const hasLeadingTime = parts.length >= 2 && /^\d{1,2}:\d{2}/.test(parts[0])
  const timeLabel = hasLeadingTime
    ? parts[0].trim()
    : typeof frame.at_seconds === "number"
      ? formatTimecode(frame.at_seconds)
      : ""
  const title = hasLeadingTime ? parts.slice(1).join(" · ").trim() || raw : raw
  const counter = `${String(index + 1).padStart(2, "0")} / ${String(total).padStart(2, "0")}`
  return {
    title,
    subtitle: timeLabel ? `${counter} · ${timeLabel}` : counter,
  }
}

export function StyleFrames({ frames, surface }: {
  frames?: ProposalFrame[]
  surface: Surface
}) {
  const workbench = useOptionalWorkbench()
  if (!workbench || !frames?.length) return null
  if (surface === "cover") {
    return (
      <Frame
        key={frames[0].snapshot_id}
        frame={frames[0]}
        surface="cover"
        path={`/api/v1/chat/projects/${workbench.projectId}/style-frames/${frames[0].snapshot_id}`}
      />
    )
  }
  if (frames.length === 1) {
    return (
      <Frame
        key={frames[0].snapshot_id}
        frame={frames[0]}
        surface={surface}
        path={`/api/v1/chat/projects/${workbench.projectId}/style-frames/${frames[0].snapshot_id}`}
      />
    )
  }
  return <StyleFrameDeck frames={frames} surface={surface} projectId={workbench.projectId} />
}

interface LoadedFrameState {
  url: string
  aspect: number
  failed: boolean
}

function StyleFrameDeck({ frames, surface, projectId }: {
  frames: ProposalFrame[]
  surface: "chat" | "document"
  projectId: string
}) {
  const { t } = useTranslation()
  const figureRef = useRef<HTMLElement>(null)
  const reportedRef = useRef<Set<string>>(new Set())
  const [inView, setInView] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [loaded, setLoaded] = useState<Record<string, LoadedFrameState>>({})
  const defaultIndex = frames.length >= 3 ? Math.floor((frames.length - 1) / 2) : 0
  const [activeIndex, setActiveIndex] = useState(defaultIndex)
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null)

  const frameKeys = useMemo(
    () => frames.map(f => `${f.snapshot_id}`).join(","),
    [frames],
  )

  useEffect(() => {
    const node = figureRef.current
    if (!node) return
    if (typeof IntersectionObserver === "undefined") {
      setInView(true)
      return
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return
        observer.disconnect()
        setInView(true)
      },
      { rootMargin: "500px" },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [frameKeys])

  // Fetch authenticated PNG blobs once the rail approaches the viewport.
  useEffect(() => {
    if (!inView) return
    const controller = new AbortController()
    const { signal } = controller
    const objectUrls: string[] = []

    void Promise.all(
      frames.map(async frame => {
        const path = `/api/v1/chat/projects/${projectId}/style-frames/${frame.snapshot_id}`
        try {
          const response = await apiFetch(path, { signal, toast: false })
          if (!response.ok) throw new Error("Frame unavailable")
          const blob = await response.blob()
          if (signal.aborted) return
          const url = URL.createObjectURL(blob)
          objectUrls.push(url)
          const fallbackAspect = frame.width && frame.height ? frame.width / frame.height : 16 / 9
          setLoaded(prev => ({
            ...prev,
            [frame.snapshot_id]: { url, aspect: fallbackAspect, failed: false },
          }))
        } catch {
          if (!signal.aborted) {
            setLoaded(prev => ({
              ...prev,
              [frame.snapshot_id]: { url: "", aspect: 16 / 9, failed: true },
            }))
          }
        }
      }),
    )

    return () => {
      controller.abort()
      objectUrls.forEach(url => URL.revokeObjectURL(url))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inView, projectId, frameKeys, attempt])

  // Report visibility telemetry for whichever frame is currently centered and loaded.
  useEffect(() => {
    const frame = frames[activeIndex]
    if (!frame) return
    const state = loaded[frame.snapshot_id]
    if (!state?.url || reportedRef.current.has(frame.snapshot_id)) return
    const path = `/api/v1/chat/projects/${projectId}/style-frames/${frame.snapshot_id}`
    const report = () => {
      if (document.visibilityState !== "visible" || reportedRef.current.has(frame.snapshot_id)) return
      reportedRef.current.add(frame.snapshot_id)
      void apiFetch(path + "/visible", {
        method: "POST",
        toast: false,
        keepalive: true,
        body: { visible_at_ms: Date.now(), surface },
      }).then(response => {
        if (!response.ok) reportedRef.current.delete(frame.snapshot_id)
      }).catch(() => {
        reportedRef.current.delete(frame.snapshot_id)
      })
    }
    report()
    document.addEventListener("visibilitychange", report)
    return () => document.removeEventListener("visibilitychange", report)
  }, [activeIndex, frames, loaded, projectId, surface])

  const first = frames[0]
  const ratio = first.width && first.height ? first.width / first.height : 16 / 9
  const geometry = useMemo(() => {
    if (ratio >= 1.1) {
      return { itemWidth: 460, itemHeight: Math.round(460 / ratio), angle: 36, maxWidthRatio: 0.78 }
    }
    if (ratio >= 0.85) {
      return { itemWidth: 300, itemHeight: Math.round(300 / ratio), angle: 44, maxWidthRatio: 0.64 }
    }
    return { itemWidth: 216, itemHeight: Math.round(216 / ratio), angle: 44, maxWidthRatio: 0.5 }
  }, [ratio])

  const items = useMemo<CoverFlowItem[]>(() => {
    return frames.map((frame, i) => {
      const state = loaded[frame.snapshot_id]
      const { title, subtitle } = parseFrameCaption(frame, i, frames.length)
      if (state?.failed) {
        return {
          id: frame.snapshot_id,
          title,
          subtitle,
          cover: (
            <div
              role="status"
              className="flex size-full flex-col items-center justify-center gap-2 bg-muted p-4 text-center text-xs text-muted-foreground"
            >
              <span>{t("chat.styleFrame.error")}</span>
              <Button
                size="sm"
                variant="ghost"
                onClick={e => {
                  e.stopPropagation()
                  setLoaded(prev => {
                    const next = { ...prev }
                    delete next[frame.snapshot_id]
                    return next
                  })
                  setAttempt(v => v + 1)
                }}
              >
                {t("common.retry")}
              </Button>
            </div>
          ),
        }
      }
      if (!state?.url) {
        return {
          id: frame.snapshot_id,
          title,
          subtitle,
          cover: <div className="size-full animate-pulse bg-muted/80" aria-hidden="true" />,
        }
      }
      return {
        id: frame.snapshot_id,
        title,
        subtitle,
        image: state.url,
        alt: frame.intent,
      }
    })
  }, [frames, loaded, t])

  const lightboxFrame = lightboxIndex !== null ? frames[lightboxIndex] : null
  const lightboxState = lightboxFrame ? loaded[lightboxFrame.snapshot_id] : null
  const lightboxName = lightboxFrame && lightboxIndex !== null
    ? [t("mentions.types.proposal_frame"), lightboxIndex + 1].filter(Boolean).join(" ")
    : ""

  return (
    <figure
      ref={figureRef}
      className="my-4 w-full max-w-full min-w-0 overflow-hidden"
      data-style-frame={surface}
      data-style-frame-deck="true"
    >
      <CoverFlow
        aria-label={t("mentions.types.proposal_frame")}
        items={items}
        defaultIndex={defaultIndex}
        itemWidth={geometry.itemWidth}
        itemHeight={geometry.itemHeight}
        maxWidthRatio={geometry.maxWidthRatio}
        angle={geometry.angle}
        fit="contain"
        reflection
        controls
        ticks
        zoomable
        onIndexChange={setActiveIndex}
        onSelect={(_, idx) => {
          const picked = frames[idx]
          if (picked && loaded[picked.snapshot_id]?.url) {
            setLightboxIndex(idx)
          }
        }}
      />
      {lightboxFrame && lightboxState?.url && (
        <MediaLightbox
          data={{
            kind: "image",
            url: lightboxState.url,
            aspect: lightboxFrame.width && lightboxFrame.height
              ? lightboxFrame.width / lightboxFrame.height
              : lightboxState.aspect,
            title: lightboxFrame.intent || lightboxName,
            id: lightboxFrame.snapshot_id,
            slotId: lightboxFrame.snapshot_id,
            downloadName: lightboxName + ".png",
          }}
          getSlot={() => figureRef.current}
          onOpenChange={open => {
            if (!open) setLightboxIndex(null)
          }}
        />
      )}
    </figure>
  )
}

function Frame({ frame, surface, index, path }: {
  frame: ProposalFrame
  surface: Surface
  index?: number
  path: string
}) {
  const { t } = useTranslation()
  const slot = useRef<HTMLButtonElement>(null)
  const figure = useRef<HTMLElement>(null)
  const image = useRef<HTMLImageElement>(null)
  const [url, setUrl] = useState("")
  const [aspect, setAspect] = useState(0)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [open, setOpen] = useState(false)
  const ratio = frame.width && frame.height ? frame.width / frame.height : aspect || 16 / 9
  const dimensions = { aspectRatio: ratio, maxWidth: `min(${frame.width ?? 1920}px, ${ratio * 52}svh)` }
  const name = [t("mentions.types.proposal_frame"), index].filter(Boolean).join(" ")

  // Old turns can have many large originals. Fetch only near the viewport.
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let objectUrl = ""
    const load = async () => {
      try {
        const response = await apiFetch(path, { signal, toast: false })
        if (!response.ok) throw new Error("Frame unavailable")
        const blob = await response.blob()
        if (signal.aborted) return
        objectUrl = URL.createObjectURL(blob)
        setUrl(objectUrl)
      } catch {
        if (!signal.aborted) setFailed(true)
      }
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return
      observer.disconnect()
      void load()
    }, { rootMargin: "500px" })
    observer.observe(figure.current!)
    return () => {
      observer.disconnect()
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [path, attempt])

  useEffect(() => {
    const node = image.current
    if (surface === "cover" || !node || !url) return
    let disposed = false
    let visible = false
    let reported = false
    const report = () => {
      if (disposed || !visible || document.visibilityState !== "visible" || reported) return
      reported = true
      void apiFetch(path + "/visible", {
        method: "POST", toast: false, keepalive: true,
        body: { visible_at_ms: Date.now(), surface },
      }).then(response => { reported = response.ok }).catch(() => { reported = false })
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting && entry.intersectionRatio > 0
      report()
    }, { threshold: [0, 0.01] })
    void node.decode().then(() => {
      if (disposed) return
      setAspect(node.naturalWidth / node.naturalHeight)
      observer.observe(node)
      document.addEventListener("visibilitychange", report)
    }).catch(() => { if (!disposed) setFailed(true) })
    return () => {
      disposed = true
      observer.disconnect()
      document.removeEventListener("visibilitychange", report)
    }
  }, [url, path, surface])

  // A directory thumbnail is decorative. Only an opened proposal can report a view.
  if (surface === "cover") {
    if (failed) return null
    return (
      <span ref={figure} className="block w-full overflow-hidden bg-muted/40" style={dimensions}>
        {url && <img src={url} alt="" className="size-full object-contain" onError={() => setFailed(true)} />}
      </span>
    )
  }

  return (
    <figure ref={figure} className="my-4 min-w-0" data-style-frame={surface}>
      {failed ? (
        <div
          role="status"
          style={dimensions}
          className="mx-auto flex w-full flex-wrap content-center items-center justify-center gap-2 rounded-lg bg-muted text-sm text-muted-foreground"
        >
          {t("chat.styleFrame.error")}
          <Button size="sm" variant="ghost" onClick={() => {
            setFailed(false)
            setAspect(0)
            setUrl("")
            setAttempt(value => value + 1)
          }}>{t("common.retry")}</Button>
        </div>
      ) : (
        <button
          type="button"
          ref={slot}
          aria-label={t("chat.styleFrame.zoom", { name })}
          className="mx-auto block w-full max-w-full cursor-zoom-in overflow-hidden rounded-lg focus-visible:outline-2 focus-visible:outline-ring disabled:bg-muted"
          style={dimensions}
          disabled={!aspect}
          onClick={() => setOpen(true)}
        >
          {url && <img ref={image} src={url} alt={frame.intent}
            className="block size-full object-contain" />}
        </button>
      )}
      <figcaption
        className="mx-auto mt-2 truncate text-xs text-muted-foreground"
        style={{ maxWidth: dimensions.maxWidth }}
        title={frame.intent}
      >
        {frame.intent}
      </figcaption>
      {open && <MediaLightbox
        data={{ kind: "image", url, aspect, title: name, id: frame.snapshot_id, slotId: frame.snapshot_id, downloadName: name + ".png" }}
        getSlot={() => slot.current}
        onOpenChange={setOpen}
      />}
    </figure>
  )
}
