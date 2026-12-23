import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { encodeWavPcm16, SAMPLE_RATE } from "@rookie/sound-engine"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createFourBusWebAudio, packageAudioSourceLoader, validateAudioBuses, validateAudioEvents } from "./fourBusWebAudio"

const wav = new Uint8Array(encodeWavPcm16(new Float32Array(SAMPLE_RATE), new Float32Array(SAMPLE_RATE))).buffer
const sha = createHash("sha256").update(new Uint8Array(wav)).digest("hex")
const audioBuses = () => ["voice", "music", "sfx", "foley"].map(bus => ({ bus, fx_chain: { version: 1, nodes: [] as unknown[] } }))
const voice = {
  bus: "voice", source_sha256: sha, start_sample: 24000, source_in_sample: 4800, source_out_sample: 28800,
  duration_samples: 24000, gain_db: -6, fade_in_samples: 4800, fade_out_samples: 2400, ducking: false,
}

class Node {
  children: Node[] = []
  connect(node: Node) { this.children.push(node); return node }
  disconnect = vi.fn(() => { this.children.length = 0 })
}
const param = () => ({ value: 1, setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), setValueCurveAtTime: vi.fn() })
class BufferSource extends Node {
  buffer = null
  playbackRate = param()
  detune = param()
  loop = false
  loopStart = 0
  loopEnd = 0
  start = vi.fn()
  stop = vi.fn()
  onended: (() => void) | null = null
}
function recordingContext() {
  const destination = new Node()
  const gain = () => Object.assign(new Node(), { gain: param() })
  const panner = () => Object.assign(new Node(), { pan: param() })
  const filter = () => Object.assign(new Node(), { type: "", frequency: param(), gain: param(), Q: param() })
  const compressor = () => Object.assign(new Node(), { threshold: param(), ratio: param(), attack: param(), release: param(), knee: param() })
  return {
    currentTime: 3, destination,
    createGain: vi.fn(gain), createStereoPanner: vi.fn(panner), createBiquadFilter: vi.fn(filter), createDynamicsCompressor: vi.fn(compressor),
    createBufferSource: vi.fn(() => new BufferSource()),
    createWaveShaper: vi.fn(() => Object.assign(new Node(), { curve: new Float32Array() })),
    decodeAudioData: vi.fn(async (_bytes: ArrayBuffer) => ({ duration: 1, numberOfChannels: 2, length: Number(SAMPLE_RATE) })),
    resume: vi.fn(async () => {}), close: vi.fn(async () => {}),
  }
}
let ctx: ReturnType<typeof recordingContext>
beforeEach(() => {
  ctx = recordingContext()
  vi.stubGlobal("AudioContext", class { constructor() { return ctx } })
})
afterEach(() => vi.unstubAllGlobals())

