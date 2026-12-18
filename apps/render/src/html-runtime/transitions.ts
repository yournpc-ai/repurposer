import type { VideoClip, VideoSpec } from "@rookie/video-spec";

export interface TransitionEval {
  dx: number;
  dy: number;
  scaleMul: number;
  opacityMul: number;
  blurX: number;
  blurY: number;
  clipPath: string;
  filters: string[];
}

const clampUnit = (n: number) => Math.max(0, Math.min(1, n));

function glitchOffset(frame: number, incoming: boolean): number {
  const hash = Math.sin(frame * 12.9898 + (incoming ? 1.7 : 0)) * 43758.5453;
  return hash - Math.floor(hash);
}

export function hasDirectionalBlurTransition(spec: VideoSpec, clip: VideoClip): boolean {
  return (spec.transitions ?? []).some(
    t => (t.kind === "whip_pan" || t.kind === "whip_pan_up") && (t.from_clip_id === clip.clip_id || t.to_clip_id === clip.clip_id),
  );
}

/** Single-source pure evaluator for all 13 centered clip transitions. */
export function evaluateTransitions(spec: VideoSpec, clip: VideoClip, frame: number): TransitionEval {
  const out: TransitionEval = {
    dx: 0,
    dy: 0,
    scaleMul: 1,
    opacityMul: 1,
    blurX: 0,
    blurY: 0,
    clipPath: "",
    filters: [],
  };
  const transitions = spec.transitions;
  if (!transitions?.length) return out;
  for (const t of transitions) {
    if (frame < t.start_frame || frame >= t.end_frame) continue;
    if (t.to_clip_id !== clip.clip_id && t.from_clip_id !== clip.clip_id) continue;
    const incoming = clip.clip_id === t.to_clip_id;
    const p = clampUnit((frame - t.start_frame) / (t.end_frame - t.start_frame));
    const fade = incoming ? p : 1 - p;
    const peak = 1 - Math.abs(2 * p - 1);
    const s = p * p * (3 - 2 * p);
    switch (t.kind) {
      case "crossfade":
        out.opacityMul *= fade;
        break;
      case "dip_to_black": {
        const level = incoming ? Math.max(0, 2 * p - 1) : Math.max(0, 1 - 2 * p);
        out.opacityMul *= level;
        out.filters.push("brightness(" + level.toFixed(3) + ")");
        break;
      }
      case "dip_to_white":
        out.opacityMul *= incoming ? (p >= 0.5 ? 1 : 0) : (p < 0.5 ? 1 : 0);
        out.filters.push("brightness(" + (1 + 4.5 * peak).toFixed(3) + ")");
        break;
      case "luma_fade":
        if (incoming) {
          out.opacityMul *= Math.pow(s, 0.8);
          out.filters.push("contrast(" + (1 + 1.35 * (1 - s)).toFixed(3) + ") brightness(" + (1 + 0.45 * (1 - s)).toFixed(3) + ")");
        } else {
          out.opacityMul *= Math.pow(1 - s, 1.35);
          out.filters.push("contrast(" + (1 + 1.15 * s).toFixed(3) + ") brightness(" + (1 - 0.35 * s).toFixed(3) + ")");
        }
        break;
      case "whip_pan":
        out.dx += (incoming ? 1 - s : -s) * spec.width;
        if (peak > 0.04) out.blurX = Math.max(out.blurX, 18 * peak);
        break;
      case "whip_pan_up":
        out.dy += (incoming ? 1 - s : -s) * spec.height;
        if (peak > 0.04) out.blurY = Math.max(out.blurY, 18 * peak);
        break;
      case "zoom_through":
        out.scaleMul *= incoming ? 0.8 + 0.2 * s : 1 + 0.25 * s;
        out.opacityMul *= fade;
        if (peak > 0.04) out.filters.push("blur(" + (4.2 * peak).toFixed(2) + "px)");
        break;
      case "zoom_pull":
        out.scaleMul *= incoming ? 1.28 - 0.28 * s : 1 - 0.22 * s;
        out.opacityMul *= fade;
        if (peak > 0.04) out.filters.push("blur(" + (3.6 * peak).toFixed(2) + "px)");
        break;
      case "film_flash":
        out.opacityMul *= incoming
          ? (p < 0.45 ? 0 : Math.min(1, (p - 0.45) / 0.15))
          : (p < 0.55 ? 1 : Math.max(0, 1 - (p - 0.55) / 0.15));
        out.filters.push(
          "brightness(" + (1 + 2.2 * peak).toFixed(3) +
          ") saturate(" + (1 + 0.9 * peak).toFixed(3) +
          ") sepia(" + (0.45 * peak).toFixed(3) + ")",
        );
        break;
      case "wipe_reveal":
        if (incoming) out.clipPath = "inset(0 " + (100 * (1 - p)) + "% 0 0)";
        break;
      case "split_open":
        if (incoming) {
          const m = (50 * (1 - s)).toFixed(3);
          out.clipPath = "inset(0 " + m + "% 0 " + m + "%)";
        }
        break;
      case "iris_focus":
        if (incoming && clip.object.kind !== "audio") {
          const r = Math.hypot(clip.object.layout.width, clip.object.layout.height) / 2 * p;
          out.clipPath = "circle(" + r + "px at center)";
        }
        break;
      case "glitch_slice": {
        const rand = glitchOffset(frame, incoming);
        out.dx += (rand - 0.5) * spec.width * 0.08 * peak;
        out.opacityMul *= incoming ? (p < 0.35 ? 0 : 1) : (p > 0.65 ? 0 : 1);
        if (incoming && peak > 0.05) {
          const topCut = Math.round(rand * 30 * peak);
          const bottomCut = Math.round((1 - rand) * 20 * peak);
          out.clipPath = "inset(" + topCut + "% 0 " + bottomCut + "% 0)";
        }
        out.filters.push("contrast(" + (1 + 0.45 * peak).toFixed(3) + ") saturate(" + (1 + 0.8 * peak).toFixed(3) + ")");
        break;
      }
    }
  }
  return out;
}
