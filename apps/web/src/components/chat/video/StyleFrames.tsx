import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import { MediaLightbox } from "@/components/results/MediaLightbox"
import { Button } from "@/components/ui/button-clean"
import { useOptionalWorkbench } from "@/components/workbench/WorkbenchContext"
import { apiFetch } from "@/lib/api"
import type { ProposalFrame } from "../domainTypes"

type Surface = "chat" | "document" | "cover"

export function StyleFrames({ frames, quotes, surface }: {
  frames?: ProposalFrame[]
  quotes?: string[]
  surface: Surface
}) {
  const workbench = useOptionalWorkbench()
  if (!workbench || !frames?.length) return null
  return frames.map((frame, index) => (
    <Frame
      key={frame.snapshot_id}
      frame={frame}
      surface={surface}
      quote={quotes?.[index]}
      index={frames.length > 1 ? index + 1 : undefined}
      path={`/api/v1/chat/projects/${workbench.projectId}/style-frames/${frame.snapshot_id}`}
    />
  ))
}

function Frame({ frame, surface, quote, index, path }: {
  frame: ProposalFrame
  surface: Surface
  quote?: string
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
      <figcaption className="mt-2 text-xs leading-relaxed text-muted-foreground">
        {frame.intent}
        {quote && <blockquote>{quote}</blockquote>}
      </figcaption>
      {open && <MediaLightbox
        data={{ kind: "image", url, aspect, title: name, id: frame.snapshot_id, slotId: frame.snapshot_id, downloadName: name + ".png" }}
        getSlot={() => slot.current}
        onOpenChange={setOpen}
      />}
    </figure>
  )
}
