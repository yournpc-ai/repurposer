import { useEffect, useMemo, useState } from "react"

import { apiFetch } from "@/lib/api"
import { desktopBridge, type DesktopCliQuotaBucket, type DesktopEnabledLocalModel } from "@/lib/desktop"

export type MediaModality = "music" | "video" | "voice" | "image"

export interface MediaModelOption {
  id: string
  label: string
  provider: string
}

export interface ComposerModelCatalog {
  models: string[]
  output_usd_per_million: Record<string, number>
  output_credits_per_million?: Record<string, number>
  default_model: string | null
  media: Record<MediaModality, string> & { asr?: string }
  media_options?: Partial<Record<MediaModality | "asr", MediaModelOption[]>>
}

export const MEDIA_MODALITIES: readonly MediaModality[] = ["music", "video", "voice", "image"]

const storageKey = "repurposer:chat_model"
const modelChangedEvent = "repurposer:chat-model-changed"
const mediaStorageKey = "repurposer:media_models"

type MediaPreferences = Partial<Record<MediaModality, string>>

function readMediaPreferences(): MediaPreferences {
  try {
    const raw = localStorage.getItem(mediaStorageKey)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {}
    const next: MediaPreferences = {}
    for (const kind of MEDIA_MODALITIES) {
      const value = (parsed as Record<string, unknown>)[kind]
      if (typeof value === "string" && value.length > 0) next[kind] = value
    }
    return next
  } catch {
    return {}
  }
}

export function resolveMediaModels(
  catalog: ComposerModelCatalog | null,
  preferences: MediaPreferences,
): Record<MediaModality, string> | null {
  if (!catalog) return null
  const resolved = {} as Record<MediaModality, string>
  for (const kind of MEDIA_MODALITIES) {
    const preferred = preferences[kind]
    const options = catalog.media_options?.[kind]
    const valid = preferred && options?.some((option) => option.id === preferred)
    resolved[kind] = valid ? preferred : catalog.media[kind]
  }
  return resolved
}

export interface ComposerModelSelection {
  catalog: ComposerModelCatalog | null
  localModels?: DesktopEnabledLocalModel[]
  cliQuotas?: DesktopCliQuotaBucket[]
  refreshLocalModels?: (force?: boolean) => Promise<void>
  model: string | null | undefined
  selectModel: (id: string) => void
  mediaModels: Record<MediaModality, string> | null
  selectMediaModel: (kind: MediaModality, id: string) => void
}

export function useComposerModels(): ComposerModelSelection {
  const [catalog, setCatalog] = useState<ComposerModelCatalog | null>(null)
  const [localModels, setLocalModels] = useState<DesktopEnabledLocalModel[]>([])
  const [cliQuotas, setCliQuotas] = useState<DesktopCliQuotaBucket[]>([])
  const [preference, setPreference] = useState<string | null>(null)
  const [mediaPreferences, setMediaPreferences] = useState<MediaPreferences>({})

  useEffect(() => {
    const restore = () => {
      try {
        setPreference(localStorage.getItem(storageKey))
      } catch {
        /* Storage is optional. */
      }
      setMediaPreferences(readMediaPreferences())
    }
    restore()
    window.addEventListener("storage", restore)
    window.addEventListener(modelChangedEvent, restore)
    const controller = new AbortController()
    let retryTimer: number | null = null
    let loaded = false
    const loadCatalog = () => {
      if (controller.signal.aborted) return
      apiFetch("/api/v1/catalog/composer-models", { signal: controller.signal, toast: false })
        .then(async (response) => {
          if (response.ok) {
            const result: ComposerModelCatalog = await response.json()
            if (!controller.signal.aborted) {
              loaded = true
              setCatalog(result)
            }
          } else if (!controller.signal.aborted && retryTimer === null) {
            retryTimer = window.setTimeout(() => {
              retryTimer = null
              loadCatalog()
            }, 1500)
          }
        })
        .catch(() => {
          if (!controller.signal.aborted && retryTimer === null) {
            retryTimer = window.setTimeout(() => {
              retryTimer = null
              loadCatalog()
            }, 1500)
          }
        })
    }
    const retryIfUnloaded = () => {
      if (!loaded) loadCatalog()
    }
    loadCatalog()
    window.addEventListener("focus", retryIfUnloaded)
    window.addEventListener("online", retryIfUnloaded)

    const desktopModels = desktopBridge()?.models
    let unsubscribe: (() => void) | undefined
    if (desktopModels) {
      const refreshLocal = () => {
        void Promise.all([desktopModels.listEnabled(), desktopModels.listCliProviders(false)])
          .then(([list, providers]) => {
            if (controller.signal.aborted) return
            setLocalModels(list)
            setCliQuotas(providers.flatMap((p) => (p.installed && p.quotas ? p.quotas : [])))
          })
          .catch(() => undefined)
      }
      refreshLocal()
      unsubscribe = desktopModels.onChanged(refreshLocal)
    }

    return () => {
      controller.abort()
      if (retryTimer !== null) window.clearTimeout(retryTimer)
      window.removeEventListener("storage", restore)
      window.removeEventListener(modelChangedEvent, restore)
      window.removeEventListener("focus", retryIfUnloaded)
      window.removeEventListener("online", retryIfUnloaded)
      unsubscribe?.()
    }
  }, [])

  async function refreshLocalModels(force = false) {
    const desktopModels = desktopBridge()?.models
    if (!desktopModels) return
    try {
      const [providers, list] = await Promise.all([
        desktopModels.listCliProviders(force),
        desktopModels.listEnabled(),
      ])
      setLocalModels(list)
      setCliQuotas(providers.flatMap((p) => (p.installed && p.quotas ? p.quotas : [])))
    } catch {
      /* Ignore refresh errors. */
    }
  }

  function selectModel(id: string) {
    setPreference(id)
    try {
      localStorage.setItem(storageKey, id)
    } catch {
      /* Keep the selection for this session. */
    }
    window.dispatchEvent(new Event(modelChangedEvent))
  }

  function selectMediaModel(kind: MediaModality, id: string) {
    setMediaPreferences((prev) => {
      const next: MediaPreferences = { ...prev, [kind]: id }
      try {
        localStorage.setItem(mediaStorageKey, JSON.stringify(next))
      } catch {
        /* Keep the selection for this session. */
      }
      return next
    })
  }

  const validCloud = Boolean(preference && catalog?.models.includes(preference))
  const validLocal = Boolean(preference && localModels.some((m) => m.id === preference))
  const model =
    validCloud || validLocal ? preference : (catalog?.default_model ?? localModels[0]?.id ?? null)
  const mediaModels = useMemo(
    () => resolveMediaModels(catalog, mediaPreferences),
    [catalog, mediaPreferences],
  )

  useEffect(() => {
    if (!model) return
    void desktopBridge()?.automations?.syncDefaultModel?.(model)?.catch(() => undefined)
  }, [model])

  return { catalog, localModels, cliQuotas, refreshLocalModels, model, selectModel, mediaModels, selectMediaModel }
}
