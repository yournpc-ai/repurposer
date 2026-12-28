/**
 * 提及注册表 (MENTION_REGISTRY, MENTIONS §4 双端注册表纪律) — the frontend
 * half of the dual-end mention architecture: every @-entity type is ONE
 * registry entry here (icon / i18n key / candidate source). The picker and
 * the chip read the registry only — zero type branches; a new @ type is a
 * new entry, never a patch.
 *
 * Members: `asset` (request family — context enrichment, the effect lives
 * server-side in `_build_context`) and `output` (reference family — the
 * pinned id resolves `target_output_id` deterministically server-side).
 *
 * Surfaces: one MentionEditor family serves the composer AND the persistent
 * chat surfaces (the generation overlay / results dock) — the registry's
 * candidate feeds differ per surface via `MentionContext`, the component
 * never does.
 */

import {
  Clapperboard,
  Image, Video, Mic2, FileText,
  Layers,
  Paperclip,
  Scan,
  Workflow,
  type AppIcon,
} from "@/components/ui/icons"

import i18n from "@/lib/i18n"
import type { ExistingAssetAttachment, LibraryMaterial } from "@/lib/libraryMaterials"
import type { MediaRegionSelection } from "@/lib/mediaRegionSelection"
import type { RuntimeHit, RuntimeIdentity } from "@/lib/rookieRuntimeBridge"

/** An @ entity reference pinned to a definite id — same name, same shape as
 * the backend `ChatMention` schema (NAMING §1).
 * `quote` (2026-09-11 — 选区引用): an output mention may pin the exact
 * PASSAGE the user selected on the card face (段落级指认 — the agent never
 * guesses which sentence "改这段" means). */
export interface EntityMention {
  type: "asset" | "output" | "transcript_segment" | "workflow_step" | "proposal_frame"
  id: string
  label: string
  quote?: string
  /** A user-drawn spatial region on one exact video frame. */
  region?: MediaRegionSelection
}

export type RuntimeObjectTarget = RuntimeIdentity & RuntimeHit & { frame: number }

interface RuntimeObjectMention extends Omit<EntityMention, "type"> {
  type: "runtime_object"
  target: RuntimeObjectTarget
  // One drag is one removable chip, including when objects overlap.
  additionalTargets?: RuntimeObjectTarget[]
}

export type ChatMention = EntityMention | RuntimeObjectMention

/** A draft object has an immutable version and frame even before an output exists. */
export function makeRuntimeObjectMention(
  target: RuntimeObjectTarget, label: string, additionalTargets: RuntimeObjectTarget[] = [],
): RuntimeObjectMention {
  return {
    type: "runtime_object",
    id: JSON.stringify([target.version_id, target.content_digest, target.frame,
      target.scene_id, target.clip_id, target.object_id, target.bbox, additionalTargets.map(t => t.clip_id)]),
    label,
    target,
    ...(additionalTargets.length ? { additionalTargets } : {}),
  }
}

export type MentionVisualKind =
  | "video"
  | "image"
  | "audio"
  | "pdf"
  | "web"
  | "model3d"
  | "document"
  | "output"
  | "region"
  | "script"
  | "beat"

export interface MentionDisplayMeta {
  kind?: MentionVisualKind
  thumbUrl?: string | null
  badge?: string | null
  detailMeta?: string | null
}

const mentionMetaStore = new Map<string, MentionDisplayMeta>()

function mentionMetaKey(mention: Pick<ChatMention, "type" | "id" | "label">): string {
  return `${mention.type}:${mention.id}:${mention.label}`
}

/** Register transient UI display metadata (thumbnail, subtype, duration/badge) for a mention without polluting the wire payload. */
export function registerMentionMeta(
  mention: Pick<ChatMention, "type" | "id" | "label">,
  meta: MentionDisplayMeta,
): void {
  const key = mentionMetaKey(mention)
  const prev = mentionMetaStore.get(key)
  mentionMetaStore.set(key, { ...prev, ...meta })
  // Also index by type+id for re-hydrated mentions whose label slightly differs.
  const idKey = `${mention.type}:${mention.id}`
  const prevById = mentionMetaStore.get(idKey)
  mentionMetaStore.set(idKey, { ...prevById, ...meta })
}

