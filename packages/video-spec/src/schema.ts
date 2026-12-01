import { z } from "zod";
import { SOURCE_TICKS_PER_SECOND, ticksToFrames } from "./timing";

/**
 * video-spec — renderer-neutral compiled CompositionVersion. Every time is
 * already an integer frame; source/font bytes carry independently verifiable
 * digests. No React, Remotion, DOM, callback or arbitrary CSS enters the wire.
 */

const fpsSchema = z
  .object({ num: z.number().int().positive(), den: z.number().int().positive() })
  .strict();

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);

const layoutBoxSchema = z
  .object({
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().positive(),
    height: z.number().finite().positive(),
  })
  .strict();

const transformSchema = z
  .object({
    x: z.number().finite(),
    y: z.number().finite(),
    scale: z.number().finite().positive(),
    rotation: z.number().finite(),
    origin: z.enum(["center", "top_left"]),
    flip_x: z.boolean().optional(),
    flip_y: z.boolean().optional(),
  })
  .strict();

export const blendModes = ["normal", "screen", "multiply", "overlay", "lighten"] as const;
export const maskShapes = ["rect", "circle", "ellipse", "pill", "linear_wipe", "polygon"] as const;
export const colorGradePresetIds = [
  "fuji_classic",
  "kodak_warm",
  "cinema_teal_orange",
  "soft_pastel",
  "editorial_mono",
  "moody_forest",
  "clean_studio",
  "golden_hour",
  "vintage_vhs",
  "cyber_neon",
] as const;

const cropBoxSchema = z
  .object({
    x: z.number().finite().min(0).max(1),
    y: z.number().finite().min(0).max(1),
    width: z.number().finite().positive().max(1),
    height: z.number().finite().positive().max(1),
  })
  .strict()
  .refine((c) => c.x + c.width <= 1.001 && c.y + c.height <= 1.001, {
    message: "crop box must stay inside [0, 1] source coordinates",
  });

const visualFrameSchema = z
  .object({
    corner_radius: z.number().finite().min(0).max(500).default(0),
    border_color: hexColor.optional(),
    border_width: z.number().finite().min(0).max(32).optional(),
    shadow: z.enum(["none", "soft", "elevated"]).optional(),
  })
  .strict();

export const colorGradeSchema = z
  .object({
    preset_id: z.enum(colorGradePresetIds).optional(),
    intensity: z.number().finite().min(0).max(1),
    exposure: z.number().finite().min(-1).max(1),
    contrast: z.number().finite().min(-1).max(1),
    saturation: z.number().finite().min(-1).max(1),
    temperature: z.number().finite().min(-1).max(1),
    tint: z.number().finite().min(-1).max(1),
    vignette: z.number().finite().min(0).max(1),
    grain: z.number().finite().min(0).max(1),
  })
  .strict();

export const visualMaskSchema = z
  .object({
    shape: z.enum(maskShapes),
    center: z.tuple([
      z.number().finite().min(-0.5).max(1.5),
      z.number().finite().min(-0.5).max(1.5),
    ]),
    size: z.tuple([
      z.number().finite().min(0).max(2),
      z.number().finite().min(0).max(2),
    ]),
    corner_radius: z.number().finite().min(0).max(500).optional(),
    angle_deg: z.number().finite().min(-360).max(360).optional(),
    progress: z.number().finite().min(0).max(1).optional(),
    feather_px: z.number().finite().min(0).max(200).optional(),
    invert: z.boolean().optional(),
    points: z
      .array(
        z.tuple([
          z.number().finite().min(-0.5).max(1.5),
          z.number().finite().min(-0.5).max(1.5),
        ]),
      )
      .min(3)
      .max(32)
      .optional(),
  })
  .strict()
  .superRefine((mask, ctx) => {
    if (mask.shape === "polygon" && (!mask.points || mask.points.length < 3)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "polygon mask requires at least 3 points" });
    }
    if (mask.shape !== "polygon" && mask.points !== undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "only polygon masks carry points" });
    }
  });

const visualCommonExtras = {
  mask: visualMaskSchema.optional(),
  blend_mode: z.enum(blendModes).optional(),
};

const mediaVisualExtras = {
  crop: cropBoxSchema.optional(),
  frame: visualFrameSchema.optional(),
  color_grade: colorGradeSchema.optional(),
  ...visualCommonExtras,
};

const fontRefSchema = z
  .object({ font_id: z.string().min(1), digest: z.string().length(64) })
  .strict();

const fontResourceSchema = z
  .object({
    font_id: z.string().min(1),
    font_set_digest: z.string().length(64),
    family: z.string().min(1),
    weight: z.union([z.literal(400), z.literal(700), z.literal(900)]),
    format: z.enum(["opentype", "truetype"]),
    url: z.string().min(1),
    digest: z.string().length(64),
    unicode_range: z.string().min(1).optional(),
  })
  .strict();

const textBorderSchema = z
  .object({
    color: hexColor,
    width: z.number().finite().min(0).max(16),
  })
  .strict();

