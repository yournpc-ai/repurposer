import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { apiFetch } from "@/lib/api"

export function RenderedPreview({ path, onReady, onError }: {
  path: string
  onReady?: () => void
  onError?: () => void
}) {
  const { t } = useTranslation()
  const [result, setResult] = useState<{ path: string; url?: string }>()
  const failed = result?.path === path && !result.url
  useEffect(() => {
    const controller = new AbortController()
    let url: string | undefined
    const timer = setTimeout(async () => {
      try {
        const response = await apiFetch(path, { signal: controller.signal, toast: false })
        if (!response.ok) throw new Error("Preview unavailable")
        const video = await response.blob()
        if (controller.signal.aborted) return
        url = URL.createObjectURL(video)
        setResult({ path, url })
      } catch {
        if (!controller.signal.aborted) setResult({ path })
      }
    }, 200)
    return () => {
      controller.abort()
      clearTimeout(timer)
      if (url) URL.revokeObjectURL(url)
    }
  }, [path])
  useEffect(() => { if (failed) onError?.() }, [failed, onError])
  if (failed) return <p role="alert">{t("chat.videoStoryboard.previewError")}</p>
  if (result?.path !== path) return <p role="status">{t("common.loading")}</p>
  return <video src={result.url} controls playsInline className="h-full w-full"
    onLoadedData={onReady} onError={() => setResult({ path })} />
}
