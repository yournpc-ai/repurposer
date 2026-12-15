/** Assistant prose — markdown, no bubble (Opus pattern). Streamdown parses
 * incomplete markdown safely mid-stream, so the live preview and the settled
 * message share one renderer. */

import { isValidElement, useEffect, useMemo, useState, type ComponentPropsWithoutRef, type ReactNode } from "react"
import { FileText, Film, Image as ImageIcon, Play, SlidersHorizontal, Sparkles } from "@/components/ui/icons"
import { defaultUrlTransform, Streamdown, type Components, type UrlTransform } from "streamdown"
import { useTranslation } from "react-i18next"
import { streamdownPlugins } from "@/lib/streamdownMermaid"

import {
  parseWorkbenchHref,
  useOptionalWorkbench,
  type WorkbenchOpenTarget,
} from "@/components/workbench/WorkbenchContext"
import type { Output } from "@/lib/types"
import { cn } from "@/lib/utils"
import type { ProposalFrame } from "../domainTypes"
import { OutputDeliveryCard } from "../OutputDeliveryCard"
import { StyleFrames } from "../video/StyleFrames"

const workbenchSafeUrlTransform: UrlTransform = (url, key, node) => {
  if (typeof url === "string" && url.trim().startsWith("#workbench:")) {
    return url.trim()
  }
  return defaultUrlTransform(url, key, node)
}

const CJK_RE = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  )
}

/** Pure GPU-composited Streamdown word/char blurIn stagger — gives both live
 * SSE chunks and newly arrived whole blocks a silky, typewriter-like cadence
 * without JS rAF loops or repeated Markdown re-parsing. */
function animationFor(text: string, streaming: boolean) {
  const isCjk = CJK_RE.test(text)
  if (streaming) {
    return {
      options: {
        animation: "blurIn" as const,
        duration: 150,
        easing: "ease-out",
        sep: isCjk ? ("char" as const) : ("word" as const),
        stagger: isCjk ? 8 : 12,
      },
      totalMs: 0,
    }
  }
  const units = isCjk
    ? Math.max(1, text.replace(/\s+/g, "").length)
    : Math.max(1, text.trim().split(/\s+/).length)
  const maxStagger = isCjk ? 12 : 18
  const stagger = Math.max(3, Math.min(maxStagger, Math.round(520 / units)))
  return {
    options: {
      animation: "blurIn" as const,
      duration: 150,
      easing: "ease-out",
      sep: isCjk ? ("char" as const) : ("word" as const),
      stagger,
    },
    totalMs: Math.min(750, units * stagger + 190),
  }
}

function chipIcon(target: WorkbenchOpenTarget) {
  if (target.tab === "document") return <FileText className="size-3 shrink-0" />
  if (target.tab === "slots") return <Sparkles className="size-3 shrink-0" />
  if (target.tab === "inspector") return <ImageIcon className="size-3 shrink-0" />
  if (target.tab === "sounds") {
    return <SlidersHorizontal className="size-3 shrink-0" />
  }
  if (target.outputId || target.preferOutput) return <Play className="size-3 shrink-0" />
  return <Film className="size-3 shrink-0" />
}

function extractNodeText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node)
  if (Array.isArray(node)) return node.map(extractNodeText).join("")
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractNodeText(node.props.children)
  }
  return ""
}

