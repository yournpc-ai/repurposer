"use client"

import { ScriptFlow } from "./ScriptFlow"
import { OutputShareAction } from "./OutputShareDialog"
import { StyleFrames } from "@/components/chat/video/StyleFrames"
import type { RegisteredMarkdownDocument } from "./WorkbenchContext"
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react"
import {
  Check,
  Copy,
  Crop,
  Crosshair,
  Download,
  FileText,
  Film,
  Home,
  Mic,
  Pause,
  Search,
  Image as ImageIcon,
  MessageSquarePlus,
  Music2,
  Play,
  RefreshCw,
  Scan,
  SlidersHorizontal,
  Sparkles,
  Video as VideoIcon,
  X,
} from "@/components/ui/icons"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import { Streamdown, type Components } from "streamdown"

import { MediaRegionSelectionOverlay } from "@/components/results/MediaRegionSelectionOverlay"
import { Popover } from "@/components/ui/popover-clean"
import { formatMediaTimeMs, formatTimeRange } from "@/lib/mediaRegionSelection"
import { TextField } from "@/components/ui/text-field-clean"
import { Button } from "@/components/ui/button-clean"
import { Dialog } from "@/components/ui/dialog-clean"
import { EmptyState } from "@/components/ui/empty-state-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import { SegmentedControl } from "@/components/ui/segmented-control-clean"
import { Select } from "@/components/ui/select-clean"
import { Loading, Skeleton } from "@/components/ui/skeleton-clean"
import { Spinner } from "@/components/ui/spinner-clean"
import { VoiceOrb } from "@/components/ui/voice-orb"
import { useIsMobile } from "@/hooks/use-mobile"
import { apiFetch } from "@/lib/api"
import type { MediaRegionSelection } from "@/lib/mediaRegionSelection"
import { cn } from "@/lib/utils"
import { fetchRuntimeBundle, type HtmlRuntimePreview, type WorkbenchAsset, type WorkbenchOutput, type WorkbenchVersion } from "@/lib/workbench"
import type { FourBusLevels, FourBusLevelSample } from "@/lib/fourBusWebAudio"
import {
  useOptionalWorkbench,
  useWorkbench,
  type WorkbenchArtifact,
  type AudioLibrarySection,
} from "./WorkbenchContext"

import { LiveRuntimeIframePlayer } from "./LiveRuntimeIframePlayer"

const LazySlotPreviewContent = lazy(() =>
  import("@/components/skills/SlotPreviewDialog").then((m) => ({
    default: m.SlotPreviewContent,
  })),
)

const MusicLibraryPanel = lazy(() => import("./MusicLibraryPanel"))
const VoiceLibraryPanel = lazy(() => import("./VoiceLibraryPanel"))
const SoundLabPanel = lazy(() => import("./SoundLabPanel"))

const WIDTH_STORAGE_KEY = "repurposer-workbench-width"
const MIN_WIDTH = 360

interface RawStoryboardScene {
  scene_id?: string
  label?: string | null
  intent?: string | null
  visual_description?: string | null
  description?: string | null
  narration?: string | null
  on_screen_text?: string[] | null
  visual_highlights?: string[] | null
  transition_after?: string | null
  sfx_count?: number | null
  duration_seconds?: number
  start_seconds?: number
  end_seconds?: number
  range_seconds?: { start?: number; end?: number }
}

interface NormalizedScene {
  id: string
  title: string
  summary: string | null
  narration: string | null
  onScreenText: string[]
  visualHighlights: string[]
  transitionAfter: string | null
  sfxCount: number
  startSeconds: number
  endSeconds: number
  durationSeconds: number
}

interface StoryboardMusic {
  title?: string | null
  bpm?: number | null
  duration_seconds?: number | null
}

type SpokenWord = { text: string; start: number; end: number; clip_id: string }

interface StoryboardAudioWindows {
  voice?: [number, number][]
  music?: [number, number][]
  sfx?: [number, number][]
}

interface StoryboardResponse {
  dialogue?: Record<string, string>
  script_pictures?: Record<string, string>
  words?: SpokenWord[]
  composition_id: string
  composition_version_id: string
  version: number
  content_digest: string
  video_preview?: {
    status: "ready" | "pending_media" | "unavailable"
    video_spec?: unknown
  }
  storyboard?: {
    duration_seconds?: number
    music?: StoryboardMusic | null
    audio_windows?: StoryboardAudioWindows | null
    scenes?: RawStoryboardScene[]
  }
  music?: StoryboardMusic | null
  audio_windows?: StoryboardAudioWindows | null
  scenes?: RawStoryboardScene[]
}

function resolveOutputVideoUrl(
  output: WorkbenchOutput | undefined,
): string | null {
  if (!output?.files) return null
  for (const key of ["video", "mp4", "stream", "url", "final"]) {
    const val = output.files[key]
    if (typeof val === "string" && val.trim()) return val
  }
  const firstVideo = Object.values(output.files).find(
    (v): v is string =>
      typeof v === "string" && /\.(mp4|webm|mov)(\?|$)/i.test(v),
  )
  return firstVideo ?? null
}

function resolveOutputPosterUrl(
  output: WorkbenchOutput | undefined,
): string | null {
  if (!output?.files) return null
  for (const key of ["poster", "thumbnail", "cover", "image"]) {
    const val = output.files[key]
    if (typeof val === "string" && val.trim()) return val
  }
  return null
}

function normalizeScenes(
  raw: RawStoryboardScene[] | undefined,
  fallbackTitle: string,
  opts?: {
    reading?: StoryboardResponse | null
    compName?: string | null
    translate?: (key: string, options?: Record<string, unknown>) => string
  },
): NormalizedScene[] {
  if (!raw || raw.length === 0) return []
  const normalizedCompName = opts?.compName?.trim().toLowerCase() || ""
  let cursor = 0
  return raw.map((scene, idx) => {
    const start =
      typeof scene.range_seconds?.start === "number"
        ? scene.range_seconds.start
        : typeof scene.start_seconds === "number"
          ? scene.start_seconds
          : cursor
    const rawDuration =
      typeof scene.range_seconds?.end === "number"
        ? Math.max(0, scene.range_seconds.end - start)
        : typeof scene.end_seconds === "number"
          ? Math.max(0, scene.end_seconds - start)
          : typeof scene.duration_seconds === "number"
            ? Math.max(0, scene.duration_seconds)
            : 0
    const end =
      typeof scene.range_seconds?.end === "number"
        ? scene.range_seconds.end
        : typeof scene.end_seconds === "number"
          ? scene.end_seconds
          : start + rawDuration
    cursor = Math.max(cursor, end)

    const rawTitle = scene.label?.trim() || scene.intent?.trim() || ""
    const isRedundantCompName =
      Boolean(normalizedCompName) &&
      rawTitle.toLowerCase() === normalizedCompName
    const title =
      (!isRedundantCompName && rawTitle) || fallbackTitle
    const summary =
      scene.visual_description?.trim() ||
      scene.description?.trim() ||
      (scene.scene_id && opts?.reading?.script_pictures?.[scene.scene_id]) ||
      null
    const narration =
      (scene.scene_id && opts?.reading?.dialogue?.[scene.scene_id]) ||
      scene.narration?.trim() || null
    const onScreenText = Array.isArray(scene.on_screen_text)
      ? scene.on_screen_text.filter(
          (item): item is string => typeof item === "string" && item.trim().length > 0 && item.trim() !== narration,
        )
      : []
    const visualHighlights = Array.isArray(scene.visual_highlights)
      ? scene.visual_highlights
          .filter(
            (item): item is string => typeof item === "string" && item.trim().length > 0,
          )
          .map((item) => {
            const translated = opts?.translate
              ? opts.translate(`workbench.storyboard.highlights.${item}`, {
                  defaultValue: item,
                })
              : item
            return translated && !translated.startsWith("workbench.storyboard.highlights.")
              ? translated
              : item
          })
      : []
    const transitionRaw = scene.transition_after?.trim() || null
    const transitionTranslated =
      transitionRaw && opts?.translate
        ? opts.translate(`workbench.storyboard.transitions.${transitionRaw}`, {
            defaultValue: transitionRaw,
          })
        : transitionRaw
    const transitionAfter =
      transitionTranslated &&
      !transitionTranslated.startsWith("workbench.storyboard.transitions.")
        ? transitionTranslated
        : transitionRaw

    return {
      id: scene.scene_id ?? `range-${idx}`,
      title,
      summary,
      narration,
      onScreenText,
      visualHighlights,
      transitionAfter,
      sfxCount: typeof scene.sfx_count === "number" && scene.sfx_count > 0 ? scene.sfx_count : 0,
      startSeconds: start,
      endSeconds: end,
      durationSeconds: rawDuration > 0 ? rawDuration : Math.max(0, end - start),
    }
  })
}

function formatRegionPixelTag(region: MediaRegionSelection): string {
  const { x, y, width, height } = region.sourceRect
  return `${Math.round(width)}×${Math.round(height)} (${Math.round(x)},${Math.round(y)})`
}

function VoiceOrbViz({
  sample,
  active,
  playing,
}: {
  sample?: FourBusLevelSample
  active: boolean
  playing: boolean
}) {
  const hasReal = Boolean(sample && playing)
  const realRms = sample?.rms ?? 0
  const speaking = hasReal ? realRms > 0.04 : active && playing
  const orbLevel = hasReal ? realRms : active && playing ? 0.45 : 0

  return (
    <div className="relative flex size-[44px] shrink-0 items-center justify-center">
      <div
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute inset-0 rounded-full blur-md transition-opacity duration-200",
          speaking ? "opacity-55" : "opacity-10",
        )}
        style={{
          background:
            "radial-gradient(circle, rgba(255,255,255,0.5) 0%, rgba(224,242,254,0.34) 50%, rgba(254,249,195,0.22) 80%, transparent 100%)",
        }}
      />
      <VoiceOrb
        size={44}
        dots={150}
        state={speaking ? "speaking" : "idle"}
        level={orbLevel}
        accent="#F4F8FB"
        label={false}
        interactive={false}
      />
    </div>
  )
}

function MusicWaveViz({
  sample,
  playing,
  ducked,
  bpm,
  t,
}: {
  sample?: FourBusLevelSample
  playing: boolean
  ducked: boolean
  bpm: number
  t: number
}) {
  const uid = useId()
  const pts = 36
  const w = 112
  const mid = 17
  const hasReal = Boolean(sample && playing)
  const realRms = sample?.rms ?? 0
  const activeEnergy = hasReal ? realRms : 0
  const phase = ((t * bpm) / 60) * Math.PI * 2
  const amp = hasReal
    ? Math.max(0.8, Math.min(13.5, realRms * 15))
    : 2.0

  const buildPath = (freq: number, offset: number, scale: number) => {
    let d = ""
    for (let i = 0; i <= pts; i++) {
      const u = i / pts
      const x = u * w
      const env = Math.sin(u * Math.PI)
      const y = mid + Math.sin(u * Math.PI * freq + phase + offset) * amp * scale * env
      d += i === 0 ? `M ${x.toFixed(1)} ${y.toFixed(1)}` : ` L ${x.toFixed(1)} ${y.toFixed(1)}`
    }
    return d
  }

  const vibrant = hasReal && activeEnergy > 0.035

  return (
    <svg viewBox="0 0 112 34" className="h-[34px] w-full overflow-visible" aria-hidden="true">
      <defs>
        {/* Daylight-white full-spectrum opalescent refraction (whisper-pastel rainbow near pure sunlight white) */}
        <linearGradient id={`${uid}-prism`} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="112" y2="0">
          <stop offset="0%" stopColor="#FEF3C7" />
          <stop offset="22%" stopColor="#FCE7F3" />
          <stop offset="45%" stopColor="#FFFFFF" />
          <stop offset="72%" stopColor="#E0F2FE" />
          <stop offset="100%" stopColor="#DCFCE7" />
        </linearGradient>
      </defs>
      <line x1="0" y1="17" x2="112" y2="17" className="stroke-foreground/12" strokeWidth="1" />
      <path
        d={buildPath(4.5, 1.8, 0.52)}
        fill="none"
        stroke={`url(#${uid}-prism)`}
        strokeWidth="1.15"
        strokeLinecap="round"
        opacity={vibrant ? (ducked ? 0.25 : 0.45) : 0.14}
      />
      <path
        d={buildPath(3.2, 0.7, 0.78)}
        fill="none"
        stroke={`url(#${uid}-prism)`}
        strokeWidth="1.4"
        strokeLinecap="round"
        opacity={vibrant ? (ducked ? 0.44 : 0.72) : 0.22}
      />
      <path
        d={buildPath(2.6, 0, 1)}
        fill="none"
        stroke={`url(#${uid}-prism)`}
        strokeWidth="1.8"
        strokeLinecap="round"
        opacity={vibrant ? (ducked ? 0.68 : 0.96) : 0.3}
      />
    </svg>
  )
}

