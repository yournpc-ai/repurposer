import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  audioDigestInputSchema, computeAudioDigest, type AudioBusGroup, type AudioDigestInput, type AudioEvent,
} from "@rookie/html-runtime-contract";
import { SOURCE_TICKS_PER_SECOND } from "@rookie/video-spec";

import { aacOutput, runFfmpeg, verifyAudioWindow } from "./ffmpeg";
import { verifyDigest } from "./stage";
import { renderSpeedAudioWav } from "./speed-audio";

type Files = ReadonlyMap<string, string>;
const stereoFormat = "aformat=sample_fmts=fltp:channel_layouts=stereo";
const cacheDirectory = path.join(os.tmpdir(), "repurposer-four-bus-audio");
const inFlight = new Map<string, Promise<void>>();

export function busFilters({ fx_chain }: AudioBusGroup): string[] {
  return fx_chain.nodes.filter(n => n.enabled !== false).map(({ type, params = {} }) => {
    // Only numeric, named FFmpeg controls may cross the manifest boundary.
    const fields: Record<string, string[]> = {
      highpass: ["frequency"], lowpass: ["frequency"], equalizer: ["frequency", "width", "gain"],
      acompressor: ["threshold", "ratio", "attack", "release", "makeup", "mix"], volume: ["volume"],
    };
    if (!Object.hasOwn(fields, type)) throw new Error(`Unsupported bus FX node: ${type}`);
    const options = Object.entries(params).map(([name, value]) => {
      if (!fields[type].includes(name) || typeof value !== "number" || !Number.isFinite(value))
        throw new Error(`Invalid numeric bus FX control: ${type}.${name}`);
      return `${name}=${value}`;
    });
    return options.length ? `${type}=${options.join(":")}` : type;
  });
}

function gainFilter(event: AudioEvent) {
  const keys = event.gain_automation;
  if (!keys) return `volume=${event.gain_db}dB`;
  const segments = keys.map((from, i) => {
    const to = keys[i + 1];
    if (!to || from.easing.kind === "hold") return String(from.gain);
    let p = `(n-${from.sample})/${to.sample - from.sample}`;
    if (from.easing.kind === "cubic_bezier") {
      const [x1, y1, x2, y2] = from.easing.params;
      const bezier = (a: number, b: number, t: string) =>
        `((${1 - 3 * b + 3 * a}*${t}+${3 * b - 6 * a})*${t}+${3 * a})*${t}`;
      p = `(st(1,root(${bezier(x1, x2, "ld(0)")}-${p},1));${bezier(y1, y2, "ld(1)")})`;
    }
    return `(${from.gain}+(${to.gain - from.gain})*(${p}))`;
  });
  // A long chain of nested ifs exceeds libavutil's expression parser depth.
  const selectSegment = (first: number, last: number): string => {
    if (first === last) return segments[first];
    const mid = Math.ceil((first + last) / 2);
    return `if(lt(n,${keys[mid].sample}),${selectSegment(first, mid - 1)},${selectSegment(mid, last)})`;
  };
  const expr = selectSegment(0, keys.length - 1);
  // As in video-spec, a keyframe owns the outgoing segment, with constant extrapolation.
  return `aeval=exprs='val(ch)*${10 ** (event.gain_db / 20)}*if(lt(n,${keys[0].sample}),${keys[0].gain},${expr})':c=stereo,${stereoFormat}`;
}

type MixInput = { path: string; offset: number; end: number };

async function eventInput(event: AudioEvent, source: string, index: number, work: string): Promise<MixInput> {
  if (!event.source_time_curve && (event.playback_rate ?? 1) === 1)
    return { path: source, offset: event.source_in_sample, end: event.source_out_sample };
  const cooked = path.join(work, `speed-${index}.wav`);
  const ticks = (sample: number) => Math.round(sample * SOURCE_TICKS_PER_SECOND / 48000);
  const ok = await renderSpeedAudioWav(source, cooked, {
    mapping: {
      fps: { num: 48000, den: 1 }, source_start_ticks: ticks(event.source_in_sample), playback_rate: event.playback_rate,
      source_time_curve: event.source_time_curve?.map(p => ({ out_frame: p.out_sample, source_ticks: ticks(p.source_sample), easing: p.easing })),
    },
    preservePitch: event.preserve_pitch ?? true, outputFrames: event.duration_samples, sourceEndTicks: ticks(event.source_out_sample),
  });
  if (!ok) throw new Error(`No audio stream in source ${event.source_sha256}`);
  return { path: cooked, offset: 0, end: event.duration_samples };
}

