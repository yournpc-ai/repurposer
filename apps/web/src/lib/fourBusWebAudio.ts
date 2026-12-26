import { SAMPLE_RATE } from "@rookie/sound-engine"
import { evaluateKeyframes, type VideoKeyframe } from "@rookie/video-spec"

const buses = ["voice", "music", "sfx", "foley"] as const
type Bus = (typeof buses)[number]
type RecordValue = Record<string, unknown>
type Effect = { type: string; enabled?: boolean; params?: Record<string, number> }
type BusGroup = { bus: Bus; fx_chain: { version: 1; nodes: Effect[] } }
type GainKey = { sample: number; gain: number; easing: VideoKeyframe["easing"] }
type PanKey = { sample: number; pan: number; easing: VideoKeyframe["easing"] }
const tones = ["none", "muffled", "telephone", "warm", "crisp"] as const
type AudioTone = (typeof tones)[number]
const energies = ["subtle", "medium", "high", "explosive"] as const
type AudioEnergy = (typeof energies)[number]
const vacuumModes = ["hard_stop_keep_tail", "full_vacuum", "lpf_dive"] as const
type AudioVacuumMode = (typeof vacuumModes)[number]
type VacuumWindow = { start_sample: number; end_sample: number; mode: AudioVacuumMode; tail_ms?: number }
type AudioEvent = {
  bus: Bus; source_sha256: string; start_sample: number; duration_samples: number
  source_in_sample: number; source_out_sample: number; gain_db: number
  fade_in_samples: number; fade_out_samples: number; ducking: boolean
  playback_rate?: number; preserve_pitch?: boolean; gain_automation?: GainKey[]; pan_automation?: PanKey[]
  loop?: boolean; pan?: number; pitch_semitones?: number; tone?: AudioTone
  source_lufs?: number; source_active_db?: number; source_energy?: AudioEnergy; is_ambience?: boolean
  vacuum_windows?: VacuumWindow[]
}
type LoadSource = (digest: string, signal: AbortSignal) => Promise<ArrayBuffer>
export type FourBusLevelSample = {
  /** Real-time normalized RMS energy in [0, 1] for this bus. */
  rms: number
  /** Positive frame-to-frame energy jump in [0, 1] for sharp SFX/percussive transients. */
  transient?: number
  /** Compact normalized spectrum bins in [0, 1] (up to 16 bins). */
  bins: number[]
}
export type FourBusLevels = Record<Bus, FourBusLevelSample> & {
  master: FourBusLevelSample
  /** True when voice/music/sfx arrived as separate live buses; false when server pre-mixed into one stem. */
  separated: boolean
}
export interface FourBusWebAudio {
  prepare(): Promise<void>
  play(seconds: number): void
  pause(): void
  seek(seconds: number): void
  setMuted?(muted: boolean): void
  sampleLevels?(): FourBusLevels
  dispose(): Promise<void>
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}
function fields(value: unknown, allowed: readonly string[]): value is RecordValue {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).every(key => allowed.includes(key))
}
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n)
const sample = (n: unknown): n is number => finite(n) && Number.isSafeInteger(n) && n >= 0
const digest = (s: unknown): s is string => typeof s === "string" && /^[a-f0-9]{64}$/.test(s)
const busName = (s: unknown): s is Bus => buses.includes(s as Bus)
const dbGain = (db: number) => 10 ** (db / 20)
const clampNum = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

