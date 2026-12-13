import { useInView } from "motion/react"
import { useEffect, useRef, useState } from "react"

import { LogoMark } from "@/components/LogoMark"
import { AudioLines, Check, Film, Pause, Play, Square, Volume2, VolumeX } from "@/components/ui/icons"
import { useReducedMotion } from "../motion"
import type { Locale } from "./copy"
import { scoreEnvelopes } from "./scoreEnvelopes"
import { DepthParallaxStage } from "./scroll-motion"

type PreviewProps = { locale: Locale; entered: boolean }

const shots = [
  {
    frame: "highlands", en: "Highlands", zh: "高地",
    note: "I’d open on the snow. Give the viewer a moment to feel the cold.",
    noteZh: "我想用雪山开场。多停一拍，先让人感到冷。",
  },
  {
    frame: "edinburgh", en: "Edinburgh", zh: "爱丁堡",
    note: "Follow the ridge into the city. Cut to stone against the sky.",
    noteZh: "沿着山脊进入城里，接上天空下的石砌城墙。",
  },
  {
    frame: "tea", en: "Tea", zh: "热茶",
    note: "End on the cup. After all that snow, you can feel the warmth.",
    noteZh: "最后留给端起茶杯的手。前一刻的冷，让这一杯更暖。",
  },
] as const

export function DirectionPreview({ locale, entered }: PreviewProps) {
  const zh = locale === "zh"
  const [index, setIndex] = useState(0)
  const [playing, setPlaying] = useState(false)
  const shot = shots[index]

  useEffect(() => {
    if (!entered) setPlaying(false)
    if (!entered || !playing) return
    const next = window.setTimeout(() => {
      if (index === shots.length - 1) setPlaying(false)
      else setIndex(index + 1)
    }, 3000)
    return () => window.clearTimeout(next)
  }, [entered, index, playing])

  return (
    <DepthParallaxStage variant="hex" spotlight={false} className="@container">
      {() => (
        <div className="lv2-story-window lv2-board">
          <div className="lv2-board-title">
            <Film /> {zh ? "分镜稿" : "Storyboard"}
            <span>{zh ? "苏格兰的冬天" : "Winter in Scotland"}</span>
          </div>
          <div className="lv2-board-body">
            <div className="lv2-board-shot">
              <img alt={shot[locale]} src={`/landing/story/${shot.frame}.jpg`} loading="lazy" />
              <span aria-hidden="true" className="lv2-viewfinder" />
              <div className="lv2-board-transport">
                <button type="button" onClick={() => {
                  if (!playing) setIndex(0)
                  setPlaying(!playing)
                }} aria-label={playing ? (zh ? "停止预览" : "Stop preview") : (zh ? "播放分镜" : "Play storyboard")}>
                  {playing ? <Square /> : <Play />}
                </button>
                <span>00:0{index * 3} / 00:09</span>
              </div>
            </div>
            <div className="lv2-board-list" role="group" aria-label={zh ? "镜头" : "Shots"}>
              {shots.map((item, i) => (
                <button key={item.frame} type="button" aria-pressed={index === i}
                  onClick={() => { setPlaying(false); setIndex(i) }}>
                  <span><img alt="" src={`/landing/story/${item.frame}.jpg`} loading="lazy" /></span>
                  <span><small>0{i+1}</small>{item[locale]}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="lv2-board-note">
            <LogoMark className="size-[3.8cqw]" />
            <p aria-live="polite">{zh ? shot.noteZh : shot.note}</p>
          </div>
        </div>
      )}
    </DepthParallaxStage>
  )
}

const moods = [
  { value: "cozy", en: "Cozy", zh: "温暖" },
  { value: "playful", en: "Playful", zh: "俏皮" },
  { value: "suspense", en: "Suspense", zh: "悬念" },
] as const

const waveforms = moods.map(({ value }) =>
  scoreEnvelopes[value].map((peak, i) => `M${i * 3 + 1.5} ${21 - peak}v${2 * peak}`).join(" "),
)

export function EmotionPreview({ locale, entered }: PreviewProps) {
  const zh = locale === "zh"
  const reduce = useReducedMotion()
  const panel = useRef<HTMLDivElement>(null)
  const player = useRef<HTMLVideoElement>(null)
  const inFrame = useInView(player, { margin: "-52px 0px 0px 0px" })
  const visible = entered && inFrame
  const [mood, setMood] = useState<typeof moods[number]["value"]>("cozy")
  const [muted, setMuted] = useState(true)
  const [playing, setPlaying] = useState(false)
  const [manualPlay, setManualPlay] = useState<boolean | null>(null)

  useEffect(() => {
    const video = player.current!
    function sync() {
      if (!visible || document.hidden) {
        video.pause()
        setMuted(true)
        if (reduce) setManualPlay(null)
      } else if (manualPlay ?? !reduce) {
        if (video.paused) void video.play().catch(() => setPlaying(false))
      } else {
        video.pause()
      }
    }
    sync()
    document.addEventListener("visibilitychange", sync)
    return () => document.removeEventListener("visibilitychange", sync)
  }, [visible, reduce, mood, manualPlay])

  function play() {
    setManualPlay(true)
    void player.current?.play().catch(() => setPlaying(false))
  }

  return (
    <DepthParallaxStage variant="orb" spotlight={false} className="@container">
      {() => (
        <div ref={panel} className="lv2-listening">
          <div className="lv2-story-window lv2-scores">
            <div className="lv2-board-title">
              <AudioLines /> {zh ? "情绪与节奏" : "Mood & rhythm"}
            </div>
            <div className="lv2-score-list" role="group" aria-label={zh ? "情绪" : "Mood"}>
              {moods.map((item, i) => (
                <button key={item.value} type="button" onClick={() => setMood(item.value)}
                  aria-pressed={item.value === mood}>
                  <span>{item[locale]}{item.value === mood && <Check />}</span>
                  <svg viewBox="0 0 300 42" preserveAspectRatio="none" aria-hidden="true">
                    <path d={waveforms[i]} stroke="currentColor" strokeWidth="1.6" />
                  </svg>
                </button>
              ))}
            </div>
          </div>

          <div className="lv2-story-window lv2-monitor">
            <video
              ref={player}
              src={`/landing/story/${mood}.mp4`}
              preload={entered ? "auto" : "none"}
              muted={muted} playsInline loop
              aria-label={zh ? "咖啡、唱片与礼物的六秒剪辑" : "A six-second edit of coffee, a record and a gift"}
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onTimeUpdate={event => {
                const { currentTime, duration } = event.currentTarget
                panel.current?.style.setProperty("--elapsed", String(duration ? currentTime / duration : 0))
              }}
            />
            <div className="lv2-monitor-controls">
              <button type="button"
                aria-label={playing ? (zh ? "暂停样片" : "Pause film") : (zh ? "播放样片" : "Play film")}
                onClick={() => {
                  if (playing) {
                    player.current?.pause()
                    setManualPlay(false)
                  } else play()
                }}>
                {playing ? <Pause /> : <Play />}
              </button>
              <span className="lv2-score-progress" aria-hidden="true" />
              <span>00:06</span>
              <button type="button"
                aria-label={muted ? (zh ? "打开声音" : "Turn sound on") : (zh ? "静音" : "Mute")}
                onClick={() => {
                  player.current!.muted = !muted
                  setMuted(!muted)
                  if (muted && !playing) play()
                }}>
                {muted ? <VolumeX /> : <Volume2 />}
              </button>
            </div>
          </div>
        </div>
      )}
    </DepthParallaxStage>
  )
}
