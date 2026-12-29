import { parseYouTubeSearchHtml, type BrowserScoutItem } from "../browser/communityBrowserHelpers"

export interface OverseasRedditThread {
  platform: "reddit"
  subreddit: string
  title: string
  url: string
  score: number
  numComments: number
  debateRatio: number
  snippet: string
}

export interface OverseasHnStory {
  platform: "hackernews"
  title: string
  author: string
  url: string
  hnUrl: string
  points: number
  numComments: number
}

export interface OverseasScoutBundle {
  queries: string[]
  autocompleteSuggestions: string[]
  youtubeVideos: BrowserScoutItem[]
  redditDebates: OverseasRedditThread[]
  hackerNewsStories: OverseasHnStory[]
  fetchedAt: string
}

const PUBLIC_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36"

export function parseYouTubeAutocompleteJson(raw: unknown, maxItems = 10): string[] {
  if (!Array.isArray(raw) || raw.length < 2 || !Array.isArray(raw[1])) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw[1]) {
    if (typeof item !== "string") continue
    const clean = item.trim()
    if (!clean) continue
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(clean)
    if (out.length >= maxItems) break
  }
  return out
}

export function parseYouTubeShortsFromHtml(html: string, maxResults = 6): BrowserScoutItem[] {
  const marker = "var ytInitialData = "
  const altMarker = 'window["ytInitialData"] = '
  let start = html.indexOf(marker)
  let offset = marker.length
  if (start === -1) {
    start = html.indexOf(altMarker)
    offset = altMarker.length
  }
  if (start === -1) return []
  const jsonStart = html.indexOf("{", start + offset)
  if (jsonStart === -1) return []
  const scriptEnd = html.indexOf(";</script>", jsonStart)
  const raw = scriptEnd > jsonStart ? html.slice(jsonStart, scriptEnd) : ""
  if (!raw) return []

  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return []
  }

  const out: BrowserScoutItem[] = []
  const seen = new Set<string>()

  const readText = (node: unknown): string => {
    if (!node || typeof node !== "object") return ""
    const rec = node as { simpleText?: unknown; content?: unknown; runs?: Array<{ text?: unknown }> }
    if (typeof rec.simpleText === "string") return rec.simpleText.trim()
    if (typeof rec.content === "string") return rec.content.trim()
    if (Array.isArray(rec.runs)) {
      return rec.runs
        .map((r) => (typeof r?.text === "string" ? r.text : ""))
        .join("")
        .trim()
    }
    return ""
  }

  const walk = (node: unknown, depth: number) => {
    if (out.length >= maxResults || depth > 16 || !node || typeof node !== "object") return
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1)
      return
    }
    const rec = node as Record<string, unknown>

    if (rec.reelItemRenderer && typeof rec.reelItemRenderer === "object") {
      const rr = rec.reelItemRenderer as Record<string, unknown>
      const videoId = typeof rr.videoId === "string" ? rr.videoId.trim() : ""
      if (videoId) {
        const url = `https://www.youtube.com/shorts/${videoId}`
        if (!seen.has(url)) {
          seen.add(url)
          const title = readText(rr.headline)
          const metricsText = readText(rr.viewCountText)
          if (title) {
            out.push({
              platform: "youtube",
              title: title.slice(0, 200),
              author: "YouTube Shorts",
              url,
              snippet: "[Shorts]",
              metricsText,
            })
          }
        }
      }
      return
    }

    if (rec.shortsLockupViewModel && typeof rec.shortsLockupViewModel === "object") {
      const vm = rec.shortsLockupViewModel as Record<string, unknown>
      const onTap = vm.onTap as Record<string, unknown> | undefined
      const innertube = onTap?.innertubeCommand as Record<string, unknown> | undefined
      const reelEndpoint = innertube?.reelWatchEndpoint as Record<string, unknown> | undefined
      const videoId = typeof reelEndpoint?.videoId === "string" ? reelEndpoint.videoId.trim() : ""
      if (videoId) {
        const url = `https://www.youtube.com/shorts/${videoId}`
        if (!seen.has(url)) {
          seen.add(url)
          const overlay = vm.overlayMetadata as Record<string, unknown> | undefined
          const title = readText(overlay?.primaryText) || (typeof vm.accessibilityText === "string" ? vm.accessibilityText : "")
          const metricsText = readText(overlay?.secondaryText)
          if (title) {
            out.push({
              platform: "youtube",
              title: title.slice(0, 200),
              author: "YouTube Shorts",
              url,
              snippet: "[Shorts]",
              metricsText,
            })
          }
        }
      }
      return
    }

    for (const val of Object.values(rec)) {
      if (val && typeof val === "object") walk(val, depth + 1)
    }
  }

  walk(data, 0)
  return out
}

