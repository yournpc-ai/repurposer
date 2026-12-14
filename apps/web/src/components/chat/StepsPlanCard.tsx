import { useTranslation } from "react-i18next"
import { Card } from "@/components/ui/card-clean"
import { CheckCircle2, AlertCircle, Pause, MinusCircle, Circle } from "@/components/ui/icons"
import { cn } from "@/lib/utils"
import type { StepPlanItem } from "@/lib/workbench"

export function StepsPlanCard({ steps }: { steps: StepPlanItem[] }) {
  const { t } = useTranslation()
  if (!steps.length) return null
  return (
    <Card
      as="section"
      data-testid="steps-plan-card"
      className="w-full"
      style={{
        marginBlock: "var(--work-inset, 0px)",
        ["--ui-crdc-pad" as string]: "12px 14px",
        ["--ui-crdc-radius" as string]: "12px",
      }}
    >
      <ul className="flex flex-col gap-2" aria-label={t("chat.steps.ariaLabel")}>
        {steps.map((item, idx) => (
          <li
            key={`${idx}:${item.title}`}
            data-status={item.status}
            className="flex items-center gap-2.5 text-[13px] leading-5"
          >
            <span className="flex size-4 shrink-0 items-center justify-center" aria-hidden="true">
              {item.status === "done" ? (
                <CheckCircle2 className="size-3.5 text-muted-foreground/75" />
              ) : item.status === "in_progress" ? (
                <span className="ui-conv-dots">
                  <i className="bg-foreground/85" style={{ animationDelay: "0ms" }} />
                  <i className="bg-foreground/85" style={{ animationDelay: "180ms" }} />
                  <i className="bg-foreground/85" style={{ animationDelay: "360ms" }} />
                </span>
              ) : item.status === "failed" ? (
                <AlertCircle className="size-3.5 text-destructive" />
              ) : item.status === "stopped" ? (
                <Pause className="size-3 text-muted-foreground/75" />
              ) : item.status === "skipped" ? (
                <MinusCircle className="size-3.5 text-muted-foreground/55" />
              ) : (
                <Circle className="size-3.5 text-muted-foreground/35" />
              )}
            </span>
            <span
              dir="auto"
              className={cn(
                "min-w-0 flex-1 break-words",
                item.status === "in_progress"
                  ? "font-medium text-foreground"
                  : item.status === "failed"
                    ? "text-destructive"
                    : item.status === "skipped"
                      ? "text-muted-foreground/65 line-through"
                      : "text-muted-foreground",
              )}
            >
              {item.title}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  )
}
