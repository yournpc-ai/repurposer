import assert from "node:assert/strict";
import test from "node:test";
import type { VideoSpec } from "@repurposer/video-spec";
import { stageVideoSpecSources } from "./index";

test("stageVideoSpecSources stages MotionBlockObject.resources[0..N] alongside clip sources and fonts", async () => {
  const stagedCalls: Array<{ url: string; digest?: string }> = [];
  const fakeStage = async (url: string, _cacheKey?: string, digest?: string) => {
    stagedCalls.push({ url, digest });
    return `http://127.0.0.1:3001/cache/${digest ?? "none"}`;
  };

  const d0 = "a".repeat(64);
  const d1 = "b".repeat(64);
  const df = "f".repeat(64);
  const spec: VideoSpec = {
    family: "video",
    format: 1,
    fps: { num: 30, den: 1 },
    width: 1920,
    height: 1080,
    background: "#070B11",
    sample_rate: 48000,
    duration_frames: 150,
    fonts: [
      {
        font_id: "noto-sans-sc",
        font_set_digest: df,
        family: "Noto Sans SC",
        weight: 700,
        format: "opentype",
        url: "https://tos.example/fonts/bold.otf",
        digest: df,
      },
    ],
    tracks: [
      {
        track_id: "trk_mg_main",
        kind: "visual",
        role: "main",
        order: 0,
        clips: [
          {
            clip_id: "clp_cta",
            start_frame: 0,
            end_frame: 150,
            scene_id: "scn_1",
            source: { url: "https://tos.example/img0.png", digest: d0 },
            object: {
              kind: "motion_block",
              object_id: "obj_cta",
              block_id: "closing_cta",
              block_version: 1,
              props: { brand_name: "OxValue.AI", tagline: "Evidence-first valuation", logo_surface: "light_pill" },
              resources: [
                { path: "media/img_0.png", url: "https://tos.example/img0.png", digest: d0, content_type: "image/png" },
                { path: "media/img_1.png", url: "https://tos.example/img1.png", digest: d1, content_type: "image/png" },
              ],
              layout: { x: 0, y: 0, width: 1920, height: 1080 },
              fit: "cover",
              transform: { x: 0, y: 0, scale: 1, rotation: 0, origin: "center" },
              opacity: 1,
            },
            animations: [],
          },
        ],
      },
    ],
    provenance: {
      composition_id: "11111111-1111-1111-1111-111111111111",
      composition_version_id: "22222222-2222-2222-2222-222222222222",
      content_digest: "c".repeat(64),
    },
  };

  const staged = await stageVideoSpecSources(spec, fakeStage);
  const clip = staged.tracks[0].clips[0];
  assert.equal(clip.object.kind, "motion_block");
  assert.equal(clip.object.resources[0].url, `http://127.0.0.1:3001/cache/${d0}`);
  assert.equal(clip.object.resources[1].url, `http://127.0.0.1:3001/cache/${d1}`);
  assert.equal(staged.fonts[0].url, `http://127.0.0.1:3001/cache/${df}`);
  assert.ok(stagedCalls.some((c) => c.url === "https://tos.example/img1.png" && c.digest === d1));
});

test("stageVideoSpecSources preserves and passes audio_override.digest for isolated sidecar verification", async () => {
  const stagedCalls: Array<{ url: string; digest?: string }> = [];
  const fakeStage = async (url: string, _cacheKey?: string, digest?: string) => {
    stagedCalls.push({ url, digest });
    return `/public/__staged__/${(digest ?? "0".repeat(40)).slice(0, 40)}.wav`;
  };

  const dVid = "1".repeat(64);
  const dWav = "2".repeat(64);
  const spec: VideoSpec = {
    family: "video",
    format: 1,
    fps: { num: 30, den: 1 },
    width: 1920,
    height: 1080,
    background: "#000000",
    sample_rate: 48000,
    duration_frames: 120,
    fonts: [],
    tracks: [
      {
        track_id: "main",
        kind: "visual",
        role: "main",
        order: 0,
        clips: [
          {
            clip_id: "clp_slow",
            start_frame: 0,
            end_frame: 120,
            scene_id: null,
            source: { url: "http://127.0.0.1:3001/cache/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.mp4", digest: dVid },
            playback_rate: 0.75,
            preserve_pitch: true,
            audio_override: {
              url: "http://127.0.0.1:3001/cache/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.wav",
              digest: dWav,
              start_frame: 0,
              end_frame: 120,
            },
            object: {
              kind: "video",
              object_id: "obj_slow",
              layout: { x: 0, y: 0, width: 1920, height: 1080 },
              fit: "cover",
              transform: { x: 0, y: 0, scale: 1, rotation: 0, origin: "center" },
              opacity: 1,
              muted: false,
              gain_db: 0,
            },
            animations: [],
          },
        ],
      },
    ],
    provenance: {
      composition_id: "11111111-1111-1111-1111-111111111111",
      composition_version_id: "22222222-2222-2222-2222-222222222222",
      content_digest: "c".repeat(64),
    },
  };

  const staged = await stageVideoSpecSources(spec, fakeStage);
  const clip = staged.tracks[0].clips[0];
  assert.equal(clip.audio_override?.digest, dWav);
  assert.ok(
    stagedCalls.some(
      (c) =>
        c.url === "http://127.0.0.1:3001/cache/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.wav" &&
        c.digest === dWav,
    ),
  );
});

test("four-bus staging leaves speed curves on the original pinned source for the audio digest", async () => {
  const spec: VideoSpec = {
    family: "video", format: 1, fps: { num: 30, den: 1 }, width: 800, height: 600, background: "#000000",
    sample_rate: 48000, duration_frames: 30, fonts: [],
    provenance: { composition_id: "test", composition_version_id: "v1", content_digest: "e".repeat(64) },
    tracks: [{ track_id: "fx", kind: "audio", role: "foley", order: 0, clips: [{
      clip_id: "fx1", start_frame: 0, end_frame: 30, scene_id: null,
      source: { url: "staged/audio.wav", digest: "f".repeat(64), start_frame: 0, end_frame: 30 },
      source_time_curve: [{ out_frame: 0, source_ticks: 0, easing: "ease_out" }, { out_frame: 30, source_ticks: 90000 }],
      object: { kind: "audio", object_id: "fx", gain_db: 0 }, animations: [],
    }] }],
  };
  const staged = await stageVideoSpecSources(spec, undefined, { prepareSpeedAudio: false });
  assert.deepEqual(staged.tracks[0].clips[0], spec.tracks[0].clips[0]);
  assert.equal(staged.tracks[0].clips[0].audio_override, undefined);
});
