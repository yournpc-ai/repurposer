import type React from "react"
import { useEffect, useState } from "react"
import { Player } from "@remotion/player"
import {
  CameraRig,
  Cursor,
  GlassCard,
  MotionKitThemeContext,
  NumberRoll,
  PathDraw,
  STYLE_PRESETS,
  Spotlight,
  SpringBox,
  Stage,
  resolveMotionKitTokens,
  themeCssVars,
} from "@repurposer/video-remotion"
import {
  AudioLines,
  Layers,
  LayoutGrid,
  SlidersHorizontal,
  Type,
} from "@/components/ui/icons"
import { LANDING_CONTAINER } from "../layout"
import { useReducedMotion } from "../motion"
import { useLandingV2Copy } from "./copy"

const PRESET_TOKENS = {
  vox_editorial: resolveMotionKitTokens(STYLE_PRESETS.vox_editorial),
  institutional_dark: resolveMotionKitTokens(STYLE_PRESETS.institutional_dark),
  swiss_paper: resolveMotionKitTokens(STYLE_PRESETS.swiss_paper),
  kinetic_anime: resolveMotionKitTokens(STYLE_PRESETS.kinetic_anime),
} as const

type PresetKey = keyof typeof PRESET_TOKENS

const KitPreviewFrame: React.FC<{ preset: PresetKey; children: React.ReactNode }> = ({
  preset,
  children,
}) => {
  const tokens = PRESET_TOKENS[preset]
  return (
    <MotionKitThemeContext.Provider value={tokens}>
      <div
        className="mk-deterministic relative h-full w-full overflow-hidden"
        style={{
          ...themeCssVars(tokens),
          background: tokens.canvasBg,
          color: tokens.ink,
          fontFamily: '"Noto Sans SC", system-ui, sans-serif',
        }}
      >
        {children}
      </div>
    </MotionKitThemeContext.Provider>
  )
}

const MetricRollScene: React.FC = () => (
  <KitPreviewFrame preset="vox_editorial">
    <Stage backdropStyle="editorial_paper">
      <div className="flex h-full items-center justify-center px-16">
        <SpringBox delayFrames={0} damping={14} stiffness={140}>
          <GlassCard variant="editorial" className="px-24 py-16 text-center">
            <div className="inline-flex items-center gap-3 text-4xl font-semibold uppercase tracking-widest opacity-65">
              <span className="inline-block size-4 rounded-full bg-[#E04F33]" />
              <span>Retention</span>
            </div>
            <NumberRoll
              from={42.0}
              to={99.8}
              decimals={1}
              suffix="%"
              startFrame={0}
              durationFrames={46}
              className="mt-4 block text-[11rem] leading-none font-black tracking-tight"
            />
          </GlassCard>
        </SpringBox>
      </div>
    </Stage>
  </KitPreviewFrame>
)

const PathDrawScene: React.FC = () => (
  <KitPreviewFrame preset="institutional_dark">
    <Stage backdropStyle="architectural_grid">
      <div className="flex h-full items-center justify-center px-16">
        <svg viewBox="0 0 900 380" className="w-[88%]">
          <line x1="40" y1="300" x2="860" y2="300" stroke="rgba(255,255,255,0.14)" strokeWidth="4" />
          <line x1="40" y1="190" x2="860" y2="190" stroke="rgba(255,255,255,0.08)" strokeWidth="3" strokeDasharray="10 12" />
          <line x1="40" y1="80" x2="860" y2="80" stroke="rgba(255,255,255,0.08)" strokeWidth="3" strokeDasharray="10 12" />
          <PathDraw
            d="M 40 290 C 190 270, 270 130, 440 165 C 580 195, 680 65, 855 45"
            stroke="#2DD4BF"
            strokeWidth={20}
            startFrame={0}
            durationFrames={56}
          />
        </svg>
      </div>
    </Stage>
  </KitPreviewFrame>
)

