import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { ToolCallGroup } from "@/components/ui/tool-call-group-clean"
import { ThinkingState } from "@/components/ui/thinking-state-clean"
import { formatElapsed } from "@/lib/elapsed"
import { AssistantText } from "./rows/AssistantText"
import { StepsPlanCard } from "./StepsPlanCard"
import type { ActionRun, Turn, WorkItem } from "./store/threadReducer"

function formatStepSummary(value: unknown, zh: boolean): string {
  if (typeof value === "string") return value
  if (typeof value !== "object" || value === null || Array.isArray(value)) return String(value)
  const obj = value as Record<string, unknown>
  const parts: string[] = []
  if (typeof obj.error === "string" && obj.error.trim()) parts.push(obj.error.trim())
  if (obj.delivered_to_chat === true && obj.role === "export") {
    parts.push(zh ? "成片已导出并交付" : "MP4 exported and delivered")
  } else if (typeof obj.status === "string" && obj.status !== "available") {
    const statusMap: Record<string, [string, string]> = {
      failed: ["失败", "Failed"],
      cancelled: ["已取消", "Cancelled"],
      declined: ["已取消", "Declined"],
      quality_blocked: ["质检未通过", "Blocked by quality check"],
    }
    const pair = statusMap[obj.status]
    parts.push(pair ? (zh ? pair[0] : pair[1]) : obj.status)
  } else if (typeof obj.role === "string") {
    const roleMap: Record<string, [string, string]> = {
      export: ["成片导出完成", "Export complete"],
      image: ["图片已生成", "Image ready"],
      video: ["视频镜头已生成", "Video shot ready"],
      narration: ["旁白已就绪", "Narration ready"],
      music: ["配乐已就绪", "Music ready"],
      effect: ["音效已就绪", "SFX ready"],
      foreground: ["前景抠像已就绪", "Subject matte ready"],
    }
    const pair = roleMap[obj.role]
    if (pair) parts.push(zh ? pair[0] : pair[1])
  }
  if (typeof obj.charged_credits === "number" && obj.charged_credits > 0) {
    parts.push(zh ? `消耗 ${obj.charged_credits} 积分` : `${obj.charged_credits} credits`)
  } else if (typeof obj.reserved_credits === "number" && obj.reserved_credits > 0) {
    parts.push(zh ? `预占 ${obj.reserved_credits} 积分` : `${obj.reserved_credits} credits held`)
  }
  return parts.join(" · ")
}

function RunRow({ run, allowLive = true, paused }: { run: ActionRun; allowLive?: boolean; paused?: boolean }) {
  const { t, i18n } = useTranslation()
  const zh = (i18n?.language || "").toLowerCase().startsWith("zh")
  const live = allowLive && (run.status === "running" || run.status === "thinking")
  const label = live && run.status === "thinking" ? t("chat.thinking") : live ? run.active_label || run.summary : run.summary
  return (
    <div data-slot="action-run" data-status={run.status}>
      <ThinkingState
        live={live}
        headerLabel={label}
        startedAtMs={live && !paused ? run.started_at_ms : undefined}
        elapsedLabel={!live ? formatElapsed(run.elapsed_ms) : undefined}
        steps={run.calls.map((c) => {
          const isError = c.status !== "awaiting_approval" && (Boolean(c.error) || c.status === "failed")
          const rows = (
            [
              [t("chat.activityFold.result"), c.receipt],
              [t("chat.activityFold.error"), c.error],
            ] as const
          )
            .filter(([, value]) => value != null)
            .map(([title, value]) => [title, formatStepSummary(value, zh)] as const)
            .filter(([, text]) => text.length > 0)
          return {
          id: c.id,
          label: c.key ? t(c.key, { defaultValue: c.label }) : c.label,
          kind: isError ? "error" : "step",
          status: c.status === "active" && live ? "running" : isError ? "error" : "done",
          meta: c.duration_ms == null ? undefined : formatElapsed(c.duration_ms),
          detail:
            rows.length > 0 ? (
              <dl className="space-y-1 text-xs">
                {rows.map(([title, text]) => (
                  <div key={title} className="flex flex-wrap items-baseline gap-1.5">
                    <dt className="text-muted-foreground">{title}</dt>
                    <dd className="whitespace-pre-wrap break-words text-foreground/85">{text}</dd>
                  </div>
                ))}
              </dl>
            ) : undefined,
        }})}
      />
    </div>
  )
}