/** Stream the ordered, individually placed events into a single 48 kHz stereo graph. */
function mixGraph(input: AudioDigestInput, streams: MixInput[], meterBuses = false) {
  const graph: string[] = [];
  const expected = input.duration_samples;
  const channels = { voice: [] as string[], music: [] as string[], dryMusic: [] as string[], sfx: [] as string[], foley: [] as string[] };
  input.events.forEach((event, i) => {
    const { offset, end } = streams[i];
    const filters = ["aresample=48000", stereoFormat,
      `atrim=start_sample=${offset}:end_sample=${end}`, "asetpts=N/SR/TB", `atrim=end_sample=${event.duration_samples}`,
      gainFilter(event)];
    if (event.fade_in_samples) filters.push(`afade=t=in:ss=0:ns=${event.fade_in_samples}`);
    if (event.fade_out_samples) filters.push(`afade=t=out:ss=${event.duration_samples-event.fade_out_samples}:ns=${event.fade_out_samples}`);
    filters.push(`adelay=${event.start_sample}S:all=1`);
    // Pull from local sources in the graph. Independent CLI demux queues can stall
    // at EOF when the voice split feeds both sidechaincompress and the final amix.
    graph.push(`amovie=source-${i}:streams=a\\\\:0:dec_threads=1,${filters.join(",")}[e${i}]`);
    channels[event.bus === "music" && !event.ducking ? "dryMusic" : event.bus].push(`e${i}`);
  });
  function combine(labels: string[], filters: string[], out: string) {
    if (!labels.length) return;
    if (labels.length > 1) filters.unshift(`amix=inputs=${labels.length}:normalize=0`);
    graph.push(`${labels.map(l => `[${l}]`).join("")}${filters.join(",") || "anull"}[${out}]`);
  }

  const fx = Object.fromEntries(input.audio_buses.map(bus => [bus.bus, busFilters(bus)]));
  const duck = channels.voice.length > 0 && channels.music.length > 0;
  combine(channels.voice, ["highpass=f=80", "acompressor=threshold=0.125:ratio=3:attack=10:release=120", ...fx.voice], "voice");
  if (duck) {
    graph.push(`[voice]asplit[vout][key];[key]apad=whole_len=${expected}[keypad]`);
    combine(channels.music, ["equalizer=f=1160:t=h:w=580:g=-2.5"], "carved");
    // The 48% wet mix bounds sustained attenuation to 5.7 dB.
    graph.push("[carved][keypad]sidechaincompress=threshold=0.001:ratio=20:attack=10:release=180:mix=0.48[ducked]");
  }
  const music = [...channels.dryMusic, ...(duck ? ["ducked"] : channels.music)];
  combine(music, fx.music, "music");
  combine(channels.sfx, fx.sfx, "sfx");
  combine(channels.foley, fx.foley, "foley");
  const buses = [
    ...(channels.voice.length ? [duck ? "vout" : "voice"] : []), ...(music.length ? ["music"] : []),
    ...(channels.sfx.length ? ["sfx"] : []), ...(channels.foley.length ? ["foley"] : []),
  ];
  if (meterBuses) {
    for (const [i, label] of buses.entries()) {
      const bus = label === "vout" ? "voice" : label;
      graph.push(`[${label}]apad=pad_len=4800,ebur128=metadata=1:peak=sample,ametadata=print:file=${bus}.meter[m${i}]`);
      buses[i] = "m" + i;
    }
  }
  if (!buses.length) {
    graph.push("anullsrc=r=48000:cl=stereo[zero]");
    buses.push("zero");
  }
  combine(buses, [`apad=whole_len=${expected}`, `atrim=end_sample=${expected}`, "asetpts=N/SR/TB", stereoFormat], "mix");
  return graph.join(";");
}

function readMeter(stderr: string) {
  const summary = stderr.slice(stderr.lastIndexOf("Summary:"));
  const i = /\bI:\s+(-?\d+(?:\.\d+)?) LUFS/.exec(summary);
  const peak = /Peak:\s+(-inf|-?\d+(?:\.\d+)?) dBFS/.exec(summary);
  if (!i || !peak) throw new Error("FFmpeg ebur128 did not report integrated loudness and peak");
  return { lufs: Number(i[1]), peak: peak[1] === "-inf" ? -Infinity : Number(peak[1]) };
}

