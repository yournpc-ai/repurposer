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
