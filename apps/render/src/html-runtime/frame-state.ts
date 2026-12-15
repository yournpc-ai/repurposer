import type { FrameOverrides } from "@rookie/html-runtime-contract";
import { deriveTextParts, evaluateKeyframes, type VideoClip, type VideoSpec } from "@rookie/video-spec";

// The browser and the export planner must agree about which layers participate,
// including sources drawn only through a track matte.
export function visibleLayers(clips: VideoClip[], frame: number) {
  const visible = clips.filter(c => c.start_frame <= frame && frame < c.end_frame);
  const matteSources = new Set(visible.flatMap(({object}) =>
    object.kind !== "audio" && object.mask?.shape === "matte" && object.mask.matte_clip_id
      ? [object.mask.matte_clip_id] : []));
  return { visible, matteSources };
}

export const sameOverrides = (a: FrameOverrides, b: FrameOverrides) => a.length === b.length &&
  a.every(x => b.some(y => x.clip_id === y.clip_id && x.asset_path === y.asset_path)) &&
  new Set(a.map(x => x.clip_id)).size === a.length;

function motionEnd(clip: VideoClip) {
  const obj = clip.object;
  if (obj.kind !== "text" || !obj.motion) return -1;
  const { unit, duration_frames, stagger_frames } = obj.motion;
  const kind = unit === "character" ? "grapheme" : unit;
  const count = obj.parts.filter(p => p.kind === kind).length || deriveTextParts(obj.text, kind).length;
  // The SVG text matte staggers lines, even if the direct layer staggers words.
  const units = Math.max(1, count, obj.text.split(/\r?\n/).length);
  return clip.start_frame + duration_frames + (units - 1) * stagger_frames;
}

function unchanged(clip: VideoClip, local: number) {
  return clip.animations.every(({keyframes}) => {
    const a = evaluateKeyframes(keyframes, local - 1);
    const b = evaluateKeyframes(keyframes, local);
    return a === b || (Array.isArray(a) && Array.isArray(b) && a[0] === b[0] && a[1] === b[1]);
  });
}

/** Compare adjacent frames of one immutable, verified bundle. No cross-page state. */
export function frameReuse(spec: VideoSpec, scenes: readonly {start_frame: number}[],
  overrides: Record<number, FrameOverrides>, stillImages: ReadonlySet<string>) {
  const clips = spec.tracks.filter(t => t.kind === "visual").flatMap(t => t.clips.filter(c => c.object.kind !== "audio"));
  // Between these boundaries the active IDs and their direct/matte roles are invariant.
  const boundaries = new Set(scenes.map(s => s.start_frame));
  const motionEnds = new Map<string, number>();
  for (const clip of clips) {
    boundaries.add(clip.start_frame);
    boundaries.add(clip.end_frame);
    motionEnds.set(clip.clip_id, motionEnd(clip));
  }
  return (frame: number) => {
    if (boundaries.has(frame) || (spec.post_process ?? spec.color_grade)?.grain) return false;
    // Include the first frame *after* the transition: its predecessor still had the effect.
    if (spec.transitions?.some(t => t.start_frame <= frame && frame <= t.end_frame)) return false;
    const current = overrides[frame] ?? [];
    if (!sameOverrides(current, overrides[frame - 1] ?? [])) return false;
    const { visible, matteSources } = visibleLayers(clips, frame);
    for (const id of matteSources) if (!visible.some(c => c.clip_id === id)) return false;
    for (const clip of visible) {
      const { object, primitives, clip_id } = clip;
      if (object.kind === "program" || primitives?.particles || primitives?.typography) return false;
      if (object.kind === "video" && !current.some(row => row.clip_id === clip_id)) return false;
      if ((object.kind === "image" || object.kind === "web") && !stillImages.has(clip.source!.digest)) return false;
      if ("color_grade" in object && object.color_grade?.grain) return false;
      if (object.kind === "text" && (object.style.finish === "neon" || frame <= motionEnds.get(clip_id)!)) return false;
      // Without an explicit progress animation the primitive uses elapsed clip time.
      if (primitives?.mask && !clip.animations.some(a => a.property === "mask.progress" && a.target_text_part_id === null)) return false;
      if (!unchanged(clip, frame - clip.start_frame)) return false;
    }
    return true;
  };
}
