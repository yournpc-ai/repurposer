import "./landing-v2.css"

import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"

import { ArrowRight, Pause, Play, X } from "@/components/ui/icons"
import { cn } from "@/lib/utils"
import { LANDING_GALLERY } from "../content"
import { LANDING_CONTAINER } from "../layout"
import { useReducedMotion } from "../motion"
import { useLandingCreate } from "../useLandingCreate"
import { useLandingV2Copy, type ShowcaseFilm } from "./copy"

function FilmCard({
  film,
  inView,
  reduce,
  onSelect,
  watchLabel,
}: {
  film: ShowcaseFilm
  inView: boolean
  reduce: boolean
  onSelect: (film: ShowcaseFilm) => void
  watchLabel: string
}) {
  const videoRef = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    if (inView && !reduce) {
      void video.play().catch(() => undefined)
    } else {
      video.pause()
    }
  }, [inView, reduce])

  return (
    <button
      type="button"
      onClick={() => onSelect(film)}
      aria-label={`${watchLabel}: ${film.title}`}
      className={cn(
        "group relative h-[200px] shrink-0 overflow-hidden rounded-2xl bg-muted text-left ring-1 ring-border/60 transition-transform duration-300 hover:scale-[1.015] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:h-[250px]",
        film.aspect === "9:16" ? "aspect-[9/16]" : "aspect-video",
      )}
    >
      <video
        ref={videoRef}
        src={film.videoUrl}
        poster={film.posterUrl}
        muted
        loop
        playsInline
        preload="metadata"
        className="absolute inset-0 h-full w-full object-cover"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/70 via-black/10 to-transparent opacity-85 transition-opacity group-hover:opacity-95"
      />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-3 right-3 grid size-9 scale-95 place-items-center rounded-full bg-black/55 text-white opacity-0 backdrop-blur-md transition-all duration-200 group-hover:scale-100 group-hover:opacity-100"
      >
        <Play className="ml-0.5 size-4 fill-current" />
      </span>
      <div className="absolute right-2.5 bottom-2.5 left-2.5 flex items-center sm:right-3 sm:bottom-3 sm:left-3">
        {film.aspect === "9:16" ? (
          <div className="max-w-full rounded-xl bg-black/60 px-2.5 py-1.5 text-white backdrop-blur-md">
            <p className="text-[10px] leading-tight text-white/70">{film.category}</p>
            <p className="mt-0.5 truncate text-xs leading-tight font-medium">{film.title}</p>
          </div>
        ) : (
          <span className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-black/55 px-3 py-1.5 text-xs text-white backdrop-blur-md">
            <span className="shrink-0 text-white/70">{film.category}</span>
            <span aria-hidden="true" className="text-white/40">
              ·
            </span>
            <span className="truncate font-medium">{film.title}</span>
          </span>
        )}
      </div>
    </button>
  )
}

