import "./landing-v2.css"

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"

import { ArrowRight, Play, X } from "@/components/ui/icons"
import { fetchShowcaseDemos, isTemplateDemo, type Demo } from "@/lib/showcase"
import { cn, formatDuration } from "@/lib/utils"
import { useReducedMotion } from "../motion"
import { useLandingCreate } from "../useLandingCreate"
import { useLandingV2Copy, type LandingKeptCopy, type Locale, type ShowcaseFilm } from "./copy"
import { usePreviewVideo } from "./usePreviewVideo"
import { SectionHeading } from "./SectionHeading"

function mapDemoToFilm(demo: Demo, locale: Locale): ShowcaseFilm {
  const isZh = locale === "zh"
  const rawPrompt = (isZh ? demo.promptZh || demo.prompt : demo.prompt).trim()
  const firstLine = rawPrompt.split("\n")[0]?.trim() || rawPrompt
  const aspect =
    demo.aspect === "9:16" || demo.aspect === "1:1" || demo.aspect === "4:5"
      ? demo.aspect
      : "16:9"

  return {
    id: demo.id ?? demo.slug,
    slug: demo.slug,
    category: (isZh ? demo.styleTagZh || demo.styleTag : demo.styleTag).trim(),
    title: (isZh ? demo.titleZh || demo.title : demo.title).trim(),
    // Discover prompts can include exact render settings. Keep the public summary descriptive.
    prompt: firstLine
      .replace(/(?<![\d.])60\s*(?:fps\b|帧率?)/gi, isZh ? "高帧率" : "high-frame-rate")
      .replace(/(?<![\d.])10\s*(?:ms\b|毫秒级?)/gi, isZh ? "毫秒级" : "millisecond"),
    aspect,
    videoUrl: demo.src,
    posterUrl: demo.poster,
    galleryItemId: "product-promo",
    isTemplate: isTemplateDemo(demo),
  }
}

/** Pick up to 14 diverse showcase films synced with Discover (featured first, then filling variety). */
function selectMarqueeDemos(demos: Demo[]): Demo[] {
  if (demos.length <= 14) return demos
  const featured = demos.filter((d) => d.featured !== false)
  const rest = demos.filter((d) => d.featured === false)
  const chosen: Demo[] = featured.slice(0, 14)
  for (const demo of rest) {
    if (chosen.length >= 14) break
    chosen.push(demo)
  }
  const template = demos.find(isTemplateDemo)
  if (template && !chosen.some(isTemplateDemo)) chosen[chosen.length - 1] = template
  return chosen
}

