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

function activeLocale(explicit?: string): string {
  if (explicit) return explicit.toLowerCase()
  const reg = (globalThis as { __repurposerI18n?: { active?: { language?: string } } }).__repurposerI18n
  return (reg?.active?.language || "en").toLowerCase()
}

/** Localized elapsed shorthand ("1m 6s" / "1分 6秒", "45s" / "45秒", "0.4s" / "0.4秒")
 * shared by chat work segments. Follows active UI language unless `locale` is explicit. */
export function formatElapsed(ms: number, locale?: string): string {
  const zh = activeLocale(locale).startsWith("zh")
  if (!Number.isFinite(ms) || ms <= 0) return zh ? "0秒" : "0s"
  if (ms < 1000) {
    const tenths = Math.max(1, Math.round(ms / 100))
    if (tenths >= 10) return zh ? "1秒" : "1s"
    return zh ? `0.${tenths}秒` : `0.${tenths}s`
  }
  const s = Math.round(ms / 1000)
  if (s < 60) return zh ? `${s}秒` : `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return zh ? `${m}分 ${s % 60}秒` : `${m}m ${s % 60}s`
  const h = Math.floor(m / 60)
  return zh ? `${h}小时 ${m % 60}分` : `${h}h ${m % 60}m`
}
