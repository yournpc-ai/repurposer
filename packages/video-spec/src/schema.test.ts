import assert from "node:assert/strict";
import test from "node:test";
import { resolveAudioBus, videoSpecSchema } from "./schema";

function textSpec() {
  return {
    family: "video",
    format: 1,
    fps: { num: 30, den: 1 },
    width: 1920,
    height: 1080,
    background: "#FFFFFF",
    sample_rate: 48000,
    duration_frames: 120,
    fonts: [],
    tracks: [{
      track_id: "trk",
      kind: "visual",
      role: "title",
      order: 0,
      clips: [{
        clip_id: "clp",
        start_frame: 0,
        end_frame: 120,
        scene_id: "scn",
        source: null,
        object: {
          kind: "text",
          object_id: "obj",
          text: "One two",
          layout: { x: 0, y: 0, width: 800, height: 200 },
          style: {
            font_size: 170,
            color: "#000000",
            background: null,
            weight: 400,
            align: "left",
            line_height: 1,
            font: { font_id: "font", digest: "f".repeat(64) },
          },
          transform: { x: 0, y: 0, scale: 1, rotation: 0, origin: "center" },
          opacity: 1,
          segmentation_version: "scalar-grapheme-v1",
          layout_version: "explicit-line-inline-v1",
          parts: [{
            part_id: "line:0:7:test",
            kind: "line",
            text: "One two",
            text_range: { start: 0, end: 7 },
            layout_range: { start: 0, end: 7 },
          }],
        },
        animations: [
          {
            animation_id: "blur",
            target_object_id: "obj",
            target_text_part_id: null,
            property: "filter.blur",
            keyframes: [{ at: 0, value: 18, easing: { kind: "linear" } }],
          },
          {
            animation_id: "tracking",
            target_object_id: "obj",
            target_text_part_id: null,
            property: "text.letter_spacing",
            keyframes: [{ at: 0, value: -0.025, easing: { kind: "linear" } }],
          },
        ],
      }],
    }],
    provenance: {
      composition_id: "composition",
      composition_version_id: "version",
      content_digest: "d".repeat(64),
    },
  };
}

test("video-spec accepts the blur-slide text properties", () => {
  const parsed = videoSpecSchema.parse(textSpec());
  assert.deepEqual(
    parsed.tracks[0].clips[0].animations.map((animation) => animation.property),
    ["filter.blur", "text.letter_spacing"],
  );
});

test("legacy text styles read with zero letter spacing", () => {
  const parsed = videoSpecSchema.parse(textSpec());
  const object = parsed.tracks[0].clips[0].object;
  assert.equal(object.kind, "text");
  if (object.kind === "text") assert.equal(object.style.letter_spacing, 0);
});

test("centered transitions preserve cinematic kinds and default to crossfade", () => {
  const transition = { transition_id: "cut", from_clip_id: "a", to_clip_id: "b", start_frame: 24, cut_frame: 30, end_frame: 36 };
  function parse(fields: Record<string, unknown>) {
    return videoSpecSchema.parse({ ...textSpec(), transitions: [{ ...transition, ...fields }] }).transitions?.[0];
  }
  assert.equal(parse({})?.kind, "crossfade");
  for (const kind of ["crossfade", "whip_pan", "wipe_reveal", "zoom_through", "iris_focus"]) {
    assert.equal(parse({ kind })?.kind, kind);
  }
  assert.throws(() => parse({ kind: "unknown" }));
  assert.throws(() => parse({ end_frame: transition.cut_frame }));
});

