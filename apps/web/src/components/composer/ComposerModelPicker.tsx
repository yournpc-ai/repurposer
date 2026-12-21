import { useRef } from "react"
import { useTranslation } from "react-i18next"

import { ModelPicker, type ModelEffort, type PickerModel } from "@/components/ui/model-picker-clean"
import type { useComposerModels } from "@/lib/composerModels"
import { useDesktopShell } from "@/lib/desktop"
import type { ReasoningEffort } from "@/lib/reasoningEffort"
import { ReasoningEffortPill } from "./ReasoningEffortPill"

const modalities = ["music", "video", "voice", "image"] as const

const MODEL_PROFILES: Record<
  string,
  { name: string; icon: string; descKey: string; speed: number; quality: number }
> = {
  "MiniMax-M4": {
    name: "MiniMax M4",
    icon: "M",
    descKey: "composer.modelPicker.m4",
    speed: 3,
    quality: 5,
  },
  "DeepSeek-Flash": {
    name: "DeepSeek Flash",
    icon: "D",
    descKey: "composer.modelPicker.deepseekFlash",
    speed: 4,
    quality: 3.5,
  },
  "MiniMax-M3.1-Flash": {
    name: "MiniMax M3.1 Flash",
    icon: "F",
    descKey: "composer.modelPicker.flash",
    speed: 5,
    quality: 2,
  },
}

const PROVIDER_GLYPH: Record<string, string> = {
  minimax: "M",
  deepseek: "D",
  gemini: "G",
  openai: "O",
  agy: "A",
  "claude-code": "C",
}

export function ComposerModelPicker({
  selection,
  effort,
  onEffortChange,
  disabled,
  side,
  "data-tour": tour,
}: {
  selection: ReturnType<typeof useComposerModels>
  effort: ReasoningEffort
  onEffortChange: (level: ReasoningEffort) => void
  disabled: boolean
  side: "top" | "bottom"
  "data-tour"?: string
}) {
  const { t } = useTranslation()
  const { isDesktop } = useDesktopShell()
  const lastExtended = useRef<ModelEffort>("xhigh")
  const { model, catalog, localModels = [], selectModel } = selection
  if (!model || !catalog?.models.length) {
    return (
      <ReasoningEffortPill
        value={effort}
        onChange={onEffortChange}
        disabled={disabled}
        side={side}
        data-tour={tour}
      />
    )
  }

  const showGroups = isDesktop && localModels.length > 0
  const maxRate = Math.max(...Object.values(catalog.output_usd_per_million))
  const cloudItems: PickerModel[] = catalog.models.map((id) => {
    const profile = MODEL_PROFILES[id] ?? {
      name: id,
      icon: id.slice(0, 1).toUpperCase(),
      descKey: "composer.modelPicker.flash",
      speed: 3,
      quality: 3,
    }
    const rate = catalog.output_usd_per_million[id]
    const creditsRate = catalog.output_credits_per_million?.[id]
    return {
      id,
      name: profile.name,
      icon: profile.icon,
      description: t(profile.descKey),
      speed: profile.speed,
      quality: profile.quality,
      cost: Math.max(1, Math.round((5 * rate) / maxRate)),
      pricePerM: rate,
      creditsPerM: creditsRate,
      group: showGroups ? t("composer.modelPicker.cloudGroup") : undefined,
    }
  })

  const cliItems: PickerModel[] = isDesktop
    ? localModels
        .filter((item) => item.kind === "cli" || item.id.startsWith("cli:"))
        .map((item) => {
          const fiveHour = item.quota?.fiveHourPct
          const weekly = item.quota?.weeklyPct
          const badge =
            typeof fiveHour === "number"
              ? t("composer.modelPicker.cliQuotaBadge", { pct: fiveHour })
              : t("composer.modelPicker.cliBadge")
          const captionText =
            typeof fiveHour === "number" && typeof weekly === "number"
              ? t("composer.modelPicker.cliQuotaRate", { fiveHour, weekly })
              : t("composer.modelPicker.cliRate")
          return {
            id: item.id,
            name: item.name,
            icon: PROVIDER_GLYPH[item.provider] ?? item.providerName.slice(0, 1).toUpperCase(),
            description: item.description,
            speed: item.speed,
            quality: item.quality,
            cost: 0,
            group: t("composer.modelPicker.cliGroup"),
            badge,
            captionText,
          }
        })
    : []

  const apiKeyItems: PickerModel[] = isDesktop
    ? localModels
        .filter((item) => item.kind !== "cli" && !item.id.startsWith("cli:"))
        .map((item) => ({
          id: item.id,
          name: item.name,
          icon: PROVIDER_GLYPH[item.provider] ?? item.providerName.slice(0, 1).toUpperCase(),
          description: item.description,
          speed: item.speed,
          quality: item.quality,
          cost: 0,
          group: t("composer.modelPicker.localGroup"),
          badge: t("composer.modelPicker.localBadge"),
          captionText: t("composer.modelPicker.localKeyRate"),
        }))
    : []

  const models = [...cloudItems, ...cliItems, ...apiKeyItems]

  return (
    <ModelPicker
      models={models}
      value={model}
      onChange={selectModel}
      thinking={effort !== "low"}
      effort={effort === "low" ? lastExtended.current : effort}
      onThinkingChange={(enabled) => {
        if (effort !== "low") lastExtended.current = effort
        onEffortChange(enabled ? lastExtended.current : "low")
      }}
      onEffortChange={onEffortChange}
      mediaDetails={
        <dl className="grid gap-1.5 py-2 pr-3 pl-9">
          {modalities.map((kind) => (
            <div key={kind} className="flex items-center justify-between gap-2 text-xs">
              <dt>{t(`composer.modelPicker.${kind}`)}</dt>
              <dd className="text-muted-foreground">{catalog.media[kind]}</dd>
            </div>
          ))}
        </dl>
      }
      footerAction={
        isDesktop
          ? {
              label: t("composer.modelPicker.manageLocal"),
              onClick: () =>
                window.dispatchEvent(
                  new CustomEvent("repurposer:open-settings", { detail: { section: "localModels" } }),
                ),
            }
          : undefined
      }
      disabled={disabled}
      data-tour={tour}
      side={side}
      align="end"
    />
  )
}
