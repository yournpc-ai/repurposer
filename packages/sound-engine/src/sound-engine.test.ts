import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { analyzeAcoustics, createNoise, oscillatorSample, renderGraph } from "./dsp.js";
import { SAMPLE_RATE, type SoundGraph } from "./types.js";

import {
  CUSTOM_GRAPH_RECIPE_ID,
  SOUND_RECIPES,
  synthesizeCustomWav,
  synthesizeSound,
  canonicalSoundSpecJson,
  synthesizeWav,
} from "./index.js";

describe("@rookie/sound-engine core contract", () => {
  it("renders all recipes deterministically with zero clipping and valid acoustic cues", () => {
    assert.deepEqual(
      SOUND_RECIPES.slice(0, 22).map((r) => r.id),
      ["whoosh", "impact", "click", "riser", "stinger", "swoosh_cut",
        "sub_swell", "shimmer_lift", "deep_hit", "sub_drop", "kinetic_thud",
        "velvet_pass", "page_turn", "title_bloom", "metric_chime", "callout_ping",
        "studio_air", "pulse_bed", "soft_pop", "toggle_on", "select_tick", "confirm_chime"],
    );

    assert.equal(SOUND_RECIPES.length, 85);
    const validMaterials = new Set([
      "sub_cinematic",
      "air_transition",
      "harmonic_ui",
      "digital_ui",
      "organic_percussion",
      "ambience_bed",
    ]);
    const categories = new Map<string, ReturnType<typeof synthesizeSound>["acoustics"][]>();
    for (const recipe of SOUND_RECIPES) {
      assert.ok(recipe.material && validMaterials.has(recipe.material), `${recipe.id} must have valid material tag`);
      const a = synthesizeWav({ recipeId: recipe.id });
      const b = synthesizeWav({ recipeId: recipe.id });

      assert.equal(a.wav.byteLength, b.wav.byteLength);
      assert.ok(Buffer.from(a.wav).equals(Buffer.from(b.wav)), `${recipe.id} must be byte-identical`);
      assert.equal(Buffer.from(a.wav.slice(0, 4)).toString("ascii"), "RIFF");
      assert.equal(a.acoustics.sample_rate, 48000);
      assert.equal(a.acoustics.channels, 2);
      assert.ok(a.acoustics.peak_dbfs < 0, `${recipe.id} must not clip (peak=${a.acoustics.peak_dbfs})`);
      assert.ok(
        a.acoustics.peak_dbfs >= -2.5 && a.acoustics.peak_dbfs <= -1.5,
        `${recipe.id} must normalize near -2 dBFS (peak=${a.acoustics.peak_dbfs})`,
      );
      assert.ok(a.acoustics.spectral_centroid_hz > 40, `${recipe.id} spectral centroid must be positive`);
      assert.equal(a.acoustics.waveform_peaks.length, 32);

      assert.ok(a.acoustics.lufs > -35 && a.acoustics.lufs < -5, recipe.id);
      assert.ok(a.acoustics.active_db_35ms > -40 && a.acoustics.active_db_35ms <= 0, `${recipe.id} active_db_35ms=${a.acoustics.active_db_35ms}`);
      assert.ok(a.acoustics.tail_ms > 0 && a.acoustics.tail_ms <= a.acoustics.duration_ms, `${recipe.id} tail_ms=${a.acoustics.tail_ms}`);
      assert.ok(a.acoustics.bright_ratio >= 0 && a.acoustics.bright_ratio <= 1, `${recipe.id} bright_ratio=${a.acoustics.bright_ratio}`);
      for (const channel of [a.left, a.right]) {
        if (recipe.loopable) {
          // Seamless equal-power loop wrap: boundary step must not jump like a cut
          const seamStep = Math.abs(channel[0] - channel[channel.length - 1]);
          let maxInteriorStep = 0;
          for (let i = 1; i < channel.length; i++) {
            const d = Math.abs(channel[i] - channel[i - 1]);
            if (d > maxInteriorStep) maxInteriorStep = d;
          }
          assert.ok(
            seamStep <= Math.max(0.05, maxInteriorStep * 1.25),
            `${recipe.id} loop seam jump too large: seam=${seamStep} vs maxStep=${maxInteriorStep}`,
          );
        } else {
          assert.equal(Math.abs(channel[0]), 0);
          assert.equal(Math.abs(channel[channel.length - 1]), 0);
          assert.ok(channel.slice(-24).every(x => Math.abs(x) < 0.001), recipe.id);
        }
        assert.ok(Math.abs(channel.reduce((sum, x) => sum + x, 0) / channel.length) < 0.0005, recipe.id);
      }

      const siblings = categories.get(recipe.category) ?? [];
      for (const sibling of siblings) {
        const m = a.acoustics;
        const relative = (x: number, y: number) => Math.abs(Math.log(x / y));
        assert.ok(relative(m.duration_ms, sibling.duration_ms) > 0.18 ||
          relative(m.spectral_centroid_hz, sibling.spectral_centroid_hz) > 0.22 ||
          Math.abs(m.lufs - sibling.lufs) > 2.2 || Math.abs(m.peak_offset_ms - sibling.peak_offset_ms) > 45,
          recipe.id + " lacks an acoustic distinction within " + recipe.category);
      }
      categories.set(recipe.category, [...siblings, a.acoustics]);
      let energy = 0;
      let moment = 0;
      for (let i = 0; i < a.left.length; i++) {
        const power = a.left[i] ** 2 + a.right[i] ** 2;
        energy += power;
        moment += i * power;
      }
      const center = moment / (energy * a.left.length);
      const peak = a.acoustics.peak_offset_ms / a.acoustics.duration_ms;
      const window = { onset: [0, 0.35], energy_peak: [0.25, 0.75], end_peak: [0.65, 1] }[recipe.sync_cue];
      if (recipe.loopable) {
        // Stationary loopable beds have centered energy; a single 5ms noise peak may sit anywhere.
        assert.ok(center > 0.35 && center < 0.65, `${recipe.id}: loop center ${center} outside [0.35, 0.65]`);
      } else {
        for (const ratio of [peak, center]) {
          assert.ok(ratio > window[0] && ratio < window[1], `${recipe.id}: ${ratio} outside ${window}`);
        }
      }
    }
    assert.equal(categories.size, 24);
    for (const [category, siblings] of categories.entries()) {
      const min = 3;
      const max = category === "ambience" ? 8 : 5;
      assert.ok(siblings.length >= min && siblings.length <= max, `${category} has ${siblings.length} recipes`);
    }
  });

  it("stretches envelopes, transposes resonances and adjusts all seven tune axes", () => {
    const render = (tune: Parameters<typeof synthesizeSound>[0]["tune"], seed = 1) =>
      synthesizeSound({ recipeId: "tap_glass", tune, seed });
    const stretch = (length_scale: number) => synthesizeSound({ recipeId: "metric_chime", tune: { length_scale } }).acoustics;
    const short = stretch(0.5);
    const long = stretch(2);
    assert.equal(long.duration_ms, short.duration_ms * 4);
    assert.ok(Math.abs(long.spectral_centroid_hz / short.spectral_centroid_hz - 1) < 0.15);
    for (const [key, magnitude] of [["pitch_st", 7], ["tone_pct", 60]] as const) {
      assert.ok(render({ [key]: magnitude }).acoustics.spectral_centroid_hz >
        render({ [key]: -magnitude }).acoustics.spectral_centroid_hz);
    }
    const power = (x: Float32Array) => x.reduce((sum, sample) => sum + sample * sample, 0);
    assert.ok(power(render({ space_pct: 80 }).left.slice(-2200)) > 2 * power(render({ space_pct: -80 }).left.slice(-2200)));
    assert.ok(power(render({ punch_pct: 70 }).left.slice(0, 96)) > 2 * power(render({ punch_pct: -70 }).left.slice(0, 96)));
    const variant = render({ variation_pct: 60 }).left;
    assert.deepEqual(variant, render({ variation_pct: 60 }).left);
    assert.notDeepEqual(variant, render({ variation_pct: 60 }, 2).left);
    assert.ok(Math.abs(render({ volume_db: -12 }).acoustics.peak_dbfs - render({}).acoustics.peak_dbfs + 12) < 0.02);
    assert.ok(render({ volume_db: 6 }).acoustics.peak_dbfs < -0.5);
  });

  it("reflects parameter edits acoustically and excludes discovery metadata from canonical spec", () => {
    const bright = synthesizeWav({ recipeId: "impact", params: { pitch: 145, tone: 75 } });
    const deep = synthesizeWav({ recipeId: "impact", params: { pitch: 65, tone: 25 } });

    assert.ok(
      deep.acoustics.spectral_centroid_hz < bright.acoustics.spectral_centroid_hz,
      `deep impact centroid (${deep.acoustics.spectral_centroid_hz}) < bright (${bright.acoustics.spectral_centroid_hz})`,
    );

    const specJson = canonicalSoundSpecJson(deep.spec);
    for (const forbidden of ["name", "desc", "domain", "category", "use_for", "avoid", "mix_hint", "material", "loopable"]) {
      assert.ok(!specJson.includes(`"${forbidden}"`), `canonical spec must exclude ${forbidden}`);
    }
  });

  it("warps peak energy timing with peak_ratio on bell and riser envelopes", () => {
    for (const recipeId of ["whoosh", "sub_swell"] as const) {
      const early = synthesizeSound({ recipeId, tune: { peak_ratio: 0.25 } }).acoustics;
      const late = synthesizeSound({ recipeId, tune: { peak_ratio: 0.80 } }).acoustics;
      const earlyRatio = early.peak_offset_ms / early.duration_ms;
      const lateRatio = late.peak_offset_ms / late.duration_ms;
      assert.ok(earlyRatio < 0.42, `${recipeId} peak_ratio=0.25 produced ${earlyRatio.toFixed(3)}`);
      assert.ok(lateRatio > 0.65, `${recipeId} peak_ratio=0.80 produced ${lateRatio.toFixed(3)}`);
      assert.ok(lateRatio - earlyRatio > 0.35, `${recipeId} peak shift too small: ${earlyRatio.toFixed(3)} -> ${lateRatio.toFixed(3)}`);
    }
    // Omitted peak_ratio (default 0) preserves natural end_peak on sub_swell.
    const natural = synthesizeSound({ recipeId: "sub_swell" }).acoustics;
    assert.ok(natural.peak_offset_ms / natural.duration_ms > 0.75);
  });

  it("supports long custom graphs up to 60s and measures short-transient metrics accurately", () => {
    const longBed = synthesizeCustomWav({
      graph: {
        durationMs: 12000,
        loopable: true,
        layers: [
          {
            kind: "oscillator",
            waveform: "sine",
            freqStart: 60,
            gain: 0.25,
            envelope: { attackMs: 200, sustain: 1, releaseMs: 200 },
          },
        ],
      },
      seed: 77,
    });
    assert.equal(longBed.acoustics.duration_ms, 12000);
    assert.ok(longBed.acoustics.tail_ms > 11000);
    assert.ok(longBed.acoustics.bright_ratio < 0.01);

    // 60s boundary is accepted cleanly
    const sixty = synthesizeCustomWav({
      graph: {
        durationMs: 60000,
        loopable: true,
        layers: [
          {
            kind: "oscillator",
            waveform: "sine",
            freqStart: 50,
            gain: 0.2,
            envelope: { attackMs: 200, sustain: 1, releaseMs: 200 },
          },
        ],
      },
      seed: 7,
    });
    assert.equal(sixty.acoustics.duration_ms, 60000);

    // Low vs high sine & anti-phase stereo bright_ratio
    const n = SAMPLE_RATE;
    const low = new Float32Array(n);
    const high = new Float32Array(n);
    const highInv = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      low[i] = 0.25 * Math.sin(2 * Math.PI * 440 * i / SAMPLE_RATE);
      high[i] = 0.25 * Math.sin(2 * Math.PI * 6000 * i / SAMPLE_RATE);
      highInv[i] = -high[i];
    }
    const acLow = analyzeAcoustics(low, low);
    const acHigh = analyzeAcoustics(high, high);
    const acAnti = analyzeAcoustics(high, highInv);
    assert.ok(acLow.bright_ratio < 0.05, `low bright_ratio=${acLow.bright_ratio}`);
    assert.ok(acHigh.bright_ratio > 0.95, `high bright_ratio=${acHigh.bright_ratio}`);
    assert.ok(acAnti.bright_ratio > 0.95, `anti-phase bright_ratio=${acAnti.bright_ratio}`);
    const expectedDb = 10 * Math.log10((0.25 * 0.25) / 2);
    assert.ok(Math.abs(acLow.active_db_35ms - expectedDb) < 0.15, `active_db_35ms=${acLow.active_db_35ms} vs ${expectedDb}`);
    assert.ok(Math.abs(acLow.tail_ms - 950) < 10, `tail_ms=${acLow.tail_ms}`);

    const silent = analyzeAcoustics(new Float32Array(SAMPLE_RATE / 4), new Float32Array(SAMPLE_RATE / 4));
    assert.equal(silent.active_db_35ms, -96);
    assert.equal(silent.tail_ms, 0);
    assert.equal(silent.bright_ratio, 0);
  });
});

