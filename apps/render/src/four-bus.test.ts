import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { AudioDigestInput, AudioEvent } from "@rookie/html-runtime-contract";
import { cachedFourBusAudio, encodeBaselineMp4, normalizeLoudness, mixFourBusAudio, muxVideoWithCachedAudio, verifyAudioWindow } from "./audio";
import { calibrationDb, measureFourBuses } from "./four-bus";
import { runFfmpeg, runFfprobe } from "./ffmpeg";

const roles = ["voice", "music", "sfx", "foley"] as const;
function spec(samples: number, events: AudioEvent[]): AudioDigestInput {
  return { engine_version: "four-bus-v1", sample_rate: 48000, duration_samples: samples,
    audio_buses: roles.map(bus => ({ bus, fx_chain: { version: 1, nodes: [] } })), events };
}

async function asset(dir: string, bus: AudioEvent["bus"], expression: string, seconds: number) {
  const file = path.join(dir, `${bus}.wav`);
  await runFfmpeg(["-v", "error", "-f", "lavfi", "-i", expression, "-t", String(seconds), "-ar", "48000", "-c:a", "pcm_s16le", file]);
  const digest = createHash("sha256").update(await fs.readFile(file)).digest("hex");
  const event: AudioEvent = { bus, source_sha256: digest, start_sample: 0, duration_samples: seconds * 48000,
    source_in_sample: 0, source_out_sample: seconds * 48000, gain_db: 0, fade_in_samples: 0, fade_out_samples: 0, ducking: bus === "music" };
  return { file, digest, event };
}

async function packetHashes(file: string, stream: string) {
  const { stdout } = await runFfprobe(["-v", "error", "-select_streams", stream, "-show_packets",
    "-show_data_hash", "sha256", "-show_entries", "packet=data_hash", "-of", "csv=p=0", file]);
  return stdout.match(/SHA256:[a-f0-9]{64}/g);
}

test("60s four-bus cold mix + native AAC, warm cache and packet-identical MP4 stream copy", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rookie-four-bus-"));
  t.after(() => fs.rm(dir, {recursive:true, force:true}));
  const inputs = await Promise.all([
    asset(dir, "voice", "sine=f=235:r=48000", 60), asset(dir, "music", "sine=f=1140:r=48000", 60),
    asset(dir, "sfx", "aevalsrc=0.14*sin(2*PI*5800*t)*lt(mod(t\\,1)\\,0.08):s=48000", 60),
    asset(dir, "foley", "aevalsrc=0.025*(random(0)-0.5)+0.04*sin(2*PI*63*t)|0.025*(random(1)-0.5)+0.04*sin(2*PI*66*t):s=48000", 60),
  ]);
  const samples = 60 * 48000;
  const input = spec(samples, inputs.map(i => i.event));
  const files = new Map(inputs.map(i => [i.digest, i.file]));
  const cache = path.join(dir, "cache");
  const start = performance.now();
  const cold = await cachedFourBusAudio(input, files, cache);
  const elapsed = performance.now() - start;
  t.diagnostic(`cold 60s four-track mix, native AAC and verified cache publication: ${elapsed.toFixed(1)} ms`);
  assert.equal(cold.hit, false);
  assert.ok(elapsed < 2500, `60s four-bus cold mix took ${elapsed.toFixed(1)} ms`);
  const hotStart = performance.now();
  const hot = await cachedFourBusAudio(input, new Map(), cache);
  t.diagnostic(`verified audio_digest cache hit: ${(performance.now()-hotStart).toFixed(1)} ms, digest=${hot.digest}`);
  assert.equal(hot.hit, true);
  assert.equal(hot.path, cold.path);
  const measurement = await runFfmpeg(["-i", hot.path, "-af", "loudnorm=I=-16:TP=-1.5:print_format=json", "-f", "null", "-"]);
  const metering = JSON.parse(measurement.stderr.slice(measurement.stderr.lastIndexOf("{"), measurement.stderr.lastIndexOf("}")+1));
  t.diagnostic(`decoded AAC: ${metering.input_i} LUFS, ${metering.input_tp} dBTP`);
  assert.ok(Math.abs(Number(metering.input_i)+16) <= 0.5);
  assert.ok(Number(metering.input_tp) <= -1.5);

  const video = path.join(dir,"silent.mp4"), muxed = path.join(dir,"copy.mp4");
  await runFfmpeg(["-v","error","-f","lavfi","-i","color=s=32x32:r=1:d=60","-c:v","mpeg4",video]);
  const muxStart = performance.now();
  await muxVideoWithCachedAudio(video, hot.path, muxed, samples);
  t.diagnostic(`verified copy mux: ${(performance.now()-muxStart).toFixed(1)} ms`);
  for (const [stream, source] of [["v:0", video], ["a:0",hot.path]]) {
    const before = await packetHashes(source,stream);
    assert.ok(before?.length);
    assert.deepEqual(await packetHashes(muxed,stream),before);
    t.diagnostic(`${stream}: ${before.length} packets byte-identical`);
  }
  for (const [file, ext] of [[hot.path,"m4a"], [muxed,"mp4"]]) {
    const {stdout} = await runFfprobe(["-v","error","-show_entries",
      "stream=codec_name,sample_rate,time_base,start_pts,duration_ts,channels,bit_rate","-of","json", file]);
    t.diagnostic(`ffprobe ${ext}: ${stdout.trim()}`);
    if (process.env.ROOKIE_AUDIO_EVIDENCE_DIR) {
      await fs.mkdir(process.env.ROOKIE_AUDIO_EVIDENCE_DIR,{recursive:true});
      await fs.copyFile(file, path.join(process.env.ROOKIE_AUDIO_EVIDENCE_DIR,`four-bus-60s.${ext}`));
    }
  }
  await assert.rejects(muxVideoWithCachedAudio(video,hot.path,muxed,samples+1),/zero-based 48 kHz/);
  assert.equal(await verifyAudioWindow(muxed,samples,"mux"),true);
});

