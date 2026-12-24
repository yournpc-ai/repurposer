import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react"
import { useTranslation } from "react-i18next"

import { ChevronLeft, ChevronRight, Volume2, VolumeX } from "@/components/ui/icons"

import { IconButton } from "@/components/ui/icon-button-clean"
import { Loading, Skeleton } from "@/components/ui/skeleton-clean"
import { SegmentedControl } from "@/components/ui/segmented-control-clean"

import { fetchShowcaseDemos, type Demo } from "@/lib/showcase"

const categoryIds = ["holiday", "product-promo", "visual-craft", "ads-creator", "explainers", "vlog"]
const discoverHiddenCategories = new Set(["holiday", "visual-craft", "vlog"])

const sectionOrder: Record<string, readonly string[]> = {
  "holiday": ["year-in-review", "holiday-cards"],
  "product-promo": ["beat-launch", "walkthrough", "brand-story"],
  "visual-craft": ["motion-design", "visual-effects"],
  "ads-creator": ["performance-ads", "visual-talks"],
  "explainers": ["concepts", "data-stories"],
  "vlog": ["travel", "fitness", "everyday"],
}

function buildFamilies(demos: Demo[]) {
  const featured = demos.filter((demo) => demo.featured !== false)
  const templates = demos.filter((demo) => Boolean(demo.templateId || demo.templateReference))
  const categories = categoryIds.map((id) => ({ id, demos: demos.filter((demo) => demo.category === id) }))
    .filter((category) => category.demos.length)
  const discoverCategories = categories.filter((category) => !discoverHiddenCategories.has(category.id))
  const overview = featured.length
    ? [{ id: "discover", demos: featured }, ...discoverCategories]
    : (discoverCategories.length ? discoverCategories : categories)

  return [
    { id: "discover", sections: overview },
    { id: "templates", sections: templates.length ? [{ id: "templates", demos: templates }] : [] },
    ...categories.map(({ id, demos: categoryDemos }) => {
      const groups = new Map<string, Demo[]>()
      for (const demo of categoryDemos) {
        const group = groups.get(demo.section)
        if (group) group.push(demo)
        else groups.set(demo.section, [demo])
      }
      const order = sectionOrder[id] ?? []
      const sorted = Array.from(groups, ([sectionId, items]) => ({ id: sectionId, demos: items })).sort((a, b) => {
        const ia = order.indexOf(a.id)
        const ib = order.indexOf(b.id)
        if (ia !== -1 && ib !== -1) return ia - ib
        if (ia !== -1) return -1
        if (ib !== -1) return 1
        return 0
      })
      return { id, sections: sorted }
    }),
  ].filter((family) => family.sections.length)
}

const aspectClasses = {
  "16:9": "aspect-video",
  "9:16": "aspect-[9/16]",
  "1:1": "aspect-square",
  "4:5": "aspect-[4/5]",
}

function isPortrait(demo: Demo) {
  return demo.aspect === "9:16" || demo.aspect === "4:5"
}

function rowFormat(row: Demo[]) {
  if (row.every(isPortrait)) return "portrait"
  if (row.some(isPortrait)) return "mixed"
  return "standard"
}

