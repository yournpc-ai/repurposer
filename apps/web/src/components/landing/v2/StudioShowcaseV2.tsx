import "@/studio.css"

import { type CSSProperties, useCallback, useEffect, useState } from "react"
import { useTranslation } from "react-i18next"

import { TurnView } from "@/components/chat/TurnView"
import { ComposerFrame } from "@/components/composer/ComposerFrame"
import { ThreadComposerBody } from "@/components/composer/ThreadComposerBody"
import { ProjectFolderLabel, StudioNavigation, StudioSidebar } from "@/components/StudioSidebar"
import { SegmentedControl } from "@/components/ui/segmented-control-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import {
  ArrowRight, Folder, FolderOpen, Pause, Play, User, Volume2, VolumeX,
} from "@/components/ui/icons"
import { cn } from "@/lib/utils"
import { useReducedMotion } from "../motion"
import { useLandingCreate } from "../useLandingCreate"
import { useLandingV2Copy, type Locale, type ShowcaseFilm } from "./copy"
import { projects } from "./showcaseProjects"
import { showcaseTurns } from "./showcaseTurns"
import { usePreviewVideo } from "./usePreviewVideo"

function timecode(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`
}

const labels = {
  en: {
    demo: "Rookie studio demo", example: "Demo", first: "First cut", revised: "Revised cut",
    send: "Send demo message", placeholder: "Message Rookie…",
    stopDemo: "Pause demo", startDemo: "Resume demo",
    play: "Play", pause: "Pause", unmute: "Unmute", mute: "Mute",
    seek: "Playback position", retry: "Retry video",
  },
  zh: {
    demo: "Rookie 工作台演示", example: "演示", first: "初剪", revised: "修改版",
    send: "发送演示消息", placeholder: "给 Rookie 发消息…",
    stopDemo: "暂停演示", startDemo: "继续演示",
    play: "播放", pause: "暂停", unmute: "开启声音", mute: "静音",
    seek: "播放位置", retry: "重新加载视频",
  },
}

function DemoComposer({ locale }: { locale: Locale }) {
  const ui = labels[locale]
  return (
    <div className="mt-auto px-4 pb-4 md:px-5 md:pb-5">
      <ComposerFrame>
        <ThreadComposerBody send={{ disabled: true, label: ui.send }}>
          <div role="textbox" aria-readonly="true" aria-label={ui.placeholder} className="min-h-10 text-sm leading-5 text-muted-foreground">
            {ui.placeholder}
          </div>
        </ThreadComposerBody>
      </ComposerFrame>
    </div>
  )
}

function DemoSidebar({ locale, selected, onSelect }: {
  locale: Locale
  selected: number
  onSelect: (index: number) => void
}) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(true)
  const section = t("conversations.sectionTitle")
  return (
    <>
      <div className="min-w-0 p-2 lg:hidden">
        <SegmentedControl
          aria-label={section}
          fullWidth
          size="sm"
          variant="underline"
          options={projects.map(({ slug, copy }) => ({ value: slug, label: copy[locale].name }))}
          value={projects[selected].slug}
          onChange={slug => onSelect(projects.findIndex(project => project.slug === slug))}
        />
      </div>
      <StudioSidebar
        className="lv2-projects"
        label={section}
        expanded={expanded}
        onToggle={() => setExpanded(!expanded)}
      >
        <StudioNavigation expanded={expanded} />
        {expanded && <span className="mt-3 px-2 text-xs font-medium text-muted-foreground">{section}</span>}
        <div className="flex flex-col gap-0.5">
          {projects.map(({ slug, copy }, index) => {
            const active = selected === index
            const Icon = active ? FolderOpen : Folder
            const { name, title, genre } = copy[locale]
            return (
              <div key={slug} className="min-w-0">
                <button
                  type="button"
                  aria-label={name}
                  title={name + " · " + genre}
                  aria-pressed={active}
                  onClick={() => onSelect(index)}
                  className={cn("ui-as-side__item group/proj", !expanded && active && "bg-[var(--select)]")}
                >
                  {expanded ? <ProjectFolderLabel title={name} isExpanded={active} /> : <Icon size={16} aria-hidden="true" />}
                </button>
                {active && expanded && (
                  <div className="mt-0.5 flex h-8 items-center gap-2 rounded-lg border border-foreground/15 bg-[var(--select)] pr-2 pl-8 text-[13px] font-medium">
                    <span className="min-w-0 flex-1 truncate">{title}</span>
                  </div>
                )}
              </div>
            )
          })}
        </div>
        <div aria-hidden="true" className="ui-as-side__item pointer-events-none mt-auto">
          <User size={18} />
          {expanded && t("common.guest")}
        </div>
      </StudioSidebar>
    </>
  )
}

type Playback = "auto" | "play" | "pause"

export function StudioShowcaseV2() {
  const { copy, locale } = useLandingV2Copy()
  const { t } = useTranslation()
  const ui = labels[locale]
  const reduce = useReducedMotion()
  const [{ selected, run }, setProject] = useState({ selected: 0, run: 0 })
  const [playback, setPlayback] = useState<Playback>("auto")
  const [moving, setMoving] = useState(false)
  const project = projects[selected]
  const direction = project.copy[locale]
  const matchedFilm = copy.films.items.find(item => item.slug === project.slug)
  const film = matchedFilm ?? {
    slug: project.slug,
    aspect: project.aspect,
    videoUrl: project.videoUrl,
    posterUrl: project.posterUrl,
  }
  const playing = playback === "auto" ? !reduce : playback === "play"
  const turns = showcaseTurns(project, locale)

  function selectProject(index: number) {
    setMoving(false)
    setPlayback("auto")
    setProject(previous => ({ selected: index, run: previous.run + 1 }))
  }

  const demoControl = reduce ? <span>{ui.example}</span> : (
    <button
      type="button"
      aria-label={playing ? ui.stopDemo : ui.startDemo}
      onClick={() => setPlayback(playing ? "pause" : "play")}
      className="inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 hover:bg-accent hover:text-foreground"
    >
      {playing ? <Pause className="size-3" /> : <Play className="size-3" />}
      {ui.example}
    </button>
  )

  return (
    <section
      id="showcase"
      aria-label={ui.demo}
      className="relative scroll-mt-16 overflow-clip pt-10 pb-14 sm:pb-20 lg:pt-[52px] lg:pb-[84px]"
    >
      <div
        aria-hidden="true"
        className="lv2-edit-reel pointer-events-none absolute inset-y-0 left-0"
        style={{ animationPlayState: moving && !reduce ? "running" : "paused" }}
      />
      <div className="lv2-container relative z-10">
        <div className="lv2-inner">
          <div className="relative isolate [container-type:inline-size]">
            <div data-workspace-header="true" className="ui-as-app rounded-2xl font-sans text-sm shadow-[var(--lv2-window-shadow)] max-lg:flex-col lg:w-[81%]" style={{ height: "auto" }}>
              <DemoSidebar locale={locale} selected={selected} onSelect={selectProject} />
              <CutPreview
                key={run}
                film={film}
                project={project}
                locale={locale}
                playing={playing}
                playback={playback}
                setPlayback={setPlayback}
                setMoving={setMoving}
                onEnded={() => {
                  if (reduce) setPlayback("pause")
                  else if (playing) selectProject((selected + 1) % projects.length)
                }}
              />
              <div className="flex min-w-0 flex-1 flex-col min-h-[680px] max-[370px]:min-h-[744px] sm:min-h-[580px] lg:min-h-[730px] xl:min-h-[684px] min-[1440px]:min-h-[648px]">
                <div className="flex h-12 shrink-0 items-center gap-2 px-4 text-[13px] max-lg:hidden lg:pr-[23cqw]">
                  <span className="text-muted-foreground">{t("nav.myProjects")}</span>
                  <span aria-hidden="true" className="text-meta-foreground">/</span>
                  <span className="truncate font-medium">{direction.name}</span>
                  <span className="ml-auto text-xs text-muted-foreground">{demoControl}</span>
                </div>
                <div className="ui-as-main lg:pr-[21cqw]">
                  <span className="pt-1 text-center text-xs text-muted-foreground lg:hidden">{demoControl}</span>
                  <div
                    key={`thread-${run}-${locale}`}
                    className="lv2-demo-thread space-y-5 px-4 pt-4 pb-5 leading-relaxed sm:px-6 md:space-y-6"
                    onClickCapture={event => {
                      if (playing && (event.target as Element).closest("button")) setPlayback("pause")
                    }}
                  >
                    {turns.map((turn, index) => (
                      <TurnView
                        key={turn.turn_id}
                        turn={turn}
                        preview={{ paused: true }}
                        hydrated
                        isLatestTurn={index === turns.length - 1}
                        onOpen={() => {}}
                        onSelect={() => {}}
                      />
                    ))}
                  </div>
                  <DemoComposer locale={locale} />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}

function CutPreview({ project, film, locale, playing, playback, setPlayback, setMoving, onEnded }: {
  playing: boolean
  playback: Playback
  setPlayback: (state: Playback) => void
  setMoving: (state: boolean) => void
  onEnded: () => void
  project: (typeof projects)[number]
  film: Pick<ShowcaseFilm, "slug" | "aspect" | "videoUrl" | "posterUrl">
  locale: Locale
}) {
  const direction = project.copy[locale]
  const ui = labels[locale]
  const { t } = useTranslation()
  const create = useLandingCreate()
  const reduce = useReducedMotion()
  const [revised, setRevised] = useState(true)
  const [muted, setMuted] = useState(true)
  const [current, setCurrent] = useState(0)
  const [duration, setDuration] = useState(project.duration)
  const [failed, setFailed] = useState(false)
  const onBlocked = useCallback(() => setPlayback("pause"), [setPlayback])
  const preview = usePreviewVideo(playing && !failed, 0, onBlocked)
  const portrait = film.aspect === "9:16"
  const showCloseUp = revised && current < project.crop.until
  const shots = [
    { time: 0, text: revised ? direction.closeUp : direction.opening },
    { time: project.beats[0], text: direction.middle },
    { time: project.beats[1], text: direction.ending },
  ]
  const activeShot = shots.reduce((active, shot, index) => (shot.time <= current ? index : active), 0)

  useEffect(() => {
    // Reduced motion starts on the representative frame until the viewer presses play.
    const video = preview.element.current
    if (!video || !reduce || playback !== "auto") return
    const showFrame = () => { video.currentTime = project.still }
    if (video.readyState >= HTMLMediaElement.HAVE_METADATA) showFrame()
    video.addEventListener("loadedmetadata", showFrame)
    return () => video.removeEventListener("loadedmetadata", showFrame)
  }, [preview.element, project.still, playback, reduce])

  function seek(seconds: number) {
    const video = preview.element.current
    if (video) video.currentTime = seconds
    setCurrent(seconds)
  }

  function playFrom(seconds: number) {
    seek(seconds)
    setPlayback("play")
  }

  function togglePlayback() {
    if (playing) setPlayback("pause")
    else if (playback === "auto" || preview.element.current?.ended) playFrom(0)
    else setPlayback("play")
  }

  return (
    <div
      className="relative z-10 flex flex-col gap-3 rounded-2xl bg-[var(--lv2-card-bg)] p-4 text-foreground sm:p-5 lg:absolute lg:shadow-[var(--lv2-float-shadow)] lg:top-1/2 lg:right-0 lg:w-[41%] lg:-translate-y-1/2 xl:gap-4">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-medium tracking-tight">{direction.title}</span>
        <div className="flex shrink-0 items-center gap-1 text-xs">
          {([false, true] as const).map(cut => (
            <button
              key={String(cut)}
              type="button"
              aria-pressed={revised === cut}
              className="rounded-md px-2 py-1.5 text-muted-foreground hover:text-foreground aria-pressed:bg-accent aria-pressed:text-foreground"
              onClick={() => {
                setRevised(cut)
                if (playing) playFrom(0)
                else {
                  if (!reduce) setPlayback("pause")
                  seek(project.still)
                }
              }}
            >{cut ? ui.revised : ui.first}</button>
          ))}
        </div>
      </div>
      <div>
        <div className={cn("relative flex items-center justify-center overflow-hidden rounded-lg bg-[var(--lv2-well)]", portrait ? "h-56" : "aspect-video")}>
          <div className={cn("relative h-full overflow-hidden", portrait ? "aspect-[9/16]" : "w-full")}>
            <video
              ref={preview.ref}
              src={film.videoUrl}
              poster={film.posterUrl}
              playsInline
              muted={muted}
              preload="metadata"
              onDurationChange={({ currentTarget }) => {
                if (Number.isFinite(currentTarget.duration)) setDuration(currentTarget.duration)
              }}
              onTimeUpdate={({ currentTarget }) => setCurrent(currentTarget.currentTime)}
              onPlaying={() => setMoving(true)}
              onPause={() => setMoving(false)}
              onEnded={onEnded}
              onError={() => { setFailed(true); setPlayback("pause") }}
              aria-label={direction.title}
              onClick={togglePlayback}
              className="size-full cursor-pointer object-cover motion-safe:transition-transform motion-safe:duration-500"
              style={{ transformOrigin: project.crop.origin, transform: `scale(${showCloseUp ? project.crop.scale : 1})` }}
            />
          </div>
          {failed && (
            <button type="button" className="absolute rounded-full bg-card px-3 py-2 text-xs" onClick={() => {
              setFailed(false)
              preview.element.current?.load()
              setPlayback("play")
            }}>{ui.retry}</button>
          )}
        </div>
        <div className="mt-2 flex items-center gap-2 text-xs tabular-nums text-muted-foreground">
          <IconButton label={playing ? ui.pause : ui.play} icon={playing ? <Pause /> : <Play />} onClick={togglePlayback} />
          <span>{timecode(current)}</span>
          <input
            aria-label={ui.seek}
            type="range"
            className="lv2-cut-seek min-w-0 flex-1 cursor-pointer"
            style={{ "--played": `${duration ? current / duration * 100 : 0}%` } as CSSProperties}
            min={0} max={duration} step={0.1} value={current} aria-valuetext={timecode(current)}
            onChange={event => seek(event.currentTarget.valueAsNumber)}
          />
          <span>{timecode(duration)}</span>
          <IconButton label={muted ? ui.unmute : ui.mute} icon={muted ? <VolumeX /> : <Volume2 />} onClick={() => {
            setMuted(!muted)
          }} />
        </div>
      </div>
      <div className="divide-y divide-border text-[13px] leading-5">
        {shots.map(({ time, text }, index) => (
          <button
            key={time}
            type="button"
            aria-label={`${timecode(time)} ${text}`}
            onClick={() => playFrom(time)}
            aria-current={activeShot === index ? "true" : undefined}
            className="group flex w-full items-baseline gap-4 py-2 text-left text-muted-foreground hover:text-foreground aria-current:text-foreground"
          >
            <span className="shrink-0 font-mono text-xs">{timecode(time)}</span>
            <span className="text-pretty">{text}</span>
          </button>
        ))}
      </div>
      <button type="button" className="inline-flex items-center gap-1.5 self-end py-1 text-[13px] font-medium hover:opacity-70" onClick={() => create({ referenceDemoSlug: film.slug })}>
        {t("recipes.shelf.makeSimilar")}<ArrowRight className="size-4" />
      </button>
    </div>
  )
}