test("non-multiple-of-three frame places a decoded SFX impulse on its exact sample; bus errors never publish ready",async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),"rookie-'impulse,:[x]-"));
  t.after(() => fs.rm(dir,{recursive:true,force:true}));
  const source = await asset(dir,"sfx","aevalsrc=if(eq(n\\,1000)\\,0.5\\,0):s=48000",1);
  const start = 4 * 1600;
  const input = spec(96000,[{...source.event,start_sample:start}]);
  const files = new Map([[source.digest,source.file]]);
  const audio = path.join(dir,"click.m4a"), raw = path.join(dir,"decoded.f32");
  await mixFourBusAudio(input, files, path.relative(process.cwd(), audio));
  await runFfmpeg(["-v","error","-i",audio,"-ac","1","-f","f32le",raw]);
  const pcm = await fs.readFile(raw);
  let peak = 0, at = -1;
  for(let sample = 0; sample < pcm.length/4; sample++) {
    const abs = Math.abs(pcm.readFloatLE(4*sample));
    if (abs > peak) { peak = abs; at = sample; }
  }
  t.diagnostic(`30 fps frame 4, impulse source sample 1000, decoded peak: ${at}, expected: ${start+1000}`);
  assert.ok(peak > 0);
  assert.equal(at,start+1000);
  const wrong = "0".repeat(64);
  const wrongSource = {...input, events: [{...input.events[0], source_sha256: wrong}]};
  const incomplete = path.join(dir,"rejected");
  await assert.rejects(cachedFourBusAudio(wrongSource,new Map([[wrong,source.file]]),incomplete),/pinned sha256/);
  const [failed] = await fs.readdir(incomplete);
  assert.deepEqual(await fs.readdir(path.join(incomplete,failed)),[]);

  input.audio_buses[2].fx_chain.nodes.push({type:"unknown"});
  const cache = path.join(dir,"cache");
  await assert.rejects(cachedFourBusAudio(input,files,cache),/Unsupported bus FX/);
  const [entry] = await fs.readdir(cache);
  assert.deepEqual(await fs.readdir(path.join(cache,entry)),[]);
});

