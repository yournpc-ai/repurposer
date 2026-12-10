import {
  motion,
  useMotionValueEvent,
  useScroll,
  useSpring,
  useTransform,
} from "motion/react"
import { useRef, useState } from "react"

import { LogoMark } from "@/components/LogoMark"
import {
  CheckCircle2,
  ChevronRight,
  Download,
  FileText,
  Film,
  Globe,
  Layers,
  Scan,
} from "@/components/ui/icons"
import { cn } from "@/lib/utils"
import { useReducedMotion } from "../motion"
import { useLandingCreate } from "../useLandingCreate"
import { useLandingV2Copy, type Locale, type WorkflowStep, type WorkflowStepId } from "./copy"
import { DepthParallaxStage, EDITORIAL_EASE, RackFocusReveal } from "./scroll-motion"

const MINI_AUDIO_WAVE = [
  24, 58, 86, 40, 68, 92, 54, 30, 74, 88, 44, 62, 26, 70, 82, 38, 60, 48, 76, 32, 64, 88, 46, 28,
]

function formatScrubTime(seconds: number): string {
  const clamped = Math.max(0, Math.min(20, seconds))
  const whole = Math.floor(clamped)
  const frames = Math.floor((clamped - whole) * 24)
  return `00:${String(whole).padStart(2, "0")}.${String(frames).padStart(2, "0")}`
}

/**
 * STEP 02 Dedicated Component: Scroll-to-Scrub Multi-Track Timeline.
 * Scrolling past this step smoothly sweeps the glowing cyan playhead across all 5 tracks
 * and updates the live timecode pill (00:00.00 -> 00:20.00).
 */
function ComposeTimelineVisual({ locale }: { locale: Locale }) {
  const zh = locale === "zh"
  const reduce = useReducedMotion()
  const [timecode, setTimecode] = useState("00:12.04")

  return (
    <DepthParallaxStage variant="triangle" spotlight={false}>
      {({ progress }) => (
        <ComposeTimelineInner
          zh={zh}
          reduce={reduce}
          progress={progress}
          timecode={timecode}
          onTimecode={setTimecode}
        />
      )}
    </DepthParallaxStage>
  )
}

