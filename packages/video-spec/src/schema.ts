import { z } from "zod";
import { SOURCE_TICKS_PER_SECOND, ticksToFrames } from "./timing";

/**
 * video-spec — renderer-neutral compiled CompositionVersion. Every time is
 * already an integer frame; source/font bytes carry independently verifiable
 * digests. No DOM, callback or arbitrary CSS enters the wire.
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

const cornerPointSchema = z.tuple([
  z.number().finite().min(-1).max(2),
  z.number().finite().min(-1).max(2),
]);

const cornerPinSchema = z.tuple([
  cornerPointSchema,
  cornerPointSchema,
  cornerPointSchema,
  cornerPointSchema,
]);

const tilt = z.number().finite().min(-180).max(180);
const perspective = z.number().finite().min(200).max(5000);

const transformSchema = z
  .object({
    x: z.number().finite(),
    y: z.number().finite(),
    scale: z.number().finite().positive(),
    rotation: z.number().finite(),
    rotate_x: tilt.optional(),
    rotate_y: tilt.optional(),
    perspective: perspective.optional(),
    origin: z.enum(["center", "top_left"]),
    flip_x: z.boolean().optional(),
    flip_y: z.boolean().optional(),
    corner_pin: cornerPinSchema.optional(),
  })
  .strict()
  .superRefine((tf, ctx) => {
    if (tf.corner_pin && ((tf.rotate_x ?? 0) !== 0 || (tf.rotate_y ?? 0) !== 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "corner_pin defines an explicit 3D perspective quad and cannot be combined with rotate_x/rotate_y",
      });
    }
  });

export const blendModes = ["normal", "screen", "multiply", "overlay", "lighten"] as const;
export const maskShapes = ["rect", "circle", "ellipse", "pill", "linear_wipe", "polygon", "matte"] as const;
export const matteModes = ["alpha", "luma", "alpha_inverted"] as const;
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

export const postProcessPresetIds = [
  "cinema_anamorphic",
  "film_35mm",
  "tactile_paper",
  "ink_rice_paper",
  "vintage_analog",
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
    device_frame: z.enum(["none", "iphone", "browser"]).optional(),
    glow_color: hexColor.optional(),
    glow_px: z.number().finite().min(0).max(120).optional(),
  })
  .strict();

export const surfaceTextureKinds = [
  "none",
  "warm_paper",
  "rice_paper",
  "newsprint",
  "film_matte",
] as const;
export const postProcessCaptionScopes = ["exempt_captions", "include_all"] as const;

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
    s_curve: z.number().finite().min(0).max(1).optional(),
    shadows_tint: hexColor.optional(),
    highlights_tint: hexColor.optional(),
    halation: z.number().finite().min(0).max(1).optional(),
    chromatic_aberration: z.number().finite().min(0).max(1).optional(),
    bloom: z.number().finite().min(0).max(1).optional(),
    bloom_threshold: z.number().finite().min(0.3).max(0.98).optional(),
    anamorphic_streak: z.number().finite().min(0).max(1).optional(),
    anamorphic_tint: hexColor.optional(),
    surface_texture: z.enum(surfaceTextureKinds).optional(),
    surface_opacity: z.number().finite().min(0).max(0.5).optional(),
    caption_scope: z.enum(postProcessCaptionScopes).optional(),
  })
  .strict();

export const postProcessSchema = z
  .object({
    preset_id: z.enum(postProcessPresetIds).optional(),
    intensity: z.number().finite().min(0).max(1),
    bloom: z.number().finite().min(0).max(1).optional(),
    bloom_threshold: z.number().finite().min(0.3).max(0.98).optional(),
    anamorphic_streak: z.number().finite().min(0).max(1).optional(),
    anamorphic_tint: hexColor.optional(),
    halation: z.number().finite().min(0).max(1).optional(),
    chromatic_aberration: z.number().finite().min(0).max(1).optional(),
    vignette: z.number().finite().min(0).max(1).optional(),
    grain: z.number().finite().min(0).max(1).optional(),
    surface_texture: z.enum(surfaceTextureKinds).optional(),
    surface_opacity: z.number().finite().min(0).max(0.5).optional(),
    caption_scope: z.enum(postProcessCaptionScopes).optional(),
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
    feather_px: z.number().finite().min(0).max(400).optional(),
    invert: z.boolean().optional(),
    matte_clip_id: z.string().min(1).max(64).optional(),
    matte_mode: z.enum(matteModes).optional(),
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
    if (mask.shape === "matte" && !mask.matte_clip_id) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "matte mask requires matte_clip_id" });
    }
  });

export const chromaKeySchema = z
  .object({
    color: hexColor,
    similarity: z.number().finite().min(0).max(1).default(0.3),
    smoothness: z.number().finite().min(0).max(1).default(0.1),
    spill: z.number().finite().min(0).max(1).default(0.3),
  })
  .strict();

export const lumaKeySchema = z
  .object({
    threshold: z.number().finite().min(0).max(1).default(0.12),
    smoothness: z.number().finite().min(0).max(1).default(0.08),
    invert: z.boolean().optional(),
  })
  .strict();

export const gradientMapSchema = z
  .object({
    stops: z.array(hexColor).min(2).max(5),
    mix: z.number().finite().min(0).max(1).default(1),
  })
  .strict();

export const visualFxSchema = z
  .object({
    invert: z.number().finite().min(0).max(1).optional(),
    thermal: z.number().finite().min(0).max(1).optional(),
    gradient_map: gradientMapSchema.optional(),
    posterize: z.number().int().min(0).max(16).refine((v) => v === 0 || v >= 2, {
      message: "posterize must be 0 (off) or an integer in [2, 16]",
    }).optional(),
    hue_rotate: z.number().finite().min(-360).max(360).optional(),
    fisheye: z.number().finite().min(-1).max(1).optional(),
    chroma_key: chromaKeySchema.optional(),
    luma_key: lumaKeySchema.optional(),
  })
  .strict();

const visualCommonExtras = {
  mask: visualMaskSchema.optional(),
  visual_fx: visualFxSchema.optional(),
  blend_mode: z.enum(blendModes).optional(),
};

const bypassableVisualExtras = {
  ...visualCommonExtras,
  post_process_bypass: z.boolean().optional(),
};

const mediaVisualExtras = {
  crop: cropBoxSchema.optional(),
  frame: visualFrameSchema.optional(),
  color_grade: colorGradeSchema.optional(),
  ...bypassableVisualExtras,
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
    opacity: z.number().finite().min(0).max(1).default(1),
  })
  .strict();

const textShadowSchema = z
  .object({
    color: hexColor,
    offset: z.tuple([z.number().finite(), z.number().finite()]),
    blur: z.number().finite().min(0).max(100),
    opacity: z.number().finite().min(0).max(1).default(0.5),
  })
  .strict();

export const textBackgroundModes = ["box", "pill", "line", "tape", "slant", "brush"] as const;
export const textTransforms = ["none", "uppercase"] as const;
const textFinishSchema = z.enum(["chrome", "outline", "gradient_pill", "split_ink", "neon"]);

const textStyleSchema = z
  .object({
    finish: textFinishSchema.optional(),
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

// Validate argument groups without flattening curves or instantiating a renderer.
function validPathData(path: string): boolean {
  if (!/^[Mm]/.test(path) || path.length > 4096) return false;
  const groups = path.split(/([MmLlHhVvCcSsQqTtAaZz])/);
  const signatures: Record<string, string> = {m: "nn", l: "nn", h: "n", v: "n", c: "nnnnnn", s: "nnnn", q: "nnnn", t: "nn", a: "rrnffnn"};
  const number = /[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?/y;
  const flag = /[01]/y, separator = /[ \t\r\n]*,?[ \t\r\n]*/y;
  for (let i = 1; i < groups.length; i += 2) {
    const op = groups[i].toLowerCase(), body = groups[i+1].trim();
    if (op === "z") {
      if (body) return false;
      continue;
    }
    let pos = 0;
    do {
      for (const type of signatures[op]) {
        if (pos) {
          separator.lastIndex = pos;
          separator.exec(body);
          pos = separator.lastIndex;
        }
        const token = type === "f" ? flag : number;
        token.lastIndex = pos;
        const match = token.exec(body);
        if (!match || !Number.isFinite(+match[0]) || (type === "r" && +match[0] < 0)) return false;
        pos = token.lastIndex;
      }
    } while (pos < body.length);
  }
  return true;
}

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
    spans: z.array(z.object({
      text: z.string().min(1), color: hexColor.nullish(), background: hexColor.nullish(),
      font_size: z.number().positive().max(400).nullish(),
      font_size_scale: z.number().positive().max(8).nullish(),
      weight: z.number().int().min(100).max(900).multipleOf(100).nullish(),
    }).strict().refine(span => span.font_size == null || span.font_size_scale == null, "Choose font_size or font_size_scale")).min(1).max(512).optional(),
    fill_gradient: z.object({
      colors: z.array(hexColor).min(2).max(8), angle: z.number().min(-360).max(360).default(90),
    }).strict().optional(),
    strokes: z.array(textStrokeSchema).max(8).nullish().transform(layers => layers?.length ? layers : undefined),
    shadows: z.array(textShadowSchema).max(8).nullish().transform(layers => layers?.length ? layers : undefined),
    text_path: z.string().max(4096).refine(validPathData, "Invalid SVG text path").optional(),
    motion: z.object({
      unit: z.enum(["line", "word", "character"]), effect: z.enum(["spring", "scale", "clip_rise"]),
      duration_frames: z.number().int().min(1).max(3600), stagger_frames: z.number().int().min(0).max(3600),
    }).strict().optional(),
    ...bypassableVisualExtras,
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
    audio_lead_seconds: z.number().finite().min(0).max(10).optional(),
    audio_trail_seconds: z.number().finite().min(0).max(10).optional(),
    ...mediaVisualExtras,
  })
  .strict();