function AssistantLink({ href, children, className, ...rest }: ComponentPropsWithoutRef<"a">) {
  const { t } = useTranslation()
  const workbench = useOptionalWorkbench()
  const target = parseWorkbenchHref(href)
  if (target?.tab === "document" && workbench?.documentIds && !workbench.documentIds.has(target.documentId)) {
    return <span>{children}</span>
  }
  if (target) {
    const linkTitle = extractNodeText(children).trim()
    return (
      <button
        type="button"
        data-workbench-href={href}
        onClick={() =>
          workbench?.openWorkbench(
            linkTitle ? { ...target, title: linkTitle } : target,
          )
        }
        title={t("workbench.openInWorkbench")}
        className={cn(
          "mx-0.5 inline-flex max-w-full cursor-pointer items-center gap-1 rounded px-1 py-0.5 align-baseline text-[0.95em] font-medium leading-[1.35] text-sky-600 transition-colors hover:bg-sky-500/10 hover:text-sky-500 focus-visible:outline-2 focus-visible:outline-ring dark:text-sky-400 dark:hover:bg-sky-400/12 dark:hover:text-sky-300",
          !workbench && "cursor-default opacity-80",
        )}
      >
        <span className="inline-flex opacity-85">{chipIcon(target)}</span>
        <span className="min-w-0 text-start [overflow-wrap:anywhere]">{children}</span>
      </button>
    )
  }
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn("[overflow-wrap:anywhere] underline underline-offset-2 hover:text-foreground", className)}
      {...rest}
    >
      {children}
    </a>
  )
}

export interface InlineWorkbenchMedia {
  frames?: ProposalFrame[]
  outputs?: Output[]
  onOpenOutput?: (outputId: string) => void
}

type TextSegment =
  | { kind: "markdown"; text: string }
  | { kind: "frame"; id: string; alt: string }
  | { kind: "output"; id: string; alt: string }

