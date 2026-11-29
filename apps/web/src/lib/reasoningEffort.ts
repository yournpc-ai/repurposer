import { useCallback, useEffect, useState } from "react"

export type ReasoningEffort = "low" | "medium" | "high" | "xhigh" | "max"

export const REASONING_EFFORT_OPTIONS: readonly ReasoningEffort[] = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const

export const DEFAULT_REASONING_EFFORT: ReasoningEffort = "xhigh"

const STORAGE_KEY = "repurposer:reasoning_effort"
const SYNC_EVENT = "repurposer:reasoning-effort-change"

function isReasoningEffort(value: unknown): value is ReasoningEffort {
  return (
    value === "low" ||
    value === "medium" ||
    value === "high" ||
    value === "xhigh" ||
    value === "max"
  )
}

export function readReasoningEffort(): ReasoningEffort {
  if (typeof window === "undefined") return DEFAULT_REASONING_EFFORT
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    return isReasoningEffort(raw) ? raw : DEFAULT_REASONING_EFFORT
  } catch {
    return DEFAULT_REASONING_EFFORT
  }
}

export function writeReasoningEffort(next: ReasoningEffort): void {
  if (typeof window === "undefined") return
  try {
    window.localStorage.setItem(STORAGE_KEY, next)
    window.dispatchEvent(new CustomEvent<ReasoningEffort>(SYNC_EVENT, { detail: next }))
  } catch {
    // Ignore storage quota / private-mode restrictions.
  }
}

export function useReasoningEffort(): [ReasoningEffort, (next: ReasoningEffort) => void] {
  const [effort, setEffortState] = useState<ReasoningEffort>(() => readReasoningEffort())

  useEffect(() => {
    const onCustom = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail
      if (isReasoningEffort(detail)) setEffortState(detail)
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY) {
        setEffortState(isReasoningEffort(event.newValue) ? event.newValue : DEFAULT_REASONING_EFFORT)
      }
    }
    window.addEventListener(SYNC_EVENT, onCustom)
    window.addEventListener("storage", onStorage)
    return () => {
      window.removeEventListener(SYNC_EVENT, onCustom)
      window.removeEventListener("storage", onStorage)
    }
  }, [])

  const setEffort = useCallback((next: ReasoningEffort) => {
    setEffortState(next)
    writeReasoningEffort(next)
  }, [])

  return [effort, setEffort]
}
