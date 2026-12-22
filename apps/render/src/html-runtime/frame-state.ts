import type { FrameOverrides } from "@rookie/html-runtime-contract";
import { deriveTextParts, evaluateAnimation, type VideoAnimation, type VideoClip, type VideoSpec } from "@rookie/video-spec";
import { programUsesHeavy3D } from "./programs/heavy3d";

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

function unchanged(animations: VideoAnimation[], local: number, fps: VideoSpec["fps"]) {
  return animations.every(anim => {
    // Noise can cross zero on adjacent samples. Never infer a hold from that coincidence.
    const sample = local + (anim.sample_offset ?? 0);
    if (anim.wiggle && (!anim.wiggle_range ||
        (sample >= anim.wiggle_range[0] && sample <= anim.wiggle_range[1]))) return false;
    const a = evaluateAnimation(anim, local - 1, fps);
    const b = evaluateAnimation(anim, local, fps);
    return a === b || (Array.isArray(a) && Array.isArray(b) && a[0] === b[0] && a[1] === b[1]);
  });
}

const DYNAMIC_PROGRAM_JS_RE =
  /\b(?:localTime|localFrame|localProgress|localDuration|localDurationFrames|durationFrames|time|frame|progress|duration|fps|elapsed|Date|performance|requestAnimationFrame|setInterval|setTimeout|motion|three|THREE|RoomEnvironment|WebGLRenderer|getThreeRenderer|createStudioEnv|d3|roughjs|libs|audio|rms|speechActive|assets|assetMeta|videos)\b|\bMath\s*\.\s*random\b/;
const DYNAMIC_PROGRAM_MARKUP_RE =
  /@keyframes\b|\b(?:animate|animateTransform|animateMotion|animateColor|animation|transition|video|canvas)\b|data-video-slot/i;

/**
 * Conservative static analyzer for unified HTML stage ProgramObject sources.
 * Only programs that reference no clock, randomness, audio-reactivity, canvas/WebGL,
 * animation, or external asset/media APIs qualify.
 */
export function isStaticProgramSource(source: string): boolean {
  if (!source) return false;
  if (programUsesHeavy3D(source)) return false;
  return !DYNAMIC_PROGRAM_JS_RE.test(source) && !DYNAMIC_PROGRAM_MARKUP_RE.test(source);
}

/** Compare adjacent frames of one immutable, verified bundle. No cross-page state. */
export function frameReuse(spec: VideoSpec, scenes: readonly {start_frame: number}[],
  overrides: Record<number, FrameOverrides>, stillImages: ReadonlySet<string>,
  staticProgramPaths: ReadonlySet<string> = new Set()) {
  const clips = spec.tracks.filter(t => t.kind === "visual").flatMap(t => t.clips.filter(c => c.object.kind !== "audio"));
  // sceneKey includes each complete visual object (including frame and shape paint).
  // Within a bundle those static properties can only change at clip boundaries.
  const boundaries = new Set(scenes.map(s => s.start_frame));
  const motionEnds = new Map<string, number>();
  const byId = new Map(clips.map(c => [c.clip_id, c]));
  const transforms = new Map(clips.map(c => [c, c.animations.filter(a =>
    a.target_text_part_id === null && a.property.startsWith("transform."))]));
  const cameraStill = (frame: number) => !spec.camera || unchanged(spec.camera.animations, frame, spec.fps);
  function chainStill(clip: VideoClip, frame: number): boolean {
    for (let parent: VideoClip | undefined = clip; parent; parent = byId.get(parent.parent_clip_id!)) {
      if (!unchanged(transforms.get(parent)!, frame - parent.start_frame, spec.fps)) return false;
    }
    return true;
  }
  for (const clip of clips) {
    boundaries.add(clip.start_frame);
    boundaries.add(clip.end_frame);
    motionEnds.set(clip.clip_id, motionEnd(clip));
  }
  return (frame: number) => {
    if (!cameraStill(frame) || boundaries.has(frame) || (spec.post_process ?? spec.color_grade)?.grain) return false;
    // Include the first frame *after* the transition: its predecessor still had the effect.
    if (spec.transitions?.some(t => t.start_frame <= frame && frame <= t.end_frame)) return false;
    const current = overrides[frame] ?? [];
    if (!sameOverrides(current, overrides[frame - 1] ?? [])) return false;
    const { visible, matteSources } = visibleLayers(clips, frame);
    for (const id of matteSources) if (!visible.some(c => c.clip_id === id)) return false;
    for (const clip of visible) {
      const { object, primitives, clip_id } = clip;
      if ((object.kind === "program" && (Boolean(object.video_slots?.length) || !staticProgramPaths.has(object.asset_path ?? ""))) ||
          primitives?.particles || primitives?.typography) return false;
      if (object.kind === "video" && !current.some(row => row.clip_id === clip_id)) return false;
      if (object.kind === "image" && !stillImages.has(clip.source!.digest)) return false;
      if ("color_grade" in object && object.color_grade?.grain) return false;
      if (object.kind === "text" && frame <= motionEnds.get(clip_id)!) return false;
      // Without an explicit progress animation the primitive uses elapsed clip time.
      if (primitives?.mask && !clip.animations.some(a => a.property === "mask.progress" && a.target_text_part_id === null)) return false;
      if (!unchanged(clip.animations, frame - clip.start_frame, spec.fps)) return false;
      if (clip.parent_clip_id && !chainStill(byId.get(clip.parent_clip_id)!, frame)) return false;
      // At rest the preceding image may still contain a one-frame shutter trail.
      if (clip.velocity_blur && frame > clip.start_frame + 1 &&
          (!chainStill(clip, frame - 1) || !cameraStill(frame - 1) ||
           spec.transitions?.some(t => t.end_frame === frame - 1))) return false;
    }
    return true;
  };
}
