import { apiDelete, apiFetch, apiPost, errorDetail, toAbsoluteUrl } from "@/lib/api"

export interface OutputShareInfo {
  output_id: string
  share_token: string
  share_path: string
  title: string
  video_url: string
  poster_url: string | null
  shared_at: string
}

export interface SharedOutputPublic {
  share_token: string
  title: string
  video_url: string
  poster_url: string | null
  duration_seconds: number | null
  width: number | null
  height: number | null
  aspect: string | null
  shared_at: string | null
}

function normalizeShareInfo(raw: OutputShareInfo): OutputShareInfo {
  return {
    ...raw,
    video_url: toAbsoluteUrl(raw.video_url) ?? raw.video_url,
    poster_url: raw.poster_url ? (toAbsoluteUrl(raw.poster_url) ?? raw.poster_url) : null,
  }
}

function normalizeSharedPublic(raw: SharedOutputPublic): SharedOutputPublic {
  return {
    ...raw,
    video_url: toAbsoluteUrl(raw.video_url) ?? raw.video_url,
    poster_url: raw.poster_url ? (toAbsoluteUrl(raw.poster_url) ?? raw.poster_url) : null,
  }
}

export async function createOutputShare(
  outputId: string,
  options?: { regenerate?: boolean; signal?: AbortSignal },
): Promise<OutputShareInfo> {
  const query = options?.regenerate ? "?regenerate=true" : ""
  const res = await apiPost(
    `/api/v1/outputs/${encodeURIComponent(outputId)}/share${query}`,
    {},
    { signal: options?.signal, toast: false },
  )
  if (!res.ok) {
    let body: unknown = null
    try {
      body = await res.json()
    } catch {
      body = null
    }
    throw new Error(errorDetail(body, "Failed to create share link"))
  }
  return normalizeShareInfo((await res.json()) as OutputShareInfo)
}

export async function revokeOutputShare(outputId: string): Promise<void> {
  const res = await apiDelete(`/api/v1/outputs/${encodeURIComponent(outputId)}/share`, {
    toast: false,
  })
  if (!res.ok && res.status !== 204) {
    let body: unknown = null
    try {
      body = await res.json()
    } catch {
      body = null
    }
    throw new Error(errorDetail(body, "Failed to disable share link"))
  }
}

export async function fetchSharedOutput(
  token: string,
  signal?: AbortSignal,
): Promise<SharedOutputPublic | null> {
  const res = await apiFetch(`/api/v1/outputs/shared/${encodeURIComponent(token)}`, {
    signal,
    toast: false,
  })
  if (res.status === 404) return null
  if (!res.ok) throw new Error("Could not load shared video")
  return normalizeSharedPublic((await res.json()) as SharedOutputPublic)
}
