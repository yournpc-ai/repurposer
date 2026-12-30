import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  audioDigestInputSchema, computeAudioDigest, type AudioBusGroup, type AudioDigestInput, type AudioEvent,
} from "@rookie/html-runtime-contract";
import { SOURCE_TICKS_PER_SECOND } from "@rookie/video-spec";

import { envByteBudget, pruneDirCache } from "./cache-gc";
import { aacOutput, runFfmpeg, verifyAudioWindow } from "./ffmpeg";
import { verifyDigest } from "./stage";
import { renderSpeedAudioWav } from "./speed-audio";

type Files = ReadonlyMap<string, string>;
const stereoFormat = "aformat=sample_fmts=fltp:channel_layouts=stereo";
const cacheDirectory = path.join(os.tmpdir(), "repurposer-four-bus-audio");
const AUDIO_CACHE_MAX_BYTES = envByteBudget("ROOKIE_AUDIO_CACHE_MAX_BYTES", 512 * 1024 * 1024);
const AUDIO_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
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

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function calibrationDb(event: AudioEvent, hasVoice: boolean): number {
  const lufs = event.source_lufs;
  const activeDb = event.source_active_db;
  const hasLufs = typeof lufs === "number" && Number.isFinite(lufs);
  const hasActive = typeof activeDb === "number" && Number.isFinite(activeDb);
  if (!hasLufs && !hasActive) return 0;
  if (event.bus === "voice") {
    return hasLufs ? clamp(-16.0 - lufs, -9, 9) : 0;
  }
  if (event.bus === "music") {
    if (!hasLufs && !hasActive) return 0;
    // Account for high-dynamic tracks whose short-term peaks sit well above integrated LUFS
    // so transient electronic hits do not punch through spoken dialogue windows.
    const eff = hasVoice
      ? Math.max(hasLufs ? lufs : -Infinity, hasActive ? activeDb - 6.0 : -Infinity)
      : (hasLufs ? lufs : hasActive ? activeDb - 6.0 : -Infinity);
    if (!Number.isFinite(eff)) return 0;
    const target = hasVoice ? -34.0 : -16.0;
    return clamp(target - eff, -24, 12);
  }
  const eff = Math.max(hasLufs ? lufs : -Infinity, hasActive ? activeDb - 3.0 : -Infinity);
  if (!Number.isFinite(eff)) return 0;
  let target: number;
  if (event.is_ambience) {
    target = hasVoice ? -34.0 : -22.0;
  } else if (event.bus === "foley") {
    target = hasVoice ? -32.0 : -22.0;
  } else if (event.source_energy === "subtle") {
    target = hasVoice ? -34.0 : -24.0;
  } else if (event.source_energy === "high" || event.source_energy === "explosive") {
    target = hasVoice ? -27.0 : -19.0;
  } else {
    target = hasVoice ? -30.0 : -21.0;
  }
  return clamp(target - eff, -24, 12);
}

function toneFilters(tone: AudioEvent["tone"]): string[] {
  switch (tone) {
    case "muffled":
      return ["lowpass=f=850:p=2"];
    case "telephone":
      return ["highpass=f=350", "lowpass=f=3200", "acompressor=threshold=0.1:ratio=4:attack=10:release=120"];
    case "warm":
      return ["equalizer=f=220:t=h:w=180:g=2.5", "equalizer=f=6000:t=h:w=3000:g=-2.5"];
    case "crisp":
      return ["highpass=f=120", "equalizer=f=5000:t=h:w=3000:g=2.5"];
    default:
      return [];
  }
}

type AutomationKey = {
  sample: number;
  value: number;
  easing: NonNullable<AudioEvent["gain_automation"]>[number]["easing"];
};

