import assert from "node:assert/strict";
import test from "node:test";
import { computeAudioDigest } from "@rookie/html-runtime-contract";
import { evaluateAnimation, type VideoSpec } from "@rookie/video-spec";
import { videoAudioPlan } from "./audio-plan";

test("staged video-spec projects absolute sample boundaries, speed and linear gain into the audio cache", async () => {
  const sha = "a".repeat(64);
  const url = `http://127.0.0.1:${process.env.RENDER_PORT ?? 3001}/cache/${"b".repeat(40)}.wav`;
  const spec: VideoSpec = {
    family: "video", format: 1, fps: {num: 30000, den: 1001}, width: 32, height: 32,
    background: "#000000", duration_frames: 12, sample_rate: 48000, fonts: [],
    provenance: {composition_id: "x", composition_version_id: "a", content_digest: sha},
    tracks: [{track_id: "d", kind: "audio", role: "dialogue", order: 0, clips: [{
      clip_id: "c", scene_id: null, start_frame: 1, end_frame: 5,
      source: {url, digest: sha, start_frame: 0, end_frame: 5},
      object: {kind: "audio", object_id: "line", gain_db: -4}, preserve_pitch: false,
      source_time_curve: [{out_frame: 0, source_ticks: 0, easing: "ease_out"}, {out_frame: 4, source_ticks: 15015}],
      animations: [{animation_id: "fade", target_object_id: "line", target_text_part_id: null, property: "audio.gain",
        keyframes: [{at: 0, value: 0, easing: {kind: "linear"}}, {at: 2, value: 1, easing: {kind: "hold"}}]}],
    }]}],
  };
  const {input, sources} = await videoAudioPlan(spec);
  assert.equal(input.engine_version, "rookie-four-bus-v2");
  const event = input.events[0];
  assert.equal(event.bus, "voice");
  assert.equal(event.start_sample, 1602);
  assert.equal(event.duration_samples, 6406); // round(5f) - round(1f)
  assert.deepEqual(event.source_time_curve?.at(-1), {out_sample: 6406, source_sample: 8008});
  assert.deepEqual(event.gain_automation?.map(k => [k.sample, k.gain]), [[0, 0], [3203, 1]]);
  assert.equal(sources.size, 1);
  const digest = await computeAudioDigest(input);
  spec.background = "#ffffff";
  spec.provenance.composition_version_id = "b";
  assert.equal(await computeAudioDigest((await videoAudioPlan(spec)).input), digest);
  spec.tracks[0].clips[0].preserve_pitch = true;
  assert.notEqual(await computeAudioDigest((await videoAudioPlan(spec)).input), digest);
  spec.tracks[0].clips[0].audio_override = {url, digest: sha, start_frame: 2, end_frame: 6};
  const replacement = (await videoAudioPlan(spec)).input.events[0];
  assert.equal(replacement.source_time_curve, undefined);
  assert.equal(replacement.preserve_pitch, undefined);
  assert.equal(replacement.source_in_sample, 3203);
  const clip = spec.tracks[0].clips[0];
  clip.object = {kind: "video", object_id: "line", muted: false, gain_db: -4, opacity: 1, fit: "cover",
    layout: {x: 0, y: 0, width: 32, height: 32}, transform: {x: 0, y: 0, scale: 1, rotation: 0, origin: "center"}};
  spec.transitions = [{transition_id: "cut", kind: "crossfade", from_clip_id: "other", to_clip_id: clip.clip_id,
    start_frame: 1, cut_frame: 2, end_frame: 3}];
  assert.equal((await videoAudioPlan(spec)).input.events[0].fade_in_samples, 3203);

  const gain = clip.animations[0];
  gain.keyframes[0].easing = {kind: "spring", spring: {mass: 1, damping: 14, stiffness: 260, velocity: 0}};
  gain.wiggle = {seed: 1, frequency: 3, amplitude: .2};
  const sampled = (await videoAudioPlan(spec)).input.events[0].gain_automation!;
  assert.deepEqual(sampled.map(k => k.sample), [0, 1601, 3203, 4804, 6406]);
  sampled.forEach((k, frame) => {
    assert.equal(k.easing.kind, "linear");
    assert.equal(k.gain, Math.max(0, Number(evaluateAnimation(gain, frame, spec.fps))));
  });
});

