import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import type { AudioBusGroup, AudioDigestInput, AudioEvent } from "@rookie/html-runtime-contract";
import { evaluateAnimation, resolveAudioBus, SOURCE_TICKS_PER_SECOND, type VideoSpec } from "@rookie/video-spec";
import { runFfprobe } from "../ffmpeg";
import { stagedFile } from "../stage";

export const defaultAudioBuses: AudioBusGroup[] = (["voice", "music", "sfx", "foley"] as const)
  .map(bus => ({ bus, fx_chain: { version: 1, nodes: [] } }));

/** Project staged, pinned media into the sample-domain contract used by the offline mixer. */
export async function videoAudioPlan(spec: VideoSpec, audioBuses = defaultAudioBuses) {
  const sample = (frame: number) => Math.round(frame * 48000 * spec.fps.den / spec.fps.num);
  const events: AudioEvent[] = [];
  const sources = new Map<string, string>();
  const hasAudio = new Map<string, boolean>();
  for (const track of spec.tracks) for (const clip of track.clips) {
    const object = clip.object;
    if (object.kind !== "audio" && (object.kind !== "video" || object.muted)) continue;
    if (object.kind === "audio" && object.muted === true) continue;
    const source = clip.audio_override ?? clip.source;
    if (!source) throw new Error(`Missing audio source for ${clip.clip_id}`);
    const file = stagedFile(source.url);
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
    const isLoop = object.kind === "audio" && object.loop === true;
    const sourceIn = curve?.[0].source_sample ?? sample(source.start_frame ?? 0);
    const sourceOut = isLoop && source.end_frame !== undefined
      ? sample(source.end_frame)
      : (curve?.at(-1)?.source_sample ?? (source.end_frame !== undefined
        ? sample(source.end_frame) : sourceIn + Math.round(outputLength * (rate ?? 1))));
    const gain = clip.animations.find(a => a.property === "audio.gain" &&
      a.target_object_id === object.object_id && a.target_text_part_id === null);
    let automation: AudioEvent["gain_automation"];
    if (gain?.wiggle || gain?.keyframes.some(k => k.easing.kind === "spring")) {
      // The sample-domain mixer accepts piecewise gain curves. Sample the same
      // physical evaluator at video frame boundaries, then ramp between samples.
      automation = Array.from({length: clip.end_frame - clip.start_frame + 1}, (_, frame) => ({
        sample: localSample(frame), gain: Math.max(0, Number(evaluateAnimation(gain, frame, spec.fps))),
        easing: {kind: "linear"},
      }));
    } else if (gain) {
      automation = [...gain.keyframes].sort((a, b) => a.at - b.at).map(k => ({
        sample: localSample(k.at), gain: Number(k.value),
        easing: k.easing.kind === "cubic_bezier" ? {kind: "cubic_bezier", params: k.easing.params!}
          : {kind: k.easing.kind === "hold" ? "hold" : "linear"},
      }));
    }
    const panAnim = clip.animations.find(a => a.property === "audio.pan" &&
      a.target_object_id === object.object_id && a.target_text_part_id === null);
    let panAutomation: AudioEvent["pan_automation"];
    if (panAnim?.wiggle || panAnim?.keyframes.some(k => k.easing.kind === "spring")) {
      panAutomation = Array.from({length: clip.end_frame - clip.start_frame + 1}, (_, frame) => ({
        sample: localSample(frame), pan: Math.max(-1, Math.min(1, Number(evaluateAnimation(panAnim, frame, spec.fps)))),
        easing: {kind: "linear"},
      }));
    } else if (panAnim) {
      panAutomation = [...panAnim.keyframes].sort((a, b) => a.at - b.at).map(k => ({
        sample: localSample(k.at), pan: Math.max(-1, Math.min(1, Number(k.value))),
        easing: k.easing.kind === "cubic_bezier" ? {kind: "cubic_bezier", params: k.easing.params!}
          : {kind: k.easing.kind === "hold" ? "hold" : "linear"},
      }));
    }
    // Compiled visual transitions extend the incoming/outgoing source windows across the cut.
    const incoming = object.kind === "video" && spec.transitions?.find(t => t.to_clip_id === clip.clip_id);
    const outgoing = object.kind === "video" && spec.transitions?.find(t => t.from_clip_id === clip.clip_id);
    // Declarative J-Cut (audio_lead_seconds) and L-Cut (audio_trail_seconds) on VideoObject.
    const leadSamples = object.kind === "video" && object.audio_lead_seconds
      ? Math.min(start, sourceIn, Math.round(object.audio_lead_seconds * 48000))
      : 0;
    const maxEndSample = sample(spec.duration_frames);
    const trailSamples = object.kind === "video" && object.audio_trail_seconds
      ? Math.min(Math.max(0, maxEndSample - (start + outputLength)), Math.round(object.audio_trail_seconds * 48000))
      : 0;
    const adjStart = start - leadSamples;
    const adjLength = outputLength + leadSamples + trailSamples;
    const adjSourceIn = Math.max(0, sourceIn - Math.round(leadSamples * (rate ?? 1)));
    const adjSourceOut = sourceOut + Math.round(trailSamples * (rate ?? 1));
    // 30ms anti-click crossfade on unmuted video cuts; audio clips carry independent equal-power fades.
    const antiClick = object.kind === "video" ? Math.min(Math.floor(adjLength / 4), 1440) : 0;
    const audioFadeIn = object.kind === "audio" && object.fade_in_seconds && object.fade_in_seconds > 0
      ? Math.min(adjLength, Math.round(object.fade_in_seconds * 48000))
      : 0;
    const audioFadeOut = object.kind === "audio" && object.fade_out_seconds && object.fade_out_seconds > 0
      ? Math.min(adjLength, Math.round(object.fade_out_seconds * 48000))
      : 0;
    const fadeIn = object.kind === "video"
      ? (incoming ? Math.min(adjLength, sample(incoming.end_frame) - sample(incoming.start_frame)) : antiClick)
      : audioFadeIn;
    const fadeOut = object.kind === "video"
      ? (outgoing ? Math.min(adjLength, sample(outgoing.end_frame) - sample(outgoing.start_frame)) : antiClick)
      : audioFadeOut;
    const ducking = object.kind === "audio" && object.duck_mode !== undefined
      ? object.duck_mode === "auto"
      : (role === "music" || role === "ambience");
    const acoustics = clip.audio_override ? undefined : clip.source?.acoustics;
    const pan = object.kind === "audio" && object.pan !== undefined && object.pan !== 0 ? object.pan : undefined;
    const pitchSemitones = object.kind === "audio" && object.pitch_semitones !== undefined && object.pitch_semitones !== 0
      ? object.pitch_semitones : undefined;
    const tone = object.kind === "audio" && object.tone !== undefined && object.tone !== "none" ? object.tone : undefined;
    const rawVacuum = object.kind === "audio" ? object.vacuum_windows : undefined;
    const vacuumWindows = rawVacuum?.length
      ? rawVacuum
        .map(w => {
          const s0 = Math.max(0, Math.min(adjLength, Math.round(w.start_s * 48000) - adjStart));
          const s1 = Math.max(0, Math.min(adjLength, Math.round(w.end_s * 48000) - adjStart));
          return s1 > s0
            ? { start_sample: s0, end_sample: s1, mode: w.mode, ...(w.tail_ms !== undefined && { tail_ms: w.tail_ms }) }
            : null;
        })
        .filter((w): w is NonNullable<typeof w> => w !== null)
        .sort((a, b) => a.start_sample - b.start_sample)
      : undefined;
    sources.set(sha, file);
    events.push({
      bus, source_sha256: sha, start_sample: adjStart, duration_samples: adjLength,
      source_in_sample: adjSourceIn, source_out_sample: adjSourceOut, gain_db: object.gain_db,
      fade_in_samples: fadeIn,
      fade_out_samples: fadeOut,
      ducking,
      ...(isLoop && { loop: true }),
      ...(pan !== undefined && { pan }),
      ...(pitchSemitones !== undefined && { pitch_semitones: pitchSemitones }),
      ...(tone !== undefined && { tone }),
      ...(role === "ambience" && { is_ambience: true }),
      ...(acoustics?.lufs !== undefined && { source_lufs: acoustics.lufs }),
      ...(acoustics?.active_db_35ms !== undefined && { source_active_db: acoustics.active_db_35ms }),
      ...(acoustics?.energy !== undefined && { source_energy: acoustics.energy }),
      ...(automation && { gain_automation: automation }),
      ...(panAutomation && { pan_automation: panAutomation }),
      ...(vacuumWindows && vacuumWindows.length > 0 && { vacuum_windows: vacuumWindows }),
      ...(curve && { source_time_curve: curve }),
      ...(rate !== undefined && { playback_rate: rate }),
      ...((curve || rate !== undefined) && { preserve_pitch: clip.preserve_pitch ?? true }),
    });
  }
  const input: AudioDigestInput = {
    engine_version: "rookie-four-bus-v2", sample_rate: 48000, duration_samples: sample(spec.duration_frames),
    audio_buses: audioBuses, events,
  };
  return { input, sources };
}