function automationExpr(keys: AutomationKey[]): string {
  const segments = keys.map((from, i) => {
    const to = keys[i + 1];
    if (!to || from.easing.kind === "hold") return String(from.value);
    let p = `(n-${from.sample})/${to.sample - from.sample}`;
    if (from.easing.kind === "cubic_bezier") {
      const [x1, y1, x2, y2] = from.easing.params;
      const bezier = (a: number, b: number, t: string) =>
        `((${1 - 3 * b + 3 * a}*${t}+${3 * b - 6 * a})*${t}+${3 * a})*${t}`;
      p = `(st(1,root(${bezier(x1, x2, "ld(0)")}-${p},1));${bezier(y1, y2, "ld(1)")})`;
    }
    return `(${from.value}+(${to.value - from.value})*(${p}))`;
  });
  // A long chain of nested ifs exceeds libavutil's expression parser depth.
  const selectSegment = (first: number, last: number): string => {
    if (first === last) return segments[first];
    const mid = Math.ceil((first + last) / 2);
    return `if(lt(n,${keys[mid].sample}),${selectSegment(first, mid - 1)},${selectSegment(mid, last)})`;
  };
  const expr = selectSegment(0, keys.length - 1);
  // As in video-spec, a keyframe owns the outgoing segment, with constant extrapolation.
  return `if(lt(n,${keys[0].sample}),${keys[0].value},${expr})`;
}

function gainFilter(event: AudioEvent, hasVoice: boolean) {
  const totalDb = event.gain_db + calibrationDb(event, hasVoice);
  const keys = event.gain_automation;
  if (!keys) return `volume=${totalDb}dB`;
  const expr = automationExpr(keys.map(k => ({ sample: k.sample, value: k.gain, easing: k.easing })));
  return `aeval=exprs='val(ch)*${10 ** (totalDb / 20)}*${expr}':c=stereo,${stereoFormat}`;
}

function panFilter(event: AudioEvent): string | null {
  const keys = event.pan_automation;
  if (keys && keys.length > 0) {
    const panExpr = automationExpr(keys.map(k => ({ sample: k.sample, value: clamp(k.pan, -1, 1), easing: k.easing })));
    return `aeval=exprs='val(ch)*min(1,sqrt(max(0,1+if(eq(ch,0),-1,1)*(${panExpr}))))':c=stereo,${stereoFormat}`;
  }
  const pan = event.pan;
  if (typeof pan === "number" && Number.isFinite(pan) && Math.abs(pan) >= 0.01) {
    const clamped = clamp(pan, -1, 1);
    const left = Math.min(1, Math.sqrt(1 - clamped));
    const right = Math.min(1, Math.sqrt(1 + clamped));
    return `pan=stereo|c0=${left.toFixed(6)}*c0|c1=${right.toFixed(6)}*c1`;
  }
  return null;
}

function vacuumDryExpr(windows: NonNullable<AudioEvent["vacuum_windows"]>): string {
  // Smooth 12ms cosine ramp into silence and crisp 8ms cosine recovery at window end.
  const cutFade = 576; // 12ms @ 48 kHz
  const upFade = 384;  // 8ms @ 48 kHz
  const terms = windows.map(w => {
    const s0 = w.start_sample;
    const s1 = w.end_sample;
    const d0 = Math.max(0, s0 - cutFade);
    const u1 = s1 + upFade;
    const downRamp = s0 > d0 ? `0.5*(1+cos(PI*(n-${d0})/${s0 - d0}))` : "0";
    const upRamp = `0.5*(1-cos(PI*(n-${s1})/${upFade}))`;
    return `if(between(n,${s0},${s1}),0,if(between(n,${d0},${s0}),${downRamp},if(between(n,${s1},${u1}),${upRamp},1)))`;
  });
  return terms.join("*");
}

