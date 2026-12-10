import { motion } from "motion/react"
import { useEffect, useState } from "react"

import { LogoMark } from "@/components/LogoMark"
import {
  AudioLines,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Film,
  Globe,
  Mic,
  Music2,
  SlidersHorizontal,
  Sparkles,
} from "@/components/ui/icons"
import { cn } from "@/lib/utils"
import { useReducedMotion } from "../motion"
import { useLandingV2Copy, type BentoCardId, type Locale } from "./copy"
import { DepthParallaxStage, RackFocusReveal } from "./scroll-motion"

/**
 * Card 1 (Top-Left Wide): Monochrome Macro-Cropped Rookie Studio Canvas Window
 * Left: 16:9 layered cinema viewport (Cutout mask + PiP insert) + playback scrubber bar
 * Right: Docked timestamped Layer & Keyframe stack
 */
function CompositingVisual({ locale }: { locale: Locale }) {
  const zh = locale === "zh"
  const keyframeEvents = zh
    ? [
        { t: "0:00", label: "智能抠像 · 破框", active: false },
        { t: "0:04", label: "60fps 3D 代码视觉", active: false },
        { t: "0:08", label: "3D 透视贴屏跟踪", active: true },
        { t: "0:12", label: "变速曲线 0.4×", active: false },
        { t: "0:16", label: "胶片光晕调色", active: false },
      ]
    : [
        { t: "0:00", label: "Smart cutout · pop-out", active: false },
        { t: "0:04", label: "60fps 3D code visual", active: false },
        { t: "0:08", label: "3D corner-pin track", active: true },
        { t: "0:12", label: "Speed ramp 0.4×", active: false },
        { t: "0:16", label: "Film halation", active: false },
      ]

  return (
    <DepthParallaxStage variant="prism" spotlight={false}>
      {({ floatY }) => (
        <div className="absolute top-5 -right-3 bottom-6 left-5 flex overflow-hidden rounded-[14px] bg-[var(--lv2-card-bg)] shadow-[var(--lv2-window-shadow)] ring-1 ring-black/8 dark:ring-white/10 sm:top-6 sm:bottom-7 sm:left-6">
          {/* Left main viewport + monochrome scrubber chrome */}
          <div className="flex min-w-0 flex-[1.52] flex-col border-r border-[var(--lv2-card-border)]">
            <div className="relative flex-1 overflow-hidden bg-[#0c0f14]">
              <img
                src="https://repurposer.tos-ap-southeast-1.volces.com/demo/outputs/visual-craft-3d-type-sculpture-poster-5d515b94.webp"
                alt=""
                className="h-full w-full object-cover opacity-88"
              />
              <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/55 via-transparent to-black/20" />

              {/* Behind-subject kinetic typography */}
              <div className="pointer-events-none absolute inset-x-4 top-[14%] select-none">
                <p className="font-display text-[26px] leading-[0.95] font-semibold tracking-[-0.045em] text-white/92 sm:text-[32px]">
                  {zh ? "一体合成" : "UNIFIED"}
                </p>
              </div>

              {/* Crisp monochrome 3D corner-pin & matting contour reticle */}
              <div className="pointer-events-none absolute top-[14%] right-[14%] bottom-[16%] left-[44%] rounded-[16px] border border-white/80 bg-white/[0.06]">
                <span className="absolute -top-4 left-0 rounded bg-white px-1.5 py-0.5 font-mono text-[8.5px] font-medium text-[#111113]">
                  {zh ? "抠像 + 3D 跟踪" : "Matte + 3D Pin"}
                </span>
                <span className="absolute -top-[3px] -left-[3px] size-[6px] rounded-[1px] bg-white" />
                <span className="absolute -top-[3px] -right-[3px] size-[6px] rounded-[1px] bg-white" />
                <span className="absolute -bottom-[3px] -left-[3px] size-[6px] rounded-[1px] bg-white" />
                <span className="absolute -right-[3px] -bottom-[3px] size-[6px] rounded-[1px] bg-white" />
              </div>

              {/* Crisp Picture-in-Picture insert */}
              <motion.div
                style={{ y: floatY }}
                className="absolute bottom-3 left-3 w-[42%] overflow-hidden rounded-[8px] border border-white/25 bg-black shadow-2xl"
              >
                <img
                  src="https://repurposer.tos-ap-southeast-1.volces.com/demo/outputs/product-promo-stripe-demo-poster-a9296064.webp"
                  alt=""
                  className="aspect-video w-full object-cover"
                />
                <span className="absolute top-1 left-1 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[8.5px] text-white/90">
                  {zh ? "实时合成 · 60fps" : "Live · 60fps"}
                </span>
              </motion.div>
            </div>

            {/* Monochrome Studio Playback Scrubber Bar */}
            <div className="bg-[var(--lv2-card-bg)] px-3.5 py-2.5">
              <div className="relative flex h-3 items-center">
                <div className="h-[3px] w-full rounded-full bg-foreground/12">
                  <div className="h-full w-[46%] rounded-full bg-foreground/85" />
                </div>
                <span className="absolute left-[46%] size-2.5 -translate-x-1/2 rounded-full border-2 border-foreground bg-[var(--lv2-card-bg)] shadow-xs" />
              </div>
              <div className="mt-1.5 flex items-center justify-between text-[10.5px] text-[var(--lv2-muted)]">
                <div className="flex items-center gap-1.5 truncate">
                  <span className="font-medium text-foreground">
                    {zh ? "预览 = 导出 · 同核渲染" : "Preview = Export · Same Engine"}
                  </span>
                  <span className="text-[var(--lv2-subtle)]">·</span>
                  <span className="truncate font-mono text-[10px]">1080p · 60fps</span>
                </div>
                <div className="flex shrink-0 items-center gap-1 text-[var(--lv2-subtle)]">
                  <ChevronLeft className="size-3.5" />
                  <ChevronRight className="size-3.5" />
                </div>
              </div>
            </div>
          </div>

          {/* Right docked monochrome Keyframe Event Rail */}
          <div className="hidden w-[38%] shrink-0 flex-col justify-between bg-[var(--lv2-card-bg)] px-3.5 py-4 sm:flex">
            <div className="space-y-2.5">
              <div className="flex items-center justify-between text-[10px] font-medium tracking-[0.04em] text-[var(--lv2-subtle)] uppercase">
                <span>{zh ? "关键帧事件" : "Keyframes"}</span>
                <span className="font-mono">ease-out</span>
              </div>
              <div className="space-y-1.5">
                {keyframeEvents.map((ev) => (
                  <div
                    key={ev.t}
                    className={cn(
                      "flex items-center gap-2 rounded-md px-1.5 py-1 text-[11px]",
                      ev.active
                        ? "bg-[var(--lv2-wash)] text-foreground"
                        : "text-[var(--lv2-muted)]",
                    )}
                  >
                    <span className="w-7 shrink-0 font-mono text-[10px] text-[var(--lv2-subtle)]">
                      {ev.t}
                    </span>
                    <span
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        ev.active
                          ? "bg-foreground"
                          : "border border-foreground/30",
                      )}
                    />
                    <span className="truncate font-medium">{ev.label}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* Compact monochrome bezier curve */}
            <div className="rounded-lg border border-[var(--lv2-card-border)] bg-[var(--lv2-wash)]/70 p-2 text-foreground">
              <svg viewBox="0 0 120 32" className="h-7 w-full" aria-hidden="true">
                <path
                  d="M8 26 C 36 26, 44 6, 112 6"
                  fill="none"
                  stroke="currentColor"
                  strokeOpacity="0.82"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                />
                <rect x="5.5" y="23.5" width="5" height="5" transform="rotate(45 8 26)" fill="currentColor" />
                <rect x="109.5" y="3.5" width="5" height="5" transform="rotate(45 112 6)" fill="currentColor" />
              </svg>
            </div>
          </div>
        </div>
      )}
    </DepthParallaxStage>
  )
}

