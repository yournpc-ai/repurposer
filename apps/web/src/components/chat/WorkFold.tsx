import { useState } from "react"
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
  if (typeof obj.preset === "string" && obj.preset) {
    parts.push(zh ? `预设：${obj.preset}` : `Preset: ${obj.preset}`)
  }
  if (typeof obj.kind === "string" && obj.kind && !obj.role && !obj.preset) {
    parts.push(obj.kind)
  }
  if (parts.length > 0) return parts.join(" · ")
  return Object.entries(obj)
    .filter(([, v]) => v != null && v !== "" && v !== false && v !== 0)
    .map(([k, v]) => `${k.replace(/_/g, " ")}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`)
    .join(" · ")
}

function RunRow({ run }: { run: ActionRun }) {
  const { t, i18n } = useTranslation()
  const zh = (i18n?.language || "").toLowerCase().startsWith("zh")
  const live = run.status === "running" || run.status === "thinking"
  const label = run.status === "thinking" ? t("chat.thinking") : run.active_label || run.summary
  return (
    <div data-slot="action-run" data-status={run.status}>
      <ThinkingState
        live={live}
        headerLabel={label}
        startedAtMs={live ? run.started_at_ms : undefined}
        elapsedLabel={!live ? formatElapsed(run.elapsed_ms) : undefined}
        steps={run.calls.map((c) => {
          const isError = c.status !== "awaiting_approval" && (Boolean(c.error) || c.status === "failed")
          const rows = (
            [
              [t("chat.activityFold.parameters"), c.detail],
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

function WorkEntry({ item }: { item: WorkItem }) {
  if (item.kind === "action_run") return <RunRow run={item} />
  if (item.kind === "inline_ask")
    return (
      <div data-slot="inline-ask" className="text-sm text-muted-foreground">
        <p>{item.question}</p>
        {item.answer_summary && <p>{item.answer_summary}</p>}
      </div>
    )
  return <AssistantText text={item.text} stageNote hydrated />
}

export function WorkFold({ work, status }: { work: NonNullable<Turn["work"]>; status: Turn["status"] }) {
  const { t } = useTranslation()
  const [choice, setChoice] = useState({ collapsed: work.collapsed, open: !work.collapsed })
  if (choice.collapsed !== work.collapsed) setChoice({ collapsed: work.collapsed, open: !work.collapsed })
  const open = !work.collapsed || choice.open
  const last = work.items.at(-1)
  const active = last?.kind === "action_run" && last.status !== "done" ? last : null
  const plan = work.steps?.length ? <StepsPlanCard steps={work.steps} /> : null
  const label = work.collapsed
    ? t("chat.activityFold.worked", { elapsed: formatElapsed(work.elapsed_ms) })
    : undefined
  const hasDetails = work.items.length > 0 || Boolean(work.steps?.length)
  if (!hasDetails) {
    if (work.collapsed) {
      return <ToolCallGroup label={label} open={false} expandable={false} onOpenChange={() => {}}>{null}</ToolCallGroup>
    }
    const live = status === "working"
    return (
      <ThinkingState live={live} headerLabel={t("chat.thinking")} steps={[]}
        startedAtMs={live ? work.started_at_ms : undefined}
        elapsedLabel={!live ? formatElapsed(work.elapsed_ms) : undefined} />
    )
  }
  return (
    <ToolCallGroup label={label} open={open} onOpenChange={(open) => setChoice({ collapsed: true, open })}>
      <div className="flex flex-col gap-3">
        {work.collapsed && plan}
        {(active ? work.items.slice(0, -1) : work.items).map((item) => (
          <WorkEntry key={item.id} item={item} />
        ))}
        {!work.collapsed && plan}
        {active && <RunRow run={active} />}
      </div>
    </ToolCallGroup>
  )
}