test("audio-plan skips muted audio, maps ambience ducking, loop segment end, and golden properties", async () => {
  const sha = "c".repeat(64);
  const url = `http://127.0.0.1:${process.env.RENDER_PORT ?? 3001}/cache/${"d".repeat(40)}.wav`;
  const spec: VideoSpec = {
    family: "video", format: 1, fps: { num: 30, den: 1 }, width: 32, height: 32,
    background: "#000000", duration_frames: 180, sample_rate: 48000, fonts: [],
    provenance: { composition_id: "x", composition_version_id: "a", content_digest: sha },
    tracks: [
      {
        track_id: "amb", kind: "audio", role: "ambience", order: 0,
        clips: [
          {
            clip_id: "muted_clip", scene_id: null, start_frame: 0, end_frame: 60,
            source: { url, digest: sha, start_frame: 0, end_frame: 60 },
            object: { kind: "audio", object_id: "m", gain_db: 0, muted: true },
            animations: [],
          },
          {
            clip_id: "loop_amb", scene_id: null, start_frame: 0, end_frame: 180,
            source: {
              url, digest: sha, start_frame: 10, end_frame: 40,
              acoustics: { lufs: -24.5, active_db_35ms: -19.0, peak_offset_ms: 5, energy: "subtle" },
            },
            object: {
              kind: "audio", object_id: "rain", gain_db: -3, loop: true,
              pan: -0.6, pitch_semitones: -2, tone: "muffled",
            },
            animations: [],
          },
          {
            clip_id: "dry_amb", scene_id: null, start_frame: 0, end_frame: 60,
            source: { url, digest: sha, start_frame: 0, end_frame: 60 },
            object: { kind: "audio", object_id: "dry", gain_db: 0, duck_mode: "none", tone: "none", pan: 0, pitch_semitones: 0 },
            animations: [],
          },
        ],
      },
      {
        track_id: "sfx", kind: "audio", role: "sfx", order: 1,
        clips: [{
          clip_id: "auto_sfx", scene_id: null, start_frame: 0, end_frame: 30,
          source: { url, digest: sha, start_frame: 0, end_frame: 30, acoustics: { active_db_35ms: -10, energy: "high" } },
          object: { kind: "audio", object_id: "hit", gain_db: 0, duck_mode: "auto" },
          animations: [],
        }],
      },
    ],
  };
  const { input } = await videoAudioPlan(spec);
  assert.equal(input.engine_version, "rookie-four-bus-v2");
  assert.equal(input.events.length, 3);
  const [amb, dryAmb, autoSfx] = input.events;
  assert.equal(amb.bus, "foley");
  assert.equal(amb.is_ambience, true);
  assert.equal(amb.ducking, true);
  assert.equal(amb.loop, true);
  assert.equal(amb.source_in_sample, 16000);
  assert.equal(amb.source_out_sample, 64000);
  assert.equal(amb.duration_samples, 288000);
  assert.equal(amb.pan, -0.6);
  assert.equal(amb.pitch_semitones, -2);
  assert.equal(amb.tone, "muffled");
  assert.equal(amb.source_lufs, -24.5);
  assert.equal(amb.source_active_db, -19.0);
  assert.equal(amb.source_energy, "subtle");

  assert.equal(dryAmb.ducking, false);
  assert.equal(dryAmb.tone, undefined);
  assert.equal(dryAmb.pan, undefined);
  assert.equal(dryAmb.pitch_semitones, undefined);

  assert.equal(autoSfx.bus, "sfx");
  assert.equal(autoSfx.ducking, true);
  assert.equal(autoSfx.is_ambience, undefined);
  assert.equal(autoSfx.source_energy, "high");
});

test("audio-plan compiles audio.pan keyframes and spring/wiggle animations clamped to [-1, 1]", async () => {
  const sha = "e".repeat(64);
  const url = `http://127.0.0.1:${process.env.RENDER_PORT ?? 3001}/cache/${"f".repeat(40)}.wav`;
  const spec: VideoSpec = {
    family: "video", format: 1, fps: { num: 30, den: 1 }, width: 32, height: 32,
    background: "#000000", duration_frames: 6, sample_rate: 48000, fonts: [],
    provenance: { composition_id: "x", composition_version_id: "a", content_digest: sha },
    tracks: [{
      track_id: "sfx", kind: "audio", role: "sfx", order: 0,
      clips: [{
        clip_id: "pan_clip", scene_id: null, start_frame: 0, end_frame: 4,
        source: { url, digest: sha, start_frame: 0, end_frame: 4 },
        object: { kind: "audio", object_id: "whoosh", gain_db: 0 },
        animations: [{
          animation_id: "pan_sweep", target_object_id: "whoosh", target_text_part_id: null, property: "audio.pan",
          keyframes: [
            { at: 4, value: 1, easing: { kind: "hold" } },
            { at: 0, value: -1, easing: { kind: "cubic_bezier", params: [0.25, 0.1, 0.25, 1] } },
          ],
        }],
      }],
    }],
  };
  const base = (await videoAudioPlan(spec)).input;
  const event = base.events[0];
  assert.deepEqual(event.pan_automation, [
    { sample: 0, pan: -1, easing: { kind: "cubic_bezier", params: [0.25, 0.1, 0.25, 1] } },
    { sample: 6400, pan: 1, easing: { kind: "hold" } },
  ]);
  const digest = await computeAudioDigest(base);

  const panAnim = spec.tracks[0].clips[0].animations[0];
  panAnim.keyframes[0].easing = { kind: "spring", spring: { mass: 1, damping: 12, stiffness: 280, velocity: 0 } };
  panAnim.wiggle = { seed: 3, frequency: 4, amplitude: 0.5 };
  const sampledInput = (await videoAudioPlan(spec)).input;
  const sampled = sampledInput.events[0].pan_automation!;
  assert.deepEqual(sampled.map(k => k.sample), [0, 1600, 3200, 4800, 6400]);
  sampled.forEach((k, frame) => {
    assert.equal(k.easing.kind, "linear");
    assert.equal(k.pan, Math.max(-1, Math.min(1, Number(evaluateAnimation(panAnim, frame, spec.fps)))));
  });
  assert.notEqual(await computeAudioDigest(sampledInput), digest);
});
