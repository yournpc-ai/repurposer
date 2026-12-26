/** Assistant prose — markdown, no bubble (Opus pattern). Streamdown parses
 * incomplete markdown safely mid-stream, so the live preview and the settled
 * message share one renderer. */

import { isValidElement, useEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef, type ReactNode } from "react"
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

/** Live streaming uses a single rAF reveal cursor (zero CSS stagger) so fast
 * or bursty models (e.g. paragraph-at-a-time SSE) never animate multiple list
 * items or blocks in parallel. */
const STREAM_BLUR_OPTIONS = {
  animation: "blurIn" as const,
  duration: 120,
  easing: "ease-out",
  sep: "char" as const,
  stagger: 0,
}

const PACE_STEP_MS = 32
const CONSECUTIVE_FRAME_BLOCK_RE = /!\[[^\]\n]*\]\(#workbench:frame\/[^/?#\s)]+\)(?:\s*!\[[^\]\n]*\]\(#workbench:frame\/[^/?#\s)]+\))*/gi

function findFrameEmbedCharSpans(text: string): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = []
  let utf16Cursor = 0
  let charCursor = 0
  for (const match of text.matchAll(CONSECUTIVE_FRAME_BLOCK_RE)) {
    const startUtf16 = match.index ?? 0
    const endUtf16 = startUtf16 + match[0].length
    charCursor += Array.from(text.slice(utf16Cursor, startUtf16)).length
    const startChar = charCursor
    const lenChar = Array.from(match[0]).length
    charCursor += lenChar
    utf16Cursor = endUtf16
    spans.push({ start: startChar, end: startChar + lenChar })
  }
  return spans
}

function useSmoothedStreamText(text: string, streaming: boolean, hydrated: boolean) {
  const chars = useMemo(() => Array.from(text), [text])
  const frameSpans = useMemo(() => findFrameEmbedCharSpans(text), [text])
  const total = chars.length
  const paceEligible = !hydrated && !prefersReducedMotion()
  const everStreamedRef = useRef(streaming)
  if (streaming) everStreamedRef.current = true

  const [visibleCount, setVisibleCount] = useState(() =>
    streaming && paceEligible ? 0 : total,
  )
  const visibleRef = useRef(visibleCount)
  visibleRef.current = visibleCount

  // Snap immediately when hydration / reduced-motion takes over or text shrinks (e.g. Stop truncation).
  const effectiveCount = !paceEligible || !everStreamedRef.current
    ? total
    : Math.min(visibleCount, total)

  useEffect(() => {
    if (!paceEligible || !everStreamedRef.current) {
      if (visibleRef.current !== total) setVisibleCount(total)
      return
    }
    if (visibleRef.current > total) {
      setVisibleCount(total)
      return
    }
    if (visibleRef.current >= total) return

    let rafId = 0
    let lastTick = performance.now()
    const isCjk = CJK_RE.test(text)
    const baseRate = streaming ? (isCjk ? 45 : 90) : (isCjk ? 70 : 140)
    const catchUpFactor = streaming ? 3.5 : 6.0

    const tick = (now: number) => {
      const elapsedMs = now - lastTick
      if (elapsedMs >= PACE_STEP_MS) {
        const dtSec = Math.min(elapsedMs, 120) / 1000
        lastTick = now
        const backlog = total - visibleRef.current
        if (backlog <= 0) return
        const rate = Math.max(baseRate, backlog * catchUpFactor)
        const step = Math.max(1, Math.min(backlog, Math.round(rate * dtSec)))
        let next = Math.min(total, visibleRef.current + step)
        // Atomically advance past any complete consecutive `#workbench:frame/...` embed block
        // so the full storyboard deck mounts ONCE in place instead of flickering 1→2→3→4→5.
        for (const span of frameSpans) {
          if (next > span.start && next < span.end) {
            if (!streaming || span.end < total) {
              next = span.end
            }
            break
          }
        }
        visibleRef.current = next
        setVisibleCount(next)
        if (next >= total) return
      }
      rafId = window.requestAnimationFrame(tick)
    }

    rafId = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(rafId)
  }, [total, streaming, paceEligible, text, frameSpans])

  const isPacing = paceEligible && everStreamedRef.current && effectiveCount < total
  const revealedText = useMemo(
    () => (effectiveCount >= total ? text : chars.slice(0, effectiveCount).join("")),
    [effectiveCount, total, text, chars],
  )
  return { revealedText, visibleCount: effectiveCount, isPacing }
}

/** Pure GPU-composited Streamdown word/char blurIn stagger for newly arrived
 * whole blocks (non-streaming stage notes & settled replies). */