const textStrokeSchema = z
  .object({
    color: hexColor,
    width: z.number().finite().min(0).max(64),
  })
  .strict();

const textShadowSchema = z
  .object({
    color: hexColor,
    offset: z.tuple([z.number().finite(), z.number().finite()]),
    blur: z.number().finite().min(0).max(100),
  })
  .strict();

export const textBackgroundModes = ["box", "pill", "line"] as const;
export const textTransforms = ["none", "uppercase"] as const;

const textStyleSchema = z
  .object({
    finish: z.enum(["chrome","outline","gradient_pill","split_ink","neon"]).optional(),
    font_size: z.number().int().positive().max(400),
    color: hexColor,
    background: hexColor.nullable(),
    background_mode: z.enum(textBackgroundModes).default("box"),
    background_opacity: z.number().finite().min(0).max(1).default(1),
    background_padding: z
      .tuple([z.number().finite().min(0).max(120), z.number().finite().min(0).max(120)])
      .default([0, 0]),
    background_radius: z.number().finite().min(0).max(999).default(0),
    border: textBorderSchema.nullable().default(null),
    weight: z.union([
      z.literal(400),
      z.literal(500),
      z.literal(600),
      z.literal(700),
      z.literal(800),
      z.literal(900),
    ]),
    align: z.enum(["left", "center", "right"]),
    line_height: z.number().finite().positive(),
    letter_spacing: z.number().finite().min(-0.2).max(0.5).default(0),
    text_transform: z.enum(textTransforms).default("none"),
    secondary_line_scale: z.number().finite().min(0.4).max(1).default(1),
    secondary_line_opacity: z.number().finite().min(0.2).max(1).default(1),
    stroke: textStrokeSchema.nullable().default(null),
    shadow: textShadowSchema.nullable().default(null),
    font: fontRefSchema,
  })
  .strict();

const textRangeSchema = z
  .object({
    start: z.number().int().nonnegative(),
    end: z.number().int().nonnegative(),
  })
  .strict()
  .superRefine((range, ctx) => {
    if (range.end < range.start) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "text range is reversed" });
    }
  });

const textPartSchema = z
  .object({
    part_id: z.string().min(1),
    kind: z.enum(["line", "word", "grapheme"]),
    text: z.string(),
    text_range: textRangeSchema,
    layout_range: textRangeSchema,
  })
  .strict();

const textObjectSchema = z
  .object({
    kind: z.literal("text"),
    object_id: z.string().min(1),
    text: z.string().min(1),
    layout: layoutBoxSchema,
    style: textStyleSchema,
    transform: transformSchema,
    opacity: z.number().min(0).max(1),
    segmentation_version: z.string().min(1),
    layout_version: z.string().min(1),
    parts: z.array(textPartSchema),
    ...visualCommonExtras,
  })
  .strict();

const imageObjectSchema = z
  .object({
    kind: z.literal("image"),
    object_id: z.string().min(1),
    layout: layoutBoxSchema,
    fit: z.enum(["cover", "contain"]),
    transform: transformSchema,
    opacity: z.number().min(0).max(1),
    ...mediaVisualExtras,
  })
  .strict();

const webObjectSchema = z
  .object({
    kind: z.literal("web"),
    object_id: z.string().min(1),
    view_id: z.string().min(1),
    layout: layoutBoxSchema,
    fit: z.enum(["cover", "contain"]),
    transform: transformSchema,
    opacity: z.number().min(0).max(1),
    ...visualCommonExtras,
  })
  .strict();

const videoObjectSchema = z
  .object({
    kind: z.literal("video"),
    object_id: z.string().min(1),
    layout: layoutBoxSchema,
    fit: z.enum(["cover", "contain"]),
    transform: transformSchema,
    opacity: z.number().min(0).max(1),
    gain_db: z.number().finite().min(-60).max(12),
    muted: z.boolean(),
    ...mediaVisualExtras,
  })
  .strict();

const shapeObjectSchema = z
  .object({
    kind: z.literal("shape"),
    object_id: z.string().min(1),
    shape: z.enum(["rect", "ellipse", "path"]),
    layout: layoutBoxSchema,
    fill: hexColor.nullable(),
    stroke: hexColor.nullable(),
    stroke_width: z.number().finite().min(0).max(200),
    corner_radius: z.number().finite().min(0).max(1000),
    path: z.string().min(1).max(4096).nullable(),
    transform: transformSchema,
    opacity: z.number().min(0).max(1),
    ...visualCommonExtras,
  })
  .strict();

const motionBlockResourceSchema = z
  .object({
    path: z.string().min(1).max(120),
    storage_key: z.string().min(1).optional(),
    url: z.string().min(1),
    digest: z.string().length(64),
    content_type: z.enum(["image/png", "image/jpeg", "image/webp", "video/mp4", "video/webm"]),
    source_start_frame: z.number().int().nonnegative().optional(),
    source_end_frame: z.number().int().positive().optional(),
    muted: z.boolean().optional(),
    gain_db: z.number().finite().min(-60).max(12).optional(),
    playback_rate: z.number().finite().min(0.25).max(4).optional(),
  })
  .strict();

