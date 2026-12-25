import { z } from "zod";

const id = z.string().min(1);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const uint = z.number().int().safe().nonnegative();
const positive = uint.positive();
const unit = z.number().finite().min(0).max(1);
const path = z.string().regex(/^(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*$/);
const asset = z.object({ path, sha256: digest }).strict();
const output = z.object({
  width: positive, height: positive, timebase: positive,
  fps: z.object({ num: positive, den: positive }).strict(),
}).strict();
const span = { start_frame: uint, end_frame: positive };
const ordered = (s: { start_frame: number; end_frame: number }) => s.start_frame < s.end_frame;
const unique = (items: readonly string[]) => new Set(items).size === items.length;
// Open property values belong only to visual programs and material parameters.
// Protocol envelopes and all named records remain strict.
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
const json: z.ZodType<Json> = z.lazy(() => z.union([
  z.null(), z.boolean(), z.number().finite(), z.string(), z.array(json), z.record(json),
]));
// Hash the supplied JSON keys verbatim, including keys omitted when Zod clones a record.
const record = z.record(json);
const properties = z.custom<Record<string, Json>>(value => record.safeParse(value).success, "Expected JSON properties.");
const scene = z.object({ scene_id: id, ...span, heavy_3d: z.boolean() }).strict();
const version = { version_id: z.string().uuid(), content_digest: digest };
export const runtimeModeSchema = z.enum(["export_offline", "preview_live"]);
export type RuntimeMode = z.infer<typeof runtimeModeSchema>;

const audioBus = z.enum(["voice", "music", "sfx", "foley"]);
export const audioBusGroupSchema = z.object({
  bus: audioBus,
  fx_chain: z.object({
    version: z.literal(1),
    nodes: z.array(z.object({
      type: id, id: id.optional(), enabled: z.boolean().optional(),
      params: z.record(z.union([z.number().finite(), z.string()])).optional(),
      fromCarve: z.boolean().optional(), fromPreset: id.optional(), label: id.optional(),
      fromEq: id.optional(), presetAmount: unit.optional(), fromLeveller: z.boolean().optional(),
    }).strict()),
  }).strict(),
}).strict();
export type AudioBusGroup = z.infer<typeof audioBusGroupSchema>;

export const audioBusesSchema = z.array(audioBusGroupSchema).length(4)
  .refine(buses => unique(buses.map(b => b.bus)), "Declare each of the four buses once.");

const speedEasing = z.union([z.enum(["linear", "ease_in", "ease_out", "ease_in_out"]),
  z.tuple([unit, unit, unit, unit])]);
const gainEasing = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("linear") }).strict(),
  z.object({ kind: z.literal("hold") }).strict(),
  z.object({ kind: z.literal("cubic_bezier"), params: z.tuple([unit, z.number().finite(), unit, z.number().finite()]) }).strict(),
]);
const audioEvent = z.object({
  bus: audioBus, source_sha256: digest, start_sample: uint, duration_samples: positive,
  source_in_sample: uint, source_out_sample: uint, gain_db: z.number().finite(),
  fade_in_samples: uint, fade_out_samples: uint, ducking: z.boolean(),
  preserve_pitch: z.boolean().optional(), playback_rate: z.number().finite().positive().optional(),
  loop: z.boolean().optional(),
  pan: z.number().finite().min(-1).max(1).optional(),
  pitch_semitones: z.number().finite().min(-12).max(12).optional(),
  tone: z.enum(["none", "muffled", "telephone", "warm", "crisp"]).optional(),
  source_lufs: z.number().finite().optional(),
  source_active_db: z.number().finite().optional(),
  source_energy: z.enum(["subtle", "medium", "high", "explosive"]).optional(),
  is_ambience: z.boolean().optional(),
  source_time_curve: z.array(z.object({
    out_sample: uint, source_sample: uint, easing: speedEasing.optional(),
  }).strict()).min(2).optional(),
  gain_automation: z.array(z.object({
    sample: uint, gain: z.number().finite().nonnegative(), easing: gainEasing,
  }).strict()).min(1).optional(),
  pan_automation: z.array(z.object({
    sample: uint, pan: z.number().finite().min(-1).max(1), easing: gainEasing,
  }).strict()).min(1).optional(),
  vacuum_windows: z.array(z.object({
    start_sample: uint,
    end_sample: positive,
    mode: z.enum(["hard_stop_keep_tail", "full_vacuum", "lpf_dive"]),
    tail_ms: z.number().int().min(40).max(1200).optional(),
  }).strict()).min(1).max(16).optional(),
}).strict().superRefine((event, ctx) => {
  const issue = (field: string, message: string) => ctx.addIssue({ code: "custom", path: [field], message });
  const curve = event.source_time_curve;
  if (event.source_out_sample < event.source_in_sample || ((!curve || event.loop) && event.source_out_sample === event.source_in_sample))
    issue("source_out_sample", "Invalid source window.");
  if (event.fade_in_samples > event.duration_samples || event.fade_out_samples > event.duration_samples)
    issue("duration_samples", "Each fade must fit the event window.");
  if (curve) {
    if (event.playback_rate !== undefined) issue("playback_rate", "Choose a curve or a constant rate.");
    const first = curve[0], last = curve.at(-1);
    if (first?.out_sample !== 0 || first.source_sample !== event.source_in_sample ||
        last?.out_sample !== event.duration_samples || last.source_sample !== event.source_out_sample ||
        curve.some((p, i) => i > 0 && (p.out_sample <= curve[i - 1].out_sample || p.source_sample < curve[i - 1].source_sample)))
      issue("source_time_curve", "Curve must monotonically cover the event and source windows.");
  }
  if (event.gain_automation?.some((p, i, a) => i > 0 && p.sample <= a[i - 1].sample))
    issue("gain_automation", "Gain automation samples must strictly increase.");
  if (event.pan_automation?.some((p, i, a) => i > 0 && p.sample <= a[i - 1].sample))
    issue("pan_automation", "Pan automation samples must strictly increase.");
  if (event.vacuum_windows?.some(w => w.end_sample <= w.start_sample || w.end_sample > event.duration_samples))
    issue("vacuum_windows", "Each vacuum window must fit inside the event duration with end_sample > start_sample.");
});
export type AudioEvent = z.infer<typeof audioEvent>;
export const audioDigestInputSchema = z.object({
  engine_version: id, sample_rate: z.literal(48000), duration_samples: positive,
  audio_buses: audioBusesSchema, events: z.array(audioEvent),
}).strict().refine(input => input.events.every(e => e.duration_samples <= input.duration_samples - e.start_sample),
  { path: ["events"], message: "Audio events must fit the output window." });
