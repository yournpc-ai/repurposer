import { useRef } from "react"
import { useTranslation } from "react-i18next"

import { DesktopModelPicker, type DesktopPickerModel } from "@/components/composer/DesktopModelPicker"
import { ModelBrandIcon } from "@/components/composer/ModelBrandIcons"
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
  const { model, catalog, localModels = [], refreshLocalModels, selectModel } = selection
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

  const mediaDetailsNode = (
    <dl className="grid gap-1.5 py-1.5 pr-2 pl-5">
      {modalities.map((kind) => (
        <div key={kind} className="grid grid-cols-[64px_1fr] items-baseline gap-2 text-xs">
          <dt className="text-muted-foreground">{t(`composer.modelPicker.${kind}`)}</dt>
          <dd className="m-0 text-right font-medium text-foreground">{catalog.media[kind]}</dd>
        </div>
      ))}
    </dl>
  )

  if (isDesktop) {
    const contextLabelFor = (id: string) => {
      const lower = id.toLowerCase()
      if (/claude|opus|sonnet|haiku/.test(lower)) return "200K"
      if (/gpt-5/.test(lower)) return "400K"
      if (/deepseek|gpt-4o|o3|o4/.test(lower)) return "128K"
      return "1M"
    }
    const effortsForApiModel = (provider: string, modelId: string): ReasoningEffort[] | undefined => {
      const lower = modelId.toLowerCase()
      if (provider === "anthropic") {
        if (/claude-(?:opus-4|sonnet-4|haiku-4-5|3-7-sonnet|5)/.test(lower)) {
          return ["low", "medium", "high", "xhigh", "max"]
        }
        return undefined
      }
      if (provider === "gemini") {
        return ["low", "medium", "high"]
      }
      if (provider === "openai") {
        if (/^(?:gpt-5|o1|o3|o4)/.test(lower)) return ["low", "medium", "high"]
        return undefined
      }
      if (provider === "minimax") {
        return ["low", "medium", "high", "xhigh", "max"]
      }
      return undefined
    }
    const cleanLocalDesc = (desc: string) =>
      desc.replace(/^(?:Antigravity|Claude Code)\s+subscription\s*·\s*/i, "").trim() || desc

    const localGroupLabel = t("composer.modelPicker.localBadge")
    const desktopCliItems: DesktopPickerModel[] = localModels
      .filter((item) => item.kind === "cli" || item.id.startsWith("cli:"))
      .map((item) => ({
        id: item.id,
        name: item.name,
        providerId: item.provider,
        description: cleanLocalDesc(item.description),
        group: localGroupLabel,
        sourceLabel: item.providerName,
        costLabel: t("composer.modelPicker.freeChatCredits"),
        contextLabel: contextLabelFor(item.model),
        efforts: item.efforts,
        quota: item.quota,
        isLocalCli: true,
      }))
    const desktopApiItems: DesktopPickerModel[] = localModels
      .filter((item) => item.kind !== "cli" && !item.id.startsWith("cli:"))
      .map((item) => ({
        id: item.id,
        name: item.name,
        providerId: item.provider,
        description: item.description,
        group: localGroupLabel,
        sourceLabel: item.providerName,
        costLabel: t("composer.modelPicker.freeChatCredits"),
        contextLabel: contextLabelFor(item.model),
        efforts: effortsForApiModel(item.provider, item.model),
        isLocalCli: false,
      }))
    const cloudMaxRate = Math.max(1, ...Object.values(catalog.output_usd_per_million))
    const desktopCloudItems: DesktopPickerModel[] = catalog.models.map((id) => {
      const profile = MODEL_PROFILES[id]
      const creditsRate = catalog.output_credits_per_million?.[id]
      const usdRate = catalog.output_usd_per_million[id]
      const costLabel =
        creditsRate !== undefined
          ? t("composer.modelPicker.creditRate", { credits: creditsRate })
          : usdRate !== undefined
            ? t("composer.modelPicker.rate", { price: `$${usdRate}` })
            : t("composer.modelPicker.cloudCreditsMeta")
      return {
        id,
        name: profile?.name ?? id,
        description: profile ? t(profile.descKey) : undefined,
        group: t("composer.modelPicker.cloudGroup"),
        sourceLabel: t("composer.modelPicker.cloudGroup"),
        costLabel,
        contextLabel: contextLabelFor(id),
        speed: profile?.speed,
        quality: profile?.quality,
        cost: usdRate !== undefined ? Math.max(1, Math.round((5 * usdRate) / cloudMaxRate)) : undefined,
        efforts: ["low", "medium", "high", "xhigh", "max"],
        isLocalCli: false,
      }
    })

    return (
      <DesktopModelPicker
        models={[...desktopCliItems, ...desktopApiItems, ...desktopCloudItems]}
        value={model}
        onChange={selectModel}
        onRefresh={refreshLocalModels ? () => refreshLocalModels(true) : undefined}
        effort={effort}
        onEffortChange={onEffortChange}
        mediaDetails={mediaDetailsNode}
        onManage={() =>
          window.dispatchEvent(new CustomEvent("repurposer:open-settings", { detail: { section: "localModels" } }))
        }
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
      icon: <ModelBrandIcon model={profile.name || id} className="size-3.5" />,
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
        .map((item) => ({
          id: item.id,
          name: item.name,
          icon: <ModelBrandIcon model={item.name || item.model} provider={item.provider} className="size-3.5" />,
          description: item.description,
          speed: item.speed,
          quality: item.quality,
          cost: 0,
          group: t("composer.modelPicker.cliGroup"),
          badge: t("composer.modelPicker.cliBadge"),
          captionText: t("composer.modelPicker.cliRate"),
        }))
    : []

  const apiKeyItems: PickerModel[] = isDesktop
    ? localModels
        .filter((item) => item.kind !== "cli" && !item.id.startsWith("cli:"))
        .map((item) => ({
          id: item.id,
          name: item.name,
          icon: <ModelBrandIcon model={item.name || item.model} provider={item.provider} className="size-3.5" />,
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