function vacuumTailGateExpr(windows: NonNullable<AudioEvent["vacuum_windows"]>): string {
  // Warm exponential tail blooming ONLY inside each hard_stop_keep_tail window,
  // smoothly fading to 0 in the last 20ms before window end so the drop hits clean.
  const terms = windows.map(w => {
    const s0 = w.start_sample;
    const s1 = w.end_sample;
    const tailSamples = Math.min(s1 - s0, Math.round((w.tail_ms ?? 200) * 48));
    const tEnd = s0 + tailSamples;
    const tau = Math.max(480, Math.round(tailSamples * 0.36));
    const fadeOutLen = Math.min(tailSamples, 960); // 20ms tail clear before drop
    const fadeStart = Math.max(s0, tEnd - fadeOutLen);
    const clear = tEnd > fadeStart ? `if(gte(n,${fadeStart}),(${tEnd}-n)/${tEnd - fadeStart},1)` : "1";
    return `if(between(n,${s0},${tEnd}),exp(-(n-${s0})/${tau})*${clear},0)`;
  });
  return `min(1,${terms.join("+")})`;
}

function vacuumWetMaskExpr(windows: NonNullable<AudioEvent["vacuum_windows"]>): string {
  // 20ms crossfade mask: 1 inside lpf_dive windows, 0 outside.
  const xf = 960; // 20ms @ 48 kHz
  const terms = windows.map(w => {
    const s0 = w.start_sample;
    const s1 = w.end_sample;
    const a0 = Math.max(0, s0 - xf);
    const b1 = s1 + xf;
    const inRamp = s0 > a0 ? `0.5*(1-cos(PI*(n-${a0})/${s0 - a0}))` : "1";
    const outRamp = `0.5*(1+cos(PI*(n-${s1})/${xf}))`;
    return `if(between(n,${s0},${s1}),1,if(between(n,${a0},${s0}),${inRamp},if(between(n,${s1},${b1}),${outRamp},0)))`;
  });
  return `min(1,${terms.join("+")})`;
}

