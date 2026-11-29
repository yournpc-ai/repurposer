export type TextStylePresetId =
  | "cinema_clean"
  | "minimal_ink"
  | "minimal_ivory"
  | "cinema_glass"
  | "editorial_callout"
  | "karaoke_focus"
  | "vox_highlighter"
  | "vox_label"
  | "lower_third_tag"
  | "bold_impact";

export type TextBackgroundMode = "box" | "pill" | "line";
export type TextTransform = "none" | "uppercase";

export interface TextBorderToken {
  color: string;
  width: number;
}

export interface TextStrokeToken {
  color: string;
  width: number;
}

export interface TextShadowToken {
  color: string;
  offset: [number, number];
  blur: number;
}

export interface TextStylePresetToken {
  typeface?: "editorial-serif" | "terminal-mono";
  finish?: "chrome" | "outline" | "gradient_pill" | "split_ink" | "neon";
  color: string;
  weight: 400 | 500 | 600 | 700 | 800 | 900;
  background: string | null;
  background_mode: TextBackgroundMode;
  background_opacity: number;
  background_padding: [number, number];
  background_radius: number;
  border: TextBorderToken | null;
  stroke: TextStrokeToken | null;
  shadow: TextShadowToken | null;
  text_transform: TextTransform;
  secondary_line_scale: number;
  secondary_line_opacity: number;
}

/**
 * Mirrors apps/api/app/editing/text_presets.py TEXT_STYLE_PRESETS verbatim.
 * Verified for exact zero-drift parity in Python core tests via Node subprocess.
 */
export const TEXT_STYLE_PRESETS: Record<TextStylePresetId, TextStylePresetToken> = {
  cinema_clean: {
    color: "#FFFFFF",
    weight: 600,
    background: null,
    background_mode: "box",
    background_opacity: 1.0,
    background_padding: [0.0, 0.0],
    background_radius: 0.0,
    border: null,
    stroke: { color: "#0A0F16", width: 1.0 },
    shadow: { color: "#000000", offset: [0.0, 2.0], blur: 10.0 },
    text_transform: "none",
    secondary_line_scale: 0.76,
    secondary_line_opacity: 0.88,
  },
  minimal_ink: {
    color: "#161B22",
    weight: 600,
    background: null,
    background_mode: "box",
    background_opacity: 1.0,
    background_padding: [0.0, 0.0],
    background_radius: 0.0,
    border: null,
    stroke: null,
    shadow: null,
    text_transform: "none",
    secondary_line_scale: 0.76,
    secondary_line_opacity: 0.84,
  },
  minimal_ivory: {
    color: "#F5F7FA",
    weight: 600,
    background: null,
    background_mode: "box",
    background_opacity: 1.0,
    background_padding: [0.0, 0.0],
    background_radius: 0.0,
    border: null,
    stroke: null,
    shadow: { color: "#000000", offset: [0.0, 1.0], blur: 6.0 },
    text_transform: "none",
    secondary_line_scale: 0.76,
    secondary_line_opacity: 0.86,
  },
  cinema_glass: {
    color: "#F8FAFC",
    weight: 600,
    background: "#0B1016",
    background_mode: "pill",
    background_opacity: 0.74,
    background_padding: [26.0, 10.0],
    background_radius: 12.0,
    border: { color: "#334155", width: 1.0 },
    stroke: null,
    shadow: null,
    text_transform: "none",
    secondary_line_scale: 0.76,
    secondary_line_opacity: 0.86,
  },
  editorial_callout: {
    color: "#111820",
    weight: 600,
    background: "#FFFFFF",
    background_mode: "pill",
    background_opacity: 0.94,
    background_padding: [22.0, 9.0],
    background_radius: 10.0,
    border: { color: "#CBD3DA", width: 1.0 },
    stroke: null,
    shadow: null,
    text_transform: "none",
    secondary_line_scale: 0.8,
    secondary_line_opacity: 0.86,
  },
  karaoke_focus: {
    color: "#FFFFFF",
    weight: 800,
    background: null,
    background_mode: "box",
    background_opacity: 1.0,
    background_padding: [0.0, 0.0],
    background_radius: 0.0,
    border: null,
    stroke: { color: "#0A0F16", width: 1.5 },
    shadow: { color: "#000000", offset: [0.0, 2.0], blur: 8.0 },
    text_transform: "none",
    secondary_line_scale: 0.76,
    secondary_line_opacity: 0.86,
  },
  vox_highlighter: {
    color: "#141413",
    weight: 900,
    background: "#FACC15",
    background_mode: "line",
    background_opacity: 1.0,
    background_padding: [20.0, 8.0],
    background_radius: 4.0,
    border: { color: "#141413", width: 2.0 },
    stroke: null,
    shadow: null,
    text_transform: "none",
    secondary_line_scale: 1.0,
    secondary_line_opacity: 1.0,
  },
  vox_label: {
    color: "#FFFDF7",
    weight: 700,
    background: "#141413",
    background_mode: "line",
    background_opacity: 1.0,
    background_padding: [20.0, 8.0],
    background_radius: 4.0,
    border: null,
    stroke: null,
    shadow: null,
    text_transform: "none",
    secondary_line_scale: 1.0,
    secondary_line_opacity: 1.0,
  },
  lower_third_tag: {
    color: "#F8FAFC",
    weight: 700,
    background: "#0B1016",
    background_mode: "pill",
    background_opacity: 0.86,
    background_padding: [24.0, 10.0],
    background_radius: 8.0,
    border: { color: "#14B8A6", width: 2.0 },
    stroke: null,
    shadow: null,
    text_transform: "none",
    secondary_line_scale: 0.82,
    secondary_line_opacity: 0.84,
  },
  bold_impact: {
    finish: "split_ink",
    color: "#FFFFFF",
    weight: 900,
    background: null,
    background_mode: "box",
    background_opacity: 1.0,
    background_padding: [0.0, 0.0],
    background_radius: 0.0,
    border: null,
    stroke: null,
    shadow: { color: "#000000", offset: [0.0, 4.0], blur: 14.0 },
    text_transform: "none",
    secondary_line_scale: 0.85,
    secondary_line_opacity: 0.9,
  },
};