test("the serialized native block library accepts all twenty IDs and validates interactive props", () => {
  const base = textSpec();
  const image = { path: "media/desktop.png", url: "asset.png", content_type: "image/png", digest: "a".repeat(64) };
  const parse = (block_id: string, resources = [image], props: Record<string, unknown> = {}) => {
    const clip = base.tracks[0].clips[0];
    const object = { kind: "motion_block", block_id, block_version: 1, props, resources,
      object_id: "block", layout: clip.object.layout, fit: "cover", transform: clip.object.transform, opacity: 1 };
    return videoSpecSchema.parse({ ...base, tracks: [{ ...base.tracks[0], clips: [{ ...clip, object, animations: [] }] }] });
  };
  for (const id of ["statement_hook", "product_showcase", "metric_grid", "closing_cta",
    "chat_demo", "device_mockup", "flow_diagram", "split_compare", "step_timeline", "bento_features", "data_chart", "quote_proof", "kinetic_beat", "ui_montage"]) {
    parse(id);
  }
  parse("code_terminal", [], { lines: ["make"] });
  parse("logo_wall", [], { items: [{ text: "Forma" }] });
  for (const target of [0.1, 0.9]) {
    parse("zoom_follows_click", [image], { target_x: target, target_y: target });
  }
  const target = { target_x: 0.5, target_y: 0.5 };
  for (const patch of [{ target_x: 0.09 }, { target_y: 0.91 }, { zoom_scale: 2.61 },
    { click_at_ratio: 0.24 }, { accent_color: "#ffcc99" }, { extra: true }]) {
    assert.throws(() => parse("zoom_follows_click", [image], { ...target, ...patch }));
  }
  assert.throws(() => parse("zoom_follows_click", [], target));
  parse("browser_url_load", [image], { url_text: "example.com" });
  assert.throws(() => parse("browser_url_load", [], { url_text: "example.com" }));
  assert.throws(() => parse("browser_url_load", [image], { url_text: "" }));
  const step = { x: 0, y: 0, width: 0.3, height: 0.3, label: "View", start_s: 0, end_s: 1 };
  parse("product_showcase", [image], { callout_steps: [{ ...step, zoom_scale: 2.2 }] });
  for (const patch of [{ zoom_scale: 2.21 }, { zoom_scale: 0.99 }, { cue_phrase: "Open" }]) {
    assert.throws(() => parse("product_showcase", [image], { callout_steps: [{ ...step, ...patch }] }));
  }
  for (const [id, props, key] of [
    ["browser_url_load", { url_text: "example.org" }, "type_at_s"],
    ["browser_url_load", { url_text: "example.org" }, "load_at_s"],
    ["zoom_follows_click", target, "click_at_s"],
  ] as const) {
    parse(id, [image], { ...props, [key]: 0 });
    for (const bad of [-0.01, Infinity, "1"]) assert.throws(() => parse(id, [image], { ...props, [key]: bad }));
    assert.throws(() => parse(id, [image], { ...props, cue_phrase: "Open" }));
  }
  for (const [id, props] of [
    ["kinetic_beat", { mode: "slot_flip", words: ["A", "B"] }],
    ["statement_hook", { headline: "One two" }],
  ] as const) {
    parse(id, [], { ...props, word_reveals_s: [0, 0] });
    for (const times of [[1], [1, 0], [-1, 0], [0, Infinity]]) {
      assert.throws(() => parse(id, [], { ...props, word_reveals_s: times }));
    }
    assert.throws(() => parse(id, [], { ...props, word_cues: ["A", "B"] }));
  }
  assert.throws(() => parse("unknown"));
  assert.throws(() => parse("ui_montage", []));
  assert.throws(() => parse("device_mockup", []));
  assert.throws(() => parse("device_mockup", [image, image, image]));
});

test("video-spec accepts optional closed style tokens and keeps legacy specs style-free", () => {
  const legacy = videoSpecSchema.parse(textSpec());
  assert.equal(legacy.style, undefined);

  const styled = videoSpecSchema.parse({
    ...textSpec(),
    style: {
      preset_id: "vox_editorial",
      theme: "light",
      backdrop_style: "editorial_paper",
      canvas_bg: "#F4EFE2",
      surface_bg: "#FFFDF7",
      ink: "#141413",
      secondary_ink: "#3E3D39",
      line_color: "#141413",
      accent: "#FACC15",
      accent_secondary: "#2563EB",
      accent_ink: "#141413",
      accent_text: "#1D4ED8",
      card_treatment: "editorial_rule",
      headline_treatment: "highlight_tape",
      heading_weight: 900,
      default_transition: "wipe_reveal",
      caption_style: {
        color: "#FFFDF7",
        weight: 700,
        background: "#141413",
        stroke: null,
        shadow: null,
      },
    },
  });
  assert.equal(styled.style?.preset_id, "vox_editorial");
  assert.equal(styled.style?.heading_weight, 900);

  assert.throws(() =>
    videoSpecSchema.parse({
      ...textSpec(),
      style: { ...styled.style, extra_css: "color: red" },
    }),
  );
});

