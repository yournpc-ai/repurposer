import type { SocialPlatformId } from "./opsTypes"

export type SafeZonePreviewPlatform = SocialPlatformId | "clean"

export interface PlatformSafeZoneSpec {
  id: SafeZonePreviewPlatform
  /** Backend `safe_zone_profile` ID corresponding to this platform. */
  backendProfile:
    | "clean"
    | "tiktok"
    | "instagram_reels"
    | "youtube_shorts"
    | "douyin"
    | "xiaohongshu"
    | "channels"
    | "auto"
  /** Default viewport aspect ratio for the phone/card preview shell. */
  viewportAspect: "9/16" | "3/4" | "16/9"
  /** Normalized HUD occlusion margins [0..1] over the frame. */
  topRatio: number
  bottomRatio: number
  rightRatio: number
  leftRatio: number
  /** Vertical start [0..1] of the right-side engagement action rail. */
  rightRailStartY: number
  /** Whether the platform renders persistent mobile feed chrome over the frame. */
  hasFeedChrome: boolean
  /** Default handle fallback shown when no profile name is provided. */
  defaultHandle: string
  /** Audio/music ticker label shown in bottom HUD. */
  defaultAudioLabel: string
}

export const PLATFORM_SAFE_ZONES: Record<SafeZonePreviewPlatform, PlatformSafeZoneSpec> = {
  tiktok: {
    id: "tiktok",
    backendProfile: "tiktok",
    viewportAspect: "9/16",
    topRatio: 0.115,
    bottomRatio: 0.24,
    rightRatio: 0.15,
    leftRatio: 0.05,
    rightRailStartY: 0.44,
    hasFeedChrome: true,
    defaultHandle: "@rookie.studio",
    defaultAudioLabel: "Original sound - rookie.studio",
  },
  instagram: {
    id: "instagram",
    backendProfile: "instagram_reels",
    viewportAspect: "9/16",
    topRatio: 0.11,
    bottomRatio: 0.22,
    rightRatio: 0.14,
    leftRatio: 0.05,
    rightRailStartY: 0.50,
    hasFeedChrome: true,
    defaultHandle: "rookie.studio",
    defaultAudioLabel: "Original audio",
  },
  youtube: {
    id: "youtube",
    backendProfile: "youtube_shorts",
    viewportAspect: "9/16",
    topRatio: 0.10,
    bottomRatio: 0.21,
    rightRatio: 0.14,
    leftRatio: 0.05,
    rightRailStartY: 0.48,
    hasFeedChrome: true,
    defaultHandle: "@rookiestudio",
    defaultAudioLabel: "Original audio",
  },
  douyin: {
    id: "douyin",
    backendProfile: "douyin",
    viewportAspect: "9/16",
    topRatio: 0.12,
    bottomRatio: 0.24,
    rightRatio: 0.16,
    leftRatio: 0.05,
    rightRailStartY: 0.44,
    hasFeedChrome: true,
    defaultHandle: "@Rookie创作室",
    defaultAudioLabel: "原创原声 · Rookie创作室",
  },
  xiaohongshu: {
    id: "xiaohongshu",
    backendProfile: "xiaohongshu",
    viewportAspect: "3/4",
    topRatio: 0.10,
    bottomRatio: 0.17,
    rightRatio: 0.13,
    leftRatio: 0.05,
    rightRailStartY: 0.54,
    hasFeedChrome: true,
    defaultHandle: "Rookie创作室",
    defaultAudioLabel: "笔记原声",
  },
  channels: {
    id: "channels",
    backendProfile: "channels",
    viewportAspect: "9/16",
    topRatio: 0.10,
    bottomRatio: 0.21,
    rightRatio: 0.14,
    leftRatio: 0.05,
    rightRailStartY: 0.52,
    hasFeedChrome: true,
    defaultHandle: "Rookie创作室",
    defaultAudioLabel: "原声",
  },
  x: {
    id: "x",
    backendProfile: "clean",
    viewportAspect: "16/9",
    topRatio: 0.05,
    bottomRatio: 0.14,
    rightRatio: 0.05,
    leftRatio: 0.05,
    rightRailStartY: 1,
    hasFeedChrome: true,
    defaultHandle: "@rookiestudio",
    defaultAudioLabel: "",
  },
  bilibili: {
    id: "bilibili",
    backendProfile: "clean",
    viewportAspect: "16/9",
    topRatio: 0.06,
    bottomRatio: 0.13,
    rightRatio: 0.05,
    leftRatio: 0.05,
    rightRailStartY: 1,
    hasFeedChrome: true,
    defaultHandle: "Rookie创作室",
    defaultAudioLabel: "",
  },
  clean: {
    id: "clean",
    backendProfile: "clean",
    viewportAspect: "9/16",
    topRatio: 0.055,
    bottomRatio: 0.06,
    rightRatio: 0.055,
    leftRatio: 0.055,
    rightRailStartY: 1,
    hasFeedChrome: false,
    defaultHandle: "",
    defaultAudioLabel: "",
  },
}

export const MOBILE_FEED_PLATFORMS: readonly SafeZonePreviewPlatform[] = [
  "tiktok",
  "instagram",
  "youtube",
  "douyin",
  "xiaohongshu",
  "channels",
  "clean",
]

export function getPlatformSafeZone(platform: SafeZonePreviewPlatform): PlatformSafeZoneSpec {
  return PLATFORM_SAFE_ZONES[platform] ?? PLATFORM_SAFE_ZONES.clean
}

export function formatSafeZonePct(ratio: number): string {
  return `${Math.round(ratio * 100)}%`
}