async function stageMixInputs(spec: AudioDigestInput, sources: Files, work: string) {
  const streams: MixInput[] = [];
  const verified = new Set<string>();
  for (const [i, event] of spec.events.entries()) {
    const file = sources.get(event.source_sha256);
    if (!file) throw new Error(`Missing staged audio source ${event.source_sha256}`);
    if (!verified.has(event.source_sha256)) {
      await verifyDigest(file, event.source_sha256);
      verified.add(event.source_sha256);
    }
    const stream = await eventInput(event, file, i, work);
    // A generated basename keeps every real path out of the filter language.
    const alias = path.join(work, `source-${i}`);
    await fs.link(stream.path, alias).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== "EXDEV") throw err;
      return fs.copyFile(stream.path, alias, fs.constants.COPYFILE_FICLONE);
    });
    streams.push(stream);
  }
  return streams;
}

export async function measureFourBuses(input: AudioDigestInput, sources: Files, work: string) {
  const streams = await stageMixInputs(input, sources, work);
  const graph = mixGraph(input, streams, true);
  const script = path.join(work, "review.ffgraph");
  await fs.writeFile(script, graph);
  await runFfmpeg(["-v", "error", "-filter_complex_threads", "1", "-filter_complex_script", script,
    "-map", "[mix]", "-f", "null", "-"], work);
  const levels = new Map<string, number[]>();
  const buses: Record<string, {integrated_lufs: number | null; peak_dbfs: number | null}> = {};
  for (const {bus} of input.audio_buses) {
    let integrated: number | null = null, peak: number | null = null;
    if (input.events.some(event => event.bus === bus)) {
      const meter = await fs.readFile(path.join(work, bus + ".meter"), "utf8");
      const values = (field: string) => [...meter.matchAll(new RegExp("^lavfi\\.r128\\." + field + "=([^\n]+)", "gm"))]
        .map(match => Number(match[1]));
      const momentary = values("M"), loudness = values("I"), peaks = values("sample_peak");
      // EBU R128 emits metadata every 100ms. Pad short events so the partial final block is metered.
      if (!momentary.length || !peaks.length || !loudness.length) throw new Error("Missing audio bus measurements");
      levels.set(bus, momentary);
      integrated = loudness.at(-1)!;
      const max = Math.max(...peaks);
      peak = max > 0 ? 20 * Math.log10(max) : null;
    }
    buses[bus] = {integrated_lufs: integrated, peak_dbfs: peak};
  }
  const masking = [];
  const voice = levels.get("voice") ?? [];
  for (const [bus, moments] of levels) {
    if (bus === "voice") continue;
    let worst = -Infinity, index = -1;
    for (let i = 0; i < Math.min(voice.length, moments.length); i++) {
      const margin = moments[i] - voice[i];
      if (voice[i] > -55 && moments[i] > -55 && margin > -6 && margin > worst) {
        worst = margin; index = i;
      }
    }
    if (index >= 0) masking.push({bus, window_end_seconds: (index + 1) / 10, relative_to_voice_lu: worst});
  }
  return {buses, masking};
}