const shapeObjectSchema = z
  .object({
    kind: z.literal("shape"),
    object_id: z.string().min(1),
    shape: z.enum(["rect", "ellipse", "path", "svg_icon"]),
    rough: z.object({
      seed: z.number().int().positive().max(2147483647),
      stroke_sketch: z.boolean().optional(),
      roughness: z.number().min(0).max(10), bowing: z.number().min(0).max(10),
    }).strict().optional(),
    svg_icon: z.object({
      collection: z.literal("lucide"),
      name: z.enum(["arrow-left", "arrow-right", "bookmark", "check", "heart", "sparkles", "star", "zap"]),
    }).strict().optional(),
    layout: layoutBoxSchema,
    fill: hexColor.nullable(),
    stroke: hexColor.nullable(),
    stroke_width: z.number().finite().min(0).max(200),
    fill_opacity: z.number().finite().min(0).max(1).optional(),
    stroke_opacity: z.number().finite().min(0).max(1).optional(),
    shadow: z.enum(["none", "soft", "elevated"]).optional(),
    backdrop_blur: z.number().finite().min(0).max(40).optional(),
    corner_radius: z.number().finite().min(0).max(1000),
    path: z.string().min(1).max(4096).nullable(),
    transform: transformSchema,
    opacity: z.number().min(0).max(1),
    ...bypassableVisualExtras,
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

const adjustmentObjectSchema = z
  .object({
    kind: z.literal("adjustment"),
    object_id: z.string().min(1),
    layout: layoutBoxSchema,
    transform: transformSchema,
    opacity: z.number().min(0).max(1),
    color_grade: colorGradeSchema.optional(),
    blur_px: z.number().finite().min(0).max(60).optional(),
    bloom: z.number().finite().min(0).max(1).optional(),
    ...visualCommonExtras,
  })
  .strict();

export const programVideoSlotSchema = z
  .object({
    name: z.string().regex(/^[a-zA-Z0-9_-]{1,32}$/),
    url: z.string().min(1),
    digest: z.string().regex(/^[0-9a-f]{64}$/),
    start_frame: z.number().int().nonnegative().default(0),
    end_frame: z.number().int().positive().optional(),
    playback_rate: z.number().finite().positive().max(8).default(1),
    loop: z.boolean().default(false),
  })
  .strict()
  .superRefine((slot, ctx) => {
    if (slot.end_frame !== undefined && slot.end_frame <= slot.start_frame) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["end_frame"],
        message: "video slot end_frame must exceed start_frame",
      });
    }
  });

