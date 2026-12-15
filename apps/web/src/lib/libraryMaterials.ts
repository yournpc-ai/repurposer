import { useEffect, useState } from "react"
import { apiFetch } from "@/lib/api"
import { inferAssetType } from "@/lib/asset-type"
import type { MessageAttachmentAsset } from "@/lib/chatAttachments"
import type { MentionFileKind } from "@/lib/mentions"

export interface ExistingAssetAttachment {
  sourceKind: "asset" | "output"
  sourceId: string
  title: string
  mediaKind: MentionFileKind
  previewUrl?: string | null
  posterUrl?: string | null
  durationSeconds?: number | null
}

export interface LibraryMaterial {
  id: string
  title: string
  type: string
  source_kind?: ExistingAssetAttachment["sourceKind"]
  thumbnail_url?: string | null
  preview_url?: string | null
  project_id?: string | null
  project_title?: string | null
  duration_seconds?: number | null
}

const path = "/api/v1/assets/library/materials"

// Temporary identity for the editor. Never send it as a ChatMention.
export function existingKey(item: ExistingAssetAttachment) {
  return `existing:${item.sourceKind}:${item.sourceId}`
}

export async function attachExistingAsset(
  projectId: string, item: ExistingAssetAttachment,
): Promise<MessageAttachmentAsset> {
  const response = await apiFetch(`/api/v1/projects/${projectId}/assets/from-existing`, {
    method: "POST",
    body: { source_kind: item.sourceKind, source_id: item.sourceId },
  })
  if (!response.ok) throw new Error("Failed to attach library material")
  return response.json()
}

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
