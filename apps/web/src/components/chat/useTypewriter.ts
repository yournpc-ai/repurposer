import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"

const segmenter = typeof Intl.Segmenter === "function"
  ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
  : null

// The protocol counts Unicode code points. Paint whole graphemes and skip the
// invisible destination in a Markdown link without losing its raw Stop offset.
function paintUnits(text: string) {
  const units: string[] = []
  let start = 0
  function append(end: number) {
    const chunk = text.slice(start, end)
    if (segmenter) {
      for (const part of segmenter.segment(chunk)) units.push(part.segment)
    } else {
      for (const char of chunk) units.push(char)
    }
  }
  for (const match of text.matchAll(/!\[[^\]\n]*\]\(#workbench:[^\s)]+\)|\]\([^\s)]*\)/g)) {
    append(match.index)
    units.push(match[0])
    start = match.index + match[0].length
  }
  append(text.length)
  return units
}

function useReducedTyping(immediate: boolean) {
  const [reduce, setReduce] = useState(false)
  useLayoutEffect(() => {
    if (immediate) return
    const query = window.matchMedia?.("(prefers-reduced-motion: reduce)")
    if (!query) return
    const sync = () => setReduce(query.matches)
    sync()
    query.addEventListener?.("change", sync)
    return () => query.removeEventListener?.("change", sync)
  }, [immediate])
  return reduce
}

export function useTypewriter(text: string, {
  immediate = false,
  restored = false,
  paused = false,
  streaming = false,
}: { immediate?: boolean; restored?: boolean; paused?: boolean; streaming?: boolean } = {}) {
  const reduced = useReducedTyping(immediate)
  const direct = immediate || reduced
  const source = streaming
    ? text.replace(/!\[[^\]\n]*(?:\]\([^\s)]*)?$/, "").replace(/(\[[^\]\n]*\])\([^\s)]*$/, "$1")
    : text
  const units = useMemo(() => immediate ? [source] : paintUnits(source), [source, immediate])
  // A provider can split 👩🏽‍💻 across several deltas. Only the last
  // pictograph can still grow. Don't delay the rest of the sentence.
  const tail = units.at(-1) ?? ""
  const pendingEmoji = streaming && !immediate && /[\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(tail)
    ? source : null
  const [readyEmoji, setReadyEmoji] = useState<string | null>(null)
  useEffect(() => {
    if (!pendingEmoji || pendingEmoji.endsWith("\u200d")) return
    const timer = setTimeout(() => setReadyEmoji(pendingEmoji), 140)
    return () => clearTimeout(timer)
  }, [pendingEmoji])
  const hold = pendingEmoji && readyEmoji !== pendingEmoji
  const total = units.length - (hold ? 1 : 0)
  const [length, setLength] = useState(() => direct || restored ? total : 0)
  const target = useRef(total)
  // Render a small live delta on arrival. A burst keeps its place on the clock.
  const catchUp = direct || (streaming && !paused && (total - length <= 2 || total <= 7))
  const drained = catchUp || length >= total

  useLayoutEffect(() => {
    target.current = total
    if ((catchUp && length !== total) || length > total) setLength(total)
  }, [total, catchUp, length])

  // Frame-synced rAF clock keeps reveal silky across 60Hz/120Hz displays,
  // smoothly scaling pace with backlog while avoiding setInterval phase judder.
  useEffect(() => {
    if (paused || drained) return
    let rafId = 0
    let lastTs = 0
    let carry = 0
    const tick = (ts: number) => {
      const dt = lastTs ? Math.min(64, Math.max(0, ts - lastTs)) : 16
      lastTs = ts
      let done = false
      setLength((n) => {
        const end = target.current
        const pending = end - n
        if (pending <= 0) {
          done = true
          return n
        }
        const ratePerSec = Math.max(72, Math.min(480, 64 + pending * 2.6))
        carry += (ratePerSec * dt) / 1000
        const step = Math.floor(carry)
        if (step <= 0) return n
        carry -= step
        const next = Math.min(end, n + step)
        if (next >= end) done = true
        return next
      })
      if (!done) rafId = window.requestAnimationFrame(tick)
    }
    rafId = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(rafId)
  }, [paused, drained])

  const shown = drained ? (hold ? source.slice(0, -tail.length) : source) : units.slice(0, length).join("")
  return { shown, drained }
}
