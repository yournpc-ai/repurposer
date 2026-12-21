import { useEffect, useState } from "react"

import { apiFetch } from "@/lib/api"
import { desktopBridge, type DesktopCliQuotaBucket, type DesktopEnabledLocalModel } from "@/lib/desktop"

export interface ComposerModelCatalog {
  models: string[]
  output_usd_per_million: Record<string, number>
  output_credits_per_million?: Record<string, number>
  default_model: string | null
  media: Record<"music" | "video" | "voice" | "image", string>
}

const storageKey = "repurposer:chat_model"
const modelChangedEvent = "repurposer:chat-model-changed"

export interface ComposerModelSelection {
  catalog: ComposerModelCatalog | null
  localModels?: DesktopEnabledLocalModel[]
  cliQuotas?: DesktopCliQuotaBucket[]
  refreshLocalModels?: (force?: boolean) => Promise<void>
  model: string | null | undefined
  selectModel: (id: string) => void
}

export function useComposerModels(): ComposerModelSelection {
  const [catalog, setCatalog] = useState<ComposerModelCatalog | null>(null)
  const [localModels, setLocalModels] = useState<DesktopEnabledLocalModel[]>([])
  const [cliQuotas, setCliQuotas] = useState<DesktopCliQuotaBucket[]>([])
  const [preference, setPreference] = useState<string | null>(null)

  useEffect(() => {
    const restore = () => {
      try {
        setPreference(localStorage.getItem(storageKey))
      } catch {
        /* Storage is optional. */
      }
    }
    restore()
    window.addEventListener("storage", restore)
    window.addEventListener(modelChangedEvent, restore)
    const controller = new AbortController()
    apiFetch("/api/v1/catalog/composer-models", { signal: controller.signal, toast: false })
      .then(async (response) => {
        if (response.ok) {
          const result: ComposerModelCatalog = await response.json()
          if (!controller.signal.aborted) setCatalog(result)
        }
      })
      .catch(() => {
        /* The composer can still send with the server's default model. */
      })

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
      window.removeEventListener("storage", restore)
      window.removeEventListener(modelChangedEvent, restore)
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

  const validCloud = Boolean(preference && catalog?.models.includes(preference))
  const validLocal = Boolean(preference && localModels.some((m) => m.id === preference))
  const model = validCloud || validLocal ? preference : catalog?.default_model

  useEffect(() => {
    if (!model) return
    void desktopBridge()?.automations?.syncDefaultModel?.(model)?.catch(() => undefined)
  }, [model])

  return { catalog, localModels, cliQuotas, refreshLocalModels, model, selectModel }
}
