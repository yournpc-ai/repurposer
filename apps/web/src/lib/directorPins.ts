import type { ChatMention } from "@/lib/mentions"
import type { PixelRect } from "@/lib/mediaRegionSelection"
import type { WorkbenchComposition, WorkbenchData, WorkbenchOutput, WorkbenchVersion } from "@/lib/workbench"

export interface DirectorPin {
  /** 1-based display index rendered as ① ② ③ monochrome hardware badge. */
  index: number
  /** Index inside the Composer's live `mentions` array (for exact bidirectional removal). */
  composerIndex: number
  /** Stable React key. */
  key: string
  kind: "region" | "range" | "point"
  startSeconds: number
  endSeconds: number
  /** Normalized spatial box on the video frame when pinned via box/point selection. */
  region?: PixelRect
  /** Short human snippet or target label (e.g. "越渴越喝" or "多巴胺曲线"). */
  snippet?: string
  /** Trailing edit instruction the user typed right after this chip in Composer. */
  note?: string
  /** Original mention label. */
  label: string
}

export interface ComparablePreviousCut {
  output: WorkbenchOutput
  videoUrl: string
  versionId: string | null
  versionNumber: number | null
}

function parseClockToken(raw: string): number | null {
  const cleaned = raw.trim()
  const colon = /^(\d+):(\d{1,2}(?:\.\d+)?)$/.exec(cleaned)
  if (colon) {
    const mins = Number(colon[1])
    const secs = Number(colon[2])
    if (Number.isFinite(mins) && Number.isFinite(secs)) return mins * 60 + secs
    return null
  }
  const secOnly = /^(\d+(?:\.\d+)?)s$/i.exec(cleaned)
  if (secOnly) {
    const secs = Number(secOnly[1])
    return Number.isFinite(secs) ? secs : null
  }
  return null
}

function parseRangeFromText(text: string): { start: number; end: number } | null {
  // Match ranges like 0:12–0:15, 0:12-0:15, 1:04.2–1:08.5
  const rangeRe = /(\d+:\d{2}(?:\.\d+)?)\s*[–—-]\s*(\d+:\d{2}(?:\.\d+)?)/
  const rangeMatch = rangeRe.exec(text)
  if (rangeMatch) {
    const a = parseClockToken(rangeMatch[1])
    const b = parseClockToken(rangeMatch[2])
    if (a !== null && b !== null) {
      return { start: Math.min(a, b), end: Math.max(a, b) }
    }
  }
  // Match single timestamp like time=0:04, 0:04.5, or 4.2s
  const timeEq = /time=(\d+:\d{2}(?:\.\d+)?|\d+(?:\.\d+)?s)/i.exec(text)
  if (timeEq) {
    const t = parseClockToken(timeEq[1])
    if (t !== null) return { start: t, end: t }
  }
  const singleClock = /(?:^|[\s·(\[])(\d+:\d{2}(?:\.\d+)?)(?=$|[\s·)\],，。])/.exec(text)
  if (singleClock) {
    const t = parseClockToken(singleClock[1])
    if (t !== null) return { start: t, end: t }
  }
  const singleSec = /(?:^|[\s·(\[])(\d+(?:\.\d+)?)\s*(?:s|秒)(?=$|[\s·)\],，。])/i.exec(text)
  if (singleSec) {
    const t = Number(singleSec[1])
    if (Number.isFinite(t)) return { start: t, end: t }
  }
  return null
}

function extractSnippet(mention: ChatMention): string | undefined {
  const fromLabel = /「([^」]{1,28})」/.exec(mention.label)
  if (fromLabel?.[1]?.trim()) return fromLabel[1].trim()
  if (mention.quote) {
    const fromWord = /\[word="([^"]{1,28})"/.exec(mention.quote)
    if (fromWord?.[1]?.trim()) return fromWord[1].trim()
    const fromBracket = /「([^」]{1,28})」/.exec(mention.quote)
    if (fromBracket?.[1]?.trim()) return fromBracket[1].trim()
    const fromLabelAttr = /label="([^"]{1,28})"/.exec(mention.quote)
    if (fromLabelAttr?.[1]?.trim()) return fromLabelAttr[1].trim()
  }
  // Fallback: take the last non-time segment after "·" if informative
  const parts = mention.label
    .split("·")
    .map((p) => p.trim())
    .filter(Boolean)
  if (parts.length >= 3) {
    const tail = parts[parts.length - 1]
    if (!/^\d+×\d+$/.test(tail) && !/^\d+:\d{2}/.test(tail)) {
      return tail.slice(0, 24)
    }
  }
  return undefined
}

