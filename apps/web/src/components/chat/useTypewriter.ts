import { useEffect, useState } from "react"

/** The Studio reply clock catches up with long buffers. Scripted drafts use a steady pace. */
export function useTypewriter(total: number, {
  immediate = false,
  paused = false,
  draftMs,
}: { immediate?: boolean; paused?: boolean; draftMs?: number } = {}) {
  const [length, setLength] = useState(() => immediate ? total : 0)
  const drained = immediate || length >= total
  useEffect(() => {
    if (immediate) {
      setLength(total)
      return
    }
    if (paused || drained) return
    const timer = setInterval(() => {
      setLength(n => {
        const count = draftMs ? 1 : Math.max(2, Math.ceil((total - n) / 10))
        return Math.min(total, n + count)
      })
    }, draftMs ? Math.max(1, Math.floor(draftMs / total)) : 24)
    return () => clearInterval(timer)
  }, [drained, total, immediate, paused, draftMs])
  return { length, drained }
}