function StageNote({
  text,
  hydrated,
  collapsed,
  stopped,
}: {
  text: string
  hydrated: boolean
  collapsed: boolean
  stopped: boolean
}) {
  const characters = Array.from(text)
  const total = characters.length
  const immediate = hydrated || collapsed
  const [length, setLength] = useState(immediate ? total : 0)
  const drained = immediate || length >= total
  useEffect(() => {
    if (immediate) {
      setLength(total)
      return
    }
    if (drained || stopped) return
    const timer = setInterval(
      () => setLength((n) => Math.min(total, n + Math.max(2, Math.ceil((total - n) / 10)))),
      24,
    )
    return () => clearInterval(timer)
  }, [drained, total, immediate, stopped])
  const painted = drained ? text : characters.slice(0, length).join("")
  const pending = !drained && /\[([^\]\n]+)\]\(([^)\s]*)$/.exec(painted)
  let shown = painted
  if (pending && ("#workbench:".startsWith(pending[2]) || pending[2].startsWith("#workbench:"))) {
    shown = painted.slice(0, pending.index + pending[1].length + 2)
  }
  return <AssistantText text={shown} stageNote hydrated={hydrated} streaming={!drained && !stopped} />
}

function WorkEntry({
  item,
  hydrated,
  collapsed,
  stopped,
}: {
  item: WorkItem
  hydrated: boolean
  collapsed: boolean
  stopped: boolean
}) {
  if (item.kind === "action_run") return <RunRow run={item} allowLive={false} />
  if (item.kind === "inline_ask")
    return (
      <div data-slot="inline-ask" className="text-sm text-muted-foreground">
        <p>{item.question}</p>
        {item.answer_summary && <p>{item.answer_summary}</p>}
      </div>
    )
  return <StageNote text={item.text} hydrated={hydrated} collapsed={collapsed} stopped={stopped} />
}

// Hide routine first-person progress only in the live view. Leave the journal,
// question leads and unfamiliar wording intact, including during hydration.
function isRoutineUpdate(text: string) {
  const note = text.trim()
  // Keep multi-clause explanations, measurements, findings and links visible.
  if (/[0-9，,：:；;\n]|[。.!！]\s*\S|发现|不一致|冲突|错误|遮挡|截断|\b(?:found|mismatch|conflict|error|obscured|clipped)\b/i.test(note)) return false
  if (/[?？]|但|因为|所以|为了|改为|改用|改成|换成|保留|选择|口吻|需要你|缺少|无法|建议|决定|实测|已完成|\b(?:but|because|instead|need you|missing|unable|recommend|decided|measured|finished)\b/i.test(note)) return false
  if (!/核对|对齐|复核|预览|通看|审片|录好|录完整|已录|\b(?:check|align|review|preview|render|verify|sync)\b/i.test(note)) return false
  return /^(?:我(?:会|来|再|先|接着|继续|正在|用|把|将)|接下来我|I(?:['’]ll| will|['’]m going to| am going to)\s)/i.test(note)
}

export function WorkFold({
  work,
  status,
  hydrated = true,
  paused,
}: {
  paused?: boolean
  work: NonNullable<Turn["work"]>
  status: Turn["status"]
  hydrated?: boolean
}) {
  const { t } = useTranslation()
  const [choice, setChoice] = useState({ collapsed: work.collapsed, open: !work.collapsed })
  if (choice.collapsed !== work.collapsed) setChoice({ collapsed: work.collapsed, open: !work.collapsed })
  const open = !work.collapsed || choice.open
  const last = work.items.at(-1)
  const active = last?.kind === "action_run" && last.status !== "done" ? last : null
  const entries = active ? work.items.slice(0, -1) : work.items
  const firstNote = entries.findIndex(item => item.kind === "note")
  const visible = work.collapsed ? entries : entries.filter((item, index) =>
    item.kind !== "note" || index === firstNote || entries[index + 1]?.kind === "inline_ask" || !isRoutineUpdate(item.text)
  )
  const plan = work.steps?.length ? <StepsPlanCard steps={work.steps} /> : null
  const label = work.collapsed
    ? t("chat.activityFold.worked", { elapsed: formatElapsed(work.elapsed_ms) })
    : undefined
  const hasDetails = work.items.length > 0 || Boolean(work.steps?.length)
  if (!hasDetails) {
    if (work.collapsed) return null
    const live = status === "working"
    return (
      <ThinkingState live={live} headerLabel={t("chat.thinking")} steps={[]}
        startedAtMs={live && !paused ? work.started_at_ms : undefined}
        elapsedLabel={!live ? formatElapsed(work.elapsed_ms) : undefined} />
    )
  }
  return (
    <ToolCallGroup label={label} open={open} onOpenChange={(open) => setChoice({ collapsed: true, open })}>
      <div className="flex flex-col gap-1.5 md:gap-3">
        {work.collapsed && plan}
        {visible.map((item) => (
          <WorkEntry
            key={item.id}
            item={item}
            hydrated={hydrated}
            collapsed={work.collapsed}
            stopped={status === "stopped"}
          />
        ))}
        {!work.collapsed && plan}
        {active ? (
          <RunRow run={active} paused={paused} />
        ) : !work.collapsed && status === "working" ? (
          <ThinkingState live headerLabel={t("chat.thinking")} steps={[]} />
        ) : null}
      </div>
    </ToolCallGroup>
  )
}
