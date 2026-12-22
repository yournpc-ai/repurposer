import { useEffect, useState } from "react"

/** Ticking clock shared by chat and run work segments. Null until mounted so
 * SSR and the first client render agree; the caller decides which live phase
 * needs a ticking display. */
export function useNow(live: boolean): number | null {
  const [now, setNow] = useState<number | null>(null)
  useEffect(() => {
    if (!live) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [live])
  return now
}

/** "1m 6s" / "45s" / "0.4s" / "1h 3m" — shared elapsed shorthand for work
 * segments. Sub-second operations show tenths (e.g. "0.2s", "0.8s") instead of
 * collapsing every fast tool into a misleading "1s". */
export function formatElapsed(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0s"
  if (ms < 1000) {
    const tenths = Math.max(1, Math.round(ms / 100))
    return tenths >= 10 ? "1s" : `0.${tenths}s`
  }
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${s % 60}s`
  const h = Math.floor(m / 60)
  return `${h}h ${m % 60}m`
}
