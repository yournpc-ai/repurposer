import { resolveTextPresetToken, type TextStylePresetToken } from "./textPresets";

export interface CompositionStyleInput {
  accent_color?: string | null;
  accent_secondary?: string | null;
  canvas_bg?: string | null;
  surface_bg?: string | null;
  ink?: string | null;
  theme?: "dark" | "light" | null;
}

export interface ResolvedStyleTokens {
  theme: "dark" | "light";
  canvas_bg: string;
  surface_bg: string;
  ink: string;
  secondary_ink: string;
  line_color: string;
  accent: string;
  accent_secondary: string;
  accent_ink: string;
  accent_text: string;
  tone_cool: string;
  tone_warm: string;
  caption_style: TextStylePresetToken;
}

/**
 * Mirrors apps/api/app/editing/styles.py _THEME_BASES verbatim.
 */
const THEME_BASES: Record<"dark" | "light", {
  canvas_bg: string;
  surface_bg: string;
  ink: string;
  secondary_ink: string;
  line_color: string;
}> = {
  dark: {
    canvas_bg: "#0D0D0F",
    surface_bg: "#18181C",
    ink: "#F5F5F7",
    secondary_ink: "#A1A1AA",
    line_color: "#2E2E35",
  },
  light: {
    canvas_bg: "#FFFFFF",
    surface_bg: "#F4F4F5",
    ink: "#111113",
    secondary_ink: "#52525B",
    line_color: "#D4D4D8",
  },
};

function parseHex(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, "");
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function roundHalfUp(value: number): number {
  return Math.max(0, Math.min(255, Math.floor(value + 0.5)));
}

function toHex(r: number, g: number, b: number): string {
  const h = (n: number) => n.toString(16).toUpperCase().padStart(2, "0");
  return `#${h(r)}${h(g)}${h(b)}`;
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, value));
}

function srgbChannelToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgbChannel(linear: number): number {
  const c = clamp(linear, 0, 1);
  const srgb = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return roundHalfUp(srgb * 255);
}

export function hexToOklab(hex: string): [number, number, number] {
  const [rRaw, gRaw, bRaw] = parseHex(hex);
  const r = srgbChannelToLinear(rRaw);
  const g = srgbChannelToLinear(gRaw);
  const b = srgbChannelToLinear(bRaw);

  const lLin = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const mLin = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const sLin = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;

  const l_ = Math.cbrt(lLin);
  const m_ = Math.cbrt(mLin);
  const s_ = Math.cbrt(sLin);

  const L = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_;
  const a = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_;
  const b_ = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_;
  return [L, a, b_];
}

export function oklabToHex(L: number, a: number, b: number): string {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;

  const lLin = l_ * l_ * l_;
  const mLin = m_ * m_ * m_;
  const sLin = s_ * s_ * s_;

  const r = +4.0767416621 * lLin - 3.3077115913 * mLin + 0.2309699292 * sLin;
  const g = -1.2684380046 * lLin + 2.6097574011 * mLin - 0.3413193965 * sLin;
  const bLin = -0.0041960863 * lLin - 0.7034186147 * mLin + 1.7076147010 * sLin;

  return toHex(
    linearToSrgbChannel(r),
    linearToSrgbChannel(g),
    linearToSrgbChannel(bLin),
  );
}

export function hexToOklch(hex: string): [number, number, number] {
  const [L, a, b] = hexToOklab(hex);
  const C = Math.sqrt(a * a + b * b);
  const h = C < 1e-7 ? 0 : ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
  return [L, C, h];
}

export function oklchToHex(L: number, C: number, h: number): string {
  const hRad = (h * Math.PI) / 180;
  return oklabToHex(L, C * Math.cos(hRad), C * Math.sin(hRad));
}

export function mixOklab(hexA: string, hexB: string, t: number): string {
  const [L1, a1, b1] = hexToOklab(hexA);
  const [L2, a2, b2] = hexToOklab(hexB);
  return oklabToHex(
    L1 + (L2 - L1) * t,
    a1 + (a2 - a1) * t,
    b1 + (b2 - b1) * t,
  );
}

