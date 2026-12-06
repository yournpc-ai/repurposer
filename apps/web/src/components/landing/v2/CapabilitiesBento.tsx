import { LogoMark } from "@/components/LogoMark"
import {
  AtSign,
  AudioLines,
  CheckCircle2,
  Film,
  Layers,
  Mic,
  Music2,
  Scan,
  SlidersHorizontal,
  Sparkles,
  Type,
} from "@/components/ui/icons"
import { cn } from "@/lib/utils"
import { useLandingV2Copy, type BentoCardId, type Locale } from "./copy"

/**
 * Card 1 (Top-Left Wide): Macro-cropped Layered Canvas (Cutout + Mask + PiP)
 * overlapped by an elevated Bezier Keyframe Inspector.
 */
function CompositingVisual({ locale }: { locale: Locale }) {
  const zh = locale === "zh"
  return (
    <div className="lv2-stage-bg relative aspect-[4/3] w-full">
      {/* Main layered cinema viewport — generous macro crop anchored top-left */}
      <div className="absolute top-6 right-[12%] bottom-[12%] left-6 overflow-hidden rounded-[14px] bg-[#0e1015] shadow-[var(--lv2-window-shadow)] ring-1 ring-white/12 sm:top-7 sm:left-7">
        <img
          src="https://repurposer.tos-ap-southeast-1.volces.com/demo/outputs/vlog-sojourn-japan-poster-603d7b8a.webp"
          alt=""
          className="h-full w-full object-cover opacity-80"
        />
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-tr from-black/70 via-black/15 to-black/30" />

        {/* Layer 02: Bold kinetic headline sandwiched behind the foreground mask */}
        <div className="pointer-events-none absolute inset-x-5 top-[20%] select-none">
          <p className="font-display text-[34px] leading-[0.95] font-semibold tracking-[-0.045em] text-white/92 sm:text-[44px]">
            {zh ? "分层合成" : "DEPTH CUT"}
          </p>
        </div>

        {/* Layer 03: Dashed mask contour indicator on the subject */}
        <div className="pointer-events-none absolute top-[14%] right-[24%] bottom-[16%] left-[38%] rounded-[22px] border border-dashed border-violet-400/75 bg-violet-500/[0.06]">
          <span className="absolute -top-1 -left-1 size-2 rounded-xs bg-violet-400" />
          <span className="absolute -top-1 -right-1 size-2 rounded-xs bg-violet-400" />
          <span className="absolute -bottom-1 -left-1 size-2 rounded-xs bg-violet-400" />
          <span className="absolute -right-1 -bottom-1 size-2 rounded-xs bg-violet-400" />
        </div>

        {/* Top-left layer stack pill */}
        <div className="absolute top-3.5 left-3.5 flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-black/70 px-2.5 py-1 text-[10.5px] font-medium text-white backdrop-blur-md">
            <Layers className="size-3 text-violet-300" />
            <span>{zh ? "主体抠像 · 蒙版" : "Cutout · Mask"}</span>
          </span>
          <span className="rounded-full bg-white/15 px-2 py-1 font-mono text-[10px] text-white/90 backdrop-blur-md">
            Z-Index 3
          </span>
        </div>

        {/* Picture-in-Picture (PiP) insert window */}
        <div className="absolute bottom-3.5 left-3.5 w-[40%] overflow-hidden rounded-[9px] border border-white/25 bg-black shadow-xl">
          <img
            src="/gallery/showcase/product-promo.webp"
            alt=""
            className="aspect-video w-full object-cover"
          />
          <span className="absolute top-1.5 left-1.5 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[9px] text-white/90">
            PiP · 38%
          </span>
        </div>
      </div>

      {/* Floating Keyframe Curve Inspector Popover (bottom-right overlap, bleeding cleanly near edge) */}
      <div className="absolute right-5 bottom-5 z-10 w-[52%] max-w-[272px] rounded-[14px] bg-[var(--lv2-card-bg)] p-4 shadow-[var(--lv2-float-shadow)] sm:right-6 sm:bottom-6">
        <div className="flex items-center justify-between gap-2 text-[11.5px]">
          <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
            <SlidersHorizontal className="size-3.5 text-sky-500" />
            <span>{zh ? "关键帧曲线" : "Keyframe Curve"}</span>
          </span>
          <span className="font-mono text-[10px] text-[var(--lv2-muted)]">ease-out-expo</span>
        </div>

        <div className="mt-2.5 rounded-[9px] bg-[var(--lv2-wash)] p-2.5">
          <svg viewBox="0 0 180 60" className="h-[54px] w-full" aria-hidden="true">
            <path
              d="M12 50H168M12 10H168M12 30H168M90 10V50"
              stroke="currentColor"
              strokeOpacity="0.09"
              strokeWidth="1"
            />
            <path
              d="M14 50 C 48 50, 58 10, 166 10"
              fill="none"
              stroke="#317cff"
              strokeWidth="2.6"
              strokeLinecap="round"
            />
            <line x1="14" y1="50" x2="52" y2="50" stroke="#317cff" strokeOpacity="0.45" strokeWidth="1.2" />
            <line x1="166" y1="10" x2="60" y2="10" stroke="#317cff" strokeOpacity="0.45" strokeWidth="1.2" />
            <rect x="11" y="47" width="6" height="6" transform="rotate(45 14 50)" fill="#317cff" />
            <rect x="163" y="7" width="6" height="6" transform="rotate(45 166 10)" fill="#317cff" />
            <circle cx="72" cy="24" r="3.6" fill="#ffffff" stroke="#317cff" strokeWidth="2.2" />
          </svg>
        </div>

        <div className="mt-2.5 grid grid-cols-2 gap-1.5 font-mono text-[10px]">
          <div className="rounded-md bg-[var(--lv2-wash)] px-2 py-1 text-[var(--lv2-muted)]">
            Scale <span className="text-foreground">1.0→1.14</span>
          </div>
          <div className="rounded-md bg-[var(--lv2-wash)] px-2 py-1 text-[var(--lv2-muted)]">
            Feather <span className="text-foreground">12px</span>
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * Card 2 (Top-Right Wide): Macro-cropped 4-Track Sound Mix + Floating Master Loudness Popover
 */
const WAVE_BARS = [28, 56, 84, 42, 72, 96, 58, 38, 78, 92, 50, 66, 34, 74, 86, 46, 62, 30, 52, 36]

function AudioMixVisual({ locale }: { locale: Locale }) {
  const zh = locale === "zh"
  const buses = [
    { label: zh ? "人声" : "Voice", level: "-14 dB", pct: 86, color: "bg-sky-500", icon: Mic },
    { label: zh ? "配乐" : "Music", level: zh ? "自动避让" : "Ducked", pct: 52, color: "bg-violet-500", icon: Music2 },
    { label: zh ? "音效" : "SFX", level: zh ? "踩点同步" : "Synced", pct: 70, color: "bg-emerald-500", icon: AudioLines },
    { label: zh ? "拟音" : "Foley", level: "-26 dB", pct: 38, color: "bg-amber-500", icon: Sparkles },
  ]

  return (
    <div className="lv2-stage-bg lv2-stage-bg--cool relative aspect-[4/3] w-full">
      {/* Back window: 4-Track mixer bleeding cleanly to bottom edge */}
      <div className="absolute top-7 bottom-0 left-7 w-[58%] rounded-t-[14px] bg-[var(--lv2-card-bg)] p-4 shadow-[var(--lv2-window-shadow)]">
        <div className="flex items-center justify-between text-[11px]">
          <span className="font-medium text-[var(--lv2-subtle)]">
            {zh ? "四轨声音混音" : "4-Track Sound Mix"}
          </span>
          <span className="font-mono text-[10px] text-[var(--lv2-subtle)]">48 kHz</span>
        </div>

        <div className="mt-3 space-y-2.5">
          {buses.map((bus) => {
            const Icon = bus.icon
            return (
              <div
                key={bus.label}
                className="rounded-xl border border-[var(--lv2-card-border)] bg-[var(--lv2-wash)]/75 px-3 py-2.5"
              >
                <div className="flex items-center gap-1.5 text-[11.5px]">
                  <Icon className="size-3.5 shrink-0 opacity-75" />
                  <span className="font-medium text-foreground">{bus.label}</span>
                  <span className="truncate font-mono text-[10px] text-[var(--lv2-muted)]">
                    · {bus.level}
                  </span>
                </div>
                <div className="mt-2 h-1.5 w-[72%] overflow-hidden rounded-full bg-black/8 dark:bg-white/10">
                  <div className={cn("h-full rounded-full", bus.color)} style={{ width: `${bus.pct}%` }} />
                </div>
              </div>
            )
          })}
        </div>
      </div>

      {/* Front overlapping Master Mix popover (mirrors Devin Fusion card) */}
      <div className="absolute top-[19%] right-6 z-10 w-[52%] max-w-[280px] rounded-[14px] bg-[var(--lv2-card-bg)] p-4 shadow-[var(--lv2-float-shadow)]">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13.5px] font-medium text-foreground">
            {zh ? "母带响度平衡" : "Master Mix"}
          </span>
          <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
            -16.0 LUFS
          </span>
        </div>
        <p className="mt-1 text-[11.5px] leading-[1.45] text-[var(--lv2-muted)]">
          {zh
            ? "人声开口自动压低配乐，转场音效精准贴合切镜。"
            : "Ducks score under speech and locks transition hits to cuts."}
        </p>

        {/* Living 20-bar waveform */}
        <div className="mt-3.5 flex h-12 items-end gap-[3px] rounded-xl bg-[var(--lv2-wash)] px-3 py-2.5">
          {WAVE_BARS.map((h, i) => (
            <span
              key={i}
              className="lv2-wave-bar flex-1 rounded-full bg-foreground/70"
              style={{
                height: `${h}%`,
                animationDelay: `${(i % 7) * 0.18}s`,
              }}
            />
          ))}
        </div>

        <div className="mt-3">
          <div className="flex items-center justify-between text-[10.5px] text-[var(--lv2-muted)]">
            <span>{zh ? "动态余量" : "True Peak"}</span>
            <span className="font-mono text-foreground">-1.0 dBTP</span>
          </div>
          <div className="mt-1.5 h-1.5 w-full rounded-full bg-gradient-to-r from-emerald-500 via-sky-500 to-amber-400" />
        </div>
      </div>
    </div>
  )
}

/**
 * Card 3 (Bottom-Left): Dual-layer Frame Sampler + Bleeding QA Checklist
 */
function QaReviewVisual({ locale }: { locale: Locale }) {
  const zh = locale === "zh"
  const checks = zh
    ? [
        { t: "0:02", label: "主体抠像边缘干净无杂边" },
        { t: "0:08", label: "亮底页面字幕已加托底" },
        { t: "0:15", label: "鼓点切镜误差 ±8ms 内" },
      ]
    : [
        { t: "0:02", label: "Subject cutout edges clean" },
        { t: "0:08", label: "Bright-bg caption contrast pass" },
        { t: "0:15", label: "Downbeat cut locked ±8ms" },
      ]

  return (
    <div className="lv2-stage-bg lv2-stage-bg--warm relative aspect-[4/3] w-full">
      {/* Upper-back layer: Real sampled video frame with safe-margin overlay */}
      <div className="absolute top-5 right-5 left-5 h-[56%] overflow-hidden rounded-[12px] bg-[#0f1014] p-2 shadow-[var(--lv2-window-shadow)] ring-1 ring-white/10">
        <div className="relative h-full w-full overflow-hidden rounded-[8px]">
          <img
            src="/gallery/showcase/product-promo.webp"
            alt=""
            className="h-full w-full object-cover opacity-85"
          />
          {/* Title-safe margin dashed guide */}
          <div className="pointer-events-none absolute inset-3 rounded-sm border border-dashed border-emerald-400/65" />
          <span className="absolute top-2 left-2 rounded bg-black/70 px-1.5 py-0.5 font-mono text-[9.5px] text-emerald-300 backdrop-blur-sm">
            {zh ? "安全区校验 · 4/6 帧" : "Safe zone · 4/6 frames"}
          </span>
        </div>
      </div>

      {/* Lower-front overlapping QA Checklist bleeding to bottom edge */}
      <div className="absolute right-4 bottom-0 left-4 z-10 rounded-t-[13px] bg-[var(--lv2-card-bg)] px-3.5 pt-3 pb-3.5 shadow-[var(--lv2-float-shadow)]">
        <div className="flex items-center justify-between border-b border-[var(--lv2-card-border)] pb-2 text-[11.5px]">
          <span className="font-medium text-foreground">
            {zh ? "交付前抽帧审片" : "Pre-delivery QA"}
          </span>
          <span className="font-mono text-[10.5px] text-emerald-600 dark:text-emerald-400">
            6 / 6 {zh ? "通过" : "passed"}
          </span>
        </div>
        <div className="mt-2 space-y-1.5">
          {checks.map((item) => (
            <div key={item.label} className="flex items-center gap-2 text-[11px]">
              <span className="w-7 shrink-0 font-mono text-[10px] text-[var(--lv2-subtle)]">
                {item.t}
              </span>
              <CheckCircle2 className="size-3.5 shrink-0 text-emerald-500" />
              <span className="truncate text-foreground">{item.label}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

/**
 * Card 4 (Bottom-Center): Dual-layer Frame Selection + Bleed-to-Bottom Revision Diff
 */
function RevisionVisual({ locale }: { locale: Locale }) {
  const zh = locale === "zh"
  return (
    <div className="lv2-stage-bg lv2-stage-bg--mist relative aspect-[4/3] w-full">
      {/* Upper-back layer: Real video frame with blue region selection box */}
      <div className="absolute top-5 right-5 left-5 h-[50%] overflow-hidden rounded-[12px] bg-[#0f1014] p-2 shadow-[var(--lv2-window-shadow)] ring-1 ring-white/10">
        <div className="relative h-full w-full overflow-hidden rounded-[8px]">
          <img
            src="/gallery/showcase/text-animation.webp"
            alt=""
            className="h-full w-full object-cover opacity-90"
          />
          <div className="absolute top-[22%] right-[16%] bottom-[22%] left-[16%] rounded border-2 border-sky-400 bg-sky-400/15">
            <span className="absolute -top-4 left-0 inline-flex items-center gap-1 rounded bg-sky-500 px-1.5 py-0.5 font-mono text-[9px] text-white">
              <Scan className="size-2.5" />
              <span>0:05</span>
            </span>
          </div>
        </div>
      </div>

      {/* Lower-front overlapping Chat Revision + Version Switcher bleeding to bottom */}
      <div className="absolute right-4 bottom-0 left-4 z-10 rounded-t-[13px] bg-[var(--lv2-card-bg)] px-3.5 pt-3 pb-3.5 shadow-[var(--lv2-float-shadow)]">
        <div className="ml-auto max-w-[94%] rounded-xl rounded-tr-xs bg-muted px-2.5 py-1.5 text-[11px] leading-[1.4] text-foreground">
          {zh
            ? "第 5 秒人物前置压在标题前，推镜放慢。"
            : "Put speaker in front of title at 0:05, ease zoom slower."}
        </div>
        <div className="mt-2.5 flex items-start gap-2">
          <LogoMark className="mt-0.5 size-4 shrink-0" />
          <div className="min-w-0 flex-1 space-y-2">
            <p className="text-[11px] leading-[1.4] text-[var(--lv2-muted)]">
              {zh
                ? "已局部精修第 2 幕抠像与关键帧。"
                : "Patched scene 2 cutout & curve only."}
            </p>
            <div className="flex items-center gap-1.5 font-mono text-[10px]">
              <span className="rounded-md border border-[var(--lv2-card-border)] px-2 py-0.5 text-[var(--lv2-muted)]">
                v1 · {zh ? "已保留" : "kept"}
              </span>
              <span className="rounded-md border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 font-medium text-emerald-700 dark:text-emerald-300">
                v2 · {zh ? "当前" : "active"}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * Card 5 (Bottom-Right): Dual-layer Cloud Render Queue + Overlapping @ Mention Popover
 */
function MentionsCloudVisual({ locale }: { locale: Locale }) {
  const zh = locale === "zh"
  const mentions = [
    { icon: Film, name: zh ? "@发布会录屏.mp4" : "@launch-demo.mp4", tag: "4K" },
    { icon: Type, name: zh ? "@品牌字族 · Inter" : "@BrandFont · Inter", tag: "Type" },
    { icon: Mic, name: zh ? "@专属品牌音色" : "@BrandVoice", tag: "Voice" },
  ]

  return (
    <div className="lv2-stage-bg relative aspect-[4/3] w-full">
      {/* Upper-back layer: Parallel Cloud Render Sessions */}
      <div className="absolute top-5 right-5 left-5 rounded-[12px] bg-[var(--lv2-card-bg)]/95 p-3 shadow-[var(--lv2-window-shadow)]">
        <div className="flex items-center justify-between text-[10.5px]">
          <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
            <span className="size-1.5 rounded-full bg-sky-500" />
            <span>{zh ? "云端并行渲染" : "Cloud render queue"}</span>
          </span>
          <span className="font-mono text-[10px] text-sky-600 dark:text-sky-400">84%</span>
        </div>
        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-black/8 dark:bg-white/10">
          <div className="h-full w-[84%] rounded-full bg-sky-500" />
        </div>
        <div className="mt-2 flex items-center justify-between text-[10px] text-[var(--lv2-muted)]">
          <span>{zh ? "口播切片 · v2 已交付" : "Podcast Cut · v2 delivered"}</span>
          <span className="text-emerald-600 dark:text-emerald-400">✓</span>
        </div>
      </div>

      {/* Lower-front overlapping @ Mention Popover bleeding to bottom */}
      <div className="absolute right-4 bottom-0 left-4 z-10 rounded-t-[13px] bg-[var(--lv2-card-bg)] px-3.5 pt-3 pb-3.5 shadow-[var(--lv2-float-shadow)]">
        <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--lv2-muted)]">
          <AtSign className="size-3.5 text-[var(--lv2-accent)]" />
          <span>{zh ? "调取素材、字体与音色" : "Mention library & brand kit"}</span>
        </div>
        <div className="mt-2 space-y-1">
          {mentions.map((m, idx) => {
            const Icon = m.icon
            return (
              <div
                key={m.name}
                className={cn(
                  "flex items-center justify-between rounded-lg px-2.5 py-1.5 text-[11.5px]",
                  idx === 0
                    ? "bg-[var(--lv2-wash)] font-medium text-foreground"
                    : "text-[var(--lv2-muted)]",
                )}
              >
                <span className="inline-flex min-w-0 items-center gap-2">
                  <Icon className="size-3.5 shrink-0 opacity-75" />
                  <span className="truncate">{m.name}</span>
                </span>
                <span className="font-mono text-[10px] opacity-70">{m.tag}</span>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function BentoVisual({ id, locale }: { id: BentoCardId; locale: Locale }) {
  switch (id) {
    case "compositing":
      return <CompositingVisual locale={locale} />
    case "audio-mix":
      return <AudioMixVisual locale={locale} />
    case "qa-review":
      return <QaReviewVisual locale={locale} />
    case "revision":
      return <RevisionVisual locale={locale} />
    case "mentions-cloud":
      return <MentionsCloudVisual locale={locale} />
  }
}

export function CapabilitiesBento() {
  const { copy, locale } = useLandingV2Copy()
  const topCards = copy.bento.cards.slice(0, 2)
  const bottomCards = copy.bento.cards.slice(2, 5)

  return (
    <section
      id="capabilities"
      aria-labelledby="lv2-bento-title"
      className="scroll-mt-20 py-14 lg:pt-[68px] lg:pb-[90px]"
    >
      <div className="lv2-container">
        <div className="lv2-inner">
          <h2
            id="lv2-bento-title"
            className="mb-7 max-w-[740px] font-display text-[30px] leading-[1.2] font-normal tracking-[-0.03em] text-foreground sm:mb-[30px] md:text-[36px]"
          >
            {copy.bento.title}
          </h2>

          {/* Row 1: 2 wide cards (gap-x-2 matching Devin's crisp tight gutter) */}
          <div className="grid grid-cols-1 gap-y-12 md:grid-cols-2 md:gap-x-2">
            {topCards.map((card) => (
              <article key={card.id} className="flex flex-col">
                <div className="mb-6 overflow-hidden rounded-[4px]">
                  <BentoVisual id={card.id} locale={locale} />
                </div>
                <h3 className="mb-2 pr-4 font-display text-[20px] leading-[1.2] font-normal tracking-[-0.01em] text-foreground">
                  {card.title}
                </h3>
                <p className="pr-4 text-[16px] leading-[1.45] tracking-[-0.01em] text-[var(--lv2-muted)]">
                  {card.description}
                </p>
              </article>
            ))}
          </div>

          {/* Row 2: 3 equal cards */}
          <div className="mt-12 grid grid-cols-1 gap-y-12 sm:mt-[60px] md:grid-cols-3 md:gap-x-2">
            {bottomCards.map((card) => (
              <article key={card.id} className="flex flex-col">
                <div className="mb-6 overflow-hidden rounded-[4px]">
                  <BentoVisual id={card.id} locale={locale} />
                </div>
                <h3 className="mb-2 pr-3 font-display text-[20px] leading-[1.2] font-normal tracking-[-0.01em] text-foreground">
                  {card.title}
                </h3>
                <p className="pr-3 text-[16px] leading-[1.45] tracking-[-0.01em] text-[var(--lv2-muted)]">
                  {card.description}
                </p>
              </article>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}