const programObjectSchema = z
  .object({
    kind: z.literal("program"),
    object_id: z.string().min(1),
    program_kind: z.enum(["html", "svg", "canvas2d", "webgl"]),
    scrub: z.object({
      offset: z.number().int().nonnegative(), duration: z.number().int().positive(),
      start: z.number().int().nonnegative(), end: z.number().int().positive(),
    }).strict().refine(s => s.start < s.end && s.end <= s.duration && s.offset < s.duration).optional(),
    source: z.string().min(1).max(524288),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    asset_ids: z.array(z.string().min(1)).max(24).optional(),
    video_slots: z.array(programVideoSlotSchema).max(6).optional(),
    asset_path: z.string().min(1).optional(),
    layout: layoutBoxSchema,
    transform: transformSchema,
    opacity: z.number().min(0).max(1),
    color_grade: colorGradeSchema.optional(),
    ...bypassableVisualExtras,
  })
  .strict();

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
  videoObjectSchema,
  shapeObjectSchema,
  adjustmentObjectSchema,
  programObjectSchema,
  audioObjectSchema,
]);

export const springParamsSchema = z.object({
  stiffness: z.number().finite().min(1).max(2000).default(180),
  damping: z.number().finite().min(0.1).max(500).default(20),
  mass: z.number().finite().min(0.1).max(20).default(1),
  velocity: z.number().finite().min(-100).max(100).default(0),
}).strict();