function ComposeTimelineInner({
  zh,
  reduce,
  progress,
  timecode,
  onTimecode,
}: {
  zh: boolean
  reduce: boolean
  progress: ReturnType<typeof useScroll>["scrollYProgress"]
  timecode: string
  onTimecode: (val: string) => void
}) {
  const smoothProgress = useSpring(progress, {
    stiffness: 160,
    damping: 26,
    mass: 0.4,
  })
  // Sweep playhead across the timeline track region (22% -> 88% of card width)
  const playheadLeft = useTransform(
    smoothProgress,
    [0.12, 0.88],
    reduce ? ["47%", "47%"] : ["22%", "88%"],
  )

  useMotionValueEvent(smoothProgress, "change", (latest) => {
    if (reduce) return
    const norm = Math.max(0, Math.min(1, (latest - 0.12) / 0.76))
    const next = formatScrubTime(norm * 20)
    onTimecode(next)
  })

  return (
    <div className="absolute top-6 right-0 bottom-0 left-6 overflow-hidden rounded-tl-[16px] bg-[var(--lv2-card-bg)] shadow-[var(--lv2-window-shadow)] sm:top-7 sm:left-7">
      {/* Timeline Window Top Chrome */}
      <div className="flex h-10 items-center justify-between border-b border-[var(--lv2-card-border)] px-4 text-[12px]">
        <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
          <Layers className="size-3.5 text-[var(--lv2-muted)]" />
          <span>{zh ? "AI 幕后自动合成（无需手动操作）" : "AI Auto-Compositing (Zero Manual Cuts)"}</span>
        </span>
        <div className="flex items-center gap-3 font-mono text-[10.5px] text-[var(--lv2-muted)]">
          <span className="whitespace-nowrap">{zh ? "高帧率" : "High frame rate"}</span>
          <span className="rounded bg-[var(--lv2-wash)] px-1.5 py-0.5 font-medium tabular-nums text-foreground ring-1 ring-[var(--lv2-card-border)]">
            {timecode}
          </span>
        </div>
      </div>

      {/* Timecode Ruler + Tracks Body */}
      <div className="relative h-[calc(100%-40px)] px-4 pt-2.5">
        <div className="grid grid-cols-[84px_1fr] items-end gap-3 border-b border-[var(--lv2-card-border)] pb-1.5 font-mono text-[9.5px] text-[var(--lv2-subtle)]">
          <span>{zh ? "幕后层次" : "LAYERS"}</span>
          <div className="flex justify-between pr-4">
            <span>00:00</span>
            <span>00:05</span>
            <span>00:10</span>
            <span>00:15</span>
            <span>00:20</span>
          </div>
        </div>

        {/* Scroll-to-Scrub Vertical Playhead Scrubber */}
        <motion.div
          aria-hidden="true"
          style={{ left: playheadLeft }}
          className="pointer-events-none absolute top-2 bottom-0 z-20 w-[1.5px] bg-foreground/85"
        >
          <span className="absolute -top-0.5 -left-[4.5px] size-2.5 rotate-45 rounded-[2px] bg-foreground" />
        </motion.div>

        {/* 5 Rich Monochrome Native Tracks */}
        <div className="mt-3 space-y-2.5">
          {/* V3: Film Optics & Adjustment Layer */}
          <div className="grid grid-cols-[84px_1fr] items-center gap-3">
            <span className="truncate font-mono text-[10.5px] text-[var(--lv2-muted)]">
              {zh ? "电影光学" : "Optics"}
            </span>
            <div className="relative h-9 rounded-lg bg-[var(--lv2-wash)]">
              <div className="absolute inset-y-1 left-[10%] flex w-[70%] items-center justify-between rounded-md border border-[var(--lv2-card-border)] bg-[var(--lv2-card-bg)] px-2.5 text-[11px] font-medium text-foreground shadow-2xs">
                <span className="truncate">
                  {zh ? "胶片光晕调整层 · 局部光影" : "Film halation · Power Window"}
                </span>
                <span className="hidden font-mono text-[9.5px] text-[var(--lv2-subtle)] sm:inline">
                  {zh ? "调整层" : "Adj"}
                </span>
              </div>
            </div>
          </div>

          {/* V2: Code-Driven Visual & Track Matte with Diamond Keyframes (◆) */}
          <div className="grid grid-cols-[84px_1fr] items-center gap-3">
            <span className="truncate font-mono text-[10.5px] text-[var(--lv2-muted)]">
              {zh ? "空间动效" : "Motion"}
            </span>
            <div className="relative h-9 rounded-lg bg-[var(--lv2-wash)]">
              <div className="absolute inset-y-1 left-[4%] flex w-[62%] items-center justify-between rounded-md border border-foreground/20 bg-foreground/[0.06] px-2.5 text-[11px] font-medium text-foreground">
                <span className="truncate">
                  {zh ? "智能抠像 · 透视合成 · 高帧率动效" : "Matting · Corner pinning · High frame rate"}
                </span>
                <span className="flex items-center gap-3 pr-1">
                  <span className="size-2 rotate-45 bg-foreground/80" />
                  <span className="size-2 rotate-45 bg-foreground/80" />
                  <span className="size-2 rotate-45 bg-foreground/80" />
                </span>
              </div>
            </div>
          </div>

          {/* V1: Footage + PiP + Speed Ramp */}
          <div className="grid grid-cols-[84px_1fr] items-center gap-3">
            <span className="truncate font-mono text-[10.5px] text-[var(--lv2-muted)]">
              {zh ? "实拍主画" : "Footage"}
            </span>
            <div className="relative h-10 rounded-lg bg-[var(--lv2-wash)]">
              <div className="absolute inset-y-1 left-[22%] flex w-[76%] items-center gap-2 overflow-hidden rounded-md border border-[var(--lv2-card-border)] bg-[var(--lv2-card-bg)] px-1.5 text-[11px] font-medium text-foreground shadow-2xs">
                <img
                  src="https://repurposer.tos-ap-southeast-1.volces.com/demo/outputs/product-promo-stripe-demo-poster-a9296064.webp"
                  alt=""
                  className="h-6 w-10 shrink-0 rounded-[4px] object-cover"
                />
                <span className="truncate">
                  {zh ? "官网录屏 · 节拍同步快剪与变速甩镜" : "Live capture · Beat burst + Whip"}
                </span>
              </div>
            </div>
          </div>

          {/* A1: Voice track with J-Cut overlap */}
          <div className="grid grid-cols-[84px_1fr] items-center gap-3">
            <span className="truncate font-mono text-[10.5px] text-[var(--lv2-muted)]">
              {zh ? "人声" : "Voice"}
            </span>
            <div className="relative h-9 rounded-lg bg-[var(--lv2-wash)]">
              <div className="absolute inset-y-1 right-[4%] left-[0%] flex items-center justify-between gap-[3px] overflow-hidden rounded-md border border-[var(--lv2-card-border)] bg-[var(--lv2-card-bg)] px-2.5 py-1">
                {MINI_AUDIO_WAVE.map((h, i) => (
                  <span
                    key={i}
                    className="w-[2.5px] rounded-full bg-foreground/70"
                    style={{ height: `${Math.max(22, h)}%` }}
                  />
                ))}
                <span className="ml-1 hidden shrink-0 font-mono text-[9px] text-[var(--lv2-subtle)] sm:inline">
                  J-Cut
                </span>
              </div>
            </div>
          </div>

          {/* A2: Music + SFX with auto-duck indicator */}
          <div className="grid grid-cols-[84px_1fr] items-center gap-3">
            <span className="truncate font-mono text-[10.5px] text-[var(--lv2-muted)]">
              {zh ? "配乐音效" : "Score"}
            </span>
            <div className="relative h-8 rounded-lg bg-[var(--lv2-wash)]">
              <div className="absolute inset-y-1 right-0 left-[0%] flex items-center justify-between rounded-md border border-[var(--lv2-card-border)] bg-[var(--lv2-card-bg)] px-2.5 text-[10.5px] text-[var(--lv2-muted)]">
                <span className="truncate">
                  {zh ? "配乐自动避让 + 重拍转场音效" : "Auto-ducked score + downbeat SFX"}
                </span>
                <span className="font-mono text-[9.5px] text-foreground">-16 LUFS</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

function StepVisual({ id, locale }: { id: WorkflowStepId; locale: Locale }) {
  const zh = locale === "zh"
  const reduce = useReducedMotion()

  /**
   * STEP 01: Source ingestion pills with Scroll-Drawn SVG connectors + flowing cyan light pulses
   */
  if (id === "ingest") {
    const connectorPaths = [
      "M55 0 C 55 20, 200 12, 200 34",
      "M200 0 L 200 34",
      "M345 0 C 345 20, 200 12, 200 34",
    ]
    return (
      <DepthParallaxStage variant="chevron" spotlight={false}>
        {() => (
          <>
            <div className="relative z-10 grid grid-cols-3 gap-2.5 px-6 pt-6 sm:px-8 sm:pt-7">
              {[
                {
                  icon: Globe,
                  title: "stripe.com",
                  sub: zh ? "品牌色与界面已采" : "Brand & UI captured",
                  dot: "bg-foreground/75",
                },
                {
                  icon: Film,
                  title: "raw-clips.mp4",
                  sub: zh ? "毫秒级节拍定位" : "Millisecond beat sync",
                  dot: "bg-foreground/50",
                },
                {
                  icon: FileText,
                  title: zh ? "分幕方案" : "Storyboard",
                  sub: zh ? "已拍板 · 待开机" : "Approved to cut",
                  dot: "bg-emerald-500",
                },
              ].map((src) => {
                const Icon = src.icon
                return (
                  <div
                    key={src.title}
                    className="rounded-[12px] bg-[var(--lv2-card-bg)] px-3 py-2.5 shadow-sm ring-1 ring-[var(--lv2-card-border)]"
                  >
                    <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-foreground">
                      <Icon className="size-3.5 shrink-0 opacity-75" />
                      <span className="truncate">{src.title}</span>
                    </div>
                    <p className="mt-1 flex items-center gap-1.5 truncate text-[10px] text-[var(--lv2-muted)]">
                      <span className={cn("size-1.5 shrink-0 rounded-full", src.dot)} />
                      <span className="truncate">{src.sub}</span>
                    </p>
                  </div>
                )
              })}
            </div>

            {/* Scroll-drawn curved SVG connector paths + flowing cyan pulse */}
            <svg
              viewBox="0 0 400 34"
              preserveAspectRatio="none"
              aria-hidden="true"
              className="relative z-0 mx-auto h-7 w-[82%] text-foreground/20"
            >
              {connectorPaths.map((d, idx) => (
                <g key={d}>
                  <motion.path
                    d={d}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.25"
                    initial={reduce ? undefined : { pathLength: 0, opacity: 0.25 }}
                    whileInView={reduce ? undefined : { pathLength: 1, opacity: 1 }}
                    viewport={{ once: true, amount: 0.5 }}
                    transition={{
                      duration: 0.75,
                      delay: 0.08 * idx,
                      ease: EDITORIAL_EASE,
                    }}
                  />
                  {!reduce && (
                    <path
                      d={d}
                      fill="none"
                      stroke="currentColor"
                      strokeOpacity="0.85"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      className="lv2-connector-pulse"
                      style={{ animationDelay: `${idx * 0.55}s` }}
                    />
                  )}
                </g>
              ))}
            </svg>

            {/* Macro-cropped Director Blueprint Window bleeding cleanly off the bottom */}
            <div className="absolute top-[116px] right-6 bottom-0 left-6 overflow-hidden rounded-t-[14px] bg-[var(--lv2-card-bg)] shadow-[var(--lv2-window-shadow)] sm:top-[122px] sm:right-8 sm:left-8">
              <div className="grid h-full grid-cols-[136px_minmax(0,1fr)]">
                <div className="hidden border-r border-[var(--lv2-card-border)] bg-[var(--lv2-wash)]/55 p-3.5 sm:block">
                  <p className="text-[10.5px] font-medium text-[var(--lv2-subtle)]">
                    {zh ? "分镜大纲" : "Scene Outline"}
                  </p>
                  <ul className="mt-2.5 space-y-1.5 text-[11px]">
                    <li className="rounded-md bg-[var(--lv2-card-bg)] px-2 py-1 font-medium text-foreground shadow-2xs">
                      {zh ? "01 痛点开场" : "01 Opening Hook"}
                    </li>
                    <li className="px-2 py-1 text-[var(--lv2-muted)]">
                      {zh ? "02 画中画对比" : "02 Split Contrast"}
                    </li>
                    <li className="px-2 py-1 text-[var(--lv2-muted)]">
                      {zh ? "03 官网实测" : "03 Live Proof"}
                    </li>
                    <li className="px-2 py-1 text-[var(--lv2-muted)]">
                      {zh ? "04 品牌落版" : "04 Brand Close"}
                    </li>
                  </ul>
                </div>

                <div className="col-span-2 p-4 sm:col-span-1">
                  <div className="flex items-center justify-between text-[12.5px]">
                    <span className="font-medium text-foreground">
                      {zh ? "分幕编排表 · 拍板再开工" : "Scene Blueprint · Approve First"}
                    </span>
                    <span className="font-mono text-[10.5px] text-emerald-600 dark:text-emerald-400">
                      {zh ? "已确认 ✓" : "Approved ✓"}
                    </span>
                  </div>
                  <div className="mt-3 space-y-2">
                    {(zh
                      ? [
                          ["01 痛点开场", "0:00 – 0:07", "文字轨道遮罩 + J-cut 声音先入"],
                          ["02 视觉展开", "0:07 – 0:20", "代码动态图形 + 甩镜转场"],
                          ["03 官网实测", "0:20 – 0:38", "胶片光晕调整层 + 标注卡点"],
                          ["04 品牌落版", "0:38 – 0:46", "变速慢放压鼓点 + 尾声混响"],
                        ]
                      : [
                          ["01 Opening Hook", "0:00 – 0:07", "Text track matte + J-cut voice"],
                          ["02 Visual Craft", "0:07 – 0:20", "Code motion scene + whip pan"],
                          ["03 Live Proof", "0:20 – 0:38", "Film halation adj + UI callouts"],
                          ["04 Brand Close", "0:38 – 0:46", "Beat speed ramp + tail reverb"],
                        ]
                    ).map(([title, time, note]) => (
                      <div
                        key={title}
                        className="flex items-center justify-between gap-2.5 rounded-lg bg-[var(--lv2-wash)] px-3 py-2 text-[11.5px]"
                      >
                        <div className="min-w-0">
                          <span className="font-medium text-foreground">{title}</span>
                          <span className="ml-2 text-[var(--lv2-muted)]">{note}</span>
                        </div>
                        <span className="shrink-0 font-mono text-[10px] text-[var(--lv2-subtle)]">
                          {time}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </>
        )}
      </DepthParallaxStage>
    )
  }

  /**
   * STEP 02: Scroll-to-Scrub Multi-Track Timeline
   */
  if (id === "compose") {
    return <ComposeTimelineVisual locale={locale} />
  }

  /**
   * STEP 03: Precision Frame Selection lock-in + Counter-Depth Overlapping Revision Card
   */
  if (id === "refine") {
    return (
      <DepthParallaxStage variant="aperture" spotlight={false}>
        {({ floatY }) => (
          <>
            <div className="absolute top-6 right-[14%] left-6 overflow-hidden rounded-[14px] bg-[#0e1015] p-2.5 shadow-[var(--lv2-window-shadow)] ring-1 ring-white/12 sm:top-7 sm:left-7">
              <div className="relative aspect-video overflow-hidden rounded-[9px]">
                <img
                  src="https://repurposer.tos-ap-southeast-1.volces.com/demo/outputs/product-promo-stripe-demo-poster-a9296064.webp"
                  alt=""
                  className="h-full w-full object-cover opacity-88"
                />
                <motion.div
                  initial={reduce ? undefined : { opacity: 0, scale: 1.07 }}
                  whileInView={reduce ? undefined : { opacity: 1, scale: 1 }}
                  viewport={{ once: true, amount: 0.45 }}
                  transition={{ duration: 0.55, delay: 0.14, ease: EDITORIAL_EASE }}
                  className="absolute right-[10%] bottom-[14%] left-[12%] h-[36%] rounded-md border border-white/85 bg-white/12"
                >
                  <span className="absolute -top-5 left-0 inline-flex items-center gap-1 rounded bg-white px-1.5 py-0.5 font-mono text-[9.5px] font-medium text-[#111113] shadow-sm">
                    <Scan className="size-2.5" />
                    <span>0:12 · {zh ? "框选锁定 · 按幕热改" : "Box-selected · Scene patch"}</span>
                  </span>
                  <span className="absolute -top-1 -right-1 size-2 rounded-xs bg-white ring-1 ring-black/40" />
                  <span className="absolute -bottom-1 -left-1 size-2 rounded-xs bg-white ring-1 ring-black/40" />
                </motion.div>
              </div>
            </div>

            <motion.div
              style={{ y: floatY }}
              className="absolute right-5 bottom-5 z-10 w-[76%] max-w-[390px] rounded-[14px] bg-[var(--lv2-card-bg)] p-4 shadow-[var(--lv2-float-shadow)] sm:right-6 sm:bottom-6"
            >
              <div className="ml-auto max-w-[92%] rounded-xl rounded-tr-xs bg-muted px-3 py-2 text-[11.5px] leading-[1.45] text-foreground">
                {zh
                  ? "0:08 高光加一点暖胶片光晕，慢放曲线刚好压在鼓点上。"
                  : "Warm up the film halation at 0:08 and land the slow-mo ramp right on the downbeat."}
              </div>
              <div className="mt-3 flex items-start gap-2.5">
                <LogoMark className="mt-0.5 size-5 shrink-0" />
                <div className="min-w-0 flex-1">
                  <p className="text-[12px] leading-[1.5] text-foreground">
                    {zh
                      ? "已按幕增量重算第 2 幕光晕与变速曲线，其余镜头与音轨零重渲。"
                      : "Hot-patched scene 2 optics & speed ramp only; other scenes and audio stay cached."}
                  </p>
                  <div className="mt-2.5 flex items-center gap-2 font-mono text-[10.5px]">
                    <span className="rounded-md border border-[var(--lv2-card-border)] bg-[var(--lv2-wash)] px-2 py-0.5 font-medium text-foreground">
                      <span className="text-emerald-600 dark:text-emerald-400">✓</span> {zh ? "v2 · 2.4s 就绪" : "v2 · 2.4s ready"}
                    </span>
                    <span className="rounded-md border border-[var(--lv2-card-border)] px-2 py-0.5 text-[var(--lv2-muted)]">
                      {zh ? "v1 随时回放" : "v1 pinned"}
                    </span>
                  </div>
                </div>
              </div>
            </motion.div>
          </>
        )}
      </DepthParallaxStage>
    )
  }

  /**
   * STEP 04: Sequential Frame QA Checkmarks + Bleed-to-Bottom Export Delivery Sheet
   */
  const frames = [
    {
      img: "https://repurposer.tos-ap-southeast-1.volces.com/demo/outputs/product-promo-airbnb-brand-poster-1406b6cd.webp",
      t: "0:04",
    },
    {
      img: "https://repurposer.tos-ap-southeast-1.volces.com/demo/outputs/vlog-discover-uk-montage-poster-2b24c640.webp",
      t: "0:14",
    },
    {
      img: "https://repurposer.tos-ap-southeast-1.volces.com/demo/outputs/visual-craft-3d-type-sculpture-poster-5d515b94.webp",
      t: "0:26",
    },
  ]

  return (
    <DepthParallaxStage variant="crescent" spotlight={false}>
      {({ floatY }) => (
        <>
          <div className="grid grid-cols-3 gap-2.5 px-6 pt-6 sm:px-8 sm:pt-7">
            {frames.map((frame, idx) => (
              <div
                key={frame.t}
                className="relative aspect-video overflow-hidden rounded-[10px] bg-black shadow-md ring-1 ring-white/15"
              >
                <img src={frame.img} alt="" className="h-full w-full object-cover" />
                <span className="absolute bottom-1.5 left-1.5 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[9.5px] text-white backdrop-blur-xs">
                  {frame.t}
                </span>
                <motion.span
                  initial={reduce ? undefined : { opacity: 0, scale: 0.4 }}
                  whileInView={reduce ? undefined : { opacity: 1, scale: 1 }}
                  viewport={{ once: true, amount: 0.5 }}
                  transition={{
                    duration: 0.35,
                    delay: 0.14 * idx + 0.1,
                    ease: EDITORIAL_EASE,
                  }}
                  className="absolute top-1.5 right-1.5 grid size-4 place-items-center rounded-full bg-emerald-500 text-white shadow-xs"
                >
                  <CheckCircle2 className="size-3" />
                </motion.span>
              </div>
            ))}
          </div>

          <motion.div
            style={{ y: floatY }}
            className="absolute top-[46%] right-6 -bottom-3 left-6 rounded-t-[16px] bg-[var(--lv2-card-bg)] p-5 shadow-[var(--lv2-float-shadow)] sm:right-8 sm:left-8"
          >
            <motion.div
              initial={reduce ? undefined : { opacity: 0.35 }}
              whileInView={reduce ? undefined : { opacity: 1 }}
              viewport={{ once: true, amount: 0.5 }}
              transition={{ duration: 0.45, delay: 0.45 }}
              className="flex items-center justify-between gap-2 border-b border-[var(--lv2-card-border)] pb-3"
            >
              <span className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-foreground">
                <CheckCircle2 className="size-4 text-emerald-600 dark:text-emerald-400" />
                <span>{zh ? "抽帧与四轨响度质检通过" : "Frame & 4-track loudness QA passed"}</span>
              </span>
              <span className="font-mono text-[11px] text-[var(--lv2-muted)]">1080p · {zh ? "高帧率" : "High frame rate"}</span>
            </motion.div>

            <div className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-[var(--lv2-card-border)] bg-[var(--lv2-wash)]/75 px-4 py-3">
              <div className="min-w-0">
                <p className="truncate text-[13.5px] font-medium text-foreground">
                  final-cut-v2.mp4
                </p>
                <p className="mt-0.5 font-mono text-[11px] text-[var(--lv2-muted)]">
                  -16.0 LUFS · H.264 · 1920×1080
                </p>
              </div>
              <span className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-foreground px-4 text-[12.5px] font-medium text-background">
                <Download className="size-3.5" />
                <span>{zh ? "下载 MP4" : "Download"}</span>
              </span>
            </div>

            <div className="mt-3.5 grid grid-cols-3 gap-2 font-mono text-[10px] text-[var(--lv2-muted)]">
              <div className="rounded-lg bg-[var(--lv2-wash)] px-2.5 py-1.5">
                {zh ? "安全区" : "Safe zone"} <span className="text-emerald-600 dark:text-emerald-400">✓</span>
              </div>
              <div className="rounded-lg bg-[var(--lv2-wash)] px-2.5 py-1.5">
                {zh ? "模板复刻" : "Template"} <span className="text-emerald-600 dark:text-emerald-400">✓</span>
              </div>
              <div className="rounded-lg bg-[var(--lv2-wash)] px-2.5 py-1.5">
                MCP <span className="text-foreground">HTTP</span>
              </div>
            </div>
          </motion.div>
        </>
      )}
    </DepthParallaxStage>
  )
}

/**
 * Single Workflow Row with Scroll-Focused Numeral Illumination (`01`..`04`).
 * Brightens the step numeral smoothly when this step enters the viewport center.
 */
function WorkflowStepRow({
  step,
  index,
  locale,
  onAction,
}: {
  step: WorkflowStep
  index: number
  locale: Locale
  onAction: () => void
}) {
  const rowRef = useRef<HTMLDivElement>(null)
  const reduce = useReducedMotion()
  const { scrollYProgress } = useScroll({
    target: rowRef,
    offset: ["start end", "end start"],
  })

  const numeralOpacity = useTransform(
    scrollYProgress,
    [0.12, 0.38, 0.62, 0.88],
    reduce ? [0.42, 0.42, 0.42, 0.42] : [0.24, 0.96, 0.96, 0.24],
  )
  const numeralY = useTransform(scrollYProgress, [0, 1], reduce ? [0, 0] : [14, -14])
  const reversed = index % 2 === 1

  const textOffsetX = reversed ? 18 : -18
  const visualOffsetX = reversed ? -28 : 28

  return (
    <div ref={rowRef} className="grid items-stretch gap-8 lg:grid-cols-2 lg:gap-8">
      {/* Text Column: bottom-aligned on desktop, gentle inward magnetic glide */}
      <motion.div
        initial={reduce ? undefined : { opacity: 0, x: textOffsetX, y: 8 }}
        whileInView={reduce ? undefined : { opacity: 1, x: 0, y: 0 }}
        viewport={{ once: true, amount: 0.22 }}
        transition={{ duration: 0.72, delay: 0.06, ease: EDITORIAL_EASE }}
        className={cn(
          "flex flex-col justify-end gap-2 lg:min-h-[400px] lg:pb-2",
          reversed && "lg:order-2 lg:pl-8",
        )}
      >
        <motion.span
          style={{ opacity: numeralOpacity, y: numeralY }}
          className="inline-block w-fit font-display text-[24px] leading-[1.2] font-normal tracking-[-0.02em] text-foreground md:text-[32px]"
        >
          {step.numeral}
        </motion.span>
        <div>
          <h3 className="font-display text-[24px] leading-[1.2] font-normal tracking-[-0.02em] text-foreground md:text-[32px]">
            {step.title}
          </h3>
          <p className="mt-2 max-w-[46ch] text-[16px] leading-[1.45] tracking-[-0.01em] text-[var(--lv2-muted)]">
            {step.description}
          </p>
          <button
            type="button"
            onClick={onAction}
            className="mt-3 inline-flex w-fit items-center gap-1 text-[15px] font-normal text-[var(--lv2-accent)] transition-opacity hover:opacity-75"
          >
            <span>{step.linkLabel}</span>
            <ChevronRight className="size-4" />
          </button>
        </div>
      </motion.div>

      {/* Visual Column: mirrored short-distance editorial glide toward center spine */}
      <motion.div
        initial={reduce ? undefined : { opacity: 0, x: visualOffsetX, scale: 0.985 }}
        whileInView={reduce ? undefined : { opacity: 1, x: 0, scale: 1 }}
        viewport={{ once: true, amount: 0.2 }}
        transition={{ duration: 0.78, ease: EDITORIAL_EASE }}
        className={cn(reversed && "lg:order-1")}
      >
        <StepVisual id={step.id} locale={locale} />
      </motion.div>
    </div>
  )
}

export function WorkflowSteps() {
  const { copy, locale } = useLandingV2Copy()
  const create = useLandingCreate()

  return (
    <section
      id="workflow"
      aria-labelledby="lv2-workflow-title"
      className="scroll-mt-20 overflow-x-clip py-14 lg:py-[68px]"
    >
      <div className="lv2-container">
        <div className="lv2-inner">
          <RackFocusReveal>
            <h2
              id="lv2-workflow-title"
              className="mb-12 font-display text-[30px] leading-[1.2] font-normal tracking-[-0.03em] md:text-[36px] lg:mb-24"
            >
              <span className="block text-[var(--lv2-muted)]">{copy.workflow.titleLead}</span>
              <span className="block text-foreground">{copy.workflow.titleMuted}</span>
            </h2>
          </RackFocusReveal>

          <div className="space-y-16 lg:space-y-[120px]">
            {copy.workflow.steps.map((step, index) => (
              <WorkflowStepRow
                key={step.id}
                step={step}
                index={index}
                locale={locale}
                onAction={() => create()}
              />
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}
