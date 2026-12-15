import presets from "../../../apps/api/app/editing/text_presets.json" with { type: "json" };
import { videoCaptionStyleSchema, type VideoStyle } from "./schema";

export type TextStylePresetId = keyof typeof presets.dark;
export type TextStylePresetToken = VideoStyle["caption_style"];
export type TextStrokeToken = TextStylePresetToken["strokes"][number];
export type TextShadowToken = TextStylePresetToken["shadows"][number];

export const STYLE_CAPTIONS = presets.captions as Record<VideoStyle["preset_id"], TextStylePresetId>;
export const TEXT_STYLE_PRESETS = Object.fromEntries(
  Object.entries(presets.dark).map(([id, token]) => [id, videoCaptionStyleSchema.parse(token)]),
) as Record<TextStylePresetId, TextStylePresetToken>;

export function resolveTextPresetToken(
  presetId: TextStylePresetId,
  theme: "dark" | "light" = "dark",
): TextStylePresetToken {
  if (!Object.hasOwn(TEXT_STYLE_PRESETS, presetId)) {
    throw new Error(`unsupported text preset: ${presetId}`);
  }
  const token = TEXT_STYLE_PRESETS[presetId];
  if (theme === "light" && presetId in presets.light) {
    return videoCaptionStyleSchema.parse({ ...token, ...presets.light[presetId as keyof typeof presets.light] });
  }
  return structuredClone(token);
}
