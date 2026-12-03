import { useEffect, useState } from "react"
import { apiFetch } from "@/lib/api"
import { inferAssetType } from "@/lib/asset-type"

interface LibraryMaterial {
  id: string
  title: string
  type: string
}

const path = "/api/v1/assets/library/materials"

export function useLibraryMaterials() {
  const [items, setItems] = useState<LibraryMaterial[]>([])
  const [state, setState] = useState<"loading" | "ready" | "error">("loading")

  useEffect(() => {
    let active = true
    async function load() {
      try {
        const response = await apiFetch(path, { toast: false })
        if (!response.ok) throw new Error("Library unavailable")
        const rows: LibraryMaterial[] = await response.json()
        if (active) {
          setItems(rows)
          setState("ready")
        }
      } catch {
        if (active) setState("error")
      }
    }
    void load()
    return () => { active = false }
  }, [])
  return { items, state }
}

export async function uploadLibraryMaterial(file: File): Promise<LibraryMaterial> {
  const body = new FormData()
  body.append("type", inferAssetType(file))
  body.append("file", file)
  const response = await apiFetch(path, { method: "POST", body })
  if (!response.ok) throw new Error("Library upload failed")
  return response.json()
}
