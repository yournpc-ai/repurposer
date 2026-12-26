import { useEffect, useMemo, useState } from "react"

import { apiFetch } from "@/lib/api"
import { desktopBridge, type DesktopCliQuotaBucket, type DesktopEnabledLocalModel } from "@/lib/desktop"

export type MediaModality = "music" | "video" | "voice" | "image" | "search"

export interface MediaModelOption {
  id: string
  label: string
  provider: string
}

export interface ComposerModelCatalog {
  models: string[]
  output_usd_per_million: Record<string, number>
  output_credits_per_million?: Record<string, number>
  model_discounts?: Record<string, number>
  original_output_usd_per_million?: Record<string, number>
  original_output_credits_per_million?: Record<string, number>
  default_model: string | null
  media: Record<"music" | "video" | "voice" | "image", string> & { asr?: string; search?: string }
  media_options?: Partial<Record<MediaModality | "asr", MediaModelOption[]>>
}

export const MEDIA_MODALITIES: readonly MediaModality[] = ["music", "video", "voice", "image", "search"]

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
): Partial<Record<MediaModality, string>> | null {
  if (!catalog?.media) return null
  const resolved: Partial<Record<MediaModality, string>> = {}
  for (const kind of MEDIA_MODALITIES) {
    const preferred = preferences[kind]
    const options = catalog.media_options?.[kind]
    const valid = preferred && options?.some((option) => option.id === preferred)
    const fallback = catalog.media[kind]
    const value = valid ? preferred : fallback
    if (value) resolved[kind] = value
  }
  return resolved
}

export interface ComposerModelSelection {
  catalog: ComposerModelCatalog | null
  localModels?: DesktopEnabledLocalModel[]
  localModelsLoading?: boolean
  modelPending?: boolean
  cliQuotas?: DesktopCliQuotaBucket[]
  refreshLocalModels?: (force?: boolean) => Promise<void>
  model: string | null | undefined
  selectModel: (id: string) => void
  mediaModels: Partial<Record<MediaModality, string>> | null
  selectMediaModel: (kind: MediaModality, id: string) => void
}

export interface UseComposerModelsOptions {
  /** Isolate chat model selection to a single conversation instead of global localStorage. */
  scoped?: boolean
  /** Conversation-bound chat model (from history snapshot, warm cache, or firstMessage handoff). */
  boundModel?: string | null
  /** Called when the user selects a chat model in scoped mode. */
  onBoundModelChange?: (id: string) => void
  /** True while waiting for conversation history to reveal its bound model. */
  modelPending?: boolean
}

function isDesktopModelId(id: string | null): boolean {
  return Boolean(id && (id.startsWith("cli:") || id.startsWith("local:")))
}

// Module-level warm cache (client-only, populated after hydration) so switching
// conversations or navigating back to Home never flashes the cloud default while
// re-querying Desktop IPC.
let cachedCatalog: ComposerModelCatalog | null = null
let cachedCatalogSettled = false
let cachedLocalModels: DesktopEnabledLocalModel[] = []
let cachedCliQuotas: DesktopCliQuotaBucket[] = []
let cachedLocalLoaded = false
let cachedPreference: string | null = null
const cachedConversationModels = new Map<string, string>()

export function getCachedConversationModel(conversationId: string | null | undefined): string | null {
  if (!conversationId) return null
  return cachedConversationModels.get(conversationId) ?? null
}

export function rememberConversationModel(
  conversationId: string | null | undefined,
  model: string | null | undefined,
): void {
  const normalized = typeof model === "string" ? model.trim() : ""
  if (!conversationId || !normalized) return
  cachedConversationModels.set(conversationId, normalized)
}

export function __resetComposerModelsCacheForTests() {
  cachedCatalog = null
  cachedCatalogSettled = false
  cachedLocalModels = []
  cachedCliQuotas = []
  cachedLocalLoaded = false
  cachedPreference = null
  cachedConversationModels.clear()
}

