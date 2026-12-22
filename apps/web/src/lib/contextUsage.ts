export interface ContextUsage {
  conversation_id: string
  capacity: number
  input_tokens: number
  observed_at: number
  estimated: boolean
}

export interface StoredContextUsage {
  inputTokens: number
  capacity: number
  /** Percentage of context window consumed (0..100). */
  usedPercent: number
  /** Remaining percentage (0..100), kept for backwards-compatible callers. */
  percent: number
  estimated: boolean
  observedAt: number
}

const changed = "rookie:context-usage"
const usageByConversation = new Map<string, StoredContextUsage>()

export function modelContextCapacity(modelId?: string | null): number {
  const lower = (modelId ?? "").toLowerCase()
  if (/claude|opus|sonnet|haiku/.test(lower)) return 200_000
  if (/gpt-6/.test(lower)) return 1_000_000
  if (/gpt-5/.test(lower)) return 400_000
  if (/deepseek[-_]?flash|deepseek[-_]?v4/.test(lower)) return 1_000_000
  if (/deepseek|gpt-4o|o3|o4/.test(lower)) return 128_000
  return 1_000_000
}

export function formatContextTokens(tokens: number): string {
  const safe = Math.max(0, Number.isFinite(tokens) ? tokens : 0)
  if (safe >= 1_000_000) {
    const m = safe / 1_000_000
    return Number.isInteger(m) ? `${m}m` : `${Number(m.toFixed(1))}m`
  }
  if (safe === 0) return "0k"
  return `${Math.max(1, Math.round(safe / 1_000))}k`
}

export function formatContextRatio(inputTokens: number, capacity: number): string {
  return `${formatContextTokens(inputTokens)}/${formatContextTokens(capacity)}`
}

export function clearContextUsage(id: string) {
  // The post-rewind estimate can predate the last live provider reading.
  if (usageByConversation.delete(id)) window.dispatchEvent(new Event(changed))
}

export function rememberContextUsage(usage: ContextUsage) {
  if (!usage.conversation_id || !(usage.capacity > 0) || !Number.isFinite(usage.input_tokens)) return
  const previous = usageByConversation.get(usage.conversation_id)
  // A history request can complete after the first live frame of a new turn.
  if (previous && previous.observedAt > usage.observed_at) return
  const inputTokens = Math.max(0, Math.round(usage.input_tokens))
  const capacity = Math.round(usage.capacity)
  const usedPercent = Math.max(0, Math.min(100, Math.round((100 * inputTokens) / capacity)))
  const percent = 100 - usedPercent
  usageByConversation.set(usage.conversation_id, {
    inputTokens,
    capacity,
    usedPercent,
    percent,
    estimated: usage.estimated,
    observedAt: usage.observed_at,
  })
  window.dispatchEvent(new Event(changed))
}

export function remainingContext(id: string | null) {
  return id ? usageByConversation.get(id) ?? null : null
}

export function subscribeContext(listener: () => void) {
  window.addEventListener(changed, listener)
  return () => window.removeEventListener(changed, listener)
}