export const LEGACY_TEXT_PRESET_ALIASES: Record<string, TextStylePresetId> = {
  clean_broadcast: "cinema_clean",
  subtitle_netflix_clean: "cinema_clean",
  apple_minimal_light: "minimal_ink",
  apple_minimal_dark: "minimal_ivory",
  bilingual_cinema: "cinema_glass",
  minimal_light: "editorial_callout",
  frosted_badge: "editorial_callout",
  soft_gradient_pill: "editorial_callout",
  creator_pop: "karaoke_focus",
  neon_pulse: "karaoke_focus",
  kinetic_impact: "bold_impact",
  split_accent_hook: "bold_impact",
  brutal_stamp: "bold_impact",
  chrome_cinema: "bold_impact",
  editorial_serif: "minimal_ink",
  terminal_mono: "vox_label",
  outline_ghost: "cinema_clean",
  news_ticker_bar: "vox_label",
};

export function cloneTextStylePresetToken(token: TextStylePresetToken): TextStylePresetToken {
  return {
    ...token,
    background_padding: [token.background_padding[0], token.background_padding[1]],
    border: token.border ? { ...token.border } : null,
    stroke: token.stroke ? { ...token.stroke } : null,
    shadow: token.shadow
      ? {
          color: token.shadow.color,
          offset: [token.shadow.offset[0], token.shadow.offset[1]],
          blur: token.shadow.blur,
        }
      : null,
  };
}

export interface TextPresetStyleContext {
  theme?: "dark" | "light";
  accent?: string;
}

export function resolveTextPresetToken(
  presetId: string,
  styleTokens?: TextPresetStyleContext | null,
): TextStylePresetToken {
  const canonical = (
    presetId in TEXT_STYLE_PRESETS
      ? presetId
      : LEGACY_TEXT_PRESET_ALIASES[presetId]
  ) as TextStylePresetId | undefined;
  if (!canonical) {
    throw new Error(`unsupported text preset: ${presetId}`);
  }
  const token = cloneTextStylePresetToken(TEXT_STYLE_PRESETS[canonical]);
  if (canonical === "lower_third_tag" && token.border && styleTokens?.accent) {
    token.border.color = styleTokens.accent;
  }
  return token;
}
