import { useCallback, useEffect, useState } from "react"
import { useTypewriter } from "./useTypewriter"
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
  if ((obj.kind === "source_frames" || obj.kind === "preview") && Array.isArray(obj.times)) {
    const times = obj.times.filter((n): n is number => typeof n === "number" && Number.isFinite(n))
    const sampled = times.map(n => Number(n.toFixed(3))).join(zh ? "、" : ", ")
    if (obj.kind === "preview" && typeof obj.version === "number") {
      const medium = obj.video ? (zh ? "视频" : "Video") : (zh ? "画面" : "Frames")
      const points = sampled && (zh ? "取样 " + sampled + " 秒" : "Samples at " + sampled + " s")
      return [`v${obj.version}`, medium, points].filter(Boolean).join(" · ")
    }
    return [typeof obj.name === "string" && obj.name, sampled && sampled + (zh ? " 秒" : " s")].filter(Boolean).join(" · ")
  }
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
          // A failed call can retain its active translation key. Use the
          // neutral operation and the actual terminal state in that case.
          const state = isError ? t("chat.callState.failed")
            : c.status === "awaiting_approval" ? t("chat.callState.awaiting_authorization")
            : c.status === "cancelled" || (c.status === "active" && !live) ? t("chat.callState.cancelled")
            : null
          return {
            id: c.id,
            label: state ? `${c.label} · ${state}` : c.key ? t(c.key, { defaultValue: c.label }) : c.label,
            kind: isError ? "error" : "step",
            status: c.status === "active" && live ? "running" : isError ? "error" : "done",
            meta: c.duration_ms == null ? undefined : formatElapsed(c.duration_ms),
            detail: rows.length > 0 ? (
              <dl className="space-y-1 text-xs">
                {rows.map(([title, text]) => (
                  <div key={title} className="flex flex-wrap items-baseline gap-1.5">
                    <dt className="text-muted-foreground">{title}</dt>
                    <dd className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere] text-foreground/85">{text}</dd>
                  </div>
                ))}
              </dl>
            ) : undefined,
          }
        })}
      />
    </div>
  )
}

function StageNote({
  text,
  hydrated,
  collapsed,
  stopped,
  onDrainedLength,
}: {
  text: string
  hydrated: boolean
  collapsed: boolean
  stopped: boolean
  onDrainedLength?: (length: number) => void
}) {
  const { shown, drained } = useTypewriter(text, { immediate: hydrated || collapsed, paused: stopped })
  useEffect(() => {
    if (drained) onDrainedLength?.(text.length)
  }, [drained, text.length, onDrainedLength])
  return <AssistantText text={shown} stageNote hydrated={hydrated} streaming={!drained && !stopped} />
}

function AskRow({ item, active }: {
  item: Extract<WorkItem, { kind: "inline_ask" }>
  active?: "waiting" | "thinking"
}) {
  const { t } = useTranslation()
  const label = active === "waiting" ? t("chat.activity.askUser")
    : active === "thinking" ? t("chat.thinking")
    : item.status === "skipped" ? t("chat.steps.skipped")
    : item.status === "answered" ? t("chat.activity.askUserDone") : t("chat.turnStopped")
  return (
    <div data-slot="inline-ask">
      <ThinkingState
        live={!!active}
        headerLabel={label}
        steps={active === "waiting" ? [] : [{
          id: item.id, kind: "step", status: "done", label: item.question,
          detail: item.answer_summary && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{item.answer_summary}</p>,
        }]}
      />
    </div>
  )
}