function FilmCard({
  film,
  inView,
  reduce,
  duplicate,
  onSelect,
  onRemix,
  labels,
}: {
  film: ShowcaseFilm
  inView: boolean
  reduce: boolean
  duplicate: boolean
  onSelect: (film: ShowcaseFilm, trigger: HTMLButtonElement | null) => void
  onRemix: (film: ShowcaseFilm) => void
  labels: LandingKeptCopy["films"]
}) {
  const { ref: videoRef } = usePreviewVideo(inView && !reduce)
  const [duration, setDuration] = useState("")
  const portrait = film.aspect === "9:16" || film.aspect === "4:5"
  const title = portrait ? film.title.split(/\s+[—·]\s+/)[0] : film.title
  const category = film.category.replace(/^(9:16|4:5|16:9|1:1)\s+/, "")

  return (
    <div className="lv2-film relative shrink-0" aria-hidden={duplicate || undefined}>
      <button
        type="button"
        tabIndex={duplicate ? -1 : undefined}
        onClick={(event) => onSelect(film, event.detail === 0 ? event.currentTarget : null)}
        aria-label={`${labels.watchFilm}: ${film.title}${film.isTemplate ? " · " + labels.templateLabel : ""}`}
        aria-haspopup="dialog"
        className="block text-left focus-visible:outline-none"
      >
        <span
          className="lv2-film-frame relative block overflow-hidden rounded-[5px] bg-muted"
          style={{ aspectRatio: film.aspect.replace(":", "/") }}
        >
          <video
            ref={videoRef}
            src={film.videoUrl}
            poster={film.posterUrl}
            muted
            loop
            playsInline
            preload="none"
            onDurationChange={({ currentTarget }) => {
              setDuration(formatDuration(Math.round(currentTarget.duration), ""))
            }}
            className="absolute inset-0 size-full object-cover"
          />
          <span aria-hidden="true" className="lv2-film-play lv2-film-action">
            <Play className="ml-0.5 size-4 fill-current" />
          </span>
        </span>

        {/* Let the frame set the width, even for long titles on vertical cuts. */}
        <span className="mt-3 block w-0 min-w-full" title={film.title}>
          <span className="flex items-baseline justify-between gap-2">
            <span className="truncate text-sm font-medium tracking-[-0.01em]">{title}</span>
            <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--lv2-muted)]">
              {duration}
            </span>
          </span>
          <span className="mt-0.5 flex items-center gap-2 text-xs text-[var(--lv2-muted)]">
            {film.isTemplate && (
              <span className="shrink-0 border-r border-[var(--lv2-card-border)] pr-2 text-foreground">
                {labels.templateLabel}
              </span>
            )}
            <span className="truncate">{category}</span>
          </span>
        </span>
      </button>
      {film.isTemplate && (
        <button
          type="button"
          tabIndex={duplicate ? -1 : undefined}
          aria-label={`${labels.useTemplate}: ${film.title}`}
          className="lv2-film-template lv2-film-action focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          onClick={() => onRemix(film)}
        >
          {labels.useTemplate}
          <ArrowRight aria-hidden="true" className="size-3.5" />
        </button>
      )}
    </div>
  )
}

