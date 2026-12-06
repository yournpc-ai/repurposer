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
import { useLandingCreate } from "../useLandingCreate"
import { useLandingV2Copy, type Locale, type WorkflowStepId } from "./copy"

const MINI_AUDIO_WAVE = [
  24, 58, 86, 40, 68, 92, 54, 30, 74, 88, 44, 62, 26, 70, 82, 38, 60, 48, 76, 32, 64, 88, 46, 28,
]

function StepVisual({ id, locale }: { id: WorkflowStepId; locale: Locale }) {
  const zh = locale === "zh"

  /**
   * STEP 01: Devin DeepWiki-style source sync pills with curved SVG connectors
   * feeding into a macro-cropped, bleed-to-bottom Director Scene Blueprint window.
   */
  if (id === "ingest") {
    return (
      <div className="lv2-stage-bg relative aspect-[4/3] w-full">
        {/* Top 3 Source Ingestion Pills */}
        <div className="relative z-10 grid grid-cols-3 gap-2.5 px-6 pt-6 sm:px-8 sm:pt-7">
          {[
            {
              icon: Globe,
              title: "legitevi.com",
              sub: zh ? "品牌色 #DC0000" : "Brand #DC0000",
              dot: "bg-red-500",
            },
            {
              icon: Film,
              title: "demo-4k.mp4",
              sub: zh ? "重拍与气口已标" : "Onsets mapped",
              dot: "bg-sky-500",
            },
            {
              icon: FileText,
              title: "brief.pdf",
              sub: zh ? "核心卖点 3 条" : "3 key points",
              dot: "bg-emerald-500",
            },
          ].map((src) => {
            const Icon = src.icon
            return (
              <div
                key={src.title}
                className="rounded-[12px] bg-[var(--lv2-card-bg)]/96 px-3 py-2.5 shadow-sm ring-1 ring-[var(--lv2-card-border)]"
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

        {/* Curved SVG connector lines converging into the Director Blueprint */}
        <svg
          viewBox="0 0 400 34"
          preserveAspectRatio="none"
          aria-hidden="true"
          className="relative z-0 mx-auto h-7 w-[82%] text-foreground/20"
        >
          <path d="M55 0 C 55 20, 200 12, 200 34" fill="none" stroke="currentColor" strokeWidth="1.25" />
          <path d="M200 0 L 200 34" fill="none" stroke="currentColor" strokeWidth="1.25" />
          <path d="M345 0 C 345 20, 200 12, 200 34" fill="none" stroke="currentColor" strokeWidth="1.25" />
        </svg>

        {/* Macro-cropped Director Blueprint Window bleeding cleanly off the bottom */}
        <div className="absolute right-6 bottom-0 left-6 top-[116px] overflow-hidden rounded-t-[14px] bg-[var(--lv2-card-bg)] shadow-[var(--lv2-window-shadow)] sm:right-8 sm:left-8 sm:top-[122px]">
          <div className="grid h-full grid-cols-[136px_minmax(0,1fr)]">
            {/* Left mini outline sidebar */}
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

            {/* Right structured breakdown */}
            <div className="col-span-2 p-4 sm:col-span-1">
              <div className="flex items-center justify-between text-[12.5px]">
                <span className="font-medium text-foreground">
                  {zh ? "导演分镜与节奏总表" : "Director Scene Blueprint"}
                </span>
                <span className="font-mono text-[10.5px] text-[var(--lv2-muted)]">16:9 · 60fps</span>
              </div>
              <div className="mt-3 space-y-2">
                {(zh
                  ? [
                      ["01 痛点开场", "0:00 – 0:07", "高对比大字 + 低频重击音效"],
                      ["02 画中画对比", "0:07 – 0:20", "左右双屏 + 主体抠像前置"],
                      ["03 官网实测", "0:20 – 0:38", "页面高亮框选 + 旁白逐句卡点"],
                      ["04 品牌宣言", "0:38 – 0:46", "缓动推镜收束 + 尾声混响"],
                    ]
                  : [
                      ["01 Opening Hook", "0:00 – 0:07", "Bold type + bass impact hit"],
                      ["02 Split Contrast", "0:07 – 0:20", "PiP split + foreground cutout"],
                      ["03 Live Proof", "0:20 – 0:38", "UI callouts + voice word sync"],
                      ["04 Brand Close", "0:38 – 0:46", "Eased zoom out + tail reverb"],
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
      </div>
    )
  }

  /**
   * STEP 02: Macro-cropped Pro Multi-Track NLE Timeline bleeding cleanly off bottom-right,
   * complete with Timecode Ruler, animated Playhead, Diamond Keyframes (◆), Cutout/PiP & Audio Waveforms.
   */
  if (id === "compose") {
    return (
      <div className="lv2-stage-bg lv2-stage-bg--cool relative aspect-[4/3] w-full">
        <div className="absolute top-6 right-0 bottom-0 left-6 overflow-hidden rounded-tl-[16px] bg-[var(--lv2-card-bg)] shadow-[var(--lv2-window-shadow)] sm:top-7 sm:left-7">
          {/* Timeline Window Top Chrome */}
          <div className="flex h-10 items-center justify-between border-b border-[var(--lv2-card-border)] px-4 text-[12px]">
            <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
              <Layers className="size-3.5 text-violet-500" />
              <span>{zh ? "复杂多轨合成引擎" : "Multi-Track Composition"}</span>
            </span>
            <div className="flex items-center gap-3 font-mono text-[10.5px] text-[var(--lv2-muted)]">
              <span>60fps</span>
              <span className="rounded bg-sky-500/12 px-1.5 py-0.5 font-medium text-sky-600 dark:text-sky-400">
                00:12.04
              </span>
            </div>
          </div>

          {/* Timecode Ruler + Tracks Body */}
          <div className="relative h-[calc(100%-40px)] px-4 pt-2.5">
            {/* Timecode Ruler */}
            <div className="grid grid-cols-[84px_1fr] items-end gap-3 border-b border-[var(--lv2-card-border)] pb-1.5 font-mono text-[9.5px] text-[var(--lv2-subtle)]">
              <span>{zh ? "轨道" : "TRACKS"}</span>
              <div className="flex justify-between pr-4">
                <span>00:00</span>
                <span>00:05</span>
                <span>00:10</span>
                <span>00:15</span>
                <span>00:20</span>
              </div>
            </div>

            {/* Animated Vertical Playhead Scrubber spanning all tracks */}
            <div
              aria-hidden="true"
              className="lv2-playhead-glide pointer-events-none absolute top-2 bottom-0 left-[47%] z-20 w-[1.5px] bg-sky-500 shadow-[0_0_8px_rgba(56,189,248,0.6)]"
            >
              <span className="absolute -top-0.5 -left-[4.5px] size-2.5 rotate-45 rounded-[2px] bg-sky-500" />
            </div>

            {/* 5 Rich Native Tracks */}
            <div className="mt-3 space-y-2.5">
              {/* V3: Subject Cutout & Mask */}
              <div className="grid grid-cols-[84px_1fr] items-center gap-3">
                <span className="truncate font-mono text-[10.5px] text-[var(--lv2-muted)]">
                  V3 · {zh ? "抠像" : "Cutout"}
                </span>
                <div className="relative h-9 rounded-lg bg-[var(--lv2-wash)]">
                  <div className="absolute inset-y-1 left-[10%] flex w-[70%] items-center justify-between rounded-md border border-violet-500/45 bg-violet-500/18 px-2.5 text-[11px] font-medium text-violet-700 dark:text-violet-300">
                    <span className="truncate">
                      {zh ? "前景人像抠像 · 羽化 12px" : "Subject cutout · 12px mask"}
                    </span>
                    <span className="hidden font-mono text-[9.5px] opacity-80 sm:inline">ONNX</span>
                  </div>
                </div>
              </div>

              {/* V2: Kinetic Title with real Diamond Keyframes (◆) */}
              <div className="grid grid-cols-[84px_1fr] items-center gap-3">
                <span className="truncate font-mono text-[10.5px] text-[var(--lv2-muted)]">
                  V2 · {zh ? "关键帧" : "Motion"}
                </span>
                <div className="relative h-9 rounded-lg bg-[var(--lv2-wash)]">
                  <div className="absolute inset-y-1 left-[4%] flex w-[62%] items-center justify-between rounded-md border border-sky-500/45 bg-sky-500/18 px-2.5 text-[11px] font-medium text-sky-700 dark:text-sky-300">
                    <span className="truncate">
                      {zh ? "动态标题推拉 · ease-out" : "Kinetic title · ease-out-expo"}
                    </span>
                    <span className="flex items-center gap-3 pr-1">
                      <span className="size-2 rotate-45 bg-sky-500" />
                      <span className="size-2 rotate-45 bg-sky-500" />
                      <span className="size-2 rotate-45 bg-sky-500" />
                    </span>
                  </div>
                </div>
              </div>

              {/* V1: Picture-in-Picture with real visual filmstrip thumb */}
              <div className="grid grid-cols-[84px_1fr] items-center gap-3">
                <span className="truncate font-mono text-[10.5px] text-[var(--lv2-muted)]">
                  V1 · {zh ? "画中画" : "PiP"}
                </span>
                <div className="relative h-10 rounded-lg bg-[var(--lv2-wash)]">
                  <div className="absolute inset-y-1 left-[22%] flex w-[76%] items-center gap-2 overflow-hidden rounded-md border border-amber-500/45 bg-amber-500/15 px-1.5 text-[11px] font-medium text-amber-800 dark:text-amber-300">
                    <img
                      src="/gallery/showcase/product-promo.webp"
                      alt=""
                      className="h-6 w-10 shrink-0 rounded-[4px] object-cover"
                    />
                    <span className="truncate">
                      {zh ? "官网实拍分屏 · 缩放 38%" : "Website capture PiP · 38% scale"}
                    </span>
                  </div>
                </div>
              </div>

              {/* A1: Voice track with centered DAW waveform bars */}
              <div className="grid grid-cols-[84px_1fr] items-center gap-3">
                <span className="truncate font-mono text-[10.5px] text-[var(--lv2-muted)]">
                  A1 · {zh ? "人声" : "Voice"}
                </span>
                <div className="relative h-9 rounded-lg bg-[var(--lv2-wash)]">
                  <div className="absolute inset-y-1 right-[4%] left-[0%] flex items-center justify-between gap-[3px] overflow-hidden rounded-md border border-emerald-500/40 bg-emerald-500/14 px-2.5 py-1">
                    {MINI_AUDIO_WAVE.map((h, i) => (
                      <span
                        key={i}
                        className="w-[2.5px] rounded-full bg-emerald-600/80 dark:bg-emerald-400/80"
                        style={{ height: `${Math.max(22, h)}%` }}
                      />
                    ))}
                  </div>
                </div>
              </div>

              {/* A2: Music + SFX with auto-duck indicator */}
              <div className="grid grid-cols-[84px_1fr] items-center gap-3">
                <span className="truncate font-mono text-[10.5px] text-[var(--lv2-muted)]">
                  A2 · {zh ? "配乐" : "Music"}
                </span>
                <div className="relative h-8 rounded-lg bg-[var(--lv2-wash)]">
                  <div className="absolute inset-y-1 right-0 left-[0%] flex items-center justify-between rounded-md border border-indigo-500/35 bg-indigo-500/14 px-2.5 text-[10.5px] text-indigo-700 dark:text-indigo-300">
                    <span className="truncate">
                      {zh ? "配乐自动避让 + 重拍转场音效" : "Auto-ducked score + downbeat SFX"}
                    </span>
                    <span className="font-mono text-[9.5px] opacity-80">-16 LUFS</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    )
  }

  /**
   * STEP 03: Oversized Studio Frame Selection + Solid Overlapping Revision Card (zero bleed-through)
   */
  if (id === "refine") {
    return (
      <div className="lv2-stage-bg lv2-stage-bg--mist relative aspect-[4/3] w-full">
        {/* Back layer: Studio frame with precision region callout */}
        <div className="absolute top-6 right-[14%] left-6 overflow-hidden rounded-[14px] bg-[#0e1015] p-2.5 shadow-[var(--lv2-window-shadow)] ring-1 ring-white/12 sm:top-7 sm:left-7">
          <div className="relative aspect-video overflow-hidden rounded-[9px]">
            <img
              src="/gallery/showcase/product-promo.webp"
              alt=""
              className="h-full w-full object-cover opacity-88"
            />
            <div className="absolute right-[10%] bottom-[14%] left-[12%] h-[36%] rounded-md border-2 border-sky-400 bg-sky-400/18">
              <span className="absolute -top-5 left-0 inline-flex items-center gap-1 rounded bg-sky-500 px-1.5 py-0.5 font-mono text-[9.5px] text-white shadow-sm">
                <Scan className="size-2.5" />
                <span>0:12 · {zh ? "字幕对比度" : "Caption zone"}</span>
              </span>
              <span className="absolute -top-1 -right-1 size-2 rounded-xs bg-white ring-1 ring-sky-500" />
              <span className="absolute -bottom-1 -left-1 size-2 rounded-xs bg-white ring-1 ring-sky-500" />
            </div>
          </div>
        </div>

        {/* Front overlapping opaque Revision Thread Card (bleeding cleanly to bottom-right) */}
        <div className="absolute right-5 bottom-5 z-10 w-[76%] max-w-[390px] rounded-[14px] bg-[var(--lv2-card-bg)] p-4 shadow-[var(--lv2-float-shadow)] sm:right-6 sm:bottom-6">
          <div className="ml-auto max-w-[92%] rounded-xl rounded-tr-xs bg-muted px-3 py-2 text-[11.5px] leading-[1.45] text-foreground">
            {zh
              ? "白底页面字幕加深色胶囊托底，0:05 推镜放慢到 0.6s。"
              : "Add dark pill captions over light frames and ease the 0:05 zoom to 0.6s."}
          </div>
          <div className="mt-3 flex items-start gap-2.5">
            <LogoMark className="mt-0.5 size-5 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="text-[12px] leading-[1.5] text-foreground">
                {zh
                  ? "已只精修第 2 幕字幕托底与关键帧曲线，其余镜头节奏保持不变。"
                  : "Patched scene 2 caption backing and easing curve only; the rest of the edit stays intact."}
              </p>
              <div className="mt-2.5 flex items-center gap-2 font-mono text-[10.5px]">
                <span className="rounded-md border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 font-medium text-emerald-700 dark:text-emerald-300">
                  ✓ {zh ? "v2 已保存" : "v2 saved"}
                </span>
                <span className="rounded-md border border-[var(--lv2-card-border)] px-2 py-0.5 text-[var(--lv2-muted)]">
                  {zh ? "v1 随时回放" : "v1 pinned"}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    )
  }

  /**
   * STEP 04: Clean 3-Frame Filmstrip QA Strip + Bleed-to-Bottom Export Delivery Sheet
   */
  return (
    <div className="lv2-stage-bg lv2-stage-bg--warm relative aspect-[4/3] w-full">
      {/* Upper layer: 3 clean sampled video frames with individual QA pass checkmarks */}
      <div className="grid grid-cols-3 gap-2.5 px-6 pt-6 sm:px-8 sm:pt-7">
        {[
          { img: "/gallery/showcase/product-promo.webp", t: "0:04" },
          {
            img: "https://repurposer.tos-ap-southeast-1.volces.com/demo/outputs/vlog-sojourn-japan-poster-603d7b8a.webp",
            t: "0:18",
          },
          {
            img: "https://repurposer.tos-ap-southeast-1.volces.com/demo/outputs/visual-craft-swiss-grid-poster-0e278bcd.webp",
            t: "0:32",
          },
        ].map((frame) => (
          <div
            key={frame.t}
            className="relative aspect-video overflow-hidden rounded-[10px] bg-black shadow-md ring-1 ring-white/15"
          >
            <img src={frame.img} alt="" className="h-full w-full object-cover" />
            <span className="absolute bottom-1.5 left-1.5 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[9.5px] text-white backdrop-blur-xs">
              {frame.t}
            </span>
            <span className="absolute top-1.5 right-1.5 grid size-4 place-items-center rounded-full bg-emerald-500 text-white shadow-xs">
              <CheckCircle2 className="size-3" />
            </span>
          </div>
        ))}
      </div>

      {/* Lower bleed-to-bottom Delivery & Export Sheet */}
      <div className="absolute right-6 bottom-0 left-6 top-[46%] rounded-t-[16px] bg-[var(--lv2-card-bg)] p-5 shadow-[var(--lv2-float-shadow)] sm:right-8 sm:left-8">
        <div className="flex items-center justify-between gap-2 border-b border-[var(--lv2-card-border)] pb-3">
          <span className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-emerald-700 dark:text-emerald-400">
            <CheckCircle2 className="size-4" />
            <span>{zh ? "抽帧与四轨响度质检通过" : "Frame & 4-track loudness QA passed"}</span>
          </span>
          <span className="font-mono text-[11px] text-[var(--lv2-muted)]">1080p · 60fps</span>
        </div>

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
            {zh ? "字幕对比" : "Contrast"} <span className="text-emerald-600 dark:text-emerald-400">✓</span>
          </div>
          <div className="rounded-lg bg-[var(--lv2-wash)] px-2.5 py-1.5">
            LUFS <span className="text-foreground">-16.0</span>
          </div>
        </div>
      </div>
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
      className="scroll-mt-20 py-14 lg:py-[68px]"
    >
      <div className="lv2-container">
        <div className="lv2-inner">
          <h2
            id="lv2-workflow-title"
            className="mb-12 font-display text-[30px] leading-[1.2] font-normal tracking-[-0.03em] md:text-[36px] lg:mb-24"
          >
            <span className="block text-[var(--lv2-muted)]">{copy.workflow.titleLead}</span>
            <span className="block text-foreground">{copy.workflow.titleMuted}</span>
          </h2>

          <div className="space-y-16 lg:space-y-[120px]">
            {copy.workflow.steps.map((step, index) => {
              const reversed = index % 2 === 1
              return (
                <div
                  key={step.id}
                  className="grid items-stretch gap-8 lg:grid-cols-2 lg:gap-8"
                >
                  {/* Text Column: bottom-aligned on desktop matching Devin Figure 4 */}
                  <div
                    className={cn(
                      "flex flex-col justify-end gap-2 lg:min-h-[400px] lg:pb-2",
                      reversed && "lg:order-2 lg:pl-8",
                    )}
                  >
                    <span className="font-display text-[24px] leading-[1.2] font-normal tracking-[-0.02em] text-[var(--lv2-subtle)] md:text-[32px]">
                      {step.numeral}
                    </span>
                    <h3 className="font-display text-[24px] leading-[1.2] font-normal tracking-[-0.02em] text-foreground md:text-[32px]">
                      {step.title}
                    </h3>
                    <p className="mt-1 max-w-[46ch] text-[16px] leading-[1.45] tracking-[-0.01em] text-[var(--lv2-muted)]">
                      {step.description}
                    </p>
                    <button
                      type="button"
                      onClick={() => create()}
                      className="mt-2 inline-flex w-fit items-center gap-1 text-[15px] font-normal text-[var(--lv2-accent)] transition-opacity hover:opacity-75"
                    >
                      <span>{step.linkLabel}</span>
                      <ChevronRight className="size-4" />
                    </button>
                  </div>

                  {/* Visual Column */}
                  <div
                    className={cn(
                      "overflow-hidden rounded-[4px]",
                      reversed && "lg:order-1",
                    )}
                  >
                    <StepVisual id={step.id} locale={locale} />
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      </div>
    </section>
  )
}
