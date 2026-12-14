/** Assistant prose — markdown, no bubble (Opus pattern). Streamdown parses
 * incomplete markdown safely mid-stream, so the live preview and the settled
 * message share one renderer. */

import { isValidElement, useMemo, type ComponentPropsWithoutRef, type ReactNode } from "react"
import { FileText, Film, Image as ImageIcon, Play, SlidersHorizontal, Sparkles } from "@/components/ui/icons"
import { defaultUrlTransform, Streamdown, type Components, type UrlTransform } from "streamdown"
import { useTranslation } from "react-i18next"

import {
  parseWorkbenchHref,
  useOptionalWorkbench,
  type WorkbenchOpenTarget,
} from "@/components/workbench/WorkbenchContext"
import { cn } from "@/lib/utils"
import { shouldAnimateEntrance } from "../video/presentation"

const workbenchSafeUrlTransform: UrlTransform = (url, key, node) => {
  if (typeof url === "string" && url.trim().startsWith("#workbench:")) {
    return url.trim()
  }
  return defaultUrlTransform(url, key, node)
}

// Let Streamdown apply changed blocks on its live path. A deferred transition
// can be starved by the next burst while a workbench preview is mounting.
// The shared typewriter is the only clock for the actual character reveal.
const liveBlocks = { duration: 0 }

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

export function AssistantText({
  text,
  streaming,
  hydrated,
  stageNote,
}: {
  text: string
  streaming?: boolean
  hydrated?: boolean
  stageNote?: boolean
}) {
  const components = useMemo<Components>(() => {
    return {
      a: AssistantLink,
      code: ({ children, className, ...rest }: ComponentPropsWithoutRef<"code">) => {
        const isBlock = Boolean(className && /\blanguage-/.test(className))
        if (isBlock) {
          return (
            <code className={className} {...rest}>
              {children}
            </code>
          )
        }
        return (
          <code
            className={cn(
              "mx-0.5 inline-flex items-center rounded-[5px] border border-border/55 bg-muted/55 px-1.5 py-[0.5px] font-mono text-[0.83em] font-normal leading-[1.35] text-foreground/90",
              className,
            )}
            {...rest}
          >
            {children}
          </code>
        )
      },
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

  return (
    <div className="ui-th-message" data-stage-note={stageNote ? "true" : undefined}>
      <Streamdown
        mode={streaming ? "streaming" : "static"}
        isAnimating={streaming}
        animated={streaming && liveBlocks}
        remend={{ linkMode: "text-only" }}
        components={components}
        urlTransform={workbenchSafeUrlTransform}
        className={cn(
          "text-sm leading-relaxed",
          shouldAnimateEntrance(hydrated) &&
            "motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-1 motion-safe:duration-300",
        )}
      >
        {streaming
          ? text.replace(/\[([^\[\]\n]*)\]$/, "$1")
              .replace(/(^|\n)\d{1,3}\.?$/, "$1")
              .replace(/(?<!\\)\*{1,2}$/, "")
          : text}
      </Streamdown>
    </div>
  )
}
