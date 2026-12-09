import { apiFetch } from "@/lib/api"
import { inferAssetType } from "@/lib/asset-type"
import { probeMediaDims } from "@/lib/stagedFiles"
import { putWithProgress } from "@/lib/stagingUploads"
import type { ProjectAsset } from "@/components/chat/domainTypes"

/** Upload one file directly into a project's asset store using the standard presigned flow. */
export async function uploadProjectAsset(
  projectId: string,
  file: File,
  onProgress?: (ratio: number) => void,
): Promise<ProjectAsset> {
  const urlRes = await apiFetch(`/api/v1/projects/${projectId}/assets/upload-url`, {
    method: "POST",
    body: {
      filename: file.name,
      content_type: file.type || undefined,
    },
    toast: false,
  })
  if (!urlRes.ok) throw new Error("Failed to get upload URL")
  const { key, upload_url } = (await urlRes.json()) as {
    key: string
    upload_url: string
  }

  const [, dims] = await Promise.all([
    putWithProgress(upload_url, file, (ratio) => onProgress?.(ratio)),
    probeMediaDims(file),
  ])

  const assetRes = await apiFetch(`/api/v1/projects/${projectId}/assets`, {
    method: "POST",
    body: {
      type: inferAssetType(file),
      key,
      title: file.name,
      ...(dims ?? {}),
    },
    toast: false,
  })
  if (!assetRes.ok) throw new Error("Failed to register asset")
  return (await assetRes.json()) as ProjectAsset
}