const CameraRigScene: React.FC = () => (
  <KitPreviewFrame preset="swiss_paper">
    <Stage backdropStyle="architectural_grid">
      <CameraRig
        keyframes={[
          { atFrame: 0, scale: 1.02, x: 0, y: 0 },
          { atFrame: 42, scale: 1.24, x: -95, y: -35 },
          { atFrame: 84, scale: 1.04, x: 45, y: 20 },
        ]}
      >
        <div className="flex h-full items-center justify-center gap-10">
          <GlassCard variant="hairline" className="w-[620px] p-14">
            <div className="flex items-center gap-4">
              <span className="inline-block size-5 rounded-full bg-[#DC2626]" />
              <span className="text-5xl font-bold tracking-tight">CameraRig</span>
            </div>
            <div className="mt-4 text-3xl opacity-70">2D pan &amp; focal zoom</div>
          </GlassCard>
          <GlassCard variant="hairline" className="w-[620px] p-14">
            <div className="text-5xl font-bold tracking-tight">Frame-Exact</div>
            <div className="mt-4 text-3xl opacity-70">1080p MP4 parity</div>
          </GlassCard>
        </div>
      </CameraRig>
    </Stage>
  </KitPreviewFrame>
)

const CursorSpotlightScene: React.FC = () => (
  <KitPreviewFrame preset="kinetic_anime">
    <Stage backdropStyle="ambient_mesh">
      <div className="flex h-full items-center justify-center">
        <GlassCard variant="glass" className="border-2 border-[#FF4D8D]/60 px-24 py-14">
          <div className="text-6xl font-extrabold tracking-tight text-white">
            Export 1080p
          </div>
        </GlassCard>
      </div>
      <Spotlight x={960} y={540} radius={340} dimOpacity={0.42} />
      <Cursor
        points={[
          { atFrame: 0, x: 480, y: 760 },
          { atFrame: 32, x: 960, y: 540 },
          { atFrame: 40, x: 960, y: 540, click: true },
          { atFrame: 78, x: 960, y: 540 },
        ]}
      />
    </Stage>
  </KitPreviewFrame>
)

interface BlockPreviewItem {
  id: string
  name: string
  kind: string
  initialFrame: number
  component: React.FC
}

interface SoundTuneAxis {
  key: string
  label: string
  value: string
  percent: number
}

