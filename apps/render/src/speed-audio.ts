import fs from "node:fs/promises";
import path from "node:path";
import {
  evaluateSourceTicksAtFrame, SOURCE_TICKS_PER_SECOND,
  type SourceTimeMapping,
} from "@rookie/video-spec";
import { runFfmpeg, runFfprobe } from "./ffmpeg";

const sampleRate = 48_000;
const tickToSample = (tick: number) => Math.round(tick * sampleRate / SOURCE_TICKS_PER_SECOND);

export function buildSpeedAudioFilterChain(rate: number, preservePitch: boolean, shortCut = false): string {
  if (!Number.isFinite(rate) || rate <= 0) throw new RangeError("audio tempo must be finite and positive");
  if (!preservePitch) {
    return `aresample=48000,asetrate=${Math.max(1, Math.round(sampleRate * rate))},aresample=48000`;
  }
  if (rate === 1) return "aresample=48000";
  const factors: number[] = [];
  while (rate > 2) { factors.push(2); rate /= 2; }
  while (rate < 0.5) { factors.push(0.5); rate *= 2; }
  factors.push(rate);
  const tempos = factors.map(f => `atempo=${f}`);
  // atempo chooses its WSOLA correlation window from the nominal sample rate.
  // Halve that window for short cuts, then restore the 48 kHz clock without resampling.
  return shortCut ? ["asetrate=24000", ...tempos, "asetrate=48000"].join(",")
    : [...tempos, "aresample=48000"].join(",");
}

type SpeedAudioOptions = {
  mapping: SourceTimeMapping;
  outputFrames: number;
  sourceEndTicks: number;
  preservePitch: boolean;
};

// Bound chord error to one source sample for resampling, or 0.5 ms of output
// time for WSOLA. Shorter subdivisions cannot improve its correlation precision.
function audioCuts(mapping: SourceTimeMapping, outputFrames: number, preservePitch: boolean): number[] {
  const curve = mapping.source_time_curve;
  if (!curve) return [0, outputFrames];
  const cuts = [0];
  const minFrames = Math.max(1, Math.floor(mapping.fps.num / (mapping.fps.den * 60)));
  function subdivide(start: number, end: number): void {
    const span = end - start;
    if (span > minFrames) {
      const a = evaluateSourceTicksAtFrame(mapping, start);
      const b = evaluateSourceTicksAtFrame(mapping, end);
      const ticksPerSecond = Math.abs(b - a) * mapping.fps.num / (span * mapping.fps.den);
      const tolerance = preservePitch ? Math.max(2, ticksPerSecond * 0.0005) : 2;
      const needsSplit = [0.25, 0.5, 0.75].some(p => {
        const f = start + Math.round(span * p);
        return Math.abs(evaluateSourceTicksAtFrame(mapping, f) - (a + (b - a) * (f - start) / span)) > tolerance;
      });
      if (needsSplit) {
        const mid = start + Math.floor(span / 2);
        subdivide(start, mid);
        subdivide(mid, end);
        return;
      }
    }
    cuts.push(end);
  }
  for (let i = 1; i < curve.length; i++) {
    if ((curve[i - 1].easing ?? "linear") === "linear") cuts.push(curve[i].out_frame);
    else subdivide(curve[i - 1].out_frame, curve[i].out_frame);
  }
  return cuts;
}

function speedGraph({ mapping, outputFrames, sourceEndTicks, preservePitch }: SpeedAudioOptions): string {
  const { num, den } = mapping.fps;
  const outputSample = (frame: number) => Math.round(frame * den * sampleRate / num);
  const sourceSample = (frame: number) => tickToSample(evaluateSourceTicksAtFrame(mapping, frame));
  const sourceLimit = tickToSample(sourceEndTicks);
  const cuts = audioCuts(mapping, outputFrames, preservePitch);
  const spans = cuts.slice(1).map((end, i) => {
    const start = cuts[i];
    const samples = outputSample(end) - outputSample(start);
    const begin = sourceSample(start), limit = sourceSample(end);
    const lo = Math.min(begin, limit), hi = Math.max(begin, limit);
    return { samples, begin: lo, limit: hi, reversed: limit < begin, silent: lo >= sourceLimit || lo === hi };
  }).filter(span => span.samples > 0);

  const filters: string[] = [], outputs: string[] = [], inputs: string[] = [];
  let previousOverlap = 0;
  for (const [i, span] of spans.entries()) {
    const { samples, begin, limit, reversed, silent } = span;
    const out = `[segment${i}]`;
    const next = spans[i + 1];
    // Independent WSOLA cuts can meet out of phase. Continue the outgoing signal
    // through a 5 ms linear overlap, without shifting any source or output boundary.
    const overlap = preservePitch && !silent && next && !next.silent ? Math.min(240, next.samples) : 0;
    if (silent) {
      filters.push(`anullsrc=r=48000:cl=stereo,atrim=end_sample=${samples}${out}`);
    } else {
      const rate = (limit - begin) / samples;
      const context = preservePitch ? 8192 * Math.max(1, Math.ceil(rate)) : 64;
      const readStart = reversed ? Math.max(0, begin - context) : begin;
      const readEnd = reversed ? Math.min(sourceLimit, limit) : Math.min(sourceLimit, limit + context);
      const label = `[input${i}]`;
      inputs.push(label);
      const chain = [
        `atrim=start_sample=${readStart}:end_sample=${readEnd}`, "asetpts=PTS-STARTPTS",
        ...(reversed ? ["areverse"] : []),
        `apad=pad_len=${context}`, buildSpeedAudioFilterChain(rate, preservePitch, samples < 4096),
        "apad", `atrim=end_sample=${samples + overlap}`,
      ];
      const fade = Math.min(240, samples);
      if (spans[i - 1]?.silent) chain.push(`afade=t=in:ss=0:ns=${fade}`);
      if (next?.silent) chain.push(`afade=t=out:ss=${samples - fade}:ns=${fade}`);
      filters.push(label + chain.join(",") + out);
    }
    if (previousOverlap) {
      const joined = `[joined${i}]`;
      filters.push(`${outputs.pop()!}${out}acrossfade=ns=${previousOverlap}:c1=tri:c2=tri${joined}`);
      outputs.push(joined);
    } else outputs.push(out);
    previousOverlap = overlap;
  }
  if (inputs.length) {
    filters.unshift(`[0:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,asplit=${inputs.length}${inputs.join("")}`);
  }
  filters.push(`${outputs.join("")}concat=n=${outputs.length}:v=0:a=1[out]`);
  return filters.join(";\n");
}

export async function renderSpeedAudioWav(input: string, output: string, options: SpeedAudioOptions): Promise<boolean> {
  const { stdout } = await runFfprobe(["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_type", "-of", "json", input]);
  const { streams } = JSON.parse(stdout);
  if (!Array.isArray(streams)) throw new Error("speed audio: ffprobe omitted streams");
  if (!streams.length) return false;
  const dir = await fs.mkdtemp(path.join(path.dirname(output), ".speed-"));
  try {
    const graph = path.join(dir, "filtergraph.txt");
    const wav = path.join(dir, "audio.wav");
    await fs.writeFile(graph, speedGraph(options));
    await runFfmpeg(["-v", "error", "-i", input, "-filter_complex_script", graph, "-map", "[out]",
      "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", wav]);
    await fs.rename(wav, output);
    return true;
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