function entranceAnimationFor(text: string) {
  const isCjk = CJK_RE.test(text)
  const units = isCjk
    ? Math.max(1, text.replace(/\s+/g, "").length)
    : Math.max(1, text.trim().split(/\s+/).length)
  const maxStagger = isCjk ? 12 : 18
  const stagger = Math.max(1, Math.min(maxStagger, Math.round(520 / units)))
  return {
    options: {
      animation: "blurIn" as const,
      duration: 150,
      easing: "ease-out",
      sep: isCjk ? ("char" as const) : ("word" as const),
      stagger,
    },
    totalMs: Math.min(950, units * stagger + 190),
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
        onClick={() => {
          const next = linkTitle ? { ...target, title: linkTitle } : target
          workbench?.openWorkbench(
            next.tab === "player" ? { ...next, autoPlay: true } : next,
          )
        }}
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
  | { kind: "frames"; items: { id: string; alt: string }[] }
  | { kind: "output"; id: string; alt: string }

const WORKBENCH_EMBED_RE = /!\[([^\]\n]*)\]\(#workbench:(frame|output)\/([^/?#\s)]+)\)/gi

function splitWorkbenchEmbeds(text: string): TextSegment[] {
  const segments: TextSegment[] = []
  let cursor = 0
  for (const match of text.matchAll(WORKBENCH_EMBED_RE)) {
    const start = match.index ?? 0
    const before = text.slice(cursor, start).trim()
    if (before) segments.push({ kind: "markdown", text: before })
    const embedKind = match[2].toLowerCase() as "frame" | "output"
    const id = decodeURIComponent(match[3])
    const alt = (match[1] ?? "").trim()
    if (embedKind === "frame") {
      const prev = segments[segments.length - 1]
      if (!before && prev?.kind === "frames") {
        prev.items.push({ id, alt })
      } else {
        segments.push({ kind: "frames", items: [{ id, alt }] })
      }
    } else {
      segments.push({ kind: "output", id, alt })
    }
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
  onVisibleCharsChange,
}: {
  text: string
  streaming?: boolean
  hydrated?: boolean
  stageNote?: boolean
  inlineMedia?: InlineWorkbenchMedia
  onVisibleCharsChange?: (count: number) => void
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

  const { revealedText, visibleCount, isPacing } = useSmoothedStreamText(
    text,
    Boolean(streaming),
    Boolean(hydrated),
  )
  useEffect(() => {
    onVisibleCharsChange?.(visibleCount)
  }, [onVisibleCharsChange, visibleCount])

  const liveActive = Boolean(streaming) || isPacing
  const preparedText = liveActive
    ? revealedText
        .replace(/!\[[^\]\n]*(?:\]\([^\s)]*)?$/, "")
        .replace(/(\[[^\]\n]*\])\([^\s)]*$/, "$1")
        .replace(/\[([^\[\]\n]*)\]$/, "$1")
        .replace(/(^|\n)\d{1,3}\.?$/, "$1")
        .replace(/(?<!\\)\*{1,2}$/, "")
    : revealedText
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
    () => (entering ? entranceAnimationFor(preparedText) : null),
    // Lock initial wave timing on mount so a settled block never restarts mid-wave.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [entering],
  )
  useEffect(() => {
    if (!entering || !entranceAnim) return
    const timer = window.setTimeout(() => setEntering(false), entranceAnim.totalMs)
    return () => window.clearTimeout(timer)
  }, [entering, entranceAnim])

  const streamAnim = liveActive && !prefersReducedMotion() ? STREAM_BLUR_OPTIONS : null
  const streamClassName = "ui-markdown text-sm leading-relaxed"

  return (
    <div className="ui-th-message" data-stage-note={stageNote ? "true" : undefined}>
      {segments.map((seg, idx) => {
        if (seg.kind === "frames") {
          const seen = new Set<string>()
          const resolved: ProposalFrame[] = []
          for (const item of seg.items) {
            if (seen.has(item.id)) continue
            const frame = framesById.get(item.id)
            if (!frame) continue
            seen.add(item.id)
            resolved.push(item.alt ? { ...frame, intent: item.alt } : frame)
          }
          if (!resolved.length) return null
          // If this frame block sits at the very tail of a still-streaming reply and more
          // frames are expected, wait until the consecutive embed block completes to avoid 1→5 resize jumps.
          const isTrailingStreamingDeck =
            Boolean(streaming) &&
            idx === segments.length - 1 &&
            framesById.size > resolved.length
          if (isTrailingStreamingDeck) return null
          return (
            <div
              key={`frames-${resolved[0].snapshot_id}-${idx}`}
              className="motion-safe:animate-in motion-safe:fade-in-0 duration-300"
            >
              <StyleFrames
                frames={resolved}
                surface="chat"
              />
            </div>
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
                  workbench?.openWorkbench({ tab: "player", outputId, title: seg.alt, autoPlay: true }))}
              />
            </div>
          )
        }
        const isLast = idx === segments.length - 1
        const liveStream = Boolean(liveActive && isLast && streamAnim)
        const activeAnim = liveStream ? streamAnim : entering ? entranceAnim?.options : undefined
        return (
          <Streamdown
            key={`md-${idx}`}
            mode={liveActive && isLast ? "streaming" : "static"}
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