/**
 * Extract the short human instruction typed right after each `@label` chip in the Composer text.
 * Matches chips sequentially from left to right so duplicate labels stay aligned.
 */
export function extractComposerNotesForMentions(
  composerText: string,
  mentions: ChatMention[],
): Array<string | undefined> {
  if (!composerText || mentions.length === 0) return mentions.map(() => undefined)
  const positions: Array<{ start: number; end: number }> = []
  let cursor = 0
  for (const m of mentions) {
    const token = `@${m.label}`
    const idx = composerText.indexOf(token, cursor)
    if (idx < 0) {
      positions.push({ start: -1, end: -1 })
      continue
    }
    let end = idx + token.length
    // Advance past serialized inline quote ("...") and region text produced by MentionEditor.
    const rest = composerText.slice(end)
    const quoteTail = /^\s+"[^"]*"/.exec(rest)
    if (quoteTail) end += quoteTail[0].length
    const regionTail = /^\s+(?:\([^)]*\d+×\d+[^)]*\)|\[[^\]]*\d+×\d+[^\]]*\]|（[^）]*\d+×\d+[^）]*）)/.exec(
      composerText.slice(end),
    )
    if (regionTail) end += regionTail[0].length
    positions.push({ start: idx, end })
    cursor = end
  }

  return positions.map((pos, i) => {
    if (pos.end < 0) return undefined
    let nextStart = composerText.length
    for (let j = i + 1; j < positions.length; j++) {
      if (positions[j].start >= 0) {
        nextStart = positions[j].start
        break
      }
    }
    const rawSegment = composerText.slice(pos.end, nextStart)
    // Take the first non-empty line attached directly to this chip.
    const firstLine = rawSegment.split(/\r?\n/)[0]?.replace(/\u00A0/g, " ").trim() ?? ""
    if (!firstLine) return undefined
    return firstLine.length > 44 ? `${firstLine.slice(0, 44)}…` : firstLine
  })
}

export function extractDirectorPins(
  mentions: ChatMention[],
  composerText: string,
  context: {
    outputId?: string | null
    versionId?: string | null
    compositionId?: string | null
    duration?: number
    fps?: number
  },
): DirectorPin[] {
  if (!mentions.length) return []
  const notes = extractComposerNotesForMentions(composerText, mentions)
  const maxDur = context.duration && context.duration > 0 ? context.duration : Number.POSITIVE_INFINITY
  const fps = context.fps && context.fps > 0 ? context.fps : 30
  const pins: DirectorPin[] = []

  mentions.forEach((mention, composerIndex) => {
    const matchesMovie =
      mention.type === "runtime_object"
        ? Boolean(context.versionId && mention.target.version_id === context.versionId)
        : mention.type === "output" &&
          Boolean(
            (context.outputId && mention.id === context.outputId) ||
              (context.versionId && mention.id === context.versionId),
          )
    if (!matchesMovie) return

    let startSeconds: number | null = null
    let endSeconds: number | null = null
    let kind: DirectorPin["kind"] = "point"
    let region: PixelRect | undefined

    if (mention.region) {
      startSeconds = Math.max(0, mention.region.mediaTimeMs / 1000)
      endSeconds = startSeconds
      region = mention.region.normalizedRect
      kind = "region"
    } else if (mention.type === "runtime_object") {
      startSeconds = Math.max(0, mention.target.frame / fps)
      endSeconds = startSeconds
      if (mention.target.bbox) {
        const b = mention.target.bbox
        if (b.width <= 1.01 && b.height <= 1.01 && b.x >= 0 && b.y >= 0) {
          region = { x: b.x, y: b.y, width: b.width, height: b.height }
        }
      }
      kind = "region"
    } else {
      const fromQuote = mention.quote ? parseRangeFromText(mention.quote) : null
      const fromLabel = parseRangeFromText(mention.label)
      const parsed = fromQuote ?? fromLabel
      if (parsed) {
        startSeconds = parsed.start
        endSeconds = parsed.end
        kind = parsed.end > parsed.start + 0.15 ? "range" : "point"
      }
    }

    if (startSeconds === null || endSeconds === null) return
    const clampedStart = Math.max(0, Math.min(maxDur, startSeconds))
    const clampedEnd = Math.max(clampedStart, Math.min(maxDur, endSeconds))

    pins.push({
      index: pins.length + 1,
      composerIndex,
      key: `pin:${composerIndex}:${mention.type}:${mention.id}:${clampedStart.toFixed(2)}`,
      kind,
      startSeconds: clampedStart,
      endSeconds: clampedEnd,
      region,
      snippet: extractSnippet(mention),
      note: notes[composerIndex],
      label: mention.label,
    })
  })

  return pins
}

