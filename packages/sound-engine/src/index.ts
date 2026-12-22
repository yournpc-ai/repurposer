import { analyzeAcoustics, encodeWavPcm16, renderGraph } from "./dsp.js";
import { applySoundTune, normalizeSoundTune } from "./tune.js";
export * from "./tune.js";
import { INTERNAL_SOUND_RECIPES } from "./recipes.js";
import {
  CHANNELS,
  SAMPLE_RATE,
  SOUND_ENGINE_NAME,
  SOUND_ENGINE_VERSION,
  type Layer,
  type SoundGraph,
  type SoundRecipeCatalogEntry,
  type SoundTune,
  type SoundSynthesisSpec,
  type SynthesisResult,
  type WavSynthesisResult,
} from "./types.js";

export * from "./types.js";

export const DEFAULT_SOUND_SEED = 1248;
export const CUSTOM_GRAPH_RECIPE_ID = "custom_graph" as const;
export const CUSTOM_GRAPH_RECIPE_VERSION = 1 as const;

export const SOUND_RECIPES: readonly SoundRecipeCatalogEntry[] = Object.values(
  INTERNAL_SOUND_RECIPES,
).map((entry) => entry.catalog);

export function getSoundRecipe(recipeId: string): SoundRecipeCatalogEntry | undefined {
  return INTERNAL_SOUND_RECIPES[recipeId]?.catalog;
}

export function normalizeSoundParams(
  recipeId: string,
  overrides: Record<string, number> = {},
): Record<string, number> {
  const recipe = INTERNAL_SOUND_RECIPES[recipeId];
  if (!recipe) {
    throw new Error(`Unknown sound recipe: ${recipeId}`);
  }
  const specs = recipe.catalog.params;
  for (const key of Object.keys(overrides)) {
    if (!(key in specs)) {
      throw new Error(`Unknown parameter "${key}" for recipe "${recipeId}"`);
    }
  }
  const normalized: Record<string, number> = {};
  for (const key of Object.keys(specs).sort()) {
    const def = specs[key];
    const raw = overrides[key] ?? def.default;
    if (typeof raw !== "number" || !Number.isFinite(raw)) {
      throw new Error(`Parameter "${key}" must be a finite number`);
    }
    const clamped = Math.max(def.min, Math.min(def.max, raw));
    normalized[key] = def.step >= 1 ? Math.round(clamped / def.step) * def.step : Math.round(clamped * 1000) / 1000;
  }
  return normalized;
}

export function normalizeSeed(seed?: number): number {
  const value = seed ?? DEFAULT_SOUND_SEED;
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new Error("Seed must be an integer between 0 and 4294967295");
  }
  return value;
}

export function buildSoundSpec(input: {
  recipeId: string;
  params?: Record<string, number>;
  tune?: SoundTune;
  seed?: number;
}): SoundSynthesisSpec {
  const recipe = INTERNAL_SOUND_RECIPES[input.recipeId];
  if (!recipe) {
    throw new Error(`Unknown sound recipe: ${input.recipeId}`);
  }
  return {
    engine: SOUND_ENGINE_NAME,
    engine_version: SOUND_ENGINE_VERSION,
    recipe_id: recipe.catalog.id,
    recipe_version: recipe.catalog.version,
    params: normalizeSoundParams(input.recipeId, input.params),
    tune: normalizeSoundTune(input.tune),
    seed: normalizeSeed(input.seed),
    sample_rate: SAMPLE_RATE,
    channels: CHANNELS,
  };
}