export async function mixFourBusAudio(input: AudioDigestInput, sources: Files, outputPath: string) {
  const spec = audioDigestInputSchema.parse(input);
  const work = await fs.mkdtemp(path.resolve(path.dirname(outputPath), ".four-bus-"));
  try {
    const streams = await stageMixInputs(spec, sources, work);
    const graphPath = path.join(work, "mix.ffgraph");
    await fs.writeFile(graphPath, mixGraph(spec, streams) + ";[mix]ebur128=peak=sample:framelog=verbose[meter]");
    const pcm = path.join(work, "mix.f32"), tmp = path.join(work, "mix.m4a");
    // Measure the actual timeline once. Retain float headroom until the master gain is known.
    const meter = await runFfmpeg(["-nostats", "-filter_complex_threads", "1",
      "-filter_complex_script", graphPath,
      "-map", "[meter]", "-c:a", "pcm_f32le", "-f", "f32le", pcm], work);
    const measured = readMeter(meter.stderr);
    // R128 reports -70 for ungated/short material. Preserve its level and still enforce true peak.
    let gain = measured.lufs > -70 ? -16 - measured.lufs : 0;
    let previousLufs: number | undefined;
    let ceiling = -2;
    for (let attempt = 0; ; attempt++) {
      const filters = [`volume=${gain}dB`];
      const limiting = measured.peak + gain > ceiling || ceiling < -2;
      if (limiting)
        filters.push("aresample=192000", `alimiter=limit=${10 ** (ceiling / 20)}:level=0:latency=1`, "aresample=48000");
      filters.push("apad", `atrim=end_sample=${spec.duration_samples}`);
      await runFfmpeg(["-y", "-v", "error", "-f", "f32le", "-ar", "48000", "-ac", "2", "-i", pcm,
        "-af", filters.join(","), ...aacOutput, "-movie_timescale", "48000", "-movflags", "+faststart", tmp]);
      // AAC is lossy. Its reconstructed inter-sample peaks are authoritative.
      const decoded = await runFfmpeg(["-nostats", "-i", tmp, "-af", "ebur128=peak=true:framelog=verbose", "-f", "null", "-"]);
      const { peak, lufs } = readMeter(decoded.stderr);
      const targetError = -16 - lufs;
      // A single isolated impulse can saturate the peak ceiling before reaching the LUFS target.
      const atFloor = measured.lufs <= -70 || (limiting && targetError > 0 &&
        previousLufs !== undefined && Math.abs(lufs - previousLufs) < 0.2);
      if (peak <= -1.6 && (Math.abs(targetError) <= 0.2 || atFloor)) break;
      if (attempt === 4) {
        if (peak > -1.6) throw new Error(`Decoded AAC exceeds peak ceiling (${peak} dBTP)`);
        if (Math.abs(targetError) > 0.5 && !(limiting && targetError > 0) && measured.lufs > -70)
          throw new Error(`Decoded AAC misses loudness target (${lufs} LUFS)`);
        break;
      }
      if (peak > -1.6) ceiling -= peak + 1.8; // ebur128 prints 0.1 dB precision.
      if (!atFloor) gain += Math.max(-6, Math.min(6, targetError));
      previousLufs = lufs;
    }
    await verifyAudioWindow(tmp, spec.duration_samples, "mix");
    await fs.rename(tmp, outputPath);
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}

export async function cachedFourBusAudio(input: AudioDigestInput, sources: Files, cacheRoot = cacheDirectory) {
  const digest = await computeAudioDigest(input);
  const entry = path.join(cacheRoot, digest), audio = path.join(entry, "audio.m4a"), marker = path.join(entry, "ready");
  const existing = await fs.readFile(marker, "utf8").catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return undefined;
    throw err;
  });
  if (existing !== undefined) {
    if (existing !== digest) throw new Error(`Invalid audio cache marker at ${marker}`);
    await verifyAudioWindow(audio, input.duration_samples, "mix");
    return { digest, path: audio, hit: true };
  }
  const running = inFlight.get(entry);
  if (running) {
    await running;
    return { digest, path: audio, hit: true };
  }
  const task = (async () => {
    await fs.mkdir(entry, { recursive: true });
    await mixFourBusAudio(input, sources, audio);
    const pending = `${marker}.${randomUUID()}`;
    try {
      await fs.writeFile(pending, digest);
      await fs.rename(pending, marker);
    } finally {
      await fs.rm(pending, { force: true });
    }
  })();
  inFlight.set(entry, task);
  try {
    await task;
    return { digest, path: audio, hit: false };
  } finally {
    inFlight.delete(entry);
  }
}

export async function muxVideoWithCachedAudio(video: string, audio: string, output: string, expectedSamples: number) {
  const tmp = path.join(path.dirname(output), `.${randomUUID()}.mp4`);
  try {
    await runFfmpeg(["-v", "error", "-i", video, "-i", audio, "-map", "0:v:0", "-map", "1:a:0",
      "-c:v", "copy", "-c:a", "copy", "-movflags", "+faststart", "-movie_timescale", "48000", tmp]);
    await verifyAudioWindow(tmp, expectedSamples, "mux");
    await fs.rename(tmp, output);
  } finally {
    await fs.rm(tmp, { force: true });
  }
}
