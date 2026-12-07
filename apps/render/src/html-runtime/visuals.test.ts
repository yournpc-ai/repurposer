import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { bundleHandler } from "./bundle-server";
import { launchChrome, createPage } from "./cdp";
import { defaultAudioBuses } from "../video/audio-plan";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { videoSpecSchema } from "@rookie/video-spec";
import type { AudioBusGroup } from "@rookie/html-runtime-contract";
import { mediaBinaries } from "../ffmpeg";
import { compileRuntimeBundle, describeRuntimeScenes } from "./compiler";
import { createCdpRenderer } from "./cdp-renderer";

const hash = "0".repeat(64);
const spec = videoSpecSchema.parse({
  family:"video", format:1, width:64, height:64, duration_frames:3, background:"#000000", fonts:[],
  sample_rate:48000, fps:{num:30,den:1},
  provenance:{composition_id:"4d32b964-15c4-4698-9cd8-b44105cc4651",composition_version_id:"dfa47897-c356-47e9-a6fb-b0511c29e42a",content_digest:hash},
  tracks:[{track_id:"main",order:0,role:"main",kind:"visual",clips:[{
    clip_id:"shape",scene_id:"s",start_frame:0,end_frame:3,source:null,animations:[],
    object:{kind:"shape",object_id:"red",shape:"rect",stroke:null,stroke_width:0,corner_radius:0,path:null,fill:"#ff0000",
      layout:{x:0,y:0,width:64,height:64},transform:{x:0,y:0,scale:1,rotation:0,origin:"center"},opacity:1},
    primitives:{mask:{kind:"iris_circle",center:[0.5,0.5]}},
  }]}],
});
test("iris primitive masks actual pixels without a legacy object.mask", async t => {
  const dir=await mkdtemp(path.join(os.tmpdir(),"rookie-mask-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const buses:AudioBusGroup[]=(["voice","music","sfx","foley"] as const).map(bus=>({bus,fx_chain:{version:1,nodes:[]}}));
  const scenes=describeRuntimeScenes(spec).map(s=>({scene_id:s.scene_id,start_frame:s.start_frame,end_frame:s.end_frame,
    heavy_3d:s.heavy_3d,scene_digest:hash}));
  const manifest=await compileRuntimeBundle(spec,dir,{mode:"export_offline",audioBuses:buses,scenes,
    resolveAsset(){throw new Error("Unexpected source");},runtime:{contract_version:1,runtime_digest:hash,compiler_digest:hash,renderer_digest:hash}});
  const entry = await readFile(path.join(dir,manifest.entry), "utf8");
  assert.doesNotMatch(entry, /WebGLRenderer|THREE\.WebGL|threejs\.org/);
  console.log("shape-only entry:",Buffer.byteLength(entry),"bytes");
  const render=await createCdpRenderer(dir,manifest,spec);
  try {
    await render.capture([0,1,2],(f,bytes)=>writeFile(path.join(dir,f+".png"),bytes));
  } finally {await render.close();}
  const ffmpeg=(await mediaBinaries()).ffmpeg;
  const frames=await Promise.all([0,1,2].map(async f=>(await promisify(execFile)(ffmpeg,
    ["-v","error","-i",path.join(dir,f+".png"),"-pix_fmt","rgb24","-f","rawvideo","-"],{encoding:"buffer"})).stdout));
  const pixel=(f:number,x:number,y:number)=>[...frames[f].subarray((y*64+x)*3,(y*64+x)*3+3)];
  assert.deepEqual(pixel(0,32,32),[0,0,0]);
  assert.deepEqual(pixel(1,32,32),[255,0,0]);
  assert.deepEqual(pixel(1,4,4),[0,0,0]);
  assert.deepEqual(pixel(2,4,4),[255,0,0]);
});

test("same backend selects independently reviewed program bytes and rejects a mismatched version",()=>{
  const declared=(module:string,sha256?:string)=>({...spec,scene_programs:[{module,sha256,scene_id:"s",params:{}}]});
  const first=describeRuntimeScenes(declared("canvas2d"))[0].program!;
  const second=describeRuntimeScenes(declared("grid"))[0].program!;
  assert.equal(first.kind,second.kind);
  assert.notEqual(first.asset_path,second.asset_path);
  assert.deepEqual(describeRuntimeScenes(declared("grid",second.sha256))[0].program,second);
  assert.throws(()=>describeRuntimeScenes(declared("grid",first.sha256)),/Unreviewed/);
  assert.throws(()=>describeRuntimeScenes(declared("host-script")),/Unreviewed/);
});

test("title-only scenes define independent render windows and accept a drawing", () => {
  const track = spec.tracks[0];
  const first = track.clips[0];
  const titles = videoSpecSchema.parse({
    ...spec, duration_frames: 6,
    tracks: [{ ...track, role: "title", clips: [first, {
      ...first, clip_id: "second-title", scene_id: "closing", start_frame: 3, end_frame: 6,
      object: { ...first.object, object_id: "second" },
    }] }],
    scene_programs: [{ module: "grid", scene_id: first.scene_id, params: {} }],
  });
  const scenes = describeRuntimeScenes(titles);
  assert.deepEqual(scenes.map(s => [s.scene_id, s.start_frame, s.end_frame]), [["s", 0, 3], ["closing", 3, 6]]);
  assert.ok(scenes[0].program);
  assert.equal(scenes[1].program, undefined);
});

test("rich title, curved type and rough sticker render identical RGB on live and shuffled offline seeks", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rookie-rich-"));
  const font = fileURLToPath(new URL("../../../api/assets/fonts/Inter-Variable.ttf", import.meta.url));
  const digest = createHash("sha256").update(await readFile(font)).digest("hex");
  const transform = {x: 0, y: 0, scale: 1, rotation: 0, origin: "center"};
  const title = {
    kind: "text", text: "One TWO", parts: [], segmentation_version: "scalar-grapheme-v1",
    layout_version: "explicit-line-inline-v1", transform, opacity: 1,
    style: {font_size: 26, color: "#ffffff", background: "#352144", background_mode: "brush",
      weight: 700, align: "left", line_height: 1.3, font: {font_id: "inter", digest}},
    spans: [{text: "One ", color: "#00ff00", background: "#4b3100"}, {text: "TWO", font_size_scale: 1.2, weight: 900}],
    strokes: [{color: "#ff2200", width: 4}, {color: "#ffffff", width: 2}],
    shadows: [{color: "#0077ff", offset: [4, 3], blur: 0}, {color: "#ffff00", offset: [0, 0], blur: 4}],
    fill_gradient: {angle: 90, colors: ["#00ffff", "#ff00ff"]},
    motion: {unit: "word", effect: "spring", duration_frames: 4, stagger_frames: 2},
  };
  const objects = [
    {...title, object_id: "flat", layout: {x: 8, y: 8, width: 240, height: 55}},
    {...title, object_id: "curved", layout: {x: 8, y: 67, width: 240, height: 88},
      text_path: "M5 57 Q100 -15 222 58", motion: {...title.motion, unit: "character", effect: "scale", stagger_frames: 1}},
    {kind: "shape", object_id: "sticker", shape: "svg_icon", svg_icon: {collection: "lucide", name: "heart"},
      rough: {seed: 17, roughness: .7, bowing: 1, stroke_sketch: true}, layout: {x: 220, y: 10, width: 64, height: 64},
      fill: "#ff6699", stroke: "#332277", stroke_width: 2, corner_radius: 0, path: null, opacity: 1, transform},
  ];
  objects.push({...title, object_id:"pill", text:"Hi", spans:[{text:"Hi",color:"#ffffff",background:"#000000"}],
    layout:{x:8,y:120,width:200,height:40}, style:{...title.style,align:"center",background_mode:"pill"}})
  const scene = videoSpecSchema.parse({...spec, width: 300, height: 160, duration_frames: 12,
    fonts: [{font_id: "inter", family: "Inter", font_set_digest: digest, digest, url: "type.ttf", weight: 700, format: "truetype"}],
    tracks: objects.map((object, index) => ({track_id: "track" + index, order: index, role: index ? "overlay" : "main", kind: "visual",
      clips: [{clip_id: object.object_id, scene_id: "s", start_frame: 0, end_frame: 12, source: null, object,
        animations: index === 2 ? [{animation_id: "slide", target_object_id: object.object_id, target_text_part_id: null,
          property: "transform.position", keyframes: [{at: 0, value: [0, 0], easing: {kind: "linear"}},
            {at: 11, value: [-12, 0], easing: {kind: "linear"}}]}] : []}]}))});
  const chrome = await launchChrome(path.join(dir, "profile"));
  t.after(async () => { await chrome.close(); await rm(dir, {recursive: true, force: true}); });
  const samples = new Map<number, Buffer>();
  for (const mode of ["preview_live", "export_offline"] as const) {
    const out = path.join(dir, mode);
    const manifest = await compileRuntimeBundle(scene, out, {mode, scenes: [{scene_id: "s", scene_digest: hash,
      start_frame: 0, end_frame: 12, heavy_3d: false}], audioBuses: defaultAudioBuses,
      resolveAsset: () => font, runtime: {contract_version: 1, runtime_digest: hash, compiler_digest: hash, renderer_digest: hash}});
    const server = createServer(await bundleHandler(out, manifest)).listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/index.html`;
      const page = await createPage(chrome.endpoint, url, 300, 160, `window.__ROOKIE_EXPORT__=${mode === "export_offline"}`);
      try {
        for (const frame of mode === "preview_live" ? [0, 2, 6, 11] : [11, 2, 0, 6, 11]) {
          await page.evaluate(`window.__ROOKIE_RUNTIME__.seek(${frame})`);
          const file = path.join(out, frame + ".png");
          await writeFile(file, await page.screenshot());
          const {stdout: rgb} = await promisify(execFile)((await mediaBinaries()).ffmpeg,
            ["-v", "error", "-i", file, "-pix_fmt", "rgb24", "-f", "rawvideo", "-"], {encoding: "buffer"});
          if (mode === "preview_live") samples.set(frame, rgb);
          else assert.ok(rgb.equals(samples.get(frame)!), "all RGB pixels match at frame " + frame);
        }
        const snug = await page.evaluate<boolean>(`(() => {
          const outer = document.querySelector('[data-object-id="pill"] [style*="justify-content"]');
          const inner = outer.firstElementChild;
          const a = outer.getBoundingClientRect(), b = inner.getBoundingClientRect();
          return b.width > 0 && b.width < a.width && Math.abs((a.left+a.right)-(b.left+b.right)) < 2 &&
            Math.abs((a.top+a.bottom)-(b.top+b.bottom)) < 2 && inner.style.borderRadius === "999px";
        })()`);
        assert.ok(snug, "the centered pill fits its text");
        const hit = (x: number, y: number) => page.evaluate(`window.__ROOKIE_RUNTIME__.hitTest({x:${x/300},y:${y/160}})?.object_id`);
        assert.equal(await hit(45, 30), "flat");
        assert.equal(await hit(80, 108), "curved");
        assert.equal(await hit(240, 41), "sticker");
        const hitBox = () => page.evaluate<{x: number}>("window.__ROOKIE_RUNTIME__.hitTest({x:.8,y:.25}).bbox");
        assert.equal((await hitBox()).x, 208/300);
        assert.equal(await hit(221, 11), "flat", "empty corner of the sticker passes through");
        assert.equal(await hit(298, 155), undefined);
      } finally { await page.close(); }
    } finally {
      const closed = new Promise<void>(resolve => server.close(() => resolve()));
      server.closeAllConnections();
      await closed;
    }
  }
  assert.equal(new Set([...samples.values()].map(rgb => createHash("sha256").update(rgb).digest("hex"))).size, 4);
  const final = samples.get(11)!;
  for (const [top, bottom] of [[8, 63], [67, 155]]) {
    const colors = new Set<number>();
    for (let y = top; y < bottom; y++) for (let x = 8; x < 210; x++) colors.add(final.readUIntBE(3*(300*y+x), 3));
    assert.ok([...colors].some(c => (c & 255) === 255 && ((c >> 8) & 255) > 25 && (c >> 16) > 25 &&
      Math.abs((c >> 16) + ((c >> 8) & 255) - 255) <= 2), "gradient contains blended cyan/magenta ink");
    for (const color of [0x00ff00, 0xff2200, 0xffffff, 0x4b3100]) {
      assert.ok(colors.has(color), `missing ${color.toString(16)} in title at y=${top}`);
    }
  }
});

test("scene-free tracks span the complete synthetic timeline", () => {
  const tracks = spec.tracks.map(t => ({...t, clips:t.clips.map(c => ({...c, scene_id:null}))}));
  assert.deepEqual(describeRuntimeScenes({...spec, tracks}).map(s => [s.scene_id,s.start_frame,s.end_frame]),
                   [["timeline",0,spec.duration_frames]]);
});

test("four authored surfaces match across opaque-origin preview and shuffled offline frames", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rookie-authored-"));
  const chrome = await launchChrome(path.join(dir, "profile"));
  t.after(async () => { await chrome.close(); await rm(dir, {recursive:true, force:true}); });
  const png = path.join(dir, "logo.png");
  await promisify(execFile)((await mediaBinaries()).ffmpeg,
    ["-v","error","-f","lavfi","-i","color=c=lime:s=8x8","-frames:v","1",png]);
  const sha = (bytes:string | Buffer) => createHash("sha256").update(bytes).digest("hex");
  const asset = "cb901256-c551-4098-b03b-0ec6dfcf7c2f";
  const sources = {
    html: `export function render({root,frame,assets}) {
      const logo = document.createElement("img"); logo.src = Object.values(assets)[0];
      logo.style.marginLeft = frame+"px"; root.append(logo);
    }`,
    svg: `import {line} from "d3-shape";
      export function render({root,frame,libs}) {
        const path = line()([[0,8],[30,frame],[55,26]]);
        root.append(libs.rough.svg(root).path(path,{seed:11,stroke:"#fed321"}));
      }`,
    canvas2d: `export async function render({root,frame,assets,libs}) {
      const image = new Image(); image.crossOrigin = "anonymous";
      image.src = Object.values(assets)[0]; await image.decode();
      root.drawImage(image,frame,5);
      for (let i=0; i<3; i++) libs.rough.canvas(root.canvas).circle(20+i*8,32,8,{seed:i+1,fill:"green"});
    }`,
    webgl: `export function render({root,frame,libs:{THREE}}) {
      const renderer = new THREE.WebGLRenderer({canvas:root,alpha:true,preserveDrawingBuffer:true});
      renderer.setClearColor(new THREE.Color(frame/12,.2,.7),1); renderer.clear();
      renderer.dispose();
    }`,
  };
  const scene = videoSpecSchema.parse({...spec, duration_frames:12,
    scene_cuts:Object.keys(sources).map((scene_id,i)=>({scene_id,start_frame:3*i})),
    program_assets:{[asset]:{url:"logo.png",digest:sha(await readFile(png))}},
    scene_programs:Object.entries(sources).map(([kind,source])=>({scene_id:kind,module:"authored-"+kind,
      sha256:sha(source),params:{source,asset_ids:[asset]}})),
  });
  const scenes = describeRuntimeScenes(scene).map(({seed, ...s})=>({...s,scene_digest:hash}));
  // Reassigning template images affects the scene even when the same set of bytes is used.
  const { sceneKey } = await import("../video/scene-cache");
  const second = "cf83ab13-e270-4a0e-ba71-14bc546a8821";
  const inputs = {...scene, program_assets:{...scene.program_assets, [second]:{url:"second.png",digest:hash}}};
  const drawing = describeRuntimeScenes(scene)[0];
  drawing.program!.params.asset_ids = [asset, second];
  const engine = {contract_version:1 as const, runtime_digest:hash, compiler_digest:hash, renderer_digest:hash};
  const firstKey = await sceneKey(inputs, drawing, engine);
  assert.notEqual(await sceneKey({...inputs, program_assets:{
    [asset]:inputs.program_assets[second], [second]:scene.program_assets![asset],
  }}, drawing, engine), firstKey);
  const samples = new Map<number, Buffer>();
  for (const mode of ["preview_live","export_offline"] as const) {
    const output = path.join(dir,mode);
    const manifest = await compileRuntimeBundle(scene,output,{mode,scenes,audioBuses:defaultAudioBuses,
      resolveAsset:()=>png, runtime:{contract_version:1,runtime_digest:hash,compiler_digest:hash,renderer_digest:hash}});
    const handle = await bundleHandler(output,manifest);
    const server = createServer((req,res) => {
      if (req.url !== "/host") return handle(req,res);
      res.writeHead(200,{"Content-Type":"text/html"}).end(`<!doctype html><style>*{margin:0;border:0}iframe{display:block}</style>
        <script>
        let ready, reply;
        const envelope={channel:"rookie-runtime-v1",version_id:"${manifest.provenance.version_id}",content_digest:"${hash}"};
        window.__ROOKIE_RUNTIME__={ready:new Promise(r=>ready=r),seek(frame){
          return new Promise((resolve,reject)=>{
            reply=m=>m.type==="seeked"?resolve():reject(Error(m.code));
            document.querySelector("iframe").contentWindow.postMessage({...envelope,type:"seek",frame,request_id:"frame"},"*");
          });
        }};
        onmessage=e=>{
          if(e.origin!=="null" || e.source!==document.querySelector("iframe").contentWindow) return;
          if(e.data.type==="ready") ready(); else reply(e.data);
        };
        </script><iframe width="64" height="64" sandbox="allow-scripts" src="/index.html"></iframe>`);
    }).listen(0,"127.0.0.1");
    await once(server,"listening");
    const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    try {
      const live = mode === "preview_live";
      const page = await createPage(chrome.endpoint,base+(live?"/host":"/index.html"),64,64,
        live?"":"window.__ROOKIE_EXPORT__=true");
      try {
        for (const frame of live ? [0,2,3,5,6,8,9,11] : [11,2,8,0,3,9,6,5,2]) {
          await page.evaluate(`window.__ROOKIE_RUNTIME__.seek(${frame})`);
          const bytes = await page.screenshot();
          if (live) samples.set(frame,bytes);
          else assert.ok(samples.get(frame)!.equals(bytes), "pixel mismatch at frame " + frame);
        }
      } finally { await page.close(); }
    } finally { server.closeAllConnections(); await new Promise<void>(r=>server.close(()=>r())); }
  }
  assert.equal(new Set([...samples.values()].map(sha)).size,8,"each tested frame paints different pixels");
});

test("backdrop_style architectural_grid and non-full-canvas rounded card transitions render cleanly", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rookie-card-trans-"));
  const chrome = await launchChrome(path.join(dir, "profile"));
  t.after(async () => { await chrome.close(); await rm(dir, { recursive: true, force: true }); });
  const cardA = path.join(dir, "card-a.png");
  const cardB = path.join(dir, "card-b.png");
  const { ffmpeg } = await mediaBinaries();
  await promisify(execFile)(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=c=#2E5CFF:s=160x90", "-frames:v", "1", cardA]);
  await promisify(execFile)(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=c=#04AF52:s=160x90", "-frames:v", "1", cardB]);
  const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  const dA = sha(await readFile(cardA));
  const dB = sha(await readFile(cardB));

  const { resolveStyleTokens } = await import("@rookie/video-spec");
  const cardSpec = videoSpecSchema.parse({
    family: "video", format: 1, width: 320, height: 180, duration_frames: 50,
    background: "#FFFFFF", sample_rate: 48000, fps: { num: 20, den: 1 }, fonts: [],
    style: resolveStyleTokens({ preset_id: "swiss_paper" }),
    tracks: [{
      track_id: "cards", kind: "visual", role: "overlay", order: 1,
      clips: [
        { clip_id: "c1", scene_id: null, start_frame: 0, end_frame: 10, animations: [],
          source: { url: "card-a.png", digest: dA },
          object: { kind: "image", object_id: "o1", fit: "contain", opacity: 1,
            layout: { x: 40, y: 25, width: 240, height: 130 },
            transform: { x: 0, y: 0, scale: 1, rotation: 0, origin: "center" },
            frame: { corner_radius: 12, border_color: "#E2E8F0", border_width: 1, shadow: "soft" } } },
        { clip_id: "c2", scene_id: null, start_frame: 10, end_frame: 20, animations: [],
          source: { url: "card-b.png", digest: dB },
          object: { kind: "image", object_id: "o2", fit: "contain", opacity: 1,
            layout: { x: 40, y: 25, width: 240, height: 130 },
            transform: { x: 0, y: 0, scale: 1, rotation: 0, origin: "center" },
            frame: { corner_radius: 12, border_color: "#E2E8F0", border_width: 1, shadow: "soft" } } },
        { clip_id: "c3", scene_id: null, start_frame: 20, end_frame: 30, animations: [],
          source: { url: "card-a.png", digest: dA },
          object: { kind: "image", object_id: "o3", fit: "contain", opacity: 1,
            layout: { x: 40, y: 25, width: 240, height: 130 },
            transform: { x: 0, y: 0, scale: 1, rotation: 0, origin: "center" },
            frame: { corner_radius: 12, border_color: "#E2E8F0", border_width: 1, shadow: "soft" } } },
        { clip_id: "c4", scene_id: null, start_frame: 30, end_frame: 40, animations: [],
          source: { url: "card-b.png", digest: dB },
          object: { kind: "image", object_id: "o4", fit: "contain", opacity: 1,
            layout: { x: 40, y: 25, width: 240, height: 130 },
            transform: { x: 0, y: 0, scale: 1, rotation: 0, origin: "center" },
            frame: { corner_radius: 12, border_color: "#E2E8F0", border_width: 1, shadow: "soft" } } },
        { clip_id: "c5", scene_id: null, start_frame: 40, end_frame: 50, animations: [],
          source: { url: "card-a.png", digest: dA },
          object: { kind: "image", object_id: "o5", fit: "contain", opacity: 1,
            layout: { x: 40, y: 25, width: 240, height: 130 },
            transform: { x: 0, y: 0, scale: 1, rotation: 0, origin: "center" },
            frame: { corner_radius: 12, border_color: "#E2E8F0", border_width: 1, shadow: "soft" } } },
      ],
    }],
    transitions: [
      { transition_id: "t1", kind: "crossfade", from_clip_id: "c1", to_clip_id: "c2", start_frame: 8, end_frame: 12, cut_frame: 10 },
      { transition_id: "t2", kind: "dip_to_white", from_clip_id: "c2", to_clip_id: "c3", start_frame: 18, end_frame: 22, cut_frame: 20 },
      { transition_id: "t3", kind: "whip_pan", from_clip_id: "c3", to_clip_id: "c4", start_frame: 28, end_frame: 32, cut_frame: 30 },
      { transition_id: "t4", kind: "zoom_through", from_clip_id: "c4", to_clip_id: "c5", start_frame: 38, end_frame: 42, cut_frame: 40 },
    ],
    provenance: {
      composition_id: "00000000-0000-4000-8000-000000000001",
      composition_version_id: "00000000-0000-4000-8000-000000000002",
      content_digest: hash,
    },
  });
  const scenes = describeRuntimeScenes(cardSpec).map(({ seed, ...s }) => ({ ...s, scene_digest: hash }));
  const output = path.join(dir, "bundle");
  const manifest = await compileRuntimeBundle(cardSpec, output, {
    mode: "export_offline", scenes, audioBuses: defaultAudioBuses,
    resolveAsset: (url) => url === "card-a.png" ? cardA : cardB,
    runtime: { contract_version: 1, runtime_digest: hash, compiler_digest: hash, renderer_digest: hash },
  });
  const handle = await bundleHandler(output, manifest);
  const server = createServer((req, res) => handle(req, res)).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    const page = await createPage(chrome.endpoint, base + "/index.html", 320, 180, "window.__ROOKIE_EXPORT__=true");
    try {
      const hasBackdrop = await page.evaluate<boolean>(`Boolean(document.querySelector('[data-rookie-backdrop="architectural_grid"]'))`);
      assert.ok(hasBackdrop, "architectural_grid backdrop layer mounted");
      const hashes = new Set<string>();
      for (const frame of [2, 10, 20, 30, 40, 46]) {
        await page.evaluate(`window.__ROOKIE_RUNTIME__.seek(${frame})`);
        hashes.add(sha(await page.screenshot()));
      }
      assert.ok(hashes.size >= 5, "all transition midpoints and card states render distinct clean frames");
    } finally { await page.close(); }
  } finally { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); }
});
