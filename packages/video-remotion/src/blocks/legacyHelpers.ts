import type { VideoClip, VideoMotionBlockObject, VideoSpec } from "@repurposer/video-spec";
import { easeOutExpo } from "../engine/math";

export function fontStack(fonts: VideoSpec["fonts"]): string {
  const pinned = Array.from(new Set(fonts.map((f) => JSON.stringify(f.family))));
  return [...pinned, '"Inter"', "-apple-system", "BlinkMacSystemFont", '"Segoe UI"', "sans-serif"].join(", ");
}

export function resolveResourceUrl(clip: VideoClip, obj: VideoMotionBlockObject, index = 0): string | null {
  const res = obj.resources[index];
  if (!res) return index === 0 ? (clip.source?.url ?? null) : null;
  if (index === 0 && clip.source && clip.source.digest === res.digest) {
    return clip.source.url;
  }
  return res.url;
}

/** Deterministically rolls the first numeric token inside a KPI string from 0 -> target. */
export function formatCountUp(raw: string, progress: number): string {
  const match = raw.match(/^(.*?)(\d[\d,]*(?:\.\d+)?)(.*)$/);
  if (!match) return raw;
  const [, prefix, numText, suffix] = match;
  const hasCommas = numText.includes(",");
  const dotIdx = numText.indexOf(".");
  const decimals = dotIdx >= 0 ? numText.length - dotIdx - 1 : 0;
  const target = parseFloat(numText.replace(/,/g, ""));
  if (!Number.isFinite(target)) return raw;
  const current = target * easeOutExpo(progress);
  const fixed = decimals > 0 ? current.toFixed(decimals) : String(Math.round(current));
  if (!hasCommas) return `${prefix}${fixed}${suffix}`;
  const [intPart, decPart] = fixed.split(".");
  const withCommas = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${prefix}${decPart !== undefined ? `${withCommas}.${decPart}` : withCommas}${suffix}`;
}