const RAW_HASH_RE = /^(?:[0-9a-f]{20,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\.[a-z0-9]{1,5})?$/i

export function isRawHashLabel(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return false
  return RAW_HASH_RE.test(trimmed)
}

function formatCompactDuration(seconds?: number | null): string | null {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return null
  const total = Math.round(seconds)
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${String(s).padStart(2, "0")}`
}

function formatCompactClock(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds))
  const m = Math.floor(safe / 60)
  const s = safe % 60
  return `${m}:${String(s).padStart(2, "0")}`
}

function inferVisualKindFromLabel(label: string, fallback: MentionVisualKind): MentionVisualKind {
  const lower = label.trim().toLowerCase()
  if (/\.(glb|gltf|usdz|obj|fbx)\b/.test(lower)) return "model3d"
  if (/\.pdf\b/.test(lower)) return "pdf"
  if (/^https?:\/\/|\b(?:www\.|\.com\/|\.ai\/|\.io\/|\.app\/)/.test(lower)) return "web"
  if (/\.(wav|mp3|m4a|aac|ogg|flac|opus)\b/.test(lower)) return "audio"
  if (/\.(mp4|mov|webm|mkv|avi)\b/.test(lower)) return "video"
  if (/\.(png|jpe?g|webp|gif|svg|avif)\b/.test(lower)) return "image"
  return fallback
}

export interface ResolvedMentionVisual {
  kind: MentionVisualKind
  shortLabel: string
  badge: string | null
  thumbUrl: string | null
  tooltip: string
}

/** Resolve unified 24px single-line Mention v2 presentation for any mention across Composer, Picker, and Chat. */
export function resolveMentionVisual(
  mention: ChatMention,
  ctx?: MentionContext,
): ResolvedMentionVisual {
  const stored =
    mentionMetaStore.get(mentionMetaKey(mention)) ??
    mentionMetaStore.get(`${mention.type}:${mention.id}`)

  // Context fallback lookup (project assets / files / outputs) when mention wasn't picked in this session.
  const ctxAsset =
    mention.type === "asset"
      ? [...(ctx?.assets ?? []), ...(ctx?.files ?? [])].find(
          (a) => a.id === mention.id || a.name === mention.label,
        )
      : undefined
  const ctxOutput =
    mention.type === "output"
      ? (ctx?.outputs ?? []).find((o) => o.id === mention.id)
      : undefined

  // 1. Spatial region or runtime object selection -> compact "0:04 选区" (never 2-line 555×341px box).
  if (mention.region || mention.type === "runtime_object") {
    const timeLabel =
      mention.region && typeof mention.region.mediaTimeMs === "number"
        ? formatCompactClock(mention.region.mediaTimeMs / 1000)
        : null
    const regionWord = i18n.t("mentions.regionShort", { defaultValue: i18n.language.startsWith("zh") ? "选区" : "Region" })
    const shortLabel = timeLabel
      ? `${timeLabel} ${regionWord}`
      : mention.label.length > 22
        ? `${mention.label.slice(0, 21)}…`
        : mention.label
    const pxHint = mention.region
      ? `${Math.round(mention.region.sourceRect.width)}×${Math.round(mention.region.sourceRect.height)}px`
      : null
    return {
      kind: "region",
      shortLabel,
      badge: stored?.badge ?? null,
      thumbUrl: stored?.thumbUrl ?? null,
      tooltip: [mention.label, pxHint, stored?.detailMeta].filter(Boolean).join(" · "),
    }
  }

  // 2. Quoted script passage / director beat / time range.
  if (mention.quote) {
    const rangeMatch = /(\d+:\d{2})(?:\.\d+)?\s*[–—-]\s*(\d+:\d{2})(?:\.\d+)?/.exec(
      `${mention.label} ${mention.quote}`,
    )
    const timeMatch = /(?:time=)?(\d+:\d{2})(?:\.\d+)?/.exec(`${mention.label} ${mention.quote}`)
    const timeStr = rangeMatch ? `${rangeMatch[1]}–${rangeMatch[2]}` : timeMatch?.[1] ?? null
    const cleanQuote = mention.quote.replace(/^\[[^\]]*\]\s*/, "").replace(/\s+/g, " ").trim()
    const isBeat =
      mention.quote.includes("sub_beat=") ||
      mention.quote.includes("look=") ||
      mention.quote.includes("beat=") ||
      mention.quote.includes("vacuum=")
    const quotedInLabel = /[「"“]([^」"”]{1,24})[」"”]/.exec(mention.label)?.[1]?.trim()
    const snippet = quotedInLabel || (cleanQuote ? (cleanQuote.length > 14 ? `${cleanQuote.slice(0, 13)}…` : cleanQuote) : "")
    const shortLabel = snippet
      ? (isBeat ? snippet : `「${snippet}」`)
      : timeStr || (mention.label.length > 20 ? `${mention.label.slice(0, 19)}…` : mention.label)
    return {
      kind: isBeat ? "beat" : "script",
      shortLabel,
      badge: timeStr && snippet ? timeStr : stored?.badge ?? null,
      thumbUrl: stored?.thumbUrl ?? null,
      tooltip: [mention.label, cleanQuote || null].filter(Boolean).join(" · "),
    }
  }

  // 3. Entity / Asset / Output / Style Frame.
  let kind: MentionVisualKind = stored?.kind ?? (
    mention.type === "proposal_frame"
      ? "image"
      : mention.type === "output"
        ? "output"
        : ctxAsset?.kind ?? "document"
  )
  kind = inferVisualKindFromLabel(mention.label, kind)

  const fileFallbackName = (() => {
    if (kind === "audio") return i18n.t("mentions.fileType.audio")
    if (kind === "video") return i18n.t("mentions.fileType.video")
    if (kind === "image") return i18n.t("mentions.fileType.image")
    if (kind === "output") return i18n.t("mentions.types.output")
    return i18n.t("mentions.fileType.document")
  })()

  const rawLabel = mention.label.trim()
  const shortLabel = isRawHashLabel(rawLabel)
    ? `${fileFallbackName} · ${rawLabel.slice(0, 6)}`
    : rawLabel.length > 26
      ? `${rawLabel.slice(0, 25)}…`
      : rawLabel

  const defaultBadge =
    kind === "pdf"
      ? "PDF"
      : kind === "model3d"
        ? "3D"
        : kind === "web"
          ? "WEB"
          : kind === "audio"
            ? i18n.t("mentions.fileType.audio")
            : kind === "video"
              ? i18n.t("mentions.fileType.video")
              : null

  return {
    kind,
    shortLabel,
    badge: stored?.badge ?? ctxOutput?.hint ?? defaultBadge,
    thumbUrl: stored?.thumbUrl ?? ctxAsset?.thumbnailUrl ?? ctxOutput?.thumbnailUrl ?? null,
    tooltip: [rawLabel, stored?.detailMeta].filter(Boolean).join(" · "),
  }
}

/** One picker row. `hint` is the muted subtitle (asset: the file kind);
 * `icon` overrides the type's registry icon for this row (an output's kind
 * icon). */
export interface MentionCandidate {
  id: string
  label: string
  /** Serialized chip label when it carries more identity than the picker row. */
  chipLabel?: string
  hint?: string
  /** Compact duration or format badge (e.g. "0:12", "PDF", "3D"). */
  badge?: string | null
  kind: MentionFileKind
  group?: "project" | "library"
  icon?: AppIcon
  thumbnailUrl?: string | null
  projectTitle?: string | null
  attachment?: ExistingAssetAttachment
}

/** The file-kind vocabulary the asset feed speaks (the `mentions.fileType.*`
 * i18n keys). Surfaces map their own data (File.mime, Asset.type) into it. */
export type MentionFileKind = "video" | "audio" | "image" | "document"

/** A File's mime → the asset feed's kind (composers attach pre-upload
 * Files; chat surfaces carry settled assets whose type is already a kind
 * vocabulary). */
export function fileKindOf(mime: string): MentionFileKind {
  if (mime.startsWith("video/")) return "video"
  if (mime.startsWith("audio/")) return "audio"
  if (mime.startsWith("image/")) return "image"
  return "document"
}

/** A settled asset's type (server vocabulary) → the asset feed's kind. */
export function assetTypeKind(type: string): MentionFileKind {
  if (type === "video") return "video"
  if (type === "audio" || type === "voice_sample") return "audio"
  if (type === "image") return "image"
  return "document"
}

/** An output's user-facing base name. */
export function outputMentionName(
  output: { payload: unknown; type: string },
  fallback: string,
): string {
  const hook = (output.payload as { hook?: string }).hook
  if (hook) return hook.length > 40 ? `${hook.slice(0, 40)}…` : hook
  return fallback
}

/** An output's mention label (shared by the chat surfaces' output feeds):
 * the clip's hook, truncated; the caller supplies the type-name fallback. */
export function outputMentionLabel(
  output: { payload: unknown; type: string },
  fallback: string,
): string {
  return outputMentionName(output, fallback)
}

/** The live data a candidate source reads from — handed down from the
 * surface (composer/chat) through the picker, so registry entries stay
 * static config while their feeds stay dynamic. */
export interface MentionContext {
  library?: LibraryMaterial[]
  /** Home returns a draft key. A project resolves to the new local Asset ID. */
  onPickLibrary?: (item: ExistingAssetAttachment) => string | null | Promise<string>
  files?: { id?: string; name: string; kind: MentionFileKind; thumbnailUrl?: string | null }[]
  /** A project's settled assets (chat surfaces) — same asset family, named
   * by title. */
  assets?: { id?: string; name: string; kind: MentionFileKind; thumbnailUrl?: string | null }[]
  /** A project's outputs (chat surfaces) — id is the real UUID: the server
   * resolves it into `target_output_id` deterministically. */
  outputs?: { id: string; label: string; kind: string; chipLabel?: string; hint?: string; thumbnailUrl?: string | null }[]
}

export type MentionTypeDef = {
  icon: AppIcon
  /** i18n key root for the type's display name: mentions.types.<type>. */
  i18nKey: string
  /** Exclusive types allow at most one chip per message — inserting
   * replaces the previous chip of the same type. */
  exclusive?: boolean
} & (
  | { type: EntityMention["type"]; source: (ctx: MentionContext) => MentionCandidate[] }
  | { type: "runtime_object"; source?: never }
)

/** Asset candidates = the surface's files (composer) + settled project
 * assets (chat surfaces). Effect family: context enrichment — the chip
 * serializes into the sentence as `@label`, so the intent agent reads which
 * file the instruction points at. */
export const assetIcons = { video: Video, image: Image, audio: Mic2, document: FileText }

function assetSource(ctx: MentionContext): MentionCandidate[] {
  const project: MentionCandidate[] = [...(ctx.files ?? []), ...(ctx.assets ?? [])].map((f) => ({
    id: f.id || f.name,
    group: "project",
    label: f.name,
    kind: f.kind,
    icon: assetIcons[f.kind],
    thumbnailUrl: f.thumbnailUrl,
    hint: i18n.t(`mentions.fileType.${f.kind}`),
  }))
  const library: MentionCandidate[] = []
  for (const asset of ctx.library ?? []) {
    // Keep the project's native @output reference and @asset identity.
    if (asset.source_kind === "output"
      ? ctx.outputs?.some(o => o.id === asset.id)
      : ctx.assets?.some(a => a.id === asset.id)) continue
    const kind = assetTypeKind(asset.type)
    const durationBadge = formatCompactDuration(asset.duration_seconds)
    const displayLabel = isRawHashLabel(asset.title)
      ? `${i18n.t(`mentions.fileType.${kind}`)} · ${asset.title.slice(0, 6)}`
      : asset.title
    library.push({
      id: asset.id,
      group: "library",
      label: displayLabel,
      chipLabel: displayLabel,
      kind,
      icon: assetIcons[kind],
      hint: i18n.t(`mentions.fileType.${kind}`),
      badge: durationBadge,
      thumbnailUrl: asset.thumbnail_url,
      projectTitle: asset.project_title,
      attachment: asset.source_kind ? {
        sourceId: asset.id, sourceKind: asset.source_kind, title: asset.title, mediaKind: kind,
        previewUrl: asset.preview_url ?? (kind === "image" ? asset.thumbnail_url : null),
        posterUrl: kind === "video" ? asset.thumbnail_url : null,
        durationSeconds: asset.duration_seconds,
      } : undefined,
    })
  }
  return [...project, ...library]
}

/** Output candidates = the project's outputs (reference family, MENTIONS
 * §2): a pinned output id lands in ChatRequest.mentions and resolves the
 * revision target deterministically — the LLM never guesses which "second
 * clip" the user means. */
function outputSource(ctx: MentionContext): MentionCandidate[] {
  return (ctx.outputs ?? [])
    .filter((o) => ["clip", "film", "video"].includes(o.kind))
    .map((o) => ({
      id: o.id,
      label: o.label,
      chipLabel: o.chipLabel,
      hint: o.hint,
      badge: o.hint ?? null,
      thumbnailUrl: o.thumbnailUrl ?? null,
      kind: "video",
      icon: Clapperboard,
    }))
}

export const MENTION_REGISTRY: MentionTypeDef[] = [
  {
    type: "runtime_object",
    icon: Scan,
    i18nKey: "mentions.types.runtime_object",
  },
  {
    type: "asset",
    icon: Paperclip,
    i18nKey: "mentions.types.asset",
    source: assetSource,
  },
  {
    type: "output",
    icon: Layers,
    i18nKey: "mentions.types.output",
    source: outputSource,
  },
  {
    type: "proposal_frame",
    icon: Image,
    i18nKey: "mentions.types.proposal_frame",
    source: () => [],
  },
  {
    type: "workflow_step",
    icon: Workflow,
    i18nKey: "mentions.types.workflow_step",
    // 本面限定候选源 (ADR-041 D8): chips enter ONLY by clicking a process
    // node on the results canvas — the @ picker never lists steps (a user
    // doesn't type step names). The chip still serializes into the turn's
    // mentions and lands in the server context as a definite reference.
    source: () => [],
  },
]

/** Registry lookup shared by chip and picker — never a per-type branch at
 * the call site. */
export function mentionTypeDef(type: ChatMention["type"]): MentionTypeDef | undefined {
  return MENTION_REGISTRY.find((d) => d.type === type)
}