test("music ducks breathably during voice and returns to its dry level after the voice ends", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rookie-duck-"));
  t.after(() => fs.rm(dir, {recursive:true, force:true}));
  const [voice,music] = await Promise.all([
    asset(dir, "voice", "sine=f=240:r=48000", 2), asset(dir, "music", "sine=f=2000:r=48000", 4),
  ]);
  const input = spec(4*48000, [music.event, { ...voice.event, start_sample:48000 }]);
  const files = new Map([[voice.digest,voice.file],[music.digest,music.file]]);
  const file = path.join(dir,"duck.m4a"), pcmPath = path.join(dir,"duck.f32");
  await mixFourBusAudio(input, files, file);
  await runFfmpeg(["-v","error","-i",file,"-ac","1","-f","f32le",pcmPath]);
  const pcm = await fs.readFile(pcmPath);
  const tone = (at: number) => {
    let cos = 0, sin = 0;
    for (let i=0;i<12000;i++) {
      const s=pcm.readFloatLE(4*(at+i)), phase=2*Math.PI*2000*i/48000;
      cos += s*Math.cos(phase);
      sin += s*Math.sin(phase);
    }
    return Math.hypot(cos,sin);
  };
  const dry = tone(12000), during = tone(72000), after = tone(178800);
  const db = 20*Math.log10(during/dry);
  t.diagnostic(`voice-triggered music attenuation: ${db.toFixed(2)} dB`);
  assert.ok(db >= -9.0 && db <= -5.5, `unexpected attenuation ${db.toFixed(2)} dB`);
  assert.ok(Math.abs(20*Math.log10(after/dry)) < 0.5);
});

test("native baseline and loudnorm retain a non-AAC-aligned MP4 presentation window", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rookie-baseline-"));
  t.after(() => fs.rm(dir,{recursive:true,force:true}));
  const input = path.join(dir,"source.mov"), output = path.join(dir,"baseline.mp4");
  await runFfmpeg(["-v","error","-f","lavfi","-i","color=s=32x32:r=30:d=2","-f","lavfi","-i",
    "sine=f=840:r=48000:d=2","-c:v","mpeg4","-c:a","pcm_s16le",input]);
  await encodeBaselineMp4(input,output);
  await verifyAudioWindow(output,96000,"baseline",{requireAudio:true});
  await normalizeLoudness(output,96000,{requireAudio:true});
  await verifyAudioWindow(output,96000,"loudnorm");
});

test("AAC true-peak ceiling survives a high crest-factor track and cubic gain automation", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rookie-peak-"));
  t.after(() => fs.rm(dir, {recursive:true,force:true}));
  const source = await asset(dir, "sfx",
    "aevalsrc=0.03*sin(2*PI*840*t)+0.9*sin(2*PI*5500*t)*lt(mod(t\\,1)\\,0.001):s=48000", 4);
  const event = {...source.event, gain_automation: [
    { sample:0, gain:0, easing:{kind:"cubic_bezier" as const,params:[0.15,0,0.75,1] as [number,number,number,number]} },
    { sample:12000, gain:1, easing:{kind:"linear" as const} },
  ]};
  const mix = path.join(dir, "peak.m4a");
  await mixFourBusAudio(spec(4*48000,[event]),new Map([[source.digest,source.file]]),mix);
  const measured = await runFfmpeg(["-i",mix,"-af","loudnorm=I=-16:TP=-1.5:print_format=json","-f","null","-"]);
  const meter = JSON.parse(measured.stderr.slice(measured.stderr.lastIndexOf("{"),measured.stderr.lastIndexOf("}")+1));
  t.diagnostic(`decoded high crest-factor master: ${meter.input_i} LUFS, ${meter.input_tp} dBTP`);
  assert.ok(Number(meter.input_tp) <= -1.5);
  assert.ok(Math.abs(Number(meter.input_i) + 16) <= 0.5);
});