export const backdropStyles = [
  "ambient_mesh",
  "architectural_grid",
  "editorial_paper",
  "kinetic_diagonal",
  "studio_spotlight",
  "warm_obsidian",
  "editorial_studio",
  "clean",
] as const;

const studioProps = {
  theme: z.enum(["light","dark"]).nullish(), backdrop_style: z.enum(backdropStyles).nullish(),
  accent_color: hexColor.nullish(), show_backdrop: z.boolean().optional(),
};
const shortLabel = z.string().trim().min(1).max(32);
const heading = z.string().trim().min(1).max(80).nullish();
const terminalProps = z.object({
  ...studioProps, mode:z.enum(["typing_cli","diff_highlight","command_palette"]).optional(),
  title:heading, lines:z.array(z.string().trim().min(1).max(120)).min(1).max(8),
  prompt_prefix:shortLabel.optional(), highlight_line:z.number().int().positive().nullish(),
}).strict().refine(p=>p.highlight_line==null || p.highlight_line <= p.lines.length, "highlight_line exceeds line count");
const logoProps = z.object({
  ...studioProps, mode:z.enum(["marquee_strip","grid_stagger","spotlight_lockup"]).optional(),
  eyebrow:shortLabel.nullish(), headline:heading,
  items:z.array(z.object({text:shortLabel, resource_index:z.number().int().min(0).max(15).nullish()}).strict()).min(1).max(12),
}).strict();

const screenStyleProps = {
  theme: studioProps.theme,
  backdrop_style: studioProps.backdrop_style,
  show_backdrop: studioProps.show_backdrop,
};
const headline = z.string().trim().min(1).max(80);
const detail = z.string().trim().min(1).max(120);
const targetCoordinate = z.number().min(0.1).max(0.9);
/** Split a headline line into reveal tokens (Latin words or CJK chunks). */
export function tokenizeLine(line: string): string[] {
  if (/\s/.test(line)) {
    return line.split(/(\s+)/).filter((part) => part.length > 0 && !/^\s+$/.test(part));
  }
  const chars = Array.from(line);
  if (chars.length <= 8) return chars;
  const chunks: string[] = [];
  for (let i = 0; i < chars.length; i += 2) {
    chunks.push(chars.slice(i, i + 2).join(""));
  }
  return chunks;
}

const cueSecond = z.number().finite().nonnegative();
const interactiveProps = {
  zoom_follows_click: z.object({
    ...screenStyleProps, headline: headline.nullish(), callout_label: shortLabel.nullish(),
    target_x: targetCoordinate, target_y: targetCoordinate,
    zoom_scale: z.number().min(1.3).max(2.6).optional(),
    click_at_s: cueSecond.optional(),
    click_at_ratio: z.number().min(0.25).max(0.65).optional(),
  }).strict(),
  browser_url_load: z.object({
    ...screenStyleProps, type_at_s: cueSecond.optional(), load_at_s: cueSecond.optional(),
    url_text: detail, headline: headline.nullish(), badge: shortLabel.nullish(),
  }).strict(),
};
const wordReveals = z.array(cueSecond).refine(times => times.every((t, i) => !i || t >= times[i - 1]));
const callout = z.object({
  x: z.number().min(0).max(1), y: z.number().min(0).max(1),
  width: z.number().positive().max(1), height: z.number().positive().max(1), label: z.string().nullish(),
}).strict();
const calloutStep = callout.extend({
  label: z.string().min(1).max(64), start_s: cueSecond, end_s: cueSecond,
  zoom_scale: z.number().finite().min(1).max(2.2).optional(),
}).refine(s => s.end_s > s.start_s && s.x + s.width <= 1.001 && s.y + s.height <= 1.001);
const showcaseProps = z.object({
  ...studioProps, url_bar: z.string().nullish(), badge: z.string().nullish(), chrome_mode: z.string().optional(),
  camera_motion: z.string().optional(), camera_preset: z.string().optional(), entrance_duration_s: z.number().optional(),
  zoom_scale: z.number().min(1).max(1.35).optional(), focus_x: targetCoordinate.optional(), focus_y: targetCoordinate.optional(),
  scroll_from_y: z.number().optional(), scroll_to_y: z.number().optional(), callout: callout.nullish(),
  cursor: z.object({ x: z.number(), y: z.number(), click_at_s: cueSecond,
    start_x: z.number().nullish(), start_y: z.number().nullish() }).strict().nullish(),
  callout_steps: z.array(calloutStep).max(4).refine(steps => steps.every((s, i) => !i || s.start_s >= steps[i-1].end_s)).optional(),
}).strict();
const statementProps = z.object({
  ...studioProps, headline: z.string().optional(), eyebrow: z.string().nullish(), subheadline: z.string().nullish(),
  highlight_phrase: z.string().nullish(), highlight_at_s: cueSecond.optional(), layout_variant: z.string().optional(),
  entrance_duration_s: z.number().optional(), exit_duration_s: z.number().optional(), word_reveals_s: wordReveals.optional(),
}).strict().refine(p => !p.word_reveals_s || p.word_reveals_s.length ===
  (p.headline ?? "").split("\n").flatMap(line => tokenizeLine(line.trim())).length);
