import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { SegmentedControl } from "@/components/ui/segmented-control-clean"
import { Film, Pause, Play, Volume2, VolumeX } from "@/components/ui/icons"
import { cn } from "@/lib/utils"
import type { SocialPlatformId } from "@/lib/opsTypes"
import {
  formatSafeZonePct,
  getPlatformSafeZone,
  MOBILE_FEED_PLATFORMS,
  type SafeZonePreviewPlatform,
} from "@/lib/platformSafeZones"
import { PlatformIcon } from "@/components/publish/PlatformIcon"

export type PhonePreviewMode = "hud" | "zones" | "clean"

export interface PlatformSafeZoneOverlayProps {
  platform: SafeZonePreviewPlatform
  mode: PhonePreviewMode
  showGuides?: boolean
  /** Force horizontal player chrome when previewing landscape video on multi-orientation platforms (e.g. YouTube 16:9). */
  forceLandscapeChrome?: boolean
  title?: string
  body?: string
  tags?: string[]
  accountHandle?: string
  /** Smaller typography/spacing when rendered inside a compact phone bezel. */
  compact?: boolean
}

function isLandscapeAspect(aspectRatio?: string | null): boolean {
  if (!aspectRatio) return false
  const match = aspectRatio
    .trim()
    .match(/^(\d+(?:\.\d+)?)\s*[:/x×]\s*(\d+(?:\.\d+)?)$/i)
  if (!match) return false
  const w = Number(match[1])
  const h = Number(match[2])
  return Number.isFinite(w) && Number.isFinite(h) && w > h
}

