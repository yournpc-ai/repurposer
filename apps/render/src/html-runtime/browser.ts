/// <reference lib="dom.iterable" />
import {
  hostToIframeMessageSchema, type AudioBusGroup, type FrameOverrides, type HitResult, type IframeToHostMessage,
  type RookieRuntime, type RuntimeManifest,
} from "@rookie/html-runtime-contract";
import type { VideoSpec } from "@rookie/video-spec";
import { type Paint } from "./programs/pen";
import { gradeLayer } from "./grade";
import { browserAudio } from "./browser-audio";
import { createLayer, px, sceneMotion } from "./visuals";
import { subtitleLayer } from "./subtitle-layer";
import { has3DStage } from "./scene-motion";
import { sameOverrides, visibleLayers } from "./frame-state";

type Scene = RuntimeManifest["scenes"][number];
declare global {
  interface Window {
    __ROOKIE_EXPORT__?: boolean;
    __ROOKIE_FRAME_INDEX__?: Record<string,FrameOverrides>;
    __ROOKIE_RENDER__: Partial<Record<string,Paint>>;
  }
}
const { spec, scenes, audioBuses, version, parentOrigin } = JSON.parse(document.getElementById("config")!.textContent!) as {
  spec: VideoSpec; scenes: Scene[]; audioBuses:AudioBusGroup[]; version: RuntimeManifest["provenance"]; parentOrigin?:string;
};
const offline = window.__ROOKIE_EXPORT__ === true;
const clipEntries=spec.tracks
  .filter(t=>t.kind==="visual")
  .sort((a,b)=>a.order-b.order)
  .flatMap(t=>t.clips.filter(c=>c.object.kind!=="audio").map(clip=>({clip,role:t.role})));
