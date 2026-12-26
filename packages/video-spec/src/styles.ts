import { resolveTextPresetToken, type TextStylePresetToken } from "./textPresets";

export interface CompositionStyleInput {
  accent_color?: string | null;
  canvas_bg?: string | null;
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
  const ink = pickContrastInk(canvas, "#000000");
  const dark = ink === "#FFFFFF";
  const canvasTheme = dark ? "dark" : "light";
  const theme = style.theme ?? canvasTheme;
  const base = THEME_BASES[canvasTheme];
  const surface = style.canvas_bg ? mixHex(canvas, dark ? "#000000" : "#FFFFFF", 0.08) : base.surface_bg;
  const accent = (style.accent_color ?? base.secondary_ink).toUpperCase();
  const readable = (color: string) => ensureContrastText(color, canvas, surface, dark, 4.5, "#000000");
  const caption = resolveTextPresetToken("clean", canvasTheme);
  caption.color = readable(caption.color);
  return {
    theme,
    canvas_bg: canvas,
    surface_bg: surface,
    ink: readable(base.ink),
    secondary_ink: readable(base.secondary_ink),
    line_color: mixHex(canvas, ink, 0.20),
    accent,
    accent_secondary: mixHex(accent, ink, 0.25),
    accent_ink: pickContrastInk(accent, "#000000"),
    accent_text: readable(accent),
    caption_style: caption,
  };
}