function formatCaptionPreview(title?: string, body?: string, tags?: string[]): {
  headline: string
  snippet: string
  hashtags: string
} {
  const cleanTitle = (title ?? "").trim()
  const cleanBody = (body ?? "").trim()
  const headline = cleanTitle
  const snippet =
    cleanBody && cleanBody !== cleanTitle
      ? cleanBody.replace(/\s+/g, " ").slice(0, 84)
      : ""
  const hashtags = (tags ?? [])
    .map((tag) => tag.trim().replace(/^#+/, ""))
    .filter(Boolean)
    .slice(0, 4)
    .map((tag) => `#${tag}`)
    .join(" ")
  return { headline, snippet, hashtags }
}

/**
 * Pure platform HUD & safe-zone guide overlay.
 * Reusable both inside `<PlatformPhonePreview />` (Desktop Ops Publishing)
 * and directly atop the Studio Workbench Monitor `<video>`.
 */
export function PlatformSafeZoneOverlay({
  platform,
  mode,
  showGuides = false,
  forceLandscapeChrome = false,
  title,
  body,
  tags,
  accountHandle,
  compact = false,
}: PlatformSafeZoneOverlayProps) {
  const { t } = useTranslation()
  const spec = getPlatformSafeZone(platform)
  const { headline, snippet, hashtags } = formatCaptionPreview(title, body, tags)
  const handle = (accountHandle ?? "").trim() || spec.defaultHandle

  const renderHud = mode === "hud" && spec.hasFeedChrome
  const renderZones = mode === "zones" || (mode === "hud" && showGuides)

  if (!renderHud && !renderZones) return null

  const topPct = `${spec.topRatio * 100}%`
  const bottomPct = `${spec.bottomRatio * 100}%`
  const rightPct = `${spec.rightRatio * 100}%`
  const leftPct = `${spec.leftRatio * 100}%`
  const railTopPct = `${spec.rightRailStartY * 100}%`

  const isCn = platform === "douyin" || platform === "xiaohongshu" || platform === "channels" || platform === "bilibili"
  const isLandscapeChrome = forceLandscapeChrome || platform === "x" || platform === "bilibili"

  const actionItems =
    platform === "youtube"
      ? [
          { glyph: "▲", count: "12K" },
          { glyph: "▼", count: t("ops.phonePreview.dislikeShort") },
          { glyph: "◌", count: "482" },
          { glyph: "↗", count: t("ops.phonePreview.shareShort") },
        ]
      : platform === "xiaohongshu"
        ? [
            { glyph: "♡", count: "2.4k" },
            { glyph: "☆", count: "816" },
            { glyph: "◌", count: "194" },
          ]
        : platform === "channels"
          ? [
              { glyph: "↗", count: "620" },
              { glyph: "♡", count: "3.1k" },
              { glyph: "☆", count: "490" },
              { glyph: "◌", count: "185" },
            ]
          : [
              { glyph: "♥", count: isCn ? "1.8万" : "24.6K" },
              { glyph: "◌", count: isCn ? "432" : "618" },
              { glyph: "★", count: isCn ? "2640" : "3.9K" },
              { glyph: "↗", count: isCn ? "810" : "1.2K" },
            ]

  return (
    <div
      data-slot="platform-safe-zone-overlay"
      data-platform={platform}
      data-mode={mode}
      className="pointer-events-none absolute inset-0 z-20 overflow-hidden select-none"
    >
      {/* Safe-Zone Occlusion Heat Bands & Inner Safe Frame */}
      {renderZones ? (
        <div data-slot="safe-zone-guides" className="absolute inset-0">
          {/* Top chrome occlusion */}
          <div
            className="absolute inset-x-0 top-0 flex items-center justify-center border-b border-dashed border-amber-400/80 bg-amber-500/18"
            style={{ height: topPct }}
          >
            <span className="rounded bg-black/70 px-1.5 py-0.5 font-mono text-[9px] font-medium text-amber-200">
              {t("ops.phonePreview.zoneTop", { pct: formatSafeZonePct(spec.topRatio) })}
            </span>
          </div>

          {/* Bottom caption/nav occlusion */}
          <div
            className="absolute inset-x-0 bottom-0 flex items-center justify-center border-t border-dashed border-rose-400/85 bg-rose-500/20"
            style={{ height: bottomPct }}
          >
            <span className="rounded bg-black/70 px-1.5 py-0.5 font-mono text-[9px] font-medium text-rose-200">
              {t("ops.phonePreview.zoneBottom", { pct: formatSafeZonePct(spec.bottomRatio) })}
            </span>
          </div>

          {/* Right interaction rail occlusion */}
          {spec.rightRailStartY < 1 ? (
            <div
              className="absolute right-0 flex items-center justify-center border-l border-t border-dashed border-amber-400/80 bg-amber-500/18"
              style={{
                top: railTopPct,
                bottom: bottomPct,
                width: rightPct,
              }}
            >
              <span className="rotate-90 whitespace-nowrap rounded bg-black/70 px-1 py-0.5 font-mono text-[8px] font-medium text-amber-200">
                {formatSafeZonePct(spec.rightRatio)}
              </span>
            </div>
          ) : null}

          {/* Safe content box outline */}
          <div
            className="absolute border border-dashed border-emerald-400/75"
            style={{
              top: topPct,
              bottom: bottomPct,
              left: leftPct,
              right: spec.rightRailStartY < 1 ? rightPct : leftPct,
            }}
          >
            <span className="absolute top-1 left-1 rounded bg-emerald-950/75 px-1.5 py-0.5 font-mono text-[8px] font-medium text-emerald-200">
              {t("ops.phonePreview.zoneSafe")}
            </span>
          </div>
        </div>
      ) : null}

      {/* Authentic Per-Platform App HUD Mock */}
      {renderHud ? (
        <div
          data-slot="platform-hud-mock"
          className={cn(
            "absolute inset-0 flex flex-col justify-between text-white",
            compact ? "text-[10px]" : "text-xs",
          )}
        >
          {/* Top App Bar */}
          {!isLandscapeChrome ? (
            <div
              className={cn(
                "flex items-end justify-between bg-gradient-to-b from-black/55 via-black/20 to-transparent px-3 pb-1.5",
                compact && "pt-6",
              )}
              style={{ minHeight: topPct }}
            >
              {platform === "tiktok" ? (
                <div className="flex w-full items-center justify-center gap-3 font-semibold tracking-tight drop-shadow">
                  <span className="opacity-65">Following</span>
                  <span className="border-b-2 border-white pb-0.5">For You</span>
                </div>
              ) : platform === "douyin" ? (
                <div className="flex w-full items-center justify-center gap-3 font-medium drop-shadow">
                  <span className="opacity-65">同城</span>
                  <span className="opacity-65">关注</span>
                  <span className="border-b-2 border-white pb-0.5 font-semibold">推荐</span>
                </div>
              ) : platform === "instagram" ? (
                <div className="flex w-full items-center justify-between font-semibold drop-shadow">
                  <span className={compact ? "text-[11px]" : "text-sm"}>Reels</span>
                  <span className="opacity-85">◎</span>
                </div>
              ) : platform === "youtube" ? (
                <div className="flex w-full items-center justify-between font-semibold drop-shadow">
                  <span className={compact ? "text-[11px]" : "text-sm"}>Shorts</span>
                  <span className="opacity-85">⌕ · ⋮</span>
                </div>
              ) : platform === "xiaohongshu" ? (
                <div className="flex w-full items-center justify-between drop-shadow">
                  <span className="opacity-85">‹</span>
                  <span className="rounded-full bg-white/15 px-2 py-0.5 text-[9px] backdrop-blur-sm">
                    {handle}
                  </span>
                  <span className="opacity-85">↗</span>
                </div>
              ) : (
                <div className="flex w-full items-center justify-center gap-3 font-medium drop-shadow">
                  <span className="opacity-65">关注</span>
                  <span className="opacity-65">朋友</span>
                  <span className="border-b-2 border-white pb-0.5 font-semibold">推荐</span>
                </div>
              )}
            </div>
          ) : (
            <div className="flex items-center justify-between bg-gradient-to-b from-black/50 to-transparent px-3 py-2">
              <span className="font-semibold drop-shadow">{handle}</span>
              <span className="rounded bg-black/50 px-1.5 py-0.5 text-[9px] uppercase tracking-wider opacity-85">
                {platform === "x"
                  ? "X"
                  : platform === "bilibili"
                    ? "Bilibili"
                    : platform === "youtube"
                      ? "YouTube"
                      : t(`ops.platforms.${platform}`)}
              </span>
            </div>
          )}

          {/* Right Engagement Rail (vertical mobile feeds) */}
          {!isLandscapeChrome && spec.rightRailStartY < 1 ? (
            <div
              className="absolute right-1.5 flex flex-col items-center justify-end gap-2 pb-2"
              style={{
                top: railTopPct,
                bottom: bottomPct,
                width: rightPct,
              }}
            >
              {(platform === "tiktok" || platform === "douyin") ? (
                <div className="relative mb-0.5 flex size-6 items-center justify-center rounded-full border border-white/90 bg-zinc-800/90 text-[9px] font-semibold shadow">
                  R
                  <span className="absolute -bottom-1 flex size-3 items-center justify-center rounded-full bg-rose-500 text-[8px] font-bold">
                    +
                  </span>
                </div>
              ) : null}
              {actionItems.map((act, idx) => (
                <div key={idx} className="flex flex-col items-center leading-none drop-shadow">
                  <span className={cn("font-normal", compact ? "text-[13px]" : "text-base")}>
                    {act.glyph}
                  </span>
                  <span className="mt-0.5 text-[8px] font-medium opacity-90">{act.count}</span>
                </div>
              ))}
              {(platform === "tiktok" || platform === "douyin" || platform === "instagram") ? (
                <div className="mt-0.5 flex size-5 items-center justify-center rounded-full border border-white/40 bg-zinc-900/90 text-[8px]">
                  ♪
                </div>
              ) : null}
            </div>
          ) : null}

          {/* Bottom Caption + Metadata + Platform Nav Chrome */}
          <div
            className="flex flex-col justify-end bg-gradient-to-t from-black/80 via-black/45 to-transparent px-3 pb-2"
            style={{ minHeight: bottomPct }}
          >
            <div
              className="flex flex-col gap-0.5"
              style={{
                paddingRight: !isLandscapeChrome && spec.rightRailStartY < 1 ? rightPct : undefined,
              }}
            >
              <div className="flex items-center gap-1.5">
                <span className="truncate font-semibold drop-shadow">{handle}</span>
                {(platform === "instagram" || platform === "youtube") ? (
                  <span className="rounded border border-white/60 px-1.5 py-0.2 text-[8px] font-medium">
                    {platform === "youtube" ? "Subscribe" : "Follow"}
                  </span>
                ) : null}
              </div>

              {headline ? (
                <p className="line-clamp-2 font-medium leading-snug text-white/95 drop-shadow">
                  {headline}
                </p>
              ) : null}

              {snippet ? (
                <p className="line-clamp-1 leading-snug text-white/80 drop-shadow">
                  {snippet}
                </p>
              ) : null}

              {hashtags ? (
                <p className="truncate font-medium text-white/90 drop-shadow">
                  {hashtags}
                </p>
              ) : null}

              {spec.defaultAudioLabel ? (
                <div className="mt-0.5 flex items-center gap-1 truncate text-[9px] text-white/75">
                  <span>♪</span>
                  <span className="truncate">{spec.defaultAudioLabel}</span>
                </div>
              ) : null}
            </div>

            {/* Bottom nav indicator bar */}
            {!isLandscapeChrome ? (
              <div className="mt-2 flex items-center justify-between border-t border-white/15 pt-1.5 text-[8px] text-white/65">
                {platform === "xiaohongshu" ? (
                  <>
                    <span className="rounded-full bg-white/15 px-2.5 py-0.5 text-white/80">
                      说点什么...
                    </span>
                    <span>♡ · ☆ · ◌</span>
                  </>
                ) : (
                  <>
                    <span className="text-white">{isCn ? "首页" : "Home"}</span>
                    <span>{isCn ? "朋友" : "Explore"}</span>
                    <span className="rounded bg-white px-1.5 font-bold text-black">+</span>
                    <span>{isCn ? "消息" : "Inbox"}</span>
                    <span>{isCn ? "我" : "Me"}</span>
                  </>
                )}
              </div>
            ) : (
              <div className="mt-1.5 flex items-center gap-2 text-[8px] text-white/70">
                <div className="h-0.5 flex-1 overflow-hidden rounded-full bg-white/25">
                  <div className="h-full w-1/3 bg-white" />
                </div>
                <span className="tabular-nums">0:12 / 0:36</span>
              </div>
            )}
          </div>
        </div>
      ) : null}
    </div>
  )
}

export interface PlatformPhonePreviewProps {
  platform: SafeZonePreviewPlatform
  onPlatformChange?: (platform: SafeZonePreviewPlatform) => void
  /** Platforms offered in the quick pill strip (defaults to all mobile feed platforms + clean). */
  platforms?: readonly SafeZonePreviewPlatform[]
  videoUrl?: string | null
  posterUrl?: string | null
  videoFilename?: string | null
  aspectRatio?: string | null
  title?: string
  body?: string
  tags?: string[]
  accountHandle?: string
  className?: string
}

/**
 * Interactive mobile device mockup for Desktop Ops Publishing.
 * Plays the real staged video inside an authentic phone frame and live-overlays
 * the active platform's HUD chrome + live draft title/body/tags + safe-zone guides.
 */
export function PlatformPhonePreview({
  platform,
  onPlatformChange,
  platforms = MOBILE_FEED_PLATFORMS,
  videoUrl,
  posterUrl,
  videoFilename,
  aspectRatio,
  title,
  body,
  tags,
  accountHandle,
  className,
}: PlatformPhonePreviewProps) {
  const { t } = useTranslation()
  const [mode, setMode] = useState<PhonePreviewMode>("hud")
  const [showGuides, setShowGuides] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [muted, setMuted] = useState(true)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const spec = getPlatformSafeZone(platform)

  useEffect(() => {
    setPlaying(false)
  }, [videoUrl])

  const togglePlay = () => {
    const el = videoRef.current
    if (!el) return
    if (el.paused) {
      void el.play().catch(() => undefined)
    } else {
      el.pause()
    }
  }

  const toggleMute = () => {
    const el = videoRef.current
    if (!el) return
    const next = !muted
    el.muted = next
    setMuted(next)
  }

  const videoIsLandscape = isLandscapeAspect(aspectRatio)
  const supportsLandscape =
    spec.viewportAspect === "16/9" || platform === "youtube" || platform === "clean"
  const useLandscapeFrame =
    spec.viewportAspect === "16/9" ||
    (videoIsLandscape && (mode === "clean" || supportsLandscape))

  const screenAspectClass = useLandscapeFrame
    ? "aspect-video"
    : spec.viewportAspect === "3/4"
      ? "aspect-[3/4]"
      : "aspect-[9/16]"

  const isPhoneFrame = !useLandscapeFrame
  const switcherPlatforms = platforms.filter((pid) => pid !== "clean")

  return (
    <div
      data-slot="platform-phone-preview"
      className={cn("flex flex-col gap-2.5 rounded-lg bg-muted p-3", className)}
    >
      {/* Header & View Mode Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
          {platform !== "clean" ? (
            <PlatformIcon platform={platform as SocialPlatformId} className="size-3.5" />
          ) : null}
          <span>{t("ops.phonePreview.title")}</span>
        </div>

        <SegmentedControl<PhonePreviewMode>
          size="sm"
          variant="tray"
          value={mode}
          onChange={setMode}
          options={[
            { value: "hud", label: t("ops.phonePreview.modeHud") },
            { value: "zones", label: t("ops.phonePreview.modeZones") },
            { value: "clean", label: t("ops.phonePreview.modeClean") },
          ]}
        />
      </div>

      {/* Optional Platform Quick Switcher (excludes duplicate Clean pill) */}
      {onPlatformChange && switcherPlatforms.length > 1 ? (
        <div className="flex flex-wrap items-center gap-1">
          {switcherPlatforms.map((pid) => {
            const active = pid === platform
            return (
              <button
                key={pid}
                type="button"
                onClick={() => onPlatformChange(pid)}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs transition-colors",
                  active
                    ? "bg-background font-medium text-foreground"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground",
                )}
              >
                <PlatformIcon platform={pid as SocialPlatformId} className="size-3" />
                <span>{t(`ops.platforms.${pid}`)}</span>
              </button>
            )
          })}
        </div>
      ) : null}

      {/* Device Frame */}
      <div className="flex justify-center py-0.5">
        <div
          className={cn(
            "relative overflow-hidden bg-zinc-950 shadow-floating",
            isPhoneFrame
              ? "w-[196px] rounded-[26px] border-[4px] border-zinc-800"
              : "w-full rounded-lg border border-zinc-800",
          )}
        >
          {/* Phone status bar + Dynamic Island */}
          {isPhoneFrame ? (
            <div className="pointer-events-none absolute inset-x-0 top-1.5 z-30 flex items-center justify-between px-4 text-[9px] font-semibold text-white/90">
              <span>9:41</span>
              <div className="h-3.5 w-14 rounded-full border border-white/10 bg-black/95" />
              <span className="tracking-tighter">5G</span>
            </div>
          ) : null}

          {/* Screen Viewport */}
          <div className={cn("relative w-full overflow-hidden bg-black", screenAspectClass)}>
            {videoUrl ? (
              <video
                ref={videoRef}
                src={videoUrl}
                poster={posterUrl ?? undefined}
                preload="metadata"
                playsInline
                loop
                muted={muted}
                onLoadedMetadata={(e) => {
                  const el = e.currentTarget
                  if (!playing && !posterUrl && Number.isFinite(el.duration) && el.duration > 0.6 && el.currentTime === 0) {
                    el.currentTime = Math.min(0.6, el.duration * 0.1)
                  }
                }}
                onClick={togglePlay}
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                className="h-full w-full cursor-pointer object-contain"
              />
            ) : (
              <div
                className={cn(
                  "flex h-full w-full flex-col items-center justify-center gap-2 bg-gradient-to-b from-zinc-900 via-zinc-950 to-black px-5 text-center text-white/75",
                  isPhoneFrame ? "pb-24 pt-8" : "pb-16 pt-6",
                )}
              >
                <Film className="size-6 opacity-55" />
                <p className="line-clamp-2 text-[11px] font-medium text-white/85">
                  {videoFilename || t("ops.phonePreview.noVideoPlaceholder")}
                </p>
                {aspectRatio ? (
                  <span className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[10px] text-white/70">
                    {aspectRatio}
                  </span>
                ) : null}
              </div>
            )}

            {/* Live HUD / Safe-Zone Overlay */}
            <PlatformSafeZoneOverlay
              platform={platform}
              mode={mode}
              showGuides={showGuides}
              forceLandscapeChrome={useLandscapeFrame}
              title={title}
              body={body}
              tags={tags}
              accountHandle={accountHandle}
              compact
            />

            {/* Minimal playback controls when a playable videoUrl is loaded */}
            {videoUrl ? (
              <div
                className={cn(
                  "absolute right-2 z-30 flex items-center gap-1",
                  isPhoneFrame ? "top-7" : "top-2",
                )}
              >
                <button
                  type="button"
                  aria-label={playing ? t("workbench.player.pause") : t("workbench.player.play")}
                  onClick={togglePlay}
                  className="flex size-6 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur-sm transition hover:bg-black/80"
                >
                  {playing ? <Pause className="size-3" /> : <Play className="size-3" />}
                </button>
                <button
                  type="button"
                  aria-label={muted ? "Unmute" : "Mute"}
                  onClick={toggleMute}
                  className="flex size-6 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur-sm transition hover:bg-black/80"
                >
                  {muted ? <VolumeX className="size-3" /> : <Volume2 className="size-3" />}
                </button>
              </div>
            ) : null}
          </div>

          {/* Phone Home Indicator */}
          {isPhoneFrame ? (
            <div className="pointer-events-none absolute inset-x-0 bottom-1 z-30 flex justify-center">
              <div className="h-1 w-16 rounded-full bg-white/50" />
            </div>
          ) : null}
        </div>
      </div>

      {/* Safe-Zone Telemetry & Guide Toggle Footer */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span className="tabular-nums">
          {spec.hasFeedChrome
            ? t("ops.phonePreview.telemetryMargins", {
                top: formatSafeZonePct(spec.topRatio),
                bottom: formatSafeZonePct(spec.bottomRatio),
                right: formatSafeZonePct(spec.rightRatio),
              })
            : t("ops.phonePreview.telemetryClean")}
        </span>
        {mode === "hud" && spec.hasFeedChrome ? (
          <button
            type="button"
            onClick={() => setShowGuides((v) => !v)}
            className={cn(
              "rounded px-1.5 py-0.5 text-[11px] transition-colors",
              showGuides
                ? "bg-foreground/10 font-medium text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {showGuides
              ? t("ops.phonePreview.hideGuides")
              : t("ops.phonePreview.showGuides")}
          </button>
        ) : null}
      </div>
    </div>
  )
}
