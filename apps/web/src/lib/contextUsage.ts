export interface ContextUsage {
  conversation_id: string
  capacity: number
  input_tokens: number
  observed_at: number
  estimated: boolean
}

const changed = "rookie:context-usage"
const remaining = new Map<string, { percent: number; estimated: boolean; observedAt: number }>()

export function clearContextUsage(id: string) {
  // The post-rewind estimate can predate the last live provider reading.
  if (remaining.delete(id)) window.dispatchEvent(new Event(changed))
}

export function rememberContextUsage(usage: ContextUsage) {
  if (!usage.conversation_id || !(usage.capacity > 0) || !Number.isFinite(usage.input_tokens)) return
  const previous = remaining.get(usage.conversation_id)
  // A history request can complete after the first live frame of a new turn.
  if (previous && previous.observedAt > usage.observed_at) return
  const percent = Math.max(0, Math.min(100, Math.round(100 * (1 - usage.input_tokens / usage.capacity))))
  remaining.set(usage.conversation_id, { percent, estimated: usage.estimated, observedAt: usage.observed_at })
  window.dispatchEvent(new Event(changed))
}

export function remainingContext(id: string | null) {
  return id ? remaining.get(id) ?? null : null
}

export function subscribeContext(listener: () => void) {
  window.addEventListener(changed, listener)
  return () => window.removeEventListener(changed, listener)
}