test("dense per-frame gain automation survives the FFmpeg expression parser", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rookie-dense-gain-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const source = await asset(dir, "music", "sine=f=440:r=48000", 6);
  const keys = Array.from({ length: 144 }, (_, i) => ({
    sample: i * 2000, gain: i < 72 ? 0.125 : 1, easing: { kind: "hold" as const },
  }));
  const file = path.join(dir, "mix.m4a");
  await mixFourBusAudio(spec(288000, [{ ...source.event, gain_automation: keys }]),
    new Map([[source.digest, source.file]]), file);
  const pcm = path.join(dir, "mix.f32");
  await runFfmpeg(["-v", "error", "-i", file, "-ac", "1", "-f", "f32le", pcm]);
  const samples = await fs.readFile(pcm);
  function rms(at: number) {
    let power = 0;
    for (let i = at; i < at + 4800; i++) power += samples.readFloatLE(i * 4) ** 2;
    return Math.sqrt(power / 4800);
  }
  const ratio = rms(192000) / rms(48000);
  assert.ok(Math.abs(20 * Math.log10(ratio / 8)) < 0.5, `gain ratio ${ratio}`);
});


test("mixes the audio stream from a pinned MP4 as an independent clip", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rookie-video-sound-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "camera.mp4");
  await runFfmpeg(["-v", "error", "-f", "lavfi", "-i", "color=s=32x32:r=10:d=1",
    "-f", "lavfi", "-i", "sine=f=440:r=48000:d=1", "-c:v", "mpeg4", "-c:a", "aac", file]);
  const digest = createHash("sha256").update(await fs.readFile(file)).digest("hex");
  const mixed = path.join(dir, "location.m4a");
  await mixFourBusAudio(spec(48000, [{ bus: "foley", source_sha256: digest, start_sample: 0,
    duration_samples: 48000, source_in_sample: 0, source_out_sample: 48000, gain_db: 0,
    fade_in_samples: 0, fade_out_samples: 0, ducking: false }]), new Map([[digest, file]]), mixed);
  assert.ok(await verifyAudioWindow(mixed, 48000, "mux"));
  const { stderr } = await runFfmpeg(["-i", mixed, "-af", "volumedetect", "-f", "null", "-"]);
  const mean = stderr.match(/mean_volume: ([-.\d]+) dB/);
  assert.ok(mean && Number(mean[1]) > -60);
});

test("deterministic calibrationDb stages voice, music, ambience, foley and sfx energy cleanly", () => {
  const base: AudioEvent = {
    bus: "voice", source_sha256: "a".repeat(64), start_sample: 0, duration_samples: 48000,
    source_in_sample: 0, source_out_sample: 48000, gain_db: 0, fade_in_samples: 0, fade_out_samples: 0, ducking: false,
  };
  assert.equal(calibrationDb(base, true), 0);
  assert.equal(calibrationDb({ ...base, source_lufs: -22 }, true), 6);
  assert.equal(calibrationDb({ ...base, source_lufs: -40 }, true), 9); // clamped
  assert.equal(calibrationDb({ ...base, source_lufs: -2 }, true), -9); // clamped
  assert.equal(calibrationDb({ ...base, bus: "music", source_lufs: -14 }, true), -20);
  assert.equal(calibrationDb({ ...base, bus: "music", source_lufs: -14 }, false), -2);
  assert.equal(calibrationDb({ ...base, bus: "foley", is_ambience: true, source_lufs: -20 }, true), -14);
  assert.equal(calibrationDb({ ...base, bus: "foley", source_lufs: -20 }, false), -2);
  assert.equal(calibrationDb({ ...base, bus: "sfx", source_active_db: -10, source_energy: "high" }, true), -14);
  assert.equal(calibrationDb({ ...base, bus: "sfx", source_active_db: -10, source_energy: "subtle" }, true), -21);
  assert.equal(calibrationDb({ ...base, bus: "sfx", source_active_db: -10, source_energy: "medium" }, false), -8);
});

