import { evaluateProperty, resolveAudioBus, type VideoSpec } from "@rookie/video-spec";
import type { AudioBusGroup } from "@rookie/html-runtime-contract";
import { ticksFor } from "./media";

function effect(ctx: AudioContext, spec: AudioBusGroup["fx_chain"]["nodes"][number]): AudioNode {
  const p = spec.params ?? {};
  const value = (name:string, fallback:number) => typeof p[name] === "number" ? Number(p[name]) : fallback;
  switch (spec.type) {
    case "volume": { const gain=ctx.createGain(); gain.gain.value=value("volume",1); return gain; }
    case "highpass": case "lowpass": case "equalizer": {
      const filter=ctx.createBiquadFilter(); filter.type=spec.type === "equalizer" ? "peaking" : spec.type;
      filter.frequency.value=value("frequency",spec.type==="highpass"?3000:500);
      filter.Q.value=spec.type==="equalizer" ? Math.max(0.001,filter.frequency.value/value("width",filter.frequency.value)) : Math.SQRT1_2;
      filter.gain.value=value("gain",0); return filter;
    }
    case "acompressor": {
      const compressor=ctx.createDynamicsCompressor();
      compressor.threshold.value=20*Math.log10(value("threshold",0.125)); compressor.ratio.value=value("ratio",2);
      compressor.attack.value=value("attack",20)/1000; compressor.release.value=value("release",250)/1000;
      const input=ctx.createGain(), dry=ctx.createGain(), wet=ctx.createGain(), output=ctx.createGain();
      const mix=value("mix",1); dry.gain.value=1-mix; wet.gain.value=mix*value("makeup",1);
      input.connect(dry).connect(output); input.connect(compressor).connect(wet).connect(output);
      // Return the input and put the output on the chain explicitly.
      compressorOutputs.set(input,output); return input;
    }
    default: throw new Error("Unsupported audio effect: "+spec.type);
  }
}
const compressorOutputs = new WeakMap<AudioNode,AudioNode>();

export function browserAudio(spec: VideoSpec, groups: AudioBusGroup[], offline: boolean) {
  const buses = new Map(groups.map(group => {
    const el = document.createElement("rookie-audio-group");
    el.id = group.bus; el.dataset.fxChain = JSON.stringify(group.fx_chain);
    el.hidden = true; document.body.append(el);
    return [group.bus,el] as const;
  }));
  const members = spec.tracks.flatMap(t => t.clips.flatMap(clip => {
    const obj=clip.object;
    if (obj.kind !== "audio" && (obj.kind !== "video" || obj.muted)) return [];
    const source = clip.audio_override ?? clip.source;
    if (!source) throw new Error("Missing audio source");
    const bus=resolveAudioBus(t.role === "main" || t.role === "title" || t.role === "overlay" || t.role === "caption" ? "voice" : t.role);
    const audio=document.createElement("audio"); audio.dataset.audioGroup=bus; audio.dataset.clipId=clip.clip_id;
    audio.preload="none"; audio.crossOrigin="anonymous"; audio.preservesPitch=clip.preserve_pitch ?? true;
    if (!offline) audio.src=source.url;
    buses.get(bus)!.append(audio);
    return [{clip,audio,bus,gainDb:obj.gain_db}];
  }));
  let context: AudioContext | undefined;
  const gains = new Map<HTMLMediaElement,GainNode>();
  async function start() {
    if (offline || !members.length) return;
    if (!context) {
      context=new AudioContext();
      const busNodes = new Map(groups.map(group => {
        const input=context!.createGain();
        let node:AudioNode=input;
        for (const fx of group.fx_chain.nodes.filter(n => n.enabled !== false)) {
          const inlet=effect(context!,fx);
          node.connect(inlet);
          node=compressorOutputs.get(inlet) ?? inlet;
        }
        node.connect(context!.destination);
        return [group.bus,input] as const;
      }));
      for (const m of members) {
        const gain=context.createGain();
        context.createMediaElementSource(m.audio).connect(gain).connect(busNodes.get(m.bus)!);
        gains.set(m.audio,gain);
      }
    }
    await context.resume();
  }
  return { start, pause(){ for(const m of members) m.audio.pause(); },
    async sync(frame:number, playing:boolean) {
      if (!playing || !context) return;
      const seconds=spec.fps.den/spec.fps.num;
      await Promise.all(members.map(async ({clip,audio,gainDb}) => {
        const leadFrames = clip.object.kind === "video" && clip.object.audio_lead_seconds
          ? Math.round(clip.object.audio_lead_seconds / seconds) : 0;
        const trailFrames = clip.object.kind === "video" && clip.object.audio_trail_seconds
          ? Math.round(clip.object.audio_trail_seconds / seconds) : 0;
        const audioStart = Math.max(0, clip.start_frame - leadFrames);
        const audioEnd = Math.min(spec.duration_frames, clip.end_frame + trailFrames);
        if (frame < audioStart || frame >= audioEnd) { audio.pause(); return; }
        const local = frame - clip.start_frame;
        let at: number;
        let rate: number;
        if (clip.audio_override) {
          at = Math.max(0, (local + (clip.audio_override.start_frame ?? 0)) * seconds);
          rate = 1;
        } else if (frame < clip.start_frame) {
          const baseAt = ticksFor(spec, clip, clip.start_frame) / 90000;
          const baseRate = clip.playback_rate ?? 1;
          at = Math.max(0, baseAt + local * seconds * baseRate);
          rate = baseRate;
        } else if (frame >= clip.end_frame) {
          const lastFrame = Math.max(clip.start_frame, clip.end_frame - 1);
          const endAt = ticksFor(spec, clip, lastFrame) / 90000;
          const baseRate = clip.playback_rate ?? 1;
          at = Math.max(0, endAt + (frame - lastFrame) * seconds * baseRate);
          rate = baseRate;
        } else {
          at = Math.max(0, ticksFor(spec, clip, frame) / 90000);
          rate = (ticksFor(spec, clip, frame + 1) / 90000 - at) / seconds;
        }
        const animLocal = Math.max(0, Math.min(Math.max(0, clip.end_frame - clip.start_frame - 1), local));
        const gain = evaluateProperty(clip.animations, clip.object.object_id, "audio.gain", animLocal, spec.fps) as number | undefined;
        let fadeMult = 1;
        if (leadFrames > 0 || trailFrames > 0) {
          const antiClickFrames = Math.min(Math.floor((audioEnd - audioStart) / 4), Math.max(1, Math.round(0.03 / seconds)));
          if (antiClickFrames > 0) {
            const fromStart = frame - audioStart;
            const toEnd = audioEnd - 1 - frame;
            if (fromStart < antiClickFrames) fadeMult = Math.min(fadeMult, (fromStart + 1) / (antiClickFrames + 1));
            if (toEnd < antiClickFrames) fadeMult = Math.min(fadeMult, (toEnd + 1) / (antiClickFrames + 1));
          }
        }
        gains.get(audio)!.gain.value = Math.pow(10, gainDb / 20) * Math.max(0, gain ?? 1) * fadeMult;
        if (audio.paused || Math.abs(audio.currentTime - at) > 2 * seconds) audio.currentTime = at;
        if (rate <= 0) { audio.pause(); return; }
        audio.playbackRate = Math.max(0.0625, Math.min(16, rate));
        if (audio.paused) await audio.play();
      }));
    }};
}