export type AudioDigestInput = z.infer<typeof audioDigestInputSchema>;

export const runtimeManifestSchema = z.object({
  contract_version: z.literal(1),
  provenance: z.object({ composition_id: z.string().uuid(), ...version, runtime_digest: digest }).strict(),
  mode: runtimeModeSchema, entry: path, output, duration_frames: positive,
  assets: z.array(asset), scenes: z.array(scene.extend({ scene_digest: digest })).nonempty(),
  audio_buses: audioBusesSchema,
}).strict().superRefine((m, ctx) => {
  const issue = (key: string, message: string) => ctx.addIssue({ code: "custom", path: [key], message });
  if (!unique(m.assets.map(a => a.path)) || !m.assets.some(a => a.path === m.entry))
    issue("assets", "Asset paths must be unique and include the entry.");
  if (!unique(m.scenes.map(s => s.scene_id)) || m.scenes.some((s, i) =>
    !ordered(s) || s.start_frame !== (i ? m.scenes[i - 1].end_frame : 0)) ||
    m.scenes.at(-1)!.end_frame !== m.duration_frames)
    issue("scenes", "Compiled scene windows must partition the output in order with unique IDs.");
});
export type RuntimeManifest = z.infer<typeof runtimeManifestSchema>;

const point = z.object({ x: unit, y: unit }).strict();
const box = z.object({ x: unit, y: unit, width: unit.positive(), height: unit.positive() }).strict()
  .refine(b => b.width <= 1 - b.x + Number.EPSILON && b.height <= 1 - b.y + Number.EPSILON,
    "Bounding box must fit the normalized viewport.");
