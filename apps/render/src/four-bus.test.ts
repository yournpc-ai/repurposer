import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { AudioDigestInput, AudioEvent } from "@rookie/html-runtime-contract";
import { cachedFourBusAudio, encodeBaselineMp4, normalizeLoudness, mixFourBusAudio, muxVideoWithCachedAudio, verifyAudioWindow } from "./audio";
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
  assert.ok(elapsed < 1500, `60s four-bus cold mix took ${elapsed.toFixed(1)} ms`);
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

test("music ducks 5–6 dB during voice and returns to its dry level after the voice ends", async t => {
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
  assert.ok(db >= -6 && db <= -5);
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