const kineticProps = z.object({
  ...studioProps, mode: z.string().optional(), headline: z.string().nullish(), highlight_phrase: z.string().nullish(),
  prefix: z.string().nullish(), words: z.array(z.string()).max(6).optional(), word_reveals_s: wordReveals.optional(),
  left_text: z.string().nullish(), right_text: z.string().nullish(), badge_text: z.string().nullish(),
  badge_icon: z.string().nullish(), rows: z.number().optional(), scale_emphasis: z.string().optional(),
  entrance_duration_s: z.number().optional(), items: z.array(z.object({text: z.string(), icon: z.string().nullish()}).strict()).optional(),
}).strict().refine(p => !p.word_reveals_s || p.word_reveals_s.length === (p.words?.length ?? 0));

export type InteractiveBlockProps = {
  [K in keyof typeof interactiveProps]: z.infer<(typeof interactiveProps)[K]>;
};

export const motionBlockIds = [
  "product_showcase",
  "statement_hook",
  "metric_grid",
  "closing_cta",
  "chat_demo",
  "code_terminal", "logo_wall",
  "zoom_follows_click", "browser_url_load",
  "device_mockup",
  "flow_diagram",
  "split_compare",
  "step_timeline",
  "bento_features",
  "data_chart",
  "quote_proof",
  "kinetic_beat",
  "ui_montage",
  "editorial_grid_frame",
] as const;

const editorialGridProps = z
  .object({
    ...studioProps,
    headline: z.string().trim().min(1).max(64),
    subline: z.string().trim().min(1).max(120).nullish(),
    annotations: z.array(z.string().trim().min(1).max(64)).max(6).optional(),
    mode: z.enum(["swiss_grid", "frosted_viewport", "split_editorial"]).optional(),
    grid_beats_s: z
      .array(cueSecond)
      .max(12)
      .refine((b) => b.every((t, i) => !i || t > b[i - 1]))
      .optional(),
    blur_backdrop: z.boolean().optional(),
    frosted_bar: z.boolean().optional(),
  })
  .strict();

const motionBlockObjectSchema = z
  .object({
    kind: z.literal("motion_block"),
    object_id: z.string().min(1),
    block_id: z.enum(motionBlockIds),
    block_version: z.literal(1),
    props: z.record(z.string(), z.unknown()),
    resources: z.array(motionBlockResourceSchema).max(16),
    layout: layoutBoxSchema,
    fit: z.enum(["cover", "contain"]),
    transform: transformSchema,
    opacity: z.number().min(0).max(1),
    ...visualCommonExtras,
  })
  .strict();

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
const jsonValue: z.ZodType<JsonValue> = z.lazy(() => z.union([
  z.string(), z.number().finite(), z.boolean(), z.null(), z.array(jsonValue), z.record(jsonValue),
]));
const customComponentObjectSchema = motionBlockObjectSchema.omit({ block_id: true, block_version: true }).extend({
  kind: z.literal("custom_component"),
  program_digest: z.string().regex(/^[0-9a-f]{64}$/),
  props: z.record(jsonValue),
  resources: z.array(motionBlockResourceSchema).max(64),
  background: z.union([z.literal("transparent"), hexColor]),
});

const audioObjectSchema = z
  .object({
    kind: z.literal("audio"),
    object_id: z.string().min(1),
    gain_db: z.number().finite().min(-60).max(12),
  })
  .strict();

const objectSchema = z.discriminatedUnion("kind", [
  textObjectSchema,
  imageObjectSchema,
  webObjectSchema,
  videoObjectSchema,
  shapeObjectSchema,
  motionBlockObjectSchema,
  customComponentObjectSchema,
  audioObjectSchema,
]);