export const hitResultSchema = z.object({
  scene_id: id, clip_id: id, object_id: id, object_kind: id, bbox: box,
}).strict();
export type HitResult = z.infer<typeof hitResultSchema>;
const overrides = z.array(z.object({ clip_id: id, asset_path: path }).strict())
  .refine(items => unique(items.map(i => i.clip_id)), "A clip has one frame override.");
export type FrameOverrides = z.infer<typeof overrides>;
const envelope = { channel: z.literal("rookie-runtime-v1"), ...version };
const request = { ...envelope, request_id: id };
export const hostToIframeMessageSchema = z.discriminatedUnion("type", [
  z.object({ ...request, type: z.literal("seek"), frame: uint, frame_overrides: overrides.optional() }).strict(),
  z.object({ ...request, type: z.literal("hit_test"), point }).strict(),
  z.object({ ...request, type: z.literal("hit_test_box"), box }).strict(),
  z.object({ ...request, type: z.literal("play") }).strict(),
  z.object({ ...request, type: z.literal("pause") }).strict(),
]);
export const iframeToHostMessageSchema = z.discriminatedUnion("type", [
  z.object({ ...envelope, type: z.literal("ready") }).strict(),
  z.object({ ...request, type: z.literal("seeked"), frame: uint }).strict(),
  z.object({ ...request, type: z.literal("hit_result"), hit: hitResultSchema.nullable() }).strict(),
  z.object({ ...request, type: z.literal("box_result"), hits: z.array(hitResultSchema) }).strict(),
  z.object({ ...request, type: z.literal("playing") }).strict(),
  z.object({ ...request, type: z.literal("paused") }).strict(),
  z.object({ ...request, type: z.literal("error"), code: z.enum(["invalid_frame", "invalid_override", "runtime_error"]) }).strict(),
]);
export type HostToIframeMessage = z.infer<typeof hostToIframeMessageSchema>;
export type IframeToHostMessage = z.infer<typeof iframeToHostMessageSchema>;
export interface RookieRuntime {
  readonly ready: Promise<void>;
  seek(frame: number, frameOverrides?: FrameOverrides): Promise<void>;
  play(): void;
  pause(): void;
  hitTest(position: z.infer<typeof point>): HitResult | null;
  hitTestBox(rect: z.infer<typeof box>): HitResult[];
}
declare global {
  interface Window { __ROOKIE_RUNTIME__: RookieRuntime }
}

export function assertRuntimeMessageMatchesVersion(
  msg: HostToIframeMessage | IframeToHostMessage,
  expected: Pick<RuntimeManifest["provenance"], "version_id" | "content_digest">,
): void {
  if (msg.version_id !== expected.version_id || msg.content_digest !== expected.content_digest)
    throw new Error("Runtime version mismatch");
}

const visual = z.object({ clip_id: id, object_id: id, object_kind: id, properties }).strict();
const influence = z.object({ id, ...span, properties }).strict().refine(ordered);
export const sceneDigestInputSchema = z.object({
  runtime: z.object({ contract_version: z.literal(1), compiler_digest: digest, runtime_digest: digest,
    renderer_digest: digest }).strict(),
  output,
  scene: scene.extend({ seed: uint, editorial_note: z.string().optional() }).refine(ordered),
  visuals: z.array(visual),
  assets: z.array(asset).refine(a => unique(a.map(i => i.path)), "Duplicate asset path."),
  transitions: z.array(influence),
  global_visual_windows: z.array(influence),
}).strict();
export type SceneDigestInput = z.infer<typeof sceneDigestInputSchema>;
