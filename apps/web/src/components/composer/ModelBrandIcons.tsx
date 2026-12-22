import { useId } from "react"

import { LogoMark } from "@/components/LogoMark"
import { ClaudeMark, OpenAiMark } from "@/components/settings/AgentBrandIcons"
import { cn } from "@/lib/utils"

export type ModelBrand =
  | "gemini"
  | "claude"
  | "openai"
  | "deepseek"
  | "minimax"
  | "seedance"
  | "rookie"
  | "antigravity"
  | "generic"

export function detectModelBrand(
  modelOrName?: string | null,
  providerHint?: string | null,
): ModelBrand {
  const text = (modelOrName ?? "").toLowerCase()
  const provider = (providerHint ?? "").toLowerCase()

  if (
    text.includes("gemini") ||
    /\b(neon|carbon|helium|hydrogen)\b/.test(text)
  ) {
    return "gemini"
  }
  if (
    text.includes("claude") ||
    text.includes("anthropic") ||
    /\b(opus|sonnet|haiku)\b/.test(text)
  ) {
    return "claude"
  }
  if (
    text.includes("openai") ||
    text.includes("gpt") ||
    text.includes("chatgpt") ||
    text.includes("codex") ||
    /(?:^|[:/ -])o[134](?:$|[- ])/.test(text)
  ) {
    return "openai"
  }
  if (text.includes("deepseek")) {
    return "deepseek"
  }
  if (text.includes("minimax")) {
    return "minimax"
  }
  if (text.includes("seedance") || text.includes("bytedance")) {
    return "seedance"
  }
  if (
    text.includes("minimal-underscore") ||
    text.includes("faster-whisper") ||
    text.includes("whisper") ||
    text.includes("rookie")
  ) {
    return "rookie"
  }
  if (text.includes("orchestrator") || text.includes("antigravity")) {
    return "antigravity"
  }

  // Fallback to explicit provider hint when model string is generic (e.g. "default")
  if (provider === "gemini" || provider === "google") return "gemini"
  if (provider === "anthropic" || provider === "claude-code" || provider === "claude") return "claude"
  if (provider === "openai") return "openai"
  if (provider === "deepseek") return "deepseek"
  if (provider === "minimax") return "minimax"
  if (provider === "seedance" || provider === "bytedance") return "seedance"
  if (provider === "rookie" || provider === "programmatic" || provider === "self-hosted") return "rookie"
  if (provider === "agy" || provider === "antigravity") return "antigravity"

  return "generic"
}

interface IconProps {
  className?: string
}

/** Authentic 4-color Google Gemini sparkle mark. */
export function GeminiBrandMark({ className }: IconProps) {
  const uid = useId().replace(/:/g, "")
  const blueId = `gem-b-${uid}`
  const redId = `gem-r-${uid}`
  const yellowId = `gem-y-${uid}`
  const greenId = `gem-g-${uid}`
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      className={cn("size-3.5 shrink-0", className)}
      aria-hidden="true"
    >
      <defs>
        <radialGradient id={blueId} cx="80%" cy="50%" r="65%">
          <stop offset="0%" stopColor="#4285F4" />
          <stop offset="100%" stopColor="#4285F4" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={redId} cx="50%" cy="18%" r="60%">
          <stop offset="0%" stopColor="#EA4335" />
          <stop offset="100%" stopColor="#EA4335" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={yellowId} cx="18%" cy="50%" r="62%">
          <stop offset="0%" stopColor="#FBBC05" />
          <stop offset="100%" stopColor="#FBBC05" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={greenId} cx="50%" cy="84%" r="60%">
          <stop offset="0%" stopColor="#34A853" />
          <stop offset="100%" stopColor="#34A853" stopOpacity="0" />
        </radialGradient>
      </defs>
      <path
        d="M12 1.5C12.35 7.45 16.55 11.65 22.5 12C16.55 12.35 12.35 16.55 12 22.5C11.65 16.55 7.45 12.35 1.5 12C7.45 11.65 11.65 7.45 12 1.5Z"
        fill="#4285F4"
      />
      <path
        d="M12 1.5C12.35 7.45 16.55 11.65 22.5 12C16.55 12.35 12.35 16.55 12 22.5C11.65 16.55 7.45 12.35 1.5 12C7.45 11.65 11.65 7.45 12 1.5Z"
        fill={`url(#${redId})`}
      />
      <path
        d="M12 1.5C12.35 7.45 16.55 11.65 22.5 12C16.55 12.35 12.35 16.55 12 22.5C11.65 16.55 7.45 12.35 1.5 12C7.45 11.65 11.65 7.45 12 1.5Z"
        fill={`url(#${yellowId})`}
      />
      <path
        d="M12 1.5C12.35 7.45 16.55 11.65 22.5 12C16.55 12.35 12.35 16.55 12 22.5C11.65 16.55 7.45 12.35 1.5 12C7.45 11.65 11.65 7.45 12 1.5Z"
        fill={`url(#${greenId})`}
      />
      <path
        d="M12 1.5C12.35 7.45 16.55 11.65 22.5 12C16.55 12.35 12.35 16.55 12 22.5C11.65 16.55 7.45 12.35 1.5 12C7.45 11.65 11.65 7.45 12 1.5Z"
        fill={`url(#${blueId})`}
      />
    </svg>
  )
}

/** Authentic Anthropic Claude coral sunburst mark. */
export function ClaudeBrandMark({ className }: IconProps) {
  return <ClaudeMark className={cn("size-3.5 shrink-0 text-[#D97757]", className)} />
}