function SfxPulseViz({
  sample,
  hit,
  activeSceneHasSfx,
  playing,
}: {
  sample?: FourBusLevelSample
  hit: boolean
  activeSceneHasSfx: boolean
  playing: boolean
}) {
  const uid = useId()
  const dots = 13
  const hasReal = Boolean(sample && playing)
  const realRms = sample?.rms ?? 0
  const bins = sample?.bins ?? []
  const firing = hasReal ? realRms > 0.04 : hit && playing

  return (
    <svg viewBox="0 0 112 34" className="h-[34px] w-full overflow-visible" aria-hidden="true">
      <defs>
        <linearGradient id={`${uid}-sfx`} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="112" y2="0">
          <stop offset="0%" stopColor="#E0F2FE" />
          <stop offset="30%" stopColor="#FFFFFF" />
          <stop offset="65%" stopColor="#FEF9C3" />
          <stop offset="100%" stopColor="#DCFCE7" />
        </linearGradient>
      </defs>
      <line x1="4" y1="17" x2="108" y2="17" className="stroke-foreground/12" strokeWidth="1" />
      {Array.from({ length: dots }, (_, i) => {
        const x = 8 + i * 8
        let localLevel = 0
        if (firing && hasReal) {
          const binIdx = Math.min(bins.length - 1, Math.floor((i / dots) * Math.max(1, bins.length)))
          localLevel = Math.min(1, realRms * 0.78 + (bins[binIdx] ?? 0) * 0.65)
        } else if (firing) {
          localLevel = Math.exp(-Math.pow((i - 6) / 2.4, 2)) * 0.75
        }
        const spike = firing ? Math.max(2.2, localLevel * 13.5) : 1.5
        return (
          <line
            key={i}
            x1={x}
            y1={17 - spike}
            x2={x}
            y2={17 + spike}
            stroke={`url(#${uid}-sfx)`}
            strokeWidth={firing ? 2 : 1.3}
            strokeLinecap="round"
            opacity={firing ? 0.92 : activeSceneHasSfx ? 0.28 : 0.16}
          />
        )
      })}
    </svg>
  )
}

function PrismStatusDot({ active }: { active: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "size-1.5 shrink-0 rounded-full transition-all duration-150",
        active
          ? "bg-[conic-gradient(from_0deg,#FEF3C7,#FCE7F3,#E0F2FE,#DCFCE7,#FFFFFF,#FEF3C7)] shadow-[0_0_8px_rgba(248,250,252,0.8)]"
          : "bg-foreground/25",
      )}
    />
  )
}

function inAudioWindow(
  windows: [number, number][] | undefined,
  t: number,
  padBefore = 0.03,
  padAfter = 0.08,
): boolean {
  if (!windows || windows.length === 0) return false
  return windows.some(([start, end]) => t >= start - padBefore && t <= end + padAfter)
}

