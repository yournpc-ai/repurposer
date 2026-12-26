import { useId } from "react"

import { LogoMark } from "@/components/LogoMark"
import { ClaudeMark, OpenAiMark } from "@/components/settings/AgentBrandIcons"
import { cn } from "@/lib/utils"

export type ModelBrand =
  | "gemini"
  | "claude"
  | "openai"
  | "deepseek"
  | "qwen"
  | "minimax"
  | "seedance"
  | "acestep"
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
    text.includes("whisper") ||
    /(?:^|[:/ -])o[134](?:$|[- ])/.test(text)
  ) {
    return "openai"
  }
  if (text.includes("qwen") || text.includes("tongyi")) {
    return "qwen"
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
  if (text.includes("ace-step") || text.includes("acestep")) {
    return "acestep"
  }
  if (
    text.includes("minimal-underscore") ||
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
  if (provider === "qwen" || provider === "alibaba" || provider === "dashscope") return "qwen"
  if (provider === "deepseek") return "deepseek"
  if (provider === "minimax") return "minimax"
  if (provider === "seedance" || provider === "bytedance") return "seedance"
  if (provider === "acestep" || provider === "ace-step") return "acestep"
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

/** Official Alibaba Qwen hexagonal braid mark (purple-violet gradient). */
export function QwenBrandMark({ className }: IconProps) {
  const uid = useId().replace(/:/g, "")
  const gradId = `qwen-${uid}`
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      className={cn("size-3.5 shrink-0", className)}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#615CED" />
          <stop offset="100%" stopColor="#7C5CFF" />
        </linearGradient>
      </defs>
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        fill={`url(#${gradId})`}
        d="M12.604 1.34c.393.69.784 1.382 1.174 2.075a.18.18 0 00.157.091h5.552c.174 0 .322.11.446.327l1.454 2.57c.19.337.24.478.024.837-.26.43-.513.864-.76 1.3l-.367.658c-.106.196-.223.28-.04.512l2.652 4.637c.172.301.111.494-.043.77-.437.785-.882 1.564-1.335 2.34-.159.272-.352.375-.68.37-.777-.016-1.552-.01-2.327.016a.099.099 0 00-.081.05 575.097 575.097 0 01-2.705 4.74c-.169.293-.38.363-.725.364-.997.003-2.002.004-3.017.002a.537.537 0 01-.465-.271l-1.335-2.323a.09.09 0 00-.083-.049H4.982c-.285.03-.553-.001-.805-.092l-1.603-2.77a.543.543 0 01-.002-.54l1.207-2.12a.198.198 0 000-.197 550.951 550.951 0 01-1.875-3.272l-.79-1.395c-.16-.31-.173-.496.095-.965.465-.813.927-1.625 1.387-2.436.132-.234.304-.334.584-.335a338.3 338.3 0 012.589-.001.124.124 0 00.107-.063l2.806-4.895a.488.488 0 01.422-.246c.524-.001 1.053 0 1.583-.006L11.704 1c.341-.003.724.032.9.34zm-3.432.403a.06.06 0 00-.052.03L6.254 6.788a.157.157 0 01-.135.078H3.253c-.056 0-.07.025-.041.074l5.81 10.156c.025.042.013.062-.034.063l-2.795.015a.218.218 0 00-.2.116l-1.32 2.31c-.044.078-.021.118.068.118l5.716.008c.046 0 .08.02.104.061l1.403 2.454c.046.081.092.082.139 0l5.006-8.76.783-1.382a.055.055 0 01.096 0l1.424 2.53a.122.122 0 00.107.062l2.763-.02a.04.04 0 00.035-.02.041.041 0 000-.04l-2.9-5.086a.108.108 0 010-.113l.293-.507 1.12-1.977c.024-.041.012-.062-.035-.062H9.2c-.059 0-.073-.026-.043-.077l1.434-2.505a.107.107 0 000-.114L9.225 1.774a.06.06 0 00-.053-.031zm6.29 8.02c.046 0 .058.02.034.06l-.832 1.465-2.613 4.585a.056.056 0 01-.05.029.058.058 0 01-.05-.029L8.498 9.841c-.02-.034-.01-.052.028-.054l.216-.012 6.722-.012z"
      />
    </svg>
  )
}

/** ACE-Step (ACE Studio × StepFun) ascending musical step-bars mark. */
export function AceStepBrandMark({ className }: IconProps) {
  const uid = useId().replace(/:/g, "")
  const gradId = `ace-${uid}`
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      className={cn("size-3.5 shrink-0", className)}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} x1="3" y1="20" x2="21" y2="4" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#38BDF8" />
          <stop offset="55%" stopColor="#6366F1" />
          <stop offset="100%" stopColor="#A855F7" />
        </linearGradient>
      </defs>
      <rect x="3" y="14.5" width="3.8" height="6.5" rx="1.4" fill={`url(#${gradId})`} />
      <rect x="8.2" y="10.5" width="3.8" height="10.5" rx="1.4" fill={`url(#${gradId})`} />
      <rect x="13.4" y="6.5" width="3.8" height="14.5" rx="1.4" fill={`url(#${gradId})`} />
      <path d="M18.6 4.4c0-.77.63-1.4 1.4-1.4h.2c.77 0 1.4.63 1.4 1.4v15.2c0 .77-.63 1.4-1.4 1.4H20c-.77 0-1.4-.63-1.4-1.4V4.4Z" fill={`url(#${gradId})`} />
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
    case "qwen":
      return <QwenBrandMark className={className} />
    case "minimax":
      return <MiniMaxBrandMark className={className} />
    case "seedance":
      return <SeedanceBrandMark className={className} />
    case "acestep":
      return <AceStepBrandMark className={className} />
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