test("text style closed primitives default cleanly for legacy specs and validate pill/line/bilingual fields", () => {
  const legacy = videoSpecSchema.parse(textSpec());
  const legacyObj = legacy.tracks[0].clips[0].object;
  assert.equal(legacyObj.kind, "text");
  if (legacyObj.kind === "text") {
    assert.equal(legacyObj.style.background_mode, "box");
    assert.equal(legacyObj.style.background_opacity, 1);
    assert.deepEqual(legacyObj.style.background_padding, [0, 0]);
    assert.equal(legacyObj.style.background_radius, 0);
    assert.equal(legacyObj.style.border, null);
    assert.equal(legacyObj.style.text_transform, "none");
    assert.equal(legacyObj.style.secondary_line_scale, 1);
    assert.equal(legacyObj.style.secondary_line_opacity, 1);
  }

  const rich = textSpec();
  Object.assign(rich.tracks[0].clips[0].object.style, {
    background: "#0B1016",
    background_mode: "pill",
    background_opacity: 0.72,
    background_padding: [26, 10],
    background_radius: 12,
    border: { color: "#14B8A6", width: 2 },
    text_transform: "uppercase",
    secondary_line_scale: 0.72,
    secondary_line_opacity: 0.86,
  });
  const parsedRich = videoSpecSchema.parse(rich);
  const richObj = parsedRich.tracks[0].clips[0].object;
  assert.equal(richObj.kind, "text");
  if (richObj.kind === "text") {
    assert.equal(richObj.style.background_mode, "pill");
    assert.equal(richObj.style.background_opacity, 0.72);
    assert.deepEqual(richObj.style.background_padding, [26, 10]);
    assert.equal(richObj.style.border?.width, 2);
    assert.equal(richObj.style.secondary_line_scale, 0.72);
  }

  const badMode = textSpec();
  Object.assign(badMode.tracks[0].clips[0].object.style, { background_mode: "floating" });
  assert.throws(() => videoSpecSchema.parse(badMode));
});

test("audio tracks resolve to four buses including historical dialogue and effect", () => {
  for (const [role, bus] of [["voice", "voice"], ["dialogue", "voice"], ["music", "music"],
    ["sfx", "sfx"], ["effect", "sfx"], ["foley", "foley"]] as const) {
    const spec = textSpec();
    const parsed = videoSpecSchema.parse({ ...spec, tracks: [{ ...spec.tracks[0], kind: "audio", role, clips: [] }] });
    assert.equal(parsed.tracks[0].role, role);
    assert.equal(resolveAudioBus(role), bus);
  }
});

test("source-time curves cover both output boundaries and quantize to the declared source trims", () => {
  const spec = textSpec();
  const original = spec.tracks[0].clips[0];
  const clip = {
    ...original, start_frame: 10, end_frame: 100, object: { kind: "audio", object_id: "voice", gain_db: 0 },
    animations: [], source: { url: "audio.wav", digest: "a".repeat(64), start_frame: 2, end_frame: 32 },
  };
  const first = { out_frame: 0, source_ticks: 6000 };
  const last = { out_frame: 90, source_ticks: 96000 };
  const parse = (source_time_curve: unknown, fields: Record<string, unknown> = {}) => videoSpecSchema.safeParse({
    ...spec, tracks: [{ ...spec.tracks[0], clips: [{ ...clip, source_time_curve, ...fields }] }],
  }).success;
  assert.equal(parse([first, { out_frame: 40, source_ticks: 6000 }, last]), true);
  assert.equal(parse([{ ...first, source_ticks: 5999 }, { ...last, source_ticks: 96001 }]), true);
  assert.equal(parse([first, last], { playback_rate: 1 }), false);
  assert.equal(parse([first, last], { object: original.object, source: null }), false);
  for (const curve of [[], [first], [{ ...first, out_frame: 1 }, last], [first, { ...last, out_frame: 89 }],
    [first, { ...first }, last], [first, { out_frame: 8, source_ticks: 5000 }, last],
    [{ ...first, source_ticks: 9000 }, last], [first, { ...last, source_ticks: 93000 }],
    [{ ...first, easing: [0, -1, 1, 1] }, last], [{ ...first, easing: "unknown" }, last]]) {
    assert.equal(parse(curve), false, JSON.stringify(curve));
  }
});
