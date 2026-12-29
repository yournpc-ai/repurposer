import type { SubtitleCue, SubtitleStyle, VideoSpec } from "@rookie/video-spec";
import { px } from "./scene-motion";

export type InlineSegment = {
  text: string;
  highlight: boolean;
};

export function parseInlineHighlight(line: string): InlineSegment[] {
  const out: InlineSegment[] = [];
  const re = /\*\*([^*]+)\*\*/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(line)) !== null) {
    if (match.index > cursor) {
      out.push({ text: line.slice(cursor, match.index), highlight: false });
    }
    if (match[1]) {
      out.push({ text: match[1], highlight: true });
    }
    cursor = match.index + match[0].length;
  }
  if (cursor < line.length) {
    out.push({ text: line.slice(cursor), highlight: false });
  }
  return out.length ? out : [{ text: line, highlight: false }];
}

export function stripInlineHighlight(text: string): string {
  return text.replace(/\*\*([^*]+)\*\*/g, "$1");
}

function hexWithOpacity(hex: string, opacity: number): string {
  const clamped = Math.max(0, Math.min(1, opacity));
  const value = hex.replace("#", "");
  if (value.length !== 6) return hex;
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${clamped})`;
}

export type SubtitleBox = {
  x: number;
  y: number;
  width: number;
  height: number;
};

const PORTRAIT_SUBTITLE_RATIOS: Record<
  NonNullable<VideoSpec["safe_zone_profile"]>,
  { bottom: number; side: number; top: number }
> = {
  auto: { bottom: 0.225, side: 0.14, top: 0.13 },
  clean: { bottom: 0.08, side: 0.08, top: 0.07 },
  tiktok: { bottom: 0.25, side: 0.15, top: 0.13 },
  instagram_reels: { bottom: 0.23, side: 0.14, top: 0.125 },
  youtube_shorts: { bottom: 0.22, side: 0.14, top: 0.12 },
  douyin: { bottom: 0.25, side: 0.16, top: 0.135 },
  xiaohongshu: { bottom: 0.18, side: 0.12, top: 0.115 },
  channels: { bottom: 0.22, side: 0.14, top: 0.12 },
};

/**
 * Compute symmetric safe-zone bounding box for the global subtitle layer.
 * Respects `safeZoneProfile` when set ('clean' reclaims full vertical canvas; platform profiles
 * clear each app's exact bottom feed UI & right action rail while staying horizontally centered).
 */
export function computeSubtitleBox(
  width: number,
  height: number,
  position: SubtitleStyle["position"],
  yOffsetPx = 0,
  safeZoneProfile?: VideoSpec["safe_zone_profile"],
): SubtitleBox {
  if (height > width) {
    const profile = PORTRAIT_SUBTITLE_RATIOS[safeZoneProfile ?? "auto"] ?? PORTRAIT_SUBTITLE_RATIOS.auto;
    if (position === "bottom") {
      const mx = Math.ceil(width * profile.side);
      const mb = Math.round(height * profile.bottom);
      const boxW = Math.max(120, width - 2 * mx);
      const boxH = Math.max(140, Math.round(height * 0.115));
      const y = Math.max(0, Math.min(height - boxH, height - mb - boxH + yOffsetPx));
      return { x: mx, y, width: boxW, height: boxH };
    }
    if (position === "top") {
      const mx = Math.round(width * 0.08);
      const mt = Math.round(height * profile.top);
      const boxW = Math.max(120, width - 2 * mx);
      const boxH = Math.max(130, Math.round(height * 0.12));
      const y = Math.max(0, Math.min(height - boxH, mt + yOffsetPx));
      return { x: mx, y, width: boxW, height: boxH };
    }
    const mx = Math.round(width * Math.min(0.13, profile.side));
    const boxW = Math.max(120, width - 2 * mx);
    const boxH = Math.max(130, Math.round(height * 0.12));
    const y = Math.max(0, Math.min(height - boxH, Math.round((height - boxH) / 2) + yOffsetPx));
    return { x: mx, y, width: boxW, height: boxH };
  }

  const mx = Math.round(width * 0.10);
  const boxW = Math.max(240, width - 2 * mx);
  const boxH = Math.max(110, Math.round(height * 0.14));
  if (position === "top") {
    const mt = Math.round(height * 0.08);
    const y = Math.max(0, Math.min(height - boxH, mt + yOffsetPx));
    return { x: mx, y, width: boxW, height: boxH };
  }
  if (position === "center") {
    const y = Math.max(0, Math.min(height - boxH, Math.round((height - boxH) / 2) + yOffsetPx));
    return { x: mx, y, width: boxW, height: boxH };
  }
  const mb = Math.round(height * 0.075);
  const y = Math.max(0, Math.min(height - boxH, height - mb - boxH + yOffsetPx));
  return { x: mx, y, width: boxW, height: boxH };
}

export function findActiveSubtitleCue(
  cues: readonly SubtitleCue[],
  timeS: number,
): SubtitleCue | null {
  let lo = 0;
  let hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const cue = cues[mid];
    if (timeS < cue.start_s) {
      hi = mid - 1;
    } else if (timeS >= cue.end_s) {
      lo = mid + 1;
    } else {
      return cue;
    }
  }
  return null;
}

function buildTextShadowCss(style: SubtitleStyle, extraGlow?: string): string {
  const parts: string[] = [];
  for (const sh of style.shadows ?? []) {
    parts.push(
      `${px(sh.offset[0])} ${px(sh.offset[1])} ${px(sh.blur)} ${hexWithOpacity(sh.color, sh.opacity)}`,
    );
  }
  if (extraGlow) parts.push(extraGlow);
  return parts.join(", ");
}

function buildStrokeCss(style: SubtitleStyle): { width: string; color: string } | null {
  const first = style.strokes?.[0];
  if (!first || first.width <= 0) return null;
  return {
    width: px(first.width),
    color: hexWithOpacity(first.color, first.opacity),
  };
}

function applyPlateStyle(plate: HTMLDivElement, style: SubtitleStyle, isMultiline: boolean): [number, number] {
  const compact = Boolean(style.background || style.border);
  let padX = style.background_padding[0];
  let padY = style.background_padding[1];
  // Guard against CSS shorthand [vertical, horizontal] inversion (e.g. [10, 26] instead of [26, 10]).
  if (compact && padY > padX && padY > 18) {
    [padX, padY] = [padY, padX];
  }
  const effectiveRadius = style.background_mode === "pill"
    ? (isMultiline
        ? Math.min(24, style.background_radius > 0 && style.background_radius < 100 ? style.background_radius : 16)
        : 999)
    : style.background_radius;

  let effPadX = compact && isMultiline ? Math.max(padX, 24) : padX;
  let effPadY = compact && isMultiline ? Math.max(padY, 12) : padY;
  if (compact) {
    const lineH = Math.round(style.font_size * (style.line_height || 1.22));
    // Clamp excessive vertical padding so subtitle plates never bloat vertically.
    effPadY = Math.min(effPadY, Math.max(16, Math.round(style.font_size * 0.44)));
    if (!isMultiline) {
      const halfHeight = Math.round((lineH + effPadY * 2) / 2);
      const isFullRadiusPill = style.background_mode === "pill" || effectiveRadius >= halfHeight * 0.9;
      if (isFullRadiusPill) {
        // Semicircular pill caps need horizontal padding >= cap radius so edge glyphs never clip into the curve.
        effPadX = Math.max(effPadX, Math.round(halfHeight * 0.95), Math.round(style.font_size * 0.85));
      } else if (effPadX <= 0) {
        effPadX = Math.round(style.font_size * 0.55);
      }
    }
  }
  const effectivePadding: [number, number] = [effPadX, effPadY];

  // Orthogonal frosted glass: any translucent backplate (box OR pill) with 0 < opacity < 1 receives crisp blur + hairline depth.
  const isFrosted = Boolean(style.background && style.background_opacity > 0 && style.background_opacity < 1);
  Object.assign(plate.style, {
    display: compact ? "inline-flex" : "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    width: compact ? "fit-content" : "100%",
    maxWidth: "100%",
    height: "auto",
    boxSizing: "border-box",
    padding: `${px(effectivePadding[1])} ${px(effectivePadding[0])}`,
    borderRadius: px(effectiveRadius),
    backgroundColor: style.background ? hexWithOpacity(style.background, style.background_opacity) : "",
    border: style.border
      ? `${px(style.border.width)} solid ${hexWithOpacity(style.border.color, isFrosted ? 0.18 : 1)}`
      : "",
    backdropFilter: isFrosted ? "blur(14px) saturate(1.25)" : "",
    webkitBackdropFilter: isFrosted ? "blur(14px) saturate(1.25)" : "",
    boxShadow: isFrosted
      ? "0 12px 30px rgba(0, 0, 0, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.10)"
      : "",
  });
  return effectivePadding;
}

function normalizeWordToken(s: string): string {
  return s.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

function renderLineWithKaraoke(
  lineEl: HTMLDivElement,
  segments: InlineSegment[],
  cue: SubtitleCue,
  timeS: number,
  style: SubtitleStyle,
  baseColor: string,
  stroke: { width: string; color: string } | null,
) {
  const words = cue.words ?? [];
  let wordCursor = 0;
  for (const seg of segments) {
    // Split into whitespace runs, individual CJK ideographs/kana/hangul, or non-CJK words so karaoke highlights both Latin and unspaced CJK text accurately.
    const tokens =
      seg.text.match(
        /\s+|[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]|[^\s\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+/g,
      ) ?? [seg.text];
    for (const tok of tokens) {
      if (/^\s+$/.test(tok)) {
        lineEl.append(tok);
        continue;
      }
      let activeKaraoke = false;
      if (style.karaoke && words.length > 0 && wordCursor < words.length) {
        const normTok = normalizeWordToken(tok);
        // Advance wordCursor monotonically within a small lookahead window.
        let matchedIdx = -1;
        for (let probe = wordCursor; probe < Math.min(words.length, wordCursor + 3); probe++) {
          const normW = normalizeWordToken(words[probe].text);
          if (normTok && normW && (normTok === normW || normTok.includes(normW) || normW.includes(normTok))) {
            matchedIdx = probe;
            break;
          }
        }
        const w = matchedIdx >= 0 ? words[matchedIdx] : words[wordCursor];
        wordCursor = (matchedIdx >= 0 ? matchedIdx : wordCursor) + 1;
        if (timeS >= w.start_s && timeS < w.end_s) {
          activeKaraoke = true;
        }
      }
      const lit = seg.highlight || activeKaraoke;
      const span = document.createElement("span");
      span.textContent = tok;
      span.dataset.subtitleHighlight = lit ? "1" : "0";
      span.style.color = lit ? style.highlight_color : baseColor;
      if (stroke) {
        (span.style as CSSStyleDeclaration & { webkitTextStroke?: string }).webkitTextStroke =
          `${stroke.width} ${stroke.color}`;
        (span.style as CSSStyleDeclaration & { paintOrder?: string }).paintOrder = "stroke fill";
      }
      lineEl.append(span);
    }
  }
}

export interface SubtitleLayerHandle {
  root: HTMLElement;
  draw(frame: number): void;
  dispose(): void;
}

export function subtitleLayer(
  spec: VideoSpec,
  parent: HTMLElement,
): SubtitleLayerHandle | null {
  const track = spec.subtitles;
  if (!track || track.render_mode === "program" || track.cues.length === 0) {
    return null;
  }
  const style = track.style;
  const fontFamily = spec.fonts
    .filter((f) => f.font_id === style.font.font_id && f.font_set_digest === style.font.digest)
    .map((f) => JSON.stringify(f.family))
    .join(",") || "Inter, 'Noto Sans SC', sans-serif";

  const box = computeSubtitleBox(spec.width, spec.height, style.position, style.y_offset_px, spec.safe_zone_profile);
  const root = document.createElement("div");
  root.dataset.rookieSubtitles = "builtin";
  root.dataset.subtitlePreset = style.preset;
  Object.assign(root.style, {
    position: "absolute",
    left: px(box.x),
    top: px(box.y),
    width: px(box.width),
    height: px(box.height),
    display: "flex",
    alignItems: style.position === "top" ? "flex-start" : style.position === "center" ? "center" : "flex-end",
    justifyContent: "center",
    pointerEvents: "none",
    zIndex: "9999",
    overflow: "visible",
    fontFamily,
    textAlign: "center",
    textTransform: style.text_transform,
    letterSpacing: `${style.letter_spacing}em`,
    lineHeight: String(style.line_height),
    textWrap: "balance",
  });
  (root.style as CSSStyleDeclaration & { webkitFontSmoothing?: string }).webkitFontSmoothing = "antialiased";

  const plate = document.createElement("div");
  plate.dataset.subtitlePlate = "";
  plate.style.display = "none";
  root.append(plate);
  parent.append(root);

  const stroke = buildStrokeCss(style);
  const baseShadow = buildTextShadowCss(style);
  let lastRenderKey = "";

  return {
    root,
    draw(frame: number) {
      const timeS = (frame * spec.fps.den) / spec.fps.num;
      const cue = findActiveSubtitleCue(track.cues, timeS);
      if (!cue) {
        if (lastRenderKey !== "__EMPTY__") {
          plate.style.display = "none";
          plate.replaceChildren();
          plate.removeAttribute("data-cue-id");
          lastRenderKey = "__EMPTY__";
        }
        return;
      }

      const activeWordKey = style.karaoke && cue.words?.length
        ? String(cue.words.findIndex((w) => timeS >= w.start_s && timeS < w.end_s))
        : "";
      const renderKey = `${cue.cue_id}|${activeWordKey}`;
      if (renderKey === lastRenderKey) return;
      lastRenderKey = renderKey;

      const rawLines = cue.text.replace(/\r\n?/g, "\n").split("\n").filter((l) => l.length > 0);
      const isMultiline = rawLines.length > 1;
      const effectivePadding = applyPlateStyle(plate, style, isMultiline);
      plate.dataset.cueId = cue.cue_id;
      plate.replaceChildren();

      const minSecondaryPx = Math.max(12, Math.round(Math.min(spec.width, spec.height) * 0.025));
      const lineEls: HTMLDivElement[] = [];
      rawLines.forEach((lineText, lineIdx) => {
        const lineEl = document.createElement("div");
        lineEl.dataset.subtitleLine = String(lineIdx);
        const isSecondary = lineIdx > 0;
        const lineSize = isSecondary
          ? Math.max(minSecondaryPx, Math.round(style.font_size * style.secondary_line_scale))
          : style.font_size;
        const baseColor = isSecondary
          ? hexWithOpacity(style.color, style.secondary_line_opacity)
          : style.color;

        Object.assign(lineEl.style, {
          fontSize: px(lineSize),
          fontWeight: String(style.weight),
          fontVariationSettings: `"wght" ${style.weight}`,
          color: baseColor,
          lineHeight: String(style.line_height),
          textShadow: baseShadow,
          marginTop: isSecondary ? px(Math.max(4, Math.round(style.font_size * 0.14))) : "0px",
          whiteSpace: "pre-wrap",
          wordBreak: "keep-all",
          overflowWrap: "break-word",
        });

        const segments = parseInlineHighlight(lineText);
        if (!isSecondary && style.karaoke && cue.words?.length) {
          renderLineWithKaraoke(lineEl, segments, cue, timeS, style, baseColor, stroke);
        } else {
          for (const seg of segments) {
            const span = document.createElement("span");
            span.textContent = seg.text;
            span.dataset.subtitleHighlight = seg.highlight ? "1" : "0";
            span.style.color = seg.highlight ? style.highlight_color : baseColor;
            if (seg.highlight) {
              const emphWeight = Math.min(700, Math.max(600, style.weight + 100));
              span.style.fontWeight = String(emphWeight);
              span.style.fontVariationSettings = `"wght" ${emphWeight}`;
            }
            if (stroke) {
              (span.style as CSSStyleDeclaration & { webkitTextStroke?: string }).webkitTextStroke =
                `${stroke.width} ${stroke.color}`;
              (span.style as CSSStyleDeclaration & { paintOrder?: string }).paintOrder = "stroke fill";
            }
            lineEl.append(span);
          }
        }
        plate.append(lineEl);
        lineEls.push(lineEl);
      });

      // Shrink-wrap compact plate after text-wrap: balance breaks lines; Chromium otherwise
      // keeps fit-content pinned at full maxWidth, leaving wide empty side bars.
      // Group inline client rects by visual row so multi-span lines (highlights/karaoke) measure full row width.
      const compact = Boolean(style.background || style.border);
      if (compact && typeof document.createRange === "function" && typeof plate.getBoundingClientRect === "function") {
        const plateRect = plate.getBoundingClientRect();
        let maxLineW = 0;
        for (const el of lineEls) {
          const range = document.createRange();
          range.selectNodeContents(el);
          const rects = typeof range.getClientRects === "function"
            ? Array.from(range.getClientRects())
            : [range.getBoundingClientRect()];
          const rows: Array<{ top: number; bottom: number; minLeft: number; maxRight: number }> = [];
          for (const r of rects) {
            if (r.width <= 0 || r.height <= 0) continue;
            const midY = r.top + r.height / 2;
            const match = rows.find((row) => midY >= row.top - 2 && midY <= row.bottom + 2);
            if (match) {
              match.top = Math.min(match.top, r.top);
              match.bottom = Math.max(match.bottom, r.bottom);
              match.minLeft = Math.min(match.minLeft, r.left);
              match.maxRight = Math.max(match.maxRight, r.right);
            } else {
              rows.push({ top: r.top, bottom: r.bottom, minLeft: r.left, maxRight: r.right });
            }
          }
          for (const row of rows) {
            const w = row.maxRight - row.minLeft;
            if (w > maxLineW) maxLineW = w;
          }
        }
        const borderW = style.border ? style.border.width : 0;
        const targetW = Math.min(box.width, Math.ceil(maxLineW + effectivePadding[0] * 2 + borderW * 2 + 2));
        if (maxLineW > 0 && plateRect.width > targetW + 8) {
          plate.style.width = px(targetW);
        }
      }
    },
    dispose() {
      root.remove();
    },
  };
}