test("seamless loop, pitch_semitones, tone, pan and ambience ducking execute cleanly in FFmpeg", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rookie-v2-fx-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const [amb, hit, voice] = await Promise.all([
    asset(dir, "foley", "sine=f=440:r=48000", 1),
    asset(dir, "sfx", "sine=f=1000:r=48000", 0.4),
    asset(dir, "voice", "sine=f=240:r=48000", 1),
  ]);
  // 1) Crossfaded loop of 1s source across 3s, hard-panned left, muffled tone, +3 semitones.
  const outLoop = path.join(dir, "loop.m4a");
  await mixFourBusAudio(spec(3 * 48000, [{
    ...amb.event,
    duration_samples: 3 * 48000,
    loop: true,
    pan: -1,
    tone: "muffled",
    pitch_semitones: 3,
    is_ambience: true,
  }]), new Map([[amb.digest, amb.file]]), outLoop);
  assert.ok(await verifyAudioWindow(outLoop, 3 * 48000, "mux"));
  const pcmLoop = path.join(dir, "loop.f32");
  await runFfmpeg(["-v", "error", "-i", outLoop, "-f", "f32le", pcmLoop]);
  const buf = await fs.readFile(pcmLoop);
  let leftPow = 0, rightPow = 0;
  for (let i = 2 * 48000; i < 2 * 48000 + 24000; i++) {
    leftPow += buf.readFloatLE(i * 8) ** 2;
    rightPow += buf.readFloatLE(i * 8 + 4) ** 2;
  }
  assert.ok(leftPow > 10, `expected audible looped tail on left channel, got ${leftPow}`);
  assert.ok(rightPow / leftPow < 1e-3, `expected hard left pan, got R/L=${rightPow / leftPow}`);

  // 2) Short loop (< 24000 samples) + telephone/warm/crisp tones + ambience ducking with voice.
  const outShort = path.join(dir, "short.m4a");
  await mixFourBusAudio(spec(2 * 48000, [
    { ...hit.event, duration_samples: 2 * 48000, source_out_sample: 19200, loop: true, tone: "telephone", pan: 1 },
    { ...amb.event, duration_samples: 2 * 48000, ducking: true, tone: "warm", is_ambience: true },
    { ...voice.event, start_sample: 24000, tone: "crisp" },
  ]), new Map([[hit.digest, hit.file], [amb.digest, amb.file], [voice.digest, voice.file]]), outShort);
  assert.ok(await verifyAudioWindow(outShort, 2 * 48000, "mux"));
});

test("measureFourBuses returns structured masking diagnostics and health metrics", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rookie-measure-v2-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const [voice, music] = await Promise.all([
    asset(dir, "voice", "sine=f=300:r=48000", 2),
    asset(dir, "music", "sine=f=1200:r=48000", 2),
  ]);
  const work = path.join(dir, "work");
  await fs.mkdir(work, { recursive: true });
  const input = spec(2 * 48000, [
    voice.event,
    { ...music.event, gain_db: 0, ducking: false },
  ]);
  const report = await measureFourBuses(input, new Map([[voice.digest, voice.file], [music.digest, music.file]]), work);
  assert.ok(report.buses.voice.integrated_lufs !== null);
  assert.ok(report.buses.music.integrated_lufs !== null);
  const musicDiag = report.masking.find(m => m.bus === "music");
  assert.ok(musicDiag, "expected music masking diagnostic");
  assert.equal(musicDiag.severity, "error");
  assert.equal(musicDiag.code, "severe_voice_masking");
  assert.equal(typeof musicDiag.p50_lu, "number");
  assert.equal(typeof musicDiag.p90_lu, "number");
  assert.equal(typeof report.health.bus_snr.music, "number");
  assert.equal(typeof report.health.midband_clash_lu, "number");
  assert.equal(report.health.loudness_arc_10.length, 10);
  assert.equal(typeof report.health.max_silence_gap_s, "number");
  assert.equal(report.health.abrupt_ending, true);
});

