import { useEffect, useState } from "react"

import { apiFetch } from "@/lib/api"

export interface ComposerModelCatalog {
  models: string[]
  output_usd_per_million: Record<string, number>
  output_credits_per_million?: Record<string, number>
  default_model: string | null
  media: Record<"music" | "video" | "voice" | "image", string>
}

const storageKey = "repurposer:chat_model"

export function useComposerModels() {
  const [catalog, setCatalog] = useState<ComposerModelCatalog | null>(null)
  const [preference, setPreference] = useState<string | null>(null)

  useEffect(() => {
    const restore = () => {
      try { setPreference(localStorage.getItem(storageKey)) } catch { /* Storage is optional. */ }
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

  const model = preference && catalog?.models.includes(preference) ? preference : catalog?.default_model
  return { catalog, model, selectModel }
}
