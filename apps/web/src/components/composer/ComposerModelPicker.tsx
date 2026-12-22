import { useRef } from "react"
import { useTranslation } from "react-i18next"

import {
  ModelPicker,
  type ModelEffort,
  type PickerModel,
  type PickerSection,
} from "@/components/ui/model-picker-clean"
import type { MediaModality, MediaModelOption, useComposerModels } from "@/lib/composerModels"
import type { ReasoningEffort } from "@/lib/reasoningEffort"
import { ReasoningEffortPill } from "./ReasoningEffortPill"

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
  "deepseek-v4.1-flash": {
    name: "DeepSeek V4.1 Flash",
    icon: "D",
    descKey: "composer.modelPicker.deepseekV41Flash",
    speed: 5,
    quality: 4,
  },
  "claude-sonnet-5.5": {
    name: "Claude Sonnet 5.5",
    icon: "C",
    descKey: "composer.modelPicker.claudeSonnet55",
    speed: 4,
    quality: 4.5,
  },
  "claude-opus-5.5": {
    name: "Claude Opus 5.5",
    icon: "C",
    descKey: "composer.modelPicker.claudeOpus55",
    speed: 3,
    quality: 5,
  },
  "gpt-5.2": {
    name: "GPT-5.2",
    icon: "G",
    descKey: "composer.modelPicker.gpt52",
    speed: 3.5,
    quality: 5,
  },
  "gemini-4-neon": {
    name: "Gemini 4 Neon",
    icon: "G",
    descKey: "composer.modelPicker.gemini4Neon",
    speed: 4,
    quality: 4.5,
  },
}

type MediaProfile = {
  icon: string
  descKey: string
  captionKey: string
  speed: number
  quality: number
  cost: number
}

const MEDIA_MODEL_PROFILES: Record<string, MediaProfile> = {
  "MiniMax-H3": {
    icon: "V",
    descKey: "composer.modelPicker.mediaModels.minimaxH3.desc",
    captionKey: "composer.modelPicker.mediaModels.minimaxH3.caption",
    speed: 3.5,
    quality: 4.5,
    cost: 3,
  },
  "H3-Highspeed": {
    icon: "V",
    descKey: "composer.modelPicker.mediaModels.minimaxH3.desc",
    captionKey: "composer.modelPicker.mediaModels.minimaxH3.caption",
    speed: 4.5,
    quality: 4,
    cost: 2.5,
  },
  "H3-Lite": {
    icon: "V",
    descKey: "composer.modelPicker.mediaModels.minimaxH3.desc",
    captionKey: "composer.modelPicker.mediaModels.minimaxH3.caption",
    speed: 5,
    quality: 3.5,
    cost: 1.5,
  },
  "seedance-2.0-mini": {
    icon: "S",
    descKey: "composer.modelPicker.mediaModels.seedance20Mini.desc",
    captionKey: "composer.modelPicker.mediaModels.seedance20Mini.caption",
    speed: 4,
    quality: 4.5,
    cost: 3.5,
  },
  "image-01": {
    icon: "I",
    descKey: "composer.modelPicker.mediaModels.image01.desc",
    captionKey: "composer.modelPicker.mediaModels.image01.caption",
    speed: 4.5,
    quality: 3.5,
    cost: 1,
  },
  "gpt-image-2": {
    icon: "G",
    descKey: "composer.modelPicker.mediaModels.gptImage2.desc",
    captionKey: "composer.modelPicker.mediaModels.gptImage2.caption",
    speed: 3,
    quality: 5,
    cost: 4,
  },
  "minimal-underscore-v3": {
    icon: "M",
    descKey: "composer.modelPicker.mediaModels.minimalUnderscoreV3.desc",
    captionKey: "composer.modelPicker.mediaModels.minimalUnderscoreV3.caption",
    speed: 5,
    quality: 2.5,
    cost: 0,
  },
  "music-3.0": {
    icon: "M",
    descKey: "composer.modelPicker.mediaModels.music30.desc",
    captionKey: "composer.modelPicker.mediaModels.music30.caption",
    speed: 3.5,
    quality: 4.5,
    cost: 2.5,
  },
  "speech-2.8-turbo": {
    icon: "N",
    descKey: "composer.modelPicker.mediaModels.speech28Turbo.desc",
    captionKey: "composer.modelPicker.mediaModels.speech28Turbo.caption",
    speed: 5,
    quality: 4,
    cost: 1.5,
  },
  "speech-2.8-hd": {
    icon: "N",
    descKey: "composer.modelPicker.mediaModels.speech28Hd.desc",
    captionKey: "composer.modelPicker.mediaModels.speech28Hd.caption",
    speed: 3.5,
    quality: 5,
    cost: 3,
  },
  "speech-2.6-hd": {
    icon: "N",
    descKey: "composer.modelPicker.mediaModels.speech28Hd.desc",
    captionKey: "composer.modelPicker.mediaModels.speech28Hd.caption",
    speed: 4,
    quality: 4,
    cost: 2,
  },
}