function lerpHue(baseH: number, targetH: number, weight: number): number {
  const delta = ((targetH - baseH + 540) % 360) - 180;
  return (baseH + delta * weight + 360) % 360;
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHex(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(hexA: string, hexB: string): number {
  const la = relativeLuminance(hexA);
  const lb = relativeLuminance(hexB);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

export function mixHex(hexA: string, hexB: string, t: number): string {
  const [r1, g1, b1] = parseHex(hexA);
  const [r2, g2, b2] = parseHex(hexB);
  return toHex(
    roundHalfUp(r1 + (r2 - r1) * t),
    roundHalfUp(g1 + (g2 - g1) * t),
    roundHalfUp(b1 + (b2 - b1) * t),
  );
}

export function pickContrastInk(
  bgHex: string,
  darkCandidate = "#111113",
  lightCandidate = "#FFFFFF",
): string {
  return contrastRatio(bgHex, darkCandidate) >= contrastRatio(bgHex, lightCandidate)
    ? darkCandidate
    : lightCandidate;
}

export function ensureContrastText(
  fgHex: string,
  canvasBg: string,
  surfaceBg: string,
  darkSurface: boolean,
  minRatio = 4.5,
  darkInk = "#111113",
): string {
  const base = fgHex.toUpperCase();
  if (contrastRatio(base, canvasBg) >= minRatio && contrastRatio(base, surfaceBg) >= minRatio) {
    return base;
  }
  const target = darkSurface ? "#FFFFFF" : darkInk;
  for (let step = 1; step <= 20; step += 1) {
    const candidate = mixHex(base, target, step / 20);
    if (
      contrastRatio(candidate, canvasBg) >= minRatio &&
      contrastRatio(candidate, surfaceBg) >= minRatio
    ) {
      return candidate;
    }
  }
  return target;
}

export function resolveStyleTokens(style: CompositionStyleInput): ResolvedStyleTokens {
  const canvas = (style.canvas_bg ?? THEME_BASES[style.theme ?? "dark"].canvas_bg).toUpperCase();
  const dark = pickContrastInk(canvas, "#000000") === "#FFFFFF";
  const canvasTheme = dark ? "dark" : "light";
  const theme = style.theme ?? canvasTheme;
  const base = THEME_BASES[canvasTheme];

  const [canvasL, canvasC, canvasH] = hexToOklch(canvas);
  let hasTint = false;
  let tintH = 0;
  if (canvasC >= 0.008) {
    tintH = canvasH;
    hasTint = true;
  } else if (style.accent_color) {
    const [, accentInC, accentInH] = hexToOklch(style.accent_color.toUpperCase());
    if (accentInC >= 0.008) {
      tintH = accentInH;
      hasTint = true;
    }
  }

  let surface: string;
  if (style.surface_bg) {
    surface = style.surface_bg.toUpperCase();
  } else if (style.canvas_bg) {
    const surfaceC = Math.min(0.018, Math.max(canvasC * 0.85, hasTint ? 0.006 : 0));
    const surfaceL = dark ? Math.min(0.96, canvasL + 0.045) : Math.max(0.06, canvasL - 0.035);
    let candidateSurface = oklchToHex(surfaceL, surfaceC, tintH);
    const extreme = dark ? "#FFFFFF" : "#000000";
    if (contrastRatio(extreme, candidateSurface) < 4.5) {
      const safeL = dark ? Math.max(0.06, canvasL - 0.045) : Math.min(0.96, canvasL + 0.035);
      candidateSurface = oklchToHex(safeL, surfaceC, tintH);
    }
    surface = candidateSurface;
  } else {
    surface = base.surface_bg;
  }

  const readable = (color: string) => ensureContrastText(color, canvas, surface, dark, 4.5, "#000000");

  let resolvedInk: string;
  if (style.ink) {
    resolvedInk = readable(style.ink);
  } else {
    const inkL = dark ? 0.955 : 0.175;
    const inkC = hasTint ? (dark ? 0.006 : 0.010) : 0;
    resolvedInk = readable(oklchToHex(inkL, inkC, tintH));
  }

  const secInkL = dark ? 0.72 : 0.44;
  const secInkC = hasTint ? (dark ? 0.012 : 0.014) : 0;
  const secondaryInk = readable(oklchToHex(secInkL, secInkC, tintH));

  const lineColor = mixOklab(canvas, resolvedInk, 0.18);

  const accent = (style.accent_color ?? base.secondary_ink).toUpperCase();
  let accentSecondary: string;
  if (style.accent_secondary) {
    accentSecondary = style.accent_secondary.toUpperCase();
  } else {
    const [accentL, accentC, accentH] = hexToOklch(accent);
    if (accentC >= 0.04) {
      const hSec = (accentH + 150) % 360;
      const cSec = Math.min(0.13, Math.max(0.07, accentC * 0.78));
      const lSec = dark ? clamp(accentL, 0.66, 0.78) : clamp(accentL, 0.42, 0.56);
      accentSecondary = oklchToHex(lSec, cSec, hSec);
    } else {
      accentSecondary = mixHex(accent, resolvedInk, 0.25);
    }
  }

  const coolH = hasTint ? lerpHue(220, tintH, 0.15) : 220;
  const warmH = hasTint ? lerpHue(72, tintH, 0.15) : 72;
  const toneCool = readable(oklchToHex(dark ? 0.70 : 0.46, dark ? 0.075 : 0.085, coolH));
  const toneWarm = readable(oklchToHex(dark ? 0.78 : 0.50, dark ? 0.095 : 0.105, warmH));

  const caption = resolveTextPresetToken("clean", canvasTheme);
  caption.color = readable(caption.color);
  return {
    theme,
    canvas_bg: canvas,
    surface_bg: surface,
    ink: resolvedInk,
    secondary_ink: secondaryInk,
    line_color: lineColor,
    accent,
    accent_secondary: accentSecondary,
    accent_ink: pickContrastInk(accent, "#000000"),
    accent_text: readable(accent),
    tone_cool: toneCool,
    tone_warm: toneWarm,
    caption_style: caption,
  };
}
