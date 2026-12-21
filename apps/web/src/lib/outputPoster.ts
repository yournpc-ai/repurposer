import { useEffect, useState } from "react"

import { apiFetch, apiPost, toAbsoluteUrl } from "@/lib/api"
import type { Output } from "@/lib/types"

const posterRequests = new Map<string, Promise<string | null>>()

function requestPoster(outputId: string): Promise<string | null> {
  const existing = posterRequests.get(outputId)
  if (existing) return existing
  const request = apiPost(`/api/v1/outputs/${outputId}/poster`, {}, { toast: false })
    .then(async (response) => {
      if (!response.ok) return null
      const data = (await response.json()) as { poster_url?: string }
      return data.poster_url ?? null
    })
    .catch(() => null)
    .finally(() => posterRequests.delete(outputId))
  posterRequests.set(outputId, request)
  return request
}

/** The exact Output's bespoke cover PNG or real frame poster; no latest-version substitute. */
export function useOutputPoster(output: Output | null): string | null {
  const existing =
    output?.publishing.cover_image_url ?? output?.files.poster ?? output?.files.image ?? null
  const needsPoster = Boolean(
    output &&
    !existing &&
    (output.type === "clip" || output.type === "film" || output.type === "video") &&
    output.render_status === "completed" &&
    output.files.video,
  )
  const [poster, setPoster] = useState<string | null>(existing)

  useEffect(() => {
    let active = true
    setPoster(existing)
    if (output && needsPoster) {
      void requestPoster(output.id).then((url) => {
        if (active && url) setPoster(url)
      })
    }
    return () => {
      active = false
    }
  }, [output?.id, existing, needsPoster])

  return toAbsoluteUrl(poster) ?? null
}

export async function downloadOutputPoster(
  outputId: string,
  fallbackUrl?: string | null,
  fallbackName?: string,
): Promise<void> {
  let href: string | null = null
  let filename = fallbackName || `${outputId}-cover.png`
  try {
    const response = await apiFetch(`/api/v1/outputs/${outputId}/poster/download`, { toast: false })
    if (response.ok) {
      const data = (await response.json()) as { url?: string; filename?: string }
      if (data.url) href = toAbsoluteUrl(data.url) ?? data.url
      if (data.filename) filename = data.filename
    }
  } catch {
    // Fall back to direct poster URL below.
  }
  if (!href && fallbackUrl) href = toAbsoluteUrl(fallbackUrl) ?? fallbackUrl
  if (!href) return
  const link = document.createElement("a")
  link.href = href
  link.download = filename
  link.rel = "noopener noreferrer"
  document.body.appendChild(link)
  link.click()
  link.remove()
}