const initialGlyph = (label: string) => (label.match(/[\p{L}\p{N}]/u)?.[0] ?? "").toUpperCase()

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
  const { model, catalog, selectModel, mediaModels, selectMediaModel } = selection
  if (!model || !catalog?.models.length) {
    return <ReasoningEffortPill value={effort} onChange={onEffortChange} disabled={disabled} side={side} data-tour={tour} />
  }

  const rates = Object.values(catalog.output_usd_per_million).filter(value => Number.isFinite(value) && value > 0)
  const maxRate = rates.length ? Math.max(...rates) : 0
  const models: PickerModel[] = catalog.models.map(id => {
    const profile = MODEL_PROFILES[id] ?? {
      name: id,
      icon: initialGlyph(id),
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
      cost: maxRate > 0 && Number.isFinite(rate) ? Math.max(1, Math.round(5 * rate / maxRate)) : 1,
      pricePerM: rate,
      creditsPerM: creditsRate,
    }
  })

  const resolveMediaOptions = (kind: MediaModality): MediaModelOption[] => {
    const options = catalog.media_options?.[kind]
    if (options && options.length > 0) return options
    const fallbackId = mediaModels?.[kind] ?? catalog.media[kind]
    return fallbackId ? [{ id: fallbackId, label: fallbackId, provider: "" }] : []
  }

  const toMediaPickerModel = (option: MediaModelOption): PickerModel => {
    const profile = MEDIA_MODEL_PROFILES[option.id]
    if (profile) {
      return {
        id: option.id,
        name: option.label,
        icon: profile.icon,
        description: t(profile.descKey),
        caption: t(profile.captionKey),
        speed: profile.speed,
        quality: profile.quality,
        cost: profile.cost,
      }
    }
    const fallback = option.provider || undefined
    return {
      id: option.id,
      name: option.label,
      icon: initialGlyph(option.label),
      description: fallback,
      caption: fallback,
    }
  }

  const activeVideo = mediaModels?.video ?? catalog.media.video
  const activeImage = mediaModels?.image ?? catalog.media.image
  const activeMusic = mediaModels?.music ?? catalog.media.music
  const activeVoice = mediaModels?.voice ?? catalog.media.voice

  const videoModels = resolveMediaOptions("video").map(toMediaPickerModel)
  const imageModels = resolveMediaOptions("image").map(toMediaPickerModel)
  const musicModels = resolveMediaOptions("music").map(toMediaPickerModel)
  const voiceModels = resolveMediaOptions("voice").map(toMediaPickerModel)

  const sections: PickerSection[] = [
    {
      id: "chat",
      label: t("composer.modelPicker.tabs.chat"),
      groups: [
        {
          id: "chat",
          selectedId: model,
          onSelect: selectModel,
          closeOnPick: true,
          models,
        },
      ],
    },
  ]

  if (videoModels.length > 0) {
    sections.push({
      id: "video",
      label: t("composer.modelPicker.tabs.video"),
      count: videoModels.length,
      groups: [
        {
          id: "video",
          selectedId: activeVideo,
          onSelect: id => selectMediaModel("video", id),
          closeOnPick: false,
          models: videoModels,
        },
      ],
    })
  }

  if (imageModels.length > 0) {
    sections.push({
      id: "image",
      label: t("composer.modelPicker.tabs.image"),
      count: imageModels.length,
      groups: [
        {
          id: "image",
          selectedId: activeImage,
          onSelect: id => selectMediaModel("image", id),
          closeOnPick: false,
          models: imageModels,
        },
      ],
    })
  }

  const audioGroups = [
    musicModels.length > 0
      ? {
          id: "music",
          label: t("composer.modelPicker.music"),
          selectedId: activeMusic,
          onSelect: (id: string) => selectMediaModel("music", id),
          closeOnPick: false,
          models: musicModels,
        }
      : null,
    voiceModels.length > 0
      ? {
          id: "voice",
          label: t("composer.modelPicker.voice"),
          selectedId: activeVoice,
          onSelect: (id: string) => selectMediaModel("voice", id),
          closeOnPick: false,
          models: voiceModels,
        }
      : null,
  ].filter((group): group is NonNullable<typeof group> => group !== null)

  if (audioGroups.length > 0) {
    sections.push({
      id: "audio",
      label: t("composer.modelPicker.tabs.audio"),
      count: musicModels.length + voiceModels.length,
      groups: audioGroups,
    })
  }

  return <ModelPicker
    models={models}
    sections={sections}
    value={model}
    onChange={selectModel}
    thinking={effort !== "low"}
    effort={effort === "low" ? lastExtended.current : effort}
    onThinkingChange={enabled => {
      if (effort !== "low") lastExtended.current = effort
      onEffortChange(enabled ? lastExtended.current : "low")
    }}
    onEffortChange={onEffortChange}
    disabled={disabled}
    data-tour={tour}
    side={side}
    align="end"
  />
}
