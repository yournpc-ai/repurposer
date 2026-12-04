import { useState } from "react"
import { useTranslation } from "react-i18next"
import { ToolCallGroup } from "@/components/ui/tool-call-group-clean"
import { ThinkingState } from "@/components/ui/thinking-state-clean"
import { formatElapsed, useNow } from "@/lib/elapsed"
import { AssistantText } from "./rows/AssistantText"
import { StepsPlanCard } from "./StepsPlanCard"
import type { ActionRun, Turn, WorkItem } from "./store/threadReducer"

function RunRow({ run }: { run: ActionRun }) {
  const { t } = useTranslation()
  const live = run.status === "running" || run.status === "thinking"
  const now = useNow(live)
  const elapsed = formatElapsed(live && now ? Math.max(run.elapsed_ms, now - run.started_at_ms) : run.elapsed_ms)
  const label = run.status === "thinking" ? t("chat.thinking") : run.active_label || run.summary
  return (
    <div data-slot="action-run" data-status={run.status}>
      <ThinkingState
        live={live}
        headerLabel={`${label} · ${elapsed}`}
        steps={run.calls.map((c) => ({
          id: c.id,
          label: c.key ? t(c.key, { defaultValue: c.label }) : c.label,
          kind: c.error || c.status === "failed" ? "error" : "step",
          status: c.status === "active" && live ? "running" : c.error || c.status === "failed" ? "error" : "done",
          meta: c.duration_ms == null ? undefined : formatElapsed(c.duration_ms),
          detail:
            c.error || c.detail || c.receipt ? (
              <dl className="space-y-1 text-xs">
                {(
                  [
                    [t("chat.activityFold.parameters"), c.detail],
                    [t("chat.activityFold.result"), c.receipt],
                    [t("chat.activityFold.error"), c.error],
                  ] as const
                )
                  .filter(([, value]) => value != null)
                  .map(([title, value]) => (
                    <div key={title}>
                      <dt>{title}</dt>
                      <dd className="whitespace-pre-wrap break-words">
                        {typeof value === "string" ? value : JSON.stringify(value, null, 2)}
                      </dd>
                    </div>
                  ))}
              </dl>
            ) : undefined,
        }))}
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

export function WorkFold({ work }: { work: NonNullable<Turn["work"]> }) {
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