/** Official OpenAI blossom mark (adaptive light/dark contrast). */
export function OpenAiBrandMark({ className }: IconProps) {
  return <OpenAiMark className={cn("size-3.5 shrink-0 text-foreground", className)} />
}

/** DeepSeek royal-blue whale mark. */
export function DeepSeekBrandMark({ className }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      className={cn("size-3.5 shrink-0", className)}
      aria-hidden="true"
    >
      <path
        fill="#4D6BFE"
        d="M21.45 7.62c-.48-.28-1.08-.1-1.64.26-.46.3-.84.72-1.14 1.1-.66-1.94-2.32-3.44-4.56-4.12-2.74-.82-6.16-.36-8.48 1.58-.56-.74-1.46-1.26-2.46-1.22-.34.02-.56.34-.44.66.44 1.18.92 2.22.54 3.44-.74 1.38-1.02 3.06-.58 4.74.98 3.68 4.84 6.18 9.06 5.9 3.66-.24 6.82-2.44 7.98-5.76.54-1.56.66-3.16.4-4.54.52-.54 1.12-.84 1.54-1.06.38-.2.42-.72-.22-.98ZM9.62 12.92c-.68 0-1.24-.56-1.24-1.24s.56-1.24 1.24-1.24 1.24.56 1.24 1.24-.56 1.24-1.24 1.24Zm5.24 4.18c-1.88.58-3.98.08-5.34-1.18-.28-.26-.04-.72.32-.64 1.24.28 2.68.18 3.88-.34.92-.4 1.72-1.02 2.28-1.8.24-.34.76-.08.66.32-.32 1.48-1.02 3.4-1.8 3.64Z"
      />
    </svg>
  )
}

/** MiniMax signature coral-orange multi-bar waveform mark. */
export function MiniMaxBrandMark({ className }: IconProps) {
  const uid = useId().replace(/:/g, "")
  const gradId = `mm-${uid}`
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      className={cn("size-3.5 shrink-0", className)}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} x1="2" y1="20" x2="22" y2="4" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#E11D48" />
          <stop offset="52%" stopColor="#F43F5E" />
          <stop offset="100%" stopColor="#FB923C" />
        </linearGradient>
      </defs>
      <rect x="2.5" y="9" width="2.8" height="6" rx="1.4" fill={`url(#${gradId})`} />
      <rect x="7" y="5.5" width="2.8" height="13" rx="1.4" fill={`url(#${gradId})`} />
      <rect x="11.5" y="3" width="2.8" height="18" rx="1.4" fill={`url(#${gradId})`} />
      <rect x="16" y="6.5" width="2.8" height="11" rx="1.4" fill={`url(#${gradId})`} />
      <rect x="20.2" y="10" width="2.3" height="4" rx="1.15" fill={`url(#${gradId})`} />
    </svg>
  )
}

/** ByteDance Seed / Seedance official 4-bar blue-to-turquoise vector mark. */
export function SeedanceBrandMark({ className }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      className={cn("size-3.5 shrink-0", className)}
      aria-hidden="true"
    >
      <path fill="#325AB4" d="M1.2 3.2l3.8 1v15.6l-3.8 1V3.2Z" />
      <path fill="#3C8CFF" d="M7.2 10.9l3.8 1v8.4l-3.8 1V10.9Z" />
      <path fill="#00C8D2" d="M13.2 8.2l3.8 1v9.5l-3.8-1V8.2Z" />
      <path fill="#78E6DC" d="M19.2 2.2l3.8 1v17.6l-3.8 1V2.2Z" />
    </svg>
  )
}

/** Antigravity / Orchestrator stylized upward chevron-orbit mark. */
export function AntigravityBrandMark({ className }: IconProps) {
  const uid = useId().replace(/:/g, "")
  const gradId = `agy-${uid}`
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      className={cn("size-3.5 shrink-0", className)}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} x1="4" y1="20" x2="20" y2="4" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#4285F4" />
          <stop offset="55%" stopColor="#7C5CFF" />
          <stop offset="100%" stopColor="#34A853" />
        </linearGradient>
      </defs>
      <path
        d="M12 3.2L4.2 20.2c-.28.62.38 1.24.98.92l5.74-3.04a2.3 2.3 0 0 1 2.16 0l5.74 3.04c.6.32 1.26-.3.98-.92L12 3.2Z"
        fill={`url(#${gradId})`}
      />
    </svg>
  )
}

/** Renders the official colored LLM brand mark for any model id, display name, or provider id. */
export function ModelBrandIcon({
  model,
  provider,
  className,
}: {
  model?: string | null
  provider?: string | null
  className?: string
}) {
  const brand = detectModelBrand(model, provider)
  switch (brand) {
    case "gemini":
      return <GeminiBrandMark className={className} />
    case "claude":
      return <ClaudeBrandMark className={className} />
    case "openai":
      return <OpenAiBrandMark className={className} />
    case "deepseek":
      return <DeepSeekBrandMark className={className} />
    case "minimax":
      return <MiniMaxBrandMark className={className} />
    case "seedance":
      return <SeedanceBrandMark className={className} />
    case "rookie":
      return <LogoMark className={cn("size-3.5 rounded-[3px]", className)} />
    case "antigravity":
      return <AntigravityBrandMark className={className} />
    default:
      return (
        <span
          aria-hidden="true"
          className={cn(
            "inline-grid size-3.5 shrink-0 place-items-center rounded-full bg-foreground/10 text-[9px] font-semibold text-foreground/75",
            className,
          )}
        >
          {(model ?? provider ?? "M").trim().slice(0, 1).toUpperCase()}
        </span>
      )
  }
}