describe("fourBusWebAudio", () => {
  it("connects each declared bus to the shared soft ceiling and applies FX in order", async () => {
    const groups = audioBuses()
    groups[0].fx_chain.nodes = [
      { type: "highpass", params: { frequency: 80 } },
      { type: "lowpass", params: { frequency: 8000 } },
      { type: "equalizer", params: { frequency: 1200, width: 2, gain: -3 } },
      { type: "volume", params: { volume: 0.5 } },
      { type: "volume", enabled: false, params: { volume: 0 } },
    ]
    groups[1].fx_chain.nodes = [{ type: "acompressor", params: { threshold: 0.25, ratio: 3, attack: 10, release: 100, makeup: 3, mix: 0.75 } }]
    const graph = createFourBusWebAudio(groups, [], vi.fn())
    await graph.prepare()
    const [high, low, eq] = ctx.createBiquadFilter.mock.results.map(r => r.value)
    const [voiceInput, volume, music, wet, dry, sum, sfx, foley] = ctx.createGain.mock.results.map(r => r.value)
    const comp = ctx.createDynamicsCompressor.mock.results[0].value, master = ctx.createWaveShaper.mock.results[0].value
    expect([high.type, low.type, eq.type]).toEqual(["highpass", "lowpass", "peaking"])
    expect([high.frequency.value, low.frequency.value, eq.frequency.value, eq.Q.value, eq.gain.value]).toEqual([80, 8000, 1200, 2, -3])
    expect(voiceInput.children).toEqual([high])
    expect(high.children).toEqual([low])
    expect(low.children).toEqual([eq])
    expect(eq.children).toEqual([volume])
    expect(volume.gain.value).toBe(0.5)
    expect(music.children).toEqual([comp, dry])
    expect(comp.children).toEqual([wet])
    expect([comp.threshold.value, comp.ratio.value, comp.attack.value, comp.release.value]).toEqual([20 * Math.log10(0.25), 3, 0.01, 0.1])
    expect([wet.gain.value, dry.gain.value]).toEqual([2.25, 0.25])
    expect(dry.children).toEqual([sum])
    expect(wet.children).toEqual([sum])
    for (const out of [volume, sum, sfx, foley]) expect(out.children).toEqual([master])
    expect(master.curve[2048]).toBe(0)
    expect(master.curve.at(-1)).toBeLessThan(10 ** (-0.52 / 20))
    expect(master.children).toEqual([])
    graph.play(0)
    expect(master.children).toEqual([ctx.destination])
    graph.pause()
    expect(master.children).toEqual([])
    await graph.dispose()
  })

  it("loads shared bytes once and reschedules offsets and gain envelopes from the submitted time", async () => {
    const load = vi.fn(async () => wav)
    const graph = createFourBusWebAudio(audioBuses(), [
      { ...voice, gain_automation: [{ sample: 0, gain: 0, easing: { kind: "linear" } }, { sample: 24000, gain: 1, easing: { kind: "hold" } }] },
      { ...voice, bus: "foley", start_sample: 96000, fade_in_samples: 0, fade_out_samples: 0 },
    ], load)
    await Promise.all([graph.prepare(), graph.prepare()])
    expect(load).toHaveBeenCalledTimes(1)
    expect(ctx.decodeAudioData).toHaveBeenCalledTimes(1)
    graph.play(0)
    const first = ctx.createBufferSource.mock.results[0].value
    expect(first.start).toHaveBeenCalledWith(3.5, 0.1)
    expect(first.stop).toHaveBeenCalledWith(4)
    const [trim, fadeIn, fadeOut, automation] = ctx.createGain.mock.results.slice(4, 8).map(r => r.value)
    expect(trim.gain.value).toBeCloseTo(10 ** (-6 / 20))
    expect(fadeIn.gain.linearRampToValueAtTime).toHaveBeenCalledWith(1, 3.6)
    expect(fadeOut.gain.linearRampToValueAtTime).toHaveBeenCalledWith(0, 4)
    expect(automation.gain.linearRampToValueAtTime).toHaveBeenCalledWith(1, 4)
    ctx.currentTime = 4
    graph.seek(0.75)
    expect(first.stop).toHaveBeenLastCalledWith()
    expect(first.disconnect).toHaveBeenCalled()
    const middle = ctx.createBufferSource.mock.results[2].value
    expect(middle.start).toHaveBeenCalledWith(4, 0.35)
    expect(middle.stop).toHaveBeenCalledWith(4.25)
    graph.pause()
    graph.seek(0.8)
    expect(ctx.createBufferSource).toHaveBeenCalledTimes(4)
    graph.play(10)
    expect(ctx.createBufferSource).toHaveBeenCalledTimes(4)
    await Promise.all([graph.dispose(), graph.dispose()])
    expect(ctx.close).toHaveBeenCalledTimes(1)
    expect(() => graph.play(0)).toThrow()
  })

  it("rejects unknown FX, incomplete groups, malformed windows and unsupported time stretching", () => {
    const buses = audioBuses()
    expect(() => validateAudioBuses([...buses.slice(0, 3), buses[0]])).toThrow()
    for (const fx of [{ type: "echo" }, { type: "volume", params: { volume: "1dB" } },
      { type: "acompressor", params: { lookahead: 2 } }, { type: "highpass", params: { frequency: NaN } }]) {
      buses[0].fx_chain.nodes = [fx]
      expect(() => validateAudioBuses(buses)).toThrow()
    }
    for (const event of [{ ...voice, start_sample: -1 }, { ...voice, gain_db: NaN }, { ...voice, source_out_sample: 0 },
      { ...voice, playback_rate: 2, preserve_pitch: true }, { ...voice, url: "https://unlisted.test/music.wav" }]) {
      expect(() => validateAudioEvents([event])).toThrow()
    }
    expect(() => validateAudioEvents([voice, { ...voice, bus: "music", ducking: true }])).toThrow(/ducking/)
    expect(() => validateAudioEvents([voice, { ...voice, bus: "foley", ducking: true }])).toThrow(/ducking/)
    expect(() => validateAudioEvents([{ ...voice, pan: 1.5 }])).toThrow()
    expect(() => validateAudioEvents([{ ...voice, pan_automation: [] }])).toThrow()
    expect(() => validateAudioEvents([{ ...voice, pan_automation: [{ sample: 0, pan: -1.2, easing: { kind: "linear" } }] }])).toThrow()
    expect(() => validateAudioEvents([{ ...voice, pan_automation: [{ sample: 100, pan: 0, easing: { kind: "linear" } }, { sample: 100, pan: 1, easing: { kind: "linear" } }] }])).toThrow()
    expect(() => validateAudioEvents([{ ...voice, pitch_semitones: 13 }])).toThrow()
    expect(() => validateAudioEvents([{ ...voice, tone: "reverb" }])).toThrow()
    expect(() => validateAudioEvents([{ ...voice, source_energy: "huge" }])).toThrow()
    expect(() => validateAudioEvents([{
      ...voice, loop: true, pan: -0.5, pitch_semitones: 2, tone: "warm",
      source_lufs: -20, source_active_db: -18, source_energy: "subtle", is_ambience: true,
      pan_automation: [
        { sample: 0, pan: -1, easing: { kind: "linear" } },
        { sample: 12000, pan: 1, easing: { kind: "hold" } },
      ],
    }])).not.toThrow()
    expect(ctx.resume).not.toHaveBeenCalled()
  })

  it("drives StereoPannerNode.pan from pan_automation keyframes in WebAudio playback", async () => {
    const graph = createFourBusWebAudio(audioBuses(), [{
      ...voice,
      bus: "sfx",
      start_sample: 0,
      source_in_sample: 0,
      source_out_sample: 48000,
      duration_samples: 48000,
      fade_in_samples: 0,
      fade_out_samples: 0,
      pan_automation: [
        { sample: 0, pan: -1, easing: { kind: "linear" } },
        { sample: 48000, pan: 1, easing: { kind: "hold" } },
      ],
    }], async () => wav)
    await graph.prepare()
    graph.play(0)
    const panner = ctx.createStereoPanner.mock.results[0].value
    expect(panner.pan.setValueAtTime).toHaveBeenCalledWith(-1, 3)
    expect(panner.pan.linearRampToValueAtTime).toHaveBeenCalledWith(1, 4)
    graph.pause()
    expect(panner.disconnect).toHaveBeenCalled()
    await graph.dispose()
  })

  it("applies live loop, pan, pitch detune and tone filters in WebAudio playback", async () => {
    const graph = createFourBusWebAudio(audioBuses(), [{
      ...voice,
      bus: "sfx",
      start_sample: 0,
      source_in_sample: 0,
      source_out_sample: 24000,
      duration_samples: 96000,
      fade_in_samples: 0,
      fade_out_samples: 0,
      loop: true,
      pan: -0.75,
      pitch_semitones: 4,
      tone: "muffled",
    }], async () => wav)
    await graph.prepare()
    graph.play(0.75)
    const src = ctx.createBufferSource.mock.results[0].value
    expect(src.loop).toBe(true)
    expect(src.loopStart).toBe(0)
    expect(src.loopEnd).toBe(0.5)
    expect(src.detune.value).toBe(400)
    expect(src.start).toHaveBeenCalledWith(3, 0.25)
    expect(src.stop).toHaveBeenCalledWith(4.25)
    const filter = ctx.createBiquadFilter.mock.results[0].value
    expect(filter.type).toBe("lowpass")
    expect(filter.frequency.value).toBe(850)
    const panner = ctx.createStereoPanner.mock.results[0].value
    expect(panner.pan.value).toBe(-0.75)
    graph.pause()
    expect(filter.disconnect).toHaveBeenCalled()
    expect(panner.disconnect).toHaveBeenCalled()
    await graph.dispose()
  })

  it("fetches only registered package-relative bytes without credentials or redirects", async () => {
    const assets = [{ path: "sub/index.html", sha256: "a".repeat(64) }, { path: "media/speech.wav", sha256: sha }]
    const load = packageAudioSourceLoader("https://assets.test/packages/42/sub/index.html?token=entry", assets, "sub/index.html")
    const network = vi.fn().mockResolvedValue(new Response(wav))
    vi.stubGlobal("fetch", network)
    const signal = new AbortController().signal
    await expect(load("0".repeat(64), signal)).rejects.toThrow(/Missing/)
    expect(network).not.toHaveBeenCalled()
    expect(await load(sha, signal)).toEqual(wav)
    expect(network).toHaveBeenCalledWith(new URL("https://assets.test/packages/42/media/speech.wav"),
      { credentials: "omit", redirect: "error", signal })
    network.mockResolvedValue(new Response(null, { status: 403 }))
    await expect(load(sha, signal)).rejects.toThrow()
    expect(() => packageAudioSourceLoader("https://assets.test/sub/index.html", [...assets, { path: "../secrets", sha256: sha }], "sub/index.html")).toThrow()
    expect(() => packageAudioSourceLoader("https://assets.test/sub/index.html", [assets[1]], "sub/index.html")).toThrow()
  })

  it("plays a frame-rounded whole SFX only through its last sample", async () => {
    const effect = { ...voice, bus: "sfx", start_sample: 0, source_in_sample: 0, source_out_sample: 3200,
      duration_samples: 3200, fade_in_samples: 0, fade_out_samples: 0 }
    ctx.decodeAudioData.mockResolvedValue({ duration: 2976 / SAMPLE_RATE, numberOfChannels: 2, length: 2976 })
    const graph = createFourBusWebAudio(audioBuses(), [effect], async () => wav, 30)
    await graph.prepare()
    graph.play(0)
    expect(ctx.createBufferSource.mock.results[0].value.stop).toHaveBeenCalledWith(3 + 2976 / SAMPLE_RATE)
    await graph.dispose()
    for (const change of [{ source_out_sample: 4800 }, { bus: "voice" }, { source_in_sample: 1 }]) {
      const bad = createFourBusWebAudio(audioBuses(), [{ ...effect, ...change }], async () => wav, 30)
      await expect(bad.prepare()).rejects.toThrow("exceeds decoded duration")
    }
  })

  it("plays a 780ms effect spanning 24 frames when its two endpoints round apart", async () => {
    const effect = { ...voice, bus: "sfx", start_sample: 224000, source_in_sample: 0, source_out_sample: 38400,
      duration_samples: 38400, fade_in_samples: 0, fade_out_samples: 0 }
    ctx.decodeAudioData.mockResolvedValue({ duration: 0.78, numberOfChannels: 2, length: 37440 })
    const graph = createFourBusWebAudio(audioBuses(), [effect], async () => wav, 30)
    await graph.prepare()
    graph.play(4)
    const when = 3 + (224000 - 4 * SAMPLE_RATE) / SAMPLE_RATE
    expect(ctx.createBufferSource.mock.results[0].value.stop).toHaveBeenCalledWith(when + 0.78)
    await graph.dispose()
    const invalid = { ...effect, duration_samples: 40000, source_out_sample: 40000 }
    await expect(createFourBusWebAudio(audioBuses(), [invalid], async () => wav, 30).prepare())
      .rejects.toThrow("exceeds decoded duration")
  })

  it("verifies byte identity and closes before allowing playback on a decode or load error", async () => {
    for (const reason of ["load", "digest", "decode", "empty", "length"]) {
      ctx = recordingContext()
      const load = vi.fn(async () => {
        if (reason === "load") throw new Error("network failure")
        return reason === "digest" ? new ArrayBuffer(1) : wav
      })
      if (reason === "decode") ctx.decodeAudioData.mockRejectedValueOnce(new Error("unsupported media"))
      if (reason === "empty") ctx.decodeAudioData.mockResolvedValueOnce({ duration: 0, numberOfChannels: 0, length: 0 })
      if (reason === "length") ctx.decodeAudioData.mockResolvedValueOnce({ duration: 0.1, numberOfChannels: 2, length: 4800 })
      const graph = createFourBusWebAudio(audioBuses(), [voice], load)
      await expect(graph.prepare()).rejects.toThrow()
      if (reason === "digest" || reason === "load") expect(ctx.decodeAudioData).not.toHaveBeenCalled()
      expect(() => graph.play(0)).toThrow()
      expect(ctx.createBufferSource).not.toHaveBeenCalled()
      await graph.dispose()
      expect(ctx.close).toHaveBeenCalledTimes(1)
    }
  })

  it("aborts pending loads on replacement without decoding or starting late audio", async () => {
    let resolve!: (bytes: ArrayBuffer) => void
    const pending = new Promise<ArrayBuffer>(res => { resolve = res })
    const load = vi.fn((_sha: string, _signal: AbortSignal) => pending)
    const graph = createFourBusWebAudio(audioBuses(), [voice], load)
    const prepared = graph.prepare()
    await graph.dispose()
    expect(load.mock.calls[0][1].aborted).toBe(true)
    resolve(wav)
    await expect(prepared).rejects.toThrow()
    expect(ctx.decodeAudioData).not.toHaveBeenCalled()
    expect(ctx.close).toHaveBeenCalledTimes(1)
  })

  it("uses the native audio graph without external animation runtimes", () => {
    const source = readFileSync(new URL("./fourBusWebAudio.ts", import.meta.url), "utf8")
    const imports = [...source.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)["']([^"']+)["']/g)].map(match => match[1])
    expect(imports).toEqual(["@rookie/sound-engine", "@rookie/video-spec"])
  })

  it("applies four-bus LUFS and peak-aware calibrationDb parity in WebAudio playback", async () => {
    const voiceEv = {
      ...voice,
      bus: "voice",
      gain_db: 0,
      fade_in_samples: 0,
      fade_out_samples: 0,
      source_lufs: -23.4,
    }
    const musicEv = {
      ...voice,
      bus: "music",
      gain_db: 0,
      fade_in_samples: 0,
      fade_out_samples: 0,
      ducking: false,
      source_lufs: -18,
      source_active_db: -6,
    }
    const graph = createFourBusWebAudio(audioBuses(), [voiceEv, musicEv], async () => wav)
    await graph.prepare()
    graph.play(0)
    // First 4 gains are the 4 bus inputs; each clip creates 3 gains (trim, fadeIn, fadeOut).
    const voiceTrim = ctx.createGain.mock.results[4].value
    const musicTrim = ctx.createGain.mock.results[7].value
    // voice: target -16 - (-23.4) = +7.4 dB
    expect(voiceTrim.gain.value).toBeCloseTo(10 ** (7.4 / 20))
    // music with voice: eff = max(-18, -6 - 6) = -12, target -34 => -22 dB
    expect(musicTrim.gain.value).toBeCloseTo(10 ** (-22 / 20))
    await graph.dispose()
  })
})