const easingSchema = z
  .object({
    kind: z.enum(["linear", "hold", "cubic_bezier"]),
    params: z.tuple([
      z.number().finite(),
      z.number().finite(),
      z.number().finite(),
      z.number().finite(),
    ]).optional(),
  })
  .strict()
  .superRefine((easing, ctx) => {
    if (easing.kind === "cubic_bezier" && !easing.params) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "cubic_bezier requires params" });
    }
    if (easing.kind !== "cubic_bezier" && easing.params) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${easing.kind} takes no params` });
    }
    if (easing.params && (easing.params[0] < 0 || easing.params[0] > 1 || easing.params[2] < 0 || easing.params[2] > 1)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "bezier x controls must stay in [0, 1]" });
    }
  });

const keyframeSchema = z
  .object({
    at: z.number().int().nonnegative(),
    value: z.union([
      z.number().finite(),
      z.tuple([z.number().finite(), z.number().finite()]),
      hexColor,
    ]),
    easing: easingSchema,
  })
  .strict();

const holdOnlyTextProperties = new Set([
  "text.color",
  "text.stroke_color",
  "text.weight",
  "text.stroke_width",
]);
const stringTextProperties = new Set(["text.color", "text.stroke_color"]);

const vec2Properties = new Set(["transform.position", "mask.center", "mask.size"]);

const animationSchema = z
  .object({
    animation_id: z.string().min(1),
    target_object_id: z.string().min(1),
    target_text_part_id: z.string().min(1).nullable(),
    property: z.enum([
      "opacity",
      "transform.position",
      "transform.scale",
      "transform.rotation",
      "filter.blur",
      "filter.motion_blur",
      "filter.bloom",
      "color_grade.intensity",
      "color_grade.saturation",
      "mask.center",
      "mask.size",
      "mask.progress",
      "mask.feather",
      "text.letter_spacing",
      "text.color",
      "text.stroke_color",
      "text.weight",
      "text.stroke_width",
      "path.reveal",
      "audio.gain",
    ]),
    keyframes: z.array(keyframeSchema).min(1),
  })
  .strict()
  .superRefine((animation, ctx) => {
    const holdOnly = holdOnlyTextProperties.has(animation.property);
    const expectsString = stringTextProperties.has(animation.property);
    const expectsVec2 = vec2Properties.has(animation.property);
    animation.keyframes.forEach((keyframe, index) => {
      const validShape = expectsString
        ? typeof keyframe.value === "string"
        : expectsVec2
          ? Array.isArray(keyframe.value)
          : typeof keyframe.value === "number";
      if (!validShape) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: expectsString
            ? `${animation.property} requires color string values`
            : expectsVec2
              ? `${animation.property} requires [x, y] tuple values`
              : `${animation.property} requires scalar numeric values`,
          path: ["keyframes", index, "value"],
        });
      }
      if (animation.property === "filter.motion_blur" &&
          (typeof keyframe.value !== "number" || keyframe.value < 0 || keyframe.value > 100)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "filter.motion_blur must stay in [0, 100]", path: ["keyframes", index, "value"] });
      }
      if (animation.property === "filter.bloom" &&
          (typeof keyframe.value !== "number" || keyframe.value < 0 || keyframe.value > 2)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "filter.bloom must stay in [0, 2]", path: ["keyframes", index, "value"] });
      }
      if (animation.property === "color_grade.intensity" &&
          (typeof keyframe.value !== "number" || keyframe.value < 0 || keyframe.value > 1)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "color_grade.intensity must stay in [0, 1]", path: ["keyframes", index, "value"] });
      }
      if (animation.property === "color_grade.saturation" &&
          (typeof keyframe.value !== "number" || keyframe.value < -1 || keyframe.value > 1)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "color_grade.saturation must stay in [-1, 1]", path: ["keyframes", index, "value"] });
      }
      if (animation.property === "mask.progress" &&
          (typeof keyframe.value !== "number" || keyframe.value < 0 || keyframe.value > 1)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "mask.progress must stay in [0, 1]", path: ["keyframes", index, "value"] });
      }
      if (animation.property === "mask.feather" &&
          (typeof keyframe.value !== "number" || keyframe.value < 0 || keyframe.value > 200)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "mask.feather must stay in [0, 200]", path: ["keyframes", index, "value"] });
      }
      if (animation.property === "mask.center" &&
          (!Array.isArray(keyframe.value) || keyframe.value[0] < -0.5 || keyframe.value[0] > 1.5 || keyframe.value[1] < -0.5 || keyframe.value[1] > 1.5)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "mask.center must stay in [-0.5, 1.5]", path: ["keyframes", index, "value"] });
      }
      if (animation.property === "mask.size" &&
          (!Array.isArray(keyframe.value) || keyframe.value[0] < 0 || keyframe.value[0] > 2 || keyframe.value[1] < 0 || keyframe.value[1] > 2)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "mask.size must stay in [0, 2]", path: ["keyframes", index, "value"] });
      }
      if (animation.property === "path.reveal" &&
          (typeof keyframe.value !== "number" || keyframe.value < 0 || keyframe.value > 1)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "path.reveal must stay in [0, 1]",
          path: ["keyframes", index, "value"],
        });
      }
      if (animation.property === "text.weight" &&
          (typeof keyframe.value !== "number" || ![400, 500, 600, 700, 800, 900].includes(keyframe.value))) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "text.weight has an unsupported font weight",
          path: ["keyframes", index, "value"],
        });
      }
      if (animation.property === "text.stroke_width" &&
          (typeof keyframe.value !== "number" || keyframe.value < 0 || keyframe.value > 64)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "text.stroke_width must stay in [0, 64]",
          path: ["keyframes", index, "value"],
        });
      }
      if (holdOnly && index < animation.keyframes.length - 1 && keyframe.easing.kind !== "hold") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${animation.property} supports hold segments only`,
          path: ["keyframes", index, "easing", "kind"],
        });
      }
    });
  });

const clipSourceSchema = z
  .object({
    url: z.string().min(1),
    digest: z.string().length(64),
    start_frame: z.number().int().nonnegative().optional(),
    end_frame: z.number().int().positive().optional(),
  })
  .strict();

