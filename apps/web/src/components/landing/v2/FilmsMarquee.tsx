import "./landing-v2.css"

import { useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import { IconButton } from "@/components/ui/icon-button-clean"
import { Volume2, VolumeX } from "@/components/ui/icons"
import { fetchShowcaseDemos, isTemplateDemo, type Demo } from "@/lib/showcase"
import { formatDuration } from "@/lib/utils"
import { useReducedMotion } from "../motion"
import { useLandingV2Copy, type Locale, type ShowcaseFilm } from "./copy"
import { usePreviewVideo } from "./usePreviewVideo"
import { SectionHeading } from "./SectionHeading"

function mapDemoToFilm(demo: Demo, locale: Locale): ShowcaseFilm {
  const isZh = locale === "zh"
  const aspect =
    demo.aspect === "9:16" || demo.aspect === "1:1" || demo.aspect === "4:5"
      ? demo.aspect
      : "16:9"

  return {
    id: demo.id ?? demo.slug,
    slug: demo.slug,
    category: (isZh ? demo.styleTagZh || demo.styleTag : demo.styleTag).trim(),
    title: (isZh ? demo.titleZh || demo.title : demo.title).trim(),
    aspect,
    videoUrl: demo.src,
    posterUrl: demo.poster,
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
  audible,
  onSoundChange,
}: {
  film: ShowcaseFilm
  inView: boolean
  reduce: boolean
  duplicate: boolean
  audible: boolean
  onSoundChange: (audible: boolean) => void
}) {
  const { t } = useTranslation()
  const { ref, element } = usePreviewVideo(inView && (!reduce || audible))
  const [duration, setDuration] = useState("")
  const portrait = film.aspect === "9:16" || film.aspect === "4:5"
  const title = portrait ? film.title.split(/\s+[—·]\s+/)[0] : film.title
  const category = film.category.replace(/^(9:16|4:5|16:9|1:1)\s+/, "")

  function toggleSound() {
    const video = element.current
    if (!video) return
    video.muted = audible
    onSoundChange(!audible)
    // Reduced motion and blocked autoplay both start with a still frame.
    if (!audible && video.paused) void video.play().catch(() => onSoundChange(false))
  }

  return (
    <figure
      aria-label={film.title}
      className="lv2-film shrink-0"
      aria-hidden={duplicate || undefined}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse" && audible) onSoundChange(false)
      }}
    >
      <div
        className="lv2-film-frame relative overflow-hidden rounded-[5px] bg-muted"
        style={{ aspectRatio: film.aspect.replace(":", "/") }}
      >
        <video
          ref={ref}
          src={film.videoUrl}
          poster={film.posterUrl}
          muted={!audible}
          loop
          playsInline
          preload="none"
          onPause={() => { if (audible) onSoundChange(false) }}
          onDurationChange={({ currentTarget }) => {
            setDuration(formatDuration(Math.round(currentTarget.duration), ""))
          }}
          className="pointer-events-none absolute inset-0 size-full object-cover"
        />
        <span className="lv2-film-sound absolute top-2 right-2">
          <IconButton
            variant="primary"
            className="rounded-full"
            label={t(audible ? "recipes.shelf.mute" : "recipes.shelf.playSound")}
            title=""
            icon={audible ? <Volume2 /> : <VolumeX />}
            tabIndex={duplicate ? -1 : undefined}
            onClick={toggleSound}
            onBlur={() => { if (audible) onSoundChange(false) }}
          />
        </span>
      </div>

      {/* Let the frame set the width, even for long titles on vertical cuts. */}
      <figcaption className="mt-3 w-0 min-w-full">
        <span className="flex items-baseline justify-between gap-2">
          <span className="truncate text-sm font-medium tracking-[-0.01em]">{title}</span>
          <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--lv2-muted)]">
            {duration}
          </span>
        </span>
        <span className="mt-0.5 flex items-center gap-2 text-xs text-[var(--lv2-muted)]">
          {film.isTemplate && (
            <span className="shrink-0 border-r border-[var(--lv2-card-border)] pr-2 text-foreground">
              {t("recipes.shelf.template")}
            </span>
          )}
          <span className="truncate">{category}</span>
        </span>
      </figcaption>
    </figure>
  )
}

export function FilmsMarquee() {
  const { copy, locale } = useLandingV2Copy()
  const reduce = useReducedMotion()
  const sectionRef = useRef<HTMLElement>(null)
  const [inView, setInView] = useState(false)
  const [audibleKey, setAudibleKey] = useState<string | null>(null)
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

  const films = useMemo(() => {
    if (liveDemos && liveDemos.length > 0) {
      return liveDemos.map((demo) => mapDemoToFilm(demo, locale))
    }
    return copy.films.items
  }, [liveDemos, locale, copy.films.items])

  const reel = useMemo(() => reduce ? films : [...films, ...films], [films, reduce])
  const subtitle = films.some((film) => film.isTemplate) ? copy.films.subtitleWithTemplates : copy.films.subtitle

  return (
    <section
      ref={sectionRef}
      id="films"
      aria-labelledby="lv2-films-title"
      className="lv2-chapter"
    >
      <div className="lv2-container">
        <div className="lv2-inner">
          <SectionHeading id="lv2-films-title" title={copy.films.title} subtitle={subtitle} />
        </div>
      </div>

      <div className="lv2-marquee-mask no-scrollbar mt-[var(--lv2-heading-gap)] bg-[var(--landing-background)]">
        <div className="lv2-marquee-track gap-4 pr-4" data-paused={!inView}>
          {reel.map((film, idx) => {
            const key = `${film.id}-${idx}`
            return (
              <FilmCard
                key={key}
                film={film}
                inView={inView}
                reduce={reduce}
                duplicate={idx >= films.length}
                audible={audibleKey === key}
                onSoundChange={(on) => setAudibleKey((current) => on ? key : current === key ? null : current)}
              />
            )
          })}
        </div>
      </div>
    </section>
  )
}
