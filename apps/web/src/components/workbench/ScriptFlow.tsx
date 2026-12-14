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
  return (
    <ol data-script-flow className="my-3 flex list-none overflow-x-auto pb-2 thin-scroll">
      {steps.map((lines, index) => (
        <li key={index} className="flex shrink-0 items-center">
          {index > 0 && <ArrowRight aria-hidden className="mx-2 size-4 text-muted-foreground" />}
          <div className="flex h-full min-w-28 max-w-52 flex-col justify-center gap-1 rounded-lg border border-border/60 bg-card/80 px-3 py-2.5 text-[13px] leading-snug">
            <span className="font-medium text-foreground">{lines[0]}</span>
            {lines.slice(1).map((line, i) => (
              <span key={i} className="text-xs text-muted-foreground tabular-nums">{line}</span>
            ))}
          </div>
        </li>
      ))}
    </ol>
  )
}