export function DemoCard({ demo, onSelect }: { demo: Demo; onSelect: (demo: Demo) => void }) {
  const { t, i18n } = useTranslation()
  const video = useRef<HTMLVideoElement>(null)
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? "").startsWith("zh")
  const displayTitle = isZh ? (demo.titleZh || demo.title) : demo.title

  const styleTag = isZh ? demo.styleTagZh : demo.styleTag
  const isTemplate = Boolean(demo.templateId || demo.templateReference)
  const action = t(isTemplate ? "recipes.shelf.useTemplate" : "recipes.shelf.makeSimilar")
  const [muted, setMuted] = useState(true)

  function playMuted(el: HTMLVideoElement) {
    void el.play().catch((error: unknown) => {
      if (error instanceof DOMException && ["AbortError", "NotAllowedError"].includes(error.name)) return
      console.error("Showcase preview playback failed", error)
    })
  }

  function previewWithSound() {
    const el = video.current
    if (!el) return
    el.muted = false
    void el.play().catch((error: unknown) => {
      if (!(error instanceof DOMException) || error.name !== "NotAllowedError") {
        if (!(error instanceof DOMException && error.name === "AbortError")) console.error("Showcase preview playback failed", error)
        return
      }
      el.muted = true
      if (el.isConnected && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
        playMuted(el)
      }
    })
  }

  useEffect(() => {
    const el = video.current
    if (!el) return
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)")
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) {
          el.pause()
          el.muted = true
        } else if (!reduced.matches) {
          playMuted(el)
        }
      },
      { threshold: 0.25 },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  return (
    <article
      className={`demo-preview group relative w-full overflow-hidden rounded-lg bg-media-scrim md:h-[var(--demo-row-height,15rem)] md:w-auto md:shrink-0 ${aspectClasses[demo.aspect ?? "16:9"]} ${demo.aspect === "9:16" ? "max-md:max-w-[42svh]" : demo.aspect === "4:5" ? "max-md:max-w-[60svh]" : ""}`}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse" && !matchMedia("(prefers-reduced-motion: reduce)").matches)
          previewWithSound()
      }}
      onPointerLeave={() => {
        if (video.current) video.current.muted = true
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget) && video.current) video.current.muted = true
      }}
    >
      <video
        ref={video}
        src={demo.src}
        poster={demo.poster}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full object-cover"
        playsInline
        muted
        loop
        preload="metadata"
        onVolumeChange={(event) => setMuted(event.currentTarget.muted)}
      />
      {isTemplate && (
        <span className="pointer-events-none absolute top-2 right-2 rounded bg-background/90 px-2 py-0.5 text-xs text-foreground">
          {t("recipes.shelf.template")}
        </span>
      )}
      <button
        type="button"
        aria-label={`${action} · ${displayTitle}`}
        className="@container absolute inset-0 cursor-pointer rounded-[inherit] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        onClick={() => {
          if (video.current) video.current.muted = true
          onSelect(demo)
        }}
      >
        <span className="demo-preview__action hidden rounded-full bg-white px-3 py-2 text-xs font-medium text-black @min-[12rem]:inline-block">
          {action}
        </span>
      </button>
      <div className="demo-preview__footer pointer-events-none absolute inset-x-0 bottom-0 flex items-center gap-2 pt-12 pr-2 pb-2 pl-3 text-media-foreground">
        <span className="line-clamp-2 min-w-0 flex-1 text-xs leading-4 font-medium [overflow-wrap:anywhere]">
          {styleTag}
        </span>
        <IconButton
          className="rounded-full"
          label={t(muted ? "recipes.shelf.playSound" : "recipes.shelf.mute")}
          pressed={!muted}
          variant="primary"
          icon={muted ? <VolumeX /> : <Volume2 />}
          onClick={() => {
            if (video.current?.muted) previewWithSound()
            else if (video.current) video.current.muted = true
          }}
        />
      </div>
    </article>
  )
}

const shelfFrame = "@container grid gap-3 rounded-2xl border border-border-subtle bg-muted p-2 md:p-3"

function DemoShelf({ demos, onSelect, overview = false, twoRows = false }: {
  demos: Demo[]
  onSelect: (demo: Demo) => void
  overview?: boolean
  twoRows?: boolean
}) {
  const midpoint = Math.ceil(demos.length / 2)
  const rows = twoRows && demos.length > 1 ? [demos.slice(0, midpoint), demos.slice(midpoint)] : [demos]
  const { t } = useTranslation()
  const track = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; left: number } | null>(null)
  const dragged = useRef(false)
  const [edges, setEdges] = useState({ back: false, next: false })

  useEffect(() => {
    const el = track.current
    if (!el) return
    const measure = () => {
      const back = el.scrollLeft > 1
      const next = el.scrollLeft + el.clientWidth < el.scrollWidth - 1
      setEdges((last) => (last.back === back && last.next === next ? last : { back, next }))
    }
    measure()
    const resize = new ResizeObserver(measure)
    resize.observe(el)
    el.addEventListener("scroll", measure, { passive: true })
    return () => {
      resize.disconnect()
      el.removeEventListener("scroll", measure)
    }
  }, [demos])

  function page(direction: -1 | 1) {
    const el = track.current
    if (!el) return
    el.scrollBy({
      left: direction * Math.max(el.clientWidth * 0.85, 320),
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    })
  }

  return (
    <div className="relative">
      <div
        ref={track}
        data-demo-two-rows={rows.length > 1 || undefined}
        className={`${shelfFrame} no-scrollbar md:select-none md:overflow-x-auto md:overscroll-x-contain ${overview ? "overflow-x-auto overscroll-x-contain" : ""}`}
        onPointerDown={(event) => {
          dragged.current = false
          if (event.pointerType === "mouse" && event.button === 0 && (edges.back || edges.next)) {
            drag.current = { x: event.clientX, left: event.currentTarget.scrollLeft }
          }
        }}
        onPointerMove={(event) => {
          if (!drag.current) return
          const dx = event.clientX - drag.current.x
          if (!dragged.current && Math.abs(dx) < 6) return
          if (!dragged.current) {
            dragged.current = true
            event.currentTarget.setPointerCapture(event.pointerId)
          }
          event.currentTarget.scrollLeft = drag.current.left - dx
        }}
        onPointerUp={() => {
          drag.current = null
        }}
        onPointerCancel={() => {
          drag.current = null
        }}
        onClickCapture={(event) => {
          if (dragged.current && event.detail > 0) {
            event.stopPropagation()
            dragged.current = false
          }
        }}
      >
        {rows.map((row) => (
          <div key={row[0].id ?? row[0].src} data-demo-row={rowFormat(row)} className={overview
            ? "flex w-max gap-3 max-md:[&>article]:h-[var(--demo-overview-height,9rem)] max-md:[&>article]:w-auto"
            : "flex flex-col gap-3 md:w-max md:flex-row"}>
            {row.map((demo) => <DemoCard key={demo.id ?? demo.src} demo={demo} onSelect={onSelect} />)}
          </div>
        ))}
      </div>
      {edges.back && (
        <div className="hidden md:block absolute left-3 top-1/2 -translate-y-1/2">
          <IconButton
            label={t("recipes.shelf.previousPage")}
            icon={<ChevronLeft />}
            variant="secondary"
            onClick={() => page(-1)}
          />
        </div>
      )}
      {edges.next && (
        <div className="hidden md:block absolute right-3 top-1/2 -translate-y-1/2">
          <IconButton
            label={t("recipes.shelf.nextPage")}
            icon={<ChevronRight />}
            variant="secondary"
            onClick={() => page(1)}
          />
        </div>
      )}
    </div>
  )
}