export function PresetsShowcase() {
  const { locale } = useLandingV2Copy()
  const isZh = locale === "zh"
  const reduceMotion = useReducedMotion()
  const [mounted, setMounted] = useState(false)

  useEffect(() => {
    setMounted(true)
  }, [])

  const blockPreviews: BlockPreviewItem[] = isZh
    ? [
        { id: "metric-roll", name: "NumberRoll", kind: "弹性数据滚字", initialFrame: 26, component: MetricRollScene },
        { id: "path-draw", name: "PathDraw", kind: "路径描边演化", initialFrame: 42, component: PathDrawScene },
        { id: "camera-rig", name: "CameraRig", kind: "二维镜头推拉", initialFrame: 24, component: CameraRigScene },
        { id: "cursor-spotlight", name: "Spotlight", kind: "光标聚焦点击", initialFrame: 34, component: CursorSpotlightScene },
      ]
    : [
        { id: "metric-roll", name: "NumberRoll", kind: "Spring metrics", initialFrame: 26, component: MetricRollScene },
        { id: "path-draw", name: "PathDraw", kind: "Stroke reveal", initialFrame: 42, component: PathDrawScene },
        { id: "camera-rig", name: "CameraRig", kind: "2D pan & zoom", initialFrame: 24, component: CameraRigScene },
        { id: "cursor-spotlight", name: "Spotlight", kind: "Cursor focus", initialFrame: 34, component: CursorSpotlightScene },
      ]

  const tuneAxes: SoundTuneAxis[] = isZh
    ? [
        { key: "pitch_st", label: "音高 Pitch", value: "+2.0 st", percent: 62 },
        { key: "tone_pct", label: "音色 Tone", value: "68%", percent: 68 },
        { key: "length_scale", label: "时长 Length", value: "1.15×", percent: 58 },
        { key: "space_pct", label: "空间 Space", value: "42%", percent: 42 },
        { key: "punch_pct", label: "冲击力 Punch", value: "78%", percent: 78 },
        { key: "variation_pct", label: "微扰 Variation", value: "15%", percent: 24 },
        { key: "volume_db", label: "音量 Volume", value: "-3.0 dB", percent: 72 },
      ]
    : [
        { key: "pitch_st", label: "Pitch", value: "+2.0 st", percent: 62 },
        { key: "tone_pct", label: "Tone", value: "68%", percent: 68 },
        { key: "length_scale", label: "Length", value: "1.15×", percent: 58 },
        { key: "space_pct", label: "Space", value: "42%", percent: 42 },
        { key: "punch_pct", label: "Punch", value: "78%", percent: 78 },
        { key: "variation_pct", label: "Variation", value: "15%", percent: 24 },
        { key: "volume_db", label: "Volume", value: "-3.0 dB", percent: 72 },
      ]

  const copy = isZh
    ? {
        eyebrow: "模板与影棚预设",
        titleLine1: "不止会剪辑，",
        titleLine2: "自带整套影棚预设库。",
        subtitle:
          "成片模板、可控动态图形块、精选字体与文字样式、7 维可调物理合成音效引擎——全部开箱即用，在对话里一句话调用。",
        templates: {
          badge: "成片模板",
          title: "看中节奏，一键套用结构",
          desc: "涵盖产品发布、口播包装、动态文字与知识讲解，替换自己的素材和文案即可复刻节奏。",
          tags: ["产品发布", "口播包装", "文字节奏", "知识讲解"],
        },
        blocks: {
          badge: "动态图形块",
          title: "18 个参数化专业视觉组件",
          desc: "弹性数据滚字、路径描边、二维运镜与光标聚焦均为帧驱动原生组件，每一项文案、配色、时长与动效都可随时续改。",
        },
        typography: {
          badge: "字体与文字样式",
          title: "Top 10 独立字体与电影感排印",
          desc: "内置 10 款精选字体与 10 套字幕/标题预设，从双语电影字幕到高对比大字卡点，自动对齐人声。",
          specimenTitle: "光影随节奏入场",
          specimenSub: "Bilingual Cinema · 词级时间戳对齐",
          fonts: ["Cormorant", "Inter", "Noto Serif SC", "Space Grotesk"],
        },
        sound: {
          badge: "声音与配乐",
          engineTitle: "Sound Engine v3 · 7 维 DSP 调音",
          engineMeta: "80 配方 · 24 分类 · 48kHz WAV",
          peakNote: "实测峰值自动对齐画面切点",
          title: "物理合成音效 + 7 维 Tune 精调与混音",
          desc: "覆盖影视与交互 24 类共 80 个确定性音效配方，支持音高、音色、时长、空间、冲击力、微扰与音量 7 维参数实时 Tune，48 kHz 立体声零积分合成并自动卡准切点。",
        },
      }
    : {
        eyebrow: "Templates & Studio Presets",
        titleLine1: "More than a cut.",
        titleLine2: "A built-in studio library.",
        subtitle:
          "Remixable templates, parameterized motion blocks, curated typography, and a 7-axis DSP sound engine — ready in one line of chat.",
        templates: {
          badge: "Templates",
          title: "Keep the pacing. Swap in your story.",
          desc: "Start from proven rhythms for product launches, talking-head cuts, kinetic type, and explainers — no blank canvas.",
          tags: ["Product Launch", "Talking-head", "Kinetic Type", "Explainer"],
        },
        blocks: {
          badge: "Motion Blocks",
          title: "18 parameterized visual building blocks",
          desc: "Spring counters, path reveals, 2D camera rigs, and cursor spotlights stay frame-driven and editable — revise copy, timing, or palette anytime.",
        },
        typography: {
          badge: "Typography & Captions",
          title: "Top 10 fonts & cinema caption styles",
          desc: "Ten independent typefaces paired with ten ready-to-use title and caption styles, synced to word-level audio timestamps.",
          specimenTitle: "Type timed to the beat.",
          specimenSub: "Bilingual Cinema · Word-level sync",
          fonts: ["Cormorant", "Inter", "Noto Serif", "Space Grotesk"],
        },
        sound: {
          badge: "Sound Lab & Music",
          engineTitle: "Sound Engine v3 · 7-Axis DSP Tune",
          engineMeta: "80 recipes · 24 categories · 48kHz WAV",
          peakNote: "Peak-aligned automatically to every scene cut",
          title: "Deterministic DSP synthesis + 7-axis Tune",
          desc: "80 procedural recipes across 24 cinematic & UI categories with live 7-axis tuning — Pitch, Tone, Length, Space, Punch, Variation, and Volume — synthesized at 48 kHz stereo and peak-locked to your cuts.",
        },
      }

  return (
    <section
      id="presets"
      aria-labelledby="lv2-presets-title"
      className="scroll-mt-24 px-3 py-8 sm:px-6 sm:py-12"
    >
      <div className="mx-auto max-w-[1260px] rounded-[28px] bg-[#f1f0ed] py-16 text-[#11110c] dark:bg-card dark:text-foreground sm:py-24">
        <div className={LANDING_CONTAINER}>
          {/* Editorial Serif Heading */}
          <div className="mx-auto max-w-2xl text-center">
            <p className="text-xs font-medium tracking-[0.12em] uppercase text-meta-foreground">
              {copy.eyebrow}
            </p>
            <h2
              id="lv2-presets-title"
              className="mt-3 font-hero text-[clamp(2.1rem,4.5vw,3.75rem)] leading-[1.1] font-normal tracking-tight text-balance"
            >
              {copy.titleLine1}
              <br />
              {copy.titleLine2}
            </h2>
            <p className="mx-auto mt-4 max-w-xl text-sm leading-relaxed text-muted-foreground sm:text-base">
              {copy.subtitle}
            </p>
          </div>

          {/* 2x2 Real Presets & Templates Bento Grid */}
          <div className="mt-12 grid gap-5 md:grid-cols-2">
            {/* Card 1: Templates */}
            <article className="group flex flex-col justify-between overflow-hidden rounded-2xl border border-subtle bg-background p-6 transition-colors hover:border-strong">
              <div>
                <div className="flex items-center">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-subtle bg-card px-3 py-1 text-xs font-medium text-muted-foreground">
                    <LayoutGrid className="size-3.5" />
                    <span>{copy.templates.badge}</span>
                  </span>
                </div>

                {/* Real Template Poster Strip */}
                <div className="mt-5 grid grid-cols-3 gap-2.5">
                  <div className="relative col-span-2 overflow-hidden rounded-xl border border-subtle bg-muted aspect-[16/10]">
                    <img
                      src="/gallery/showcase/product-promo.webp"
                      alt=""
                      loading="lazy"
                      className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
                    />
                  </div>
                  <div className="relative overflow-hidden rounded-xl border border-subtle bg-muted aspect-[3/4]">
                    <img
                      src="/gallery/showcase/talking-head.webp"
                      alt=""
                      loading="lazy"
                      className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
                    />
                  </div>
                </div>
              </div>

              <div className="mt-5">
                <h3 className="text-lg font-medium tracking-tight text-foreground">
                  {copy.templates.title}
                </h3>
                <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
                  {copy.templates.desc}
                </p>
                <div className="mt-4 flex flex-wrap gap-1.5">
                  {copy.templates.tags.map((tag) => (
                    <span
                      key={tag}
                      className="rounded-full border border-subtle bg-card px-2.5 py-0.5 text-[11px] text-muted-foreground"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              </div>
            </article>

            {/* Card 2: Live Frame-Deterministic Motion Blocks (real Remotion Player) */}
            <article className="flex flex-col justify-between overflow-hidden rounded-2xl border border-subtle bg-background p-6 transition-colors hover:border-strong">
              <div>
                <div className="flex items-center">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-subtle bg-card px-3 py-1 text-xs font-medium text-muted-foreground">
                    <Layers className="size-3.5" />
                    <span>{copy.blocks.badge}</span>
                  </span>
                </div>

                {/* Live Looping Remotion MotionKit Preview Grid */}
                <div className="mt-5 grid grid-cols-2 gap-2.5">
                  {blockPreviews.map((block) => (
                    <div
                      key={block.id}
                      className="group/tile relative overflow-hidden rounded-xl border border-subtle bg-card aspect-video"
                    >
                      {mounted ? (
                        <Player
                          component={block.component}
                          durationInFrames={90}
                          fps={30}
                          initialFrame={block.initialFrame}
                          compositionWidth={1920}
                          compositionHeight={1080}
                          autoPlay={!reduceMotion}
                          loop
                          controls={false}
                          clickToPlay={false}
                          acknowledgeRemotionLicense
                          style={{ width: "100%", height: "100%" }}
                        />
                      ) : (
                        <div className="h-full w-full bg-muted" />
                      )}
                      <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 bg-gradient-to-t from-black/75 via-black/35 to-transparent px-2.5 pt-5 pb-1.5 opacity-0 transition-opacity duration-200 group-hover/tile:opacity-100">
                        <span className="truncate text-[11px] font-medium text-white">
                          {block.name}
                        </span>
                        <span className="shrink-0 text-[10px] text-white/80">
                          {block.kind}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="mt-5">
                <h3 className="text-lg font-medium tracking-tight text-foreground">
                  {copy.blocks.title}
                </h3>
                <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
                  {copy.blocks.desc}
                </p>
              </div>
            </article>

            {/* Card 3: Typography & Captions */}
            <article className="flex flex-col justify-between overflow-hidden rounded-2xl border border-subtle bg-background p-6 transition-colors hover:border-strong">
              <div>
                <div className="flex items-center">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-subtle bg-card px-3 py-1 text-xs font-medium text-muted-foreground">
                    <Type className="size-3.5" />
                    <span>{copy.typography.badge}</span>
                  </span>
                </div>

                {/* Live Type Specimen Stage */}
                <div className="mt-5 rounded-xl border border-subtle bg-[#141416] px-5 py-6 text-white">
                  <p className="font-hero text-2xl tracking-tight text-white sm:text-3xl">
                    {copy.typography.specimenTitle}
                  </p>
                  <p className="mt-2 font-mono text-[11px] text-white/55">
                    {copy.typography.specimenSub}
                  </p>
                  <div className="mt-4 flex flex-wrap gap-1.5">
                    {copy.typography.fonts.map((font) => (
                      <span
                        key={font}
                        className="rounded-full border border-white/15 bg-white/[0.06] px-2.5 py-0.5 text-[11px] text-white/80"
                      >
                        {font}
                      </span>
                    ))}
                  </div>
                </div>
              </div>

              <div className="mt-5">
                <h3 className="text-lg font-medium tracking-tight text-foreground">
                  {copy.typography.title}
                </h3>
                <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
                  {copy.typography.desc}
                </p>
              </div>
            </article>

            {/* Card 4: Sound Lab & 7-Axis DSP Tune */}
            <article className="flex flex-col justify-between overflow-hidden rounded-2xl border border-subtle bg-background p-6 transition-colors hover:border-strong">
              <div>
                <div className="flex items-center">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-subtle bg-card px-3 py-1 text-xs font-medium text-muted-foreground">
                    <AudioLines className="size-3.5" />
                    <span>{copy.sound.badge}</span>
                  </span>
                </div>

                {/* 7-Axis Sound Engine v3 Tune Console */}
                <div className="mt-5 rounded-xl border border-subtle bg-card p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                      <SlidersHorizontal className="size-3.5" />
                      {copy.sound.engineTitle}
                    </span>
                    <span className="font-mono text-[10px] text-meta-foreground">
                      {copy.sound.engineMeta}
                    </span>
                  </div>

                  <div className="mt-3.5 grid grid-cols-2 gap-x-4 gap-y-2.5">
                    {tuneAxes.map((axis) => (
                      <div key={axis.key} className="space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-muted-foreground">{axis.label}</span>
                          <span className="font-mono text-[10px] tabular-nums text-foreground">
                            {axis.value}
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                          <div
                            className="h-full rounded-full bg-foreground/75"
                            style={{ width: `${axis.percent}%` }}
                          />
                        </div>
                      </div>
                    ))}
                    <div className="flex items-end">
                      <span className="inline-flex w-full items-center justify-center rounded-md border border-subtle bg-background px-2 py-1 font-mono text-[10px] text-muted-foreground">
                        {copy.sound.peakNote}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              <div className="mt-5">
                <h3 className="text-lg font-medium tracking-tight text-foreground">
                  {copy.sound.title}
                </h3>
                <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
                  {copy.sound.desc}
                </p>
              </div>
            </article>
          </div>
        </div>
      </div>
    </section>
  )
}