export function useComposerModels(options?: UseComposerModelsOptions): ComposerModelSelection {
  const scoped = Boolean(options?.scoped)
  const boundModel = options?.boundModel ?? null
  const onBoundModelChange = options?.onBoundModelChange
  const awaitingBoundModel = Boolean(scoped && options?.modelPending && !boundModel)
  const [catalog, setCatalog] = useState<ComposerModelCatalog | null>(() => cachedCatalog)
  const [catalogSettled, setCatalogSettled] = useState<boolean>(() => cachedCatalogSettled)
  const [localModels, setLocalModels] = useState<DesktopEnabledLocalModel[]>(() => cachedLocalModels)
  const [localLoaded, setLocalLoaded] = useState<boolean>(() => cachedLocalLoaded)
  const [cliQuotas, setCliQuotas] = useState<DesktopCliQuotaBucket[]>(() => cachedCliQuotas)
  const [preference, setPreference] = useState<string | null>(() => cachedPreference)
  const [mediaPreferences, setMediaPreferences] = useState<MediaPreferences>({})

  useEffect(() => {
    const restore = () => {
      try {
        const stored = localStorage.getItem(storageKey)
        cachedPreference = stored
        setPreference(stored)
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
            const parsed: unknown = await response.json()
            if (
              !controller.signal.aborted &&
              parsed &&
              typeof parsed === "object" &&
              !Array.isArray(parsed) &&
              Array.isArray((parsed as ComposerModelCatalog).models)
            ) {
              const result = parsed as ComposerModelCatalog
              loaded = true
              cachedCatalog = result
              cachedCatalogSettled = true
              setCatalog(result)
              setCatalogSettled(true)
            } else if (!controller.signal.aborted) {
              cachedCatalogSettled = true
              setCatalogSettled(true)
            }
          } else if (!controller.signal.aborted && retryTimer === null) {
            cachedCatalogSettled = true
            setCatalogSettled(true)
            retryTimer = window.setTimeout(() => {
              retryTimer = null
              loadCatalog()
            }, 1500)
          }
        })
        .catch(() => {
          if (!controller.signal.aborted && retryTimer === null) {
            cachedCatalogSettled = true
            setCatalogSettled(true)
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
        // Decouple fast local config read (`listEnabled`, <2ms) from slow CLI quota
        // network probes (`listCliProviders`, 1-3s) so the selected CLI model never
        // flashes back to the cloud default while quotas refresh.
        void desktopModels
          .listEnabled()
          .then((list) => {
            if (controller.signal.aborted) return
            cachedLocalModels = list
            cachedLocalLoaded = true
            setLocalModels(list)
            setLocalLoaded(true)
          })
          .catch(() => {
            if (controller.signal.aborted) return
            cachedLocalLoaded = true
            setLocalLoaded(true)
          })
        void desktopModels
          .listCliProviders(false)
          .then((providers) => {
            if (controller.signal.aborted) return
            const quotas = providers.flatMap((p) => (p.installed && p.quotas ? p.quotas : []))
            cachedCliQuotas = quotas
            setCliQuotas(quotas)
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
    await Promise.all([
      desktopModels
        .listEnabled()
        .then((list) => {
          cachedLocalModels = list
          cachedLocalLoaded = true
          setLocalModels(list)
          setLocalLoaded(true)
        })
        .catch(() => undefined),
      desktopModels
        .listCliProviders(force)
        .then((providers) => {
          const quotas = providers.flatMap((p) => (p.installed && p.quotas ? p.quotas : []))
          cachedCliQuotas = quotas
          setCliQuotas(quotas)
        })
        .catch(() => undefined),
    ])
  }

  function selectModel(id: string) {
    if (scoped) {
      onBoundModelChange?.(id)
      return
    }
    cachedPreference = id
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

  const activePreference = scoped ? (boundModel ?? preference) : preference
  const hasDesktopModels = Boolean(desktopBridge()?.models)
  const localModelsLoading = hasDesktopModels && !localLoaded
  const validCloud = Boolean(activePreference && catalog?.models.includes(activePreference))
  const validLocal = Boolean(activePreference && localModels.some((m) => m.id === activePreference))
  // While Desktop's fast `listEnabled()` is still in flight on cold start, hold onto
  // a persisted `cli:*` / `local:*` preference rather than flashing to the cloud default.
  const pendingDesktopLocal = localModelsLoading && isDesktopModelId(activePreference)
  const pendingCloudCatalog = Boolean(
    !catalogSettled && catalog === null && activePreference && !isDesktopModelId(activePreference),
  )
  const model = awaitingBoundModel
    ? null
    : validCloud || validLocal || pendingDesktopLocal || pendingCloudCatalog
      ? activePreference
      : (catalog?.default_model ?? localModels[0]?.id ?? null)
  const mediaModels = useMemo(
    () => resolveMediaModels(catalog, mediaPreferences),
    [catalog, mediaPreferences],
  )

  useEffect(() => {
    if (scoped) return
    if (!model || pendingDesktopLocal || pendingCloudCatalog) return
    if (localModelsLoading && !validCloud) return
    void desktopBridge()?.automations?.syncDefaultModel?.(model)?.catch(() => undefined)
  }, [scoped, model, pendingDesktopLocal, pendingCloudCatalog, localModelsLoading, validCloud])

  return {
    catalog,
    localModels,
    localModelsLoading,
    modelPending: awaitingBoundModel || pendingCloudCatalog,
    cliQuotas,
    refreshLocalModels,
    model,
    selectModel,
    mediaModels,
    selectMediaModel,
  }
}
