import { useId } from "react"

import type { ChannelPlatform } from "@/lib/types"
import { cn } from "@/lib/utils"

export type KnownPlatformId =
  | "youtube"
  | "x"
  | "tiktok"
  | "instagram"
  | "xiaohongshu"
  | "douyin"
  | "bilibili"
  | "channels"
  | "linkedin"
  | "reddit"
  | "producthunt"
  | "hackernews"
  | "github"
  | "discord"
  | "threads"
  | "facebook"
  | "wechat"

export const PLATFORM_LABELS: Record<ChannelPlatform, string> = {
  linkedin: "LinkedIn",
  tiktok: "TikTok",
}

/** Normalize canonical IDs or free-text platform names (e.g. "Product Hunt", "r/SaaS", "小红书"). */
export function normalizePlatformId(
  platform: string | null | undefined,
): KnownPlatformId | null {
  if (!platform) return null
  const raw = platform.trim().toLowerCase()
  if (!raw) return null

  if (raw === "youtube" || raw.includes("youtube") || raw === "yt") return "youtube"
  if (raw === "x" || raw === "twitter" || raw.startsWith("x ") || raw.includes("x/") || raw.includes("twitter")) {
    return "x"
  }
  if (raw === "tiktok" || raw.includes("tiktok")) return "tiktok"
  if (raw === "instagram" || raw.includes("instagram") || raw === "ig" || raw.includes("reels")) {
    return "instagram"
  }
  if (
    raw === "xiaohongshu" ||
    raw.includes("xiaohongshu") ||
    raw.includes("rednote") ||
    raw.includes("小红书") ||
    raw === "xhs"
  ) {
    return "xiaohongshu"
  }
  if (raw === "douyin" || raw.includes("douyin") || raw.includes("抖音")) return "douyin"
  if (raw === "bilibili" || raw.includes("bilibili") || raw.includes("b站") || raw.includes("哔哩")) {
    return "bilibili"
  }
  if (
    raw === "channels" ||
    raw.includes("wechat channels") ||
    raw.includes("weixin channels") ||
    raw.includes("视频号")
  ) {
    return "channels"
  }
  if (raw === "linkedin" || raw.includes("linkedin")) return "linkedin"
  if (raw === "reddit" || raw.includes("reddit") || raw.startsWith("r/")) return "reddit"
  if (raw === "producthunt" || raw.includes("product hunt") || raw.includes("producthunt") || raw === "ph") {
    return "producthunt"
  }
  if (
    raw === "hackernews" ||
    raw.includes("hacker news") ||
    raw.includes("hackernews") ||
    raw === "hn" ||
    raw.includes("ycombinator")
  ) {
    return "hackernews"
  }
  if (raw === "github" || raw.includes("github")) return "github"
  if (raw === "discord" || raw.includes("discord")) return "discord"
  if (raw === "threads" || raw.includes("threads")) return "threads"
  if (raw === "facebook" || raw.includes("facebook") || raw === "fb") return "facebook"
  if (raw === "wechat" || raw.includes("wechat") || raw.includes("微信")) return "wechat"

  return null
}

function YouTubeMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M23.5 6.19a3.02 3.02 0 0 0-2.12-2.14C19.5 3.55 12 3.55 12 3.55s-7.5 0-9.38.5A3.02 3.02 0 0 0 .5 6.19 31.6 31.6 0 0 0 0 12a31.6 31.6 0 0 0 .5 5.81 3.02 3.02 0 0 0 2.12 2.14c1.88.5 9.38.5 9.38.5s7.5 0 9.38-.5a3.02 3.02 0 0 0 2.12-2.14A31.6 31.6 0 0 0 24 12a31.6 31.6 0 0 0-.5-5.81Z"
        fill="#FF0033"
      />
      <path d="M9.6 15.62V8.38L15.88 12 9.6 15.62Z" fill="#FFFFFF" />
    </svg>
  )
}

function XMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24h-6.657l-5.214-6.817-5.966 6.817H1.68l7.73-8.835L1.254 2.25h6.826l4.713 6.231 5.451-6.231Zm-1.161 17.52h1.833L7.084 4.126H5.117L17.083 19.77Z" />
    </svg>
  )
}

const TIKTOK_NOTE_PATH =
  "M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-5.2 1.74 2.89 2.89 0 0 1 2.31-4.64 2.93 2.93 0 0 1 .88.13V9.4a6.84 6.84 0 0 0-1-.05A6.33 6.33 0 0 0 5 20.1a6.34 6.34 0 0 0 10.86-4.43v-7a8.16 8.16 0 0 0 4.77 1.52v-3.4a4.85 4.85 0 0 1-1-.1z"

function TikTokMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path d={TIKTOK_NOTE_PATH} transform="translate(-0.7 -0.55)" fill="#25F4EE" />
      <path d={TIKTOK_NOTE_PATH} transform="translate(0.7 0.55)" fill="#FE2C55" />
      <path d={TIKTOK_NOTE_PATH} fill="currentColor" />
    </svg>
  )
}

function DouyinMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <rect x="1" y="1" width="22" height="22" rx="5.5" fill="#161823" stroke="rgba(255,255,255,0.14)" strokeWidth="0.9" />
      <g transform="translate(3.1 2.7) scale(0.75)">
        <path d={TIKTOK_NOTE_PATH} transform="translate(-0.85 -0.6)" fill="#25F4EE" />
        <path d={TIKTOK_NOTE_PATH} transform="translate(0.85 0.65)" fill="#FE2C55" />
        <path d={TIKTOK_NOTE_PATH} fill="#FFFFFF" />
      </g>
    </svg>
  )
}

function InstagramMark({ className }: { className?: string }) {
  const uid = useId().replace(/:/g, "")
  const gradId = `ig-${uid}`
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <defs>
        <radialGradient id={gradId} cx="30%" cy="107%" r="150%">
          <stop offset="0%" stopColor="#FDF497" />
          <stop offset="8%" stopColor="#FDF497" />
          <stop offset="45%" stopColor="#FD5949" />
          <stop offset="68%" stopColor="#D6249F" />
          <stop offset="100%" stopColor="#285AEB" />
        </radialGradient>
      </defs>
      <rect x="1.5" y="1.5" width="21" height="21" rx="6" fill={`url(#${gradId})`} />
      <rect x="5.6" y="5.6" width="12.8" height="12.8" rx="3.7" stroke="#FFFFFF" strokeWidth="1.75" />
      <circle cx="12" cy="12" r="3.1" stroke="#FFFFFF" strokeWidth="1.75" />
      <circle cx="16.15" cy="7.85" r="1.05" fill="#FFFFFF" />
    </svg>
  )
}

function XiaohongshuMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <rect x="1" y="1" width="22" height="22" rx="5.5" fill="#FF2442" />
      <text
        x="12"
        y="15.3"
        textAnchor="middle"
        fill="#FFFFFF"
        fontSize="6.7"
        fontWeight="800"
        fontFamily="'PingFang SC', 'Noto Sans SC', system-ui, sans-serif"
        letterSpacing="-0.3"
      >
        小红书
      </text>
    </svg>
  )
}

function BilibiliMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M7.5 3.3 10.2 6m6.3-2.7L13.8 6"
        stroke="#00A1D6"
        strokeWidth="1.85"
        strokeLinecap="round"
      />
      <rect x="2.2" y="6.1" width="19.6" height="14.2" rx="3.8" fill="#00A1D6" />
      <rect x="4.5" y="8.4" width="15" height="9.6" rx="2.1" fill="#FFFFFF" />
      <path
        d="M8.1 11.4v2.6m7.8-2.6v2.6"
        stroke="#00A1D6"
        strokeWidth="2.1"
        strokeLinecap="round"
      />
      <path
        d="M10.4 15.4c.55.55 1.15.75 1.6.75s1.05-.2 1.6-.75"
        stroke="#00A1D6"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
    </svg>
  )
}

