export type LocalLlmProviderId = "minimax" | "deepseek" | "gemini" | "openai"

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
  models: readonly LocalModelSpec[]
}

export const LOCAL_PROVIDERS: readonly LocalProviderSpec[] = [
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
  {
    id: "gemini",
    name: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    allowedHosts: ["generativelanguage.googleapis.com"],
    keyPlaceholder: "AIza…",
    testPath: "/models",
    models: [
      { id: "gemini-2.5-pro", name: "Gemini 2.5 Pro", description: "Native multimodal + deep reasoning", speed: 3.5, quality: 5 },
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
      { id: "gpt-4.1", name: "GPT-4.1", description: "Strong instruction & tool following", speed: 4, quality: 4.5 },
      { id: "gpt-4.1-mini", name: "GPT-4.1 Mini", description: "Fast & economical", speed: 5, quality: 3.5 },
      { id: "o4-mini", name: "o4-mini", description: "Fast reasoning", speed: 4, quality: 4.5 },
    ],
  },
] as const

const PROVIDER_MAP = new Map<LocalLlmProviderId, LocalProviderSpec>(LOCAL_PROVIDERS.map((p) => [p.id, p]))

export function getProviderSpec(id: string): LocalProviderSpec | null {
  return PROVIDER_MAP.get(id as LocalLlmProviderId) ?? null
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