const WORKBENCH_EMBED_RE = /!\[([^\]\n]*)\]\(#workbench:(frame|output)\/([^/?#\s)]+)\)/gi

function splitWorkbenchEmbeds(text: string): TextSegment[] {
  const segments: TextSegment[] = []
  let cursor = 0
  for (const match of text.matchAll(WORKBENCH_EMBED_RE)) {
    const start = match.index ?? 0
    const before = text.slice(cursor, start).trim()
    if (before) segments.push({ kind: "markdown", text: before })
    segments.push({
      kind: match[2].toLowerCase() as "frame" | "output",
      id: decodeURIComponent(match[3]),
      alt: (match[1] ?? "").trim(),
    })
    cursor = start + match[0].length
  }
  const tail = text.slice(cursor).trim()
  if (tail) segments.push({ kind: "markdown", text: tail })
  return segments
}

export function AssistantText({
  text,
  streaming,
  hydrated,
  stageNote,
  inlineMedia,
}: {
  text: string
  streaming?: boolean
  hydrated?: boolean
  stageNote?: boolean
  inlineMedia?: InlineWorkbenchMedia
}) {
  const workbench = useOptionalWorkbench()
  const components = useMemo<Components>(() => {
    return {
      a: AssistantLink,
      table: ({ children, className, ...rest }) => {
        const { node: _node, ...tableProps } = rest as ComponentPropsWithoutRef<"table"> & { node?: unknown }
        return (
          <div className="ui-th-table-breakout" data-breakout-table="true">
            <div className="ui-th-table-frame thin-scroll">
              <table className={cn("ui-th-table", className)} {...tableProps}>
                {children}
              </table>
            </div>
          </div>
        )
      },
      thead: ({ children, className, ...rest }) => {
        const { node: _node, ...theadProps } = rest as ComponentPropsWithoutRef<"thead"> & { node?: unknown }
        return (
          <thead className={cn("ui-th-table__head", className)} {...theadProps}>
            {children}
          </thead>
        )
      },
      tbody: ({ children, className, ...rest }) => {
        const { node: _node, ...tbodyProps } = rest as ComponentPropsWithoutRef<"tbody"> & { node?: unknown }
        return (
          <tbody className={cn("ui-th-table__body", className)} {...tbodyProps}>
            {children}
          </tbody>
        )
      },
      tr: ({ children, className, ...rest }) => {
        const { node: _node, ...trProps } = rest as ComponentPropsWithoutRef<"tr"> & { node?: unknown }
        return (
          <tr className={cn("ui-th-table__row", className)} {...trProps}>
            {children}
          </tr>
        )
      },
      th: ({ children, className, ...rest }) => {
        const { node: _node, ...thProps } = rest as ComponentPropsWithoutRef<"th"> & { node?: unknown }
        return (
          <th className={cn("ui-th-table__th", className)} {...thProps}>
            {children}
          </th>
        )
      },
      td: ({ children, className, ...rest }) => {
        const { node: _node, ...tdProps } = rest as ComponentPropsWithoutRef<"td"> & { node?: unknown }
        return (
          <td className={cn("ui-th-table__td", className)} {...tdProps}>
            {children}
          </td>
        )
      },
    }
  }, [])

  const preparedText = streaming
    ? text.replace(/\[([^\[\]\n]*)\]$/, "$1")
        .replace(/(^|\n)\d{1,3}\.?$/, "$1")
        .replace(/(?<!\\)\*{1,2}$/, "")
    : text
  const segments = useMemo(() => splitWorkbenchEmbeds(preparedText), [preparedText])
  const framesById = useMemo(
    () => new Map((inlineMedia?.frames ?? []).map((f) => [f.snapshot_id, f])),
    [inlineMedia?.frames],
  )
  const outputsById = useMemo(
    () => new Map((inlineMedia?.outputs ?? []).map((o) => [o.id, o])),
    [inlineMedia?.outputs],
  )
  const [entering, setEntering] = useState(
    () => !hydrated && !streaming && !prefersReducedMotion(),
  )
  const entranceAnim = useMemo(
    () => (entering ? animationFor(preparedText, false) : null),
    // Lock initial wave timing on mount so a settled block never restarts mid-wave.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [entering],
  )
  useEffect(() => {
    if (!entering || !entranceAnim) return
    const timer = window.setTimeout(() => setEntering(false), entranceAnim.totalMs)
    return () => window.clearTimeout(timer)
  }, [entering, entranceAnim])

  const streamAnim = useMemo(
    () => (streaming && !prefersReducedMotion() ? animationFor(preparedText, true).options : null),
    // Re-evaluate only if streaming state or script family (CJK vs Latin) changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [streaming, CJK_RE.test(preparedText)],
  )
  const streamClassName = "ui-markdown text-sm leading-relaxed"

  return (
    <div className="ui-th-message" data-stage-note={stageNote ? "true" : undefined}>
      {segments.map((seg, idx) => {
        if (seg.kind === "frame") {
          const frame = framesById.get(seg.id)
          if (!frame) return null
          return (
            <StyleFrames
              key={`frame-${seg.id}-${idx}`}
              frames={[seg.alt ? { ...frame, intent: seg.alt } : frame]}
              surface="chat"
            />
          )
        }
        if (seg.kind === "output") {
          const output = outputsById.get(seg.id)
          if (!output) return null
          return (
            <div key={`output-${seg.id}-${idx}`} className="my-2 flex flex-wrap items-start gap-4">
              <OutputDeliveryCard
                output={output}
                onOpen={inlineMedia?.onOpenOutput ?? (outputId =>
                  workbench?.openWorkbench({ tab: "player", outputId, title: seg.alt }))}
              />
            </div>
          )
        }
        const isLast = idx === segments.length - 1
        const liveStream = Boolean(streaming && isLast && streamAnim)
        const activeAnim = liveStream ? streamAnim : entering ? entranceAnim?.options : undefined
        return (
          <Streamdown
            key={`md-${idx}`}
            mode={streaming && isLast ? "streaming" : "static"}
            isAnimating={Boolean(activeAnim)}
            animated={activeAnim ?? false}
            remend={{ linkMode: "text-only" }}
            components={components}
            plugins={streamdownPlugins}
            urlTransform={workbenchSafeUrlTransform}
            className={streamClassName}
          >
            {seg.text}
          </Streamdown>
        )
      })}
    </div>
  )
}