export function FilmsMarquee() {
  const { copy } = useLandingV2Copy()
  const reduce = useReducedMotion()
  const create = useLandingCreate()
  const sectionRef = useRef<HTMLElement>(null)
  const [inView, setInView] = useState(false)
  const [paused, setPaused] = useState(false)
  const [selected, setSelected] = useState<ShowcaseFilm | null>(null)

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

  useEffect(() => {
    if (!selected) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelected(null)
    }
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = "hidden"
    window.addEventListener("keydown", onKey)
    return () => {
      document.body.style.overflow = prevOverflow
      window.removeEventListener("keydown", onKey)
    }
  }, [selected])

  const films = copy.films.items
  const doubled = [...films, ...films]

  function handleRemix(film: ShowcaseFilm) {
    const item = LANDING_GALLERY.find((g) => g.id === film.galleryItemId)
    setSelected(null)
    create(item)
  }

  return (
    <section
      ref={sectionRef}
      id="films"
      aria-labelledby="lv2-films-title"
      className="scroll-mt-24 py-16 sm:py-24"
    >
      <div className={LANDING_CONTAINER}>
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
          <div className="max-w-[600px]">
            <p className="text-xs font-medium tracking-[0.12em] uppercase text-meta-foreground">
              {copy.films.eyebrow}
            </p>
            <h2
              id="lv2-films-title"
              className="mt-2 font-display text-2xl font-normal tracking-tight text-foreground sm:text-4xl"
            >
              {copy.films.title}
            </h2>
            <p className="mt-2.5 text-sm leading-relaxed text-muted-foreground sm:text-base">
              {copy.films.subtitle}
            </p>
          </div>
          {!reduce && (
            <button
              type="button"
              onClick={() => setPaused((v) => !v)}
              aria-pressed={paused}
              className="inline-flex h-9 w-fit shrink-0 items-center gap-2 rounded-full border border-subtle bg-card px-3.5 text-xs font-medium text-foreground transition-colors hover:bg-accent"
            >
              {paused ? (
                <>
                  <Play className="size-3.5 fill-current" />
                  <span>{copy.films.playMarquee}</span>
                </>
              ) : (
                <>
                  <Pause className="size-3.5" />
                  <span>{copy.films.pauseMarquee}</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Seamless Marquee on desktop / swipeable rail on reduced-motion */}
      <div className="mt-8 sm:mt-10">
        {reduce ? (
          <div className="no-scrollbar flex gap-4 overflow-x-auto px-4 pb-2 sm:px-8">
            {films.map((film) => (
              <FilmCard
                key={film.id}
                film={film}
                inView={inView}
                reduce={reduce}
                onSelect={setSelected}
                watchLabel={copy.films.watchFilm}
              />
            ))}
          </div>
        ) : (
          <div className="lv2-marquee-mask overflow-hidden py-1">
            <div
              className="lv2-marquee-track gap-4 pr-4"
              data-paused={paused || !inView || Boolean(selected)}
            >
              {doubled.map((film, idx) => (
                <FilmCard
                  key={`${film.id}-${idx}`}
                  film={film}
                  inView={inView && !selected}
                  reduce={reduce}
                  onSelect={setSelected}
                  watchLabel={copy.films.watchFilm}
                />
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Fullscreen Frosted Sound-On Lightbox — portaled to body */}
      {selected &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={selected.title}
            onClick={() => setSelected(null)}
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-4 backdrop-blur-xl sm:p-8"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="relative flex max-h-[92svh] w-full max-w-[920px] flex-col overflow-hidden rounded-3xl border border-white/15 bg-[#121214] text-white shadow-2xl"
            >
              <div className="flex items-center justify-between gap-4 border-b border-white/10 px-4 py-3 sm:px-5">
                <div className="flex min-w-0 items-center gap-2 text-sm">
                  <span className="shrink-0 rounded-full bg-white/10 px-2.5 py-0.5 text-xs text-white/80">
                    {selected.category}
                  </span>
                  <span className="truncate font-medium">{selected.title}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setSelected(null)}
                  aria-label={copy.films.closeLightbox}
                  className="grid size-8 shrink-0 place-items-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20"
                >
                  <X className="size-4" />
                </button>
              </div>

              <div className="flex min-h-0 flex-1 items-center justify-center bg-black p-3 sm:p-5">
                <video
                  key={selected.id}
                  src={selected.videoUrl}
                  poster={selected.posterUrl}
                  controls
                  autoPlay
                  playsInline
                  className={cn(
                    "max-h-[64svh] rounded-xl bg-black",
                    selected.aspect === "9:16" ? "aspect-[9/16] h-full" : "aspect-video w-full",
                  )}
                />
              </div>

              <div className="flex flex-col justify-between gap-3 border-t border-white/10 px-4 py-3.5 sm:flex-row sm:items-center sm:px-5">
                <div className="min-w-0">
                  <p className="text-[11px] tracking-wide uppercase text-white/50">
                    {copy.films.promptLabel}
                  </p>
                  <p className="mt-0.5 text-sm leading-relaxed text-white/85">
                    {selected.prompt}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleRemix(selected)}
                  className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-full bg-white px-5 text-sm font-medium text-black transition-opacity hover:opacity-90"
                >
                  <span>{copy.films.makeSimilar}</span>
                  <ArrowRight className="size-4" />
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </section>
  )
}