function appendVacuumStage(
  graph: string[],
  inLabel: string,
  outLabel: string,
  windows: NonNullable<AudioEvent["vacuum_windows"]>,
  idx: number,
): void {
  const cutWindows = windows.filter(w => w.mode === "full_vacuum" || w.mode === "hard_stop_keep_tail");
  const tailWindows = windows.filter(w => w.mode === "hard_stop_keep_tail");
  const diveWindows = windows.filter(w => w.mode === "lpf_dive");

  let cur = inLabel;
  if (diveWindows.length > 0) {
    const mask = vacuumWetMaskExpr(diveWindows);
    const next = cutWindows.length > 0 ? `evd${idx}` : outLabel;
    graph.push(
      `[${cur}]asplit=2[vdry_in${idx}][vsub_in${idx}];` +
      `[vdry_in${idx}]aeval=exprs='val(ch)*(1-(${mask}))':c=stereo,${stereoFormat}[vdry${idx}];` +
      `[vsub_in${idx}]lowpass=f=240:p=2,volume=-3dB,aeval=exprs='val(ch)*(${mask})':c=stereo,${stereoFormat}[vsub${idx}];` +
      `[vdry${idx}][vsub${idx}]amix=inputs=2:normalize=0[${next}]`,
    );
    cur = next;
  }
  if (cutWindows.length > 0) {
    const dryExpr = vacuumDryExpr(cutWindows);
    if (tailWindows.length > 0) {
      const tailGate = vacuumTailGateExpr(tailWindows);
      graph.push(
        `[${cur}]asplit=2[vc_dry_in${idx}][vc_tail_in${idx}];` +
        `[vc_dry_in${idx}]aeval=exprs='val(ch)*(${dryExpr})':c=stereo,${stereoFormat}[vc_dry${idx}];` +
        `[vc_tail_in${idx}]aeval=exprs='val(ch)*(${dryExpr})':c=stereo,lowpass=f=1700:p=2,` +
        `aecho=0.75:0.65:38|84|142:0.42|0.28|0.16,aeval=exprs='val(ch)*(${tailGate})':c=stereo,${stereoFormat}[vc_tail${idx}];` +
        `[vc_dry${idx}][vc_tail${idx}]amix=inputs=2:normalize=0[${outLabel}]`,
      );
    } else {
      graph.push(`[${cur}]aeval=exprs='val(ch)*(${dryExpr})':c=stereo,${stereoFormat}[${outLabel}]`);
    }
  }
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
  const hasVoice = input.events.some(e => e.bus === "voice");
  const channels = {
    voice: [] as string[],
    music: [] as string[],
    dryMusic: [] as string[],
    sfx: [] as string[],
    foley: [] as string[],
    dryFoley: [] as string[],
  };
  input.events.forEach((event, i) => {
    const { offset, end } = streams[i];
    const segLen = end - offset;
    const needsLoop = event.loop === true && event.duration_samples > segLen && segLen > 0;
    const postFilters: string[] = [];
    const st = event.pitch_semitones;
    if (typeof st === "number" && Number.isFinite(st) && Math.abs(st) >= 0.05) {
      const factor = 2 ** (st / 12);
      postFilters.push(`asetrate=${Math.round(48000 * factor)}`, "aresample=48000");
      let remaining = 1 / factor;
      while (remaining < 0.5) { postFilters.push("atempo=0.5"); remaining /= 0.5; }
      while (remaining > 2.0) { postFilters.push("atempo=2.0"); remaining /= 2.0; }
      postFilters.push(`atempo=${remaining.toFixed(6)}`);
      postFilters.push(`apad=whole_len=${event.duration_samples}`, `atrim=end_sample=${event.duration_samples}`, "asetpts=N/SR/TB");
    }
    postFilters.push(...toneFilters(event.tone));
    postFilters.push(gainFilter(event, hasVoice));
    if (event.fade_in_samples) postFilters.push(`afade=t=in:ss=0:ns=${event.fade_in_samples}:curve=qsin`);
    if (event.fade_out_samples) postFilters.push(`afade=t=out:ss=${event.duration_samples - event.fade_out_samples}:ns=${event.fade_out_samples}:curve=iqsin`);
    const pan = panFilter(event);
    if (pan) postFilters.push(pan);
    const hasVacuum = Boolean(event.vacuum_windows && event.vacuum_windows.length > 0);
    if (!hasVacuum) postFilters.push(`adelay=${event.start_sample}S:all=1`);
    const stageOut = hasVacuum ? `evpre${i}` : `e${i}`;
    // Pull from local sources in the graph. Independent CLI demux queues can stall
    // at EOF when the voice split feeds both sidechaincompress and the final amix.
    if (needsLoop && segLen >= 24000) {
      // Zero-head-shift seamless loop: play [0..xfade] intact at sample 0, then loop
      // [xfade..segLen-xfade] + equal-power qsin crossfade([segLen-xfade..segLen], [0..xfade]).
      const xfade = 7200;
      const tileLen = segLen - xfade;
      graph.push(
        `amovie=source-${i}:streams=a\\\\:0:dec_threads=1,aresample=48000,${stereoFormat},` +
        `atrim=start_sample=${offset}:end_sample=${end},asetpts=N/SR/TB,asplit=4[l0_${i}][lb${i}][lh${i}][lt${i}];` +
        `[l0_${i}]atrim=start_sample=0:end_sample=${xfade},asetpts=N/SR/TB[lhead${i}];` +
        `[lb${i}]atrim=start_sample=${xfade}:end_sample=${segLen - xfade},asetpts=N/SR/TB[lbm${i}];` +
        `[lh${i}]atrim=start_sample=0:end_sample=${xfade},asetpts=N/SR/TB,afade=t=in:ss=0:ns=${xfade}:curve=qsin[lhm${i}];` +
        `[lt${i}]atrim=start_sample=${segLen - xfade}:end_sample=${segLen},asetpts=N/SR/TB,afade=t=out:ss=0:ns=${xfade}:curve=qsin[ltm${i}];` +
        `[ltm${i}][lhm${i}]amix=inputs=2:normalize=0:duration=first[ls${i}];` +
        `[lbm${i}][ls${i}]concat=n=2:v=0:a=1,aloop=loop=-1:size=${tileLen}:start=0[lloop${i}];` +
        `[lhead${i}][lloop${i}]concat=n=2:v=0:a=1,atrim=end_sample=${event.duration_samples},asetpts=N/SR/TB,${postFilters.join(",")}[${stageOut}]`,
      );
    } else {
      const preFilters = [
        "aresample=48000",
        stereoFormat,
        `atrim=start_sample=${offset}:end_sample=${end}`,
        "asetpts=N/SR/TB",
        ...(needsLoop ? [`aloop=loop=-1:size=${segLen}:start=0`] : []),
        `atrim=end_sample=${event.duration_samples}`,
        ...(needsLoop ? ["asetpts=N/SR/TB"] : []),
      ];
      graph.push(`amovie=source-${i}:streams=a\\\\:0:dec_threads=1,${preFilters.concat(postFilters).join(",")}[${stageOut}]`);
    }
    if (hasVacuum) {
      appendVacuumStage(graph, stageOut, `evvac${i}`, event.vacuum_windows!, i);
      graph.push(`[evvac${i}]adelay=${event.start_sample}S:all=1[e${i}]`);
    }
    if (event.bus === "music") {
      channels[event.ducking ? "music" : "dryMusic"].push(`e${i}`);
    } else if (event.bus === "foley") {
      channels[event.ducking ? "foley" : "dryFoley"].push(`e${i}`);
    } else {
      channels[event.bus].push(`e${i}`);
    }
  });
  function combine(labels: string[], filters: string[], out: string) {
    if (!labels.length) return;
    if (labels.length > 1) filters.unshift(`amix=inputs=${labels.length}:normalize=0`);
    graph.push(`${labels.map(l => `[${l}]`).join("")}${filters.join(",") || "anull"}[${out}]`);
  }

  const fx = Object.fromEntries(input.audio_buses.map(bus => [bus.bus, busFilters(bus)]));
  const duckMusic = channels.voice.length > 0 && channels.music.length > 0;
  const duckFoley = channels.voice.length > 0 && channels.foley.length > 0;
  const anyDuck = duckMusic || duckFoley;
  combine(channels.voice, ["highpass=f=80", "acompressor=threshold=0.125:ratio=3:attack=10:release=120", ...fx.voice], "voice");
  if (anyDuck) {
    const splitCount = 1 + (duckMusic ? 1 : 0) + (duckFoley ? 1 : 0);
    const splitLabels = ["vout", ...(duckMusic ? ["keym"] : []), ...(duckFoley ? ["keyf"] : [])];
    graph.push(`[voice]asplit=${splitCount}${splitLabels.map(l => `[${l}]`).join("")}`);
    if (duckMusic) {
      graph.push(`[keym]apad=whole_len=${expected},asplit=2[key_mid][key_broad]`);
      combine(channels.music, [], "music_in");
      // True dynamic vocal-pocket multiband carving (Linkwitz-Riley 2nd order):
      // opens 350 Hz - 3.2 kHz cleanly during voice while returning to 0 dB un-carved richness on pauses.
      graph.push(
        "[music_in]acrossover=split=350 3200:order=2nd[mlo][mmid][mhi];" +
        "[mmid][key_mid]sidechaincompress=threshold=0.015:ratio=5:attack=12:release=260:mix=0.62[mmid_duck];" +
        "[mlo][mmid_duck][mhi]amix=inputs=3:normalize=0[mrejoined];" +
        "[mrejoined][key_broad]sidechaincompress=threshold=0.015:ratio=3:attack=15:release=320:mix=0.35[duckedm]",
      );
    }
    if (duckFoley) {
      graph.push(`[keyf]apad=whole_len=${expected}[keypadf]`);
      combine(channels.foley, ["equalizer=f=1200:t=h:w=1800:g=-3.0"], "carvedf");
      graph.push("[carvedf][keypadf]sidechaincompress=threshold=0.015:ratio=4:attack=15:release=300:mix=0.55[duckedf]");
    }
  }
  const music = [...channels.dryMusic, ...(duckMusic ? ["duckedm"] : channels.music)];
  const foley = [...channels.dryFoley, ...(duckFoley ? ["duckedf"] : channels.foley)];
  combine(music, fx.music, "music");
  combine(channels.sfx, fx.sfx, "sfx");
  combine(foley, ["highpass=f=80", ...fx.foley], "foley");
  const buses = [
    ...(channels.voice.length ? [anyDuck ? "vout" : "voice"] : []), ...(music.length ? ["music"] : []),
    ...(channels.sfx.length ? ["sfx"] : []), ...(foley.length ? ["foley"] : []),
  ];
  const hasVoiceAndMusic = channels.voice.length > 0 && music.length > 0;
  if (meterBuses) {
    for (const [i, label] of buses.entries()) {
      const bus = label === "vout" ? "voice" : label;
      if (hasVoiceAndMusic && (bus === "voice" || bus === "music")) {
        graph.push(
          `[${label}]asplit=2[${bus}_main][${bus}_tap];` +
          `[${bus}_main]apad=pad_len=4800,ebur128=metadata=1:peak=sample,ametadata=print:file=${bus}.meter[m${i}];` +
          `[${bus}_tap]bandpass=f=1400:t=h:w=2400,apad=pad_len=4800,ebur128=metadata=1,ametadata=print:file=${bus}_mid.meter,anullsink`,
        );
      } else {
        graph.push(`[${label}]apad=pad_len=4800,ebur128=metadata=1:peak=sample,ametadata=print:file=${bus}.meter[m${i}]`);
      }
      buses[i] = "m" + i;
    }
  }
  if (!buses.length) {
    graph.push("anullsrc=r=48000:cl=stereo[zero]");
    buses.push("zero");
  }
  if (meterBuses) {
    combine(buses, [`apad=whole_len=${expected}`, `atrim=end_sample=${expected}`, "asetpts=N/SR/TB", stereoFormat], "mixraw");
    const padMaster = expected < 4800 ? "apad=pad_len=4800," : "";
    graph.push(`[mixraw]${padMaster}ebur128=metadata=1,ametadata=print:file=master.meter[mix]`);
  } else {
    combine(buses, [`apad=whole_len=${expected}`, `atrim=end_sample=${expected}`, "asetpts=N/SR/TB", stereoFormat], "mix");
  }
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

function parseR128Meter(content: string) {
  const values = (field: string) => [...content.matchAll(new RegExp("^lavfi\\.r128\\." + field + "=([^\n]+)", "gm"))]
    .map(match => Number(match[1]));
  return {
    momentary: values("M"),
    loudness: values("I"),
    peaks: values("sample_peak"),
  };
}

function percentile(sorted: number[], q: number): number | null {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * q))];
}

