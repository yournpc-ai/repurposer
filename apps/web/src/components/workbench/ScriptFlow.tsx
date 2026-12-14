import { useEffect, useRef, useState } from "react"
import { ArrowRight } from "@/components/ui/icons"

// Accept a single path only. Never turn a branch or a partial parse into a
// misleading timeline. Labels are rendered as text, including in the fallback.
function parseSteps(source: string) {
  const header = /^\s*flowchart\s+(?:LR|TD)\b\s*;?\s*/.exec(source)
  if (!header) return null
  const node = /([\w-]+?)\s*\[\s*(?:"([^"\n]+)"|([^"\[\]\n]+))\s*\]/y
  const edge = /\s*-->\s*/y
  const ids = new Set<string>()
  const steps: string[][] = []
  let offset = header[0].length
  while (offset < source.length) {
    node.lastIndex = offset
    const match = node.exec(source)
    if (!match || ids.has(match[1])) return null
    ids.add(match[1])
    const lines = (match[2] ?? match[3]).split(/<br\s*\/?>|\\n/i).map(line => line.trim())
    if (lines.some(line => !line)) return null
    steps.push(lines)
    if (/^\s*;?\s*$/.test(source.slice(node.lastIndex))) break
    edge.lastIndex = node.lastIndex
    if (!edge.test(source) || edge.lastIndex === source.length) return null
    offset = edge.lastIndex
  }
  return steps.length > 1 ? steps : null
}

export function ScriptFlow({ source }: { source: string }) {
  const steps = parseSteps(source)
  const frameRef = useRef<HTMLDivElement | null>(null)
  const listRef = useRef<HTMLOListElement | null>(null)
  const [fit, setFit] = useState<{ scale: number; height: number | null }>({
    scale: 1,
    height: null,
  })

  useEffect(() => {
    const frame = frameRef.current
    const list = listRef.current
    if (!frame || !list || !steps) return
    const measure = () => {
      const avail = frame.clientWidth
      const naturalW = list.scrollWidth
      const naturalH = list.offsetHeight
      if (!avail || !naturalW || !naturalH) return
      // Scale proportionally like an SVG Mermaid diagram so 4–7 acts fit cleanly in one glance;
      // clamp at 0.58 so very long chains stay legible and fall back to smooth horizontal scroll.
      const scale = naturalW > avail ? Math.max(0.58, avail / naturalW) : 1
      setFit({
        scale,
        height: scale < 1 ? Math.ceil(naturalH * scale) : null,
      })
    }
    measure()
    if (typeof ResizeObserver === "undefined") return
    const ro = new ResizeObserver(measure)
    ro.observe(frame)
    ro.observe(list)
    return () => ro.disconnect()
  }, [source, steps?.length])

  if (!steps) {
    return (
      <pre className="my-3 overflow-x-auto rounded-lg border border-border/60 bg-card/80 p-3 text-xs leading-relaxed thin-scroll">
        <code>{source}</code>
      </pre>
    )
  }

  return (
    <div className="my-3.5 rounded-xl border border-border/55 bg-card/45 px-3 py-3">
      <div
        ref={frameRef}
        className="w-full overflow-x-auto thin-scroll"
        style={fit.height != null ? { height: `${fit.height}px`, overflowY: "hidden" } : undefined}
      >
        <ol
          ref={listRef}
          data-script-flow
          className="inline-flex min-w-full list-none items-stretch justify-center overflow-x-auto [overflow-wrap:normal]"
          style={
            fit.scale < 1
              ? {
                  transform: `scale(${fit.scale})`,
                  transformOrigin: "top left",
                  width: "max-content",
                }
              : undefined
          }
        >
          {steps.map((lines, index) => (
            <li key={index} className="flex shrink-0 items-center">
              {index > 0 && (
                <ArrowRight
                  aria-hidden
                  className="mx-2 size-3.5 shrink-0 text-muted-foreground/70"
                />
              )}
              <div className="flex h-full min-w-[132px] max-w-[172px] flex-col items-center justify-center gap-0.5 rounded-lg border border-border/65 bg-background/85 px-3 py-2.5 text-center [word-break:normal]">
                <span className="whitespace-nowrap text-[12.5px] leading-tight font-semibold text-foreground">
                  {lines[0]}
                </span>
                {lines.slice(1).map((line, i) => (
                  <span
                    key={i}
                    className={`text-[11px] leading-snug text-muted-foreground tabular-nums ${
                      i === 0 ? "whitespace-nowrap" : ""
                    }`}
                  >
                    {line}
                  </span>
                ))}
              </div>
            </li>
          ))}
        </ol>
      </div>
    </div>
  )
}