/**
 * Card 2 (Top-Right Wide): Monochrome 4-Track Audio Console + Overlapping Master Loudness Inspector
 * Clean black / white / gray hierarchy so the dramatic eclipse backdrop owns all the color.
 */
const VOICE_WAVE = [24, 62, 88, 74, 42, 92, 68, 30, 18, 22, 76, 94, 82, 48, 86, 60, 26, 20, 70, 52]
const SCORE_WAVE = [76, 36, 32, 34, 38, 30, 34, 70, 84, 78, 34, 30, 32, 36, 34, 38, 74, 82, 42, 46]
const SFX_WAVE = [12, 14, 92, 16, 12, 14, 12, 88, 16, 12, 14, 12, 94, 16, 12, 14, 12, 84, 14, 12]
const FOLEY_WAVE = [28, 34, 30, 38, 32, 26, 36, 40, 34, 30, 28, 36, 32, 34, 38, 30, 28, 34, 32, 26]

function AudioMixVisual({ locale }: { locale: Locale }) {
  const zh = locale === "zh"
  const channels = [
    {
      name: zh ? "人声主轨" : "Voice",
      tag: zh ? "J-Cut +0.4s" : "J-Cut +0.4s",
      icon: Mic,
      barTone: "bg-foreground/80",
      wave: VOICE_WAVE,
    },
    {
      name: zh ? "背景配乐" : "Score",
      tag: zh ? "闪避 -9 dB" : "Duck -9 dB",
      icon: Music2,
      barTone: "bg-foreground/48",
      wave: SCORE_WAVE,
      ducked: true,
    },
    {
      name: zh ? "转场音效" : "SFX",
      tag: "±6 ms",
      icon: AudioLines,
      barTone: "bg-foreground/65",
      wave: SFX_WAVE,
    },
    {
      name: zh ? "环境拟音" : "Foley",
      tag: "-26 dB",
      icon: Sparkles,
      barTone: "bg-foreground/32",
      wave: FOLEY_WAVE,
    },
  ]

  return (
    <DepthParallaxStage variant="orb" spotlight={false}>
      {({ floatY }) => (
        <>
          <div className="absolute top-5 right-9 bottom-10 left-5 flex flex-col overflow-hidden rounded-[14px] bg-[var(--lv2-card-bg)] shadow-[var(--lv2-window-shadow)] ring-1 ring-black/8 dark:ring-white/12 sm:top-6 sm:right-12 sm:bottom-11 sm:left-6">
            {/* Console Header */}
            <div className="flex items-center justify-between border-b border-[var(--lv2-card-border)] px-4 py-2.5 text-[11.5px]">
              <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                <SlidersHorizontal className="size-3.5 text-[var(--lv2-muted)]" />
                <span>{zh ? "AI 自动四声部精混" : "Auto 4-Bus Sound Mix"}</span>
              </span>
              <span className="font-mono text-[10px] text-[var(--lv2-subtle)]">48 kHz · 24-bit</span>
            </div>

            {/* 4 Full-Width Monochrome Track Lanes */}
            <div className="flex flex-1 flex-col justify-between divide-y divide-[var(--lv2-card-border)]/70 px-3.5 py-1.5">
              {channels.map((ch) => {
                const Icon = ch.icon
                return (
                  <div key={ch.name} className="grid grid-cols-[112px_1fr] items-center gap-3 py-2 sm:grid-cols-[126px_1fr]">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-foreground">
                        <Icon className="size-3.5 shrink-0 text-[var(--lv2-muted)]" />
                        <span className="truncate">{ch.name}</span>
                      </div>
                      <div className="mt-0.5 pl-5 font-mono text-[9.5px] text-[var(--lv2-subtle)]">
                        <span className="truncate">{ch.tag}</span>
                      </div>
                    </div>

                    <div className="relative flex h-7 items-center gap-[2.5px] overflow-hidden rounded-md bg-[var(--lv2-wash)]/85 px-2 py-1 text-foreground">
                      {ch.wave.map((h, i) => (
                        <span
                          key={i}
                          className={cn("lv2-wave-bar flex-1 rounded-full", ch.barTone)}
                          style={{
                            height: `${Math.max(18, h)}%`,
                            animationDelay: `${(i % 6) * 0.22}s`,
                          }}
                        />
                      ))}
                      {ch.ducked && (
                        <svg
                          viewBox="0 0 120 28"
                          preserveAspectRatio="none"
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-0 h-full w-full"
                        >
                          <path
                            d="M 0 6 L 14 19 L 44 19 L 54 6 L 66 6 L 76 19 L 102 19 L 112 7 L 120 7"
                            fill="none"
                            stroke="currentColor"
                            strokeOpacity="0.55"
                            strokeWidth="1.2"
                            strokeDasharray="3 2"
                          />
                        </svg>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>

          {/* Monochrome Floating Master Loudness Inspector */}
          <motion.div
            style={{ y: floatY }}
            className="absolute right-4 bottom-4 z-10 w-[56%] max-w-[266px] rounded-[13px] bg-[var(--lv2-card-bg)] px-4 py-3.5 shadow-[var(--lv2-float-shadow)] ring-1 ring-black/10 dark:ring-white/14 sm:right-5 sm:bottom-5"
          >
            <div className="flex items-center justify-between gap-2 text-[11.5px]">
              <span className="font-medium text-foreground">
                {zh ? "母带广播响度锁" : "Master Broadcast Lock"}
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--lv2-wash)] px-2 py-0.5 font-mono text-[10px] font-medium text-foreground ring-1 ring-[var(--lv2-card-border)]">
                <span className="size-1.5 rounded-full bg-emerald-500" />
                <span>-16.0 LUFS</span>
              </span>
            </div>

            <div className="relative mt-2.5 flex h-4 items-center">
              <div className="h-[5px] w-full rounded-full bg-foreground/12">
                <div className="h-full w-[68%] rounded-full bg-foreground/82" />
              </div>
              <span className="absolute left-[68%] size-3 -translate-x-1/2 rounded-full border-2 border-foreground bg-[var(--lv2-card-bg)] shadow-sm" />
            </div>

            <div className="mt-2 flex items-center justify-between font-mono text-[9.5px] text-[var(--lv2-subtle)]">
              <span>{zh ? "人声闪避已启用" : "Auto-ducking on"}</span>
              <span className="text-foreground/80">-1.0 dBTP</span>
            </div>
          </motion.div>
        </>
      )}
    </DepthParallaxStage>
  )
}

/**
 * Card 3 (Bottom-Left): Monochrome Split-Pane Pre-Delivery Frame QA Queue
 */
function QaReviewVisual({ locale }: { locale: Locale }) {
  const zh = locale === "zh"
  const rows = zh
    ? [
        { t: "拍板", title: "分幕编排已确认", meta: "6 幕 · 拍板开工", active: false },
        { t: "0:00", title: "网页录屏体检", meta: "0 破图 · 通过", active: false },
        { t: "0:06", title: "抠像边缘与遮挡", meta: "无穿帮 · 通过", active: true },
        { t: "0:18", title: "竖屏安全区与字幕", meta: "7.4:1 · 通过", active: false },
        { t: "0:28", title: "四轨广播响度", meta: "-16.0 LUFS", active: false },
      ]
    : [
        { t: "Plan", title: "Storyboard approved", meta: "6 scenes · locked", active: false },
        { t: "0:00", title: "Web capture check", meta: "0 broken · pass", active: false },
        { t: "0:06", title: "Matte & occlusion", meta: "Clean · pass", active: true },
        { t: "0:18", title: "Safe zone & contrast", meta: "7.4:1 · pass", active: false },
        { t: "0:28", title: "4-bus loudness", meta: "-16.0 LUFS", active: false },
      ]

  return (
    <DepthParallaxStage variant="hex" spotlight={false}>
      {() => (
        <div className="absolute top-6 -right-4 -bottom-3 left-5 flex overflow-hidden rounded-tl-[14px] bg-[var(--lv2-card-bg)] shadow-[var(--lv2-window-shadow)] ring-1 ring-black/8 dark:ring-white/10">
          {/* Left QA Session List Pane */}
          <div className="flex w-[64%] shrink-0 flex-col border-r border-[var(--lv2-card-border)] p-3">
            <div className="flex items-center justify-between pb-2.5 text-[11px]">
              <span className="font-medium text-foreground">
                {zh ? "拍板与成片质检" : "Plan & Frame QA"}
              </span>
              <span className="font-mono text-[10px] text-emerald-600 dark:text-emerald-400">
                5/5 ✓
              </span>
            </div>

            <div className="space-y-1">
              {rows.map((row) => (
                <div
                  key={row.t}
                  className={cn(
                    "rounded-lg px-2 py-1.5",
                    row.active
                      ? "bg-[var(--lv2-wash)] ring-1 ring-[var(--lv2-card-border)]"
                      : "",
                  )}
                >
                  <div className="flex items-center gap-1.5 text-[11px]">
                    <span
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        row.active ? "bg-foreground" : "bg-emerald-500/75",
                      )}
                    />
                    <span className="truncate font-medium text-foreground">{row.title}</span>
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5 pl-3 font-mono text-[9.5px] text-[var(--lv2-subtle)]">
                    <span>{row.t}</span>
                    <span>·</span>
                    <span className="truncate">{row.meta}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Right Frame Inspector Pane */}
          <div className="flex min-w-0 flex-1 flex-col gap-2.5 p-3">
            <div className="flex items-center gap-1.5 text-[10.5px] font-medium text-foreground">
              <CheckCircle2 className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span className="truncate">0:06 · Frame #360</span>
            </div>
            <div className="overflow-hidden rounded-[8px] border border-[var(--lv2-card-border)] bg-black">
              <img
                src="https://repurposer.tos-ap-southeast-1.volces.com/demo/outputs/product-promo-nothing-brand-poster-8c8028a3.webp"
                alt=""
                className="aspect-[4/3] w-full object-cover opacity-90"
              />
            </div>
            <div className="space-y-1 text-[10px] leading-[1.4] text-[var(--lv2-muted)]">
              <p className="font-medium text-foreground">
                {zh ? "逐帧审校通过" : "Frame QA verified"}
              </p>
              <p className="truncate">
                {zh ? "遮挡、对比度与安全区达标" : "Margins & contrast verified"}
              </p>
            </div>
          </div>
        </div>
      )}
    </DepthParallaxStage>
  )
}

/**
 * Card 4 (Bottom-Center): Monochrome Devin-style Macro Chat Thread for Targeted Revisions
 */
function RevisionVisual({ locale }: { locale: Locale }) {
  const zh = locale === "zh"
  return (
    <DepthParallaxStage variant="diamond" spotlight={false}>
      {() => (
        <div className="absolute top-6 -right-4 -bottom-3 left-5 flex flex-col overflow-hidden rounded-tl-[14px] bg-[var(--lv2-card-bg)] shadow-[var(--lv2-window-shadow)] ring-1 ring-black/8 dark:ring-white/10">
          {/* Channel / Cut Session Header */}
          <div className="flex items-center gap-1 border-b border-[var(--lv2-card-border)] px-4 py-2.5 text-[13px] font-medium text-foreground">
            <span># cut-v1 · 0:05</span>
            <ChevronDown className="size-3.5 text-[var(--lv2-subtle)]" />
          </div>

          {/* Thread Messages */}
          <div className="flex-1 space-y-3.5 px-4 pt-3.5">
            {/* Director / User message */}
            <div className="flex items-start gap-2.5">
              <div className="grid size-7 shrink-0 place-items-center rounded-[7px] bg-[var(--lv2-wash)] text-[10.5px] font-semibold text-foreground ring-1 ring-[var(--lv2-card-border)]">
                M
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-1.5">
                  <span className="text-[12px] font-semibold text-foreground">
                    {zh ? "林墨" : "Maya"}
                  </span>
                  <span className="font-mono text-[10px] text-[var(--lv2-subtle)]">11:55</span>
                </div>
                <p className="mt-0.5 text-[11.5px] leading-[1.48] text-foreground/85">
                  {zh ? (
                    <>
                      第 5 秒高光加一点暖胶片光晕，慢放压在鼓点上。
                      <span className="rounded bg-[var(--lv2-wash)] px-1 font-medium text-foreground">
                        @Rookie
                      </span>{" "}
                      只改这一幕
                    </>
                  ) : (
                    <>
                      At 0:05 warm up the film halation and land the speed ramp on the beat.{" "}
                      <span className="rounded bg-[var(--lv2-wash)] px-1 font-medium text-foreground">
                        @Rookie
                      </span>
                    </>
                  )}
                </p>
                <span className="mt-1.5 inline-flex items-center gap-1 rounded-full border border-[var(--lv2-card-border)] bg-[var(--lv2-wash)] px-2 py-0.5 font-mono text-[10px] text-[var(--lv2-muted)]">
                  <span>0:05</span>
                  <span className="text-foreground">1</span>
                </span>
              </div>
            </div>

            {/* Rookie Agent Reply */}
            <div className="flex items-start gap-2.5">
              <div className="grid size-7 shrink-0 place-items-center rounded-[7px] bg-foreground text-background">
                <LogoMark className="size-4" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-1.5">
                  <span className="text-[12px] font-semibold text-foreground">Rookie</span>
                  <span className="font-mono text-[10px] text-[var(--lv2-subtle)]">11:55</span>
                </div>
                <p className="mt-0.5 text-[11.5px] leading-[1.48] text-[var(--lv2-muted)]">
                  {zh
                    ? "已按幕增量重算第 2 幕光晕与变速曲线，其余镜头与音轨零重渲。"
                    : "Hot-patched scene 2 optics & speed ramp. Other scenes & audio cached."}
                </p>
                <p className="mt-1 font-mono text-[11px] font-medium text-foreground">
                  {zh ? "新版本：#cut-v2 · 2.4s 就绪" : "Build: #cut-v2 · ready in 2.4s"}
                </p>
                <div className="mt-2 flex items-center gap-1.5 font-mono text-[10px] text-[var(--lv2-subtle)]">
                  <span className="size-1.5 rounded-full bg-emerald-500" />
                  <span>{zh ? "框选定位 · v1 永久留档" : "Box-selected · v1 pinned"}</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </DepthParallaxStage>
  )
}

/**
 * Card 5 (Bottom-Right): Light + Dark Adaptive Monochrome Interactive `@ Studio` Node Bus
 * Adapts cleanly to both themes, eliminates label truncation, and keeps strict B/W/Gray UI discipline.
 */
function MentionsCloudVisual({ locale }: { locale: Locale }) {
  const zh = locale === "zh"
  const reduce = useReducedMotion()
  const [activeNode, setActiveNode] = useState(0)
  const [hoverLocked, setHoverLocked] = useState(false)

  useEffect(() => {
    if (reduce || hoverLocked) return
    const timer = window.setInterval(() => {
      setActiveNode((v) => (v + 1) % 3)
    }, 2600)
    return () => window.clearInterval(timer)
  }, [reduce, hoverLocked])

  const nodes = [
    {
      id: "mcp",
      icon: Globe,
      label: zh ? "Remote MCP" : "Remote MCP",
      path: "M 152 110 H 170 Q 182 110 182 98 V 50 Q 182 38 194 38 H 214",
      endY: 38,
    },
    {
      id: "template",
      icon: Film,
      label: zh ? "换料模板" : "Templates",
      path: "M 152 110 H 214",
      endY: 110,
    },
    {
      id: "library",
      icon: Mic,
      label: zh ? "@ 素材库" : "@ Library",
      path: "M 152 110 H 170 Q 182 110 182 122 V 170 Q 182 182 194 182 H 214",
      endY: 182,
    },
  ]

  const active = nodes[activeNode]

  return (
    <DepthParallaxStage variant="arch" spotlight={false}>
      {() => (
        <div
          onPointerLeave={() => setHoverLocked(false)}
          className="absolute inset-3.5 flex items-center justify-center overflow-hidden rounded-[12px] bg-[var(--lv2-card-bg)] px-3.5 py-4 text-foreground shadow-[var(--lv2-window-shadow)] ring-1 ring-[var(--lv2-card-border)]"
        >
          {/* Subtle architectural blueprint grid adapting automatically to Light & Dark */}
          <div aria-hidden="true" className="lv2-blueprint-grid pointer-events-none absolute inset-0 opacity-75" />

          <div className="relative z-10 flex w-full max-w-[320px] items-center justify-between gap-1">
            <svg
              viewBox="0 0 320 220"
              fill="none"
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 h-full w-full text-foreground"
            >
              {/* Left trunk wire: Rookie tile -> @ Studio pill */}
              <path d="M 56 110 H 90" stroke="currentColor" strokeOpacity="0.65" strokeWidth="1.5" />

              {/* All 3 quiet base wires */}
              {nodes.map((node) => (
                <path
                  key={node.id}
                  d={node.path}
                  stroke="currentColor"
                  strokeOpacity="0.16"
                  strokeWidth="1.25"
                  strokeLinecap="round"
                />
              ))}

              {/* Active monochrome illuminated wire + pinpoint terminal dot */}
              <path
                d={active.path}
                stroke="currentColor"
                strokeOpacity="0.92"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
              <circle
                cx="214"
                cy={active.endY}
                r="2.8"
                fill="currentColor"
              />
            </svg>

            {/* LEFT: Rookie App Tile */}
            <div className="relative grid size-[52px] shrink-0 place-items-center overflow-hidden rounded-[13px] border border-[var(--lv2-card-border)] bg-foreground text-background shadow-sm">
              <LogoMark className="relative z-10 size-6" />
            </div>

            {/* CENTER: @ Studio Pill */}
            <div className="relative z-10 shrink-0 rounded-full border border-[var(--lv2-card-border)] bg-[var(--lv2-card-bg)] px-2.5 py-1 font-mono text-[10px] font-medium tracking-wide text-foreground shadow-xs">
              @ Studio
            </div>

            {/* RIGHT: 3 Interactive Source Tiles (wider so text never clips with "...") */}
            <div className="relative z-10 flex flex-col gap-2.5">
              {nodes.map((node, idx) => {
                const Icon = node.icon
                const isActive = activeNode === idx
                return (
                  <button
                    key={node.id}
                    type="button"
                    onPointerEnter={() => {
                      setHoverLocked(true)
                      setActiveNode(idx)
                    }}
                    onFocus={() => {
                      setHoverLocked(true)
                      setActiveNode(idx)
                    }}
                    className={cn(
                      "flex h-[42px] w-[104px] items-center gap-2 rounded-[10px] border px-2.5 text-left transition-all duration-200",
                      isActive
                        ? "border-foreground/45 bg-[var(--lv2-wash)] text-foreground shadow-xs"
                        : "border-[var(--lv2-card-border)] bg-[var(--lv2-card-bg)] text-[var(--lv2-muted)] hover:border-foreground/25 hover:text-foreground",
                    )}
                  >
                    <Icon
                      className={cn(
                        "size-3.5 shrink-0 transition-colors",
                        isActive ? "text-foreground" : "text-[var(--lv2-subtle)]",
                      )}
                    />
                    <span className="whitespace-nowrap text-[11px] font-medium">{node.label}</span>
                  </button>
                )
              })}
            </div>
          </div>

          <div className="absolute bottom-2.5 left-3.5 flex items-center gap-1.5 font-mono text-[9.5px] text-[var(--lv2-muted)]">
            <span className="size-1.5 rounded-full bg-emerald-500" />
            <span>{zh ? "WorkBuddy / Cursor / Claude 已就绪" : "WorkBuddy / Cursor / Claude ready"}</span>
          </div>
        </div>
      )}
    </DepthParallaxStage>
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
          <RackFocusReveal>
            <h2
              id="lv2-bento-title"
              className="mb-7 max-w-[740px] font-display text-[30px] leading-[1.2] font-normal tracking-[-0.03em] text-foreground sm:mb-[30px] md:text-[36px]"
            >
              {copy.bento.title}
            </h2>
          </RackFocusReveal>

          {/* Row 1: 2 wide cards (gap-x-2 matching Devin's crisp tight gutter) */}
          <div className="grid grid-cols-1 gap-y-12 md:grid-cols-2 md:gap-x-2">
            {topCards.map((card, idx) => (
              <RackFocusReveal key={card.id} delay={idx * 0.08} className="flex flex-col">
                <article className="flex flex-col">
                  <div className="mb-6">
                    <BentoVisual id={card.id} locale={locale} />
                  </div>
                  <h3 className="mb-2 pr-4 font-display text-[20px] leading-[1.2] font-normal tracking-[-0.01em] text-foreground">
                    {card.title}
                  </h3>
                  <p className="pr-4 text-[16px] leading-[1.45] tracking-[-0.01em] text-[var(--lv2-muted)]">
                    {card.description}
                  </p>
                </article>
              </RackFocusReveal>
            ))}
          </div>

          {/* Row 2: 3 equal cards */}
          <div className="mt-12 grid grid-cols-1 gap-y-12 sm:mt-[60px] md:grid-cols-3 md:gap-x-2">
            {bottomCards.map((card, idx) => (
              <RackFocusReveal key={card.id} delay={idx * 0.07} className="flex flex-col">
                <article className="flex flex-col">
                  <div className="mb-6">
                    <BentoVisual id={card.id} locale={locale} />
                  </div>
                  <h3 className="mb-2 pr-3 font-display text-[20px] leading-[1.2] font-normal tracking-[-0.01em] text-foreground">
                    {card.title}
                  </h3>
                  <p className="pr-3 text-[16px] leading-[1.45] tracking-[-0.01em] text-[var(--lv2-muted)]">
                    {card.description}
                  </p>
                </article>
              </RackFocusReveal>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}
