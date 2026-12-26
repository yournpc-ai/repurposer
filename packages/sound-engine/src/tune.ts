import { createPrng } from "./dsp.js";
import { SAMPLE_RATE, type SoundGraph, type SoundTune, type SoundParamSpec } from "./types.js";

function axis(unit: string, min: number, max: number, step: number, initial: number, description: string): SoundParamSpec {
  return { unit, min, max, step, default: initial, description };
}

export const TUNE_SCHEMA = {
  pitch_st: axis("st", -12, 12, 0.5, 0, "Transpose resonances in semitones."),
  tone_pct: axis("%", -100, 100, 1, 0, "Darken or brighten the spectrum."),
  length_scale: axis("×", 0.25, 3, 0.05, 1, "Stretch the envelope while preserving pitch."),
  space_pct: axis("%", -100, 100, 1, 0, "Adjust room send and stereo width."),
  punch_pct: axis("%", -100, 100, 1, 0, "Soften or sharpen the attack."),
  variation_pct: axis("%", 0, 100, 1, 0, "Introduce seeded performance variation."),
  volume_db: axis("dB", -24, 6, 0.5, 0, "Trim the mastered output."),
  peak_ratio: axis("", 0, 0.92, 0.01, 0, "Warp peak energy timing as a fraction of duration (0 = recipe default; 0.08–0.92 = target peak ratio)."),
} satisfies Record<keyof SoundTune, SoundParamSpec>;

const clamp = (x: number, min: number, max: number) => Math.min(max, Math.max(min, x));
const hz = (x: number) => clamp(x, 1, SAMPLE_RATE * 0.46);

export function normalizeSoundTune(input: SoundTune = {}): Required<SoundTune> {
  for (const key of Object.keys(input)) {
    if (!Object.hasOwn(TUNE_SCHEMA, key)) throw new Error("Unknown tune parameter " + key);
  }
  const values = {} as Required<SoundTune>;
  for (const key of Object.keys(TUNE_SCHEMA) as (keyof SoundTune)[]) {
    const def = TUNE_SCHEMA[key];
    const value = input[key] === undefined ? def.default : input[key];
    if (!Number.isFinite(value)) throw new Error("Invalid tune parameter " + key);
    // The step is a control increment. Preserve sub-step precision for millisecond targeting.
    const bounded = clamp(value, def.min, def.max);
    values[key] = key === "length_scale" ? Math.round(bounded * 1e6) / 1e6
      : Math.round(bounded / def.step) * def.step;
  }
  return values;
}

export function applySoundTune(base: SoundGraph, input: SoundTune, seed: number): SoundGraph {
  const t = normalizeSoundTune(input);
  const graph = structuredClone(base);
  graph.durationMs = clamp(Math.round(base.durationMs * t.length_scale), 25, 60000);
  const scale = graph.durationMs / base.durationMs;
  const warpPeak = t.peak_ratio > 0;
  const targetPeak = warpPeak ? clamp(t.peak_ratio, 0.08, 0.92) : 0;
  const peakWarpPow = warpPeak ? Math.log(0.5) / Math.log(targetPeak) : 1;
  const random = createPrng(seed ^ 0x9e3779b9);
  const jitter = () => (2 * random() - 1) * t.variation_pct;
  // Musical brightness curve (~0.53x..1.88x across -100..+100%) avoids metallic filter screech.
  const brightness = 2 ** (t.tone_pct / 110);
  for (const l of graph.layers) {
    const pitch = 2 ** (t.pitch_st / 12 + jitter() * 0.45 / 1200);
    const color = brightness * (1 + jitter() * 0.0012);
    if (l.kind === "fm") {
      l.carrierFreqStart = hz(l.carrierFreqStart * pitch);
      if (l.carrierFreqEnd) l.carrierFreqEnd = hz(l.carrierFreqEnd * pitch);
    } else if (l.kind !== "noise") {
      l.freqStart = hz(l.freqStart * pitch);
      if (l.kind === "oscillator") {
        if (l.freqEnd) l.freqEnd = hz(l.freqEnd * pitch);
        if (l.pitchDecayRate) l.pitchDecayRate /= scale;
      } else if (l.kind === "modal" && l.decaysMs) {
        l.decaysMs = l.decaysMs.map(d => Math.max(4, d * scale));
      }
    }
    if (l.filter) {
      const ratio = color * (l.filter.kind === "bandpass" ? pitch : 1);
      l.filter.freqStart = hz(l.filter.freqStart * ratio);
      if (l.filter.freqEnd) l.filter.freqEnd = hz(l.filter.freqEnd * ratio);
      if (warpPeak && l.filter.freqEnd !== undefined) {
        l.filter.curve = clamp((l.filter.curve ?? 1) * peakWarpPow, 0.1, 8);
      }
    }
    if (warpPeak && l.kind === "oscillator" && l.freqEnd !== undefined && l.pitchDecayRate === undefined) {
      l.curve = clamp((l.curve ?? 1) * peakWarpPow, 0.1, 8);
    }
    l.startMs = Math.max(0, (l.startMs ?? 0) * scale + jitter() * 0.024);
    if (l.durationMs) l.durationMs *= scale;
    if (t.variation_pct) {
      const pan = jitter() * 0.001;
      l.pan = { start: (l.pan?.start ?? 0) + pan, end: (l.pan?.end ?? l.pan?.start ?? 0) + pan };
    }
    const env = l.envelope;
    // Clean transient shaping without synthetic clipping/overdrive distortion.
    if (env.attackMs <= 16) l.gain *= 2 ** (t.punch_pct / 110);
    env.attackMs *= (env.attackMs <= 16 ? scale ** 0.35 : scale) * 2 ** (-t.punch_pct / 45);
    for (const key of ["riseMs", "holdMs", "decayMs", "releaseMs"] as const) {
      if (env[key] !== undefined) env[key] *= scale;
    }
    if (warpPeak) {
      if (env.bellPower !== undefined || env.risePower !== undefined) {
        env.peakRatio = targetPeak;
      } else {
        const layerDur = Math.max(10, (l.durationMs ?? (graph.durationMs - (l.startMs ?? 0))));
        const leadIn = Math.max(0.4, env.attackMs + (env.riseMs ?? 0));
        const targetLead = Math.max(0.4, layerDur * targetPeak);
        const leadScale = targetLead / leadIn;
        env.attackMs = Math.max(0.4, env.attackMs * leadScale);
        if (env.riseMs !== undefined) env.riseMs *= leadScale;
        const tailBudget = Math.max(4, layerDur - targetLead);
        const release = Math.min(tailBudget * 0.35, Math.max(4, env.releaseMs ?? 12));
        env.releaseMs = release;
        env.decayMs = Math.max(4, (tailBudget - release) * 0.55);
        env.peakRatio = targetPeak;
      }
    }
  }
  const space = t.space_pct / 100;
  if (graph.reverb || space > 0) {
    const room = graph.reverb ?? { predelayMs: 4, decaySec: 0.38, dampHz: 3400, mix: 0 };
    room.mix = space < 0 ? room.mix * (1 + space) : room.mix + (0.42 - room.mix) * space;
    room.decaySec *= scale * 2 ** (space * 0.65);
    graph.reverb = room;
  }
  graph.width = clamp((graph.width ?? 1) * (1 + space * 0.5), 0.2, 1.5);
  if (graph.reflections) graph.reflections.amount *= clamp(1 + space * 0.6, 0.2, 1.6);
  if (graph.lowpass) graph.lowpass = hz(graph.lowpass * brightness);
  graph.tiltDb = t.tone_pct * 0.045;
  graph.volumeDb = t.volume_db;
  return graph;
}