/** Official WeChat Channels (微信视频号) golden-orange swirling ribbon mark. */
function WeChatChannelsMark({ className }: { className?: string }) {
  const uid = useId().replace(/:/g, "")
  const gradId = `wxch-${uid}`
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <defs>
        <linearGradient id={gradId} x1="2" y1="3" x2="22" y2="21" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFB627" />
          <stop offset="100%" stopColor="#FA8C16" />
        </linearGradient>
      </defs>
      <path
        d="M12.1 11.9C10.5 7.2 7.2 4.6 4.7 5.7c-2.2 1-2.5 4.4-.5 7.4 1.6 2.4 4.5 3.8 6.8 2.4 1-.6 1.5-1.6 1.1-3.6Zm-.2.2c1.6 4.7 4.9 7.3 7.4 6.2 2.2-1 2.5-4.4.5-7.4-1.6-2.4-4.5-3.8-6.8-2.4-1 .6-1.5 1.6-1.1 3.6Z"
        stroke={`url(#${gradId})`}
        strokeWidth="2.15"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function LinkedInMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <rect x="1.5" y="1.5" width="21" height="21" rx="4" fill="#0A66C2" />
      <path
        d="M7.2 9.8v7.4M7.2 6.8v.1M11.1 17.2v-7.4m0 2.6c.45-1.45 1.65-2.6 3.25-2.6 1.9 0 2.95 1.25 2.95 3.25v4.15"
        stroke="#FFFFFF"
        strokeWidth="2.15"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function RedditMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <circle cx="12" cy="12" r="10.8" fill="#FF4500" />
      <path
        d="M19.2 12.1a1.55 1.55 0 0 0-2.62-1.12 7.6 7.6 0 0 0-4.15-1.32l.71-3.33 2.31.49a1.1 1.1 0 1 0 .18-.85l-2.74-.58a.44.44 0 0 0-.52.34l-.8 3.74a7.6 7.6 0 0 0-4.2 1.32 1.55 1.55 0 1 0-1.71 2.52 3.1 3.1 0 0 0-.04.47c0 2.41 2.81 4.36 6.28 4.36s6.28-1.95 6.28-4.36a3.1 3.1 0 0 0-.04-.47 1.55 1.55 0 0 0 1.04-1.21Z"
        fill="#FFFFFF"
      />
      <circle cx="9.6" cy="13.1" r="1.05" fill="#FF4500" />
      <circle cx="14.4" cy="13.1" r="1.05" fill="#FF4500" />
      <path
        d="M9.6 15.8c.72.52 1.56.76 2.4.76s1.68-.24 2.4-.76"
        stroke="#FF4500"
        strokeWidth="1.05"
        strokeLinecap="round"
      />
    </svg>
  )
}

function ProductHuntMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <circle cx="12" cy="12" r="10.8" fill="#DA552F" />
      <path
        d="M9.4 17V7.4h3.95a2.95 2.95 0 0 1 0 5.9H9.4"
        stroke="#FFFFFF"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function HackerNewsMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <rect x="1.5" y="1.5" width="21" height="21" rx="4" fill="#FF6600" />
      <path
        d="m7.6 6.8 4.4 6.4 4.4-6.4M12 13.2v4.6"
        stroke="#FFFFFF"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function GitHubMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.55 0-.27-.01-1.17-.02-2.12-3.2.7-3.88-1.36-3.88-1.36-.52-1.33-1.28-1.69-1.28-1.69-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.68 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.16-1.18 3.16-1.18.63 1.59.23 2.76.12 3.05.74.81 1.19 1.83 1.19 3.09 0 4.41-2.69 5.39-5.26 5.67.42.36.79 1.07.79 2.15 0 1.55-.01 2.8-.01 3.18 0 .31.21.67.8.55A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
    </svg>
  )
}

function DiscordMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M20.32 4.37a19.8 19.8 0 0 0-4.89-1.52.07.07 0 0 0-.08.04c-.21.38-.44.87-.61 1.25a18.3 18.3 0 0 0-5.48 0c-.17-.39-.41-.87-.62-1.25a.08.08 0 0 0-.08-.04A19.7 19.7 0 0 0 3.67 4.37a.07.07 0 0 0-.03.03C.53 9.05-.32 13.58.1 18.06a.08.08 0 0 0 .03.06 19.9 19.9 0 0 0 5.99 3.03.08.08 0 0 0 .08-.03c.46-.63.87-1.3 1.23-2a.08.08 0 0 0-.04-.1 13.1 13.1 0 0 1-1.87-.89.08.08 0 0 1-.01-.13c.13-.09.25-.19.37-.29a.07.07 0 0 1 .08-.01c3.93 1.79 8.18 1.79 12.06 0a.07.07 0 0 1 .08.01c.12.1.25.2.37.29a.08.08 0 0 1 0 .13c-.6.35-1.23.65-1.88.89a.08.08 0 0 0-.04.11c.36.7.77 1.36 1.23 1.99a.08.08 0 0 0 .08.03 19.8 19.8 0 0 0 6-3.03.08.08 0 0 0 .03-.06c.5-5.18-.84-9.67-3.55-13.66a.06.06 0 0 0-.03-.03ZM8.02 15.33c-1.18 0-2.16-1.09-2.16-2.42 0-1.33.96-2.42 2.16-2.42 1.21 0 2.18 1.1 2.16 2.42 0 1.33-.96 2.42-2.16 2.42Zm7.98 0c-1.18 0-2.16-1.09-2.16-2.42 0-1.33.96-2.42 2.16-2.42 1.21 0 2.18 1.1 2.16 2.42 0 1.33-.95 2.42-2.16 2.42Z"
        fill="#5865F2"
      />
    </svg>
  )
}

function ThreadsMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M16.5 11.4c-.3-3.6-2.3-5.3-5.2-5.3-2.9 0-5.1 2.2-5.1 5.9 0 3.7 2.2 5.9 5.5 5.9 2.3 0 4.1-.9 5.1-2.5" />
      <path d="M16.4 12.1c-.4 2.1-1.9 3.2-3.9 3.2-1.8 0-3-1-3-2.5 0-1.6 1.4-2.6 3.7-2.6 1.2 0 2.3.3 3.2.8 1.4.8 2.2 2.1 2.2 3.8 0 3.4-2.8 5.7-6.8 5.7-4.7 0-8.1-3.3-8.1-8.5S7.1 3.5 12 3.5c4.2 0 7.2 2.3 7.9 6" />
    </svg>
  )
}

function FacebookMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <circle cx="12" cy="12" r="10.8" fill="#1877F2" />
      <path
        d="M15.4 12.8l.45-2.9h-2.8V8c0-.8.39-1.58 1.64-1.58h1.27V3.95s-1.15-.2-2.25-.2c-2.3 0-3.8 1.39-3.8 3.91V9.9H7.35v2.9h2.56v7.05a10.9 10.9 0 0 0 3.14 0V12.8h2.35Z"
        fill="#FFFFFF"
      />
    </svg>
  )
}

function WeChatMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M9.4 4.2C5.2 4.2 1.8 7 1.8 10.5c0 2 1.1 3.7 2.8 4.9l-.7 2.1 2.4-1.2c1 .3 2 .5 3.1.5.3 0 .6 0 .9-.05-.2-.6-.3-1.2-.3-1.9 0-3.2 2.9-5.8 6.6-5.8.3 0 .6 0 .9.05C16.8 6.3 13.4 4.2 9.4 4.2Z"
        fill="#07C160"
      />
      <path
        d="M22.2 14.8c0-2.9-2.8-5.2-6.2-5.2s-6.2 2.3-6.2 5.2 2.8 5.2 6.2 5.2c.8 0 1.6-.15 2.4-.4l2 1-.6-1.7c1.5-1 2.4-2.5 2.4-4.1Z"
        fill="#07C160"
      />
      <circle cx="7" cy="9.4" r="0.9" fill="#FFFFFF" />
      <circle cx="11.4" cy="9.4" r="0.9" fill="#FFFFFF" />
      <circle cx="14" cy="14" r="0.8" fill="#FFFFFF" />
      <circle cx="17.8" cy="14" r="0.8" fill="#FFFFFF" />
    </svg>
  )
}

export function PlatformIcon({
  platform,
  className = "size-4 shrink-0",
}: {
  platform: ChannelPlatform | string | null | undefined
  className?: string
}) {
  const id = normalizePlatformId(platform)
  const cls = cn("shrink-0", className)
  switch (id) {
    case "youtube":
      return <YouTubeMark className={cls} />
    case "x":
      return <XMark className={cls} />
    case "tiktok":
      return <TikTokMark className={cls} />
    case "instagram":
      return <InstagramMark className={cls} />
    case "xiaohongshu":
      return <XiaohongshuMark className={cls} />
    case "douyin":
      return <DouyinMark className={cls} />
    case "bilibili":
      return <BilibiliMark className={cls} />
    case "channels":
      return <WeChatChannelsMark className={cls} />
    case "linkedin":
      return <LinkedInMark className={cls} />
    case "reddit":
      return <RedditMark className={cls} />
    case "producthunt":
      return <ProductHuntMark className={cls} />
    case "hackernews":
      return <HackerNewsMark className={cls} />
    case "github":
      return <GitHubMark className={cls} />
    case "discord":
      return <DiscordMark className={cls} />
    case "threads":
      return <ThreadsMark className={cls} />
    case "facebook":
      return <FacebookMark className={cls} />
    case "wechat":
      return <WeChatMark className={cls} />
    default:
      return null
  }
}

/**
 * Uniform rounded-square platform tile used in Creator Ops cards, tables,
 * inspectors, and community lead rows. Renders the real platform brand icon
 * with optical alignment, falling back to a short monogram only for unrecognized
 * custom platform names.
 */
export function PlatformTile({
  platform,
  fallback,
  size = "md",
  className,
}: {
  platform: string | null | undefined
  fallback?: string
  size?: "sm" | "md"
  className?: string
}) {
  const known = normalizePlatformId(platform)
  if (known) {
    return (
      <PlatformIcon
        platform={known}
        className={cn(size === "sm" ? "size-3.5" : "size-4", className)}
      />
    )
  }
  const monogram = (fallback || platform || "?").trim().slice(0, 2).toUpperCase()
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid shrink-0 place-items-center rounded-[4px] bg-foreground/[0.06] text-[9px] font-semibold tracking-tight text-muted-foreground",
        size === "sm" ? "size-3.5" : "size-4",
        className,
      )}
    >
      {monogram}
    </span>
  )
}