test("pan_automation sweeps stereo energy cleanly from left (-1) to right (+1)", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rookie-pan-auto-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const src = await asset(dir, "sfx", "sine=f=1000:r=48000", 2);
  const file = path.join(dir, "pan-sweep.m4a"), pcmPath = path.join(dir, "pan-sweep.f32");
  const event: AudioEvent = {
    ...src.event,
    pan_automation: [
      { sample: 0, pan: -1, easing: { kind: "linear" } },
      { sample: 96000, pan: 1, easing: { kind: "linear" } },
    ],
  };
  await mixFourBusAudio(spec(96000, [event]), new Map([[src.digest, src.file]]), file);
  await runFfmpeg(["-v", "error", "-i", file, "-f", "f32le", pcmPath]);
  const pcm = await fs.readFile(pcmPath);
  const lrRms = (start: number, count: number) => {
    let l = 0, r = 0;
    for (let i = start; i < start + count; i++) {
      l += pcm.readFloatLE(i * 8) ** 2;
      r += pcm.readFloatLE(i * 8 + 4) ** 2;
    }
    return { l: Math.sqrt(l / count), r: Math.sqrt(r / count) };
  };
  const first = lrRms(0, 24000);
  const second = lrRms(72000, 24000);
  t.diagnostic(`pan sweep first L=${first.l.toFixed(4)} R=${first.r.toFixed(4)}, second L=${second.l.toFixed(4)} R=${second.r.toFixed(4)}`);
  assert.ok(first.l > first.r * 1.8, `expected left dominance in first quarter, got L=${first.l} R=${first.r}`);
  assert.ok(second.r > second.l * 1.8, `expected right dominance in last quarter, got L=${second.l} R=${second.r}`);

  // Dense per-frame hold/cubic_bezier pan automation must also parse cleanly.
  const denseFile = path.join(dir, "pan-dense.m4a"), densePcm = path.join(dir, "pan-dense.f32");
  const denseKeys = Array.from({ length: 60 }, (_, i) => ({
    sample: i * 1600,
    pan: i < 30 ? -1 : 1,
    easing: { kind: "hold" as const },
  }));
  await mixFourBusAudio(spec(96000, [{ ...src.event, pan_automation: denseKeys }]), new Map([[src.digest, src.file]]), denseFile);
  await runFfmpeg(["-v", "error", "-i", denseFile, "-f", "f32le", densePcm]);
  const dBuf = await fs.readFile(densePcm);
  let fl = 0, fr = 0, sl = 0, sr = 0;
  for (let i = 4800; i < 40000; i++) { fl += dBuf.readFloatLE(i * 8) ** 2; fr += dBuf.readFloatLE(i * 8 + 4) ** 2; }
  for (let i = 52800; i < 88000; i++) { sl += dBuf.readFloatLE(i * 8) ** 2; sr += dBuf.readFloatLE(i * 8 + 4) ** 2; }
  assert.ok(fr / fl < 1e-3, `expected hard left in first half, got R/L=${fr / fl}`);
  assert.ok(sl / sr < 1e-3, `expected hard right in second half, got L/R=${sl / sr}`);
});

test("dynamic multiband vocal-pocket ducking attenuates 1 kHz mid more than 120 Hz bass and recovers during silence", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rookie-multiband-duck-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const [voice, music] = await Promise.all([
    asset(dir, "voice", "sine=f=240:r=48000", 2),
    asset(dir, "music", "aevalsrc=0.4*sin(2*PI*120*t)+0.4*sin(2*PI*1000*t):s=48000", 4),
  ]);
  const input = spec(4 * 48000, [music.event, { ...voice.event, start_sample: 48000 }]);
  const file = path.join(dir, "mb-duck.m4a"), pcmPath = path.join(dir, "mb-duck.f32");
  await mixFourBusAudio(input, new Map([[voice.digest, voice.file], [music.digest, music.file]]), file);
  await runFfmpeg(["-v", "error", "-i", file, "-ac", "1", "-f", "f32le", pcmPath]);
  const pcm = await fs.readFile(pcmPath);
  const mag = (freq: number, at: number, count = 24000) => {
    let cos = 0, sin = 0;
    for (let i = 0; i < count; i++) {
      const s = pcm.readFloatLE(4 * (at + i));
      const phase = 2 * Math.PI * freq * i / 48000;
      cos += s * Math.cos(phase);
      sin += s * Math.sin(phase);
    }
    return Math.hypot(cos, sin);
  };
  const bassDry = mag(120, 12000), bassDuring = mag(120, 72000), bassAfter = mag(120, 168000);
  const midDry = mag(1000, 12000), midDuring = mag(1000, 72000), midAfter = mag(1000, 168000);
  const bassDuckDb = 20 * Math.log10(bassDuring / bassDry);
  const midDuckDb = 20 * Math.log10(midDuring / midDry);
  const bassRecDb = 20 * Math.log10(bassAfter / bassDry);
  const midRecDb = 20 * Math.log10(midAfter / midDry);
  t.diagnostic(`multiband duck: 120Hz=${bassDuckDb.toFixed(2)} dB (rec ${bassRecDb.toFixed(2)} dB), 1kHz=${midDuckDb.toFixed(2)} dB (rec ${midRecDb.toFixed(2)} dB)`);
  assert.ok(midDuckDb < bassDuckDb - 2.0, `expected 1 kHz mid (${midDuckDb.toFixed(2)} dB) to duck >2 dB more than 120 Hz bass (${bassDuckDb.toFixed(2)} dB)`);
  assert.ok(Math.abs(bassRecDb) < 0.5, `expected bass to recover to ~0 dB, got ${bassRecDb.toFixed(2)} dB`);
  assert.ok(Math.abs(midRecDb) < 0.5, `expected mid to recover to ~0 dB, got ${midRecDb.toFixed(2)} dB`);
});

