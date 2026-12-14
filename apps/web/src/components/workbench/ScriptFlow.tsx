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
  if (!steps) {
    return (
      <pre className="my-3 overflow-x-auto rounded-lg border border-border/60 bg-card/80 p-3 text-xs leading-relaxed thin-scroll">
        <code>{source}</code>
      </pre>
    )
  }
  const fitRow = steps.length <= 5
  return (
    <div className="my-3.5 rounded-xl border border-border/55 bg-card/45 px-3 py-3">
      <ol
        data-script-flow
        className={`flex list-none items-stretch overflow-x-auto thin-scroll ${fitRow ? "w-full" : "pb-1"}`}
      >
        {steps.map((lines, index) => (
          <li
            key={index}
            className={`flex items-center ${fitRow ? "min-w-0 flex-1" : "shrink-0"}`}
          >
            {index > 0 && (
              <ArrowRight
                aria-hidden
                className="mx-1.5 size-3 shrink-0 text-muted-foreground/65"
              />
            )}
            <div
              className={`flex h-full flex-col items-center justify-center gap-0.5 rounded-lg border border-border/60 bg-background/85 px-2.5 py-2 text-center ${
                fitRow ? "w-full min-w-0" : "min-w-[92px] max-w-[148px]"
              }`}
            >
              <span className="text-[11.5px] leading-tight font-semibold text-foreground">
                {lines[0]}
              </span>
              {lines.slice(1).map((line, i) => (
                <span
                  key={i}
                  className="text-[10.5px] leading-snug text-muted-foreground tabular-nums"
                >
                  {line}
                </span>
              ))}
            </div>
          </li>
        ))}
      </ol>
    </div>
  )
}
