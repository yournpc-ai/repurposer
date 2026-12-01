import {
  TEXT_STYLE_PRESETS,
  cloneTextStylePresetToken,
  type TextShadowToken,
  type TextStrokeToken,
  type TextStylePresetToken,
} from "./textPresets";

export type StylePresetId =
  | "institutional_dark"
  | "swiss_paper"
  | "vox_editorial"
  | "kinetic_anime";

export type BackdropStyle =
  | "ambient_mesh"
  | "architectural_grid"
  | "editorial_paper"
  | "kinetic_diagonal"
  | "studio_spotlight"
  | "warm_obsidian"
  | "editorial_studio"
  | "clean";

export type CardTreatment =
  | "glass_soft"
  | "minimal_hairline"
  | "editorial_rule"
  | "brutal_offset";

export type HeadlineTreatment =
  | "clean"
  | "swiss_rule"
  | "highlight_tape"
  | "outlined_impact";

export type StyleTransitionKind =
  | "crossfade"
  | "whip_pan"
  | "wipe_reveal"
  | "zoom_through"
  | "iris_focus";

export interface CompositionStyleInput {
  preset_id: StylePresetId;
  accent_color?: string | null;
  canvas_bg?: string | null;
  backdrop_style?: BackdropStyle | null;
  theme?: "dark" | "light" | null;
}

export type CaptionStrokeToken = TextStrokeToken;
export type CaptionShadowToken = TextShadowToken;
export type CaptionStyleToken = TextStylePresetToken;

export interface ResolvedStyleTokens {
  preset_id: StylePresetId;
  theme: "dark" | "light";
  backdrop_style: BackdropStyle;
  canvas_bg: string;
  surface_bg: string;
  ink: string;
  secondary_ink: string;
  line_color: string;
  accent: string;
  accent_secondary: string;
  accent_ink: string;
  accent_text: string;
  card_treatment: CardTreatment;
  headline_treatment: HeadlineTreatment;
  heading_weight: 700 | 900;
  default_transition: StyleTransitionKind;
  caption_style: CaptionStyleToken;
}

/**
 * Mirrors apps/api/app/editing/styles.py STYLE_PRESETS verbatim.
 * Verified for exact zero-drift parity in Python core tests via Node subprocess.
 */
export const STYLE_PRESETS: Record<StylePresetId, ResolvedStyleTokens> = {
  institutional_dark: {
    preset_id: "institutional_dark",
    theme: "dark",
    backdrop_style: "ambient_mesh",
    canvas_bg: "#0C1015",
    surface_bg: "#182027",
    ink: "#F5F4EE",
    secondary_ink: "#AEBCC4",
    line_color: "#34434A",
    accent: "#7CCAB8",
    accent_secondary: "#C0AD91",
    accent_ink: "#101916",
    accent_text: "#A5DCD0",
    card_treatment: "glass_soft",
    headline_treatment: "clean",
    heading_weight: 700,
    default_transition: "crossfade",
    caption_style: cloneTextStylePresetToken(TEXT_STYLE_PRESETS.cinema_clean),
  },
  swiss_paper: {
    preset_id: "swiss_paper",
    theme: "light",
    backdrop_style: "architectural_grid",
    canvas_bg: "#F8F6F1",
    surface_bg: "#FFFEFA",
    ink: "#201F1D",
    secondary_ink: "#595750",
    line_color: "#D8D4CA",
    accent: "#C4452C",
    accent_secondary: "#6D7066",
    accent_ink: "#FFFFFF",
    accent_text: "#A33722",
    card_treatment: "minimal_hairline",
    headline_treatment: "swiss_rule",
    heading_weight: 700,
    default_transition: "wipe_reveal",
    caption_style: cloneTextStylePresetToken(TEXT_STYLE_PRESETS.editorial_callout),
  },
  vox_editorial: {
    preset_id: "vox_editorial",
    theme: "light",
    backdrop_style: "editorial_paper",
    canvas_bg: "#F7F0E6",
    surface_bg: "#FFF9F1",
    ink: "#281E20",
    secondary_ink: "#665459",
    line_color: "#CDB9AD",
    accent: "#F7D375",
    accent_secondary: "#903D51",
    accent_ink: "#181315",
    accent_text: "#773549",
    card_treatment: "editorial_rule",
    headline_treatment: "highlight_tape",
    heading_weight: 900,
    default_transition: "wipe_reveal",
    caption_style: cloneTextStylePresetToken(TEXT_STYLE_PRESETS.vox_label),
  },
  kinetic_anime: {
    preset_id: "kinetic_anime",
    theme: "dark",
    backdrop_style: "kinetic_diagonal",
    canvas_bg: "#111220",
    surface_bg: "#202132",
    ink: "#FAFAFF",
    secondary_ink: "#C2C4D8",
    line_color: "#434659",
    accent: "#C7F63D",
    accent_secondary: "#A190FF",
    accent_ink: "#171B12",
    accent_text: "#D8F887",
    card_treatment: "brutal_offset",
    headline_treatment: "outlined_impact",
    heading_weight: 900,
    default_transition: "whip_pan",
    caption_style: cloneTextStylePresetToken(TEXT_STYLE_PRESETS.bold_impact),
  },
};