test("calibrationDb accounts for high-dynamic music peaks under voice and ignores peaks without voice", () => {
  const base: AudioEvent = {
    bus: "music",
    source_sha256: "a".repeat(64),
    start_sample: 0,
    duration_samples: 48000,
    source_in_sample: 0,
    source_out_sample: 48000,
    gain_db: 0,
    fade_in_samples: 0,
    fade_out_samples: 0,
    ducking: true,
    source_lufs: -18,
    source_active_db: -6,
  };
  // With voice: eff = max(-18, -6 - 6) = -12, target = -34 => -22 dB
  assert.equal(calibrationDb(base, true), -22);
  // Without voice: eff = lufs = -18, target = -16 => +2 dB
  assert.equal(calibrationDb(base, false), 2);
});

test("vacuum_windows carves exact full_vacuum, hard_stop_keep_tail, and lpf_dive pockets and reports measured drops", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rookie-vacuum-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const music = await asset(dir, "music", "aevalsrc=0.35*sin(2*PI*220*t)+0.35*sin(2*PI*1400*t):s=48000", 5);
  const input = spec(5 * 48000, [{
    ...music.event,
    vacuum_windows: [
      { start_sample: 48000, end_sample: 72000, mode: "full_vacuum" },                      // 1.0 - 1.5s
      { start_sample: 120000, end_sample: 144000, mode: "hard_stop_keep_tail", tail_ms: 200 }, // 2.5 - 3.0s
      { start_sample: 168000, end_sample: 192000, mode: "lpf_dive" },                       // 3.5 - 4.0s
    ],
  }]);
  const sources = new Map([[music.digest, music.file]]);
  const file = path.join(dir, "vac.m4a"), pcmPath = path.join(dir, "vac.f32");
  await mixFourBusAudio(input, sources, file);
  await runFfmpeg(["-v", "error", "-i", file, "-ac", "1", "-f", "f32le", pcmPath]);
  const pcm = await fs.readFile(pcmPath);
  const rmsDb = (s0: number, s1: number) => {
    const a = Math.round(s0 * 48000), b = Math.round(s1 * 48000);
    let sum = 0;
    for (let i = a; i < b; i++) {
      const v = pcm.readFloatLE(4 * i);
      sum += v * v;
    }
    return 20 * Math.log10(Math.sqrt(sum / Math.max(1, b - a) + 1e-12));
  };
  const baseDb = rmsDb(0.2, 0.8);
  const fullVacDb = rmsDb(1.08, 1.42);
  const tailVacDb = rmsDb(2.58, 2.92);
  const recDb = rmsDb(1.7, 2.2);
  t.diagnostic(`vacuum RMS: base=${baseDb.toFixed(1)}dB, full=${fullVacDb.toFixed(1)}dB, tail=${tailVacDb.toFixed(1)}dB, rec=${recDb.toFixed(1)}dB`);
  assert.ok(fullVacDb < baseDb - 28, `expected full_vacuum (${fullVacDb.toFixed(1)}) to drop >28 dB below ${baseDb.toFixed(1)}`);
  assert.ok(tailVacDb < baseDb - 4, `expected hard_stop_keep_tail (${tailVacDb.toFixed(1)}) to attenuate below ${baseDb.toFixed(1)}`);
  assert.ok(Math.abs(recDb - baseDb) < 1.5, `expected post-vacuum recovery (${recDb.toFixed(1)}) near baseline (${baseDb.toFixed(1)})`);

  const work = path.join(dir, "meter");
  await fs.mkdir(work);
  const measured = await measureFourBuses(input, sources, work);
  assert.equal(measured.health.vacuum_windows_measured?.length, 3);
  assert.ok((measured.health.vacuum_windows_measured?.[0].drop_lu ?? 0) < -6);
});