export function FilmsMarquee() {
  const { copy, locale } = useLandingV2Copy()
  const reduce = useReducedMotion()
  const create = useLandingCreate()
  const sectionRef = useRef<HTMLElement>(null)
  const previewRef = useRef<HTMLDialogElement>(null)
  const keyboardTrigger = useRef<HTMLButtonElement | null>(null)
  const [inView, setInView] = useState(false)
  const [selected, setSelected] = useState<ShowcaseFilm | null>(null)
  const [liveDemos, setLiveDemos] = useState<Demo[] | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    fetchShowcaseDemos(controller.signal)
      .then((items) => {
        if (!controller.signal.aborted && items.length > 0) {
          setLiveDemos(selectMarqueeDemos(items))
        }
      })
      .catch(() => {
        // Keep static fallback films cleanly when API is unreachable during offline preview or unit tests.
      })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    const el = sectionRef.current
    if (!el) return
    const observer = new IntersectionObserver(
      ([entry]) => setInView(entry.isIntersecting),
      { threshold: 0.08 },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    if (!selected) {
      const trigger = keyboardTrigger.current
      keyboardTrigger.current = null
      if (trigger?.isConnected) {
        trigger.focus({ preventScroll: true })
        trigger.scrollIntoView({ block: "nearest", inline: "nearest" })
      }
      return
    }
    const dialog = previewRef.current
    if (!dialog) return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = "hidden"
    dialog.showModal()
    return () => {
      dialog.close()
      document.body.style.overflow = prevOverflow
    }
  }, [selected])

  const films = useMemo(() => {
    if (liveDemos && liveDemos.length > 0) {
      return liveDemos.map((demo) => mapDemoToFilm(demo, locale))
    }
    return copy.films.items
  }, [liveDemos, locale, copy.films.items])

  const reel = useMemo(() => reduce ? films : [...films, ...films], [films, reduce])

  function openPreview(film: ShowcaseFilm, trigger: HTMLButtonElement | null) {
    keyboardTrigger.current = trigger
    setSelected(film)
  }

  function handleRemix(film: ShowcaseFilm) {
    keyboardTrigger.current = null
    setSelected(null)
    create({ referenceDemoSlug: film.slug })
  }

  return (
    <section
      ref={sectionRef}
      id="films"
      aria-labelledby="lv2-films-title"
      className="lv2-chapter"
    >
      <div className="lv2-container">
        <div className="lv2-inner">
          <SectionHeading id="lv2-films-title" title={copy.films.title} subtitle={copy.films.subtitle} />
        </div>
      </div>

      <div className="lv2-marquee-mask no-scrollbar mt-[var(--lv2-heading-gap)] bg-[var(--landing-background)]">
        <div
          className="lv2-marquee-track gap-4 pr-4"
          data-paused={!inView || Boolean(selected)}
        >
          {reel.map((film, idx) => (
            <FilmCard
              key={`${film.id}-${idx}`}
              film={film}
              inView={inView && !selected}
              reduce={reduce}
              duplicate={idx >= films.length}
              onSelect={openPreview}
              onRemix={handleRemix}
              labels={copy.films}
            />
          ))}
        </div>
      </div>

      {/* The portal inherits the global theme, outside the landing page's local palette. */}
      {selected &&
        typeof document !== "undefined" &&
        createPortal(
          <dialog
            ref={previewRef}
            onCancel={() => setSelected(null)}
            aria-label={selected.title}
            onClick={() => setSelected(null)}
            className="fixed inset-0 m-auto flex size-full max-h-none max-w-none items-center justify-center bg-transparent p-4 backdrop:bg-black/20 backdrop:backdrop-blur-xl sm:p-8 dark:backdrop:bg-black/75"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="relative flex max-h-[92svh] w-full max-w-[920px] flex-col overflow-hidden rounded-3xl border border-border-strong bg-background text-foreground shadow-2xl"
            >
              <div className="flex items-center justify-between gap-4 border-b border-border px-4 py-3 sm:px-5">
                <div className="flex min-w-0 items-center gap-2 text-sm">
                  <span className="hidden max-w-64 shrink-0 truncate rounded-full bg-accent px-2.5 py-0.5 text-xs text-muted-foreground sm:block">
                    {selected.category}
                  </span>
                  <span className="truncate font-medium">{selected.title}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setSelected(null)}
                  aria-label={copy.films.closeLightbox}
                  className="grid size-8 shrink-0 place-items-center rounded-full bg-accent text-foreground transition-colors hover:bg-foreground/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  <X className="size-4" />
                </button>
              </div>

              <div className="flex min-h-0 flex-1 items-center justify-center bg-muted p-3 sm:p-5 dark:bg-black">
                <video
                  key={selected.id}
                  src={selected.videoUrl}
                  poster={selected.posterUrl}
                  controls
                  autoPlay
                  playsInline
                  className={cn(
                    "max-h-[64svh] rounded-xl bg-black",
                    selected.aspect === "9:16"
                      ? "aspect-[9/16] h-full"
                      : selected.aspect === "4:5"
                        ? "aspect-[4/5] h-full"
                        : selected.aspect === "1:1"
                          ? "aspect-square h-full"
                          : "aspect-video w-full",
                  )}
                />
              </div>

              <div className="flex flex-col justify-between gap-3 border-t border-border px-4 py-3.5 sm:flex-row sm:items-center sm:px-5">
                <div className="min-w-0">
                  <p className="text-[11px] tracking-wide uppercase text-muted-foreground">
                    {copy.films.promptLabel}
                  </p>
                  <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed">
                    {selected.prompt}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleRemix(selected)}
                  className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-full bg-primary px-4 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  <span>
                    {selected.isTemplate ? copy.films.useTemplate : copy.films.makeSimilar}
                  </span>
                  <ArrowRight className="size-4" />
                </button>
              </div>
            </div>
          </dialog>,
          document.body,
        )}
    </section>
  )
}
