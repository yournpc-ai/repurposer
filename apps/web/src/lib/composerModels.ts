import { useEffect, useMemo, useState } from "react"

import { apiFetch } from "@/lib/api"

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
  media: Record<MediaModality, string>
  media_options?: Partial<Record<MediaModality, MediaModelOption[]>>
}

export const MEDIA_MODALITIES: readonly MediaModality[] = ["music", "video", "voice", "image"]

const storageKey = "repurposer:chat_model"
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

export function useComposerModels() {
  const [catalog, setCatalog] = useState<ComposerModelCatalog | null>(null)
  const [preference, setPreference] = useState<string | null>(null)
  const [mediaPreferences, setMediaPreferences] = useState<MediaPreferences>({})

  useEffect(() => {
    const restore = () => {
      try { setPreference(localStorage.getItem(storageKey)) } catch { /* Storage is optional. */ }
      setMediaPreferences(readMediaPreferences())
    }
    restore()
    window.addEventListener("storage", restore)
    const controller = new AbortController()
    apiFetch("/api/v1/catalog/composer-models", { signal: controller.signal, toast: false })
      .then(async (response) => {
        if (response.ok) {
          const result: ComposerModelCatalog = await response.json()
          if (!controller.signal.aborted) setCatalog(result)
        }
      })
      .catch(() => { /* The composer can still send with the server's default model. */ })
    return () => {
      controller.abort()
      window.removeEventListener("storage", restore)
    }
  }, [])

  function selectModel(id: string) {
    setPreference(id)
    try { localStorage.setItem(storageKey, id) } catch { /* Keep the selection for this session. */ }
  }

  function selectMediaModel(kind: MediaModality, id: string) {
    setMediaPreferences((prev) => {
      const next: MediaPreferences = { ...prev, [kind]: id }
      try { localStorage.setItem(mediaStorageKey, JSON.stringify(next)) } catch { /* Keep the selection for this session. */ }
      return next
    })
  }

  const model = preference && catalog?.models.includes(preference) ? preference : catalog?.default_model
  const mediaModels = useMemo(
    () => resolveMediaModels(catalog, mediaPreferences),
    [catalog, mediaPreferences],
  )
  return { catalog, model, selectModel, mediaModels, selectMediaModel }
}