const bezierCoordinate = z.number().finite().min(0).max(1);
export const sourceTimeCurveSchema = z.array(z.object({
  out_frame: z.number().int().safe().nonnegative(),
  source_ticks: z.number().int().safe().nonnegative(),
  easing: z.union([
    z.enum(["linear", "ease_in", "ease_out", "ease_in_out"]),
    z.tuple([bezierCoordinate, bezierCoordinate, bezierCoordinate, bezierCoordinate]),
  ]).optional(),
}).strict()).min(2).superRefine((points, ctx) => {
  if (points[0]?.out_frame !== 0) {
    ctx.addIssue({ code: "custom", path: [0, "out_frame"], message: "a source curve must begin at local frame zero" });
  }
  for (let i = 1; i < points.length; i++) {
    if (points[i].out_frame <= points[i - 1].out_frame || points[i].source_ticks < points[i - 1].source_ticks) {
      ctx.addIssue({ code: "custom", path: [i], message: "frames must strictly increase and source ticks must never decrease" });
    }
  }
});

export type SourceTimeCurve = z.infer<typeof sourceTimeCurveSchema>;

// Clip-local geometry uses pixels and absolute project time for word anchors.
const finite = z.number().finite();
const vec2 = z.tuple([finite, finite]);
const unit = finite.min(0).max(1);
const svgPath = z.string().min(1).max(16384);
const primitiveMask = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("iris_circle"), center: z.tuple([unit, unit]) }).strict(),
  z.object({ kind: z.literal("diagonal_wipe"), angle_deg: finite }).strict(),
  z.object({ kind: z.literal("stepped_blinds"), bands: finite.int().min(1).max(256), stagger: unit.lt(1) }).strict(),
  z.object({ kind: z.literal("inset_pill"), radius_px: finite.nonnegative() }).strict(),
  z.object({ kind: z.literal("svg_path_mask"), from_path: svgPath, to_path: svgPath }).strict(),
]);
const primitiveBlur = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("directional"), samples: finite.int().min(1).max(64), velocity_px: vec2,
    shutter_angle_deg: finite.min(0).max(360) }).strict(),
  z.object({ kind: z.literal("radial"), samples: finite.int().min(1).max(64), center_px: vec2, strength: finite.min(0).max(1) }).strict(),
]);
const primitives = z.object({
  mask: primitiveMask.optional(),
  mirror_tile: z.object({ translation_px: vec2, rotation_deg: finite, scale: z.tuple([finite.min(0.1), finite.min(0.1)]),
    expansion: finite.min(1).max(4) }).strict().optional(),
  motion_blur: primitiveBlur.optional(),
  typography: z.object({
    position_px: z.tuple([vec2, vec2]), wght: z.tuple([finite.min(1).max(1000), finite.min(1).max(1000)]),
    letter_spacing_px: vec2, line_height: z.tuple([finite.positive(), finite.positive()]),
    reveal: z.tuple([unit, unit]), stroke_length_px: finite.nonnegative(),
    word_windows: z.array(z.object({ start_s: finite.nonnegative(), end_s: finite.positive() }).strict().refine(w => w.end_s > w.start_s)),
  }).strict().optional(),
  particles: z.object({ kind: z.literal("particle_transition"), from_path: svgPath, to_path: svgPath,
    count: finite.int().min(1).max(65536), seed: finite.int().min(0).max(4294967295), turns: finite,
    spread: finite.nonnegative(), depth: finite.nonnegative(), radius: finite.positive(), focus_z: finite,
    aperture: finite.nonnegative(), color: hexColor.optional() }).strict().optional(),
}).strict();

const sceneProgramInput = z.object({
  scene_id: z.string().min(1), module: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
  sha256: z.string().regex(/^[a-f0-9]{64}$/).optional(), params: z.record(jsonValue),
}).strict();

