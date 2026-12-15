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

/** One picker row. `hint` is the muted subtitle (asset: the file kind);
 * `icon` overrides the type's registry icon for this row (an output's kind
 * icon). */
export interface MentionCandidate {
  id: string
  label: string
  /** Serialized chip label when it carries more identity than the picker row. */
  chipLabel?: string
  hint?: string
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
  outputs?: { id: string; label: string; kind: string; chipLabel?: string; hint?: string }[]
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
    library.push({
      id: asset.id,
      group: "library",
      label: asset.title,
      kind,
      icon: assetIcons[kind],
      hint: i18n.t(`mentions.fileType.${kind}`),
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
