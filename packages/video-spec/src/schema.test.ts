import assert from "node:assert/strict";
import test from "node:test";
import { resolveAudioBus, videoSpecSchema, videoStyleSchema } from "./schema";
import { resolveStyleTokens, STYLE_PRESETS } from "./styles";
import { resolveTextPresetToken, TEXT_STYLE_PRESETS } from "./textPresets";

test("all resolved caption presets retain their background mode and ink in the render contract", () => {
  for (const preset of Object.values(STYLE_PRESETS)) {
    const { caption_style } = videoStyleSchema.parse(resolveStyleTokens({ preset_id: preset.preset_id }));
    assert.equal(caption_style.background_mode, preset.caption_style.background_mode);
    assert.equal(caption_style.color, preset.caption_style.color);
  }
});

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

test("text styles default to zero letter spacing", () => {
  const parsed = videoSpecSchema.parse(textSpec());
  const object = parsed.tracks[0].clips[0].object;
  assert.equal(object.kind, "text");
  if (object.kind === "text") assert.equal(object.style.letter_spacing, 0);
});

test("caption paint is theme-aware, isolated and unaffected by unrelated presets", () => {
  assert.deepEqual(Object.keys(TEXT_STYLE_PRESETS), ["clean", "outline", "yellow_pop", "glass", "subtitle_box", "label_strip"]);
  const light = resolveTextPresetToken("clean", "light");
  assert.equal(light.color, "#18181B");
  assert.deepEqual([light.strokes, light.shadows], [[], []]);
  const dark = resolveTextPresetToken("clean");
  assert.equal(dark.shadows[0].opacity, 0.45);
  dark.shadows[0].offset[1] = 30;
  assert.deepEqual(resolveTextPresetToken("clean").shadows[0].offset, [0, 2]);
  for (const id of ["outline", "yellow_pop", "subtitle_box"] as const) {
    assert.deepEqual(resolveTextPresetToken(id, "light"), resolveTextPresetToken(id, "dark"));
  }
  assert.equal(resolveStyleTokens({preset_id: "kinetic_anime", canvas_bg: "#FFFFFF"}).caption_style.color, "#FFFFFF");
});

test("text layers default opacity independently and reject out-of-range paint", () => {
  const stroke = {color: "#ABCDEF", width: 64};
  const shadow = {color: "#000000", offset: [-1.5, 2], blur: 100};
  function parse(fields: Record<string, unknown>) {
    const spec = textSpec();
    Object.assign(spec.tracks[0].clips[0].object, fields);
    const object = videoSpecSchema.parse(spec).tracks[0].clips[0].object;
    assert.equal(object.kind, "text");
    return object;
  }
  const cleared = parse({strokes: [], shadows: []});
  assert.equal(cleared.strokes, undefined);
  assert.equal(cleared.shadows, undefined);
  const obj = parse({strokes: [stroke, {...stroke, opacity: 0}], shadows: [shadow, {...shadow, opacity: 1}]});
  assert.deepEqual(obj.strokes?.map(layer => layer.opacity), [1, 0]);
  assert.deepEqual(obj.shadows?.map(layer => layer.opacity), [0.5, 1]);
  for (const opacity of [-0.01, 1.01, Infinity, NaN]) {
    assert.throws(() => parse({strokes: [{...stroke, opacity}]}));
    assert.throws(() => parse({shadows: [{...shadow, opacity}]}));
  }
  assert.throws(() => parse({strokes: [{...stroke, width: 65}]}));
  assert.throws(() => parse({shadows: [{...shadow, blur: 101}]}));
  assert.throws(() => parse({style: {...textSpec().tracks[0].clips[0].object.style, stroke}}));
  assert.throws(() => parse({style: {...textSpec().tracks[0].clips[0].object.style, shadow}}));
});

test("centered transitions preserve cinematic kinds and default to crossfade", () => {
  const transition = { transition_id: "cut", from_clip_id: "a", to_clip_id: "b", start_frame: 24, cut_frame: 30, end_frame: 36 };
  function parse(fields: Record<string, unknown>) {
    return videoSpecSchema.parse({ ...textSpec(), transitions: [{ ...transition, ...fields }] }).transitions?.[0];
  }
  assert.equal(parse({})?.kind, "crossfade");
  for (const kind of [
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
  ]) {
    assert.equal(parse({ kind })?.kind, kind);
  }
  assert.throws(() => parse({ kind: "unknown" }));
  assert.throws(() => parse({ end_frame: transition.cut_frame }));
});

