import type { StoredUser } from "./storage"

export interface MobilePlatformCopy {
  title?: string
  body?: string
  tags?: string[]
  ai_labeled?: boolean
}

export interface MobileExportItem {
  id: string
  title: string
  project_id: string
  project_title: string | null
  video_url: string | null
  poster_url: string | null
  duration_seconds: number | null
  parent_output_id?: string | null
  target_platform?: string | null
  adaptation_mode?: string | null
  platform_copies?: Record<string, MobilePlatformCopy>
  created_at: string | null
}

export type LibraryDocKind = "note" | "playbook" | "intel" | "topics"

export interface MobileLibraryDoc {
  id: string
  title: string
  content: string
  tags: string[]
  doc_kind: LibraryDocKind
  source_url: string | null
  created_at: string | null
  updated_at: string | null
}

export class RookieApiClient {
  constructor(
    public baseUrl: string,
    public token: string | null = null,
  ) {}

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
      ...extra,
    }
  }

  private async request<T>(
    path: string,
    init: RequestInit = {},
    timeoutMs = 25_000,
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    let res: Response
    try {
      res = await fetch(url, {
        ...init,
        signal: controller.signal,
        headers: this.headers((init.headers as Record<string, string>) ?? {}),
      })
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        throw new Error(`请求超时（${Math.round(timeoutMs / 1000)}s），请检查服务器地址与网络连接`)
      }
      throw err
    } finally {
      clearTimeout(timer)
    }
    if (!res.ok) {
      let detail = `HTTP ${res.status}`
      try {
        const body = (await res.json()) as { detail?: string }
        if (body.detail) detail = body.detail
      } catch {
        // ignore non-json error
      }
      throw new Error(detail)
    }
    if (res.status === 204) return undefined as T
    return (await res.json()) as T
  }

  async sendCode(email: string): Promise<void> {
    await this.request("/api/v1/auth/send-code", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    })
  }

  async verifyCode(email: string, code: string): Promise<{ token: string; user: StoredUser }> {
    return this.request("/api/v1/auth/verify-code", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, code }),
    })
  }

  async getProfile(): Promise<StoredUser> {
    return this.request("/api/v1/auth/profile")
  }

  async listExports(limit = 60): Promise<MobileExportItem[]> {
    const data = await this.request<{ exports?: MobileExportItem[] }>(
      `/api/v1/assets/library?category=exports&page=1&page_size=${limit}`,
    )
    return Array.isArray(data.exports) ? data.exports : []
  }

  async savePlatformCopies(
    outputId: string,
    copies: Record<string, MobilePlatformCopy>,
  ): Promise<{ output_id: string; platform_copies: Record<string, MobilePlatformCopy> }> {
    return this.request(`/api/v1/outputs/${outputId}/platform-copies`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ copies }),
    })
  }

  async getExportDownloadUrl(outputId: string): Promise<string> {
    const data = await this.request<{ url: string }>(
      `/api/v1/outputs/${outputId}/playback?download=true`,
    )
    return data.url
  }

  async uploadTalkingHeadVideo(uri: string, filename: string): Promise<{ id: string; title: string }> {
    const form = new FormData()
    form.append("type", "video")
    form.append("file", {
      uri,
      name: filename,
      type: "video/mp4",
    } as unknown as Blob)

    return this.request(
      "/api/v1/assets/library/materials",
      {
        method: "POST",
        body: form,
      },
      120_000,
    )
  }

  async listDocs(docKind?: LibraryDocKind): Promise<MobileLibraryDoc[]> {
    const qs = docKind ? `?doc_kind=${encodeURIComponent(docKind)}` : ""
    return this.request(`/api/v1/assets/library/docs${qs}`)
  }

  async createDoc(input: {
    title: string
    content: string
    tags?: string[]
    doc_kind?: LibraryDocKind
  }): Promise<MobileLibraryDoc> {
    return this.request("/api/v1/assets/library/docs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    })
  }

  async updateDoc(
    id: string,
    input: {
      title?: string
      content?: string
      tags?: string[]
      doc_kind?: LibraryDocKind
      mode?: "replace" | "append"
    },
  ): Promise<MobileLibraryDoc> {
    return this.request(`/api/v1/assets/library/docs/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    })
  }

  async watchUrlAndSummarize(input: {
    url: string
    focus_prompt?: string
    max_videos?: number
    save_to_library?: boolean
  }): Promise<{
    mode: "video" | "profile"
    platform: string
    title: string
    creator: string | null
    source_url: string
    watched_videos: Array<{ url: string; title: string; watched_video_stream: boolean }>
    summary_markdown: string
    warnings: string[]
    saved_doc: MobileLibraryDoc | null
  }> {
    return this.request(
      "/api/v1/assets/library/watch-url",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: input.url,
          focus_prompt: input.focus_prompt || undefined,
          max_videos: input.max_videos ?? 3,
          save_to_library: input.save_to_library ?? true,
        }),
      },
      240_000,
    )
  }

  async exportPlatformVariants(
    outputId: string,
    targets: Array<{
      platform:
        | "douyin"
        | "xiaohongshu"
        | "channels"
        | "bilibili"
        | "youtube_shorts"
        | "youtube"
        | "instagram_reels"
        | "tiktok"
        | "x"
      mode?: "exact" | "subtle_dedup" | "reframe_pad" | "reframe_crop"
      target_aspect?: "source" | "9:16" | "16:9" | "3:4" | "1:1"
    }>,
  ): Promise<{
    source_output_id: string
    variants: Array<{
      output_id: string
      platform: string
      platform_label: string
      title: string
      width: number
      height: number
    }>
  }> {
    return this.request(
      `/api/v1/outputs/${outputId}/platform-variants`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targets }),
      },
      180_000,
    )
  }
}