function WorkEntry({
  item,
  hydrated,
  collapsed,
  stopped,
  onDrainedLength,
}: {
  item: WorkItem
  hydrated: boolean
  collapsed: boolean
  stopped: boolean
  onDrainedLength?: (length: number) => void
}) {
  if (item.kind === "action_run") return <RunRow run={item} allowLive={false} />
  if (item.kind === "inline_ask") return <AskRow item={item} />
  return (
    <StageNote
      text={item.text}
      hydrated={hydrated}
      collapsed={collapsed}
      stopped={stopped}
      onDrainedLength={onDrainedLength}
    />
  )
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
  restored,
  paused,
}: {
  paused?: boolean
  work: NonNullable<Turn["work"]>
  status: Turn["status"]
  hydrated?: boolean
  restored?: Turn["work"]
}) {
  const { t } = useTranslation()
  // Stop also closes a journal manually opened while the final reply was streaming.
  const mode = !work.collapsed ? "live" : status === "stopped" ? "stopped" : "settled"
  const [expanded, setExpanded] = useState<typeof mode | null>(null)
  const [drainedLengths, setDrainedLengths] = useState<Record<string, number>>({})
  const markDrained = useCallback((id: string, length: number) => {
    setDrainedLengths((prev) => (prev[id] === length ? prev : { ...prev, [id]: length }))
  }, [])
  if (expanded && expanded !== mode) setExpanded(null)
  const open = !work.collapsed || expanded === mode
  const last = work.items.at(-1)
  const active = last?.kind === "action_run" && last.status !== "done" ? last : null
  // One live row across the dock handoff and the first post-answer tokens.
  const ask = last?.kind === "inline_ask" && !work.collapsed &&
    (status === "awaiting_user_reply" || status === "working") ? last : null
  const entries = active || ask ? work.items.slice(0, -1) : work.items
  const firstNote = entries.findIndex(item => item.kind === "note")
  const visible = work.collapsed ? entries : entries.filter((item, index) =>
    item.kind !== "note" || index === firstNote || work.items[index + 1]?.kind === "inline_ask" || !isRoutineUpdate(item.text)
  )
  // Gate subsequent rows in live streaming until the active StageNote finishes its typewriter drain,
  // so Thinking / next action rows never jump ahead of prose that is still typing.
  const blockingIndex = !work.collapsed && status !== "stopped" && !hydrated
    ? visible.findIndex((item) => {
        if (item.kind !== "note" || !item.text) return false
        if (restored?.items.some((saved) => saved.id === item.id)) return false
        return (drainedLengths[item.id] ?? -1) < item.text.length
      })
    : -1
  const gatedVisible = blockingIndex === -1 ? visible : visible.slice(0, blockingIndex + 1)
  const noteTyping = blockingIndex !== -1
  const plan = work.steps?.length ? <StepsPlanCard steps={work.steps} /> : null
  const label = work.collapsed
    ? t("chat.activityFold.worked", { elapsed: formatElapsed(work.elapsed_ms) })
    : undefined
  const hasDetails = work.items.length > 0 || Boolean(work.steps?.length)
  if (!hasDetails) {
    if (work.collapsed && status !== "stopped") return null
    const live = status === "working"
    return (
      <ThinkingState
        live={live}
        headerLabel={
          live
            ? t("chat.thinking")
            : t("chat.activityFold.worked", { elapsed: formatElapsed(work.elapsed_ms) })
        }
        steps={[]}
        startedAtMs={live && !paused ? work.started_at_ms : undefined}
      />
    )
  }
  return (
    <ToolCallGroup label={label} open={open} onOpenChange={(open) => setExpanded(open ? mode : null)}>
      <div className="flex min-w-0 flex-col gap-1.5 [--work-inset:3px] md:gap-3 md:[--work-inset:8px]">
        {work.collapsed && plan}
        {gatedVisible.map((item) => (
          <WorkEntry
            key={item.id}
            item={item}
            hydrated={hydrated || !!restored?.items.some(saved => saved.id === item.id)}
            collapsed={work.collapsed}
            stopped={status === "stopped"}
            onDrainedLength={item.kind === "note" ? (len) => markDrained(item.id, len) : undefined}
          />
        ))}
        {!work.collapsed && plan}
        {noteTyping ? null : ask ? (
          <AskRow key={ask.id} item={ask} active={status === "awaiting_user_reply" ? "waiting" : "thinking"} />
        ) : active ? (
          <RunRow run={active} paused={paused} allowLive={status === "working"} />
        ) : !work.collapsed && status === "working" ? (
          <ThinkingState live headerLabel={t("chat.thinking")} steps={[]} />
        ) : null}
      </div>
    </ToolCallGroup>
  )
}
