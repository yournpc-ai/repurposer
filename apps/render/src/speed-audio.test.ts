import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { evaluateSourceTicksAtFrame, type SourceTimeMapping } from "@repurposer/video-spec";
import { runFfmpeg, runFfprobe } from "./ffmpeg";
import { renderSpeedAudioWav } from "./speed-audio";

test("real speed audio follows non-linear 90 kHz source PTS, inserts silence on holds and stays sample-exact", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "source-ramp-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const input = path.join(dir, "source.wav");
  await runFfmpeg(["-v", "error", "-f", "lavfi", "-i",
    "aevalsrc=if(between(t\\,0.47\\,0.68)+gt(t\\,1.1)\\,0.4*sin(2*PI*330*t)\\,0):s=48000:d=2",
    "-c:a", "pcm_s16le", input]);
  const fps = { num: 30_000, den: 1001 };
  const sampleAt = (frame: number) => Math.round(frame * 48000 * fps.den / fps.num);
  const mapping: SourceTimeMapping = {
    fps, source_start_ticks: 22500,
    source_time_curve: [{ out_frame: 0, source_ticks: 22500, easing: "ease_in" },
      { out_frame: 30, source_ticks: 112500 }, { out_frame: 36, source_ticks: 112500 },
      { out_frame: 51, source_ticks: 157500 }],
  };
  for (const [name, sourceMapping, pitch, frames] of [
    ["curve", mapping, true, 51], ["curve-shift", mapping, false, 51],
    ["constant", { fps, source_start_ticks: 22500, playback_rate: 0.5 }, true, 45],
  ] as const) {
    const output = path.join(dir, name + ".wav");
    assert.equal(await renderSpeedAudioWav(input, output,
      { mapping: sourceMapping, outputFrames: frames, sourceEndTicks: 157500, preservePitch: pitch }), true);
    const probe = await runFfprobe(["-v", "error", "-select_streams", "a:0", "-show_entries",
      "stream=duration_ts,sample_rate,channels", "-of", "json", output]);
    const [stream] = JSON.parse(probe.stdout).streams;
    assert.deepEqual(stream, { channels: 2, sample_rate: "48000", duration_ts: sampleAt(frames) });
    const raw = path.join(dir, name + ".s16");
    await runFfmpeg(["-v", "error", "-i", output, "-f", "s16le", "-c:a", "pcm_s16le", raw]);
    const pcm = await fs.readFile(raw);
    const rms = (fromFrame: number, endFrame: number) => {
      const start = sampleAt(fromFrame), end = sampleAt(endFrame);
      let sum = 0;
      for (let i = start; i < end; ++i) sum += pcm.readInt16LE(i * 4) ** 2;
      return Math.sqrt(sum / (end - start));
    };
    assert.ok(rms(15, 17) > 3000, `${name}: missing source pulse near the curve's interior PTS`);
    assert.ok(rms(2, 3) < 4, `${name}: source pulse advanced`);
    if (name !== "constant") {
      assert.ok(rms(21, 22) < 4, `${name}: source pulse late`);
      assert.ok(rms(30, 36) < 4, `${name}: non-silent freeze`);
      assert.ok(rms(40, 48) > 3000, `${name}: post-hold segment missing`);
    }
    t.diagnostic(`${name}: ${stream.duration_ts} samples, 48 kHz stereo, interior RMS ${rms(15, 17).toFixed(1)}`);
  }
});