test("zero-head-shift seamless loop preserves sample-0 beat phase and equal-power fades attenuate logarithmically", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rookie-loop-phase-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  // 1) Impulse at sample 1000 in a 1s clip looped over 2.5s:
  //    Peak #1 must land at exact sample 1000 (0ms head shift!), Peak #2 at 1000 + (48000 - 7200) = 41800.
  const imp = await asset(dir, "music", "aevalsrc=if(eq(n\\,1000)\\,0.8\\,0):s=48000", 1);
  const loopOut = path.join(dir, "loop-phase.m4a"), loopPcm = path.join(dir, "loop-phase.f32");
  await mixFourBusAudio(
    spec(120000, [{ ...imp.event, duration_samples: 120000, loop: true, ducking: false }]),
    new Map([[imp.digest, imp.file]]),
    loopOut,
  );
  await runFfmpeg(["-v", "error", "-i", loopOut, "-ac", "1", "-f", "f32le", loopPcm]);
  const lpcm = await fs.readFile(loopPcm);
  const findPeak = (from: number, to: number) => {
    let best = 0, at = from;
    for (let i = from; i < to; i++) {
      const a = Math.abs(lpcm.readFloatLE(i * 4));
      if (a > best) { best = a; at = i; }
    }
    return { at, best };
  };
  const p1 = findPeak(0, 20000);
  const p2 = findPeak(35000, 50000);
  t.diagnostic(`zero-shift loop peaks: p1=${p1.at} (expected 1000), p2=${p2.at} (expected 41800)`);
  assert.ok(Math.abs(p1.at - 1000) <= 4, `expected first peak at sample 1000, got ${p1.at}`);
  assert.ok(Math.abs(p2.at - 41800) <= 4, `expected second peak at sample 41800, got ${p2.at}`);

  // 2) Equal-power qsin fade-in + iqsin logarithmic fade-out coexist cleanly with gain_automation.
  const fadeDir = path.join(dir, "fade");
  await fs.mkdir(fadeDir);
  const tone = await asset(fadeDir, "music", "sine=f=440:r=48000", 4);
  const fadeOutFile = path.join(dir, "eqfade.m4a"), fadePcm = path.join(dir, "eqfade.f32");
  await mixFourBusAudio(
    spec(4 * 48000, [{
      ...tone.event,
      ducking: false,
      fade_in_samples: 48000,
      fade_out_samples: 96000, // 2.0s..4.0s
    }]),
    new Map([[tone.digest, tone.file]]),
    fadeOutFile,
  );
  await runFfmpeg(["-v", "error", "-i", fadeOutFile, "-ac", "1", "-f", "f32le", fadePcm]);
  const fpcm = await fs.readFile(fadePcm);
  const rms = (s0: number, s1: number) => {
    let sum = 0;
    const a = Math.round(s0 * 48000), b = Math.round(s1 * 48000);
    for (let i = a; i < b; i++) sum += fpcm.readFloatLE(i * 4) ** 2;
    return Math.sqrt(sum / Math.max(1, b - a));
  };
  const full = rms(1.2, 1.8);
  const midFadeOut = rms(2.9, 3.1); // exact midpoint of 2s..4s fade-out
  const ratioDb = 20 * Math.log10(midFadeOut / full);
  t.diagnostic(`iqsin fade-out midpoint attenuation: ${ratioDb.toFixed(2)} dB (linear would be -6.0 dB)`);
  assert.ok(ratioDb < -8.0, `expected logarithmic iqsin midpoint <-8 dB, got ${ratioDb.toFixed(2)} dB`);
});