export type MaskingDiagnostic = {
  bus: string;
  severity: "error" | "warning" | "info";
  code: "severe_voice_masking" | "music_competing_with_voice" | "music_inaudible" | "sfx_masking_voice";
  window_end_seconds: number;
  relative_to_voice_lu: number;
  p50_lu?: number;
  p90_lu?: number;
};

export type VacuumWindowMeasurement = {
  start_s: number;
  end_s: number;
  mode: "hard_stop_keep_tail" | "full_vacuum" | "lpf_dive";
  drop_lu: number | null;
};

export type AudioHealthDiagnostics = {
  bus_snr: Record<string, number | null>;
  midband_clash_lu: number | null;
  loudness_arc_10: number[];
  max_silence_gap_s: number;
  abrupt_ending: boolean;
  vacuum_windows_measured?: VacuumWindowMeasurement[];
};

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
      const { momentary, loudness, peaks } = parseR128Meter(meter);
      // EBU R128 emits metadata every 100ms. Pad short events so the partial final block is metered.
      if (!momentary.length || !peaks.length || !loudness.length) throw new Error("Missing audio bus measurements");
      levels.set(bus, momentary);
      integrated = loudness.at(-1)!;
      const max = Math.max(...peaks);
      peak = max > 0 ? 20 * Math.log10(max) : null;
    }
    buses[bus] = {integrated_lufs: integrated, peak_dbfs: peak};
  }
  const masking: MaskingDiagnostic[] = [];
  const voice = levels.get("voice") ?? [];
  for (const [bus, moments] of levels) {
    if (bus === "voice") continue;
    const n = Math.min(voice.length, moments.length);
    if (bus === "music") {
      const margins: number[] = [];
      let worst = -Infinity, worstIdx = -1;
      let run = 0, sustainedSevere = false;
      for (let i = 0; i < n; i++) {
        if (!(voice[i] > -42)) { run = 0; continue; }
        const margin = moments[i] - voice[i];
        margins.push(margin);
        if (margin > worst) { worst = margin; worstIdx = i; }
        if (margin > -6) {
          run++;
          if (run >= 3) sustainedSevere = true;
        } else {
          run = 0;
        }
      }
      if (margins.length) {
        const sorted = [...margins].sort((a, b) => a - b);
        const p50 = percentile(sorted, 0.5)!;
        const p90 = percentile(sorted, 0.9)!;
        const base = {
          bus,
          window_end_seconds: (worstIdx + 1) / 10,
          relative_to_voice_lu: Number(worst.toFixed(2)),
          p50_lu: Number(p50.toFixed(2)),
          p90_lu: Number(p90.toFixed(2)),
        };
        if (p90 > -10 || p50 > -12 || sustainedSevere) {
          masking.push({ ...base, severity: "error", code: "severe_voice_masking" });
        } else if (p90 > -14) {
          masking.push({ ...base, severity: "warning", code: "music_competing_with_voice" });
        } else if (p50 < -32) {
          masking.push({ ...base, severity: "info", code: "music_inaudible" });
        }
      }
    } else {
      let run = 0, worstRun = -Infinity, worstIdx = -1, hit = false;
      for (let i = 0; i < n; i++) {
        if (!(voice[i] > -42)) { run = 0; continue; }
        const margin = moments[i] - voice[i];
        if (margin > -8) {
          run++;
          if (run >= 3) {
            hit = true;
            if (margin > worstRun) { worstRun = margin; worstIdx = i; }
          }
        } else {
          run = 0;
        }
      }
      if (hit && worstIdx >= 0) {
        masking.push({
          bus,
          severity: "warning",
          code: "sfx_masking_voice",
          window_end_seconds: (worstIdx + 1) / 10,
          relative_to_voice_lu: Number(worstRun.toFixed(2)),
        });
      }
    }
  }

  const voiceLufs = buses.voice?.integrated_lufs ?? null;
  const bus_snr: Record<string, number | null> = {};
  for (const bus of ["music", "sfx", "foley"] as const) {
    const busLufs = buses[bus]?.integrated_lufs ?? null;
    bus_snr[bus] = voiceLufs !== null && busLufs !== null && Number.isFinite(voiceLufs) && Number.isFinite(busLufs)
      ? Number((voiceLufs - busLufs).toFixed(2))
      : null;
  }

  let midband_clash_lu: number | null = null;
  if (levels.has("voice") && levels.has("music")) {
    const [voiceMidText, musicMidText] = await Promise.all([
      fs.readFile(path.join(work, "voice_mid.meter"), "utf8"),
      fs.readFile(path.join(work, "music_mid.meter"), "utf8"),
    ]);
    const voiceMid = parseR128Meter(voiceMidText).momentary;
    const musicMid = parseR128Meter(musicMidText).momentary;
    const clashMargins: number[] = [];
    for (let i = 0; i < Math.min(voiceMid.length, musicMid.length); i++) {
      if (voiceMid[i] > -42 && Number.isFinite(musicMid[i])) {
        clashMargins.push(musicMid[i] - voiceMid[i]);
      }
    }
    if (clashMargins.length) {
      clashMargins.sort((a, b) => a - b);
      midband_clash_lu = Number(percentile(clashMargins, 0.9)!.toFixed(2));
    }
  }

  const masterMeter = parseR128Meter(await fs.readFile(path.join(work, "master.meter"), "utf8"));
  const masterM = masterMeter.momentary;
  const masterI = masterMeter.loudness.at(-1) ?? -70;
  const arcBase = Number.isFinite(masterI) && masterI > -70 ? masterI : 0;
  const loudness_arc_10 = Array.from({ length: 10 }, (_, seg) => {
    if (!masterM.length) return -70;
    const start = Math.floor((seg * masterM.length) / 10);
    const end = Math.max(start + 1, Math.floor(((seg + 1) * masterM.length) / 10));
    const slice = masterM.slice(start, Math.min(end, masterM.length)).filter(v => Number.isFinite(v) && v > -70);
    const mean = slice.length ? slice.reduce((a, b) => a + b, 0) / slice.length : -70;
    return Number((mean - arcBase).toFixed(2));
  });

  let maxSilentRun = 0, silentRun = 0;
  const gapStart = 5;
  const gapEnd = masterM.length - 5;
  for (let i = gapStart; i < gapEnd; i++) {
    if (masterM[i] < -55) {
      silentRun++;
      if (silentRun > maxSilentRun) maxSilentRun = silentRun;
    } else {
      silentRun = 0;
    }
  }
  const max_silence_gap_s = Number((maxSilentRun * 0.1).toFixed(1));
  const abrupt_ending = masterM.length > 0 && Number.isFinite(masterI) && masterI > -40 && masterM.at(-1)! > -24;

  const musicMoments = levels.get("music") ?? [];
  const vacuumMeasured: VacuumWindowMeasurement[] = [];
  for (const event of input.events) {
    if (event.bus !== "music" || !event.vacuum_windows?.length) continue;
    for (const w of event.vacuum_windows) {
      const absStartS = (event.start_sample + w.start_sample) / 48000;
      const absEndS = (event.start_sample + w.end_sample) / 48000;
      let dropLu: number | null = null;
      if (musicMoments.length > 0) {
        const pre0 = Math.max(0, Math.floor((absStartS - 1.0) * 10));
        const pre1 = Math.max(pre0 + 1, Math.floor(absStartS * 10));
        const in0 = Math.max(0, Math.floor(absStartS * 10));
        const in1 = Math.min(musicMoments.length, Math.max(in0 + 1, Math.ceil(absEndS * 10)));
        const preVals = musicMoments.slice(pre0, Math.min(pre1, musicMoments.length)).filter(v => Number.isFinite(v) && v > -70);
        const inVals = musicMoments.slice(in0, in1).filter(v => Number.isFinite(v));
        if (preVals.length && inVals.length) {
          const preMean = preVals.reduce((a, b) => a + b, 0) / preVals.length;
          const inMin = Math.min(...inVals);
          dropLu = Number((inMin - preMean).toFixed(2));
        }
      }
      vacuumMeasured.push({
        start_s: Number(absStartS.toFixed(3)),
        end_s: Number(absEndS.toFixed(3)),
        mode: w.mode,
        drop_lu: dropLu,
      });
    }
  }

  const health: AudioHealthDiagnostics = {
    bus_snr,
    midband_clash_lu,
    loudness_arc_10,
    max_silence_gap_s,
    abrupt_ending,
    ...(vacuumMeasured.length > 0 ? { vacuum_windows_measured: vacuumMeasured } : {}),
  };
  return { buses, masking, health };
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
    const now = new Date();
    await fs.utimes(entry, now, now).catch(() => {});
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
    const keep = new Set<string>([...inFlight.keys(), entry]);
    void pruneDirCache(cacheRoot, AUDIO_CACHE_MAX_BYTES, AUDIO_CACHE_TTL_MS, { skipPaths: keep }).catch(() => {});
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