test("8 kHz source retains pitch below 0.25x and crosses nonlinear tempo cuts without PCM discontinuities", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "slow-ramp-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const input = path.join(dir, "8k.wav");
  await runFfmpeg(["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=8000:duration=0.85", input]);
  // 800 source samples drive 1.6 s at 1/16x. The following nonlinear eighth-second
  // source window creates neighboring atempo instances with different phases.
  const mapping: SourceTimeMapping = {
    fps: { num: 30, den: 1 }, source_start_ticks: 36000,
    source_time_curve: [
      { out_frame: 0, source_ticks: 36000 }, { out_frame: 48, source_ticks: 45000, easing: "ease_in_out" },
      { out_frame: 60, source_ticks: 56250 },
    ],
  };
  const wav = path.join(dir, "slow.wav");
  const options = { outputFrames: 60, sourceEndTicks: 56250, preservePitch: true };
  await renderSpeedAudioWav(input, wav, { ...options, mapping });
  const raw = path.join(dir, "slow.s16");
  await runFfmpeg(["-v", "error", "-i", wav, "-f", "s16le", raw]);
  const pcm = await fs.readFile(raw);
  assert.equal(pcm.length, 96000 * 4);
  const left = (sample: number) => pcm.readInt16LE(sample * 4);
  let crossings = 0;
  for (let i = 4800; i < 48000; ++i) if (left(i) < 0 && left(i + 1) >= 0) crossings++;
  const hz = crossings / 0.9;
  assert.ok(Math.abs(hz - 440) < 4, `8 kHz input, 1/16x pitch: ${hz} Hz`);
  let maxJump = 0;
  for (let i = 47 * 1600; i < 59 * 1600; i++) maxJump = Math.max(maxJump, Math.abs(left(i + 1) - left(i)));
  t.diagnostic(`1/16x frequency ${hz.toFixed(1)} Hz, worst moving-sine step ${maxJump} PCM counts`);
  assert.ok(maxJump < 450, `tempo-cut discontinuity: ${maxJump}`);

  const frozen = path.join(dir, "hold.wav");
  await renderSpeedAudioWav(input, frozen, {
    ...options, sourceEndTicks: 36000, mapping: { ...mapping,
      source_time_curve: [{ out_frame: 0, source_ticks: 36000 }, { out_frame: 60, source_ticks: 36000 }] },
  });
  const silence = path.join(dir, "hold.s16");
  await runFfmpeg(["-v", "error", "-i", frozen, "-f", "s16le", silence]);
  const hold = await fs.readFile(silence);
  assert.equal(hold.length, 96000 * 4);
  assert.equal(hold.some(byte => byte !== 0), false);
});

test("a source transient matches its evaluated output sample on resampling and quantizes to the same frame under WSOLA", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ramp-pts-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const mapping: SourceTimeMapping = { fps: { num: 30000, den: 1001 }, source_start_ticks: 4500,
    source_time_curve: [{ out_frame: 0, source_ticks: 4500, easing: [0.42, 0, 1, 1] },
      { out_frame: 30, source_ticks: 94500 }] };
  const landmarkFrame = 17;
  const inputSample = Math.round(evaluateSourceTicksAtFrame(mapping, landmarkFrame) * 48000 / 90000);
  const expectedSample = Math.round(landmarkFrame * 48000 * mapping.fps.den / mapping.fps.num);
  const input = path.join(dir, "landmark.wav");
  await runFfmpeg(["-v", "error", "-f", "lavfi", "-i", `aevalsrc=eq(n\\,${inputSample}):s=48000:d=1.1`, input]);
  for (const preservePitch of [false, true]) {
    const wav = path.join(dir, `landmark-${preservePitch}.wav`);
    await renderSpeedAudioWav(input, wav, { mapping, outputFrames: 30, preservePitch, sourceEndTicks: 94500 });
    const out = path.join(dir, `landmark-${preservePitch}.s16`);
    await runFfmpeg(["-v", "error", "-i", wav, "-f", "s16le", out]);
    const pcm = await fs.readFile(out);
    let peak = 0, observedSample = -1;
    for (let i = 0; i < pcm.length / 4; ++i) {
      const amplitude = Math.abs(pcm.readInt16LE(i * 4));
      if (amplitude > peak) { peak = amplitude; observedSample = i; }
    }
    t.diagnostic(`landmark frame ${landmarkFrame}, preservePitch=${preservePitch}, expected ${expectedSample}, observed ${observedSample}, peak ${peak}`);
    assert.ok(peak > 8000, "source landmark disappeared");
    if (preservePitch) assert.equal(Math.round(observedSample * mapping.fps.num / (48000 * mapping.fps.den)), landmarkFrame);
    else assert.ok(Math.abs(observedSample - expectedSample) <= 1, "source landmark missed its sample");
  }
});
