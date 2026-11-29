import {
  ArrowUpRight,
  AudioLines,
  Layers,
  LayoutGrid,
  Music2,
  Type,
} from "@/components/ui/icons"
import { LANDING_GALLERY } from "../content"
import { LANDING_CONTAINER } from "../layout"
import { useLandingCreate } from "../useLandingCreate"
import { useLandingV2Copy } from "./copy"

export function PresetsShowcase() {
  const { locale } = useLandingV2Copy()
  const isZh = locale === "zh"
  const create = useLandingCreate()

  const copy = isZh
    ? {
        eyebrow: "模板与影棚预设",
        titleLine1: "不止会剪辑，",
        titleLine2: "自带整套影棚预设库。",
        subtitle:
          "成片模板、可控动态图形块、精选字体与文字样式、影棚级音效与器乐——全部开箱即用，在对话里一句话调用。",
        tryCta: "在工作台试试",
        templates: {
          badge: "成片模板",
          title: "看中节奏，一键套用同款",
          desc: "涵盖产品发布、口播包装、动态文字与知识讲解，替换自己的素材和文案即可复刻节奏。",
          tags: ["产品发布", "口播包装", "文字节奏", "知识讲解"],
        },
        blocks: {
          badge: "动态图形块",
          title: "参数化专业视觉组件",
          desc: "数据图表、流程图、设备特写与信息卡片不再是死视频，每一项文案、配色与时长都可继续微调。",
          items: [
            { name: "Stage 舞台", kind: "画面焦点" },
            { name: "DataChart", kind: "数据动效" },
            { name: "FlowDiagram", kind: "流程推演" },
            { name: "Bento Grid", kind: "特性陈列" },
          ],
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
          title: "影棚音效配方 + 纯净配乐与旁白",
          desc: "物理合成 Whoosh / Impact / Click 转场重音、多情绪器乐配乐与自然多语种旁白，自动卡准每一幕切点。",
          cues: [
            { name: "Studio Click", ms: "0.14s" },
            { name: "Air Whoosh", ms: "0.42s" },
            { name: "Low Impact", ms: "0.68s" },
          ],
          bgm: "Editorial Pulse · 纯净器乐 BGM",
        },
      }
    : {
        eyebrow: "Templates & Studio Presets",
        titleLine1: "More than a cut.",
        titleLine2: "A built-in studio library.",
        subtitle:
          "Remixable templates, parameterized motion blocks, curated typography, and studio sound recipes — ready in one line of chat.",
        tryCta: "Try in Studio",
        templates: {
          badge: "Templates",
          title: "Keep the pacing. Swap in your story.",
          desc: "Start from proven rhythms for product launches, talking-head cuts, kinetic type, and explainers — no blank canvas.",
          tags: ["Product Launch", "Talking-head", "Kinetic Type", "Explainer"],
        },
        blocks: {
          badge: "Motion Blocks",
          title: "Parameterized visual building blocks",
          desc: "Charts, flow diagrams, device frames, and bento callouts stay editable — revise copy, timing, or styling anytime.",
          items: [
            { name: "Stage", kind: "Hero framing" },
            { name: "DataChart", kind: "Live metrics" },
            { name: "FlowDiagram", kind: "Architecture" },
            { name: "Bento Grid", kind: "Highlights" },
          ],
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
          title: "Synthesized SFX, clean BGM & voices",
          desc: "Studio Whoosh, Impact, and Click cues alongside instrumental tracks and natural voices — timed to every scene cut.",
          cues: [
            { name: "Studio Click", ms: "0.14s" },
            { name: "Air Whoosh", ms: "0.42s" },
            { name: "Low Impact", ms: "0.68s" },
          ],
          bgm: "Editorial Pulse · Instrumental BGM",
        },
      }

  const waveformHeights = [22, 48, 34, 72, 90, 56, 30, 66, 84, 42, 26, 58, 76, 44, 30, 62, 48, 24]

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
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-subtle bg-card px-3 py-1 text-xs font-medium text-muted-foreground">
                    <LayoutGrid className="size-3.5" />
                    <span>{copy.templates.badge}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => create(LANDING_GALLERY[0])}
                    className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <span>{copy.tryCta}</span>
                    <ArrowUpRight className="size-3.5" />
                  </button>
                </div>

                {/* Real Template Poster Strip */}
                <div className="mt-5 grid grid-cols-3 gap-2.5">
                  <div className="relative col-span-2 overflow-hidden rounded-xl border border-subtle bg-muted aspect-[16/10]">
                    <img
                      src="/gallery/product-demo-agentveil-in-motion-420b7ffe.jpg"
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

            {/* Card 2: Motion Blocks */}
            <article className="flex flex-col justify-between overflow-hidden rounded-2xl border border-subtle bg-background p-6 transition-colors hover:border-strong">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-subtle bg-card px-3 py-1 text-xs font-medium text-muted-foreground">
                    <Layers className="size-3.5" />
                    <span>{copy.blocks.badge}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => create(LANDING_GALLERY[2])}
                    className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <span>{copy.tryCta}</span>
                    <ArrowUpRight className="size-3.5" />
                  </button>
                </div>

                {/* Motion Block Mini Matrix */}
                <div className="mt-5 grid grid-cols-2 gap-2.5">
                  {copy.blocks.items.map((block, i) => (
                    <div
                      key={block.name}
                      className="flex flex-col justify-between rounded-xl border border-subtle bg-card p-3.5"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-[10px] text-meta-foreground">
                          0{i + 1}
                        </span>
                        <span className="size-1.5 rounded-full bg-foreground/30" />
                      </div>
                      <div className="mt-4">
                        <p className="text-sm font-medium text-foreground">
                          {block.name}
                        </p>
                        <p className="mt-0.5 text-[11px] text-muted-foreground">
                          {block.kind}
                        </p>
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
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-subtle bg-card px-3 py-1 text-xs font-medium text-muted-foreground">
                    <Type className="size-3.5" />
                    <span>{copy.typography.badge}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => create(LANDING_GALLERY[2])}
                    className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <span>{copy.tryCta}</span>
                    <ArrowUpRight className="size-3.5" />
                  </button>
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

            {/* Card 4: Sound Lab & Music */}
            <article className="flex flex-col justify-between overflow-hidden rounded-2xl border border-subtle bg-background p-6 transition-colors hover:border-strong">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-subtle bg-card px-3 py-1 text-xs font-medium text-muted-foreground">
                    <AudioLines className="size-3.5" />
                    <span>{copy.sound.badge}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => create(LANDING_GALLERY[0])}
                    className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <span>{copy.tryCta}</span>
                    <ArrowUpRight className="size-3.5" />
                  </button>
                </div>

                {/* Tactile Waveform & Cue Strip */}
                <div className="mt-5 rounded-xl border border-subtle bg-card p-4">
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                      <Music2 className="size-3.5" />
                      {copy.sound.bgm}
                    </span>
                    <span className="font-mono text-[10px] text-meta-foreground">
                      48kHz · -14 LUFS
                    </span>
                  </div>
                  <div
                    aria-hidden="true"
                    className="mt-4 flex h-12 items-end gap-1"
                  >
                    {waveformHeights.map((h, idx) => (
                      <span
                        key={idx}
                        style={{ height: `${h}%` }}
                        className="flex-1 rounded-full bg-foreground/20"
                      />
                    ))}
                  </div>
                  <div className="mt-4 flex flex-wrap gap-2">
                    {copy.sound.cues.map((cue) => (
                      <span
                        key={cue.name}
                        className="inline-flex items-center gap-1.5 rounded-full border border-subtle bg-background px-2.5 py-1 text-[11px]"
                      >
                        <span className="font-medium text-foreground">
                          {cue.name}
                        </span>
                        <span className="font-mono text-[10px] text-meta-foreground">
                          {cue.ms}
                        </span>
                      </span>
                    ))}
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