const THEME_BASES: Record<"dark" | "light", {
  canvas_bg: string;
  surface_bg: string;
  ink: string;
  secondary_ink: string;
  line_color: string;
}> = {
  dark: {
    canvas_bg: "#0A0F16",
    surface_bg: "#141E28",
    ink: "#F4F7FA",
    secondary_ink: "#B8C7D4",
    line_color: "#2D3F4F",
  },
  light: {
    canvas_bg: "#F6F5F0",
    surface_bg: "#FFFFFF",
    ink: "#111820",
    secondary_ink: "#455360",
    line_color: "#CBD3DA",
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
  darkCandidate = "#111820",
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
): string {
  const base = fgHex.toUpperCase();
  if (contrastRatio(base, canvasBg) >= minRatio && contrastRatio(base, surfaceBg) >= minRatio) {
    return base;
  }
  const target = darkSurface ? "#FFFFFF" : "#111820";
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
  const preset = STYLE_PRESETS[style.preset_id];
  const tokens: ResolvedStyleTokens = {
    ...preset,
    caption_style: cloneTextStylePresetToken(preset.caption_style),
  };

  const themeChanged = style.theme != null && style.theme !== preset.theme;
  if (themeChanged && style.theme) {
    const base = THEME_BASES[style.theme];
    tokens.theme = style.theme;
    tokens.canvas_bg = base.canvas_bg;
    tokens.surface_bg = base.surface_bg;
    tokens.ink = base.ink;
    tokens.secondary_ink = base.secondary_ink;
    tokens.line_color = base.line_color;
    if (tokens.caption_style.background === null) {
      const preservedWeight = tokens.caption_style.weight;
      tokens.caption_style = cloneTextStylePresetToken(
        style.theme === "dark"
          ? TEXT_STYLE_PRESETS.cinema_clean
          : TEXT_STYLE_PRESETS.editorial_callout,
      );
      tokens.caption_style.weight = preservedWeight;
    }
  }

  let effectiveThemeChanged = themeChanged;
  if (style.canvas_bg != null) {
    const customBg = style.canvas_bg.toUpperCase();
    const customDark = relativeLuminance(customBg) < 0.35;
    const targetTheme: "dark" | "light" = customDark ? "dark" : "light";
    if (targetTheme !== tokens.theme) {
      const base = THEME_BASES[targetTheme];
      tokens.theme = targetTheme;
      tokens.ink = base.ink;
      tokens.secondary_ink = base.secondary_ink;
      if (tokens.caption_style.background === null) {
        const preservedWeight = tokens.caption_style.weight;
        tokens.caption_style = cloneTextStylePresetToken(
          targetTheme === "dark"
            ? TEXT_STYLE_PRESETS.cinema_clean
            : TEXT_STYLE_PRESETS.editorial_callout,
        );
        tokens.caption_style.weight = preservedWeight;
      }
      effectiveThemeChanged = true;
    }
    tokens.canvas_bg = customBg;
    if (customDark) {
      tokens.surface_bg = mixHex(customBg, "#FFFFFF", 0.06);
      tokens.line_color = mixHex(customBg, "#FFFFFF", 0.16);
    } else {
      tokens.surface_bg = relativeLuminance(customBg) < 0.96 ? "#FFFFFF" : "#F1F5F9";
      tokens.line_color = mixHex(customBg, "#111820", 0.16);
    }
  }

  if (style.backdrop_style != null) {
    tokens.backdrop_style = style.backdrop_style;
  }

  const isDark = tokens.theme === "dark";
  if (style.accent_color != null) {
    const accent = style.accent_color.toUpperCase();
    tokens.accent = accent;
    tokens.accent_ink = pickContrastInk(accent);
    tokens.accent_text = ensureContrastText(
      accent,
      tokens.canvas_bg,
      tokens.surface_bg,
      isDark,
      4.5,
    );
  } else if (effectiveThemeChanged || style.canvas_bg != null) {
    tokens.accent_text = ensureContrastText(
      tokens.accent,
      tokens.canvas_bg,
      tokens.surface_bg,
      isDark,
      4.5,
    );
  }

  return tokens;
}

export interface ComponentStyleOverrides {
  theme?: "dark" | "light" | null;
  accent_color?: string | null;
  backdrop_style?: BackdropStyle | null;
}

export interface ResolvedComponentStyle {
  theme: "dark" | "light";
  isDark: boolean;
  backdropStyle: BackdropStyle;
  canvasBg: string;
  surfaceBg: string;
  ink: string;
  secondaryInk: string;
  lineColor: string;
  accent: string;
  accentSecondary: string;
  accentInk: string;
  accentText: string;
  cardTreatment: CardTreatment;
  headingWeight: 700 | 900;
}

/**
 * Resolve Motion Kit tokens with the composition style and optional component overrides.
 */
export function resolveComponentStyle(
  specStyle: ResolvedStyleTokens | undefined,
  props: ComponentStyleOverrides,
): ResolvedComponentStyle {
  if (!specStyle) {
    const theme = props.theme ?? "dark";
    const isDark = theme === "dark";
    const accent = (props.accent_color ?? "#14B8A6").toUpperCase();
    const backdropStyle = props.backdrop_style ?? "ambient_mesh";
    const paper = backdropStyle === "editorial_paper";
    const canvasBg = isDark ? (paper ? "#161716" : "#0B1016") : (paper ? "#F5F2E9" : "#F4F6F8");
    const surfaceBg = isDark ? "#172129" : "#FFFFFF";
    return {
      theme,
      isDark,
      backdropStyle,
      canvasBg,
      surfaceBg,
      ink: isDark ? "#F6F8F9" : "#15232B",
      secondaryInk: isDark ? "#CCD7DD" : "#293A46",
      lineColor: isDark ? "#52606A" : "#B6C2C7",
      accent,
      accentSecondary: accent,
      accentInk: pickContrastInk(accent),
      accentText: ensureContrastText(accent, canvasBg, surfaceBg, isDark, 4.5),
      cardTreatment: "glass_soft",
      headingWeight: 700,
    };
  }

  const theme = props.theme ?? specStyle.theme;
  const themeOverridden = props.theme != null && props.theme !== specStyle.theme;
  const isDark = theme === "dark";
  const backdropStyle = props.backdrop_style ?? specStyle.backdrop_style;

  const baseSurface = themeOverridden
    ? THEME_BASES[theme]
    : {
        canvas_bg: specStyle.canvas_bg,
        surface_bg: specStyle.surface_bg,
        ink: specStyle.ink,
        secondary_ink: specStyle.secondary_ink,
        line_color: specStyle.line_color,
      };

  const accentOverridden = props.accent_color != null;
  const accent = (props.accent_color ?? specStyle.accent).toUpperCase();
  const accentInk = accentOverridden ? pickContrastInk(accent) : specStyle.accent_ink;
  const accentText =
    accentOverridden || themeOverridden
      ? ensureContrastText(accent, baseSurface.canvas_bg, baseSurface.surface_bg, isDark, 4.5)
      : specStyle.accent_text;

  return {
    theme,
    isDark,
    backdropStyle,
    canvasBg: baseSurface.canvas_bg,
    surfaceBg: baseSurface.surface_bg,
    ink: baseSurface.ink,
    secondaryInk: baseSurface.secondary_ink,
    lineColor: baseSurface.line_color,
    accent,
    accentSecondary: specStyle.accent_secondary,
    accentInk,
    accentText,
    cardTreatment: specStyle.card_treatment,
    headingWeight: specStyle.heading_weight,
  };
}