function VideoBeatTelemetry({
  scenes,
  activeScene,
  currentTime,
  durationSeconds,
  isPlaying,
  music,
  spokenWords,
  audioWindows,
  audioLevels,
  onSeek,
}: {
  scenes: NormalizedScene[]
  activeScene: NormalizedScene | null
  currentTime: number
  durationSeconds: number
  isPlaying: boolean
  music: StoryboardMusic | null
  spokenWords: SpokenWord[]
  audioWindows?: StoryboardAudioWindows | null
  audioLevels?: FourBusLevels | null
  onSeek: (seconds: number) => void
}) {
  const { t } = useTranslation()

  const playheadPercent =
    durationSeconds > 0
      ? Math.max(0, Math.min(100, (currentTime / durationSeconds) * 100))
      : 0

  const hasExactVoiceWindows = Array.isArray(audioWindows?.voice)
  const hasExactMusicWindows = Array.isArray(audioWindows?.music)
  const hasExactSfxWindows = Array.isArray(audioWindows?.sfx)

  const hasVoiceBus =
    (audioWindows?.voice?.length ?? 0) > 0 ||
    spokenWords.length > 0 ||
    scenes.some((s) => Boolean(s.narration))
  const hasMusicBus =
    (audioWindows?.music?.length ?? 0) > 0 ||
    Boolean(music && (music.title || music.bpm || music.duration_seconds))
  const hasSfxBus =
    (audioWindows?.sfx?.length ?? 0) > 0 ||
    scenes.some((s) => s.sfxCount > 0)

  // Prefer word timings, then exact timeline dialogue clip windows, then scene fallback.
  const inVoiceWindow = useMemo(() => {
    if (!hasVoiceBus) return false
    if (spokenWords.length > 0) {
      return spokenWords.some(
        (w) => currentTime >= w.start - 0.12 && currentTime <= w.end + 0.16,
      )
    }
    if (hasExactVoiceWindows) {
      return inAudioWindow(audioWindows?.voice, currentTime, 0.05, 0.08)
    }
    return Boolean(activeScene?.narration) || currentTime < 3.5
  }, [hasVoiceBus, spokenWords, hasExactVoiceWindows, audioWindows?.voice, currentTime, activeScene?.narration])

  const inMusicWindow = useMemo(() => {
    if (!hasMusicBus) return false
    if (hasExactMusicWindows) {
      return inAudioWindow(audioWindows?.music, currentTime, 0.05, 0.08)
    }
    return true
  }, [hasMusicBus, hasExactMusicWindows, audioWindows?.music, currentTime])

  const inSfxWindow = useMemo(() => {
    if (!hasSfxBus) return false
    if (hasExactSfxWindows) {
      return inAudioWindow(audioWindows?.sfx, currentTime, 0.03, 0.08)
    }
    return scenes.some(
      (s) =>
        s.sfxCount > 0 &&
        (Math.abs(currentTime - s.startSeconds) < 0.45 ||
          Math.abs(currentTime - s.endSeconds) < 0.35),
    )
  }, [hasSfxBus, hasExactSfxWindows, audioWindows?.sfx, scenes, currentTime])

  // When the render server bakes sidechain-ducked audio into one master stem (separated=false),
  // gate real live Web Audio energy by the exact timeline audio_windows so SFX never leaks BGM.
  const effectiveSamples = useMemo(() => {
    if (!audioLevels || !isPlaying) {
      return { voice: undefined, music: undefined, sfx: undefined }
    }
    if (audioLevels.separated) {
      return {
        voice: audioLevels.voice,
        music: audioLevels.music,
        sfx: audioLevels.sfx,
      }
    }
    const master = audioLevels.master
    const bins = master.bins
    const bandAvg = (from: number, to: number) => {
      if (!bins.length) return master.rms
      let sum = 0
      let count = 0
      for (let i = from; i < Math.min(to, bins.length); i++) {
        sum += bins[i]
        count++
      }
      return count > 0 ? sum / count : master.rms
    }
    const vocalBand = bandAvg(1, 6)
    const bassBand = bandAvg(0, 4)
    const sfxBand = bandAvg(2, 10)
    const transient = master.transient ?? 0

    const voiceRms = inVoiceWindow
      ? Math.min(1, master.rms * 0.85 + vocalBand * 0.35)
      : 0
    const musicRms = inMusicWindow
      ? Math.min(1, (master.rms * 0.65 + bassBand * 0.4) * (inVoiceWindow ? 0.58 : 0.95))
      : 0
    const sfxRms = inSfxWindow
      ? Math.min(1, master.rms * 0.6 + sfxBand * 0.8 + transient * 0.7)
      : 0

    return {
      voice: { rms: voiceRms, bins: voiceRms > 0 ? bins : [] },
      music: { rms: musicRms, bins: musicRms > 0 ? bins : [] },
      sfx: { rms: sfxRms, bins: sfxRms > 0 ? bins : [] },
    }
  }, [audioLevels, isPlaying, inVoiceWindow, inMusicWindow, inSfxWindow])

  const activeVoiceNow = Boolean(
    effectiveSamples.voice
      ? effectiveSamples.voice.rms > 0.04
      : isPlaying && inVoiceWindow,
  )
  const activeMusicNow = Boolean(
    effectiveSamples.music
      ? effectiveSamples.music.rms > 0.04
      : isPlaying && inMusicWindow,
  )
  const nearSfxHit = Boolean(
    effectiveSamples.sfx
      ? effectiveSamples.sfx.rms > 0.05
      : isPlaying && inSfxWindow,
  )

  const musicBpm = typeof music?.bpm === "number" && music.bpm > 0 ? music.bpm : 120
  const busCount = Number(hasVoiceBus) + Number(hasMusicBus) + Number(hasSfxBus)

  if (scenes.length === 0 || !activeScene) return null

  return (
    <div
      data-slot="output-beat-strip"
      className="flex shrink-0 flex-col gap-2.5 rounded-xl border border-subtle bg-card/75 px-3 py-2.5"
    >
      <div className="flex items-center justify-between gap-2 text-xs">
        <div className="flex min-w-0 items-center gap-1.5">
          <PrismStatusDot active={isPlaying} />
          <span className="truncate font-medium text-foreground">
            {activeScene.title}
          </span>
        </div>
        <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
          {formatTimeRange(activeScene.startSeconds, activeScene.endSeconds)}
        </span>
      </div>

      {durationSeconds > 0 ? (
        <div
          role="group"
          aria-label={t("workbench.player.beatTimeline")}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect()
            if (rect.width <= 0) return
            const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
            onSeek(ratio * durationSeconds)
          }}
          className="relative cursor-pointer select-none py-1"
        >
          {/* Exact time-proportional beat blocks so the playhead aligns pixel-for-pixel with scene boundaries */}
          <div className="relative h-8 w-full">
            {scenes.map((scene, idx) => {
              const isActive = scene.id === activeScene.id
              const startPct = Math.max(0, Math.min(100, (scene.startSeconds / durationSeconds) * 100))
              const endPct = Math.max(startPct, Math.min(100, (scene.endSeconds / durationSeconds) * 100))
              const widthPct = Math.max(1.5, endPct - startPct)
              const beatIndex = String(idx + 1).padStart(2, "0")
              return (
                <button
                  key={scene.id}
                  type="button"
                  title={`${scene.title} (${formatTimeRange(scene.startSeconds, scene.endSeconds)})`}
                  aria-label={t("workbench.storyboard.jumpToScene", {
                    range: formatTimeRange(scene.startSeconds, scene.endSeconds),
                  })}
                  onClick={(e) => {
                    e.stopPropagation()
                    onSeek(scene.startSeconds)
                  }}
                  style={{
                    left: `${startPct}%`,
                    width: `calc(${widthPct}% - 2px)`,
                  }}
                  className={cn(
                    "absolute inset-y-0 flex min-w-0 items-center justify-center overflow-hidden rounded-md border px-1 text-center transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                    isActive
                      ? "border-foreground/35 bg-accent/65 text-foreground shadow-[inset_0_0_0_1px_rgba(248,250,252,0.16)]"
                      : "border-subtle bg-muted/40 text-muted-foreground hover:border-foreground/25 hover:text-foreground",
                  )}
                >
                  <span className="shrink-0 font-mono text-[10px] tabular-nums">
                    {beatIndex}
                  </span>
                </button>
              )
            })}
          </div>
          <div
            aria-hidden="true"
            data-slot="output-playhead"
            style={{ left: `${playheadPercent}%` }}
            className="pointer-events-none absolute top-0 bottom-0 z-10 w-0.5 -translate-x-1/2 rounded-full bg-gradient-to-b from-amber-100 via-white to-sky-100 shadow-[0_0_8px_rgba(248,250,252,0.65)]"
          >
            <span className="block size-1.5 -translate-x-[2px] -translate-y-0.5 rounded-full bg-white shadow-[0_0_6px_rgba(224,242,254,0.9)]" />
          </div>
        </div>
      ) : null}

      {busCount > 0 ? (
        <div
          data-slot="output-audio-buses"
          className="flex items-stretch gap-2 border-t border-subtle pt-2.5"
        >
          {hasVoiceBus ? (
            <div
              className={cn(
                "flex h-[78px] flex-col items-center justify-between rounded-lg border border-subtle/60 bg-muted/25 px-2 py-1.5",
                busCount > 1 ? "w-[78px] shrink-0" : "flex-1",
              )}
            >
              <div className="flex w-full items-center justify-center gap-1.5 text-[10px] text-muted-foreground">
                <span className="truncate font-medium text-foreground/85">
                  {t("workbench.player.busVoice")}
                </span>
                <PrismStatusDot active={activeVoiceNow && isPlaying} />
              </div>
              <VoiceOrbViz sample={effectiveSamples.voice} active={activeVoiceNow} playing={isPlaying} />
            </div>
          ) : null}

          {hasMusicBus ? (
            <div className="flex h-[78px] min-w-0 flex-1 flex-col justify-between rounded-lg border border-subtle/60 bg-muted/25 px-2.5 py-1.5">
              <div className="flex items-center justify-between gap-1 text-[10px] text-muted-foreground">
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <span
                    className="truncate font-medium text-foreground/85"
                    title={music?.title ? `${t("workbench.player.busMusic")} · ${music.title}` : t("workbench.player.busMusic")}
                  >
                    {music?.title || t("workbench.player.busMusic")}
                  </span>
                  <PrismStatusDot active={activeMusicNow} />
                </span>
                <span className="shrink-0 font-mono tabular-nums text-[10px] opacity-75">
                  {activeVoiceNow && activeMusicNow
                    ? t("workbench.player.busDucked")
                    : typeof music?.bpm === "number"
                      ? `${Math.round(music.bpm)} BPM`
                      : null}
                </span>
              </div>
              <MusicWaveViz sample={effectiveSamples.music} playing={isPlaying} ducked={activeVoiceNow} bpm={musicBpm} t={currentTime} />
            </div>
          ) : null}

          {hasSfxBus ? (
            <div className="flex h-[78px] min-w-0 flex-1 flex-col justify-between rounded-lg border border-subtle/60 bg-muted/25 px-2.5 py-1.5">
              <div className="flex items-center justify-between gap-1 text-[10px] text-muted-foreground">
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <span className="truncate font-medium text-foreground/85">
                    {t("workbench.player.busSfx")}
                  </span>
                  <PrismStatusDot active={nearSfxHit} />
                </span>
              </div>
              <SfxPulseViz sample={effectiveSamples.sfx} hit={nearSfxHit} activeSceneHasSfx={inSfxWindow} playing={isPlaying} />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function SceneBreakdownSection({
  title,
  durationSeconds,
  scenes,
  activeSceneId,
  music,
  onSeek,
  onCiteScene,
  hideMusicBanner = false,
  hasTranscript = false,
  viewMode = "scenes",
  onViewModeChange,
}: {
  title: string
  durationSeconds: number
  scenes: NormalizedScene[]
  activeSceneId: string | null
  music: StoryboardMusic | null
  onSeek: (seconds: number) => void
  onCiteScene: (scene: NormalizedScene) => void
  hideMusicBanner?: boolean
  hasTranscript?: boolean
  viewMode?: "scenes" | "transcript"
  onViewModeChange?: (mode: "scenes" | "transcript") => void
}) {
  const { t } = useTranslation()
  const [copied, setCopied] = useState(false)

  const markdown = useMemo(() => {
    const lines: string[] = [
      `# ${title}`,
      "",
      `- **${t("workbench.storyboard.durationLabel")}**: ${Math.round(durationSeconds * 10) / 10}s`,
      `- **${t("workbench.player.scenesHeading")}**: ${scenes.length}`,
      ...(music?.title
        ? [
            `- **Music**: ${music.title}${music.bpm ? ` (${Math.round(music.bpm)} BPM)` : ""}`,
          ]
        : []),
      "",
    ]
    for (const scene of scenes) {
      lines.push(
        `### ${scene.title} \`${formatTimeRange(scene.startSeconds, scene.endSeconds)}\``,
      )
      lines.push("")
      if (scene.narration) {
        lines.push(`“${scene.narration}”`)
        lines.push("")
      }
      if (scene.summary) {
        lines.push(t("workbench.storyboard.picture", { description: scene.summary }))
        lines.push("")
      }
      if (scene.onScreenText.length > 0) {
        lines.push(scene.onScreenText.map((line) => `「${line}」`).join(" · "))
        lines.push("")
      }
      if (scene.visualHighlights.length > 0) {
        lines.push(`- ${scene.visualHighlights.join(" · ")}`)
        lines.push("")
      }
    }
    return lines.join("\n")
  }, [title, durationSeconds, scenes, music, t])

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(markdown)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      // Ignore clipboard permission errors
    }
  }

  if (scenes.length === 0 && !music) return null

  return (
    <section
      aria-label={t("workbench.player.scenesHeading")}
      className="flex flex-col gap-2.5 pt-1"
    >
      {!hideMusicBanner && music && (music.title || music.bpm) ? (
        <div className="flex items-center gap-1.5 rounded-lg border border-subtle bg-card/50 px-3 py-1.5 text-[11px] text-muted-foreground">
          <Music2 className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate font-medium text-foreground/85">
            {music.title || t("visualGallery.music")}
          </span>
          {typeof music.bpm === "number" ? (
            <span className="shrink-0 font-mono tabular-nums text-muted-foreground">
              {`· ${Math.round(music.bpm)} BPM`}
            </span>
          ) : null}
        </div>
      ) : null}

      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {hasTranscript && onViewModeChange ? (
            <SegmentedControl
              size="sm"
              value={viewMode}
              onChange={(val) => onViewModeChange(val as "scenes" | "transcript")}
              options={[
                {
                  value: "scenes",
                  label: `${t("workbench.player.scenesHeading")} (${scenes.length})`,
                },
                {
                  value: "transcript",
                  label: t("workbench.player.transcript"),
                },
              ]}
            />
          ) : (
            <div className="flex items-center gap-1.5 text-xs">
              <span className="font-medium text-foreground">
                {t("workbench.player.scenesHeading")}
              </span>
              <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                {t("workbench.storyboard.scenesSummary", { count: scenes.length })}
              </span>
            </div>
          )}
        </div>
        {scenes.length > 0 ? (
          <Button
            size="sm"
            variant="ghost"
            icon={copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
            onClick={handleCopy}
          >
            {t(copied ? "common.copied" : "workbench.storyboard.copyMarkdown")}
          </Button>
        ) : null}
      </div>

      {viewMode === "scenes" && scenes.length > 0 ? (
        <div className="flex flex-col gap-2">
          {scenes.map((scene) => {
            const timeRange = formatTimeRange(scene.startSeconds, scene.endSeconds)
            const isActive = scene.id === activeSceneId
            const hasDetails =
              scene.visualHighlights.length > 0 ||
              Boolean(scene.transitionAfter)
            return (
              <div
                key={scene.id}
                onClick={() => onSeek(scene.startSeconds)}
                className={cn(
                  "group cursor-pointer rounded-lg border px-3 py-2.5 transition-colors",
                  isActive
                    ? "border-foreground/25 bg-accent/45"
                    : "border-subtle bg-card hover:border-foreground/20 hover:bg-card/90",
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        onSeek(scene.startSeconds)
                      }}
                      title={t("workbench.storyboard.jumpToScene", { range: timeRange })}
                      className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      <Play className="size-2.5" />
                      <span>{timeRange}</span>
                    </button>
                    <span className="truncate text-[13px] font-medium text-foreground">
                      {scene.title}
                    </span>
                  </div>
                  <div
                    className="flex shrink-0 items-center gap-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <IconButton
                      size="sm"
                      variant="ghost"
                      icon={<MessageSquarePlus className="size-3.5" />}
                      label={t("workbench.player.citeScene")}
                      onClick={() => onCiteScene(scene)}
                      className="opacity-0 transition-opacity group-hover:opacity-100 group-has-[:focus-visible]:opacity-100 max-md:opacity-100"
                    />
                  </div>
                </div>

                {scene.narration ? (
                  <p className="mt-2 whitespace-pre-line text-[13px] leading-relaxed text-foreground">
                    “{scene.narration}”
                  </p>
                ) : null}
                {scene.summary ? (
                  <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                    {t("workbench.storyboard.picture", { description: scene.summary })}
                  </p>
                ) : null}
                {scene.onScreenText.length > 0 ? (
                  <p className="mt-1.5 text-xs leading-relaxed text-foreground/75">
                    {scene.onScreenText.join(" · ")}
                  </p>
                ) : null}

                {hasDetails ? (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {scene.visualHighlights.map((chip) => (
                      <span
                        key={chip}
                        className="inline-flex max-w-[200px] truncate rounded bg-muted/80 px-1.5 py-0.5 text-[10px] text-muted-foreground"
                      >
                        {chip}
                      </span>
                    ))}
                    {scene.transitionAfter ? (
                      <span className="inline-flex rounded bg-muted/60 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                        {`→ ${scene.transitionAfter}`}
                      </span>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      ) : null}
    </section>
  )
}

function OutputArtifactView({
  outputId,
  initialSelectRegion = false,
  seekSeconds,
  seekNonce,
}: {
  outputId: string
  initialSelectRegion?: boolean
  seekSeconds?: number
  seekNonce?: number
}) {
  const { t } = useTranslation()
  const { workbench, openArtifact, citeMention, citeText } = useWorkbench()

  const output = useMemo(
    () => (workbench?.outputs ?? []).find((o) => o.id === outputId) ?? null,
    [workbench?.outputs, outputId],
  )
  const videoUrl = resolveOutputVideoUrl(output ?? undefined)
  const posterUrl = resolveOutputPosterUrl(output ?? undefined)

  const matchingComp = useMemo(() => {
    if (!output?.composition_id) return workbench?.compositions[0] ?? null
    return (
      (workbench?.compositions ?? []).find(
        (c) => c.composition_id === output.composition_id,
      ) ?? null
    )
  }, [workbench?.compositions, output?.composition_id])

  const hasNewerDraft = Boolean(
    matchingComp?.current_version_id &&
      output?.composition_version_id &&
      matchingComp.current_version_id !== output.composition_version_id,
  )

  const videoRef = useRef<HTMLVideoElement | null>(null)
  const audioMeterRef = useRef<{
    videoEl: HTMLVideoElement
    ctx: AudioContext
    analyser: AnalyserNode
    timeBuf: Float32Array<ArrayBuffer>
    freqBuf: Uint8Array<ArrayBuffer>
    prevRms: number
  } | null>(null)
  const prefersReducedMotion = useReducedMotion()
  const [selectionMode, setSelectionMode] = useState<"point" | "box" | null>(
    initialSelectRegion ? "box" : null,
  )
  const selecting = selectionMode !== null
  const [region, setRegion] = useState<MediaRegionSelection | null>(null)
  const [openWord, setOpenWord] = useState<SpokenWord | null>(null)
  const [currentTime, setCurrentTime] = useState(0)
  const [mediaDuration, setMediaDuration] = useState(0)
  const [isPlaying, setIsPlaying] = useState(false)
  const [corsFallback, setCorsFallback] = useState(false)
  const [audioLevels, setAudioLevels] = useState<FourBusLevels | null>(null)
  const [detailMode, setDetailMode] = useState<"scenes" | "transcript" | null>(null)
  const [loaded, setLoaded] = useState<{ outputId: string; versionId: string; data: StoryboardResponse } | null>(null)

  const ensureVideoAudioMeter = useCallback((el: HTMLVideoElement) => {
    if (corsFallback || typeof window === "undefined") return
    const AudioCtx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) return
    if (audioMeterRef.current?.videoEl === el) {
      if (audioMeterRef.current.ctx.state === "suspended") {
        void audioMeterRef.current.ctx.resume().catch(() => {})
      }
      return
    }
    try {
      if (audioMeterRef.current) {
        void audioMeterRef.current.ctx.close().catch(() => {})
        audioMeterRef.current = null
      }
      const ctx = new AudioCtx()
      const source = ctx.createMediaElementSource(el)
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 64
      analyser.smoothingTimeConstant = 0.72
      source.connect(analyser)
      analyser.connect(ctx.destination)
      audioMeterRef.current = {
        videoEl: el,
        ctx,
        analyser,
        timeBuf: new Float32Array(new ArrayBuffer(analyser.fftSize * 4)),
        freqBuf: new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount)),
        prevRms: 0,
      }
      if (ctx.state === "suspended") {
        void ctx.resume().catch(() => {})
      }
    } catch {
      audioMeterRef.current = null
    }
  }, [corsFallback])

  useEffect(() => {
    setRegion(null)
    setSelectionMode(initialSelectRegion ? "box" : null)
    setOpenWord(null)
    setCurrentTime(0)
    setMediaDuration(0)
    setIsPlaying(false)
    setCorsFallback(false)
    setAudioLevels(null)
    setDetailMode(null)
  }, [outputId, initialSelectRegion])

  useEffect(() => {
    return () => {
      if (audioMeterRef.current) {
        void audioMeterRef.current.ctx.close().catch(() => {})
        audioMeterRef.current = null
      }
    }
  }, [outputId, corsFallback])

  useEffect(() => {
    if (!isPlaying) {
      setAudioLevels(null)
      return
    }
    if (prefersReducedMotion) return
    let rafId = 0
    const step = () => {
      const el = videoRef.current
      if (el && !el.paused && !el.ended) {
        setCurrentTime(el.currentTime)
        const meter = audioMeterRef.current
        if (meter && meter.videoEl === el) {
          meter.analyser.getFloatTimeDomainData(meter.timeBuf)
          let sumSq = 0
          for (let i = 0; i < meter.timeBuf.length; i++) {
            const v = meter.timeBuf[i]
            sumSq += v * v
          }
          const rawRms = Math.sqrt(sumSq / meter.timeBuf.length)
          const db = rawRms > 1e-5 ? 20 * Math.log10(rawRms) : -96
          const rms = Math.max(0, Math.min(1, (db + 54) / 48))
          const transient = Math.max(0, Math.min(1, (rms - meter.prevRms) * 4.5))
          meter.prevRms = rms
          meter.analyser.getByteFrequencyData(meter.freqBuf)
          const bins: number[] = []
          for (let i = 0; i < Math.min(16, meter.freqBuf.length); i++) {
            bins.push(meter.freqBuf[i] / 255)
          }
          const zero: FourBusLevelSample = { rms: 0, bins: [] }
          setAudioLevels({
            voice: zero,
            music: zero,
            sfx: zero,
            foley: zero,
            master: { rms, bins, transient },
            separated: false,
          })
        }
        rafId = window.requestAnimationFrame(step)
      }
    }
    rafId = window.requestAnimationFrame(step)
    return () => window.cancelAnimationFrame(rafId)
  }, [isPlaying, prefersReducedMotion])

  useEffect(() => {
    if (seekSeconds == null || seekNonce == null) return
    const target = Math.max(0, seekSeconds)
    if (videoRef.current) {
      videoRef.current.currentTime = target
      void videoRef.current.play().catch(() => {})
    }
    setCurrentTime(target)
  }, [seekSeconds, seekNonce])

  useEffect(() => {
    const versionId = output?.composition_version_id
    if (!versionId) return
    const abort = new AbortController()
    void apiFetch(`/api/v1/chat/video/versions/${versionId}/storyboard?output_id=${encodeURIComponent(outputId)}`, {
      toast: false, signal: abort.signal,
    }).then(async res => {
      if (!res.ok) return
      const data: StoryboardResponse = await res.json()
      if (!abort.signal.aborted) setLoaded({ outputId, versionId, data })
    }).catch(() => {})
    return () => abort.abort()
  }, [outputId, output?.composition_version_id])
  const data = loaded?.outputId === outputId && loaded.versionId === output?.composition_version_id ? loaded.data : null
  const paragraphs = useMemo(() => {
    const groups: SpokenWord[][] = []
    for (const word of data?.words ?? []) {
      const group = groups.at(-1)
      if (group?.[0].clip_id === word.clip_id) group.push(word)
      else groups.push([word])
    }
    return groups
  }, [data])
  const scenes = useMemo(() => normalizeScenes(
    data?.storyboard?.scenes ?? data?.scenes, t("workbench.player.rangeFallback"),
    { compName: matchingComp?.name, translate: t, reading: data },
  ), [data, matchingComp?.name, t])

  function seek(seconds: number) {
    if (!videoRef.current) return
    videoRef.current.currentTime = seconds
    setCurrentTime(seconds)
  }

  const activeScene = useMemo(() => {
    if (scenes.length === 0) return null
    return (
      scenes.find(
        (s) => currentTime >= s.startSeconds && currentTime < s.endSeconds,
      ) ?? scenes[0]
    )
  }, [scenes, currentTime])

  const music = data?.storyboard?.music ?? data?.music ?? null
  const totalSceneDuration = useMemo(
    () =>
      data?.storyboard?.duration_seconds ??
      scenes.reduce((acc, s) => Math.max(acc, s.endSeconds), 0),
    [data?.storyboard?.duration_seconds, scenes],
  )
  const effectiveDuration = Math.max(totalSceneDuration, mediaDuration, 0)
  const spokenWords = data?.words ?? []

  const label = matchingComp?.name || t("workbench.chip.output")

  const handleSelectMode = (nextMode: "point" | "box") => {
    setSelectionMode((prev) => {
      const resolved = prev === nextMode ? null : nextMode
      if (resolved && videoRef.current && !videoRef.current.paused) {
        videoRef.current.pause()
      }
      setRegion(null)
      return resolved
    })
  }

  const handleCite = useCallback(
    (includeRegion: boolean, overrideRegion?: MediaRegionSelection | null) => {
      if (!output) return
      const targetRegion = overrideRegion ?? region
      const mentionLabel =
        includeRegion && targetRegion
          ? `${label} · ${formatRegionPixelTag(targetRegion)}`
          : label
      const ok = citeMention({
        type: "output",
        id: output.id,
        label: mentionLabel,
        ...(includeRegion && targetRegion ? { region: targetRegion } : {}),
      })
      if (ok) {
        toast.success(t("workbench.inspector.regionCited"))
        if (includeRegion) {
          setRegion(null)
          setSelectionMode(null)
        }
      }
    },
    [output, citeMention, label, region, t],
  )

  const handleCiteScene = useCallback(
    (scene: NormalizedScene) => {
      const citation = t("workbench.player.rangeCitation", {
        range: formatTimeRange(scene.startSeconds, scene.endSeconds),
        title: scene.title,
      })
      if (citeText(citation)) {
        toast.success(t("workbench.inspector.regionCited"))
      }
    },
    [citeText, t],
  )

  if (!output || !videoUrl) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState
          bare
          icon={<Film className="size-5" />}
          title={t("workbench.player.noOutputs")}
          text={t("workbench.player.emptyText")}
        />
      </div>
    )
  }

  return (
    <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4 thin-scroll">
      {hasNewerDraft && matchingComp?.current_version_id ? (
        <div className="flex shrink-0 items-center justify-between gap-2 rounded-lg border border-subtle bg-muted px-3 py-2 text-xs">
          <span className="text-muted-foreground">
            {t("workbench.player.newerDraftAvailable")}
          </span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              openArtifact({
                key: `version:${matchingComp.current_version_id!}`,
                kind: "version",
                versionId: matchingComp.current_version_id!,
                title: matchingComp.name ?? undefined,
              })
            }
          >
            {t("workbench.player.switchToDraft")}
          </Button>
        </div>
      ) : null}

      <MovieHeading
        title={matchingComp?.name || label}
        version={matchingComp?.versions.find(v => v.version_id === output.composition_version_id)}
        actions={
          <>
            <a
              href={videoUrl}
              download
              target="_blank"
              rel="noopener noreferrer"
              aria-label={t("workbench.player.download")}
              className="inline-flex"
            >
              <IconButton
                size="sm"
                variant="secondary"
                icon={<Download className="size-3.5" />}
                label={t("workbench.player.download")}
              />
            </a>
            <OutputShareAction
              outputId={output.id}
              videoUrl={videoUrl}
            />
          </>
        }
      />

      {/* Unified Video Stage — matches LiveRuntimeIframePlayer chrome 1:1 */}
      <div className="flex shrink-0 flex-col gap-2">
        <div
          className="relative shrink-0 overflow-hidden rounded-lg border border-subtle bg-black"
          onClick={() => {
            if (selecting) return
            const el = videoRef.current
            if (!el) return
            if (el.paused) void el.play().catch(() => {})
            else el.pause()
          }}
        >
          <video
            key={`${output.id}:${corsFallback ? "nocors" : "cors"}`}
            ref={videoRef}
            src={videoUrl}
            crossOrigin={corsFallback ? undefined : "anonymous"}
            poster={posterUrl ?? undefined}
            playsInline
            onError={() => {
              if (!corsFallback) setCorsFallback(true)
            }}
            onLoadedMetadata={(e) => {
              if (Number.isFinite(e.currentTarget.duration)) {
                setMediaDuration(e.currentTarget.duration)
              }
            }}
            onPlay={(e) => {
              ensureVideoAudioMeter(e.currentTarget)
              setIsPlaying(true)
            }}
            onPause={() => setIsPlaying(false)}
            onEnded={() => setIsPlaying(false)}
            onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
            className="aspect-video w-full cursor-pointer object-contain"
          />
          <MediaRegionSelectionOverlay
            mediaRef={videoRef}
            mode={selectionMode ?? "box"}
            autoCommit
            control={{
              enabled: selecting,
              value: region,
              onChange: setRegion,
              onReselect: () => setRegion(null),
              onCancel: () => {
                setRegion(null)
                setSelectionMode(null)
              },
              onDone: (selected) => handleCite(true, selected),
            }}
          />
        </div>

        <div className="flex items-center gap-2">
          <IconButton
            label={t(isPlaying ? "workbench.player.live.pause" : "workbench.player.live.play")}
            icon={isPlaying ? <Pause /> : <Play />}
            onClick={() => {
              const el = videoRef.current
              if (!el) return
              if (el.paused) {
                setSelectionMode(null)
                setRegion(null)
                void el.play().catch(() => {})
              } else {
                el.pause()
              }
            }}
          />
          <input
            aria-label={t("workbench.player.live.seek")}
            type="range"
            min={0}
            max={effectiveDuration > 0 ? effectiveDuration : 1}
            step={0.02}
            value={Math.min(currentTime, effectiveDuration > 0 ? effectiveDuration : 1)}
            onChange={(e) => seek(e.currentTarget.valueAsNumber)}
            className="min-w-0 flex-1 accent-foreground"
          />
          <IconButton
            label={t("workbench.player.live.point")}
            icon={<Crosshair />}
            pressed={selectionMode === "point"}
            onClick={() => handleSelectMode("point")}
          />
          <IconButton
            label={t("workbench.player.live.box")}
            icon={<Scan />}
            pressed={selectionMode === "box"}
            onClick={() => handleSelectMode("box")}
          />
        </div>
      </div>

      <VideoBeatTelemetry
        scenes={scenes}
        activeScene={activeScene}
        currentTime={currentTime}
        durationSeconds={effectiveDuration}
        isPlaying={isPlaying}
        music={music}
        spokenWords={spokenWords}
        audioWindows={
          data?.storyboard?.audio_windows ??
          data?.audio_windows ??
          null
        }
        audioLevels={audioLevels}
        onSeek={seek}
      />

      <SceneBreakdownSection
        title={label}
        durationSeconds={totalSceneDuration}
        scenes={scenes}
        activeSceneId={activeScene?.id ?? null}
        music={music}
        hideMusicBanner={scenes.length > 0}
        onSeek={(s) => seek(s)}
        onCiteScene={handleCiteScene}
        hasTranscript={paragraphs.length > 0}
        viewMode={
          paragraphs.length === 0
            ? "scenes"
            : scenes.length === 0
              ? "transcript"
              : (detailMode ?? "scenes")
        }
        onViewModeChange={setDetailMode}
      />

      {paragraphs.length > 0 &&
        (scenes.length === 0 || (detailMode ?? "scenes") === "transcript") && (
        <section aria-label={t("workbench.player.transcript")} className="py-1">
          {paragraphs.map((words, paragraph) => (
            <div key={paragraph} className="mb-2 text-sm leading-7">
              {words.map((word, index) => {
                const range = `${formatMediaTimeMs(word.start * 1000)}–${formatMediaTimeMs(word.end * 1000)}`
                const text = word.text.trim()
                const active = currentTime >= word.start && currentTime < word.end
                const open = openWord === word
                return (
                  <span key={`${word.clip_id}:${index}`} className="inline-flex"
                    onPointerEnter={() => setOpenWord(word)}
                    onPointerLeave={event => {
                      if (event.pointerType === "mouse" && !event.currentTarget.contains(document.activeElement)) {
                        setOpenWord(current => current === word ? null : current)
                      }
                    }}>
                    <button type="button" aria-haspopup="dialog" aria-expanded={open}
                      onFocus={event => {
                        if (!event.currentTarget.parentElement?.contains(event.relatedTarget)) setOpenWord(word)
                      }}
                      onClick={() => { seek(word.start); setOpenWord(word) }}
                      aria-label={`${text} · ${range}`} aria-current={active || undefined}
                      className={cn(
                        "inline-block rounded px-0.5 hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:outline-2 focus-visible:outline-ring",
                        active || open ? "bg-muted text-foreground" : "text-muted-foreground",
                      )}>
                      {text}
                    </button>
                    {open && (
                      <Popover open onClose={() => setOpenWord(current => current === word ? null : current)}
                        side="top" offset={0} focusOnOpen={false} aria-label={text}>
                        <div className="flex items-center gap-2 whitespace-nowrap">
                          <span className="text-xs tabular-nums">{range}</span>
                          <Button size="sm" variant="secondary" onClick={() => {
                            if (citeMention({ type: "output", id: output.id, label: `${label} · ${range}`, quote: text })) {
                              setOpenWord(null)
                            }
                          }}>
                            {t("workbench.inspector.citeInChat")}
                          </Button>
                        </div>
                      </Popover>
                    )}
                  </span>
                )
              })}
            </div>
          ))}
        </section>
      )}
    </div>
  )
}

function MovieHeading({ version, title, actions }: {
  version?: WorkbenchVersion
  title: string
  actions?: ReactNode
}) {
  const { t } = useTranslation()
  const { documents } = useWorkbench()
  const width = version?.width
  const height = version?.height
  // The approved subtitle supplies language notes only. Duration and shape come from the cut.
  const subtitle = version?.script_id ? documents?.get(version.script_id)?.subtitle : undefined
  const languageNotes = subtitle?.split(/\s*[·•|]\s*/).filter(part =>
    /旁白|配音|字幕|口播|voice[ -]?over|narration|subtitles?|captions?/i.test(part) &&
    !/秒|分钟|\d\s*(?:s|sec|min)\b/i.test(part),
  ) ?? []
  const specs = [
    version && t("workbench.movieDuration", { seconds: Math.round(version.duration_seconds * 10) / 10 }),
    width && height ? t(width > height ? "workbench.landscape" : width < height ? "workbench.portrait" : "workbench.square") : null,
    ...languageNotes,
  ].filter(Boolean)
  return (
    <div className="flex min-w-0 shrink-0 items-center justify-between gap-2">
      <div className="min-w-0 flex-1">
        <h3 className="truncate text-sm font-medium">{title}</h3>
        {specs.length > 0 && <p className="mt-1 text-xs text-muted-foreground">{specs.join(" · ")}</p>}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-1.5">{actions}</div> : null}
    </div>
  )
}

function VersionArtifactView({
  versionId,
  initialStartSeconds,
}: {
  versionId: string
  initialStartSeconds?: number
  initialEndSeconds?: number
}) {
  const { t } = useTranslation()
  const { projectId, workbench, citeMention, citeText } =
    useWorkbench()

  const activeVersion = useMemo(() => {
    for (const comp of workbench?.compositions ?? []) {
      const version = comp.versions.find(v => v.version_id === versionId)
      if (version) return { ...version, compositionId: comp.composition_id, compositionName: comp.name || t("workbench.tabs.player") }
    }
    return null
  }, [workbench?.compositions, versionId, t])

  const matchingOutput = useMemo(() => {
    const outputs = (workbench?.outputs ?? []).filter((o) =>
      Boolean(resolveOutputVideoUrl(o)),
    )
    if (!activeVersion) return outputs[0] ?? null
    return (
      outputs.find(
        (o) => o.composition_version_id === activeVersion.version_id,
      ) ??
      outputs.find((o) => o.composition_id === activeVersion.compositionId) ??
      null
    )
  }, [workbench?.outputs, activeVersion])

  const [loaded, setLoaded] = useState<{
    key: string
    bundle?: HtmlRuntimePreview
    error?: string
  } | null>(null)
  const [reloadNonce, setReloadNonce] = useState(0)
  const [currentTime, setCurrentTime] = useState(initialStartSeconds ?? 0)
  const [isPlaying, setIsPlaying] = useState(false)
  const [audioLevels, setAudioLevels] = useState<FourBusLevels | null>(null)
  const [seekTarget, setSeekTarget] = useState<{ seconds: number; nonce: number } | null>(null)
  const [storyboardLoaded, setStoryboardLoaded] = useState<{ versionId: string; data: StoryboardResponse } | null>(null)
  const emptyTimeline = activeVersion?.duration_seconds === 0
  const selectedId = activeVersion?.version_id
  const digest = activeVersion?.content_digest
  const resourceKey = JSON.stringify([projectId, selectedId, digest, reloadNonce])
  const current = loaded?.key === resourceKey ? loaded : null

  const htmlRuntime = current?.bundle
  const runtimeMatchesSelected = Boolean(
    htmlRuntime &&
      htmlRuntime.manifest?.provenance?.version_id === selectedId &&
      (!digest || htmlRuntime.manifest?.provenance?.content_digest === digest),
  )

  useEffect(() => {
    if (!selectedId || emptyTimeline || !runtimeMatchesSelected) return
    const abort = new AbortController()
    void apiFetch(`/api/v1/chat/video/versions/${selectedId}/storyboard`, {
      toast: false,
      signal: abort.signal,
    })
      .then(async (res) => {
        if (!res.ok) return
        const payload = (await res.json()) as StoryboardResponse
        if (!abort.signal.aborted) {
          setStoryboardLoaded({ versionId: selectedId, data: payload })
        }
      })
      .catch(() => {})
    return () => abort.abort()
  }, [selectedId, emptyTimeline, runtimeMatchesSelected])

  const storyboardData =
    storyboardLoaded && storyboardLoaded.versionId === selectedId
      ? storyboardLoaded.data
      : null
  const scenes = useMemo(
    () =>
      normalizeScenes(
        storyboardData?.storyboard?.scenes ?? storyboardData?.scenes,
        t("workbench.player.rangeFallback"),
        { compName: activeVersion?.compositionName, translate: t, reading: storyboardData },
      ),
    [storyboardData, activeVersion?.compositionName, t],
  )
  const music = storyboardData?.storyboard?.music ?? storyboardData?.music ?? null
  const activeScene = useMemo(() => {
    if (scenes.length === 0) return null
    return (
      scenes.find(
        (s) => currentTime >= s.startSeconds && currentTime < s.endSeconds,
      ) ?? scenes[0]
    )
  }, [scenes, currentTime])
  const handleCiteScene = useCallback(
    (scene: NormalizedScene) => {
      const citation = t("workbench.player.rangeCitation", {
        range: formatTimeRange(scene.startSeconds, scene.endSeconds),
        title: scene.title,
      })
      if (citeText(citation)) {
        toast.success(t("workbench.inspector.regionCited"))
      }
    },
    [citeText, t],
  )

  useEffect(() => {
    if (!selectedId || emptyTimeline) return
    const controller = new AbortController()
    const { signal } = controller
    const load = async () => {
      try {
        if (!digest) throw new Error(t("workbench.player.loadError"))
        const preview = await fetchRuntimeBundle(projectId, selectedId, signal)
        if (!signal.aborted) setLoaded({ key: resourceKey, bundle: preview })
      } catch (err) {
        if (!signal.aborted) {
          setLoaded({ key: resourceKey, error: err instanceof Error ? err.message : t("workbench.player.loadError") })
        }
      }
    }
    void load()
    return () => controller.abort()
  }, [projectId, selectedId, digest, resourceKey, emptyTimeline, t])

  if (!activeVersion) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState
          bare
          icon={<Film className="size-5" />}
          title={t("workbench.player.emptyTitle")}
          text={t("workbench.player.emptyText")}
        />
      </div>
    )
  }

  const exactOutputMatches =
    matchingOutput?.composition_version_id === activeVersion.version_id
  const matchingOutputVideoUrl = matchingOutput
    ? resolveOutputVideoUrl(matchingOutput)
    : null

  return (
    <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4 thin-scroll">
      <MovieHeading
        title={activeVersion.compositionName}
        version={activeVersion}
        actions={
          <>
            {matchingOutputVideoUrl ? (
              <a
                href={matchingOutputVideoUrl}
                download
                target="_blank"
                rel="noopener noreferrer"
                aria-label={t("workbench.player.download")}
                className="inline-flex"
              >
                <IconButton
                  size="sm"
                  variant="secondary"
                  icon={<Download className="size-3.5" />}
                  label={t("workbench.player.download")}
                />
              </a>
            ) : null}
            <OutputShareAction
              outputId={matchingOutput?.id ?? null}
              videoUrl={matchingOutputVideoUrl}
              isStaleDraft={Boolean(matchingOutput && !exactOutputMatches)}
              onRequestExport={() => {
                if (citeText(t("workbench.share.askToExportPrompt"))) {
                  toast.success(t("workbench.inspector.regionCited"))
                }
              }}
            />
          </>
        }
      />

      {/* Main Live Draft Stage */}
      <div className="shrink-0">
        {emptyTimeline ? (
          <div className="flex aspect-video w-full items-center justify-center bg-black text-sm text-white">
            {t("workbench.player.emptyTimeline")}
          </div>
        ) : htmlRuntime ? (
          <LiveRuntimeIframePlayer
            preview={htmlRuntime}
            versionId={activeVersion.version_id}
            compositionId={activeVersion.compositionId}
            contentDigest={activeVersion.content_digest}
            startSeconds={initialStartSeconds}
            seekSeconds={seekTarget?.seconds}
            seekNonce={seekTarget?.nonce}
            onTimeChange={setCurrentTime}
            onPlayingChange={setIsPlaying}
            onAudioLevels={setAudioLevels}
            onCite={citeMention}
          />
        ) : !current ? (
          <Loading label={t("common.loading")} className="aspect-video w-full">
            <Skeleton width="100%" height="100%" radius={10} />
          </Loading>
        ) : current.error ? (
          <div className="flex aspect-video w-full flex-col items-center justify-center gap-3 rounded-lg border border-subtle bg-muted p-4 text-center">
            <p className="text-xs text-muted-foreground">{current.error}</p>
            <Button
              size="sm"
              variant="secondary"
              icon={<RefreshCw className="size-3.5" />}
              onClick={() => setReloadNonce((n) => n + 1)}
            >
              {t("workbench.player.retry")}
            </Button>
          </div>
        ) : (
          <div className="flex aspect-video w-full flex-col items-center justify-center gap-2 rounded-lg border border-subtle bg-muted p-4 text-center text-xs text-muted-foreground">
            <Play className="size-5 opacity-60" />
            <span>{activeVersion.compositionName}</span>
          </div>
        )}
      </div>

      <VideoBeatTelemetry
        scenes={scenes}
        activeScene={activeScene}
        currentTime={currentTime}
        durationSeconds={
          storyboardData?.storyboard?.duration_seconds ??
          activeVersion.duration_seconds
        }
        isPlaying={isPlaying}
        music={music}
        spokenWords={storyboardData?.words ?? []}
        audioWindows={
          storyboardData?.storyboard?.audio_windows ??
          storyboardData?.audio_windows ??
          null
        }
        audioLevels={audioLevels}
        onSeek={(seconds) => {
          setCurrentTime(seconds)
          setSeekTarget({ seconds, nonce: Date.now() })
        }}
      />

      <SceneBreakdownSection
        title={activeVersion.compositionName}
        durationSeconds={
          storyboardData?.storyboard?.duration_seconds ??
          activeVersion.duration_seconds
        }
        scenes={scenes}
        activeSceneId={activeScene?.id ?? null}
        music={music}
        hideMusicBanner={scenes.length > 0}
        onSeek={(seconds) => {
          setCurrentTime(seconds)
          setSeekTarget({ seconds, nonce: Date.now() })
        }}
        onCiteScene={handleCiteScene}
      />
    </div>
  )
}

function MarkdownArtifactView({
  title,
  subtitle,
  content,
  frames,
}: RegisteredMarkdownDocument) {
  const { t } = useTranslation()
  const [copied, setCopied] = useState(false)

  const hasLeadingH1 = useMemo(
    () => /^#\s+\S/.test(content.trimStart()),
    [content],
  )

  const markdownComponents = useMemo<Components>(
    () => ({
      code: ({ children, className, node: _node, ...rest }) => {
        if (className === "language-mermaid" && typeof children === "string") {
          return <ScriptFlow source={children} />
        }
        if ("data-block" in rest || className?.includes("language-")) {
          return <pre className="overflow-x-auto rounded-lg bg-muted/45 p-3 text-xs thin-scroll"><code className={className}>{children}</code></pre>
        }
        return <code className="ui-inline-code" {...rest}>{children}</code>
      },
      table: ({
        children,
        className,
        ...rest
      }: React.ComponentPropsWithoutRef<"table">) => {
        const { node: _node, ...tableProps } = rest as React.ComponentPropsWithoutRef<"table"> & {
          node?: unknown
        }
        return (
          <div className="my-4 overflow-x-auto rounded-lg border border-subtle bg-card/40 thin-scroll">
            <table className={cn("ui-th-table", className)} {...tableProps}>
              {children}
            </table>
          </div>
        )
      },
      thead: ({
        children,
        className,
        ...rest
      }: React.ComponentPropsWithoutRef<"thead">) => {
        const { node: _node, ...theadProps } = rest as React.ComponentPropsWithoutRef<"thead"> & {
          node?: unknown
        }
        return (
          <thead className={cn("ui-th-table__head", className)} {...theadProps}>
            {children}
          </thead>
        )
      },
      tbody: ({
        children,
        className,
        ...rest
      }: React.ComponentPropsWithoutRef<"tbody">) => {
        const { node: _node, ...tbodyProps } = rest as React.ComponentPropsWithoutRef<"tbody"> & {
          node?: unknown
        }
        return (
          <tbody className={cn("ui-th-table__body", className)} {...tbodyProps}>
            {children}
          </tbody>
        )
      },
      tr: ({
        children,
        className,
        ...rest
      }: React.ComponentPropsWithoutRef<"tr">) => {
        const { node: _node, ...trProps } = rest as React.ComponentPropsWithoutRef<"tr"> & {
          node?: unknown
        }
        return (
          <tr className={cn("ui-th-table__row", className)} {...trProps}>
            {children}
          </tr>
        )
      },
      th: ({
        children,
        className,
        ...rest
      }: React.ComponentPropsWithoutRef<"th">) => {
        const { node: _node, ...thProps } = rest as React.ComponentPropsWithoutRef<"th"> & {
          node?: unknown
        }
        return (
          <th className={cn("ui-th-table__th", className)} {...thProps}>
            {children}
          </th>
        )
      },
      td: ({
        children,
        className,
        ...rest
      }: React.ComponentPropsWithoutRef<"td">) => {
        const { node: _node, ...tdProps } = rest as React.ComponentPropsWithoutRef<"td"> & {
          node?: unknown
        }
        return (
          <td className={cn("ui-th-table__td", className)} {...tdProps}>
            {children}
          </td>
        )
      },
    }),
    [],
  )

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(content)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      // Ignore clipboard permission errors
    }
  }

  return (
    <div className="relative flex flex-1 flex-col overflow-hidden">
      <div className="pointer-events-none absolute top-3.5 right-5 z-10 flex items-center">
        <Button
          size="sm"
          variant="ghost"
          icon={copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
          onClick={handleCopy}
          className="pointer-events-auto bg-background/80 backdrop-blur-sm"
        >
          {t(copied ? "common.copied" : "common.copy")}
        </Button>
      </div>
      <div className="flex-1 overflow-y-auto px-7 py-6 thin-scroll">
        <article className="ui-th-message ui-markdown max-w-none text-[14px] leading-[1.78] text-foreground [&_h1]:pr-20">
          {!hasLeadingH1 ? <h1>{title}</h1> : null}
          {subtitle && !content.includes(subtitle) ? (
            <p className="-mt-1 mb-2 text-xs text-muted-foreground">{subtitle}</p>
          ) : null}
          <StyleFrames frames={frames} surface="document" />
          <Streamdown mode="static" components={markdownComponents}>
            {content}
          </Streamdown>
        </article>
      </div>
    </div>
  )
}

type CapturedWebShot = {
  id: string
  label: string
  url: string
}

function capturedWebShotsOf(asset: WorkbenchAsset): CapturedWebShot[] {
  if (asset.type !== "web_page") return []
  const raw = asset.meta?.captured_shots
  if (!Array.isArray(raw)) return []
  const out: CapturedWebShot[] = []
  for (const item of raw) {
    if (!item || typeof item !== "object") continue
    const rec = item as Record<string, unknown>
    const url = typeof rec.url === "string" ? rec.url.trim() : ""
    if (!url) continue
    const id = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : `s${out.length}`
    const label =
      typeof rec.label === "string" && rec.label.trim()
        ? rec.label.trim()
        : `View ${out.length + 1}`
    out.push({ id, label, url })
  }
  return out
}

type VisualAssetItem = {
  id: string
  citeAssetId: string
  label: string
  url: string
  mediaType: "image" | "video"
  asset: WorkbenchAsset
}

function AssetArtifactView({ assetId }: { assetId: string }) {
  const { t } = useTranslation()
  const { workbench, setSelectedAssetId, citeMention } = useWorkbench()

  const visualAssets = useMemo<VisualAssetItem[]>(() => {
    const out: VisualAssetItem[] = []
    for (const asset of workbench?.assets ?? []) {
      const baseTitle = asset.title || t("workbench.chip.asset")
      const webShots = capturedWebShotsOf(asset)
      if (webShots.length > 0) {
        webShots.forEach((shot, idx) => {
          out.push({
            id: idx === 0 ? asset.id : `${asset.id}#shot:${shot.id}`,
            citeAssetId: asset.id,
            label: webShots.length === 1 ? baseTitle : `${baseTitle} · ${shot.label}`,
            url: shot.url,
            mediaType: "image",
            asset,
          })
        })
        continue
      }
      if (!asset.file_url) continue
      const isVideo = asset.type === "video"
      const isImage =
        asset.type === "image" ||
        asset.type === "web_page" ||
        /\.(png|jpe?g|webp|gif)(\?|$)/i.test(asset.file_url)
      if (!isVideo && !isImage) continue
      out.push({
        id: asset.id,
        citeAssetId: asset.id,
        label: baseTitle,
        url: asset.file_url,
        mediaType: isVideo ? "video" : "image",
        asset,
      })
    }
    return out
  }, [workbench?.assets, t])

  const activeItem =
    visualAssets.find((a) => a.id === assetId) ??
    visualAssets.find((a) => a.citeAssetId === assetId.split("#shot:")[0]) ??
    visualAssets[0] ??
    null

  const mediaRef = useRef<HTMLVideoElement | HTMLImageElement | null>(null)
  const [selecting, setSelecting] = useState(
    () => activeItem?.mediaType !== "video",
  )
  const [region, setRegion] = useState<MediaRegionSelection | null>(null)

  useEffect(() => {
    setRegion(null)
    setSelecting(activeItem?.mediaType !== "video")
  }, [activeItem?.id, activeItem?.mediaType])

  const handleToggleSelect = () => {
    setSelecting((prev) => {
      const next = !prev
      if (
        next &&
        mediaRef.current instanceof HTMLVideoElement &&
        !mediaRef.current.paused
      ) {
        mediaRef.current.pause()
      }
      if (!next) setRegion(null)
      return next
    })
  }

  const handleCite = useCallback(
    (includeRegion: boolean) => {
      if (!activeItem) return
      const mentionLabel =
        includeRegion && region
          ? `${activeItem.label} · ${formatRegionPixelTag(region)}`
          : activeItem.label
      const ok = citeMention({
        type: "asset",
        id: activeItem.citeAssetId,
        label: mentionLabel,
        ...(includeRegion && region ? { region } : {}),
      })
      if (ok) {
        toast.success(t("workbench.inspector.regionCited"))
        if (includeRegion) setRegion(null)
      }
    },
    [activeItem, citeMention, region, t],
  )

  const audio = workbench?.assets.find(asset => asset.id === assetId && asset.type === "audio")
  if (audio?.file_url) {
    return (
      <div className="space-y-3 p-4">
        <h3 className="truncate text-sm font-medium">{audio.title || t("workbench.chip.asset")}</h3>
        <audio className="w-full" src={audio.file_url} controls preload="metadata" />
      </div>
    )
  }

  if (!activeItem) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState
          bare
          icon={<ImageIcon className="size-5" />}
          title={t("workbench.inspector.emptyTitle")}
          text={t("workbench.inspector.emptyText")}
        />
      </div>
    )
  }

  return (
    <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4 thin-scroll">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-medium text-foreground">
            {activeItem.label}
          </div>
          <p className="text-[11px] text-muted-foreground">
            {t("workbench.inspector.dragRegionHint")}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            size="sm"
            variant={selecting ? "primary" : "secondary"}
            icon={<Crop className="size-3.5" />}
            onClick={handleToggleSelect}
          >
            {t(
              selecting
                ? "workbench.inspector.selectingRegion"
                : "workbench.inspector.selectRegion",
            )}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={<MessageSquarePlus className="size-3.5" />}
            onClick={() => handleCite(Boolean(region))}
          >
            {t(
              region
                ? "workbench.inspector.citeRegionInChat"
                : "workbench.inspector.citeInChat",
            )}
          </Button>
          <a
            href={activeItem.url}
            download
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex"
          >
            <IconButton
              size="sm"
              variant="secondary"
              icon={<Download className="size-3.5" />}
              label={t("workbench.player.download")}
            />
          </a>
        </div>
      </div>

      <div className="relative flex min-h-[240px] w-full flex-1 items-center justify-center overflow-hidden rounded-lg border border-subtle bg-black/90">
        {activeItem.mediaType === "video" ? (
          <video
            key={activeItem.id}
            ref={(el) => {
              mediaRef.current = el
            }}
            src={activeItem.url}
            controls={!selecting}
            playsInline
            className="max-h-[460px] w-full object-contain"
          />
        ) : (
          <img
            key={activeItem.id}
            ref={(el) => {
              mediaRef.current = el
            }}
            src={activeItem.url}
            alt={activeItem.label}
            draggable={false}
            className="max-h-[460px] w-full select-none object-contain"
          />
        )}
        <MediaRegionSelectionOverlay
          mediaRef={mediaRef}
          control={{
            enabled: selecting,
            value: region,
            onChange: setRegion,
            onReselect: () => setRegion(null),
            onCancel: () => {
              setRegion(null)
              setSelecting(false)
            },
            onDone: () => handleCite(true),
          }}
        />
      </div>

      {visualAssets.length > 1 ? (
        <div className="flex gap-2 overflow-x-auto pb-1 thin-scroll">
          {visualAssets.map((item) => {
            const isSelected = item.id === activeItem.id
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSelectedAssetId(item.id)}
                className={cn(
                  "group relative flex w-24 shrink-0 flex-col overflow-hidden rounded-lg border bg-muted text-left transition-colors",
                  isSelected
                    ? "border-foreground"
                    : "border-subtle hover:border-foreground/30",
                )}
              >
                <div className="relative aspect-video w-full overflow-hidden bg-muted">
                  {item.mediaType === "image" ? (
                    <img
                      src={item.url}
                      alt={item.label}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <span className="flex h-full w-full items-center justify-center text-muted-foreground">
                      <VideoIcon className="size-4" />
                    </span>
                  )}
                </div>
                <span className="truncate px-1.5 py-1 text-[10px] text-muted-foreground group-hover:text-foreground">
                  {item.label}
                </span>
              </button>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}

function SkillArtifactView({ skillVersionId }: { skillVersionId: string }) {
  const { t } = useTranslation()
  const { workbench, openArtifact } = useWorkbench()
  const skills = (workbench?.skills ?? []).filter(
    (
      s,
    ): s is typeof s & {
      reference: { kind: "external"; skill_version_id: string }
    } => s.reference.kind === "external" && Boolean(s.reference.skill_version_id),
  )

  if (skills.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState
          bare
          icon={<Sparkles className="size-5" />}
          title={t("workbench.slots.emptyTitle")}
          text={t("workbench.slots.emptyText")}
        />
      </div>
    )
  }

  const activeSkill =
    skills.find((s) => s.reference.skill_version_id === skillVersionId) ??
    skills[0]

  return (
    <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4 thin-scroll">
      {skills.length > 1 ? (
        <Select
          size="sm"
          aria-label={t("workbench.slots.skillLabel")}
          value={activeSkill.reference.skill_version_id}
          onChange={(val) =>
            openArtifact({
              key: `skill:${val}`,
              kind: "skill",
              skillVersionId: val,
            })
          }
          options={skills.map((s) => ({
            value: s.reference.skill_version_id,
            label: s.name,
            description: s.description,
          }))}
        />
      ) : (
        <div className="flex items-center gap-2 text-xs">
          <Sparkles className="size-3.5 text-muted-foreground" />
          <span className="font-medium text-foreground">{activeSkill.name}</span>
        </div>
      )}
      <Suspense
        fallback={
          <Loading label={t("common.loading")} className="flex flex-col gap-3">
            <div className="aspect-video w-full">
              <Skeleton width="100%" height="100%" radius={10} />
            </div>
            <div className="flex flex-col gap-2 rounded-lg border border-subtle p-3">
              <Skeleton width="36%" height={10} />
              <Skeleton line width="88%" height={10} />
              <Skeleton line width="74%" height={10} />
              <Skeleton line width="80%" height={10} />
            </div>
          </Loading>
        }
      >
        <LazySlotPreviewContent
          skillVersionId={activeSkill.reference.skill_version_id}
          active
          embedded
        />
      </Suspense>
    </div>
  )
}

function AudioLibraryView({
  initialKind = "sounds",
}: {
  initialKind?: AudioLibrarySection
}) {
  const { t } = useTranslation()
  const { openArtifact } = useWorkbench()
  const [kind, setKind] = useState<AudioLibrarySection>(initialKind)

  useEffect(() => {
    setKind(initialKind)
  }, [initialKind])

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="shrink-0 border-b border-subtle px-3 py-2">
        <SegmentedControl<AudioLibrarySection>
          size="sm"
          variant="underline"
          aria-label={t("visualGallery.sounds")}
          value={kind}
          onChange={(next) => {
            setKind(next)
            openArtifact({ key: "sounds", kind: "sounds", section: next })
          }}
          options={[
            { value: "music", label: t("visualGallery.music") },
            { value: "voices", label: t("visualGallery.voices") },
            { value: "sounds", label: t("visualGallery.sounds") },
          ]}
        />
      </div>
      <Suspense
        fallback={
          <div className="flex flex-1 items-center justify-center p-6">
            <Spinner size={16} />
          </div>
        }
      >
        {kind === "sounds" ? (
          <SoundLabPanel />
        ) : kind === "music" ? (
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            <MusicLibraryPanel view="grid" />
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            <VoiceLibraryPanel view="grid" />
          </div>
        )}
      </Suspense>
    </div>
  )
}

function FrameArtifactView({
  snapshotId,
  title,
}: {
  snapshotId: string
  title?: string
}) {
  const { t } = useTranslation()
  const { projectId, citeMention } = useWorkbench()
  const [url, setUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [selecting, setSelecting] = useState(true)
  const [region, setRegion] = useState<MediaRegionSelection | null>(null)
  const imageRef = useRef<HTMLImageElement | null>(null)
  const label = title?.trim() || t("mentions.types.proposal_frame")

  useEffect(() => {
    const controller = new AbortController()
    let objectUrl = ""
    setUrl(null)
    setFailed(false)
    setRegion(null)
    const path = `/api/v1/chat/projects/${projectId}/style-frames/${snapshotId}`
    void apiFetch(path, { signal: controller.signal, toast: false })
      .then(async (res) => {
        if (!res.ok) throw new Error("Frame unavailable")
        const blob = await res.blob()
        if (controller.signal.aborted) return
        objectUrl = URL.createObjectURL(blob)
        setUrl(objectUrl)
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true)
      })
    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [projectId, snapshotId])

  const handleCite = useCallback(
    (includeRegion: boolean) => {
      const mentionLabel =
        includeRegion && region
          ? `${label} · ${formatRegionPixelTag(region)}`
          : label
      const ok = citeMention({
        type: "proposal_frame",
        id: snapshotId,
        label: mentionLabel,
        ...(includeRegion && region ? { region } : {}),
      })
      if (ok) {
        toast.success(t("workbench.inspector.regionCited"))
        if (includeRegion) setRegion(null)
      }
    },
    [citeMention, label, region, snapshotId, t],
  )

  return (
    <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4 thin-scroll">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-medium text-foreground">
            {label}
          </div>
          <p className="text-[11px] text-muted-foreground">
            {t("workbench.inspector.dragRegionHint")}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            size="sm"
            variant={selecting ? "primary" : "secondary"}
            icon={<Crop className="size-3.5" />}
            onClick={() => {
              setSelecting((prev) => {
                const next = !prev
                if (!next) setRegion(null)
                return next
              })
            }}
          >
            {t(
              selecting
                ? "workbench.inspector.selectingRegion"
                : "workbench.inspector.selectRegion",
            )}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={<MessageSquarePlus className="size-3.5" />}
            onClick={() => handleCite(Boolean(region))}
          >
            {t(
              region
                ? "workbench.inspector.citeRegionInChat"
                : "workbench.inspector.citeInChat",
            )}
          </Button>
          {url ? (
            <a
              href={url}
              download={`${label}.png`}
              className="inline-flex"
            >
              <IconButton
                size="sm"
                variant="secondary"
                icon={<Download className="size-3.5" />}
                label={t("workbench.player.download")}
              />
            </a>
          ) : null}
        </div>
      </div>

      <div className="relative flex min-h-[320px] w-full flex-1 items-center justify-center overflow-hidden rounded-lg border border-subtle bg-black/90 p-3">
        {failed ? (
          <EmptyState
            bare
            icon={<ImageIcon className="size-5" />}
            title={t("chat.styleFrame.error")}
            text={label}
          />
        ) : url ? (
          <>
            <img
              ref={imageRef}
              src={url}
              alt={label}
              draggable={false}
              className="max-h-full max-w-full select-none object-contain"
            />
            <MediaRegionSelectionOverlay
              mediaRef={imageRef}
              control={{
                enabled: selecting,
                value: region,
                onChange: setRegion,
                onReselect: () => setRegion(null),
                onCancel: () => {
                  setRegion(null)
                  setSelecting(false)
                },
                onDone: () => handleCite(true),
              }}
            />
          </>
        ) : (
          <Spinner size={24} label={t("common.loading")} />
        )}
      </div>
    </div>
  )
}

function artifactTabIcon(artifact: WorkbenchArtifact) {
  switch (artifact.kind) {
    case "output":
      return <Play className="size-3.5 shrink-0" />
    case "version":
      return <Film className="size-3.5 shrink-0" />
    case "markdown":
      return <FileText className="size-3.5 shrink-0" />
    case "asset":
    case "frame":
      return <ImageIcon className="size-3.5 shrink-0" />
    case "skill":
      return <Sparkles className="size-3.5 shrink-0" />
    case "sounds":
      return <SlidersHorizontal className="size-3.5 shrink-0" />
  }
}

function useResolveArtifactLabel() {
  const { t } = useTranslation()
  const ctx = useOptionalWorkbench()
  const workbench = ctx?.workbench
  return useCallback(
    (artifact: WorkbenchArtifact): string => {
      if (artifact.title?.trim()) return artifact.title.trim()
      if (artifact.kind === "output") {
        const out = workbench?.outputs.find((o) => o.id === artifact.outputId)
        const comp = workbench?.compositions.find(
          (c) => c.composition_id === out?.composition_id,
        )
        return comp?.name || t("workbench.player.outputMode")
      }
      if (artifact.kind === "version") {
        for (const comp of workbench?.compositions ?? []) {
          const v = comp.versions.find((ver) => ver.version_id === artifact.versionId)
          if (v) return comp.name || t("workbench.tabs.player")
        }
        return t("workbench.tabs.player")
      }
      if (artifact.kind === "asset") {
        if (artifact.title) return artifact.title
        const baseId = artifact.assetId.split("#shot:")[0]
        const asset = workbench?.assets.find((a) => a.id === baseId)
        return asset?.title || t("workbench.chip.asset")
      }
      if (artifact.kind === "frame") {
        return artifact.title || t("mentions.types.proposal_frame")
      }
      if (artifact.kind === "skill") {
        const skill = workbench?.skills.find(
          (s) =>
            s.reference.kind === "external" &&
            s.reference.skill_version_id === artifact.skillVersionId,
        )
        return skill?.name || t("workbench.tabs.slots")
      }
      if (artifact.kind === "sounds") {
        return t("visualGallery.sounds")
      }
      return artifact.title
    },
    [workbench, t],
  )
}

export function WorkbenchTabStrip({ className }: { className?: string }) {
  const { t } = useTranslation()
  const ctx = useOptionalWorkbench()
  const resolveArtifactLabel = useResolveArtifactLabel()
  if (!ctx) return null
  const { openArtifacts, activeArtifact, activateArtifact, closeArtifact } = ctx

  return (
    <div
      className={cn(
        "flex min-w-0 flex-1 items-center gap-1 py-1",
        className,
      )}
    >
      <button type="button" aria-label={t("workbench.home.title")} title={t("workbench.home.title")}
        aria-pressed={!activeArtifact} onClick={() => activateArtifact(null)}
        className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent aria-pressed:bg-accent aria-pressed:text-foreground">
        <Home className="size-4" />
      </button>
      <div role="tablist" aria-label={t("workbench.title")} className="flex min-w-0 gap-1 overflow-x-auto no-scrollbar">
        {openArtifacts.map((artifact) => {
          const selected = artifact.key === activeArtifact?.key
          const label = resolveArtifactLabel(artifact)
          return (
            <div
              key={artifact.key}
              className={cn(
                "group flex h-7 max-w-[180px] shrink-0 items-center gap-1 rounded-md border px-2 text-xs transition-colors",
                selected
                  ? "border-border/70 bg-[var(--panel,var(--card))] font-medium text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.05)]"
                  : "border-transparent text-muted-foreground hover:bg-accent/70 hover:text-foreground",
              )}
            >
              <button
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => activateArtifact(artifact.key)}
                title={label}
                className="flex min-w-0 items-center gap-1.5 focus-visible:outline-2 focus-visible:outline-ring"
              >
                {artifactTabIcon(artifact)}
                <span className="truncate">{label}</span>
              </button>
              <button
                type="button"
                aria-label={t("workbench.closeTab", { title: label })}
                onClick={(e) => {
                  e.stopPropagation()
                  closeArtifact(artifact.key)
                }}
                className="ml-0.5 rounded-sm p-0.5 text-muted-foreground opacity-60 transition-opacity hover:bg-accent hover:text-foreground hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring"
              >
                <X className="size-3" />
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function WorkbenchHome() {
  const { t } = useTranslation()
  const { workbench, documents, openArtifact } = useWorkbench()
  const [query, setQuery] = useState("")
  const [expanded, setExpanded] = useState(false)
  const search = query.trim().toLowerCase()
  type Entry = {
    label: string
    artifact: WorkbenchArtifact
    meta?: string
    icon?: React.ReactNode
    badge?: string
    frameId?: string
  }
  const movies: Entry[] = []
  const scripts: Entry[] = []
  const assets: Entry[] = []
  const outputs = (workbench?.outputs ?? []).filter(out => out.type === "video" && resolveOutputVideoUrl(out))
  for (const [i, out] of outputs.entries()) {
    const comp = workbench?.compositions.find(c => c.composition_id === out.composition_id)
    const title = comp?.name || t("workbench.chip.output")
    movies.push({
      label: title + " · MP4" + (outputs.length > 1 ? " #" + (outputs.length - i) : ""),
      artifact: { key: `output:${out.id}`, kind: "output", outputId: out.id, title },
    })
  }
  let latest: Entry | undefined
  for (const comp of workbench?.compositions ?? []) {
    const head = comp.versions.find(v => v.version_id === comp.current_version_id) ?? comp.versions[0]
    if (!head || head.duration_seconds <= 0) continue
    const title = comp.name || t("workbench.tabs.player")
    const draft: Entry = {
      label: title,
      meta: t("workbench.movieDuration", { seconds: Math.round(head.duration_seconds * 10) / 10 }),
      artifact: { key: `version:${head.version_id}`, kind: "version", versionId: head.version_id, title },
    }
    // Prefer the current cut over an export from a previous edit.
    latest ??= movies[outputs.findIndex(out => out.composition_version_id === head.version_id)] ?? draft
    movies.push(draft)
  }
  latest ??= movies[0]

  const frames = new Set<string>()
  const revisions = Array.from(documents?.values() ?? [])
  for (const doc of revisions) {
    const artifact = { ...doc, key: `document:${doc.id}`, kind: "markdown" } as const
    scripts.push({
      label: doc.title,
      artifact,
      meta: doc.subtitle,
      badge: scripts.length ? "#" + (revisions.length - scripts.length) : t("workbench.home.latest"),
    })
    for (const frame of doc.frames ?? []) {
      if (frames.has(frame.snapshot_id)) continue
      frames.add(frame.snapshot_id)
      const frameTitle = frame.intent || doc.title
      assets.push({
        frameId: frame.snapshot_id,
        label: frameTitle,
        meta: t("mentions.types.proposal_frame"),
        icon: <ImageIcon className="size-3.5" />,
        artifact: {
          key: `frame:${frame.snapshot_id}`,
          kind: "frame",
          snapshotId: frame.snapshot_id,
          title: frameTitle,
          width: frame.width,
          height: frame.height,
        },
      })
    }
  }
  for (const asset of workbench?.assets ?? []) {
    const baseTitle = asset.title || t("workbench.chip.asset")
    const webShots = capturedWebShotsOf(asset)
    if (webShots.length > 0) {
      webShots.forEach((shot, idx) => {
        const shotAssetId = idx === 0 ? asset.id : `${asset.id}#shot:${shot.id}`
        const shotTitle =
          webShots.length === 1 ? baseTitle : `${baseTitle} · ${shot.label}`
        assets.push({
          label: shotTitle,
          icon: <ImageIcon className="size-3.5" />,
          artifact: {
            key: `asset:${shotAssetId}`,
            kind: "asset",
            assetId: shotAssetId,
            title: shotTitle,
          },
        })
      })
      continue
    }
    if (!asset.file_url || !(
      ["image", "video", "audio", "web_page"].includes(asset.type) ||
      /\.(png|jpe?g|webp|gif)(\?|$)/i.test(asset.file_url)
    )) continue
    const Icon = asset.type === "audio" ? Music2 : asset.type === "video" ? VideoIcon : ImageIcon
    assets.push({
      label: baseTitle,
      icon: <Icon className="size-3.5" />,
      artifact: { key: `asset:${asset.id}`, kind: "asset", assetId: asset.id, title: baseTitle },
    })
  }

  const groups = [
    { title: t("workbench.home.movies"), items: movies },
    { title: t("workbench.home.scripts"), items: scripts },
    { title: t("workbench.home.assets"), items: assets },
  ].map(group => ({
    ...group,
    matches: group.items.filter(item => item.label.toLowerCase().includes(search)),
  }))
  const row = "flex min-w-0 items-center gap-2.5 rounded-md px-2 py-2 text-left text-[13px] hover:bg-accent/70 focus-visible:outline-ring"
  const heading = "mb-1 flex items-center gap-2 px-2 text-xs font-medium text-muted-foreground"
  return (
    <div className="flex-1 space-y-5 overflow-y-auto p-4 thin-scroll">
      <TextField
        type="search"
        prefix={<Search className="size-4" />}
        placeholder={t("workbench.home.search")}
        aria-label={t("workbench.home.search")}
        value={query}
        onChange={event => { setQuery(event.target.value); setExpanded(false) }}
      />
      {!search && (
        <section>
          <h2 className={heading}>{t("workbench.home.quick")}</h2>
          {latest && (
            <button type="button" className={cn(row, "w-full")} onClick={() => openArtifact(latest.artifact)}>
              <Play className="size-3.5 shrink-0" />
              <span className="flex-1 truncate">{latest.label}</span>
              <span className="text-xs text-muted-foreground">
                {t(latest.artifact.kind === "output" ? "workbench.playOutput" : "workbench.playPreview")}
              </span>
            </button>
          )}
          <div className="grid grid-cols-2 gap-1">
            {(["music", "voices"] as const).map(section => (
              <button key={section} type="button" className={row}
                onClick={() => openArtifact({ key: "sounds", kind: "sounds", section })}>
                {section === "music" ? <Music2 className="size-4" /> : <Mic className="size-4" />}
                {t(`workbench.home.${section}`)}
              </button>
            ))}
          </div>
        </section>
      )}
      {groups.map(({ title, items, matches }) => (
        <section key={title}>
          <h2 className={heading}>
            {title}{" "}
            <span className="rounded bg-muted/60 px-1.5 text-[11px] tabular-nums">{matches.length}</span>
          </h2>
          {(items === assets && !expanded ? matches.slice(0, 5) : matches).map(({ label, artifact, meta, icon, badge, frameId }) => (
            <button key={frameId ?? artifact.key} type="button" title={label}
              className={cn(row, "w-full")} onClick={() => openArtifact(artifact)}>
              <span className="shrink-0 text-muted-foreground">{icon ?? artifactTabIcon(artifact)}</span>
              <span className="min-w-0 flex-1 truncate">{label}</span>
              {meta && <span className="max-w-[40%] truncate text-xs text-muted-foreground">{meta}</span>}
              {badge && <span className="text-xs text-muted-foreground">{badge}</span>}
            </button>
          ))}
          {items === assets && matches.length > 5 && (
            <button type="button" aria-expanded={expanded} className="px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => setExpanded(!expanded)}>
              {t(expanded ? "workbench.home.collapse" : "workbench.home.expand")}
            </button>
          )}
        </section>
      ))}
      {groups.every(group => !group.matches.length) && (
        <p className="px-2 text-xs leading-relaxed text-muted-foreground">
          {t(search ? "workbench.home.noResults" : "workbench.home.empty")}
        </p>
      )}
    </div>
  )
}

export function WorkbenchPane({
  containerRef,
  tabsInHeader = false,
}: {
  containerRef?: React.RefObject<HTMLElement | null>
  /** When true, desktop artifact tabs live in the outer gray StudioHeader bar above the pane. */
  tabsInHeader?: boolean
}) {
  const { t } = useTranslation()
  const mobile = useIsMobile()
  const prefersReducedMotion = useReducedMotion()
  const {
    isOpen,
    closeWorkbench,
    activeArtifact,
    workbench,
    paneWidth: width,
    setPaneWidth: setWidth,
  } = useWorkbench()
  const resolveArtifactLabel = useResolveArtifactLabel()
  const [resizing, setResizing] = useState(false)

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(WIDTH_STORAGE_KEY)
      if (saved) {
        const parsed = Number.parseInt(saved, 10)
        if (Number.isFinite(parsed) && parsed >= MIN_WIDTH) {
          setWidth(parsed)
        }
      }
    } catch {
      // Ignore storage access errors
    }
  }, [setWidth])

  const clampWidth = useCallback(
    (next: number) => {
      const parentWidth =
        containerRef?.current?.clientWidth ?? window.innerWidth
      const maxWidth = Math.max(MIN_WIDTH, Math.floor(parentWidth * 0.56))
      return Math.min(maxWidth, Math.max(MIN_WIDTH, Math.round(next)))
    },
    [containerRef],
  )

  const onResizePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    const startX = event.clientX
    const startWidth = width
    setResizing(true)

    const onMove = (e: PointerEvent) => {
      const delta = startX - e.clientX
      setWidth(clampWidth(startWidth + delta))
    }
    const onUp = (e: PointerEvent) => {
      const delta = startX - e.clientX
      const finalWidth = clampWidth(startWidth + delta)
      setWidth(finalWidth)
      setResizing(false)
      try {
        window.localStorage.setItem(WIDTH_STORAGE_KEY, String(finalWidth))
      } catch {
        // Ignore storage errors
      }
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onUp)
    }
    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", onUp)
  }

  const paneContent = (
    <div className="flex h-full min-h-0 flex-col bg-transparent">
      {mobile || !tabsInHeader ? (
        <div className="flex h-11 shrink-0 items-center gap-1.5 border-b border-subtle px-2.5">
          <WorkbenchTabStrip />
          {mobile ? (
            <IconButton
              size="sm"
              variant="ghost"
              icon={<X className="size-4" />}
              label={t("workbench.close")}
              onClick={closeWorkbench}
              className="shrink-0"
            />
          ) : null}
        </div>
      ) : null}

      {/* Focused Single-Artifact Stage */}
      <div
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
        role="tabpanel"
      >
        {!activeArtifact ? (
          <WorkbenchHome />
        ) : activeArtifact.kind === "output" ? (
          <OutputArtifactView
            outputId={activeArtifact.outputId}
            initialSelectRegion={activeArtifact.selectRegion}
            seekSeconds={activeArtifact.seekSeconds}
            seekNonce={activeArtifact.seekNonce}
          />
        ) : activeArtifact.kind === "version" ? (
          <VersionArtifactView
            key={`${workbench?.project.id}/${activeArtifact.versionId}`}
            versionId={activeArtifact.versionId}
            initialStartSeconds={activeArtifact.startSeconds}
            initialEndSeconds={activeArtifact.endSeconds}
          />
        ) : activeArtifact.kind === "markdown" ? (
          <MarkdownArtifactView key={activeArtifact.id} id={activeArtifact.id} title={activeArtifact.title}
            subtitle={activeArtifact.subtitle} content={activeArtifact.content}
            frames={activeArtifact.frames} />
        ) : activeArtifact.kind === "asset" ? (
          <AssetArtifactView assetId={activeArtifact.assetId} />
        ) : activeArtifact.kind === "frame" ? (
          <FrameArtifactView
            key={activeArtifact.snapshotId}
            snapshotId={activeArtifact.snapshotId}
            title={activeArtifact.title}
          />
        ) : activeArtifact.kind === "skill" ? (
          <SkillArtifactView skillVersionId={activeArtifact.skillVersionId} />
        ) : (
          <AudioLibraryView initialKind={activeArtifact.section} />
        )}
      </div>
    </div>
  )

  if (mobile) {
    return (
      <Dialog
        open={isOpen}
        onOpenChange={(next) => {
          if (!next) closeWorkbench()
        }}
        title={
          activeArtifact
            ? resolveArtifactLabel(activeArtifact)
            : t("workbench.title")
        }
        closeLabel={t("workbench.close")}
        fullscreen
      >
        <div className="flex h-dvh w-full flex-col overflow-hidden bg-background">
          {paneContent}
        </div>
      </Dialog>
    )
  }

  return (
    <AnimatePresence initial={false}>
      {isOpen ? (
        <motion.aside
          key="studio-workbench-pane"
          data-slot="workbench-pane"
          aria-label={t("workbench.title")}
          initial={
            prefersReducedMotion ? { opacity: 1 } : { width: 0, opacity: 0 }
          }
          animate={
            prefersReducedMotion ? { width, opacity: 1 } : { width, opacity: 1 }
          }
          exit={
            prefersReducedMotion ? { opacity: 0 } : { width: 0, opacity: 0 }
          }
          transition={
            resizing || prefersReducedMotion
              ? { duration: 0 }
              : { type: "spring", stiffness: 420, damping: 36 }
          }
          style={{ width }}
          className="ui-as-panel relative flex min-h-0 shrink-0 flex-col overflow-hidden"
        >
          {/* Left-edge drag-resize handle */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={t("workbench.resizeHandle")}
            onPointerDown={onResizePointerDown}
            className={cn(
              "absolute inset-y-0 left-0 z-20 w-1.5 cursor-col-resize transition-colors",
              resizing ? "bg-foreground/20" : "hover:bg-foreground/15",
            )}
          />
          <div
            className="flex h-full min-h-0 w-full flex-col"
            style={{ minWidth: MIN_WIDTH }}
          >
            {paneContent}
          </div>
        </motion.aside>
      ) : null}
    </AnimatePresence>
  )
}