function roundCanonical(value: number, decimals = 4): number {
  const f = 10 ** decimals;
  const r = Math.round(value * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

function clampFinite(value: unknown, min: number, max: number, name: string, decimals = 4): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${name} must be a finite number`);
  }
  return roundCanonical(Math.max(min, Math.min(max, value)), decimals);
}

function sortJsonKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJsonKeys);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = sortJsonKeys(v);
    }
    return out;
  }
  return value;
}

export function normalizeCustomSoundGraph(raw: SoundGraph): SoundGraph {
  if (!raw || typeof raw !== "object") throw new Error("Custom SoundGraph must be an object");
  if (!Array.isArray(raw.layers) || raw.layers.length < 1 || raw.layers.length > 8) {
    throw new Error("Custom SoundGraph requires 1 to 8 layers");
  }
  const durationMs = clampFinite(raw.durationMs, 25, 60000, "durationMs", 2);
  const normalizeEnv = (env: Layer["envelope"], idx: number) => {
    if (!env || typeof env !== "object") throw new Error(`layers[${idx}].envelope is required`);
    const out: Layer["envelope"] = {
      attackMs: clampFinite(env.attackMs, 0.4, 30000, `layers[${idx}].envelope.attackMs`, 2),
    };
    if (env.riseMs !== undefined) out.riseMs = clampFinite(env.riseMs, 0, 30000, "riseMs", 2);
    if (env.holdMs !== undefined) out.holdMs = clampFinite(env.holdMs, 0, 60000, "holdMs", 2);
    if (env.decayMs !== undefined) out.decayMs = clampFinite(env.decayMs, 0.4, 60000, "decayMs", 2);
    if (env.attackCurve !== undefined) out.attackCurve = clampFinite(env.attackCurve, 0.1, 8, "attackCurve");
    if (env.riseCurve !== undefined) out.riseCurve = clampFinite(env.riseCurve, 0.1, 8, "riseCurve");
    if (env.decayCurve !== undefined) out.decayCurve = clampFinite(env.decayCurve, 0.1, 8, "decayCurve");
    if (env.releaseCurve !== undefined) out.releaseCurve = clampFinite(env.releaseCurve, 0.1, 8, "releaseCurve");
    if (env.sustain !== undefined) out.sustain = clampFinite(env.sustain, 0, 1, "sustain");
    if (env.releaseMs !== undefined) out.releaseMs = clampFinite(env.releaseMs, 0.4, 30000, "releaseMs", 2);
    if (env.bellPower !== undefined) out.bellPower = clampFinite(env.bellPower, 0.2, 8, "bellPower");
    if (env.risePower !== undefined) out.risePower = clampFinite(env.risePower, 0.2, 8, "risePower");
    return out;
  };
  const normalizeFilter = (flt: NonNullable<Layer["filter"]>) => {
    if (!["lowpass", "highpass", "bandpass", "peaking", "notch"].includes(flt.kind)) {
      throw new Error(`Unsupported filter kind: ${flt.kind}`);
    }
    const out: NonNullable<Layer["filter"]> = {
      kind: flt.kind,
      freqStart: clampFinite(flt.freqStart, 20, 20000, "filter.freqStart", 2),
      q: clampFinite(flt.q, 0.2, 20, "filter.q"),
    };
    if (flt.freqEnd !== undefined) out.freqEnd = clampFinite(flt.freqEnd, 20, 20000, "filter.freqEnd", 2);
    if (flt.curve !== undefined) out.curve = clampFinite(flt.curve, 0.1, 8, "filter.curve");
    if (flt.gainDb !== undefined) out.gainDb = clampFinite(flt.gainDb, -24, 24, "filter.gainDb", 2);
    return out;
  };
  const normalizePan = (pan: NonNullable<Layer["pan"]>) => {
    const out: NonNullable<Layer["pan"]> = { start: clampFinite(pan.start, -1, 1, "pan.start") };
    if (pan.end !== undefined) out.end = clampFinite(pan.end, -1, 1, "pan.end");
    return out;
  };
  const normalizePitchCurve = (pc: NonNullable<SoundGraph["pitchCurve"]>) => ({
    start: clampFinite(pc.start, 0.05, 8, "pitchCurve.start"),
    end: clampFinite(pc.end, 0.05, 8, "pitchCurve.end"),
    exponent: clampFinite(pc.exponent, 0.1, 8, "pitchCurve.exponent"),
  });

  const layers: Layer[] = raw.layers.map((layer, idx) => {
    const common: {
      gain: number;
      startMs?: number;
      durationMs?: number;
      envelope: Layer["envelope"];
      filter?: Layer["filter"];
      pan?: Layer["pan"];
      pitchCurve?: Layer["pitchCurve"];
    } = {
      gain: clampFinite(layer.gain, 0.01, 4, `layers[${idx}].gain`),
      envelope: normalizeEnv(layer.envelope, idx),
    };
    if (layer.startMs !== undefined) common.startMs = clampFinite(layer.startMs, 0, durationMs, "startMs", 2);
    if (layer.durationMs !== undefined) common.durationMs = clampFinite(layer.durationMs, 4, durationMs, "durationMs", 2);
    if (layer.filter !== undefined) common.filter = normalizeFilter(layer.filter);
    if (layer.pan !== undefined) common.pan = normalizePan(layer.pan);
    if (layer.pitchCurve !== undefined) common.pitchCurve = normalizePitchCurve(layer.pitchCurve);

    switch (layer.kind) {
      case "oscillator": {
        if (!["sine", "triangle", "sawtooth", "square"].includes(layer.waveform)) {
          throw new Error(`Invalid oscillator waveform: ${layer.waveform}`);
        }
        const out: Layer = {
          kind: "oscillator",
          waveform: layer.waveform,
          freqStart: clampFinite(layer.freqStart, 20, 20000, "freqStart", 2),
          ...common,
        };
        if (layer.freqEnd !== undefined) out.freqEnd = clampFinite(layer.freqEnd, 20, 20000, "freqEnd", 2);
        if (layer.voices !== undefined) out.voices = Math.round(clampFinite(layer.voices, 1, 8, "voices", 0));
        if (layer.detune !== undefined) out.detune = clampFinite(layer.detune, 0, 100, "detune", 2);
        if (layer.curve !== undefined) out.curve = clampFinite(layer.curve, 0.1, 8, "curve");
        if (layer.pitchDecayRate !== undefined) out.pitchDecayRate = clampFinite(layer.pitchDecayRate, 0.1, 200, "pitchDecayRate", 2);
        return out;
      }
      case "noise": {
        const color = layer.color ?? "white";
        if (!["white", "pink", "brown"].includes(color)) throw new Error(`Invalid noise color: ${color}`);
        if (!layer.filter) throw new Error(`layers[${idx}] noise layer requires a filter`);
        return {
          kind: "noise",
          color,
          ...common,
          filter: normalizeFilter(layer.filter),
        };
      }
      case "fm": {
        const out: Layer = {
          kind: "fm",
          carrierFreqStart: clampFinite(layer.carrierFreqStart, 20, 18000, "carrierFreqStart", 2),
          modRatio: clampFinite(layer.modRatio, 0.1, 16, "modRatio"),
          modIndexStart: clampFinite(layer.modIndexStart, 0, 24, "modIndexStart"),
          modIndexEnd: clampFinite(layer.modIndexEnd, 0, 24, "modIndexEnd"),
          ...common,
        };
        if (layer.carrierFreqEnd !== undefined) out.carrierFreqEnd = clampFinite(layer.carrierFreqEnd, 20, 18000, "carrierFreqEnd", 2);
        if (layer.secondaryRatio !== undefined) out.secondaryRatio = clampFinite(layer.secondaryRatio, 0.1, 16, "secondaryRatio");
        if (layer.secondaryIndex !== undefined) out.secondaryIndex = clampFinite(layer.secondaryIndex, 0, 12, "secondaryIndex");
        return out;
      }
      case "pluck":
        return {
          kind: "pluck",
          freqStart: clampFinite(layer.freqStart, 40, 6000, "freqStart", 2),
          damping: clampFinite(layer.damping, 0.85, 0.999, "damping"),
          brightness: clampFinite(layer.brightness, 0, 1, "brightness"),
          ...common,
        };
      case "modal": {
        if (!Array.isArray(layer.ratios) || layer.ratios.length < 1 || layer.ratios.length > 12) {
          throw new Error(`layers[${idx}].ratios requires 1 to 12 positive numbers`);
        }
        const out: Layer = {
          kind: "modal",
          freqStart: clampFinite(layer.freqStart, 30, 8000, "freqStart", 2),
          ratios: layer.ratios.map((r, k) => clampFinite(r, 0.25, 24, `ratios[${k}]`)),
          ...common,
        };
        if (layer.amps !== undefined) {
          out.amps = layer.amps.slice(0, out.ratios.length).map((a, k) => clampFinite(a, 0, 2, `amps[${k}]`));
        }
        if (layer.decaysMs !== undefined) {
          out.decaysMs = layer.decaysMs.slice(0, out.ratios.length).map((d, k) => clampFinite(d, 4, 60000, `decaysMs[${k}]`, 2));
        }
        if (layer.strike !== undefined) out.strike = clampFinite(layer.strike, 0, 1, "strike");
        return out;
      }
      default:
        throw new Error(`Unsupported SoundGraph layer kind`);
    }
  });

  const graph: SoundGraph = { durationMs, layers };
  if (raw.pitchCurve !== undefined) graph.pitchCurve = normalizePitchCurve(raw.pitchCurve);
  if (raw.glitch !== undefined) {
    graph.glitch = {
      sampleHoldSteps: Math.round(clampFinite(raw.glitch.sampleHoldSteps, 1, 128, "glitch.sampleHoldSteps", 0)),
      bitDepth: Math.round(clampFinite(raw.glitch.bitDepth, 2, 16, "glitch.bitDepth", 0)),
      mix: clampFinite(raw.glitch.mix, 0, 1, "glitch.mix"),
    };
  }
  if (raw.drive !== undefined) graph.drive = clampFinite(raw.drive, 0, 8, "drive");
  if (raw.bias !== undefined) graph.bias = clampFinite(raw.bias, -1, 1, "bias");
  if (raw.echo !== undefined) {
    graph.echo = {
      delayMs: clampFinite(raw.echo.delayMs, 8, 1200, "echo.delayMs", 2),
      feedback: clampFinite(raw.echo.feedback, 0, 0.85, "echo.feedback"),
      dampHz: clampFinite(raw.echo.dampHz, 200, 18000, "echo.dampHz", 2),
      mix: clampFinite(raw.echo.mix, 0, 1, "echo.mix"),
    };
  }
  if (raw.tiltDb !== undefined) graph.tiltDb = clampFinite(raw.tiltDb, -12, 12, "tiltDb", 2);
  if (raw.volumeDb !== undefined) graph.volumeDb = clampFinite(raw.volumeDb, -24, 6, "volumeDb", 2);
  if (raw.reflections !== undefined) {
    graph.reflections = {
      amount: clampFinite(raw.reflections.amount, 0, 1, "reflections.amount"),
      taps: (raw.reflections.taps ?? []).slice(0, 12).map((tap) => ({
        channel: tap.channel === 1 ? 1 : 0,
        delayMs: clampFinite(tap.delayMs, 1, 250, "reflections.delayMs", 2),
        gain: clampFinite(tap.gain, 0, 1, "reflections.gain"),
      })),
    };
  }
  if (raw.reverb !== undefined) {
    graph.reverb = {
      predelayMs: clampFinite(raw.reverb.predelayMs, 0, 120, "reverb.predelayMs", 2),
      decaySec: clampFinite(raw.reverb.decaySec, 0.05, 4, "reverb.decaySec"),
      dampHz: clampFinite(raw.reverb.dampHz, 400, 18000, "reverb.dampHz", 2),
      mix: clampFinite(raw.reverb.mix, 0, 1, "reverb.mix"),
    };
  }
  if (raw.width !== undefined) graph.width = clampFinite(raw.width, 0, 2, "width");
  if (raw.highpass !== undefined) graph.highpass = clampFinite(raw.highpass, 20, 4000, "highpass", 2);
  if (raw.lowpass !== undefined) graph.lowpass = clampFinite(raw.lowpass, 200, 20000, "lowpass", 2);
  if (raw.tailFadeMs !== undefined) graph.tailFadeMs = clampFinite(raw.tailFadeMs, 1, 5000, "tailFadeMs", 2);
  if (raw.loopable !== undefined) {
    if (typeof raw.loopable !== "boolean") throw new Error("loopable must be a boolean");
    graph.loopable = raw.loopable;
  }
  return graph;
}

export function buildCustomSoundSpec(input: {
  graph: SoundGraph;
  tune?: SoundTune;
  seed?: number;
}): SoundSynthesisSpec {
  return {
    engine: SOUND_ENGINE_NAME,
    engine_version: SOUND_ENGINE_VERSION,
    recipe_id: CUSTOM_GRAPH_RECIPE_ID,
    recipe_version: CUSTOM_GRAPH_RECIPE_VERSION,
    params: {},
    tune: normalizeSoundTune(input.tune),
    seed: normalizeSeed(input.seed),
    sample_rate: SAMPLE_RATE,
    channels: CHANNELS,
    graph: normalizeCustomSoundGraph(input.graph),
  };
}

/**
 * Deterministic canonical JSON of synthesis identity only.
 * Discovery metadata (name, desc, domain, category, use_for, avoid) is excluded by design.
 */
export function canonicalSoundSpecJson(spec: SoundSynthesisSpec): string {
  const sortedParams: Record<string, number> = {};
  for (const key of Object.keys(spec.params).sort()) {
    sortedParams[key] = spec.params[key];
  }
  return JSON.stringify({
    channels: spec.channels,
    engine: spec.engine,
    engine_version: spec.engine_version,
    ...(spec.graph !== undefined ? { graph: sortJsonKeys(spec.graph) } : {}),
    params: sortedParams,
    recipe_id: spec.recipe_id,
    recipe_version: spec.recipe_version,
    sample_rate: spec.sample_rate,
    seed: spec.seed,
    tune: Object.fromEntries(Object.entries(spec.tune).sort(([a], [b]) => a < b ? -1 : 1)),
  });
}

export function synthesizeCustomSound(input: {
  graph: SoundGraph;
  tune?: SoundTune;
  seed?: number;
}): SynthesisResult {
  const spec = buildCustomSoundSpec(input);
  const { left, right } = renderGraph(applySoundTune(spec.graph!, spec.tune, spec.seed), spec.seed);
  const acoustics = analyzeAcoustics(left, right);
  return {
    left,
    right,
    sampleRate: SAMPLE_RATE,
    channels: CHANNELS,
    spec,
    acoustics,
  };
}

export function synthesizeCustomWav(input: {
  graph: SoundGraph;
  tune?: SoundTune;
  seed?: number;
}): WavSynthesisResult {
  const result = synthesizeCustomSound(input);
  const wav = encodeWavPcm16(result.left, result.right);
  return { ...result, wav };
}

export function synthesizeSound(input: {
  recipeId: string;
  params?: Record<string, number>;
  tune?: SoundTune;
  seed?: number;
}): SynthesisResult {
  const spec = buildSoundSpec(input);
  const recipe = INTERNAL_SOUND_RECIPES[spec.recipe_id]!;
  const graph = recipe.buildGraph(spec.params);
  const { left, right } = renderGraph(applySoundTune(graph, spec.tune, spec.seed), spec.seed);
  const acoustics = analyzeAcoustics(left, right);
  return {
    left,
    right,
    sampleRate: SAMPLE_RATE,
    channels: CHANNELS,
    spec,
    acoustics,
  };
}

export function synthesizeWav(input: {
  recipeId: string;
  params?: Record<string, number>;
  tune?: SoundTune;
  seed?: number;
}): WavSynthesisResult {
  const result = synthesizeSound(input);
  const wav = encodeWavPcm16(result.left, result.right);
  return { ...result, wav };
}

export { encodeWavPcm16 };