const clips=clipEntries.map(e=>e.clip);
const clipRole=new Map(clipEntries.map(e=>[e.clip.clip_id,e.role]));
const is3DStage = has3DStage(spec, clips);
const stagePerspective = spec.camera?.perspective ?? 1200;
const hasGlobalPipeline = Boolean(spec.color_grade || spec.post_process);
const root = document.querySelector("main")!;
const worldStage = document.createElement("section");
worldStage.dataset.rookieStage = "world";
const worldContent = document.createElement("div");
worldContent.dataset.rookieStageContent = "world";
const hudStage = document.createElement("section");
hudStage.dataset.rookieStage = "hud";
const canvasBg = spec.style?.canvas_bg ?? spec.background;
Object.assign(root.style,{width:px(spec.width),height:px(spec.height),background:canvasBg});
Object.assign(worldStage.style,{position:"absolute",inset:"0",width:px(spec.width),height:px(spec.height),overflow:"hidden",isolation:"isolate"});
// Keep overflow visible on worldContent so scaled bleed margins survive camera pan/wiggle; worldStage clips the viewport.
Object.assign(worldContent.style,{
  transformOrigin:"center center",
  position:"absolute",
  inset:"0",
  width:px(spec.width),
  height:px(spec.height),
  overflow:"visible",
  background:is3DStage?"transparent":canvasBg,
  ...(is3DStage?{transformStyle:"preserve-3d"}:{}),
});
Object.assign(hudStage.style,{position:"absolute",inset:"0",width:px(spec.width),height:px(spec.height),overflow:"hidden",pointerEvents:"none"});
let backdropEl: HTMLDivElement | undefined;
const backdropStyle = spec.style?.backdrop_style ?? "clean";
if (backdropStyle !== "clean") {
  const backdrop = document.createElement("div");
  backdrop.dataset.rookieBackdrop = backdropStyle;
  backdropEl = backdrop;
  const dark = spec.style?.theme === "dark";
  const accent = spec.style?.accent ?? (dark ? "#38BDF8" : "#2E5CFF");
  const line = dark ? "rgba(255,255,255,0.065)" : "rgba(15,23,42,0.055)";
  const accentSoft = accent + (dark ? "24" : "18");
  const accentFaint = accent + (dark ? "14" : "0E");
  Object.assign(backdrop.style, { position: "absolute", inset: "0", pointerEvents: "none", zIndex: "0" });
  if (backdropStyle === "architectural_grid") {
    Object.assign(backdrop.style, {
      backgroundImage: `linear-gradient(to right, ${line} 1px, transparent 1px), linear-gradient(to bottom, ${line} 1px, transparent 1px)`,
      backgroundSize: "64px 64px",
      maskImage: "radial-gradient(ellipse 92% 92% at 50% 50%, #000 55%, rgba(0,0,0,0.35) 100%)",
      webkitMaskImage: "radial-gradient(ellipse 92% 92% at 50% 50%, #000 55%, rgba(0,0,0,0.35) 100%)",
    });
  } else if (backdropStyle === "ambient_mesh") {
    backdrop.style.backgroundImage =
      `radial-gradient(ellipse 68% 58% at 16% 18%, ${accentSoft}, transparent 72%), ` +
      `radial-gradient(ellipse 62% 54% at 86% 84%, ${accentFaint}, transparent 74%)`;
  } else if (backdropStyle === "editorial_paper") {
    const grainLine = dark ? "rgba(255,255,255,0.032)" : "rgba(44,36,28,0.035)";
    Object.assign(backdrop.style, {
      backgroundImage:
        `repeating-linear-gradient(0deg, ${grainLine} 0px, ${grainLine} 1px, transparent 1px, transparent 28px), ` +
        `radial-gradient(ellipse 100% 90% at 50% 0%, ${accentFaint}, transparent 68%)`,
    });
  } else if (backdropStyle === "kinetic_diagonal") {
    const stripe = dark ? "rgba(255,255,255,0.045)" : "rgba(15,23,42,0.04)";
    Object.assign(backdrop.style, {
      backgroundImage:
        `repeating-linear-gradient(-45deg, ${stripe} 0px, ${stripe} 1px, transparent 1px, transparent 24px), ` +
        `radial-gradient(ellipse 65% 55% at 88% 16%, ${accentSoft}, transparent 70%)`,
    });
  } else if (backdropStyle === "studio_spotlight") {
    backdrop.style.backgroundImage =
      `radial-gradient(ellipse 72% 62% at 50% 34%, ${accentSoft}, transparent 72%)`;
  } else if (backdropStyle === "warm_obsidian") {
    backdrop.style.backgroundImage =
      `radial-gradient(ellipse 65% 55% at 24% 20%, rgba(217,155,102,0.14), transparent 72%), ` +
      `radial-gradient(ellipse 70% 60% at 82% 86%, ${accentFaint}, transparent 76%)`;
  } else if (backdropStyle === "editorial_studio") {
    backdrop.style.backgroundImage =
      `linear-gradient(180deg, ${accentFaint} 0%, transparent 45%, ${line} 100%)`;
  }
  if (!is3DStage) worldContent.append(backdrop);
}
let gradeTarget: HTMLElement = worldContent;
if (is3DStage) {
  if (hasGlobalPipeline) {
    // Keep filter off worldContent so CSS preserve-3d is never flattened; project through worldPlane first.
    const worldPlane = document.createElement("div");
    worldPlane.dataset.rookieStagePlane = "3d";
    Object.assign(worldPlane.style, {
      position: "absolute",
      inset: "0",
      width: px(spec.width),
      height: px(spec.height),
      overflow: "visible",
      perspective: px(stagePerspective),
      perspectiveOrigin: "center center",
      background: canvasBg,
    });
    if (backdropEl) worldPlane.append(backdropEl);
    worldPlane.append(worldContent);
    worldStage.append(worldPlane);
    gradeTarget = worldPlane;
  } else {
    worldStage.style.perspective = px(stagePerspective);
    worldStage.style.perspectiveOrigin = "center center";
    worldStage.style.background = canvasBg;
    if (backdropEl) worldStage.append(backdropEl);
    worldStage.append(worldContent);
  }
} else {
  worldStage.append(worldContent);
}
root.append(worldStage, hudStage);
const globalGrade = hasGlobalPipeline
  ? gradeLayer(gradeTarget, spec.color_grade, {
      post: spec.post_process,
      overlayParent: worldStage,
      size: { width: spec.width, height: spec.height },
      clipToStage: true,
    })
  : undefined;