// Orthogonal projection on a DFT bin. Integer-cycle fixtures avoid leakage.
function binPower(samples: Float64Array, bin: number): number {
  let real = 0;
  let imag = 0;
  for (let i = 0; i < samples.length; i++) {
    const angle = 2 * Math.PI * i * bin / samples.length;
    real += samples[i] * Math.cos(angle);
    imag += samples[i] * Math.sin(angle);
  }
  return (real * real + imag * imag) / samples.length ** 2;
}

describe("DSP reference signals", () => {
  it("measures white, pink and brown power-density slopes across four octaves", () => {
    const size = 4096;
    for (const [color, target] of [["white", 0], ["pink", -3], ["brown", -6]] as const) {
      const noise = createNoise(color, 7391);
      const bands = [0, 0, 0, 0, 0];
      for (let frame = 0; frame < 16; frame++) {
        const samples = Float64Array.from({ length: size }, (_, i) =>
          noise() * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / size)));
        for (let octave = 0; octave < bands.length; octave++) {
          for (const k of [19, 21, 23, 25]) bands[octave] += binPower(samples, k * 2 ** octave);
        }
      }
      const slope = bands.reduce((sum, power, octave) => sum + (octave - 2) * Math.log10(power), 0);
      assert.ok(Math.abs(slope - target) < 0.65, `${color}: ${slope} dB/octave`);
    }
  });

  it("reduces folded harmonics of both discontinuous waveforms", () => {
    const n = 4800;
    const fundamental = 610; // 6.1 kHz, exactly three harmonics below Nyquist
    const step = fundamental / n;
    for (const wave of ["sawtooth", "square"] as const) {
      const residual = (corrected: boolean) => {
        const samples = Float64Array.from({ length: n }, (_, i) => {
          const phase = ((i * fundamental) % n) / n;
          if (corrected) return oscillatorSample(wave, phase, step);
          return wave === "sawtooth" ? 2 * phase - 1 : phase < 0.5 ? 1 : -1;
        });
        const total = samples.reduce((sum, x) => sum + x * x, 0) / n;
        const legal = [1, 2, 3].reduce((sum, h) => sum + 2 * binPower(samples, h * fundamental), 0);
        return (total - legal) / legal;
      };
      assert.ok(residual(true) < residual(false) * 0.15, wave);
    }
  });

  it("produces a delayed, decaying stereo reverb tail and collapses it at zero width", () => {
    const graph: SoundGraph = {
      durationMs: 700, layers: [{
        kind: "noise", gain: 0.3, durationMs: 9, filter: { kind: "lowpass", freqStart: 5300, q: 0.7 },
        envelope: { attackMs: 1, releaseMs: 2 },
      }],
      reverb: { predelayMs: 19, decaySec: 0.32, dampHz: 2600, mix: 1 },
    };
    const wet = renderGraph(graph, 91);
    assert.ok(wet.left.subarray(0, 42 * 48).every(x => x === 0));
    const energy = (from: number, to: number) => wet.left.subarray(from * 48, to * 48)
      .reduce((sum, x) => sum + x * x, 0);
    const early = energy(60, 160);
    assert.ok(early > 0.1);
    assert.ok(energy(220, 320) > early * 1e-7 && energy(220, 320) < early * 0.1);
    assert.notDeepEqual(wet.left, wet.right);
    const mono = renderGraph({ ...graph, width: 0 }, 91);
    assert.deepEqual(mono.left, mono.right);
  });

  it("changes frequency balance with notch and peaking EQ, and spreads detuned voices", () => {
    const response = (kind: "peaking" | "notch", gainDb: number) => {
      const { left } = renderGraph({
        durationMs: 150, layers: [1000, 3000].map(freqStart => ({
          kind: "oscillator", waveform: "sine", freqStart, gain: 0.2,
          envelope: { attackMs: 2, sustain: 1 },
          filter: { kind, freqStart: 1000, q: 3, gainDb },
        })),
      }, 1);
      const steady = Float64Array.from(left.subarray(2400, 4800));
      return binPower(steady, 50) / binPower(steady, 150);
    };
    assert.ok(response("notch", 0) < 0.01);
    assert.ok(response("peaking", 6) > 3.4);

    const chord: SoundGraph = { durationMs: 300, layers: [{
      kind: "oscillator", waveform: "sawtooth", freqStart: 261, gain: 0.4,
      voices: 8, detune: 9, envelope: { attackMs: 8, sustain: 0.8 },
    }] };
    const stereo = renderGraph(chord, 1);
    const difference = stereo.left.reduce((sum, x, i) => sum + (x - stereo.right[i]) ** 2, 0);
    assert.ok(difference / stereo.left.length > 0.001);
  });

  it("holds a reconstructed 12 kHz crest below the true-peak ceiling", () => {
    const { left } = renderGraph({
      durationMs: 160, lowpass: 17000, layers: [{
        kind: "oscillator", waveform: "sine", freqStart: 12000, gain: 1,
        envelope: { attackMs: 10, sustain: 1, releaseMs: 12 },
      }],
    }, 0);
    // Adjacent steady-state samples are in quadrature at exactly Fs/4.
    const i = 48 * 50;
    const crest = Math.hypot(left[i], left[i + 1]);
    assert.ok(crest > 1.10 * Math.max(Math.abs(left[i]), Math.abs(left[i + 1])));
    assert.ok(crest > 0.75 && crest <= 10 ** (-1.70 / 20), String(crest));
  });

  it("meters a calibrated stereo tone, ignores gated silence and pads sub-block SFX", () => {
    const signal = new Float32Array(SAMPLE_RATE * 3);
    for (let i = 0; i < SAMPLE_RATE; i++) signal[i] = 0.1 * Math.sin(2 * Math.PI * 1000 * i / SAMPLE_RATE);
    const loudness = (x: Float32Array) => analyzeAcoustics(x, x).lufs;
    assert.ok(Math.abs(loudness(signal.subarray(0, SAMPLE_RATE)) + 20) < 0.15);
    assert.ok(Math.abs(loudness(signal) - loudness(signal.subarray(0, SAMPLE_RATE * 1.5))) < 0.01);
    const gated = loudness(signal);
    for (let i = SAMPLE_RATE; i < signal.length; i++) {
      signal[i] = 0.001 * Math.sin(2 * Math.PI * 1000 * i / SAMPLE_RATE);
    }
    assert.ok(Math.abs(loudness(signal) - gated) < 0.05);
    const short = signal.slice(0, SAMPLE_RATE / 10);
    const padded = new Float32Array(SAMPLE_RATE * 0.4);
    padded.set(short);
    assert.equal(loudness(short), loudness(padded));
    assert.ok(Math.abs(loudness(short) + 26) < 0.15);
  });

  it("synthesizes freeform custom SoundGraph with modal metallic impact deterministically", () => {
    const graph: SoundGraph = {
      durationMs: 520,
      drive: 0.4,
      reverb: { predelayMs: 4, decaySec: 0.45, dampHz: 4200, mix: 0.18 },
      layers: [
        {
          kind: "oscillator",
          waveform: "sine",
          freqStart: 155,
          freqEnd: 34,
          pitchDecayRate: 22,
          gain: 0.9,
          envelope: { attackMs: 1.5, decayMs: 240, releaseMs: 30 },
        },
        {
          kind: "modal",
          freqStart: 580,
          ratios: [1, 2.76, 5.4, 8.93],
          amps: [1, 0.7, 0.42, 0.25],
          decaysMs: [180, 120, 75, 45],
          strike: 0.45,
          gain: 0.75,
          envelope: { attackMs: 0.8, decayMs: 260, releaseMs: 20 },
          pan: { start: -0.12, end: 0.12 },
        },
      ],
    };
    const first = synthesizeCustomWav({ graph, seed: 2026 });
    const second = synthesizeCustomWav({ graph, seed: 2026 });
    assert.equal(first.spec.recipe_id, CUSTOM_GRAPH_RECIPE_ID);
    assert.equal(canonicalSoundSpecJson(first.spec), canonicalSoundSpecJson(second.spec));
    assert.deepEqual(first.wav, second.wav);
    assert.ok(first.acoustics.peak_dbfs <= -0.45, `peak=${first.acoustics.peak_dbfs}`);
    assert.ok(first.acoustics.peak_offset_ms < 80, `peak_offset=${first.acoustics.peak_offset_ms}`);
    const subOnly = synthesizeCustomWav({ graph: { ...graph, layers: [graph.layers[0]] }, seed: 2026 });
    assert.ok(
      first.acoustics.spectral_centroid_hz > subOnly.acoustics.spectral_centroid_hz * 1.5,
      `modal centroid=${first.acoustics.spectral_centroid_hz} vs subOnly=${subOnly.acoustics.spectral_centroid_hz}`,
    );
  });
});