function outputVideoUrl(output: WorkbenchOutput | undefined): string | null {
  if (output?.type !== "video" || !output.files) return null
  for (const key of ["video", "mp4", "stream", "url", "final"]) {
    const val = output.files[key]
    if (typeof val === "string" && val.trim()) return val
  }
  return (
    Object.values(output.files).find(
      (v): v is string => typeof v === "string" && /\.(mp4|webm|mov)(\?|$)/i.test(v),
    ) ?? null
  )
}

/**
 * Resolve the nearest earlier rendered MP4 output of the same composition for instant A/B comparison.
 * Returns null when no genuine earlier rendered cut exists (zero fake/disabled chrome).
 */
export function resolvePreviousComparableCut(
  workbench: WorkbenchData | null,
  composition: WorkbenchComposition | undefined,
  currentVersion: WorkbenchVersion | undefined,
  currentOutput: WorkbenchOutput | undefined,
): ComparablePreviousCut | null {
  if (!workbench || !currentOutput) return null
  const compId = composition?.composition_id ?? currentOutput.composition_id
  if (!compId) return null

  const currentUrl = outputVideoUrl(currentOutput)

  // Priority 1: Walk strictly older CompositionVersions (highest version < currentVersion first).
  if (composition && currentVersion) {
    const olderVersions = [...composition.versions]
      .filter((v) => v.version < currentVersion.version)
      .sort((a, b) => b.version - a.version)

    for (const ver of olderVersions) {
      const match = workbench.outputs.find(
        (o) =>
          o.id !== currentOutput.id &&
          o.composition_version_id === ver.version_id &&
          Boolean(outputVideoUrl(o)),
      )
      if (match) {
        const videoUrl = outputVideoUrl(match)!
        if (videoUrl !== currentUrl || match.id !== currentOutput.id) {
          return {
            output: match,
            videoUrl,
            versionId: ver.version_id,
            versionNumber: ver.version,
          }
        }
      }
    }
  }

  // Priority 2: Another earlier completed video output belonging to the same composition.
  const sameCompOutputs = workbench.outputs.filter(
    (o) => o.composition_id === compId && Boolean(outputVideoUrl(o)),
  )
  const currentIdx = sameCompOutputs.findIndex((o) => o.id === currentOutput.id)
  if (currentIdx >= 0 && currentIdx + 1 < sameCompOutputs.length) {
    const prev = sameCompOutputs[currentIdx + 1]
    const prevVersion = composition?.versions.find(
      (v) => v.version_id === prev.composition_version_id,
    )
    const videoUrl = outputVideoUrl(prev)
    if (videoUrl) {
      return {
        output: prev,
        videoUrl,
        versionId: prev.composition_version_id,
        versionNumber: prevVersion?.version ?? null,
      }
    }
  }

  return null
}