test("video-spec accepts optional closed style tokens", () => {
  const defaults = videoSpecSchema.parse(textSpec());
  assert.equal(defaults.style, undefined);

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
      caption_style: resolveTextPresetToken("label_strip", "light"),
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

test("text styles supply defaults and validate pill, line and bilingual fields", () => {
  const defaults = videoSpecSchema.parse(textSpec());
  const defaultObject = defaults.tracks[0].clips[0].object;
  assert.equal(defaultObject.kind, "text");
  if (defaultObject.kind === "text") {
    assert.equal(defaultObject.style.background_mode, "box");
    assert.equal(defaultObject.style.background_opacity, 1);
    assert.deepEqual(defaultObject.style.background_padding, [0, 0]);
    assert.equal(defaultObject.style.background_radius, 0);
    assert.equal(defaultObject.style.border, null);
    assert.equal(defaultObject.style.text_transform, "none");
    assert.equal(defaultObject.style.secondary_line_scale, 1);
    assert.equal(defaultObject.style.secondary_line_opacity, 1);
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

test("audio tracks resolve to four buses including dialogue, effect, and ambience tracks", () => {
  for (const [role, bus] of [["voice", "voice"], ["dialogue", "voice"], ["music", "music"],
    ["sfx", "sfx"], ["effect", "sfx"], ["foley", "foley"], ["ambience", "foley"]] as const) {
    const spec = textSpec();
    const parsed = videoSpecSchema.parse({ ...spec, tracks: [{ ...spec.tracks[0], kind: "audio", role, clips: [] }] });
    assert.equal(parsed.tracks[0].role, role);
    assert.equal(resolveAudioBus(role), bus);
  }
});

test("audio objects support golden orthogonal properties, source acoustics, and audio.pan animation", () => {
  const base = textSpec();
  const clip = base.tracks[0].clips[0];
  const makeAudio = (objectPatch: Record<string, unknown> = {}, sourcePatch: Record<string, unknown> = {}, animations: unknown[] = []) => ({
    ...base,
    tracks: [{
      ...base.tracks[0],
      kind: "audio",
      role: "ambience",
      clips: [{
        ...clip,
        source: {
          url: "rain.wav",
          digest: "a".repeat(64),
          start_frame: 0,
          end_frame: 60,
          ...sourcePatch,
        },
        object: {
          kind: "audio",
          object_id: "rain",
          gain_db: -6,
          muted: false,
          loop: true,
          pan: -0.4,
          pitch_semitones: 2.5,
          tone: "warm",
          duck_mode: "auto",
          ...objectPatch,
        },
        animations,
      }],
    }],
  });
  const ok = videoSpecSchema.parse(makeAudio({}, {
    acoustics: { lufs: -22.5, active_db_35ms: -18.2, peak_offset_ms: 12.5, energy: "subtle" },
  }, [{
    animation_id: "pan_sweep",
    target_object_id: "rain",
    target_text_part_id: null,
    property: "audio.pan",
    keyframes: [
      { at: 0, value: -0.8, easing: { kind: "linear" } },
      { at: 60, value: 0.8, easing: { kind: "linear" } },
    ],
  }]));
  assert.equal(ok.tracks[0].role, "ambience");
  const obj = ok.tracks[0].clips[0].object;
  assert.equal(obj.kind, "audio");
  if (obj.kind === "audio") {
    assert.equal(obj.loop, true);
    assert.equal(obj.pan, -0.4);
    assert.equal(obj.pitch_semitones, 2.5);
    assert.equal(obj.tone, "warm");
    assert.equal(obj.duck_mode, "auto");
    assert.equal(obj.muted, false);
  }
  assert.deepEqual(ok.tracks[0].clips[0].source?.acoustics, {
    lufs: -22.5,
    active_db_35ms: -18.2,
    peak_offset_ms: 12.5,
    energy: "subtle",
  });
  for (const bad of [
    { pan: -1.1 }, { pan: 1.1 }, { pitch_semitones: 13 }, { pitch_semitones: -13 },
    { tone: "reverb" }, { duck_mode: "manual" },
  ]) {
    assert.equal(videoSpecSchema.safeParse(makeAudio(bad)).success, false, JSON.stringify(bad));
  }
  assert.equal(videoSpecSchema.safeParse(makeAudio({}, { acoustics: { peak_offset_ms: -1 } })).success, false);
  assert.equal(videoSpecSchema.safeParse(makeAudio({}, { acoustics: { energy: "extreme" } })).success, false);
  assert.equal(videoSpecSchema.safeParse(makeAudio({}, {}, [{
    animation_id: "bad_pan",
    target_object_id: "rain",
    target_text_part_id: null,
    property: "audio.pan",
    keyframes: [{ at: 0, value: 1.5, easing: { kind: "linear" } }],
  }])).success, false);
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
  // Reverse and boomerang curves are allowed as long as bounds match the declared source trim frames.
  assert.equal(parse([{ out_frame: 0, source_ticks: 96000 }, { out_frame: 90, source_ticks: 6000 }]), true);
  assert.equal(parse([first, { out_frame: 45, source_ticks: 96000 }, { out_frame: 90, source_ticks: 6000 }]), true);
  assert.equal(parse([first, last], { playback_rate: 1 }), false);
  assert.equal(parse([first, last], { object: original.object, source: null }), false);
  for (const curve of [[], [first], [{ ...first, out_frame: 1 }, last], [first, { ...last, out_frame: 89 }],
    [first, { ...first }, last], [first, { out_frame: 8, source_ticks: 1500 }, last],
    [{ ...first, source_ticks: 9000 }, last], [first, { ...last, source_ticks: 93000 }],
    [{ ...first, easing: [0, -1, 1, 1] }, last], [{ ...first, easing: "unknown" }, last]]) {
    assert.equal(parse(curve), false, JSON.stringify(curve));
  }
});

test("camera and numeric motion have closed, disjoint targets and bounded parameters", () => {
  const spec = textSpec();
  const clip = spec.tracks[0].clips[0];
  const axis = {...clip.animations[0], property: "transform.rotate_x",
    keyframes: [{at: 0, value: -30, easing: {kind: "spring", spring: {}}}]};
  const pan = {...axis, target_object_id: "camera", property: "camera.pan",
    wiggle: {frequency: 2, amplitude: 4}, keyframes: [{at: 0, value: [12, 4], easing: {kind: "hold"}}]};
  const parse = (camera = {}, patch = {}) => videoSpecSchema.safeParse({...spec,
    camera: {animations: [pan], ...camera}, tracks: [{...spec.tracks[0], clips: [{...clip, animations: [axis], ...patch}]}]});
  const result = parse();
  assert.ok(result.success);
  assert.equal(result.data.camera?.perspective, 1200);
  assert.equal(result.data.camera?.animations[0].wiggle?.seed, 1);
  assert.deepEqual(result.data.tracks[0].clips[0].animations[0].keyframes[0].easing.spring,
    {stiffness: 180, damping: 20, mass: 1, velocity: 0});
  for (const easing of [{kind: "spring"}, {kind: "hold", spring: {}}, {kind: "spring", spring: {damping: 0}},
    {kind: "spring", spring: {velocity: 101}}, {kind: "spring", spring: {mass: 21}},
    {kind: "spring", spring: {stiffness: 2001}}, {kind: "spring", spring: {}, params: [0, 0, 1, 1]}]) {
    assert.equal(parse({}, {animations: [{...axis, keyframes: [{at: 0, value: 0, easing}]}]}).success, false);
  }
  for (const patch of [{target_object_id: "obj"}, {target_text_part_id: "line"}, {property: "transform.position"},
    {property: "camera.zoom"}, {wiggle: {frequency: 0, amplitude: 1}}, {wiggle: {frequency: 1, amplitude: 501}}]) {
    assert.equal(parse({animations: [{...pan, ...patch}]}).success, false);
  }
  assert.equal(parse({animations: [pan, pan]}).success, false);
  assert.equal(parse({perspective: 100}).success, false);
  assert.equal(parse({}, {animations: [pan]}).success, false);
  assert.equal(parse({}, {velocity_blur: 1.01}).success, false);
  for (const parent_clip_id of ["clp", "missing"]) assert.equal(parse({}, {parent_clip_id}).success, false);
  const follower = {...clip, clip_id: "other", parent_clip_id: "clp"};
  assert.equal(videoSpecSchema.safeParse({...spec, tracks: [{...spec.tracks[0],
    clips: [follower, {...clip, parent_clip_id: "other"}]}]}).success, false);
});

test("device frames are optional, bounded and closed; retired shape objects and text finishes are rejected", () => {
  const base = textSpec(), track = base.tracks[0], clip = track.clips[0];
  const {object_id, layout, transform, opacity} = clip.object;
  const visual = {object_id, layout, transform, opacity};
  const parse = (object: object) => videoSpecSchema.safeParse({...base, tracks: [{...track, clips: [
    {...clip, animations: [], object, source: "fit" in object ? {url: "ui.png", digest: "a".repeat(64)} : null},
  ]}]});
  const media = (device_frame: string) => parse({...visual, kind: "image", fit: "contain", frame: {device_frame}});
  for (const name of ["none", "iphone", "browser"]) assert.ok(media(name).success);
  assert.equal(media("tablet").success, false);

  const shape = {...visual, kind: "shape", shape: "rect", fill: "#FFFFFF", stroke: "#334455",
    stroke_width: 2, corner_radius: 16, path: null};
  assert.equal(parse(shape).success, false);
  assert.equal(parse({...clip.object, text_path: "M0 0 L100 100"}).success, false);
  assert.equal(parse({...clip.object, style: {...clip.object.style, finish: "neon"}}).success, false);
  for (const mode of ["line", "tape", "slant", "brush"]) {
    assert.equal(parse({...clip.object, style: {...clip.object.style, background_mode: mode}}).success, false);
  }
});

test("visual_fx.gradient_map, fx.gradient_map_mix, and program asset_ids up to 24 validate cleanly", () => {
  const base = textSpec(), track = base.tracks[0], clip = track.clips[0];
  const withGmap = videoSpecSchema.safeParse({
    ...base,
    tracks: [{
      ...track,
      clips: [{
        ...clip,
        object: {
          ...clip.object,
          visual_fx: {
            gradient_map: {
              stops: ["#161618", "#EAE3D5", "#D94626"],
              mix: 0.75,
            },
          },
        },
        animations: [{
          animation_id: "anim_gmap",
          target_object_id: clip.object.object_id,
          target_text_part_id: null,
          property: "fx.gradient_map_mix",
          keyframes: [{ at: 0, value: 0, easing: { kind: "linear" } }, { at: 10, value: 1, easing: { kind: "linear" } }],
        }],
      }],
    }],
  });
  assert.ok(withGmap.success, withGmap.success ? "" : JSON.stringify(withGmap.error.issues));

  // Reject out-of-bounds stops or mix
  assert.equal(videoSpecSchema.safeParse({
    ...base,
    tracks: [{
      ...track,
      clips: [{ ...clip, object: { ...clip.object, visual_fx: { gradient_map: { stops: ["#111111"] } } } }],
    }],
  }).success, false);
  assert.equal(videoSpecSchema.safeParse({
    ...base,
    tracks: [{
      ...track,
      clips: [{ ...clip, object: { ...clip.object, visual_fx: { gradient_map: { stops: ["#111111", "#222222", "#333333", "#444444", "#555555", "#666666"] } } } }],
    }],
  }).success, false);
  assert.equal(videoSpecSchema.safeParse({
    ...base,
    tracks: [{
      ...track,
      clips: [{
        ...clip,
        animations: [{ animation_id: "anim_bad", property: "fx.gradient_map_mix", keyframes: [{ at: 0, value: 1.5 }] }],
      }],
    }],
  }).success, false);

  // ProgramObject accepts 16 asset_ids and rejects 25
  const ids16 = Array.from({ length: 16 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
  const ids25 = Array.from({ length: 25 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
  const progBase = {
    kind: "program" as const,
    object_id: "obj_prog",
    source: "export function render() {}",
    sha256: "b".repeat(64),
    layout: clip.object.layout,
    transform: clip.object.transform,
    opacity: 1,
  };
  const progAssets16 = Object.fromEntries(ids16.map((id) => [id, { url: `${id}.png`, digest: "c".repeat(64) }]));
  const prog16 = videoSpecSchema.safeParse({
    ...base,
    program_assets: progAssets16,
    tracks: [{ ...track, clips: [{ ...clip, animations: [], source: null, object: { ...progBase, asset_ids: ids16 } }] }],
  });
  assert.ok(prog16.success, prog16.success ? "" : JSON.stringify(prog16.error.issues));
  assert.equal(videoSpecSchema.safeParse({
    ...base,
    program_assets: Object.fromEntries(ids25.map((id) => [id, { url: `${id}.png`, digest: "c".repeat(64) }])),
    tracks: [{ ...track, clips: [{ ...clip, animations: [], source: null, object: { ...progBase, asset_ids: ids25 } }] }],
  }).success, false);
});

test("universal blur_px, transform.z, and camera.z validate bounds across visual kinds", () => {
  const base = textSpec(), track = base.tracks[0], clip = track.clips[0];
  // Text with blur_px and transform.z
  const textOk = videoSpecSchema.safeParse({
    ...base,
    camera: {
      perspective: 1200,
      animations: [{
        animation_id: "cam_z",
        target_object_id: "camera",
        target_text_part_id: null,
        property: "camera.z",
        keyframes: [
          { at: 0, value: 0, easing: { kind: "linear" } },
          { at: 30, value: 450, easing: { kind: "linear" } },
        ],
      }],
    },
    tracks: [{
      ...track,
      clips: [{
        ...clip,
        object: {
          ...clip.object,
          blur_px: 14.5,
          transform: { ...clip.object.transform, z: -400 },
        },
        animations: [{
          animation_id: "tz",
          target_object_id: clip.object.object_id,
          target_text_part_id: null,
          property: "transform.z",
          keyframes: [
            { at: 0, value: -400, easing: { kind: "linear" } },
            { at: 30, value: 200, easing: { kind: "linear" } },
          ],
        }],
      }],
    }],
  });
  assert.ok(textOk.success, textOk.success ? "" : JSON.stringify(textOk.error.issues));

  // Image, video, program accept blur_px and z
  for (const obj of [
    { kind: "image", object_id: "img1", layout: clip.object.layout, fit: "cover", transform: { ...clip.object.transform, z: 120 }, opacity: 1, blur_px: 8 },
    { kind: "video", object_id: "vid1", layout: clip.object.layout, fit: "cover", transform: { ...clip.object.transform, z: -200 }, opacity: 1, gain_db: 0, muted: true, blur_px: 20 },
    { kind: "program", object_id: "prg1", source: "export function render() {}", sha256: "a".repeat(64), layout: clip.object.layout, transform: { ...clip.object.transform, z: 300 }, opacity: 1, blur_px: 60 },
  ]) {
    const isMedia = obj.kind === "image" || obj.kind === "video";
    const source = isMedia
      ? (obj.kind === "video" ? { url: "v.mp4", digest: "b".repeat(64), start_frame: 0, end_frame: 120 } : { url: "i.png", digest: "b".repeat(64) })
      : null;
    const res = videoSpecSchema.safeParse({
      ...base,
      tracks: [{ ...track, clips: [{ ...clip, animations: [], source, object: obj }] }],
    });
    assert.ok(res.success, `${obj.kind} should accept blur_px and z: ${res.success ? "" : JSON.stringify(res.error.issues)}`);
  }

  // Reject out-of-range blur_px, transform.z, camera.z
  assert.equal(videoSpecSchema.safeParse({
    ...base,
    tracks: [{ ...track, clips: [{ ...clip, object: { ...clip.object, blur_px: 61 } }] }],
  }).success, false);
  assert.equal(videoSpecSchema.safeParse({
    ...base,
    tracks: [{ ...track, clips: [{ ...clip, object: { ...clip.object, blur_px: -1 } }] }],
  }).success, false);
  assert.equal(videoSpecSchema.safeParse({
    ...base,
    tracks: [{ ...track, clips: [{ ...clip, object: { ...clip.object, transform: { ...clip.object.transform, z: 12000 } } }] }],
  }).success, false);
  assert.equal(videoSpecSchema.safeParse({
    ...base,
    camera: {
      perspective: 1200,
      animations: [{
        animation_id: "cam_z_bad",
        target_object_id: "camera",
        target_text_part_id: null,
        property: "camera.z",
        keyframes: [{ at: 0, value: -15000, easing: { kind: "linear" } }],
      }],
    },
  }).success, false);
});