export const wiggleParamsSchema = z.object({
  seed: z.number().int().min(0).max(2147483647).default(1),
  frequency: z.number().finite().min(0.05).max(30),
  amplitude: z.number().finite().min(0).max(500),
}).strict();

const easingSchema = z
  .object({
    kind: z.enum(["linear", "hold", "cubic_bezier", "spring"]),
    spring: springParamsSchema.optional(),
    params: z.tuple([
      z.number().finite(),
      z.number().finite(),
      z.number().finite(),
      z.number().finite(),
    ]).optional(),
  })
  .strict()
  .superRefine((easing, ctx) => {
    if ((easing.kind === "spring") !== !!easing.spring) {
      ctx.addIssue({ code: "custom", message: "spring parameters belong exclusively to spring easing" });
    }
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

const vec2Properties = new Set([
  "camera.pan",
  "transform.position",
  "transform.corner_tl",
  "transform.corner_tr",
  "transform.corner_br",
  "transform.corner_bl",
  "mask.center",
  "mask.size",
]);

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
      "transform.rotate_x",
      "transform.rotate_y",
      "camera.zoom",
      "camera.pan",
      "camera.rotation",
      "camera.rotate_x",
      "camera.rotate_y",
      "transform.corner_tl",
      "transform.corner_tr",
      "transform.corner_br",
      "transform.corner_bl",
      "filter.blur",
      "filter.motion_blur",
      "filter.bloom",
      "filter.anamorphic_streak",
      "color_grade.intensity",
      "color_grade.saturation",
      "fx.invert",
      "fx.thermal",
      "fx.gradient_map_mix",
      "fx.posterize",
      "fx.hue_rotate",
      "fx.fisheye",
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
    wiggle: wiggleParamsSchema.optional(),
    sample_offset: z.number().int().optional(),
    wiggle_range: z.tuple([z.number().int().nonnegative(), z.number().int().positive()]).optional(),
  })
  .strict()
  .superRefine((animation, ctx) => {
    const holdOnly = holdOnlyTextProperties.has(animation.property);
    const expectsString = stringTextProperties.has(animation.property);
    const expectsVec2 = vec2Properties.has(animation.property);
    if (expectsString && animation.wiggle)
      ctx.addIssue({ code: "custom", message: "wiggle requires a numeric property" });
    if (animation.wiggle_range && (!animation.wiggle || animation.wiggle_range[0] >= animation.wiggle_range[1]))
      ctx.addIssue({ code: "custom", message: "wiggle_range requires wiggle and a positive frame window" });
    const times = new Set<number>();
    animation.keyframes.forEach((keyframe, index) => {
      if (times.has(keyframe.at))
        ctx.addIssue({ code: "custom", path: ["keyframes", index, "at"], message: "Duplicate keyframe" });
      times.add(keyframe.at);
      if (animation.property === "camera.zoom" && typeof keyframe.value === "number" && keyframe.value <= 0)
        ctx.addIssue({ code: "custom", path: ["keyframes", index], message: "camera.zoom must be positive" });
      if (/(rotate_x|rotate_y)$/.test(animation.property) && typeof keyframe.value === "number" && Math.abs(keyframe.value) > 180)
        ctx.addIssue({ code: "custom", path: ["keyframes", index], message: "Tilt must stay in [-180, 180]" });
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
      if (animation.property === "filter.anamorphic_streak" &&
          (typeof keyframe.value !== "number" || keyframe.value < 0 || keyframe.value > 1)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "filter.anamorphic_streak must stay in [0, 1]", path: ["keyframes", index, "value"] });
      }
      if (animation.property === "color_grade.intensity" &&
          (typeof keyframe.value !== "number" || keyframe.value < 0 || keyframe.value > 1)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "color_grade.intensity must stay in [0, 1]", path: ["keyframes", index, "value"] });
      }
      if (animation.property === "color_grade.saturation" &&
          (typeof keyframe.value !== "number" || keyframe.value < -1 || keyframe.value > 1)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "color_grade.saturation must stay in [-1, 1]", path: ["keyframes", index, "value"] });
      }
      if ((animation.property === "fx.invert" || animation.property === "fx.thermal" || animation.property === "fx.gradient_map_mix") &&
          (typeof keyframe.value !== "number" || keyframe.value < 0 || keyframe.value > 1)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${animation.property} must stay in [0, 1]`, path: ["keyframes", index, "value"] });
      }
      if (animation.property === "fx.posterize" &&
          (typeof keyframe.value !== "number" || keyframe.value < 0 || keyframe.value > 16)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "fx.posterize must stay in [0, 16]", path: ["keyframes", index, "value"] });
      }
      if (animation.property === "fx.hue_rotate" &&
          (typeof keyframe.value !== "number" || keyframe.value < -360 || keyframe.value > 360)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "fx.hue_rotate must stay in [-360, 360]", path: ["keyframes", index, "value"] });
      }
      if (animation.property === "fx.fisheye" &&
          (typeof keyframe.value !== "number" || keyframe.value < -1 || keyframe.value > 1)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "fx.fisheye must stay in [-1, 1]", path: ["keyframes", index, "value"] });
      }
      if (animation.property === "mask.progress" &&
          (typeof keyframe.value !== "number" || keyframe.value < 0 || keyframe.value > 1)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "mask.progress must stay in [0, 1]", path: ["keyframes", index, "value"] });
      }
      if (animation.property === "mask.feather" &&
          (typeof keyframe.value !== "number" || keyframe.value < 0 || keyframe.value > 400)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "mask.feather must stay in [0, 400]", path: ["keyframes", index, "value"] });
      }
      if (
        (animation.property === "transform.corner_tl" ||
          animation.property === "transform.corner_tr" ||
          animation.property === "transform.corner_br" ||
          animation.property === "transform.corner_bl") &&
        (!Array.isArray(keyframe.value) ||
          keyframe.value[0] < -1 ||
          keyframe.value[0] > 2 ||
          keyframe.value[1] < -1 ||
          keyframe.value[1] > 2)
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${animation.property} must stay in [-1, 2]`,
          path: ["keyframes", index, "value"],
        });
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
    if (points[i].out_frame <= points[i - 1].out_frame) {
      ctx.addIssue({ code: "custom", path: [i], message: "frames must strictly increase" });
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

export const cameraTrackSchema = z.object({
  perspective: perspective.default(1200),
  animations: z.array(animationSchema),
}).strict().superRefine((camera, ctx) => {
  const properties = new Set<string>();
  camera.animations.forEach((a, i) => {
    if (a.target_object_id !== "camera" || a.target_text_part_id !== null ||
        !a.property.startsWith("camera.") || properties.has(a.property))
      ctx.addIssue({ code: "custom", path: ["animations", i], message: "Expected a unique camera property on camera" });
    properties.add(a.property);
  });
});

const clipSchema = z
  .object({
    clip_id: z.string().min(1),
    // Compiled caption IDs can include a generated cue suffix.
    parent_clip_id: z.string().min(1).optional(),
    velocity_blur: z.number().finite().min(0).max(1).optional(),
    start_frame: z.number().int().nonnegative(),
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
    if (clip.object.kind === "shape" && (clip.object.shape === "svg_icon") !== !!clip.object.svg_icon)
      ctx.addIssue({ code: "custom", path: ["object", "svg_icon"], message: "svg_icon shapes require an icon reference" });
    if (clip.object.kind === "shape") {
      const {shape, path, corner_radius} = clip.object;
      if (shape === "path" ? !path || !validPathData(path) || !/^[Mm][MmLlHhVvCcQqZz0-9eE+.,\s-]+$/.test(path) : path !== null)
        ctx.addIssue({code: "custom", path: ["object", "path"], message: "Expected numeric shape path geometry only on path shapes"});
      if (corner_radius && shape !== "rect")
        ctx.addIssue({code: "custom", path: ["object", "corner_radius"], message: "corner_radius belongs to rect shapes"});
    }
    if (clip.object.kind === "text" && clip.object.spans &&
        clip.object.spans.map(span => span.text).join("") !== clip.object.text)
      ctx.addIssue({ code: "custom", path: ["object", "spans"], message: "spans must reproduce the complete text" });
    if (clip.object.kind === "program" && clip.object.video_slots?.length) {
      const seenSlots = new Set<string>();
      clip.object.video_slots.forEach((slot, idx) => {
        if (seenSlots.has(slot.name)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["object", "video_slots", idx, "name"],
            message: `duplicate video slot name: ${slot.name}`,
          });
        }
        seenSlots.add(slot.name);
      });
    }
    if (clip.primitives) {
      const { typography, particles, mirror_tile, motion_blur } = clip.primitives;
      const kind = clip.object.kind;
      if (kind === "audio" ||
          typography && kind !== "text" || particles && kind !== "shape" ||
          (mirror_tile || motion_blur) && !["image", "video"].includes(kind))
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
    if (clip.end_frame <= clip.start_frame) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "end_frame must exceed start_frame" });
    }
    const hasWindow = clip.source?.start_frame !== undefined || clip.source?.end_frame !== undefined;
    if (["audio", "video"].includes(clip.object.kind) && !hasWindow) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "time-based clips need a source window" });
    }
    if (clip.object.kind === "image" && hasWindow) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "static sources carry no source window" });
    }
    if (["text", "shape"].includes(clip.object.kind) && clip.source) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "native objects take no media source" });
    }
    if (clip.object.kind === "audio" && (clip.parent_clip_id || clip.velocity_blur))
      ctx.addIssue({ code: "custom", message: "Parenting and velocity blur require visual clips" });
    clip.animations.forEach((animation, index) => {
      if (animation.property.startsWith("camera."))
        ctx.addIssue({ code: "custom", path: ["animations", index], message: "Camera animations belong on camera" });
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

export const transitionKinds = [
  "crossfade",
  "dip_to_black",
  "dip_to_white",
  "luma_fade",
  "whip_pan",
  "whip_pan_up",
  "zoom_through",
  "zoom_pull",
  "film_flash",
  "wipe_reveal",
  "split_open",
  "iris_focus",
  "glitch_slice",
] as const;

export const stylePresetIds = [
  "custom",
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

export const videoCaptionStyleSchema = textStyleSchema
  .omit({ font: true, font_size: true, letter_spacing: true, align: true, line_height: true })
  .extend({
    strokes: z.array(textStrokeSchema).max(8),
    shadows: z.array(textShadowSchema).max(8),
  });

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

const rhythmWordSchema = z.object({
  text: z.string(),
  start_s: z.number().nonnegative(),
  end_s: z.number().nonnegative(),
}).strict();

const rhythmSchema = z.object({
  bpm: z.number().positive().optional(),
  beats_s: z.array(z.number().nonnegative()).default([]),
  onsets_s: z.array(z.number().nonnegative()).default([]),
  rms_hz: z.number().positive().optional(),
  rms_envelope: z.array(z.number().min(0).max(1)).optional(),
  speech_words: z.array(rhythmWordSchema).optional(),
}).strict();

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
    post_process: postProcessSchema.optional(),
    camera: cameraTrackSchema.optional(),
    rhythm: rhythmSchema.optional(),
    sample_rate: z.number().int().positive(),
    duration_frames: z.number().int().positive(),
    fonts: z.array(fontResourceSchema),
    tracks: z.array(trackSchema).min(1),
    scene_cuts: z.array(z.object({scene_id: z.string().min(1), start_frame: z.number().int().nonnegative()}).strict()).optional(),
    program_assets: z.record(z.string().uuid(), z.object({url:z.string().min(1), digest:z.string().regex(/^[a-f0-9]{64}$/)}).strict()).optional(),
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
    for (const [index, cut] of (spec.scene_cuts ?? []).entries()) {
      if (cut.start_frame >= spec.duration_frames || (index === 0 ? cut.start_frame !== 0 : cut.start_frame <= spec.scene_cuts![index-1].start_frame))
        ctx.addIssue({code: "custom", path: ["scene_cuts", index], message: "Scene cuts must partition the timeline in frame order"});
    }
    for (const track of spec.tracks) for (const {object} of track.clips) {
      if (object.kind === "program" && object.asset_ids?.some(id => !Object.hasOwn(spec.program_assets ?? {}, id)))
        ctx.addIssue({code:"custom", path:["program_assets"], message:"Program image IDs must resolve to pinned assets"});
    }
    const visual = new Map(spec.tracks.filter(t => t.kind === "visual").flatMap(t =>
      t.clips.filter(c => c.object.kind !== "audio").map(c => [c.clip_id, c] as const)));
    const checked = new Set<string>();
    for (const clip of visual.values()) {
      let cursor: typeof clip | undefined = clip;
      const path = new Set<string>();
      while (cursor?.parent_clip_id && !checked.has(cursor.clip_id)) {
        if (path.has(cursor.clip_id)) {
          ctx.addIssue({ code: "custom", message: "parent_clip_id cycle at " + cursor.clip_id });
          break;
        }
        path.add(cursor.clip_id);
        cursor = visual.get(cursor.parent_clip_id);
        if (!cursor) ctx.addIssue({ code: "custom", message: "parent_clip_id must identify a visual clip" });
      }
      for (const id of path) checked.add(id);
    }
    const sourceFrame = (tick: number) => ticksToFrames(tick, SOURCE_TICKS_PER_SECOND, spec.fps.num, spec.fps.den);
    spec.tracks.forEach((track, ti) => track.clips.forEach((clip, ci) => {
      const curve = clip.source_time_curve;
      if (!curve?.length || !clip.source) return;
      const { start_frame, end_frame } = clip.source;
      const mappedFrames = curve.map(p => sourceFrame(p.source_ticks));
      const minFrame = Math.min(...mappedFrames);
      const maxFrame = Math.max(...mappedFrames);
      if ((start_frame !== undefined && minFrame !== start_frame) ||
          (end_frame !== undefined && maxFrame !== end_frame)) {
        ctx.addIssue({ code: "custom", path: ["tracks", ti, "clips", ci, "source_time_curve"],
          message: "curve bounds must quantize to the clip's declared source trim frames" });
      }
    }));
  });

export type VideoStyle = z.infer<typeof videoStyleSchema>;
export type VideoColorGrade = z.infer<typeof colorGradeSchema>;
export type VideoPostProcess = z.infer<typeof postProcessSchema>;
export type VideoVisualMask = z.infer<typeof visualMaskSchema>;
export type VideoVisualFx = z.infer<typeof visualFxSchema>;
export type SpringParams = z.infer<typeof springParamsSchema>;
export type WiggleParams = z.infer<typeof wiggleParamsSchema>;
export type CameraTrack = z.infer<typeof cameraTrackSchema>;
export type VideoSpec = z.infer<typeof videoSpecSchema>;
export type VideoClip = VideoSpec["tracks"][number]["clips"][number];
export type VideoAnimation = VideoClip["animations"][number];
export type VideoKeyframe = VideoAnimation["keyframes"][number];
export type VideoTextObject = Extract<VideoClip["object"], { kind: "text" }>;
export type VideoTextPart = VideoTextObject["parts"][number];
export type ProgramVideoSlot = z.infer<typeof programVideoSlotSchema>;
