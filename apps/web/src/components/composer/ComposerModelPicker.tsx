import { useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import { QuotaDonutRing, QuotaWindowRow } from "@/components/composer/DesktopModelPicker"
import { detectModelBrand, ModelBrandIcon } from "@/components/composer/ModelBrandIcons"
import { Film, Globe, Image, Mic, Music2, RefreshCw } from "@/components/ui/icons"
import {
  ModelPicker,
  type ModelEffort,
  type PickerGroup,
  type PickerModel,
  type PickerSection,
} from "@/components/ui/model-picker-clean"
import type { MediaModality, MediaModelOption, useComposerModels } from "@/lib/composerModels"
import { formatContextTokens, modelContextCapacity } from "@/lib/contextUsage"
import { useDesktopShell, type DesktopCliQuotaBucket } from "@/lib/desktop"
import type { ReasoningEffort } from "@/lib/reasoningEffort"
import { cn } from "@/lib/utils"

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
  "gpt-6.3-astra": {
    name: "GPT-6.3 Astra",
    icon: "G",
    descKey: "composer.modelPicker.gpt63Astra",
    speed: 3,
    quality: 5,
  },
  "gpt-6.2-astra": {
    name: "GPT-6.2 Astra",
    icon: "G",
    descKey: "composer.modelPicker.gpt62Astra",
    speed: 3.5,
    quality: 4.5,
  },
  "gpt-6.2-sol": {
    name: "GPT-6.2 Sol",
    icon: "G",
    descKey: "composer.modelPicker.gpt62Sol",
    speed: 4.5,
    quality: 4,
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
  "seedance-2.6": {
    icon: "S",
    descKey: "composer.modelPicker.mediaModels.seedance26.desc",
    captionKey: "composer.modelPicker.mediaModels.seedance26.caption",
    speed: 3,
    quality: 5,
    cost: 5,
  },
  "seedance-2.0": {
    icon: "S",
    descKey: "composer.modelPicker.mediaModels.seedance20.desc",
    captionKey: "composer.modelPicker.mediaModels.seedance20.caption",
    speed: 4,
    quality: 4.5,
    cost: 3,
  },
  "seedance-2.0-mini": {
    icon: "S",
    descKey: "composer.modelPicker.mediaModels.seedance20Mini.desc",
    captionKey: "composer.modelPicker.mediaModels.seedance20Mini.caption",
    speed: 5,
    quality: 3.5,
    cost: 1.5,
  },
  "minimax-h3-image": {
    icon: "I",
    descKey: "composer.modelPicker.mediaModels.minimaxH3Image.desc",
    captionKey: "composer.modelPicker.mediaModels.minimaxH3Image.caption",
    speed: 4.5,
    quality: 4.5,
    cost: 2,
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
  "ace-step-1.5": {
    icon: "M",
    descKey: "composer.modelPicker.mediaModels.aceStep15.desc",
    captionKey: "composer.modelPicker.mediaModels.aceStep15.caption",
    speed: 4,
    quality: 5,
    cost: 1.5,
  },
  "minimal-underscore-v3": {
    icon: "M",
    descKey: "composer.modelPicker.mediaModels.minimalUnderscoreV3.desc",
    captionKey: "composer.modelPicker.mediaModels.minimalUnderscoreV3.caption",
    speed: 5,
    quality: 2.5,
    cost: 0,
  },
  "faster-whisper": {
    icon: "W",
    descKey: "composer.modelPicker.mediaModels.fasterWhisper.desc",
    captionKey: "composer.modelPicker.mediaModels.fasterWhisper.caption",
    speed: 5,
    quality: 4.5,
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
  "qwen3-tts-1.7b": {
    icon: "Q",
    descKey: "composer.modelPicker.mediaModels.qwen3Tts17b.desc",
    captionKey: "composer.modelPicker.mediaModels.qwen3Tts17b.caption",
    speed: 4.5,
    quality: 4.8,
    cost: 0.5,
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
  "minimax-search": {
    icon: "S",
    descKey: "composer.modelPicker.mediaModels.minimaxSearch.desc",
    captionKey: "composer.modelPicker.mediaModels.minimaxSearch.caption",
    speed: 5,
    quality: 4.5,
    cost: 0,
  },
  "deepseek-search": {
    icon: "S",
    descKey: "composer.modelPicker.mediaModels.deepseekSearch.desc",
    captionKey: "composer.modelPicker.mediaModels.deepseekSearch.caption",
    speed: 4.5,
    quality: 4.5,
    cost: 0.5,
  },
  duckduckgo: {
    icon: "S",
    descKey: "composer.modelPicker.mediaModels.duckduckgo.desc",
    captionKey: "composer.modelPicker.mediaModels.duckduckgo.caption",
    speed: 4,
    quality: 3,
    cost: 0,
  },
}

const EFFORT_ORDER: readonly ReasoningEffort[] = ["low", "medium", "high", "xhigh", "max"]
const ALL_CLOUD_EFFORTS: ReasoningEffort[] = ["low", "medium", "high", "xhigh", "max"]

function clampEffortToAllowed(
  effort: ReasoningEffort,
  allowed: readonly ReasoningEffort[],
): ReasoningEffort {
  if (allowed.includes(effort)) return effort
  const targetIdx = EFFORT_ORDER.indexOf(effort)
  let best = allowed[0]!
  let bestDist = Infinity
  for (const candidate of allowed) {
    const dist = Math.abs(EFFORT_ORDER.indexOf(candidate) - targetIdx)
    if (dist < bestDist) {
      best = candidate
      bestDist = dist
    }
  }
  return best
}

function contextLabelFor(id: string): string {
  return formatContextTokens(modelContextCapacity(id)).toUpperCase()
}

function effortsForApiModel(provider: string, modelId: string): ReasoningEffort[] | undefined {
  const lower = modelId.toLowerCase()
  if (provider === "anthropic") {
    if (/claude-(?:opus-4|sonnet-4|haiku-4-5|3-7-sonnet|5)/.test(lower)) {
      return ["low", "medium", "high", "xhigh", "max"]
    }
    return undefined
  }
  if (provider === "gemini") return ["low", "medium", "high"]
  if (provider === "openai") {
    if (/^(?:gpt-5|o1|o3|o4)/.test(lower)) return ["low", "medium", "high"]
    return undefined
  }
  if (provider === "minimax") return ["low", "medium", "high", "xhigh", "max"]
  return undefined
}

function cleanLocalDesc(desc: string): string {
  return desc.replace(/^(?:Antigravity|Claude Code)\s+subscription\s*·\s*/i, "").trim() || desc
}

const initialGlyph = (label: string) => (label.match(/[\p{L}\p{N}]/u)?.[0] ?? "").toUpperCase()

interface HoverCardMeta {
  id: string
  name: string
  providerId?: string
  sourceLabel: string
  description?: string
  contextLabel?: string
  costLabel?: string
  originalCostLabel?: string
  discountBadge?: string
  efforts?: ReasoningEffort[]
  quota?: DesktopCliQuotaBucket
}

function formatDiscountBadge(multiplier: number | undefined, isZh: boolean): string | undefined {
  if (typeof multiplier !== "number" || !Number.isFinite(multiplier) || multiplier <= 0 || multiplier >= 1) {
    return undefined
  }
  if (isZh) {
    const zhe = Number((multiplier * 10).toFixed(1))
    return `${zhe} 折`
  }
  return `${Math.round((1 - multiplier) * 100)}% off`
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
  const { t, i18n } = useTranslation()
  const { isDesktop } = useDesktopShell()
  const lastExtended = useRef<ModelEffort>("xhigh")
  const [refreshing, setRefreshing] = useState(false)

  if (effort !== "low") lastExtended.current = effort

  const {
    model,
    catalog,
    localModels = [],
    localModelsLoading = false,
    modelPending = false,
    refreshLocalModels,
    selectModel,
    mediaModels,
    selectMediaModel,
  } = selection

  const hasCloudModels = Boolean(catalog?.models.length)
  const hasDesktopLocalModels = isDesktop && localModels.length > 0
  const waitingForDesktopLocal = Boolean(
    isDesktop &&
      localModelsLoading &&
      model &&
      (model.startsWith("cli:") || model.startsWith("local:")) &&
      !localModels.some((item) => item.id === model),
  )

  if ((!hasCloudModels && !hasDesktopLocalModels) || waitingForDesktopLocal || modelPending) {
    return (
      <span
        aria-busy="true"
        aria-label={t("composer.modelPicker.title")}
        className="inline-flex h-7 w-28 shrink-0 animate-pulse items-center rounded-[6px] bg-foreground/[0.06]"
      />
    )
  }

  const resolvedModel =
    model ?? (hasDesktopLocalModels ? localModels[0]?.id : catalog?.models[0]) ?? ""

  const fmtCredits = (value: number) =>
    new Intl.NumberFormat(i18n.resolvedLanguage ?? i18n.language).format(Math.round(value))
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? "").toLowerCase().startsWith("zh")

  const rates = Object.values(catalog?.output_usd_per_million ?? {}).filter(
    (value) => Number.isFinite(value) && value > 0,
  )
  const maxRate = rates.length ? Math.max(...rates) : 0

  const hoverMetaById = new Map<string, HoverCardMeta>()

  const cloudModels: PickerModel[] = (catalog?.models ?? []).map((id) => {
    const profile = MODEL_PROFILES[id] ?? {
      name: id,
      icon: initialGlyph(id),
      descKey: "composer.modelPicker.flash",
      speed: 3,
      quality: 3,
    }
    const rate = catalog?.output_usd_per_million[id]
    const creditsRate = catalog?.output_credits_per_million?.[id]
    const discountMult = catalog?.model_discounts?.[id]
    const discountBadge = formatDiscountBadge(discountMult, isZh)
    const origRate = catalog?.original_output_usd_per_million?.[id]
    const origCreditsRate = catalog?.original_output_credits_per_million?.[id]
    const description = t(profile.descKey)
    const costLabel =
      creditsRate !== undefined
        ? t("composer.modelPicker.creditRate", { credits: fmtCredits(creditsRate) })
        : rate !== undefined
          ? t("composer.modelPicker.rate", { price: `$${rate}` })
          : t("composer.modelPicker.cloudCreditsMeta")
    const originalCostLabel = discountBadge
      ? origCreditsRate !== undefined
        ? fmtCredits(origCreditsRate)
        : origRate !== undefined
          ? `$${origRate}`
          : undefined
      : undefined

    hoverMetaById.set(id, {
      id,
      name: profile.name,
      sourceLabel: t("composer.modelPicker.cloudGroup"),
      description,
      contextLabel: contextLabelFor(id),
      costLabel,
      originalCostLabel,
      discountBadge,
      efforts: ALL_CLOUD_EFFORTS,
    })

    return {
      id,
      name: profile.name,
      icon: <ModelBrandIcon model={profile.name || id} className="size-3.5" />,
      badge: discountBadge,
      description,
      speed: profile.speed,
      quality: profile.quality,
      cost: maxRate > 0 && rate !== undefined && Number.isFinite(rate) ? Math.max(1, Math.round((5 * rate) / maxRate)) : 1,
      pricePerM: rate,
      creditsPerM: creditsRate,
    }
  })

  const cliModels: PickerModel[] = isDesktop
    ? localModels
        .filter((item) => item.kind === "cli" || item.id.startsWith("cli:"))
        .map((item) => {
          const description = cleanLocalDesc(item.description)
          const windows = item.quota?.windows ?? []
          const primaryWin = windows.find((w) => /5h/i.test(w.label)) ?? windows[0]
          const weeklyWin = windows.find((w) => /week|7d/i.test(w.label)) ?? (windows[1] !== primaryWin ? windows[1] : undefined)
          const captionText =
            primaryWin && weeklyWin
              ? t("composer.modelPicker.cliQuotaRate", {
                  fiveHour: primaryWin.remainingPct,
                  weekly: weeklyWin.remainingPct,
                })
              : t("composer.modelPicker.cliRate")

          hoverMetaById.set(item.id, {
            id: item.id,
            name: item.name,
            providerId: item.provider,
            sourceLabel: item.providerName,
            description,
            contextLabel: contextLabelFor(item.model),
            costLabel: t("composer.modelPicker.freeChatCredits"),
            efforts: item.efforts,
            quota: item.quota,
          })

          return {
            id: item.id,
            name: item.name,
            icon: (
              <ModelBrandIcon
                model={item.name || item.model}
                provider={item.provider}
                className="size-3.5"
              />
            ),
            description,
            captionText,
            rightAccessory: primaryWin ? (
              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium tabular-nums text-muted-foreground">
                <span>{primaryWin.remainingPct}%</span>
                <QuotaDonutRing pct={primaryWin.remainingPct} size={15} />
              </span>
            ) : (
              <span className="text-[11px] text-muted-foreground">
                {t("composer.modelPicker.localFreeMeta")}
              </span>
            ),
          }
        })
    : []

  const byokModels: PickerModel[] = isDesktop
    ? localModels
        .filter((item) => item.kind !== "cli" && !item.id.startsWith("cli:"))
        .map((item) => {
          hoverMetaById.set(item.id, {
            id: item.id,
            name: item.name,
            providerId: item.provider,
            sourceLabel: item.providerName,
            description: item.description,
            contextLabel: contextLabelFor(item.model),
            costLabel: t("composer.modelPicker.freeChatCredits"),
            efforts: effortsForApiModel(item.provider, item.model),
          })

          return {
            id: item.id,
            name: item.name,
            icon: (
              <ModelBrandIcon
                model={item.name || item.model}
                provider={item.provider}
                className="size-3.5"
              />
            ),
            description: item.description,
            speed: item.speed,
            quality: item.quality,
            cost: 0,
            captionText: t("composer.modelPicker.localKeyRate"),
          }
        })
    : []

  const allChatModels = [...cliModels, ...byokModels, ...cloudModels]
  const hasLocalModels = cliModels.length > 0 || byokModels.length > 0

  const chatGroups: PickerGroup[] = hasLocalModels
    ? [
        ...(cliModels.length > 0
          ? [
              {
                id: "cli",
                label: t("composer.modelPicker.cliGroup"),
                aboveTable: true,
                selectedId: resolvedModel,
                onSelect: selectModel,
                closeOnPick: true,
                models: cliModels,
              },
            ]
          : []),
        ...(byokModels.length > 0
          ? [
              {
                id: "byok",
                label: t("composer.modelPicker.localGroup"),
                selectedId: resolvedModel,
                onSelect: selectModel,
                closeOnPick: true,
                models: byokModels,
              },
            ]
          : []),
        ...(cloudModels.length > 0
          ? [
              {
                id: "cloud",
                label: t("composer.modelPicker.cloudGroup"),
                selectedId: resolvedModel,
                onSelect: selectModel,
                closeOnPick: true,
                models: cloudModels,
              },
            ]
          : []),
      ]
    : [
        {
          id: "chat",
          selectedId: resolvedModel,
          onSelect: selectModel,
          closeOnPick: true,
          models: cloudModels,
        },
      ]

  const resolveMediaOptions = (kind: MediaModality): MediaModelOption[] => {
    const options = catalog?.media_options?.[kind]
    if (options && options.length > 0) return options
    const fallbackId = mediaModels?.[kind] ?? catalog?.media[kind]
    return fallbackId ? [{ id: fallbackId, label: fallbackId, provider: "" }] : []
  }

  const renderMediaIcon = (option: MediaModelOption, kind: MediaModality | "asr") => {
    const lower = option.id.toLowerCase()
    const inferredProvider =
      option.provider ||
      (lower.includes("deepseek") ? "deepseek" : "") ||
      (lower.includes("qwen") ? "qwen" : "") ||
      (lower.includes("gpt") || lower.includes("whisper") ? "openai" : "") ||
      (lower.includes("seedance") ? "seedance" : "") ||
      (lower.includes("ace-step") ? "acestep" : "") ||
      (lower.includes("minimal-underscore") ? "rookie" : "") ||
      (lower.includes("minimax") ||
      lower.startsWith("h3-") ||
      lower === "image-01" ||
      lower.startsWith("music-") ||
      lower.startsWith("speech-")
        ? "minimax"
        : "")
    const brand = detectModelBrand(option.id, inferredProvider)
    if (brand !== "generic") {
      return <ModelBrandIcon model={option.id} provider={inferredProvider} className="size-3.5" />
    }
    if (kind === "video") return <Film className="size-3.5 text-foreground/80" />
    if (kind === "image") return <Image className="size-3.5 text-foreground/80" />
    if (kind === "music") return <Music2 className="size-3.5 text-foreground/80" />
    if (kind === "search") return <Globe className="size-3.5 text-foreground/80" />
    return <Mic className="size-3.5 text-foreground/80" />
  }

  const toMediaPickerModel = (option: MediaModelOption, kind: MediaModality | "asr"): PickerModel => {
    const profile =
      MEDIA_MODEL_PROFILES[option.id] ??
      (option.id.startsWith("faster-whisper") ? MEDIA_MODEL_PROFILES["faster-whisper"] : undefined)
    const icon = renderMediaIcon(option, kind)
    const discountBadge = formatDiscountBadge(catalog?.model_discounts?.[option.id], isZh)
    if (profile) {
      return {
        id: option.id,
        name: option.label,
        icon,
        badge: discountBadge,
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
      icon,
      badge: discountBadge,
      description: fallback,
      caption: fallback,
    }
  }

  const activeVideo = mediaModels?.video ?? catalog?.media.video
  const activeImage = mediaModels?.image ?? catalog?.media.image
  const activeMusic = mediaModels?.music ?? catalog?.media.music
  const activeVoice = mediaModels?.voice ?? catalog?.media.voice
  const activeSearch = mediaModels?.search ?? catalog?.media.search
  const asrOptions = catalog?.media_options?.asr ?? []
  const activeAsr = catalog?.media.asr ?? asrOptions[0]?.id

  const videoModels = resolveMediaOptions("video").map((o) => toMediaPickerModel(o, "video"))
  const imageModels = resolveMediaOptions("image").map((o) => toMediaPickerModel(o, "image"))
  const musicModels = resolveMediaOptions("music").map((o) => toMediaPickerModel(o, "music"))
  const voiceModels = resolveMediaOptions("voice").map((o) => toMediaPickerModel(o, "voice"))
  const searchModels = resolveMediaOptions("search").map((o) => toMediaPickerModel(o, "search"))
  const asrModels = asrOptions.map((o) => toMediaPickerModel(o, "asr"))

  const sections: PickerSection[] = [
    {
      id: "chat",
      label: t("composer.modelPicker.tabs.chat"),
      groups: chatGroups,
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
          onSelect: (id) => selectMediaModel("video", id),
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
          onSelect: (id) => selectMediaModel("image", id),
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
    asrModels.length > 0
      ? {
          id: "asr",
          label: t("composer.modelPicker.asr"),
          selectedId: activeAsr,
          onSelect: () => undefined,
          closeOnPick: false,
          models: asrModels,
        }
      : null,
  ].filter((group): group is NonNullable<typeof group> => group !== null)

  if (audioGroups.length > 0) {
    sections.push({
      id: "audio",
      label: t("composer.modelPicker.tabs.audio"),
      count: musicModels.length + voiceModels.length + asrModels.length,
      groups: audioGroups,
    })
  }

  if (searchModels.length > 0) {
    sections.push({
      id: "search",
      label: t("composer.modelPicker.tabs.search"),
      count: searchModels.length,
      groups: [
        {
          id: "search",
          selectedId: activeSearch,
          onSelect: (id) => selectMediaModel("search", id),
          closeOnPick: false,
          models: searchModels,
        },
      ],
    })
  }

  const handleRefresh = async () => {
    if (!refreshLocalModels || refreshing) return
    setRefreshing(true)
    try {
      await refreshLocalModels(true)
    } finally {
      setRefreshing(false)
    }
  }

  const renderHoverCard = (hovered: PickerModel) => {
    const meta = hoverMetaById.get(hovered.id)
    if (!meta) return null

    const allowed = meta.efforts
    const hasEfforts = Boolean(allowed && allowed.length > 0)
    const effective = hasEfforts ? clampEffortToAllowed(effort, allowed!) : effort
    const nonLowEfforts = allowed ? allowed.filter((lvl) => lvl !== "low") : []
    const canToggleThinking = nonLowEfforts.length > 0 && Boolean(allowed?.includes("low"))
    const isThinkingOn = effective !== "low"

    const applyEffort = (lvl: ReasoningEffort) => {
      if (lvl !== "low") lastExtended.current = lvl
      if (meta.id !== resolvedModel) selectModel(meta.id)
      onEffortChange(lvl)
    }

    const segmentedEfforts = canToggleThinking ? nonLowEfforts : (allowed ?? [])
    const showSegmented = canToggleThinking
      ? isThinkingOn && segmentedEfforts.length > 1
      : segmentedEfforts.length > 1

    return (
      <div
        role="region"
        aria-label={meta.name}
        className="w-[264px] select-none rounded-[10px] border border-border/80 bg-popover p-3 text-popover-foreground shadow-[0_10px_28px_-8px_rgba(0,0,0,0.16),0_1px_2px_rgba(0,0,0,0.06)]"
      >
        <div className="space-y-2.5">
          <div>
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <ModelBrandIcon
                  model={meta.name || meta.id}
                  provider={meta.providerId}
                  className="size-3.5"
                />
                <span className="truncate text-xs font-semibold text-foreground">
                  {meta.name}
                </span>
              </span>
              <span className="shrink-0 rounded-[5px] bg-foreground/[0.05] px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                {meta.sourceLabel}
              </span>
            </div>
            {meta.description ? (
              <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                {meta.description}
              </p>
            ) : null}
          </div>

          <dl className="m-0 space-y-1.5 border-t border-subtle pt-2 text-[11px]">
            {meta.contextLabel ? (
              <div className="flex items-center justify-between gap-2">
                <dt className="text-muted-foreground">{t("composer.modelPicker.contextWindow")}</dt>
                <dd className="m-0 font-medium tabular-nums text-foreground">
                  {meta.contextLabel}
                </dd>
              </div>
            ) : null}
            {meta.costLabel ? (
              <div className="flex items-center justify-between gap-2">
                <dt className="text-muted-foreground">{t("composer.modelPicker.chatCost")}</dt>
                <dd className="m-0 inline-flex min-w-0 items-center gap-1.5 font-medium tabular-nums text-foreground">
                  {meta.originalCostLabel ? (
                    <span className="shrink-0 text-muted-foreground/70 line-through">
                      {meta.originalCostLabel}
                    </span>
                  ) : null}
                  <span className="truncate">{meta.costLabel}</span>
                  {meta.discountBadge ? (
                    <span
                      data-slot="model-discount-badge"
                      className="shrink-0 rounded-[5px] bg-foreground/[0.08] px-1.5 py-0.5 text-[10px] font-medium text-foreground"
                    >
                      {meta.discountBadge}
                    </span>
                  ) : null}
                </dd>
              </div>
            ) : null}
          </dl>

          {hasEfforts && allowed ? (
            <div className="space-y-2 border-t border-subtle pt-2">
              {canToggleThinking ? (
                <button
                  type="button"
                  role="switch"
                  aria-checked={isThinkingOn}
                  onClick={() => {
                    if (isThinkingOn) {
                      applyEffort("low")
                    } else {
                      applyEffort(clampEffortToAllowed(lastExtended.current, nonLowEfforts))
                    }
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-[5px] py-0.5 text-[11px] text-foreground outline-none transition-colors focus-visible:ring-2 focus-visible:ring-foreground/40"
                >
                  <span className="font-medium text-foreground">
                    {t("composer.modelPicker.extended")}
                  </span>
                  <span
                    aria-hidden="true"
                    className={cn(
                      "relative inline-flex h-4 w-[26px] shrink-0 rounded-[5px] transition-colors",
                      isThinkingOn ? "bg-foreground" : "bg-foreground/15",
                    )}
                  >
                    <span
                      className={cn(
                        "absolute top-[2px] left-[2px] size-3 rounded-[3.5px] bg-background shadow-sm transition-transform",
                        isThinkingOn && "translate-x-[10px]",
                      )}
                    />
                  </span>
                </button>
              ) : (
                <div className="text-[11px] font-medium text-muted-foreground">
                  {t("composer.reasoningEffort.title")}
                </div>
              )}

              {showSegmented ? (
                <div
                  role="radiogroup"
                  aria-label={t("composer.reasoningEffort.title")}
                  className="grid gap-0.5 rounded-[6px] bg-foreground/[0.045] p-0.5 ring-1 ring-inset ring-foreground/[0.06]"
                  style={{
                    gridTemplateColumns: `repeat(${segmentedEfforts.length}, minmax(0, 1fr))`,
                  }}
                >
                  {segmentedEfforts.map((lvl) => {
                    const active = effective === lvl
                    return (
                      <button
                        key={lvl}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onClick={() => applyEffort(lvl)}
                        className={cn(
                          "rounded-[4.5px] py-1 text-center text-[11px] font-medium outline-none transition-colors focus:outline-none",
                          active
                            ? "bg-background text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.08)] ring-1 ring-foreground/[0.08]"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {t(`composer.reasoningEffort.options.${lvl}.label`)}
                      </button>
                    )
                  })}
                </div>
              ) : null}
            </div>
          ) : null}

          {meta.quota && meta.quota.windows.length > 0 ? (
            <div className="border-t border-subtle pt-2">
              <div className="mb-0.5 flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-muted-foreground">
                  {meta.quota.group}
                </span>
                {refreshLocalModels ? (
                  <button
                    type="button"
                    onClick={() => void handleRefresh()}
                    disabled={refreshing}
                    title={t("localModels.rescan")}
                    aria-label={t("localModels.rescan")}
                    className="grid size-5 place-items-center rounded text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground disabled:opacity-50"
                  >
                    <RefreshCw className={cn("size-3", refreshing && "animate-spin")} />
                  </button>
                ) : null}
              </div>
              <div className="divide-y divide-border/40">
                {meta.quota.windows.map((win) => (
                  <QuotaWindowRow key={`${meta.id}:${win.label}`} win={win} />
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </div>
    )
  }

  const selectedMeta = hoverMetaById.get(resolvedModel)
  const triggerEffortLabel =
    selectedMeta?.efforts && selectedMeta.efforts.length > 0
      ? t(
          `composer.reasoningEffort.options.${clampEffortToAllowed(effort, selectedMeta.efforts)}.label`,
        )
      : undefined

  return (
    <ModelPicker
      models={allChatModels}
      sections={sections}
      value={resolvedModel}
      onChange={selectModel}
      thinking={effort !== "low"}
      effort={effort === "low" ? lastExtended.current : effort}
      effortLabel={triggerEffortLabel}
      onThinkingChange={(enabled) => {
        if (effort !== "low") lastExtended.current = effort
        onEffortChange(enabled ? lastExtended.current : "low")
      }}
      onEffortChange={onEffortChange}
      renderHoverCard={renderHoverCard}
      footerAction={
        isDesktop
          ? {
              label: t("composer.modelPicker.manageLocal"),
              onClick: () =>
                window.dispatchEvent(
                  new CustomEvent("repurposer:open-settings", {
                    detail: { section: "localModels" },
                  }),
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