export function calibrationDb(event: AudioEvent, hasVoice: boolean): number {
  const lufs = event.source_lufs
  const activeDb = event.source_active_db
  const hasLufs = typeof lufs === "number" && Number.isFinite(lufs)
  const hasActive = typeof activeDb === "number" && Number.isFinite(activeDb)
  if (!hasLufs && !hasActive) return 0
  if (event.bus === "voice") {
    return hasLufs ? clampNum(-16.0 - lufs, -9, 9) : 0
  }
  if (event.bus === "music") {
    const eff = hasVoice
      ? Math.max(hasLufs ? lufs : -Infinity, hasActive ? activeDb - 6.0 : -Infinity)
      : (hasLufs ? lufs : hasActive ? activeDb - 6.0 : -Infinity)
    if (!Number.isFinite(eff)) return 0
    const target = hasVoice ? -34.0 : -16.0
    return clampNum(target - eff, -24, 12)
  }
  const eff = Math.max(hasLufs ? lufs : -Infinity, hasActive ? activeDb - 3.0 : -Infinity)
  if (!Number.isFinite(eff)) return 0
  let target: number
  if (event.is_ambience) {
    target = hasVoice ? -34.0 : -22.0
  } else if (event.bus === "foley") {
    target = hasVoice ? -32.0 : -22.0
  } else if (event.source_energy === "subtle") {
    target = hasVoice ? -34.0 : -24.0
  } else if (event.source_energy === "high" || event.source_energy === "explosive") {
    target = hasVoice ? -27.0 : -19.0
  } else {
    target = hasVoice ? -30.0 : -21.0
  }
  return clampNum(target - eff, -24, 12)
}
const assetPath = /^(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*$/

// Numeric FFmpeg bus controls shared with the offline mixer. Compressor times are ms,
// threshold and makeup are amplitude ratios, and the default equalizer width unit is Q.
const controls: Record<string, Record<string, [number, number]>> = {
  highpass: { frequency: [0, SAMPLE_RATE / 2] }, lowpass: { frequency: [0, SAMPLE_RATE / 2] },
  equalizer: { frequency: [0, SAMPLE_RATE / 2], width: [Number.MIN_VALUE, Infinity], gain: [-900, 900] },
  acompressor: { threshold: [0.00097563, 1], ratio: [1, 20], attack: [0.01, 1000], release: [0.01, 1000], makeup: [1, 64], mix: [0, 1] },
  volume: { volume: [0, Number.MAX_VALUE] },
}
function checkEffect(node: unknown) {
  const strings = ["id", "fromPreset", "label", "fromEq"]
  const flags = ["enabled", "fromCarve", "fromLeveller"]
  check(fields(node, ["type", "params", "presetAmount", ...strings, ...flags]) &&
    typeof node.type === "string" && node.type.length &&
    strings.every(k => node[k] === undefined || typeof node[k] === "string" && node[k].length) &&
    flags.every(k => node[k] === undefined || typeof node[k] === "boolean") &&
    (node.presetAmount === undefined || finite(node.presetAmount) && node.presetAmount >= 0 && node.presetAmount <= 1),
  "Invalid audio FX node")
  const params = node.params ?? {}
  check(typeof params === "object" && !Array.isArray(params) && node.params !== null &&
    Object.values(params).every(v => typeof v === "string" || finite(v)), "Invalid audio FX parameters")
  if (node.enabled === false) return
  check(Object.hasOwn(controls, node.type), "Unsupported audio FX: " + node.type)
  const limits = controls[node.type]
  for (const [name, value] of Object.entries(params)) {
    check(Object.hasOwn(limits, name) && finite(value) && Number.isFinite(Math.fround(value)) &&
      value >= limits[name][0] && value <= limits[name][1], "Invalid audio FX control: " + name)
  }
}

export function validateAudioBuses(input: unknown): asserts input is BusGroup[] {
  check(Array.isArray(input) && input.length === 4, "Expected four audio buses")
  const names = new Set<Bus>()
  for (const group of input) {
    check(fields(group, ["bus", "fx_chain"]) && busName(group.bus) && !names.has(group.bus) &&
      fields(group.fx_chain, ["version", "nodes"]) && group.fx_chain.version === 1 &&
      Array.isArray(group.fx_chain.nodes), "Invalid audio bus")
    group.fx_chain.nodes.forEach(checkEffect)
    names.add(group.bus)
  }
}

function validGainKey(key: unknown): key is GainKey {
  if (!fields(key, ["sample", "gain", "easing"]) || !sample(key.sample) ||
      !finite(key.gain) || key.gain < 0 || !fields(key.easing, ["kind", "params"])) return false
  const { kind, params } = key.easing
  if (kind === "hold" || kind === "linear") return params === undefined
  return kind === "cubic_bezier" && Array.isArray(params) && params.length === 4 && params.every(finite) &&
    params[0] >= 0 && params[0] <= 1 && params[2] >= 0 && params[2] <= 1
}
function validPanKey(key: unknown): key is PanKey {
  if (!fields(key, ["sample", "pan", "easing"]) || !sample(key.sample) ||
      !finite(key.pan) || key.pan < -1 || key.pan > 1 || !fields(key.easing, ["kind", "params"])) return false
  const { kind, params } = key.easing
  if (kind === "hold" || kind === "linear") return params === undefined
  return kind === "cubic_bezier" && Array.isArray(params) && params.length === 4 && params.every(finite) &&
    params[0] >= 0 && params[0] <= 1 && params[2] >= 0 && params[2] <= 1
}
export function validateAudioEvents(input: unknown): asserts input is AudioEvent[] {
  check(Array.isArray(input), "Invalid audio events")
  for (const event of input) {
    check(fields(event, ["bus", "source_sha256", "start_sample", "duration_samples", "source_in_sample", "source_out_sample",
      "gain_db", "fade_in_samples", "fade_out_samples", "ducking", "playback_rate", "preserve_pitch", "gain_automation", "pan_automation", "source_time_curve",
      "loop", "pan", "pitch_semitones", "tone", "source_lufs", "source_active_db", "source_energy", "is_ambience", "vacuum_windows"]) &&
      busName(event.bus) && digest(event.source_sha256) && sample(event.start_sample) &&
      sample(event.duration_samples) && event.duration_samples > 0 && sample(event.start_sample + event.duration_samples) &&
      sample(event.source_in_sample) && sample(event.source_out_sample) && event.source_out_sample > event.source_in_sample &&
      finite(event.gain_db) && Number.isFinite(Math.fround(dbGain(event.gain_db))) &&
      sample(event.fade_in_samples) && event.fade_in_samples <= event.duration_samples &&
      sample(event.fade_out_samples) && event.fade_out_samples <= event.duration_samples &&
      typeof event.ducking === "boolean", "Invalid audio event")
    check(event.preserve_pitch === undefined || typeof event.preserve_pitch === "boolean", "Invalid pitch setting")
    check(event.playback_rate === undefined || finite(event.playback_rate) && event.playback_rate > 0, "Invalid playback rate")
    check(event.loop === undefined || typeof event.loop === "boolean", "Invalid loop setting")
    check(event.pan === undefined || finite(event.pan) && event.pan >= -1 && event.pan <= 1, "Invalid pan setting")
    check(event.pitch_semitones === undefined || finite(event.pitch_semitones) && event.pitch_semitones >= -12 && event.pitch_semitones <= 12, "Invalid pitch semitones")
    check(event.tone === undefined || typeof event.tone === "string" && tones.includes(event.tone as AudioTone), "Invalid tone setting")
    check(event.source_lufs === undefined || finite(event.source_lufs), "Invalid source_lufs")
    check(event.source_active_db === undefined || finite(event.source_active_db), "Invalid source_active_db")
    check(event.source_energy === undefined || typeof event.source_energy === "string" && energies.includes(event.source_energy as AudioEnergy), "Invalid source_energy")
    check(event.is_ambience === undefined || typeof event.is_ambience === "boolean", "Invalid is_ambience setting")
    // A buffer source changes pitch with rate. Time-stretched sources must arrive as baked audio.
    check(event.source_time_curve === undefined && ((event.playback_rate ?? 1) === 1 || event.preserve_pitch === false),
      "Time-stretched audio requires a prepared preview source")
    const keys = event.gain_automation
    check(keys === undefined || Array.isArray(keys) && keys.length > 0 &&
      keys.every((key, i) => validGainKey(key) && (!i || key.sample > keys[i - 1].sample)), "Invalid gain automation")
    const panKeys = event.pan_automation
    check(panKeys === undefined || Array.isArray(panKeys) && panKeys.length > 0 &&
      panKeys.every((key, i) => validPanKey(key) && (!i || key.sample > panKeys[i - 1].sample)), "Invalid pan automation")
    const eventDurationSamples = event.duration_samples as number
    const vacs = event.vacuum_windows
    check(vacs === undefined || Array.isArray(vacs) && vacs.length > 0 && vacs.length <= 16 &&
      vacs.every(w => fields(w, ["start_sample", "end_sample", "mode", "tail_ms"]) &&
        sample(w.start_sample) && sample(w.end_sample) && w.end_sample > w.start_sample &&
        w.end_sample <= eventDurationSamples &&
        typeof w.mode === "string" && vacuumModes.includes(w.mode as AudioVacuumMode) &&
        (w.tail_ms === undefined || (finite(w.tail_ms) && w.tail_ms >= 40 && w.tail_ms <= 1200))),
      "Invalid vacuum windows")
  }
  const voice = input.some(e => e.bus === "voice")
  check(!voice || !input.some(e => (e.bus === "music" || e.bus === "foley") && e.ducking), "Sidechain ducking requires a prepared preview source")
}

// entryUrl has already passed the host's controlled-entry check. Asset paths are
// package-relative even when the HTML entry lives several directories below the manifest.
export function packageAudioSourceLoader(entryUrl: string, assets: unknown, entryPath: string): LoadSource {
  const entry = new URL(entryUrl)
  check((entry.protocol === "https:" || entry.protocol === "http:") &&
    !entry.username && !entry.password && typeof entryPath === "string" && assetPath.test(entryPath),
    "Invalid audio package entry")
  const root = new URL("../".repeat(entryPath.split("/").length - 1) || "./", entry)
  check(Array.isArray(assets), "Invalid audio package assets")
  const byDigest = new Map<string, URL>()
  const paths = new Set<string>()
  for (const asset of assets) {
    check(fields(asset, ["path", "sha256"]) && typeof asset.path === "string" && assetPath.test(asset.path) &&
      !paths.has(asset.path) && digest(asset.sha256), "Invalid audio package asset")
    paths.add(asset.path)
    byDigest.set(asset.sha256, new URL(asset.path, root))
  }
  check(paths.has(entryPath), "Audio package has no registered entry")
  return async (sha, signal) => {
    const url = byDigest.get(sha)
    check(url, "Missing audio package asset")
    const response = await fetch(url, { signal, credentials: "omit", redirect: "error" })
    check(response.ok, "Could not load audio asset")
    return response.arrayBuffer()
  }
}

function appendEffect(ctx: AudioContext, input: AudioNode, { type, params: p = {} }: Effect): AudioNode {
  if (type === "volume") {
    const gain = ctx.createGain()
    gain.gain.value = p.volume ?? 1
    return input.connect(gain)
  }
  if (type === "acompressor") {
    const compressor = ctx.createDynamicsCompressor()
    compressor.threshold.value = 20 * Math.log10(p.threshold ?? 0.125)
    compressor.ratio.value = p.ratio ?? 2
    compressor.attack.value = (p.attack ?? 20) / 1000
    compressor.release.value = (p.release ?? 250) / 1000
    compressor.knee.value = 6
    const mix = p.mix ?? 1
    const wet = ctx.createGain(), dry = ctx.createGain(), sum = ctx.createGain()
    wet.gain.value = mix * (p.makeup ?? 1)
    dry.gain.value = 1 - mix
    input.connect(compressor).connect(wet).connect(sum)
    input.connect(dry).connect(sum)
    return sum
  }
  const filter = ctx.createBiquadFilter()
  filter.type = type === "equalizer" ? "peaking" : type as "highpass" | "lowpass"
  filter.frequency.value = p.frequency ?? (type === "highpass" ? 3000 : type === "lowpass" ? 500 : 0)
  // Web Audio expresses low/high-pass resonance in dB; peaking filters take linear Q.
  filter.Q.value = type === "equalizer" ? p.width ?? 1 : 20 * Math.log10(Math.SQRT1_2)
  filter.gain.value = p.gain ?? 0
  return input.connect(filter)
}

function outputLimiter(ctx: AudioContext) {
  const limiter = ctx.createWaveShaper()
  const knee = dbGain(-2), ceiling = dbGain(-0.52)
  // Same soft knee and ceiling as the sound engine's stereo master.
  limiter.curve = Float32Array.from({ length: 4097 }, (_, i) => {
    const x = i / 2048 - 1, magnitude = Math.abs(x)
    return magnitude <= knee ? x : Math.sign(x) * (knee + (ceiling - knee) * Math.tanh((magnitude - knee) / (ceiling - knee)))
  })
  return limiter
}

function applyAutomation(param: AudioParam, keys: GainKey[], at: number, end: number, when: number) {
  const frames = keys.map(k => ({ at: k.sample, easing: k.easing, value: k.gain }))
  const value = (s: number) => Number(evaluateKeyframes(frames, s))
  param.setValueAtTime(value(at), when)
  for (let i = 0; i + 1 < keys.length; i++) {
    const from = Math.max(at, keys[i].sample), to = Math.min(end, keys[i + 1].sample)
    if (to <= from) continue
    const start = when + (from - at) / SAMPLE_RATE, length = (to - from) / SAMPLE_RATE
    const kind = keys[i].easing.kind
    if (kind === "hold") {
      param.setValueAtTime(value(to), start + length)
    } else {
      param.setValueAtTime(value(from), start)
      const steps = kind === "cubic_bezier" ? 64 : 1
      for (let step = 1; step <= steps; step++) {
        const fraction = step / steps
        param.linearRampToValueAtTime(value(from + (to - from) * fraction), start + length * fraction)
      }
    }
  }
}

function createToneNodes(ctx: AudioContext, tone: AudioTone | undefined): AudioNode[] {
  if (!tone || tone === "none") return []
  const biquad = (type: BiquadFilterType, frequency: number, Q: number, gain = 0) => {
    const f = ctx.createBiquadFilter()
    f.type = type
    f.frequency.value = frequency
    f.Q.value = Q
    f.gain.value = gain
    return f
  }
  if (tone === "muffled") return [biquad("lowpass", 850, 20 * Math.log10(Math.SQRT1_2))]
  if (tone === "telephone") {
    const comp = ctx.createDynamicsCompressor()
    comp.threshold.value = -20
    comp.ratio.value = 4
    comp.attack.value = 0.01
    comp.release.value = 0.12
    comp.knee.value = 6
    return [biquad("highpass", 350, 20 * Math.log10(Math.SQRT1_2)), biquad("lowpass", 3200, 20 * Math.log10(Math.SQRT1_2)), comp]
  }
  if (tone === "warm") return [biquad("peaking", 220, 1.2, 2.5), biquad("peaking", 6000, 2, -2.5)]
  return [biquad("highpass", 120, 20 * Math.log10(Math.SQRT1_2)), biquad("peaking", 5000, 1.6, 2.5)]
}

/** Create on the initiating playback gesture; prepare() unlocks the context before decoding. */
export function createFourBusWebAudio(audioBuses: unknown, events: unknown, loadSource: LoadSource, fps?: number): FourBusWebAudio {
  validateAudioBuses(audioBuses)
  validateAudioEvents(events)
  const groups = audioBuses, timeline = events
  const ctx = new AudioContext({ sampleRate: SAMPLE_RATE })
  const abort = new AbortController()
  const inputs = new Map<Bus, GainNode>()
  const analysers = new Map<Bus, { node: AnalyserNode; time: Uint8Array<ArrayBuffer>; freq: Uint8Array<ArrayBuffer>; prevRms: number }>()
  let masterAnalyser: { node: AnalyserNode; time: Uint8Array<ArrayBuffer>; freq: Uint8Array<ArrayBuffer>; prevRms: number } | null = null
  const separated = timeline.some(e => e.bus === "voice" || e.bus === "music")
  const buffers = new Map<string, AudioBuffer>()
  const active = new Map<AudioBufferSourceNode, AudioNode[]>()
  let limiter: WaveShaperNode
  let masterGain: GainNode | undefined
  let muted = false
  let preparing: Promise<void> | undefined, closing: Promise<void> | undefined
  let playing = false, ready = false

  function emptySample(): FourBusLevelSample {
    return { rms: 0, bins: [] }
  }

  function emptyLevels(): FourBusLevels {
    return {
      voice: emptySample(),
      music: emptySample(),
      sfx: emptySample(),
      foley: emptySample(),
      master: emptySample(),
      separated,
    }
  }

  function readAnalyser(entry: { node: AnalyserNode; time: Uint8Array<ArrayBuffer>; freq: Uint8Array<ArrayBuffer>; prevRms: number }): FourBusLevelSample {
    entry.node.getByteTimeDomainData(entry.time)
    let sumSq = 0
    for (let i = 0; i < entry.time.length; i++) {
      const centered = (entry.time[i] - 128) / 128
      sumSq += centered * centered
    }
    const rawRms = Math.sqrt(sumSq / entry.time.length)
    // Perceptual dBFS meter (-54 dBFS floor .. -6 dBFS ceiling -> 0..1) so ducked
    // background music (-22 dB) reads naturally while true digital silence stays 0.
    const db = rawRms > 1e-5 ? 20 * Math.log10(rawRms) : -100
    const rms = db <= -54 ? 0 : Math.min(1, Math.max(0, (db + 54) / 48))
    const transient = Math.min(1, Math.max(0, rms - entry.prevRms) * 5.2)
    entry.prevRms = rms
    entry.node.getByteFrequencyData(entry.freq)
    const count = Math.min(16, entry.freq.length)
    const bins: number[] = new Array(count)
    for (let i = 0; i < count; i++) {
      bins[i] = entry.freq[i] / 255
    }
    return { rms, transient, bins }
  }

  function sampleLevels(): FourBusLevels {
    const out = emptyLevels()
    if (!playing) return out
    for (const bus of buses) {
      const entry = analysers.get(bus)
      if (entry) out[bus] = readAnalyser(entry)
    }
    if (masterAnalyser) {
      out.master = readAnalyser(masterAnalyser)
    }
    return out
  }

  function pause() {
    for (const [source, gains] of active) {
      source.onended = null
      source.stop()
      source.disconnect()
      gains.forEach(gain => gain.disconnect())
    }
    active.clear()
    if (playing) {
      limiter.disconnect()
      masterGain?.disconnect()
    }
    playing = false
  }
  function setMuted(next: boolean) {
    muted = Boolean(next)
    if (masterGain) {
      masterGain.gain.setValueAtTime(muted ? 0 : 1, ctx.currentTime)
    }
  }
  function dispose() {
    if (!closing) {
      abort.abort()
      pause()
      inputs.forEach(gain => gain.disconnect())
      analysers.forEach(({ node }) => node.disconnect())
      analysers.clear()
      masterAnalyser?.node.disconnect()
      masterAnalyser = null
      buffers.clear()
      closing = ctx.close()
    }
    return closing
  }
  async function prepare() {
    abort.signal.throwIfAborted()
    try {
      const unlocked = ctx.resume()
      limiter = outputLimiter(ctx)
      masterGain = ctx.createGain()
      masterGain.gain.value = muted ? 0 : 1
      for (const group of groups) {
        const input = ctx.createGain()
        inputs.set(group.bus, input)
        let tail: AudioNode = input
        for (const fx of group.fx_chain.nodes) if (fx.enabled !== false) tail = appendEffect(ctx, tail, fx)
        if (typeof ctx.createAnalyser === "function") {
          const analyser = ctx.createAnalyser()
          analyser.fftSize = 64
          analyser.smoothingTimeConstant = 0.72
          tail.connect(analyser)
          analysers.set(group.bus, {
            node: analyser,
            time: new Uint8Array(new ArrayBuffer(analyser.fftSize)),
            freq: new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount)),
            prevRms: 0,
          })
        }
        tail.connect(limiter)
      }
      if (typeof ctx.createAnalyser === "function") {
        const m = ctx.createAnalyser()
        m.fftSize = 64
        m.smoothingTimeConstant = 0.72
        limiter.connect(m)
        masterAnalyser = {
          node: m,
          time: new Uint8Array(new ArrayBuffer(m.fftSize)),
          freq: new Uint8Array(new ArrayBuffer(m.frequencyBinCount)),
          prevRms: 0,
        }
      }
      const loads = [...new Set(timeline.map(e => e.source_sha256))].map(async sha => {
        const bytes = await loadSource(sha, abort.signal)
        abort.signal.throwIfAborted()
        const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
        check(Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("") === sha, "Audio source digest mismatch")
        abort.signal.throwIfAborted()
        const buffer = await ctx.decodeAudioData(bytes.slice(0))
        abort.signal.throwIfAborted()
        check(buffer.length > 0 && buffer.numberOfChannels > 0, "Empty decoded audio")
        buffers.set(sha, buffer)
      })
      await Promise.all([unlocked, ...loads])
      abort.signal.throwIfAborted()
      for (const e of timeline) {
        const samples = Math.round(buffers.get(e.source_sha256)!.duration * SAMPLE_RATE)
        // Start and end are rounded independently. An off-grid placement can
        // span ceil(duration * fps) frames. play() stops at the last sample.
        const roundedEffect = e.bus === "sfx" && e.source_in_sample === 0 &&
          (e.playback_rate ?? 1) === 1 && fps !== undefined && Number.isFinite(fps) && fps > 0 &&
          e.source_out_sample === e.duration_samples &&
          e.source_out_sample === Math.round(Math.ceil(samples * fps / SAMPLE_RATE) * SAMPLE_RATE / fps)
        check(e.source_out_sample <= samples || roundedEffect, "Audio source window exceeds decoded duration")
      }
      ready = true
    } catch (error) {
      await dispose()
      throw error
    }
  }
  function play(seconds: number) {
    check(ready && !abort.signal.aborted && finite(seconds) && seconds >= 0, "Audio preview is not ready")
    pause()
    const position = Math.round(seconds * SAMPLE_RATE), now = ctx.currentTime
    try {
      if (masterGain) {
        masterGain.gain.setValueAtTime(muted ? 0 : 1, now)
        limiter.connect(masterGain)
        masterGain.connect(ctx.destination)
      } else {
        limiter.connect(ctx.destination)
      }
      if (masterAnalyser) {
        masterAnalyser.prevRms = 0
        limiter.connect(masterAnalyser.node)
      }
      analysers.forEach(entry => { entry.prevRms = 0 })
      playing = true
      const hasVoice = timeline.some(item => item.bus === "voice")
      for (const e of timeline) {
        const rate = e.playback_rate ?? 1, at = Math.max(0, position - e.start_sample)
        const buffer = buffers.get(e.source_sha256)!
        const sourceEnd = Math.min(e.source_out_sample, Math.round(buffer.duration * SAMPLE_RATE))
        const segLen = sourceEnd - e.source_in_sample
        const isLoop = e.loop === true && segLen > 0
        const end = isLoop ? e.duration_samples : Math.min(e.duration_samples, segLen / rate)
        if (at >= end) continue
        const when = now + Math.max(0, e.start_sample - position) / SAMPLE_RATE
        const length = (end - at) / SAMPLE_RATE
        const source = ctx.createBufferSource()
        source.buffer = buffer
        source.playbackRate.value = rate
        if (e.pitch_semitones !== undefined && Math.abs(e.pitch_semitones) >= 0.05 && source.detune) {
          source.detune.value = e.pitch_semitones * 100
        }
        if (isLoop) {
          source.loop = true
          source.loopStart = e.source_in_sample / SAMPLE_RATE
          source.loopEnd = sourceEnd / SAMPLE_RATE
        }
        const trim = ctx.createGain(), fadeIn = ctx.createGain(), fadeOut = ctx.createGain()
        const nodes: AudioNode[] = [...createToneNodes(ctx, e.tone), trim, fadeIn, fadeOut]
        trim.gain.value = dbGain(e.gain_db + calibrationDb(e, hasVoice))
        fadeIn.gain.setValueAtTime(e.fade_in_samples ? Math.min(1, at / e.fade_in_samples) : 1, when)
        if (at < e.fade_in_samples) fadeIn.gain.linearRampToValueAtTime(1, when + (e.fade_in_samples - at) / SAMPLE_RATE)
        if (e.fade_out_samples) {
          const start = e.duration_samples - e.fade_out_samples
          fadeOut.gain.setValueAtTime(Math.min(1, (e.duration_samples - at) / e.fade_out_samples), when + Math.max(0, start - at) / SAMPLE_RATE)
          fadeOut.gain.linearRampToValueAtTime(0, when + (e.duration_samples - at) / SAMPLE_RATE)
        }
        if (e.gain_automation) {
          const automation = ctx.createGain()
          applyAutomation(automation.gain, e.gain_automation, at, end, when)
          nodes.push(automation)
        }
        if (e.vacuum_windows && e.vacuum_windows.length > 0) {
          const cutWins = e.vacuum_windows.filter(w => w.mode === "full_vacuum" || w.mode === "hard_stop_keep_tail")
          if (cutWins.length > 0) {
            const vacGain = ctx.createGain()
            const initialInCut = cutWins.some(w => at >= w.start_sample && at < w.end_sample)
            vacGain.gain.setValueAtTime(initialInCut ? 0 : 1, when)
            for (const w of cutWins) {
              if (w.end_sample <= at || w.start_sample >= end) continue
              const fadeDown = 0.012
              const fadeUp = 0.008
              const tStart = when + Math.max(0, w.start_sample - at) / SAMPLE_RATE
              const tEnd = when + Math.max(0, w.end_sample - at) / SAMPLE_RATE
              if (w.start_sample > at) {
                vacGain.gain.setValueAtTime(1, Math.max(when, tStart - fadeDown))
                vacGain.gain.linearRampToValueAtTime(0, tStart)
              }
              if (w.end_sample < end) {
                vacGain.gain.setValueAtTime(0, tEnd)
                vacGain.gain.linearRampToValueAtTime(1, tEnd + fadeUp)
              }
            }
            nodes.push(vacGain)
          }
          const diveWins = e.vacuum_windows.filter(w => w.mode === "lpf_dive")
          if (diveWins.length > 0) {
            const lpf = ctx.createBiquadFilter()
            lpf.type = "lowpass"
            lpf.Q.value = 20 * Math.log10(Math.SQRT1_2)
            const initialInDive = diveWins.some(w => at >= w.start_sample && at < w.end_sample)
            lpf.frequency.setValueAtTime(initialInDive ? 240 : 20000, when)
            for (const w of diveWins) {
              if (w.end_sample <= at || w.start_sample >= end) continue
              const tStart = when + Math.max(0, w.start_sample - at) / SAMPLE_RATE
              const tEnd = when + Math.max(0, w.end_sample - at) / SAMPLE_RATE
              if (w.start_sample > at) {
                lpf.frequency.setValueAtTime(20000, Math.max(when, tStart - 0.02))
                lpf.frequency.linearRampToValueAtTime(240, tStart)
              }
              if (w.end_sample < end) {
                lpf.frequency.setValueAtTime(240, tEnd)
                lpf.frequency.linearRampToValueAtTime(20000, tEnd + 0.02)
              }
            }
            nodes.push(lpf)
          }
        }
        if (e.pan_automation && typeof ctx.createStereoPanner === "function") {
          const panner = ctx.createStereoPanner()
          applyAutomation(panner.pan, e.pan_automation.map(k => ({ sample: k.sample, gain: k.pan, easing: k.easing })), at, end, when)
          nodes.push(panner)
        } else if (e.pan !== undefined && Math.abs(e.pan) >= 0.01 && typeof ctx.createStereoPanner === "function") {
          const panner = ctx.createStereoPanner()
          panner.pan.value = Math.max(-1, Math.min(1, e.pan))
          nodes.push(panner)
        }
        let tail: AudioNode = source
        for (const node of nodes) tail = tail.connect(node)
        tail.connect(inputs.get(e.bus)!)
        source.onended = () => {
          source.disconnect()
          nodes.forEach(node => node.disconnect())
          active.delete(source)
        }
        const startOffset = isLoop
          ? (e.source_in_sample + ((at * rate) % segLen)) / SAMPLE_RATE
          : (e.source_in_sample + at * rate) / SAMPLE_RATE
        source.start(when, startOffset)
        active.set(source, nodes)
        source.stop(when + length)
      }
    } catch (error) {
      pause()
      throw error
    }
  }
  return { prepare: () => preparing ??= prepare(), play, pause, seek(seconds) { if (playing) play(seconds) }, setMuted, sampleLevels, dispose }
}
