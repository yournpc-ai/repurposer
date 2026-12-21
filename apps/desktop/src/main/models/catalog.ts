export type LocalLlmProviderId = "minimax" | "deepseek" | "gemini" | "openai" | "anthropic"
export type ProviderAuthScheme = "bearer" | "anthropic"

export interface LocalModelSpec {
  id: string
  name: string
  description: string
  speed: number
  quality: number
}

export interface LocalProviderSpec {
  id: LocalLlmProviderId
  name: string
  baseUrl: string
  allowedHosts: readonly string[]
  keyPlaceholder: string
  testPath: string
  authScheme?: ProviderAuthScheme
  models: readonly LocalModelSpec[]
}

export const ANTHROPIC_API_VERSION = "2023-06-01"

export const LOCAL_PROVIDERS: readonly LocalProviderSpec[] = [
  {
    id: "anthropic",
    name: "Anthropic (Claude)",
    baseUrl: "https://api.anthropic.com/v1",
    allowedHosts: ["api.anthropic.com"],
    keyPlaceholder: "sk-ant-…",
    testPath: "/models",
    authScheme: "anthropic",
    models: [
      { id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6", description: "Flagship coding & tool calling", speed: 4.5, quality: 5 },
      { id: "claude-opus-4-6", name: "Claude Opus 4.6", description: "Deep creative directing & reasoning", speed: 3, quality: 5 },
      { id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5", description: "Balanced precision & vision", speed: 4.5, quality: 4.5 },
      { id: "claude-haiku-4-5", name: "Claude Haiku 4.5", description: "Ultra-fast iterations", speed: 5, quality: 4 },
    ],
  },
  {
    id: "gemini",
    name: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    allowedHosts: ["generativelanguage.googleapis.com"],
    keyPlaceholder: "AIza…",
    testPath: "/models",
    models: [
      { id: "gemini-2.5-pro", name: "Gemini 2.5 Pro", description: "Native audio/video multimodal + deep reasoning", speed: 3.5, quality: 5 },
      { id: "gemini-2.5-flash", name: "Gemini 2.5 Flash", description: "High-speed multimodal", speed: 5, quality: 4 },
    ],
  },
  {
    id: "openai",
    name: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    allowedHosts: ["api.openai.com"],
    keyPlaceholder: "sk-proj-…",
    testPath: "/models",
    models: [
      { id: "gpt-5", name: "GPT-5", description: "Flagship reasoning & tool calling", speed: 3.5, quality: 5 },
      { id: "gpt-5-mini", name: "GPT-5 Mini", description: "Fast reasoning & edits", speed: 5, quality: 4.5 },
      { id: "gpt-4.1", name: "GPT-4.1", description: "1M context · strong instruction following", speed: 4, quality: 4.5 },
      { id: "gpt-4.1-mini", name: "GPT-4.1 Mini", description: "Fast & economical", speed: 5, quality: 3.5 },
      { id: "o4-mini", name: "o4-mini", description: "Fast reasoning", speed: 4, quality: 4.5 },
    ],
  },
  {
    id: "minimax",
    name: "MiniMax",
    baseUrl: "https://api.minimax.io/v1",
    allowedHosts: ["api.minimax.io", "api.minimaxi.com"],
    keyPlaceholder: "eyJ… / sk-…",
    testPath: "/chat/completions",
    models: [
      { id: "MiniMax-M4", name: "MiniMax M4", description: "Flagship creative directing", speed: 3, quality: 5 },
      { id: "MiniMax-M3.1-Flash", name: "MiniMax M3.1 Flash", description: "Fast edits & quick iterations", speed: 5, quality: 3 },
      { id: "MiniMax-M2.5", name: "MiniMax M2.5", description: "Balanced reasoning", speed: 4, quality: 4 },
    ],
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    allowedHosts: ["api.deepseek.com"],
    keyPlaceholder: "sk-…",
    testPath: "/models",
    models: [
      { id: "deepseek-chat", name: "DeepSeek Chat", description: "Fast general-purpose model", speed: 4.5, quality: 4 },
      { id: "deepseek-reasoner", name: "DeepSeek Reasoner", description: "Deep chain-of-thought reasoning", speed: 3, quality: 4.5 },
    ],
  },
] as const

const PROVIDER_MAP = new Map<LocalLlmProviderId, LocalProviderSpec>(LOCAL_PROVIDERS.map((p) => [p.id, p]))

export function getProviderSpec(id: string): LocalProviderSpec | null {
  return PROVIDER_MAP.get(id as LocalLlmProviderId) ?? null
}

/** Builds provider-specific auth headers strictly inside the desktop main process. */
export function buildProviderAuthHeaders(providerId: LocalLlmProviderId, apiKey: string): Record<string, string> {
  const spec = PROVIDER_MAP.get(providerId)
  if (spec?.authScheme === "anthropic") {
    return {
      "x-api-key": apiKey,
      "anthropic-version": ANTHROPIC_API_VERSION,
    }
  }
  return {
    Authorization: `Bearer ${apiKey}`,
  }
}

/** Strict allowlist guard: Desktop NEVER attaches an API key to any non-allowlisted host. */
export function isAllowedProviderUrl(providerId: LocalLlmProviderId, rawUrl: string): boolean {
  const spec = PROVIDER_MAP.get(providerId)
  if (!spec) return false
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return false
  }
  if (parsed.protocol !== "https:") return false
  if (parsed.username || parsed.password) return false
  return spec.allowedHosts.includes(parsed.hostname.toLowerCase())
}

export function formatLocalModelId(provider: LocalLlmProviderId, model: string): string {
  return `local:${provider}:${model}`
}

export function maskApiKey(key: string): string {
  const trimmed = key.trim()
  if (trimmed.length <= 8) return "••••"
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`
}