const galleryLayout = "mt-3 w-full px-4 sm:px-6 md:mt-5"

function ShelfSkeleton() {
  const { t } = useTranslation()
  return (
    <Loading className={galleryLayout} label={t("common.loading")}>
      <div className="flex justify-center py-3">
        <div className="h-10 w-full max-w-lg pointer-coarse:h-[52px]">
          <Skeleton height="100%" radius={999} />
        </div>
      </div>
      <div className={`${shelfFrame} mt-3 mb-2 md:mt-5`} data-demo-two-rows>
        {[
          "grid-cols-[1fr_1.6fr] md:grid-cols-[1fr_1.6fr_1.6fr_1fr]",
          "grid-cols-[1.6fr_1fr] md:grid-cols-[1.6fr_1fr_1fr_1.6fr]",
        ].map(columns => (
          <div key={columns} className={`grid h-[var(--demo-overview-height)] gap-3 md:h-[var(--demo-row-height)] ${columns}`}>
            {[0, 1, 2, 3].map(index => (
              <div key={index} className={index >= 2 ? "hidden md:block" : undefined}>
                <Skeleton height="100%" radius="var(--radius-lg)" />
              </div>
            ))}
          </div>
        ))}
      </div>
    </Loading>
  )
}

export function DemoGallery({
  scrollRef,
  onSelect,
  initialDemos,
}: {
  scrollRef: RefObject<HTMLDivElement | null>
  onSelect: (demo: Demo) => void
  initialDemos?: Demo[]
}) {
  const { t } = useTranslation()
  const [demos, setDemos] = useState<Demo[]>(initialDemos ?? [])
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(initialDemos === undefined)

  useEffect(() => {
    if (initialDemos !== undefined) return
    const controller = new AbortController()
    fetchShowcaseDemos(controller.signal)
      .then(setDemos)
      .catch(() => { if (!controller.signal.aborted) setFailed(true) })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [initialDemos])

  const families = useMemo(() => buildFamilies(demos), [demos])
  const [familyId, setFamilyId] = useState("discover")
  const family = families.find((f) => f.id === familyId) ?? families[0]
  const isOverview = family?.id === "discover"
  const showSubnav = !!family && !isOverview && family.sections.length > 1
  const [activeSub, setActiveSub] = useState<string | undefined>()
  const tabs = useRef<HTMLDivElement>(null)
  const sections = useRef(new Map<string, HTMLElement>())
  const reposition = useRef(false)

  // A family change while the tabs are pinned starts at its first shelf.
  useLayoutEffect(() => {
    if (reposition.current) {
      tabs.current?.parentElement?.scrollIntoView({ block: "start", behavior: "instant" })
      reposition.current = false
    }
  }, [familyId])

  useEffect(() => {
    const el = scrollRef.current
    const bar = tabs.current
    if (!el || !bar || !showSubnav) return
    const update = () => {
      const edge = bar.getBoundingClientRect().bottom + 8
      let active = family.sections[0].id
      for (const sub of family.sections) {
        const section = sections.current.get(sub.id)
        if (section && section.getBoundingClientRect().top <= edge) active = sub.id
      }
      setActiveSub(active)
    }
    update()
    el.addEventListener("scroll", update, { passive: true })
    const resize = new ResizeObserver(() => {
      // Leave enough room to pin the final section below both rows of tabs.
      bar.parentElement?.style.setProperty("--demo-section-space", `${el.clientHeight - bar.offsetHeight}px`)
      update()
    })
    resize.observe(el)
    resize.observe(bar)
    return () => {
      el.removeEventListener("scroll", update)
      resize.disconnect()
    }
  }, [family, scrollRef, showSubnav])

  function selectFamily(id: string) {
    const next = families.find((f) => f.id === id)
    if (!next || next.id === family?.id) return
    reposition.current =
      !!scrollRef.current &&
      (tabs.current?.getBoundingClientRect().top ?? Infinity) <=
        scrollRef.current.getBoundingClientRect().top + 1
    setFamilyId(id)
    setActiveSub(next.sections[0]?.id)
  }

  function goTo(sub: string) {
    const el = scrollRef.current
    const bar = tabs.current
    const section = sections.current.get(sub)
    if (!el || !bar || !section) return
    const top =
      el.scrollTop + section.getBoundingClientRect().top - el.getBoundingClientRect().top - bar.offsetHeight
    el.scrollTo({
      top,
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    })
  }

  if (loading) return <ShelfSkeleton />
  if (failed) return <p role="alert" className="text-center text-muted-foreground">{t("common.requestFailed")}</p>
  if (!family) return null

  return (
    <section
      aria-label={t("landing.showcase.label")}
      className={galleryLayout}
      onVolumeChangeCapture={(event) => {
        const active = event.target
        if (!(active instanceof HTMLVideoElement) || active.muted) return
        for (const video of event.currentTarget.querySelectorAll("video")) {
          if (video !== active) video.muted = true
        }
      }}
    >
      <div
        ref={tabs}
        className="sticky top-0 z-10 flex min-w-0 flex-col items-center gap-3 bg-background py-3"
      >
        <SegmentedControl
          variant="tray"
          size="lg"
          className="home-gallery-categories"
          value={family.id}
          aria-label={t("landing.showcase.types")}
          options={families.map(({ id }) => ({ value: id, label: t(`recipes.shelf.tabs.${id}`) }))}
          onChange={selectFamily}
        />
        {showSubnav && (
          <nav
            aria-label={t(`recipes.shelf.tabs.${family.id}`)}
            className="flex max-w-full gap-1 overflow-x-auto"
          >
            {family.sections.map(({ id }) => (
              <button
                key={id}
                type="button"
                aria-current={activeSub === id ? "location" : undefined}
                className="min-h-10 shrink-0 border-b-2 border-transparent px-3 text-[13px] leading-5 text-muted-foreground aria-[current=location]:border-foreground aria-[current=location]:text-foreground"
                onClick={() => goTo(id)}
              >
                {t(`recipes.shelf.subs.${id}`)}
              </button>
            ))}
          </nav>
        )}
      </div>
      {family.sections.map(({ id, demos: sectionDemos }) => (
        <section
          aria-label={isOverview ? t(`recipes.shelf.tabs.${id}`) : undefined}
          key={`${family.id}/${id}`}
          ref={(el) => {
            if (el) sections.current.set(id, el)
            else sections.current.delete(id)
          }}
          style={{
            scrollMarginTop: "7rem",
            minHeight:
              showSubnav && id === family.sections.at(-1)?.id ? "var(--demo-section-space)" : undefined,
          }}
          className={showSubnav || (isOverview && id !== "discover") ? "pt-6 pb-2" : "pt-3 pb-2 md:pt-5"}
        >
          {isOverview && id !== "discover" && (
            <h2 className="mb-3 text-lg leading-6 font-semibold tracking-tight">
              <button type="button" onClick={() => selectFamily(id)}
                className="inline-flex items-center gap-1 rounded-sm hover:underline focus-visible:outline-2 focus-visible:outline-ring">
                {t(`recipes.shelf.tabs.${id}`)}
                <ChevronRight aria-hidden="true" className="size-4" />
              </button>
            </h2>
          )}
          {showSubnav && (
            <h2 className="mb-3 text-lg leading-6 font-semibold tracking-tight">
              {t(`recipes.shelf.subs.${id}`)}
            </h2>
          )}
          <DemoShelf demos={sectionDemos} overview={isOverview} twoRows={isOverview && id === "discover"} onSelect={onSelect} />
        </section>
      ))}
    </section>
  )
}