const exemptCaptions = (spec.post_process?.caption_scope ?? spec.color_grade?.caption_scope ?? "exempt_captions") !== "include_all";
let announceReady: (() => void) | undefined;
function fitViewport(): DOMRect | null {
  const { clientWidth: width, clientHeight: height } = document.documentElement;
  if (!width || !height) return null;
  const ratio = Math.min(width / spec.width, height / spec.height);
  root.style.transform = ratio === 1 ? "" : "scale(" + ratio + ")";
  root.style.left = px((width - ratio * spec.width) / 2);
  root.style.top = px((height - ratio * spec.height) / 2);
  const bounds = root.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return null;
  if (announceReady) {
    announceReady();
    announceReady = undefined;
  }
  return bounds;
}
// The embedding page may lay out a sandboxed iframe after its script has loaded.
fitViewport();
new ResizeObserver(fitViewport).observe(document.documentElement);
function waitForLayout() {
  if (fitViewport()) return;
  return new Promise<void>((resolve, reject) => {
    const observer = new ResizeObserver(() => {
      if (!fitViewport()) return;
      clearTimeout(timeout);
      observer.disconnect();
      resolve();
    });
    const timeout = setTimeout(() => {
      observer.disconnect();
      reject(new Error("Runtime viewport has no measurable layout"));
    }, 3000);
    observer.observe(document.documentElement);
  });
}
const VARIABLE_FONT_FAMILIES = new Set([
  "Inter", "Montserrat", "Oswald", "Playfair Display", "JetBrains Mono", "Noto Serif SC", "Caveat",
]);
const fonts = Promise.all(spec.fonts.map(async f => {
  const weight = VARIABLE_FONT_FAMILIES.has(f.family) ? "100 900" : String(f.weight);
  const face = new FontFace(f.family,"url("+JSON.stringify(f.url)+")",{weight,...(f.unicode_range && {unicodeRange:f.unicode_range})});
  document.fonts.add(await face.load());
}));
const sound=browserAudio(spec,audioBuses,offline);
const isHudClip=(clip:typeof clips[number])=>{
  const obj=clip.object;
  if (obj.kind==="audio" || obj.kind==="adjustment") return false;
  if ("post_process_bypass" in obj && obj.post_process_bypass) return true;
  return Boolean((spec.camera || (hasGlobalPipeline && exemptCaptions)) && clipRole.get(clip.clip_id)==="caption");
};
const motion = sceneMotion(spec, clips, isHudClip);
const subtitles = subtitleLayer(spec, (spec.camera || (hasGlobalPipeline && exemptCaptions)) ? hudStage : worldContent);
const layers=new Map<string,ReturnType<typeof createLayer>>();
let mounted: Scene | undefined;
function mount(scene:Scene) {
  if (mounted?.scene_id===scene.scene_id) return;
  for (const layer of layers.values()) layer.dispose();
  layers.clear();
  worldStage.dataset.sceneId=scene.scene_id;
  hudStage.dataset.sceneId=scene.scene_id;
  mounted=scene;
}
let current = 0, playing=false, generation=0;
let queued: Promise<unknown> = Promise.resolve();
function queue<T>(action:()=>Promise<T>) {
  const result=queued.then(action);
  // Keep independent future requests runnable, while returning this failure to its caller.
  queued=result.then(()=>undefined,()=>undefined);
  return result;
}
async function paint(frame:number, supplied?:FrameOverrides) {
  if (!Number.isSafeInteger(frame) || frame<0 || frame>=spec.duration_frames) throw new RangeError("invalid_frame");
  const allowed = offline ? window.__ROOKIE_FRAME_INDEX__?.[frame] ?? [] : [];
  if (supplied !== undefined && (!Array.isArray(supplied) || !sameOverrides(supplied,allowed)))
    throw new RangeError("invalid_override");
  const overrides = new Map((supplied ?? allowed).map(x=>[x.clip_id,x.asset_path]));
  await fonts;
  const scene=scenes.find(s=>s.start_frame<=frame && frame<s.end_frame)!;
  mount(scene);
  worldContent.style.transform = motion.at(frame).cameraCss;
  const {visible,matteSources}=visibleLayers(clips,frame);
  const directVisible=visible.filter(c=>!matteSources.has(c.clip_id));
  const ids=new Set(directVisible.map(c=>c.clip_id));
  for(const [id,layer] of layers) if(!ids.has(id)){ layer.dispose(); layers.delete(id); }
  const work: Promise<void>[]=[];
  for(const clip of directVisible) {
    let layer=layers.get(clip.clip_id);
    if(!layer) {
      const hud=isHudClip(clip);
      layer=createLayer(clip,spec,hud?hudStage:worldContent,offline,motion); layers.set(clip.clip_id,layer);
      layer.root.style.zIndex=String(2*(clips.indexOf(clip)+1));
      if (hud) layer.root.style.pointerEvents="auto";
    }
    let slotOverrides: Record<string, string> | undefined;
    if (offline && clip.object.kind === "program" && clip.object.video_slots?.length) {
      slotOverrides = {};
      for (const slot of clip.object.video_slots) {
        const plate = overrides.get(`${clip.clip_id}::slot::${slot.name}`);
        if (plate) slotOverrides[slot.name] = plate;
      }
    }
    work.push(layer.draw(frame,overrides.get(clip.clip_id),slotOverrides));
  }
  globalGrade?.draw(frame);
  subtitles?.draw(frame);
  await Promise.all(work);
  await document.fonts.ready;
  root.getBoundingClientRect();
  current=frame;
}
function hits(view = fitViewport()): HitResult[] {
  if (!view) return [];
  const hudEls=Array.from(hudStage.querySelectorAll<HTMLElement>("[data-object-id]")).sort((a,b)=>Number(b.style.zIndex)-Number(a.style.zIndex));
  const worldEls=Array.from(worldContent.querySelectorAll<HTMLElement>("[data-object-id]")).sort((a,b)=>Number(b.style.zIndex)-Number(a.style.zIndex));
  const els=[...hudEls,...worldEls];
  return els.flatMap(el=>{
    if(el.style.opacity==="0") return [];
    // DOM bounds include the camera, parent chain and fitted viewport exactly once.
    const r=el.getBoundingClientRect(), left=Math.max(view.left,r.left),top=Math.max(view.top,r.top),
      width=Math.min(view.right,r.right)-left,height=Math.min(view.bottom,r.bottom)-top;
    return width>0 && height>0 ? [{scene_id:mounted!.scene_id,clip_id:el.dataset.clipId!,object_id:el.dataset.objectId!,
      object_kind:el.dataset.objectKind!,bbox:{x:(left-view.left)/view.width,y:(top-view.top)/view.height,
        width:width/view.width,height:height/view.height}}] : [];
  });
}
function pause(){ playing=false; generation++; sound.pause(); }
async function start() {
  if(playing) return;
  const token=++generation;
  playing=true;
  try {
    await sound.start();
    if(token!==generation) return;
    const began=performance.now(), first=current;
    const tick=async() => {
      if(token!==generation) return;
      try {
        const target=first+Math.floor((performance.now()-began)*spec.fps.num/(1000*spec.fps.den));
        if(target>=spec.duration_frames) { await queue(()=>paint(spec.duration_frames-1)); pause(); return; }
        await queue(async()=>{ if(token!==generation) return; await paint(target); await sound.sync(target,playing); });
        if(token===generation) requestAnimationFrame(()=>void tick());
      } catch(error) { pause(); reportError(error); }
    };
    await sound.sync(first,playing);
    requestAnimationFrame(()=>void tick());
  } catch(error){ pause(); throw error; }
}
const firstFrame = queue(() => paint(0));
const runtime: RookieRuntime = window.__ROOKIE_RUNTIME__={
  get ready() { return offline ? firstFrame : firstFrame.then(waitForLayout); },
  seek(frame,overrides){ pause(); return queue(()=>paint(frame,overrides)); },
  play(){ void start().catch(reportError); }, pause,
  hitTest({x,y}) {
    const view=fitViewport();
    if (!view) return null;
    const pointed=document.elementsFromPoint(view.x+x*view.width,view.y+y*view.height)
      .map(e=>e.closest<HTMLElement>("[data-object-id]")).filter(Boolean);
    const visible=hits(view);
    for (const e of pointed) {
      if (e?.dataset.objectKind === "program") {
        const surface = e.querySelector("canvas[data-program-surface]");
        if (surface instanceof HTMLCanvasElement) {
          const clip = clips.find(c => c.clip_id === e.dataset.clipId)!;
          if (clip.object.kind !== "program") continue;
          // Invert the projected z=0 plane, including perspective. A transformed
          // bounding rectangle alone cannot locate a transparent canvas pixel.
          const m = motion.at(current).screen(clip);
          const u = x * spec.width, v = y * spec.height;
          const a = m.m11 - u*m.m14, b = m.m21 - u*m.m24, c = u*m.m44 - m.m41;
          const d = m.m12 - v*m.m14, f = m.m22 - v*m.m24, g = v*m.m44 - m.m42;
          const det = a*f - b*d;
          if (!det) continue;
          const column = Math.floor((c*f - b*g) / det * surface.width / clip.object.layout.width);
          const row = Math.floor((a*g - c*d) / det * surface.height / clip.object.layout.height);
          try {
            const context = surface.getContext("2d");
            if (context && !context.getImageData(column,row,1,1).data[3]) continue;
          } catch (error) {
            if (error instanceof DOMException && error.name === "SecurityError") continue;
            throw error;
          }
        }
      }
      const hit=visible.find(h=>h.clip_id===e!.dataset.clipId);
      if(hit) return hit;
    }
    return null;
  },
  hitTestBox(b){ return hits().filter(({bbox:a}) => a.x<b.x+b.width && b.x<a.x+a.width && a.y<b.y+b.height && b.y<a.y+a.height); },
};
if (parent!==window && document.referrer) {
  const origin=new URL(document.referrer).origin;
  if(parentOrigin && parentOrigin!==origin) throw new Error("Unexpected runtime host origin");
  const envelope={channel:"rookie-runtime-v1" as const,version_id:version.version_id,content_digest:version.content_digest};
  type Response = IframeToHostMessage extends infer T ? T extends {} ? Omit<T,keyof typeof envelope> : never : never;
  const send=(body:Response) => parent.postMessage({...envelope,...body},origin);
  firstFrame.then(() => {
    announceReady = () => send({type:"ready"});
    fitViewport();
  }, reportError);
  let messages = Promise.resolve();
  addEventListener("message",e=>{
    if(e.source!==parent || e.origin!==origin) return;
    const valid=hostToIframeMessageSchema.safeParse(e.data);
    if(!valid.success) return;
    const m=valid.data;
    if(m.version_id!==version.version_id || m.content_digest!==version.content_digest) return;
    messages=messages.then(async()=>{
      const request_id=m.request_id;
      try {
        if (m.type !== "pause") {
          await firstFrame;
          if (!fitViewport()) return send({type:"error",request_id,code:"runtime_error"});
        }
        switch(m.type) {
          case "seek": await runtime.seek(m.frame,m.frame_overrides); return send({type:"seeked",request_id,frame:m.frame});
          case "play": await start(); return send({type:"playing",request_id});
          case "pause": pause(); return send({type:"paused",request_id});
          case "hit_test": return send({type:"hit_result",request_id,hit:runtime.hitTest(m.point)});
          case "hit_test_box": return send({type:"box_result",request_id,hits:runtime.hitTestBox(m.box)});
        }
      } catch(error) {
        const code=error instanceof RangeError && (error.message==="invalid_frame" || error.message==="invalid_override") ? error.message : "runtime_error";
        send({type:"error",request_id,code});
      }
    });
  });
}
