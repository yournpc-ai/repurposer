import { useRef } from "react"
import { useTranslation } from "react-i18next"

import { ModelPicker, type ModelEffort } from "@/components/ui/model-picker-clean"
import type { useComposerModels } from "@/lib/composerModels"
import type { ReasoningEffort } from "@/lib/reasoningEffort"
import { ReasoningEffortPill } from "./ReasoningEffortPill"

const modalities = ["music", "video", "voice", "image"] as const

export function ComposerModelPicker({ selection, effort, onEffortChange, disabled, side, "data-tour": tour }: {
  selection: ReturnType<typeof useComposerModels>
  effort: ReasoningEffort
  onEffortChange: (level: ReasoningEffort) => void
  disabled: boolean
  side: "top" | "bottom"
  "data-tour"?: string
}) {
  const { t } = useTranslation()
  const lastExtended = useRef<ModelEffort>("xhigh")
  const { model, catalog, selectModel } = selection
  if (!model || !catalog?.models.length) {
    return <ReasoningEffortPill value={effort} onChange={onEffortChange} disabled={disabled} side={side} data-tour={tour} />
  }

  const maxRate = Math.max(...Object.values(catalog.output_usd_per_million))
  const models = catalog.models.map(id => {
    const flash = id === "MiniMax-M3.1-Flash"
    const rate = catalog.output_usd_per_million[id]
    const creditsRate = catalog.output_credits_per_million?.[id]
    return {
      id,
      name: flash ? "M3.1 Flash" : "M4",
      icon: flash ? "F" : "M",
      description: t(flash ? "composer.modelPicker.flash" : "composer.modelPicker.m4"),
      // Five-segment relative tiers for MiniMax's fast and flagship model profiles.
      speed: flash ? 5 : 3,
      quality: flash ? 4 : 5,
      cost: Math.max(1, Math.round(5 * rate / maxRate)),
      pricePerM: rate,
      creditsPerM: creditsRate,
    }
  })
  return <ModelPicker
    models={models}
    value={model}
    onChange={selectModel}
    thinking={effort !== "low"}
    effort={effort === "low" ? lastExtended.current : effort}
    onThinkingChange={enabled => {
      if (effort !== "low") lastExtended.current = effort
      onEffortChange(enabled ? lastExtended.current : "low")
    }}
    onEffortChange={onEffortChange}
    mediaDetails={
      <dl className="grid gap-1.5 py-2 pr-3 pl-9">
        {modalities.map(kind => (
          <div key={kind} className="flex items-center justify-between gap-2 text-xs">
            <dt>{t(`composer.modelPicker.${kind}`)}</dt>
            <dd className="text-muted-foreground">{catalog.media[kind]}</dd>
          </div>
        ))}
      </dl>
    }
    disabled={disabled}
    data-tour={tour}
    side={side}
    align="end"
  />
}