export function parseRedditSearchJson(raw: unknown, maxResults = 8): OverseasRedditThread[] {
  if (!raw || typeof raw !== "object") return []
  const children = (raw as { data?: { children?: unknown[] } }).data?.children
  if (!Array.isArray(children)) return []

  const items: OverseasRedditThread[] = []
  const seen = new Set<string>()
  for (const child of children) {
    const d = (child as { data?: Record<string, unknown> })?.data
    if (!d) continue
    const title = typeof d.title === "string" ? d.title.trim() : ""
    const permalink = typeof d.permalink === "string" ? d.permalink.trim() : ""
    if (!title || !permalink) continue
    const url = permalink.startsWith("http") ? permalink : `https://www.reddit.com${permalink}`
    if (seen.has(url)) continue
    seen.add(url)

    const score = typeof d.score === "number" ? d.score : 0
    const numComments = typeof d.num_comments === "number" ? d.num_comments : 0
    const subreddit = typeof d.subreddit_name_prefixed === "string" ? d.subreddit_name_prefixed : `r/${String(d.subreddit ?? "")}`
    const selftext = typeof d.selftext === "string" ? d.selftext.replace(/\s+/g, " ").trim().slice(0, 280) : ""
    const debateRatio = Number((numComments / Math.max(1, score)).toFixed(2))

    items.push({
      platform: "reddit",
      subreddit,
      title: title.slice(0, 220),
      url,
      score,
      numComments,
      debateRatio,
      snippet: selftext,
    })
  }

  // Prioritize active discussions with strong comment engagement
  items.sort((a, b) => b.numComments * 2 + b.score - (a.numComments * 2 + a.score))
  return items.slice(0, maxResults)
}

export function parseHackerNewsSearchJson(raw: unknown, maxResults = 6): OverseasHnStory[] {
  if (!raw || typeof raw !== "object") return []
  const hits = (raw as { hits?: unknown[] }).hits
  if (!Array.isArray(hits)) return []

  const items: OverseasHnStory[] = []
  const seen = new Set<string>()
  for (const hit of hits) {
    if (!hit || typeof hit !== "object") continue
    const h = hit as Record<string, unknown>
    const objectID = typeof h.objectID === "string" ? h.objectID.trim() : ""
    const title = typeof h.title === "string" ? h.title.trim() : ""
    if (!objectID || !title) continue
    const hnUrl = `https://news.ycombinator.com/item?id=${objectID}`
    if (seen.has(hnUrl)) continue
    seen.add(hnUrl)

    items.push({
      platform: "hackernews",
      title: title.slice(0, 200),
      author: typeof h.author === "string" ? h.author : "",
      url: typeof h.url === "string" && h.url.trim() ? h.url.trim() : hnUrl,
      hnUrl,
      points: typeof h.points === "number" ? h.points : 0,
      numComments: typeof h.num_comments === "number" ? h.num_comments : 0,
    })
    if (items.length >= maxResults) break
  }
  return items
}

