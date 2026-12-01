import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import path from "node:path";
import type { AudioBusGroup, AudioDigestInput, AudioEvent } from "@repurposer/html-runtime-contract";
import { resolveAudioBus, SOURCE_TICKS_PER_SECOND, type VideoSpec } from "@repurposer/video-spec";
import { runFfprobe } from "../ffmpeg";
import { CACHE_DIR } from "../stage";

const buses: AudioBusGroup[] = (["voice", "music", "sfx", "foley"] as const)
  .map(bus => ({ bus, fx_chain: { version: 1, nodes: [] } }));

/** Project staged, pinned media into the sample-domain contract used by the offline mixer. */
export async function videoAudioPlan(spec: VideoSpec, audioBuses = buses) {
  const sample = (frame: number) => Math.round(frame * 48000 * spec.fps.den / spec.fps.num);
  const events: AudioEvent[] = [];
  const sources = new Map<string, string>();
  const hasAudio = new Map<string, boolean>();
  for (const track of spec.tracks) for (const clip of track.clips) {
    const object = clip.object;
    if (object.kind !== "audio" && (object.kind !== "video" || object.muted)) continue;
    const source = clip.audio_override ?? clip.source;
    if (!source) throw new Error(`Missing audio source for ${clip.clip_id}`);
    const name = source.url.split("/").at(-1)!;
    if (!/^[a-f0-9]{40}(?:\.[a-z0-9]{1,8})?$/i.test(name) ||
        source.url !== `http://127.0.0.1:${process.env.RENDER_PORT ?? 3001}/cache/${name}`)
      throw new Error(`Expected staged audio for ${clip.clip_id}`);
    const file = path.join(CACHE_DIR, name);
    let sha = source.digest;
    if (!sha) { // Historical explicit audio overrides may omit the byte digest.
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(file)) hash.update(chunk);
      sha = hash.digest("hex");
    }
    if (object.kind === "video" && !clip.audio_override) {
      if (!hasAudio.has(sha)) {
        const { stdout } = await runFfprobe(["-v", "error", "-select_streams", "a:0", "-show_entries",
          "stream=index", "-of", "csv=p=0", file]);
        hasAudio.set(sha, stdout.trim().length > 0);
      }
      if (!hasAudio.get(sha)) continue;
    }
    const role = track.role;
    const bus = role === "main" || role === "overlay" || role === "title" || role === "caption" ? "voice" : resolveAudioBus(role);
    const start = sample(clip.start_frame);
    const localSample = (frame: number) => sample(clip.start_frame + frame) - start;
    const outputLength = sample(clip.end_frame) - start;
    const curve = clip.audio_override ? undefined : clip.source_time_curve?.map(p => ({
      out_sample: localSample(p.out_frame), source_sample: Math.round(p.source_ticks * 48000 / SOURCE_TICKS_PER_SECOND),
      ...(p.easing !== undefined && { easing: p.easing }),
    }));
    const rate = clip.audio_override ? undefined : clip.playback_rate;
    const sourceIn = curve?.[0].source_sample ?? sample(source.start_frame ?? 0);
    const sourceOut = curve?.at(-1)?.source_sample ?? (source.end_frame !== undefined
      ? sample(source.end_frame) : sourceIn + Math.round(outputLength * (rate ?? 1)));
    const gain = clip.animations.find(a => a.property === "audio.gain" &&
      a.target_object_id === object.object_id && a.target_text_part_id === null);
    const automation = gain && [...gain.keyframes].sort((a, b) => a.at - b.at).map(k => ({
      sample: localSample(k.at), gain: Number(k.value),
      easing: k.easing.kind === "cubic_bezier" ? { kind: k.easing.kind, params: k.easing.params! } : { kind: k.easing.kind },
    }));
    // Compiled visual transitions extend the incoming/outgoing source windows across the cut.
    const incoming = object.kind === "video" && spec.transitions?.find(t => t.to_clip_id === clip.clip_id);
    const outgoing = object.kind === "video" && spec.transitions?.find(t => t.from_clip_id === clip.clip_id);
    sources.set(sha, file);
    events.push({
      bus, source_sha256: sha, start_sample: start, duration_samples: outputLength,
      source_in_sample: sourceIn, source_out_sample: sourceOut, gain_db: object.gain_db,
      fade_in_samples: incoming ? Math.min(outputLength, sample(incoming.end_frame) - sample(incoming.start_frame)) : 0,
      fade_out_samples: outgoing ? Math.min(outputLength, sample(outgoing.end_frame) - sample(outgoing.start_frame)) : 0,
      ducking: bus === "music",
      ...(automation && { gain_automation: automation }), ...(curve && { source_time_curve: curve }),
      ...(rate !== undefined && { playback_rate: rate }),
      ...((curve || rate !== undefined) && { preserve_pitch: clip.preserve_pitch ?? true }),
    });
  }
  const input: AudioDigestInput = {
    engine_version: "rookie-four-bus-v1", sample_rate: 48000, duration_samples: sample(spec.duration_frames),
    audio_buses: audioBuses, events,
  };
  return { input, sources };
}