const clipSchema = z
  .object({
    clip_id: z.string().min(1),
    start_frame: z.number().int(),
    end_frame: z.number().int().positive(),
    scene_id: z.string().min(1).nullable(),
    source: clipSourceSchema.nullable(),
    object: objectSchema,
    primitives: primitives.optional(),
    animations: z.array(animationSchema),
    source_time_curve: sourceTimeCurveSchema.optional(),
    playback_rate: z.number().finite().min(0.25).max(4).optional(),
    preserve_pitch: z.boolean().optional(),
    audio_override: z
      .object({
        url: z.string().min(1),
        digest: z.string().regex(/^[0-9a-f]{64}$/).optional(),
        start_frame: z.number().int().nonnegative().optional(),
        end_frame: z.number().int().positive().optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((clip, ctx) => {
    if (clip.primitives) {
      const { typography, particles, mirror_tile, motion_blur } = clip.primitives;
      const kind = clip.object.kind;
      if (["audio", "custom_component", "motion_block"].includes(kind) ||
          typography && kind !== "text" || particles && kind !== "shape" ||
          (mirror_tile || motion_blur) && !["image", "video", "web"].includes(kind))
        ctx.addIssue({ code: "custom", path: ["primitives"], message: "Visual primitives must match the target object kind" });
    }
    if (clip.source_time_curve) {
      if (clip.playback_rate !== undefined || !["audio", "video"].includes(clip.object.kind)) {
        ctx.addIssue({ code: "custom", path: ["source_time_curve"], message: "curves require a time-based clip and exclude playback_rate" });
      }
      if (clip.source_time_curve.at(-1)?.out_frame !== clip.end_frame - clip.start_frame) {
        ctx.addIssue({ code: "custom", path: ["source_time_curve"], message: "a source curve must end at the clip's exclusive duration" });
      }
    }
    if (clip.start_frame < 0 && clip.object.kind !== "custom_component") {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "only a projected component may begin before the window" });
    }
    if (clip.end_frame <= clip.start_frame) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "end_frame must exceed start_frame" });
    }
    if (clip.object.kind === "motion_block") {
      const block = clip.object;
      const timedProps = block.block_id === "product_showcase" ? showcaseProps
        : block.block_id === "statement_hook" ? statementProps : block.block_id === "kinetic_beat" ? kineticProps : null;
      if (timedProps) {
        const parsed = timedProps.safeParse(block.props);
        if (!parsed.success) for (const issue of parsed.error.issues) {
          ctx.addIssue({ ...issue, path: ["object", "props", ...issue.path] });
        }
      }
      if (block.block_id in interactiveProps) {
        const schema = interactiveProps[block.block_id as keyof typeof interactiveProps];
        const parsed = schema.safeParse(block.props);
        if (!parsed.success) {
          for (const issue of parsed.error.issues) {
            ctx.addIssue({ ...issue, path: ["object", "props", ...issue.path] });
          }
        }
        if (!block.resources.length) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${block.block_id} requires a pinned image` });
        }
      }
      if (block.block_id === "code_terminal" && !terminalProps.safeParse(block.props).success) {
        ctx.addIssue({code:z.ZodIssueCode.custom, message:"Invalid code_terminal props"});
      }
      if (block.block_id === "logo_wall") {
        const result = logoProps.safeParse(block.props);
        if (!result.success || result.data.items.some(i=>i.resource_index!=null && i.resource_index>=block.resources.length)) {
          ctx.addIssue({code:z.ZodIssueCode.custom, message:"Invalid logo_wall items or pinned image references"});
        }
      }
    }
    if (clip.object.kind === "motion_block" && clip.object.block_id === "device_mockup" &&
        ((!clip.object.resources.length && clip.object.props.layout !== "split_focus") || clip.object.resources.length > 2)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "device_mockup requires one or two pinned images" });
    }
    if (clip.object.kind === "motion_block" && clip.object.block_id === "ui_montage" && !clip.object.resources.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "ui_montage requires pinned images" });
    }
    if (clip.object.kind === "motion_block" && clip.object.block_id === "editorial_grid_frame") {
      const parsed = editorialGridProps.safeParse(clip.object.props);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          ctx.addIssue({ ...issue, path: ["object", "props", ...issue.path] });
        }
      }
      if (!clip.object.resources.length) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "editorial_grid_frame requires at least one pinned media resource" });
      }
    }
    const hasWindow = clip.source?.start_frame !== undefined || clip.source?.end_frame !== undefined;
    if (["audio", "video"].includes(clip.object.kind) && !hasWindow) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "time-based clips need a source window" });
    }
    if (["image", "web", "motion_block"].includes(clip.object.kind) && hasWindow) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "static sources carry no source window" });
    }
    if (["text", "shape", "custom_component"].includes(clip.object.kind) && clip.source) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "native objects take no media source" });
    }
    clip.animations.forEach((animation, index) => {
      if (animation.property !== "path.reveal") return;
      if (clip.object.kind !== "shape" || clip.object.shape !== "path" || !clip.object.path) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "path.reveal requires a path shape with non-empty path data",
          path: ["animations", index, "property"],
        });
      }
      if (animation.target_text_part_id !== null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "path.reveal does not accept TextPart targets",
          path: ["animations", index, "target_text_part_id"],
        });
      }
    });
  });

const trackSchema = z
  .object({
    track_id: z.string().min(1),
    kind: z.enum(["visual", "audio"]),
    role: z.enum(["main", "overlay", "title", "caption", "dialogue", "music", "effect", "voice", "sfx", "foley"]),
    order: z.number().int().nonnegative(),
    clips: z.array(clipSchema),
  })
  .strict();

export type AudioBus = "voice" | "music" | "sfx" | "foley";
export function resolveAudioBus(role: AudioBus | "dialogue" | "effect"): AudioBus {
  return role === "dialogue" ? "voice" : role === "effect" ? "sfx" : role;
}

export const transitionKinds = ["crossfade", "whip_pan", "wipe_reveal", "zoom_through", "iris_focus"] as const;

export const stylePresetIds = [
  "institutional_dark",
  "swiss_paper",
  "vox_editorial",
  "kinetic_anime",
] as const;



export const cardTreatments = [
  "glass_soft",
  "minimal_hairline",
  "editorial_rule",
  "brutal_offset",
] as const;

export const headlineTreatments = [
  "clean",
  "swiss_rule",
  "highlight_tape",
  "outlined_impact",
] as const;

const videoCaptionStyleSchema = z
  .object({
    color: hexColor,
    weight: z.union([
      z.literal(400),
      z.literal(500),
      z.literal(600),
      z.literal(700),
      z.literal(800),
      z.literal(900),
    ]),
    background: hexColor.nullable(),
    background_mode: z.enum(textBackgroundModes).default("box"),
    background_opacity: z.number().finite().min(0).max(1).default(1),
    background_padding: z
      .tuple([z.number().finite().min(0).max(120), z.number().finite().min(0).max(120)])
      .default([0, 0]),
    background_radius: z.number().finite().min(0).max(999).default(0),
    border: textBorderSchema.nullable().default(null),
    stroke: textStrokeSchema.nullable(),
    shadow: textShadowSchema.nullable(),
    text_transform: z.enum(textTransforms).default("none"),
    secondary_line_scale: z.number().finite().min(0.4).max(1).default(1),
    secondary_line_opacity: z.number().finite().min(0.2).max(1).default(1),
  })
  .strict();

export const videoStyleSchema = z
  .object({
    preset_id: z.enum(stylePresetIds),
    theme: z.enum(["dark", "light"]),
    backdrop_style: z.enum(backdropStyles),
    canvas_bg: hexColor,
    surface_bg: hexColor,
    ink: hexColor,
    secondary_ink: hexColor,
    line_color: hexColor,
    accent: hexColor,
    accent_secondary: hexColor,
    accent_ink: hexColor,
    accent_text: hexColor,
    card_treatment: z.enum(cardTreatments),
    headline_treatment: z.enum(headlineTreatments),
    heading_weight: z.union([z.literal(700), z.literal(900)]),
    default_transition: z.enum(transitionKinds),
    caption_style: videoCaptionStyleSchema,
  })
  .strict();

export const videoSpecSchema = z
  .object({
    family: z.literal("video"),
    format: z.literal(1),
    fps: fpsSchema,
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    background: hexColor,
    style: videoStyleSchema.optional(),
    color_grade: colorGradeSchema.optional(),
    sample_rate: z.number().int().positive(),
    duration_frames: z.number().int().positive(),
    fonts: z.array(fontResourceSchema),
    tracks: z.array(trackSchema).min(1),
    scene_programs: z.array(sceneProgramInput).optional(),
    transitions: z.array(z.object({
      transition_id: z.string().min(1),
      kind: z.enum(transitionKinds).default("crossfade"),
      from_clip_id: z.string().min(1),
      to_clip_id: z.string().min(1),
      start_frame: z.number().int().nonnegative(),
      end_frame: z.number().int().positive(),
      cut_frame: z.number().int().positive(),
    }).strict().refine(t => t.start_frame < t.cut_frame && t.cut_frame < t.end_frame, {
      message: "A centered transition needs frames on both sides of its cut",
    })).optional(),
    provenance: z
      .object({
        composition_id: z.string().min(1),
        composition_version_id: z.string().min(1),
        content_digest: z.string().length(64),
      })
      .strict(),
  })
  .strict().superRefine((spec, ctx) => {
    const sceneIds = new Set(spec.tracks.filter(t => t.kind === "visual" && t.role === "main").flatMap(t => t.clips.map(c => c.scene_id)));
    const programs = spec.scene_programs ?? [];
    if (new Set(programs.map(p => p.scene_id)).size !== programs.length ||
        programs.some(p => !sceneIds.has(p.scene_id)))
      ctx.addIssue({ code: "custom", path: ["scene_programs"], message: "Declare at most one program per named main scene" });
    const sourceFrame = (tick: number) => ticksToFrames(tick, SOURCE_TICKS_PER_SECOND, spec.fps.num, spec.fps.den);
    spec.tracks.forEach((track, ti) => track.clips.forEach((clip, ci) => {
      const curve = clip.source_time_curve;
      if (!curve?.length || !clip.source) return;
      const { start_frame, end_frame } = clip.source;
      if ((start_frame !== undefined && sourceFrame(curve[0].source_ticks) !== start_frame) ||
          (end_frame !== undefined && sourceFrame(curve[curve.length - 1].source_ticks) !== end_frame)) {
        ctx.addIssue({ code: "custom", path: ["tracks", ti, "clips", ci, "source_time_curve"],
          message: "curve endpoints must quantize to the clip's declared source trim frames" });
      }
    }));
  });

export type VideoStyle = z.infer<typeof videoStyleSchema>;
export type VideoColorGrade = z.infer<typeof colorGradeSchema>;
export type VideoVisualMask = z.infer<typeof visualMaskSchema>;
export type VideoSpec = z.infer<typeof videoSpecSchema>;
export type VideoClip = VideoSpec["tracks"][number]["clips"][number];
export type VideoAnimation = VideoClip["animations"][number];
export type VideoKeyframe = VideoAnimation["keyframes"][number];
export type VideoTextObject = Extract<VideoClip["object"], { kind: "text" }>;
export type VideoTextPart = VideoTextObject["parts"][number];
export type VideoMotionBlockObject = Extract<VideoClip["object"], { kind: "motion_block" }>;