export async function fetchYouTubeAutocomplete(
  query: string,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<string[]> {
  const url = `https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&hl=en&q=${encodeURIComponent(query)}`
  const res = await fetchImpl(url, {
    headers: { "User-Agent": PUBLIC_UA },
    signal,
  })
  if (!res.ok) return []
  const json = await res.json()
  return parseYouTubeAutocompleteJson(json, 10)
}

export async function fetchYouTubePublicSearch(
  query: string,
  maxResults = 8,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<BrowserScoutItem[]> {
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&sp=CAISBAgCEAE%253D`
  const res = await fetchImpl(url, {
    headers: {
      "User-Agent": PUBLIC_UA,
      "Accept-Language": "en-US,en;q=0.9",
    },
    signal,
  })
  if (!res.ok) return []
  const html = await res.text()
  const videos = parseYouTubeSearchHtml(html, maxResults)
  const shorts = parseYouTubeShortsFromHtml(html, Math.max(4, Math.ceil(maxResults / 2)))

  const merged: BrowserScoutItem[] = []
  const seen = new Set<string>()
  for (const item of [...shorts, ...videos]) {
    if (seen.has(item.url)) continue
    seen.add(item.url)
    merged.push(item)
    if (merged.length >= maxResults) break
  }
  return merged
}

export async function fetchRedditPublicDebates(
  query: string,
  maxResults = 6,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<OverseasRedditThread[]> {
  const url = `https://www.reddit.com/search.json?q=${encodeURIComponent(query)}&sort=top&t=month&limit=${Math.max(8, maxResults * 2)}`
  const res = await fetchImpl(url, {
    headers: {
      "User-Agent": "RookieCreatorOps/1.0 (+https://rookie.video)",
      Accept: "application/json",
    },
    signal,
  })
  if (!res.ok) return []
  const json = await res.json()
  return parseRedditSearchJson(json, maxResults)
}

export async function fetchHackerNewsPublicStories(
  query: string,
  maxResults = 5,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<OverseasHnStory[]> {
  const url = `https://hn.algolia.com/api/v1/search_by_date?query=${encodeURIComponent(query)}&tags=story&hitsPerPage=${maxResults}`
  const res = await fetchImpl(url, {
    headers: { Accept: "application/json" },
    signal,
  })
  if (!res.ok) return []
  const json = await res.json()
  return parseHackerNewsSearchJson(json, maxResults)
}

/**
 * Zero-login overseas public platform scout:
 * gathers real YouTube search autocomplete demand, YouTube + Shorts hits,
 * high-debate Reddit threads, and fresh Hacker News stories in parallel.
 */
export async function scoutOverseasDemand(options: {
  queries: string[]
  fetchImpl?: typeof fetch
  signal?: AbortSignal
}): Promise<OverseasScoutBundle> {
  const fetchImpl = options.fetchImpl ?? fetch
  const cleanQueries = Array.from(
    new Set(options.queries.map((q) => q.trim()).filter((q) => q.length >= 2)),
  ).slice(0, 3)
  const queries = cleanQueries.length > 0 ? cleanQueries : ["AI video editor before and after"]

  const suggestionSet = new Set<string>()
  const ytMap = new Map<string, BrowserScoutItem>()
  const redditMap = new Map<string, OverseasRedditThread>()
  const hnMap = new Map<string, OverseasHnStory>()

  const tasks = queries.flatMap((q) => [
    fetchYouTubeAutocomplete(q, fetchImpl, options.signal)
      .then((list) => {
        for (const s of list) suggestionSet.add(s)
      })
      .catch(() => {}),
    fetchYouTubePublicSearch(q, 6, fetchImpl, options.signal)
      .then((list) => {
        for (const v of list) ytMap.set(v.url, v)
      })
      .catch(() => {}),
    fetchRedditPublicDebates(q, 5, fetchImpl, options.signal)
      .then((list) => {
        for (const r of list) redditMap.set(r.url, r)
      })
      .catch(() => {}),
    fetchHackerNewsPublicStories(q, 4, fetchImpl, options.signal)
      .then((list) => {
        for (const h of list) hnMap.set(h.hnUrl, h)
      })
      .catch(() => {}),
  ])

  await Promise.allSettled(tasks)

  return {
    queries,
    autocompleteSuggestions: Array.from(suggestionSet).slice(0, 18),
    youtubeVideos: Array.from(ytMap.values()).slice(0, 12),
    redditDebates: Array.from(redditMap.values())
      .sort((a, b) => b.numComments * 2 + b.score - (a.numComments * 2 + a.score))
      .slice(0, 10),
    hackerNewsStories: Array.from(hnMap.values()).slice(0, 8),
    fetchedAt: new Date().toISOString(),
  }
}
