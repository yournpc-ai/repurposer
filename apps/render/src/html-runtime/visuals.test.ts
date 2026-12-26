import { programClip } from "./acceptance-fixture";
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
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { deriveTextParts, videoSpecSchema, type VideoSpec } from "@rookie/video-spec";
import type { AudioBusGroup } from "@rookie/html-runtime-contract";
import { mediaBinaries } from "../ffmpeg";
import { compileRuntimeBundle, describeRuntimeScenes } from "./compiler";
import { createCdpRenderer } from "./cdp-renderer";

const hash = "0".repeat(64);
const solidProg = (color: string, extra = "") => {
  const source = `export function render(){return '<div style="width:100%;height:100%;background:${color};${extra}"></div>'}`;
  return { kind: "program" as const, source, sha256: createHash("sha256").update(source).digest("hex") };
};
const spec = videoSpecSchema.parse({
  family:"video", format:1, width:64, height:64, duration_frames:3, background:"#000000", fonts:[],
  sample_rate:48000, fps:{num:30,den:1},
  provenance:{composition_id:"4d32b964-15c4-4698-9cd8-b44105cc4651",composition_version_id:"dfa47897-c356-47e9-a6fb-b0511c29e42a",content_digest:hash},
  tracks:[{track_id:"main",order:0,role:"main",kind:"visual",clips:[{
    clip_id:"shape",scene_id:"s",start_frame:0,end_frame:3,source:null,animations:[],
    object:{...solidProg("#ff0000"),object_id:"red",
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

test("title-only scenes define independent render windows", () => {
  const track = spec.tracks[0];
  const first = track.clips[0];
  const titles = videoSpecSchema.parse({
    ...spec, duration_frames: 6,
    tracks: [{ ...track, role: "title", clips: [first, {
      ...first, clip_id: "second-title", scene_id: "closing", start_frame: 3, end_frame: 6,
      object: { ...first.object, object_id: "second" },
    }] }],
  });
  const scenes = describeRuntimeScenes(titles);
  assert.deepEqual(scenes.map(s => [s.scene_id, s.start_frame, s.end_frame]), [["s", 0, 3], ["closing", 3, 6]]);
});

test("bilingual karaoke keeps both lines and every face pixel above animated strokes", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rookie-karaoke-"));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const font = fileURLToPath(new URL("../../../api/assets/fonts/NotoSansSC-Bold.otf", import.meta.url));
  const digest = createHash("sha256").update(await readFile(font)).digest("hex");
  const width = 1500, height = 224, duration = 90;
  const stroke = {color: "#FFFFFF", width: 7}, shadow = {color: "#FFFFFF", offset: [0, 0], blur: 14};
  const style = {font_size: 60, weight: 700, color: "#102953", background: null, align: "center",
    line_height: 1.5, secondary_line_scale: .76, font: {font_id: "noto", digest}};
  const first = "What is a technology worth?", second = "一项技术，到底值多少钱？";
  const clips = ["painted", "transparent", "noStroke", "animated", "translucent"].map((id, index) => {
    const text = first + (id === "animated" ? "\r\n" : "\n") + second;
    const parts = deriveTextParts(text, "grapheme");
    const key = (at: number, value: number | string, kind = "hold") => ({at, value, easing: {kind}});
    const animation = (target: string | null, property: string, keyframes: ReturnType<typeof key>[]) => ({
      target_object_id: id, target_text_part_id: target, property, keyframes, animation_id: [id, target, property].join("-"),
    });
    const animations = parts.flatMap(({part_id}, i) => [
      animation(part_id, "transform.scale", [key(0, 1), key(2*i+1, 1.08, "linear"), key(2*i+3, 1)]),
      animation(part_id, "text.color", [key(0, style.color), key(2*i+1, "#185495"), key(2*i+3, style.color)]),
    ]);
    if (id === "animated") {
      animations.push(animation(null, "text.stroke_width", [key(0, 0), key(5, 7)]),
        animation(null, "text.stroke_color", [key(0, "#ff0000"), key(5, stroke.color)]),
        animation(parts[0].part_id, "text.stroke_width", [key(0, 0), key(5, 7), key(30, 10)]),
        animation(parts[0].part_id, "text.stroke_color", [key(0, stroke.color), key(30, "#ff0000")]));
    }
    return {clip_id: id, scene_id: "s", start_frame: index*duration, end_frame: (index+1)*duration, source: null, animations,
      object: {kind: "text", object_id: id, text, parts: [...deriveTextParts(text, "line"), ...parts],
        segmentation_version: "scalar-grapheme-v1", layout_version: "explicit-line-inline-v1",
        layout: {x: 0, y: 0, width, height}, transform: {x: 0, y: 0, scale: 1, rotation: 0, origin: "center"}, opacity: 1,
        style,
        ...(id === "painted" ? {strokes: [stroke]} : {}),
        ...(id === "transparent" ? {strokes: [{...stroke, opacity: 0}]} : {}),
        ...(id === "translucent" ? {strokes: [{...stroke, opacity: 0.3}]} : {}),
        shadows: [shadow],
        ...(id === "animated" ? {spans: [{text: first+"\r"}, {text: "\n"}, {text: second}]} : {}),
      }};
  });
  const scene = videoSpecSchema.parse({...spec, width, height, duration_frames: duration*clips.length, background: "#96BCFF",
    fonts: [{font_id: "noto", family: "Noto", font_set_digest: digest, digest, url: "type.otf", weight: 700, format: "opentype"}],
    tracks: [{track_id: "captions", order: 0, role: "caption", kind: "visual", clips}]});
  const manifest = await compileRuntimeBundle(scene, dir, {mode: "export_offline", audioBuses: defaultAudioBuses,
    scenes: describeRuntimeScenes(scene).map(({seed, ...s}) => ({...s, scene_digest: hash})),
    resolveAsset: () => font, runtime: {contract_version: 1, runtime_digest: hash, compiler_digest: hash, renderer_digest: hash}});
  const {ffmpeg} = await mediaBinaries();
  const render = await createCdpRenderer(dir, manifest, scene);
  const samples = new Map<number, Buffer>();
  const frameOf = (id: string, local = 29) => clips.find(c => c.clip_id === id)!.start_frame + local;
  try {
    const frames = [29, 61, 0, 61, 29, frameOf("transparent"), frameOf("noStroke"), frameOf("noStroke", 0),
      frameOf("animated", 0), frameOf("animated", 31), frameOf("animated"), frameOf("translucent")];
    await render.capture(frames, async (frame, png) => {
      const file = path.join(dir, frame + ".png");
      await writeFile(file, png);
      if (frame === 29 && !samples.has(frame) && process.env.ROOKIE_ACCEPTANCE_DIR) {
        await mkdir(process.env.ROOKIE_ACCEPTANCE_DIR, {recursive: true});
        await writeFile(path.join(process.env.ROOKIE_ACCEPTANCE_DIR, "bilingual-karaoke.png"), png);
      }
      const {stdout: rgb} = await promisify(execFile)(ffmpeg,
        ["-v", "error", "-i", file, "-pix_fmt", "rgb24", "-f", "rawvideo", "-"], {encoding: "buffer"});
      if (samples.has(frame)) assert.ok(rgb.equals(samples.get(frame)!), "identical RGB on shuffled seek to " + frame);
      samples.set(frame, rgb);
    });
  } finally { await render.close(); }

  const sample = (id: string, local?: number) => samples.get(frameOf(id, local))!;
  const painted = sample("painted"), plain = sample("noStroke"), override = sample("animated", 31);
  // Background, stroke and glow all have B=255. Only the face changes B, even at antialiased edges.
  const rows: number[] = [];
  let changed = 0, white = 0, red = 0, glow = 0;
  for (let y = 0; y < height; y++) {
    let ink = 0;
    for (let x = 0; x < width; x++) {
      const i = 3*(y*width+x);
      if (painted[i+2] < 180) ink++;
      if (painted[i+2] !== plain[i+2]) changed++;
      if (painted.readUIntBE(i, 3) === 0xffffff) white++;
      if (override.readUIntBE(i, 3) === 0xff0000) red++;
      if (plain[i+2] === 255 && plain[i] > 160) glow++;
    }
    if (ink > 20) rows.push(y);
  }
  const gaps = rows.filter((y, i) => i > 0 && y - rows[i-1] > 12);
  assert.equal(gaps.length, 1, "exactly two rows of ink");
  assert.ok(gaps[0] - rows[0] > 60 && rows.at(-1)! - gaps[0] > 20, "the Chinese line is below the English line");
  assert.ok(white > 5000, "a visible white stroke surrounds the glyphs");
  assert.ok(glow > 500, "the glow extends beyond the fill");
  assert.equal(changed, 0, "no neighbouring stroke covers any face pixel");
  assert.ok(plain.equals(sample("transparent")), "a zero-opacity stroke leaves only the glow");
  const translucent = sample("translucent");
  const edge = painted.findIndex((value, i) => value === 255 && plain[i] < 190 && i % 3 === 0);
  assert.ok(edge >= 0 && Math.abs(translucent[edge] - (plain[edge]*0.7 + 255*0.3)) < 3,
    "a 30% stroke blends into the underlying shadow");
  assert.ok(sample("noStroke", 0).equals(sample("animated", 0)), "zero animated width leaves only the glow");
  assert.ok(red > 100, "a part can override the animated stroke");
  assert.ok(painted.equals(sample("animated")), "CRLF and animated stroke width/color match the same frame");
  assert.ok(!painted.equals(samples.get(61)!), "the karaoke highlight moves between lines");
});

test("rich title, curved type and rough sticker render identical RGB on live and shuffled offline seeks", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rookie-rich-"));
  const font = fileURLToPath(new URL("../../../api/assets/fonts/Inter-Variable.ttf", import.meta.url));
  const digest = createHash("sha256").update(await readFile(font)).digest("hex");
  const transform = {x: 0, y: 0, scale: 1, rotation: 0, origin: "center"};
  const title = {
    kind: "text", text: "One TWO", parts: [], segmentation_version: "scalar-grapheme-v1",
    layout_version: "explicit-line-inline-v1", transform, opacity: 1,
    style: {font_size: 26, color: "#ffffff", background: "#352144", background_mode: "box",
      weight: 700, align: "left", line_height: 1.3, font: {font_id: "inter", digest}},
    spans: [{text: "One ", color: "#00ff00", background: "#4b3100"}, {text: "TWO", font_size_scale: 1.2, weight: 900}],
    strokes: [{color: "#010203", width: 1, opacity: .3}, {color: "#ff2200", width: 3}, {color: "#ffffff", width: 2}],
    shadows: [{color: "#0077ff", offset: [4, 3], blur: 0, opacity: .45}, {color: "#ffff00", offset: [0, 0], blur: 4}],
    fill_gradient: {angle: 90, colors: ["#00ffff", "#ff00ff"]},
    motion: {unit: "word", effect: "spring", duration_frames: 4, stagger_frames: 2},
  };
  const objects = [
    {...title, object_id: "flat", layout: {x: 8, y: 8, width: 240, height: 55}},
    {...title, object_id: "scaled", layout: {x: 8, y: 67, width: 240, height: 88},
      motion: {...title.motion, unit: "character", effect: "scale", stagger_frames: 1}},
    {...solidProg("#ff6699", "border:2px solid #332277;border-radius:16px"), object_id: "sticker",
      layout: {x: 220, y: 10, width: 64, height: 64}, opacity: 1, transform},
  ];
  objects.push({...title, object_id:"pill", text:"Hi", spans:[{text:"Hi",color:"#ffffff",background:"#000000"}],
    layout:{x:8,y:120,width:200,height:40}, style:{...title.style,align:"center",background_mode:"pill"}})
  const letters = deriveTextParts("Title", "grapheme");
  const finishes = ["rise_a", "rise_b"].map((id, index) => ({
    ...title, object_id: id, text: "Title", parts: letters, spans: undefined, fill_gradient: undefined, shadows: undefined,
    style: {...title.style, align: "center", background: null, background_mode: "box"},
    strokes: [{color: "#223344", width: 3}], layout: {x: index*150, y: 160, width: 150, height: 56},
    motion: {unit: "character", effect: "clip_rise", duration_frames: 5, stagger_frames: 1},
  }));
  const scene = videoSpecSchema.parse({...spec, width: 300, height: 216, duration_frames: 12,
    fonts: [{font_id: "inter", family: "Inter", font_set_digest: digest, digest, url: "type.ttf", weight: 700, format: "truetype"}],
    tracks: [...objects, ...finishes].map((object, index) => ({track_id: "track" + index, order: index, role: index ? "overlay" : "main", kind: "visual",
      clips: [{clip_id: object.object_id, scene_id: "s", start_frame: 0, end_frame: 12, source: null, object,
        animations: index === 2 ? [{animation_id: "slide", target_object_id: object.object_id, target_text_part_id: null,
          property: "transform.position", keyframes: [{at: 0, value: [0, 0], easing: {kind: "linear"}},
            {at: 11, value: [-12, 0], easing: {kind: "linear"}}]}]
          : object.object_id === "rise_a" ? ["transform.scale", "filter.blur"].map(property => ({
            animation_id: property, target_object_id: object.object_id, target_text_part_id: letters[2].part_id, property,
            keyframes: [{at: 0, value: 1.15, easing: {kind: "linear"}},
              {at: 11, value: property === "filter.blur" ? 0 : 1, easing: {kind: "linear"}}],
          })) : []}]}))});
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
      const page = await createPage(chrome.endpoint, url, scene.width, scene.height, `window.__ROOKIE_EXPORT__=${mode === "export_offline"}`);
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
        const paint = await page.evaluate<{shadows: string; band: string}>(`(() => {
          const layers = Array.from(document.querySelectorAll('[data-object-id="flat"] [aria-hidden="true"]'));
          return {
            shadows: layers.find(l => l.style.textShadow)?.style.textShadow,
            band: layers.find(l => l.style.webkitTextStrokeWidth)?.style.webkitTextStrokeColor,
          };
        })()`);
        assert.match(paint.shadows, /rgba\(0, 119, 255, 0.45\)/);
        assert.match(paint.shadows, /rgba\(255, 255, 0, 0.5\)/);
        assert.equal(paint.band, "rgba(1, 2, 3, 0.3)");
        const hit = (x: number, y: number) => page.evaluate(`window.__ROOKIE_RUNTIME__.hitTest({x:${x/scene.width},y:${y/scene.height}})?.object_id`);
        assert.equal(await hit(45, 30), "flat");
        assert.equal(await hit(80, 108), "scaled");
        assert.equal(await hit(240, 41), "sticker");
        const hitBox = () => page.evaluate<{x: number}>(`window.__ROOKIE_RUNTIME__.hitTest({x:.8,y:${40/scene.height}}).bbox`);
        assert.equal((await hitBox()).x, 208/300);
        assert.equal(await hit(221, 11), "sticker", "inside sticker bounds hits sticker");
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
      export function render({root,width,height,frame,libs}) {
        const s = document.createElementNS("http://www.w3.org/2000/svg","svg");
        s.setAttribute("viewBox","0 0 "+width+" "+height);
        s.setAttribute("width","100%"); s.setAttribute("height","100%");
        const path = line()([[0,8],[30,frame],[55,26]]);
        s.append(libs.rough.svg(s).path(path,{seed:11,stroke:"#fed321"}));
        root.append(s);
      }`,
    canvas2d: `import { transform, easeInOut } from "motion";
      export async function render({root,width,height,assetMeta,assets,libs,measureText,localProgress}) {
      const c = document.createElement("canvas"); c.width = width; c.height = height;
      const g2 = c.getContext("2d");
      const x = transform([0,1], [0,48], {ease:easeInOut})(localProgress);
      if (x !== libs.motion.transform([0,1], [0,48], {ease:libs.motion.easeInOut})(localProgress))
        throw Error("Motion import mismatch");
      const full = measureText("Dinner with Maya", {font:"600 44px sans-serif",size:44,weight:600});
      const family = measureText("Dinner with Maya", {font:"sans-serif",size:44,weight:600});
      if (full.width < 200 || full.width !== family.width) throw Error("Canvas font measurement mismatch");
      const image = new Image(); image.crossOrigin = "anonymous";
      image.src = Object.values(assets)[0]; await image.decode();
      g2.drawImage(image,x,5);
      // Program preloads must be usable for pixel extraction inside the actual
      // scripts-only sandbox, not just by an independently loaded CORS image.
      const sample = document.createElement("canvas");
      sample.width = sample.height = 8;
      const g = sample.getContext("2d");
      g.drawImage(Object.values(assetMeta)[0].image,0,0);
      if (g.getImageData(2,2,1,1).data[1] < 200) throw Error("Missing keyed logo");
      g2.drawImage(sample,0,50);
      for (let i=0; i<3; i++) libs.rough.canvas(c).circle(20+i*8,32,8,{seed:i+1,fill:"green"});
      root.append(c);
    }`,
    webgl: `export function render({root,frame,width,height,libs:{THREE},getThreeRenderer}) {
      const c = document.createElement("canvas"); c.width = width; c.height = height;
      const renderer = getThreeRenderer ? getThreeRenderer(c) : new THREE.WebGLRenderer({canvas:c,alpha:true,preserveDrawingBuffer:true});
      renderer.setClearColor(new THREE.Color(frame/12,.2,.7),1); renderer.clear();
      root.append(c);
    }`,
  };
  const scene = videoSpecSchema.parse({...spec, duration_frames:12,
    scene_cuts:Object.keys(sources).map((scene_id,i)=>({scene_id,start_frame:3*i})),
    program_assets:{[asset]:{url:"logo.png",digest:sha(await readFile(png))}},
    tracks:[...spec.tracks, {kind:"visual", role:"overlay", order:1, track_id:"graphics",
      clips:Object.entries(sources).map(([kind,source],i)=>{
        const clip = programClip(kind, source, i*3, i*3+3, 64, 64);
        return {...clip, object:{...clip.object,asset_ids:[asset]}};
      })}],
  });
  const scenes = describeRuntimeScenes(scene).map(({seed, ...s})=>({...s,scene_digest:hash}));
  // Reassigning template images affects the scene even when the same set of bytes is used.
  const { sceneKey } = await import("../video/scene-cache");
  const second = "cf83ab13-e270-4a0e-ba71-14bc546a8821";
  const inputs = {...structuredClone(scene), program_assets:{...scene.program_assets, [second]:{url:"second.png",digest:hash}}};
  const drawing = describeRuntimeScenes(scene)[0];
  const graphic = inputs.tracks[1].clips[0].object;
  assert.ok(graphic.kind === "program");
  graphic.asset_ids = [asset, second];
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
    style: resolveStyleTokens({ theme: "light", canvas_bg: "#FFFFFF", accent_color: "#2563EB" }),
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

test("post-processing luminance bloom & high-threshold anamorphic streak protect darks and ordinary white UI", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rookie-post-optics-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const W = 240, H = 120;
  const tf = { x: 0, y: 0, scale: 1, rotation: 0, origin: "center" as const };
  const opticsSpec = videoSpecSchema.parse({
    ...spec,
    width: W,
    height: H,
    duration_frames: 2,
    background: "#000000",
    post_process: {
      intensity: 1,
      bloom: 0.85,
      bloom_threshold: 0.72,
      anamorphic_streak: 0.9,
      anamorphic_tint: "#FFE299",
    },
    tracks: [
      {
        track_id: "main",
        order: 0,
        role: "main",
        kind: "visual",
        clips: [
          // Dark patch far from highlights — must experience ZERO washout
          {
            clip_id: "dark-patch", scene_id: "s", start_frame: 0, end_frame: 2, source: null, animations: [],
            object: {
              ...solidProg("#141414"), object_id: "dark-patch",
              layout: { x: 0, y: 0, width: 48, height: 120 }, transform: tf, opacity: 1,
            },
          },
          // Mid-bright UI bar (luma ~0.77 < 0.88) — must NOT emit long horizontal anamorphic streak
          {
            clip_id: "mid-bar", scene_id: "s", start_frame: 0, end_frame: 2, source: null, animations: [],
            object: {
              ...solidProg("#C4C4C4"), object_id: "mid-bar",
              layout: { x: 116, y: 18, width: 8, height: 14 }, transform: tf, opacity: 1,
            },
          },
          // Pure specular peak (#FFFFFF, luma 1.0 >= 0.88) — MUST emit bloom + long warm horizontal anamorphic streak
          {
            clip_id: "specular", scene_id: "s", start_frame: 0, end_frame: 2, source: null, animations: [],
            object: {
              ...solidProg("#FFFFFF"), object_id: "specular",
              layout: { x: 116, y: 82, width: 8, height: 14 }, transform: tf, opacity: 1,
            },
          },
        ],
      },
    ],
  });
  const scenes = describeRuntimeScenes(opticsSpec).map(({ seed, ...s }) => ({ ...s, scene_digest: hash }));
  const manifest = await compileRuntimeBundle(opticsSpec, dir, {
    mode: "export_offline", scenes, audioBuses: defaultAudioBuses,
    resolveAsset() { throw new Error("Unexpected source"); },
    runtime: { contract_version: 1, runtime_digest: hash, compiler_digest: hash, renderer_digest: hash },
  });
  const render = await createCdpRenderer(dir, manifest, opticsSpec);
  try {
    await render.capture([0], (f, bytes) => writeFile(path.join(dir, f + ".png"), bytes));
  } finally { await render.close(); }
  const ffmpeg = (await mediaBinaries()).ffmpeg;
  const raw = (await promisify(execFile)(ffmpeg,
    ["-v", "error", "-i", path.join(dir, "0.png"), "-pix_fmt", "rgb24", "-f", "rawvideo", "-"], { encoding: "buffer" })).stdout;
  const pxAt = (x: number, y: number) => [...raw.subarray((y * W + x) * 3, (y * W + x) * 3 + 3)];

  // 1) Dark patch stays completely untouched (zero milky washout)
  const darkPx = pxAt(12, 60);
  assert.ok(Math.abs(darkPx[0] - 20) <= 1 && Math.abs(darkPx[1] - 20) <= 1 && Math.abs(darkPx[2] - 20) <= 1,
    `dark patch should stay un-washed near [20,20,20], got ${JSON.stringify(darkPx)}`);

  // 2) Specular core does not invert/clip and emits warm horizontal anamorphic streak at dx=+34
  const specCore = pxAt(120, 89);
  assert.ok(specCore[0] >= 250 && specCore[1] >= 250 && specCore[2] >= 250,
    `specular core should stay bright white, got ${JSON.stringify(specCore)}`);
  const streakFarX = pxAt(158, 89);
  const streakFarY = pxAt(120, 56);
  assert.ok(streakFarX[0] > 28 && streakFarX[0] > streakFarX[2],
    `expected warm horizontal anamorphic streak at (158,89), got ${JSON.stringify(streakFarX)}`);
  assert.ok(streakFarX[0] > streakFarY[0] + 10,
    `anamorphic streak should extend horizontally much further than vertically: farX=${JSON.stringify(streakFarX)} vs farY=${JSON.stringify(streakFarY)}`);

  // 3) Medium-bright #C4C4C4 bar (luma ~0.77 < 0.88) does NOT produce a strong horizontal streak at dx=+38
  const midBarFarX = pxAt(158, 25);
  assert.ok(midBarFarX[0] < 12,
    `medium-bright UI bar (<0.88 luma) must not smear horizontally at (158,25), got ${JSON.stringify(midBarFarX)}`);
});

test("world-stage vs hud-stage protects captions & post_process_bypass, blends multiply paper + soft-light grain deterministically", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rookie-post-hud-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const W = 200, H = 120;
  const tf = { x: 0, y: 0, scale: 1, rotation: 0, origin: "center" as const };
  const stageSpec = videoSpecSchema.parse({
    ...spec,
    width: W,
    height: H,
    duration_frames: 4,
    background: "#FFFFFF",
    color_grade: {
      intensity: 1,
      exposure: 0,
      contrast: 0,
      saturation: 0,
      temperature: 0,
      tint: 0,
      vignette: 0.9,
      grain: 0.35,
      chromatic_aberration: 0.5,
      surface_texture: "warm_paper",
      surface_opacity: 0.45,
      caption_scope: "exempt_captions",
    },
    tracks: [
      {
        track_id: "title-track",
        order: 0,
        role: "title",
        kind: "visual",
        clips: [
          // World-integrated title in top-left corner: MUST receive warm_paper multiply + vignette + grain
          {
            clip_id: "world-title", scene_id: "s", start_frame: 0, end_frame: 4, source: null, animations: [],
            object: {
              ...solidProg("#FFFFFF"), object_id: "world-title",
              layout: { x: 4, y: 4, width: 44, height: 36 }, transform: tf, opacity: 1,
            },
          },
        ],
      },
      {
        track_id: "overlay-track",
        order: 1,
        role: "overlay",
        kind: "visual",
        clips: [
          // Explicit post_process_bypass clip in top-right corner: MUST sit on hud-stage completely untouched (#FFFFFF)
          {
            clip_id: "bypass-logo", scene_id: "s", start_frame: 0, end_frame: 4, source: null, animations: [],
            object: {
              ...solidProg("#FFFFFF"), object_id: "bypass-logo",
              layout: { x: 152, y: 4, width: 44, height: 36 }, transform: tf, opacity: 1,
              post_process_bypass: true,
            },
          },
        ],
      },
      {
        track_id: "caption-track",
        order: 2,
        role: "caption",
        kind: "visual",
        clips: [
          // Caption track in bottom-left heavy vignette corner: MUST sit on hud-stage completely untouched (#FFFFFF)
          {
            clip_id: "hud-caption", scene_id: "s", start_frame: 0, end_frame: 4, source: null, animations: [],
            object: {
              ...solidProg("#FFFFFF"), object_id: "hud-caption",
              layout: { x: 4, y: 80, width: 60, height: 36 }, transform: tf, opacity: 1,
            },
          },
        ],
      },
    ],
  });
  const scenes = describeRuntimeScenes(stageSpec).map(({ seed, ...s }) => ({ ...s, scene_digest: hash }));
  const manifest = await compileRuntimeBundle(stageSpec, dir, {
    mode: "export_offline", scenes, audioBuses: defaultAudioBuses,
    resolveAsset() { throw new Error("Unexpected source"); },
    runtime: { contract_version: 1, runtime_digest: hash, compiler_digest: hash, renderer_digest: hash },
  });
  const captured = new Map<number, Buffer>();
  const render = await createCdpRenderer(dir, manifest, stageSpec);
  try {
    await render.capture([0, 2, 0], (f, bytes) => {
      if (captured.has(f)) {
        // Shuffled re-seek to frame 0 must produce bit-identical deterministic grain + paper pixels
        assert.equal(createHash("sha256").update(bytes).digest("hex"),
          createHash("sha256").update(captured.get(f)!).digest("hex"));
      } else {
        captured.set(f, bytes);
      }
      return writeFile(path.join(dir, `hud-${f}.png`), bytes);
    });
  } finally { await render.close(); }
  // Frame 0 and Frame 2 should differ slightly due to animated deterministic grain
  assert.notEqual(
    createHash("sha256").update(captured.get(0)!).digest("hex"),
    createHash("sha256").update(captured.get(2)!).digest("hex"),
  );
  const ffmpeg = (await mediaBinaries()).ffmpeg;
  const raw = (await promisify(execFile)(ffmpeg,
    ["-v", "error", "-i", path.join(dir, "hud-0.png"), "-pix_fmt", "rgb24", "-f", "rawvideo", "-"], { encoding: "buffer" })).stdout;
  const pxAt = (x: number, y: number) => [...raw.subarray((y * W + x) * 3, (y * W + x) * 3 + 3)];

  // World title in corner is visibly darkened by vignette & warm_paper multiply
  const worldPx = pxAt(14, 14);
  assert.ok(worldPx[0] < 210 && worldPx[2] < worldPx[0],
    `world-stage title corner should reflect vignette + warm_paper multiply, got ${JSON.stringify(worldPx)}`);

  // HUD caption in heavy bottom-left vignette corner stays pure crisp #FFFFFF
  const captionPx = pxAt(14, 102);
  assert.deepEqual(captionPx, [255, 255, 255],
    `caption track must be exempt on hud-stage, got ${JSON.stringify(captionPx)}`);

  // Explicit post_process_bypass overlay in top-right corner stays pure crisp #FFFFFF
  const bypassPx = pxAt(184, 14);
  assert.deepEqual(bypassPx, [255, 255, 255],
    `post_process_bypass clip must stay untouched on hud-stage, got ${JSON.stringify(bypassPx)}`);
});

test("orthogonal color_grade + post_process compose simultaneously on world-stage while hud-stage stays crisp", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rookie-post-ortho-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const W = 200, H = 120;
  const tf = { x: 0, y: 0, scale: 1, rotation: 0, origin: "center" as const };
  const orthoSpec = videoSpecSchema.parse({
    ...spec,
    width: W,
    height: H,
    duration_frames: 2,
    background: "#808080",
    // Pure color LUT: cool blue shift at full intensity
    color_grade: {
      intensity: 1,
      exposure: 0,
      contrast: 0,
      saturation: 0,
      temperature: -0.6,
      tint: 0,
      vignette: 0,
      grain: 0,
    },
    // Orthogonal optical post-process: heavy vignette at full intensity
    post_process: {
      intensity: 1,
      vignette: 0.9,
      caption_scope: "exempt_captions",
    },
    tracks: [
      {
        track_id: "caption-track",
        order: 1,
        role: "caption",
        kind: "visual",
        clips: [
          {
            clip_id: "hud-caption", scene_id: "s", start_frame: 0, end_frame: 2, source: null, animations: [],
            object: {
              ...solidProg("#FFFFFF"), object_id: "hud-caption",
              layout: { x: 4, y: 80, width: 60, height: 36 }, transform: tf, opacity: 1,
            },
          },
        ],
      },
    ],
  });
  const scenes = describeRuntimeScenes(orthoSpec).map(({ seed, ...s }) => ({ ...s, scene_digest: hash }));
  const manifest = await compileRuntimeBundle(orthoSpec, dir, {
    mode: "export_offline", scenes, audioBuses: defaultAudioBuses,
    resolveAsset() { throw new Error("Unexpected source"); },
    runtime: { contract_version: 1, runtime_digest: hash, compiler_digest: hash, renderer_digest: hash },
  });
  const render = await createCdpRenderer(dir, manifest, orthoSpec);
  try {
    await render.capture([0], (f, bytes) => writeFile(path.join(dir, `ortho-${f}.png`), bytes));
  } finally { await render.close(); }
  const ffmpeg = (await mediaBinaries()).ffmpeg;
  const raw = (await promisify(execFile)(ffmpeg,
    ["-v", "error", "-i", path.join(dir, "ortho-0.png"), "-pix_fmt", "rgb24", "-f", "rawvideo", "-"], { encoding: "buffer" })).stdout;
  const pxAt = (x: number, y: number) => [...raw.subarray((y * W + x) * 3, (y * W + x) * 3 + 3)];

  // Center of world-stage receives cool color_grade (B > R) without being crushed by vignette
  const centerPx = pxAt(100, 60);
  assert.ok(centerPx[2] > centerPx[0] + 10,
    `world-stage center should reflect cool color_grade (B > R), got ${JSON.stringify(centerPx)}`);

  // Top-left corner of world-stage receives BOTH cool color_grade AND heavy post_process vignette darkening
  const cornerPx = pxAt(8, 8);
  assert.ok(cornerPx[2] < centerPx[2] - 25 && cornerPx[2] >= cornerPx[0],
    `world-stage corner should be darkened by post_process vignette on top of cool grade: corner=${JSON.stringify(cornerPx)} vs center=${JSON.stringify(centerPx)}`);

  // HUD caption in heavy bottom-left corner stays pure crisp #FFFFFF
  const captionPx = pxAt(14, 102);
  assert.deepEqual(captionPx, [255, 255, 255],
    `caption track must remain untouched on hud-stage when color_grade + post_process are both active, got ${JSON.stringify(captionPx)}`);
});

test("camera moves only the world, parent transforms drive hit testing, and velocity blur clears on seek", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rookie-camera-"));
  const font = fileURLToPath(new URL("../../../api/assets/fonts/Inter-Variable.ttf", import.meta.url));
  const digest = createHash("sha256").update(await readFile(font)).digest("hex");
  const curve = (id: string, property: string, a: unknown, b: unknown) => ({
    animation_id: id + property, target_object_id: id, target_text_part_id: null, property,
    keyframes: [{at: 0, value: a, easing: {kind: "linear"}}, {at: 4, value: b, easing: {kind: "linear"}}],
  });
  const base = spec.tracks[0].clips[0];
  const layer = (id: string, x: number, y: number, width: number, height: number) => ({
    ...base, primitives: undefined, clip_id: id, end_frame: 10,
    object: {...base.object, object_id: id, layout: {x, y, width, height}},
  });
  const parent = layer("parent", 160, 60, 80, 60);
  const title = layer("captions", 0, 4, 320, 24);
  const scene = videoSpecSchema.parse({...spec, width: 320, height: 180, duration_frames: 10,
    fonts: [{font_id: "inter", family: "Inter", font_set_digest: digest, digest, url: "type.ttf", weight: 700, format: "truetype"}],
    camera: {animations: [curve("camera", "camera.zoom", 1, 2), curve("camera", "camera.pan", [0, 0], [-128, -60]),
      curve("camera", "camera.rotate_x", 6, 0), curve("camera", "camera.rotation", -3, 0)]},
    tracks: [
      // Reverse declaration order also exercises evaluation before the parent is painted.
      {...layer("dot", 218, 88, 4, 4), parent_clip_id: "label"},
      {...layer("label", 215, 85, 10, 10), parent_clip_id: "parent"},
      {...parent, velocity_blur: .6, object: {...parent.object, transform: {
        x: 0, y: 0, rotation: 0, scale: 1, origin: "center", rotate_x: 20, perspective: 850}},
        animations: [curve("parent", "transform.position", [0, 0], [24, 0]), curve("parent", "transform.scale", 1, 1.5),
          curve("parent", "transform.rotation", 0, 90), curve("parent", "transform.rotate_x", 20, 0),
          curve("parent", "transform.rotate_y", -12, 0)]},
      {...title, object: {object_id: "captions", kind: "text", text: "Fixed", layout: title.object.layout,
        opacity: 1, transform: {x: 0, y: 0, rotation: 0, scale: 1, origin: "center"}, parts: deriveTextParts("Fixed", "line"),
        segmentation_version: "scalar-grapheme-v1", layout_version: "explicit-line-inline-v1",
        style: {font_size: 14, font: {font_id: "inter", digest}, weight: 700, color: "#ffffff", align: "center",
          line_height: 1, background: null}}},
    ].map((c, i) => ({...spec.tracks[0], track_id: "t" + i, role: i === 3 ? "caption" : i === 2 ? "main" : "overlay",
      order: i === 3 ? 3 : 2 - i, clips: [c]}))});
  const manifest = await compileRuntimeBundle(scene, dir, {mode: "preview_live", audioBuses: defaultAudioBuses,
    scenes: [{scene_id: "s", scene_digest: hash, start_frame: 0, end_frame: 10, heavy_3d: false}],
    resolveAsset: () => font, runtime: {contract_version: 1, runtime_digest: hash, compiler_digest: hash, renderer_digest: hash}});
  const chrome = await launchChrome(path.join(dir, "profile"));
  const server = createServer(await bundleHandler(dir, manifest)).listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/index.html";
  const page = await createPage(chrome.endpoint, url, 640, 360, "");
  t.after(async () => {
    await page.close();
    server.close(); server.closeAllConnections();
    await chrome.close(); await rm(dir, {recursive: true, force: true});
  });
  const seek = (frame: number) => page.evaluate<{
    camera: string; css: string; filter: string; hud: number[]; hit: string; box: string[]; label: number[];
  }>(`(async () => {
    const api = window.__ROOKIE_RUNTIME__;
    await api.seek(${frame});
    const el = id => document.querySelector('[data-clip-id="' + id + '"]');
    const bounds = id => { const r=el(id).getBoundingClientRect(); return [r.x, r.y, r.width, r.height] };
    return {
      camera: document.querySelector('[data-rookie-stage-content="world"]').style.transform,
      css: el('parent').style.transform, filter: el('parent').style.filter,
      hud: bounds('captions'), hit: api.hitTest({x:.5,y:.5})?.clip_id,
      box: api.hitTestBox({x:.5,y:.5,width:.01,height:.01}).map(h => h.clip_id), label: bounds('label')
    };
  })()`);
  const moving = await seek(2), landed = await seek(4), sharp = await seek(5);
  assert.match(moving.css, /perspective\(850px\).*rotateX\(10deg\).*rotateY\(-6deg\)/);
  assert.match(moving.filter, /dirblur/);
  assert.match(landed.filter, /dirblur/);
  assert.equal(sharp.filter, "");
  assert.notEqual(moving.camera, sharp.camera);
  assert.deepEqual(moving.hud, sharp.hud);
  assert.deepEqual(sharp.hud, [0, 8, 640, 48]);
  assert.equal(sharp.hit, "dot");
  assert.deepEqual(sharp.label, [290, 150, 60, 60]);
  assert.deepEqual(sharp.box, ["dot", "label", "parent"]);
  assert.deepEqual(await seek(2), moving);
});

test("local HTML and SVG program hits respect box bounds and the HTML card follows its 3D parent", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rookie-local-program-"));
  const width = 960, height = 540;
  const box = {x: 120, y: 400, width: 480, height: 120};
  const base = spec.tracks[0].clips[0];
  const curve = (property: string, values: unknown[]) => ({
    animation_id: property, target_object_id: "parent", target_text_part_id: null, property,
    keyframes: values.map((value, at) => ({at, value, easing: {kind: "linear"}})),
  });
  const card = programClip("card", `export function render({root, width, height}) {
    root.style.display = "flex";
    root.innerHTML = '<div style="width:110%;flex:none;background:white">' + width + 'x' + height + '</div>';
  }`, 0, 3, box.width, box.height);
  const badge = programClip("badge", `export function render(){return '<svg viewBox="0 0 80 80" width="100%" height="100%"><circle r="4"/></svg>'}`, 0, 3, 80, 80);
  const overlay = programClip("overlay", "export function render(){}", 0, 3, width, height);
  const scene = videoSpecSchema.parse({...spec, width, height, tracks: [
    {...base, primitives: undefined, object: {...base.object, layout: {x: 0, y: 0, width, height}}},
    {...base, primitives: undefined, clip_id: "parent", object: {...base.object, object_id: "parent", layout: box},
      animations: [curve("transform.position", [[0, 0], [0, -240], [0, -240]]), curve("transform.rotate_y", [0, 0, 30])]},
    {...card, parent_clip_id: "parent", object: {...card.object, layout: box}},
    badge,
    {...overlay, object: {...overlay.object, post_process_bypass: true}},
  ].map((clip, order) => ({...spec.tracks[0], track_id: clip.clip_id, order, role: order ? "overlay" : "main",
    clips: [{...clip, scene_id: "s"}]}))});
  const manifest = await compileRuntimeBundle(scene, dir, {mode: "preview_live", audioBuses: defaultAudioBuses,
    scenes: [{scene_id: "s", scene_digest: hash, start_frame: 0, end_frame: 3, heavy_3d: false}],
    resolveAsset() {throw new Error("Unexpected source");},
    runtime: {contract_version: 1, runtime_digest: hash, compiler_digest: hash, renderer_digest: hash}});
  const chrome = await launchChrome(path.join(dir, "profile"));
  const server = createServer(await bundleHandler(dir, manifest)).listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/index.html";
  const page = await createPage(chrome.endpoint, url, width, height, "");
  t.after(async () => {
    await page.close();
    server.close(); server.closeAllConnections();
    await chrome.close(); await rm(dir, {recursive: true, force: true});
  });
  const sample = (frame: number) => page.evaluate<{card: number[]; parent: number[]; text: string; hits: string[][]}>(`(async () => {
    const api = window.__ROOKIE_RUNTIME__;
    await api.seek(${frame});
    const surface = document.querySelector('[data-clip-id="graphic-card"] > [data-program-surface]');
    const bounds = el => {const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]};
    const hits = [[360, 460], [610, 460], [360, 220], [60, 60]].map(([x, y]) => [
      document.elementFromPoint(x, y)?.closest("[data-clip-id]")?.dataset.clipId,
      api.hitTest({x: x / ${width}, y: y / ${height}})?.clip_id,
    ]);
    return {card: bounds(surface), parent: bounds(document.querySelector('[data-clip-id="parent"]')),
      text: surface.textContent, hits};
  })()`);
  const initial = await sample(0), moved = await sample(1), tilted = await sample(2);
  const both = (id: string) => [id, id];
  assert.equal(initial.text, "480x120");
  assert.deepEqual(initial.card, [120, 400, 480, 120]);
  assert.deepEqual(initial.hits, [both("graphic-card"), both("shape"), both("shape"), both("graphic-badge")]);
  assert.deepEqual(moved.card, [120, 160, 480, 120]);
  assert.deepEqual(moved.hits, [both("shape"), both("shape"), both("graphic-card"), both("graphic-badge")]);
  assert.deepEqual(tilted.hits, moved.hits);
  assert.ok(tilted.card[2] < box.width);
  assert.ok(tilted.card.every((n, i) => Math.abs(n - tilted.parent[i]) < .05), JSON.stringify(tilted));
});

test("contained media, cropped phone, browser and glass card match pixel-for-pixel live and offline", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rookie-frames-"));
  const chrome = await launchChrome(path.join(dir, "profile"));
  t.after(async () => { await chrome.close(); await rm(dir, {recursive: true, force: true}); });
  const {ffmpeg} = await mediaBinaries();
  const png = path.join(dir, "ui.png");
  await promisify(execFile)(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=160x80", "-frames:v", "1", png]);
  const source = {url: "ui.png", digest: createHash("sha256").update(await readFile(png)).digest("hex")};
  const image = {kind: "image", fit: "contain"};
  const objects = [
    {...image, object_id: "card", layout: {x: 30, y: 10, width: 160, height: 340},
      frame: {corner_radius: 24, shadow: "elevated"}},
    {...image, object_id: "phone", layout: {x: 230, y: 40, width: 220, height: 280},
      crop: {x: 0.25, y: 0, width: 0.25, height: 1}, frame: {device_frame: "iphone"}},
    {...image, object_id: "browser", layout: {x: 500, y: 65, width: 190, height: 95},
      frame: {device_frame: "browser"}},
    {...solidProg("#000000"), object_id: "back", layout: {x: 480, y: 190, width: 110, height: 140}},
    {kind: "program" as const,
      source: `export function render(){return '<div style="width:100%;height:100%;padding:0 20px 20px 0"><div style="width:160px;height:100px;background:rgba(255,255,255,0.4);border:4px solid rgba(255,0,0,0.5);border-radius:16px;backdrop-filter:blur(10px);box-shadow:0 10px 28px rgba(15,23,42,0.08)"></div></div>'}`,
      sha256: createHash("sha256").update(`export function render(){return '<div style="width:100%;height:100%;padding:0 20px 20px 0"><div style="width:160px;height:100px;background:rgba(255,255,255,0.4);border:4px solid rgba(255,0,0,0.5);border-radius:16px;backdrop-filter:blur(10px);box-shadow:0 10px 28px rgba(15,23,42,0.08)"></div></div>'}`).digest("hex"),
      object_id: "glass", layout: {x: 510, y: 210, width: 180, height: 120}},
    {...solidProg("rgba(0,0,0,0.5)", "border:4px solid rgba(0,0,0,0.5);border-radius:9999px;box-shadow:0 10px 28px rgba(15,23,42,0.08)"),
      object_id: "ellipse", layout: {x: 20, y: 40, width: 40, height: 40}},
  ];
  const scene = videoSpecSchema.parse({...spec, width: 740, height: 360, background: "#FFFFFF",
    tracks: objects.map((obj, order) => ({track_id: obj.object_id, kind: "visual", role: "overlay", order,
      clips: [{clip_id: obj.object_id, scene_id: "s", start_frame: 0, end_frame: 3, animations: [],
        source: obj.kind === "image" ? source : null,
        object: {...obj, opacity: 1, transform: {x: 0, y: 0, scale: 1, rotation: 0, origin: "center"}}}]}))});
  const windows = describeRuntimeScenes(scene);
  const scenes = windows.map(({seed, ...s}) => ({...s, scene_digest: hash}));
  const runtime = {contract_version: 1 as const, runtime_digest: hash, compiler_digest: hash, renderer_digest: hash};
  const {sceneKey} = await import("../video/scene-cache");
  const key = await sceneKey(scene, windows[0], runtime);
  for (const [id, patch] of [["phone", {frame: {device_frame: "browser", corner_radius: 0}}],
    ["glass", {fill_opacity: 1}], ["glass", {stroke_opacity: 1}], ["glass", {shadow: "none"}],
    ["glass", {backdrop_blur: 0}]] as const) {
    const changed = structuredClone(scene);
    Object.assign(changed.tracks.find(track => track.track_id === id)!.clips[0].object, patch);
    assert.notEqual(await sceneKey(changed, windows[0], runtime), key);
  }

  let live: Buffer | undefined;
  for (const mode of ["preview_live", "export_offline"] as const) {
    const out = path.join(dir, mode);
    const manifest = await compileRuntimeBundle(scene, out, {
      mode, scenes, audioBuses: defaultAudioBuses, resolveAsset: () => png, runtime,
    });
    const server = createServer(await bundleHandler(out, manifest)).listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/index.html`;
      const page = await createPage(chrome.endpoint, url, scene.width, scene.height, `window.__ROOKIE_EXPORT__=${mode === "export_offline"}`);
      try {
        await page.evaluate("window.__ROOKIE_RUNTIME__.seek(1)");
        const bounds = await page.evaluate<number[][]>(`["card", "phone", "browser"].map(id => {
          const el = document.querySelector('[data-object-id="' + id + '"]');
          const rect = el.firstElementChild.getBoundingClientRect();
          return [rect.x, rect.y, rect.width, rect.height];
        })`);
        assert.deepEqual(bounds, [[30, 140, 160, 80], [266, 36, 148, 288], [499, 40, 192, 121]]);
        assert.equal(await page.evaluate("window.__ROOKIE_RUNTIME__.hitTest({x:0.8,y:0.75})?.object_id"), "glass");
        const file = path.join(out, "frame.png");
        await writeFile(file, await page.screenshot());
        const {stdout: rgb} = await promisify(execFile)(ffmpeg,
          ["-v", "error", "-i", file, "-pix_fmt", "rgb24", "-f", "rawvideo", "-"], {encoding: "buffer"});
        if (live) assert.ok(live.equals(rgb), "every RGB pixel matches");
        else live = rgb;
        const pixel = (x: number, y: number) => [...rgb.subarray((y*scene.width+x)*3, (y*scene.width+x)*3+3)];
        const blue = (x: number, y: number) => assert.ok(pixel(x,y)[2] > 245 && pixel(x,y)[0] < 5, "screen at " + [x,y]);
        assert.deepEqual(pixel(110, 10), [255,255,255]);
        assert.deepEqual(pixel(110, 350), [255,255,255]);
        assert.ok(pixel(31, 141)[0] > 215, "rounded corner clips the actual image");
        blue(110, 140);
        assert.ok(pixel(110, 235)[0] < 245, "elevated shadow follows the image");
        blue(271, 180);
        blue(408, 180);
        assert.ok(pixel(267, 180)[2] < 100 && pixel(264, 110)[2] < 100, "bezel and side button");
        assert.deepEqual(pixel(600, 53), [245,245,244]);
        assert.deepEqual(pixel(516, 53), [255,95,87]);
        blue(600, 65);
        assert.ok(Math.abs(pixel(540, 260)[0] - 102) <= 2, "40% white on black");
        assert.ok(pixel(511, 260)[0] - pixel(511, 260)[1] > 120, "translucent red stroke");
        assert.ok(pixel(587, 260)[0] > 135 && pixel(593, 260)[0] < 225, "blur crosses the backdrop edge");
        assert.ok(pixel(640, 315)[0] < 255, "soft card shadow");
        assert.ok(pixel(40, 60)[0] > 115 && pixel(40, 60)[0] < 128, "half-transparent SVG over its own shadow");
      } finally { await page.close(); }
    } finally { server.close(); }
  }
});

test("transparent rounded PNG shadow follows alpha silhouette without rectangular box halo", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rookie-alpha-shadow-"));
  const chrome = await launchChrome(path.join(dir, "profile"));
  t.after(async () => { await chrome.close(); await rm(dir, {recursive: true, force: true}); });
  const {ffmpeg} = await mediaBinaries();
  // Create a 200x100 RGBA PNG: transparent outer 20px border + solid dark inner 160x60 box.
  const png = path.join(dir, "pill.png");
  await promisify(execFile)(ffmpeg, [
    "-v", "error", "-f", "lavfi",
    "-i", "color=c=0x14100E:s=160x60,format=rgba,pad=200:100:20:20:color=0x00000000",
    "-frames:v", "1", png,
  ]);
  const source = {url: "pill.png", digest: createHash("sha256").update(await readFile(png)).digest("hex")};
  const scene = videoSpecSchema.parse({
    ...spec, width: 320, height: 220, background: "#FAFAF9",
    tracks: [{
      track_id: "pill", kind: "visual", role: "overlay", order: 0,
      clips: [{
        clip_id: "pill", scene_id: "s", start_frame: 0, end_frame: 2, animations: [], source,
        object: {
          kind: "image", object_id: "pill", fit: "contain", opacity: 1,
          layout: {x: 60, y: 40, width: 200, height: 100},
          transform: {x: 0, y: 0, scale: 1, rotation: 0, origin: "center"},
          frame: {corner_radius: 0, shadow: "elevated"},
        },
      }],
    }],
  });
  const windows = describeRuntimeScenes(scene);
  const scenes = windows.map(({seed, ...s}) => ({...s, scene_digest: hash}));
  const runtime = {contract_version: 1 as const, runtime_digest: hash, compiler_digest: hash, renderer_digest: hash};
  let live: Buffer | undefined;
  for (const mode of ["preview_live", "export_offline"] as const) {
    const out = path.join(dir, mode);
    const manifest = await compileRuntimeBundle(scene, out, {
      mode, scenes, audioBuses: defaultAudioBuses, resolveAsset: () => png, runtime,
    });
    const server = createServer(await bundleHandler(out, manifest)).listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/index.html`;
      const page = await createPage(chrome.endpoint, url, scene.width, scene.height, `window.__ROOKIE_EXPORT__=${mode === "export_offline"}`);
      try {
        await page.evaluate("window.__ROOKIE_RUNTIME__.seek(0)");
        const file = path.join(out, "frame.png");
        await writeFile(file, await page.screenshot());
        const {stdout: rgb} = await promisify(execFile)(ffmpeg,
          ["-v", "error", "-i", file, "-pix_fmt", "rgb24", "-f", "rawvideo", "-"], {encoding: "buffer"});
        if (live) assert.ok(live.equals(rgb), "live and offline alpha drop-shadow match");
        else live = rgb;
        const pixel = (x: number, y: number) => [...rgb.subarray((y * scene.width + x) * 3, (y * scene.width + x) * 3 + 3)];
        // Top-left transparent corner inside the 200x100 DOM box (62, 42) must stay clean ivory (no rectangular halo).
        assert.ok(pixel(62, 42)[0] >= 248 && pixel(62, 42)[1] >= 248, "no rectangular corner shadow: " + pixel(62, 42));
        // Outer edge just left of the empty 20px border (56, 50) must stay clean ivory (shadow does not start at DOM rect edge).
        assert.ok(pixel(56, 50)[0] >= 248, "no shadow outside transparent margin: " + pixel(56, 50));
        // Directly below the real dark inner box (y=120 -> y=132, x=160) must receive the elevated drop-shadow.
        assert.ok(pixel(160, 132)[0] < 238, "drop-shadow hugs real opaque content: " + pixel(160, 132));
      } finally { await page.close(); }
    } finally { server.close(); }
  }
});

test("transparent PNG cutout with glow_color + glow_px casts alpha contour glow without rectangular box halo", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rookie-contour-glow-"));
  const chrome = await launchChrome(path.join(dir, "profile"));
  t.after(async () => { await chrome.close(); await rm(dir, {recursive: true, force: true}); });
  const {ffmpeg} = await mediaBinaries();
  // 200x100 RGBA PNG: transparent outer 30px margin + opaque dark 140x40 center cutout.
  const png = path.join(dir, "cutout.png");
  await promisify(execFile)(ffmpeg, [
    "-v", "error", "-f", "lavfi",
    "-i", "color=c=0x1A1A1A:s=140x40,format=rgba,pad=200:100:30:30:color=0x00000000",
    "-frames:v", "1", png,
  ]);
  const source = {url: "cutout.png", digest: createHash("sha256").update(await readFile(png)).digest("hex")};
  const scene = videoSpecSchema.parse({
    ...spec, width: 320, height: 220, background: "#0B0D12",
    tracks: [{
      track_id: "cutout", kind: "visual", role: "overlay", order: 0,
      clips: [{
        clip_id: "cutout", scene_id: "s", start_frame: 0, end_frame: 2, animations: [], source,
        object: {
          kind: "image", object_id: "cutout", fit: "contain", opacity: 1,
          layout: {x: 60, y: 60, width: 200, height: 100},
          transform: {x: 0, y: 0, scale: 1, rotation: 0, origin: "center"},
          frame: {corner_radius: 0, shadow: "soft", glow_color: "#FF6B2B", glow_px: 18},
        },
      }],
    }],
  });
  const windows = describeRuntimeScenes(scene);
  const scenes = windows.map(({seed, ...s}) => ({...s, scene_digest: hash}));
  const runtime = {contract_version: 1 as const, runtime_digest: hash, compiler_digest: hash, renderer_digest: hash};
  let live: Buffer | undefined;
  for (const mode of ["preview_live", "export_offline"] as const) {
    const out = path.join(dir, mode);
    const manifest = await compileRuntimeBundle(scene, out, {
      mode, scenes, audioBuses: defaultAudioBuses, resolveAsset: () => png, runtime,
    });
    const server = createServer(await bundleHandler(out, manifest)).listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/index.html`;
      const page = await createPage(chrome.endpoint, url, scene.width, scene.height, `window.__ROOKIE_EXPORT__=${mode === "export_offline"}`);
      try {
        await page.evaluate("window.__ROOKIE_RUNTIME__.seek(0)");
        const filterStr = await page.evaluate<string>(`document.querySelector('[data-object-id="cutout"]').firstElementChild.style.filter`);
        assert.match(filterStr, /drop-shadow\(rgba\(15, 23, 42, 0\.08\) 0px 10px 14px\)/, "preserves soft alpha drop-shadow alongside glow");
        assert.match(filterStr, /drop-shadow\(rgb\(255, 107, 43\) 0px 0px 5px\)/, "applies inner contour glow radius");
        assert.match(filterStr, /drop-shadow\(rgb\(255, 107, 43\) 0px 0px 18px\)/, "applies outer contour glow radius");
        const file = path.join(out, "frame.png");
        await writeFile(file, await page.screenshot());
        const {stdout: rgb} = await promisify(execFile)(ffmpeg,
          ["-v", "error", "-i", file, "-pix_fmt", "rgb24", "-f", "rawvideo", "-"], {encoding: "buffer"});
        if (live) assert.ok(live.equals(rgb), "live and offline contour glow match");
        else live = rgb;
        const pixel = (x: number, y: number) => [...rgb.subarray((y * scene.width + x) * 3, (y * scene.width + x) * 3 + 3)];
        // 6px above opaque inner box (y=90 -> y=84, x=160) receives warm orange contour glow.
        const aboveGlow = pixel(160, 84);
        assert.ok(aboveGlow[0] > 90 && aboveGlow[0] > aboveGlow[1] + 20 && aboveGlow[1] > aboveGlow[2] + 10,
          "expected orange contour glow above cutout at (160,84), got " + JSON.stringify(aboveGlow));
        // 6px left of opaque inner box (x=90 -> x=84, y=110) receives warm orange contour glow.
        const leftGlow = pixel(84, 110);
        assert.ok(leftGlow[0] > 90 && leftGlow[0] > leftGlow[1] + 20,
          "expected orange contour glow left of cutout at (84,110), got " + JSON.stringify(leftGlow));
        // Transparent outer corner inside the 200x100 DOM box (62, 62) stays clean dark bg (no rectangular box halo).
        const domCorner = pixel(62, 62);
        assert.ok(domCorner[0] < 24 && domCorner[1] < 24 && domCorner[2] < 30,
          "no rectangular box halo at transparent DOM corner (62,62), got " + JSON.stringify(domCorner));
        // Far outside DOM box stays pure background #0B0D12.
        assert.deepEqual(pixel(20, 110), [11, 13, 18]);
      } finally { await page.close(); }
    } finally { server.close(); }
  }
});

test("corner_pin honors scale and rotation around quad centroid and rejects Euler 3D tilt in schema", async t => {
  // VideoSpec schema enforces mutual exclusion between corner_pin and non-zero rotate_x/rotate_y.
  assert.throws(() => videoSpecSchema.parse({
    ...spec,
    tracks: [{
      ...spec.tracks[0],
      clips: [{
        ...spec.tracks[0].clips[0],
        primitives: undefined,
        object: {
          ...spec.tracks[0].clips[0].object,
          transform: {
            x: 0, y: 0, scale: 1, rotation: 0, origin: "center",
            rotate_x: 15,
            corner_pin: [[0.2, 0.2], [0.8, 0.2], [0.8, 0.8], [0.2, 0.8]],
          },
        },
      }],
    }],
  }), /corner_pin defines an explicit 3D perspective quad and cannot be combined with rotate_x\/rotate_y/);

  const dir = await mkdtemp(path.join(os.tmpdir(), "rookie-corner-scale-rot-"));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const W = 240, H = 180;
  const pinSpec = videoSpecSchema.parse({
    ...spec,
    width: W,
    height: H,
    duration_frames: 3,
    background: "#000000",
    tracks: [{
      track_id: "main",
      order: 0,
      role: "main",
      kind: "visual",
      clips: [{
        clip_id: "pinned",
        scene_id: "s",
        start_frame: 0,
        end_frame: 3,
        source: null,
        object: {
          ...solidProg("#00FF00"),
          object_id: "pinned",
          layout: {x: 0, y: 0, width: 80, height: 80},
          transform: {
            x: 0, y: 0, scale: 1, rotation: 0, origin: "center",
            // 40x40 quad centered at (120, 90)
            corner_pin: [[100 / W, 70 / H], [140 / W, 70 / H], [140 / W, 110 / H], [100 / W, 110 / H]],
          },
          opacity: 1,
        },
        animations: [
          {
            animation_id: "scale_pin",
            target_object_id: "pinned",
            target_text_part_id: null,
            property: "transform.scale",
            keyframes: [
              {at: 0, value: 1, easing: {kind: "hold"}},
              {at: 1, value: 2, easing: {kind: "hold"}},
              {at: 2, value: 2, easing: {kind: "hold"}},
            ],
          },
          {
            animation_id: "rot_pin",
            target_object_id: "pinned",
            target_text_part_id: null,
            property: "transform.rotation",
            keyframes: [
              {at: 0, value: 0, easing: {kind: "hold"}},
              {at: 1, value: 0, easing: {kind: "hold"}},
              {at: 2, value: 45, easing: {kind: "hold"}},
            ],
          },
        ],
      }],
    }],
  });
  const scenes = describeRuntimeScenes(pinSpec).map(({seed, ...s}) => ({...s, scene_digest: hash}));
  const manifest = await compileRuntimeBundle(pinSpec, dir, {
    mode: "export_offline",
    scenes,
    audioBuses: defaultAudioBuses,
    resolveAsset() { throw new Error("Unexpected source"); },
    runtime: {contract_version: 1, runtime_digest: hash, compiler_digest: hash, renderer_digest: hash},
  });
  const render = await createCdpRenderer(dir, manifest, pinSpec);
  try {
    await render.capture([0, 1, 2], (f, bytes) => writeFile(path.join(dir, `pin-${f}.png`), bytes));
  } finally { await render.close(); }
  const {ffmpeg} = await mediaBinaries();
  const frames = await Promise.all([0, 1, 2].map(async f => (await promisify(execFile)(ffmpeg,
    ["-v", "error", "-i", path.join(dir, `pin-${f}.png`), "-pix_fmt", "rgb24", "-f", "rawvideo", "-"], {encoding: "buffer"})).stdout));
  const pxAt = (f: number, x: number, y: number) => [...frames[f].subarray((y * W + x) * 3, (y * W + x) * 3 + 3)];

  // Frame 0: unscaled 40x40 quad [100..140] x [70..110]
  assert.deepEqual(pxAt(0, 120, 90), [0, 255, 0], "quad center is green at scale=1");
  assert.deepEqual(pxAt(0, 150, 90), [0, 0, 0], "outside 40x40 quad is black at scale=1");

  // Frame 1: scale=2 expands quad around centroid (120,90) to 80x80 [80..160] x [50..130]
  assert.deepEqual(pxAt(1, 150, 90), [0, 255, 0], "scale=2 reaches (150,90)");
  assert.deepEqual(pxAt(1, 84, 54), [0, 255, 0], "scale=2 reaches top-left corner (84,54)");
  assert.deepEqual(pxAt(1, 170, 90), [0, 0, 0], "unrotated scale=2 stops at x=160");

  // Frame 2: scale=2 + rotation=45 rotates quad into diamond extending to 120 +- 56.57 along axes
  assert.deepEqual(pxAt(2, 84, 54), [0, 0, 0], "rotation=45 clears old unrotated corner (84,54)");
  assert.deepEqual(pxAt(2, 170, 90), [0, 255, 0], "rotation=45 extends diamond tip past (170,90)");
});

test("handheld camera wiggle at zoom=1 never exposes canvas background edge slivers", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rookie-wiggle-edge-"));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const W = 240, H = 180;
  const spec = videoSpecSchema.parse({
    family: "video", format: 1, sample_rate: 48000,
    width: W, height: H, fps: {num: 30, den: 1}, duration_frames: 15, background: "#FCFCFB",
    provenance: {
      composition_id: "11111111-1111-4111-8111-111111111111",
      composition_version_id: "22222222-2222-4222-8222-222222222222",
      content_digest: hash,
    },
    fonts: [],
    camera: {
      perspective: 1200,
      animations: [
        {
          animation_id: "cam_pan",
          target_object_id: "camera",
          target_text_part_id: null,
          property: "camera.pan",
          keyframes: [{at: 0, value: [0, 0], easing: {kind: "linear"}}],
          wiggle: {frequency: 1.8, amplitude: 8, seed: 17},
        },
        {
          animation_id: "cam_zoom",
          target_object_id: "camera",
          target_text_part_id: null,
          property: "camera.zoom",
          keyframes: [{at: 0, value: 1, easing: {kind: "linear"}}],
        },
      ],
    },
    tracks: [{
      track_id: "t1", kind: "visual", role: "main", order: 0,
      clips: [{
        clip_id: "dark_bg", scene_id: null, source: null, start_frame: 0, end_frame: 15,
        object: {
          ...solidProg("#111111"), object_id: "dark_obj",
          layout: {x: 0, y: 0, width: W, height: H},
          transform: {x: 0, y: 0, scale: 1, rotation: 0, origin: "center"},
          opacity: 1,
        },
        animations: [],
      }],
    }],
  });
  const scenes = describeRuntimeScenes(spec).map(({seed, ...s}) => ({...s, scene_digest: hash}));
  const manifest = await compileRuntimeBundle(spec, dir, {
    mode: "export_offline",
    scenes,
    audioBuses: defaultAudioBuses,
    resolveAsset() { throw new Error("Unexpected source"); },
    runtime: {contract_version: 1, runtime_digest: hash, compiler_digest: hash, renderer_digest: hash},
  });
  const render = await createCdpRenderer(dir, manifest, spec);
  const sampleFrames = [0, 3, 6, 9, 12];
  try {
    await render.capture(sampleFrames, (f, bytes) => writeFile(path.join(dir, `w-${f}.png`), bytes));
  } finally { await render.close(); }
  const {ffmpeg} = await mediaBinaries();
  for (const f of sampleFrames) {
    const rgb = (await promisify(execFile)(ffmpeg,
      ["-v", "error", "-i", path.join(dir, `w-${f}.png`), "-pix_fmt", "rgb24", "-f", "rawvideo", "-"], {encoding: "buffer"})).stdout;
    const pxAt = (x: number, y: number) => [...rgb.subarray((y * W + x) * 3, (y * W + x) * 3 + 3)];
    for (const [x, y, edge] of [
      [0, Math.floor(H / 2), "left"],
      [W - 1, Math.floor(H / 2), "right"],
      [Math.floor(W / 2), 0, "top"],
      [Math.floor(W / 2), H - 1, "bottom"],
    ] as const) {
      const [r, g, b] = pxAt(x, y);
      assert.ok(r < 30 && g < 30 && b < 30, `frame ${f} ${edge} edge flashed bright background: rgb(${r},${g},${b})`);
    }
  }
});

test("visual_fx.gradient_map maps luminance across stops, respects mix 0..1, and preserves PNG alpha=0", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rookie-gmap-"));
  const W = 240, H = 120;
  const {ffmpeg} = await mediaBinaries();
  const stickerPng = path.join(dir, "sticker.png");
  // Left third: dark opaque (10,10,10,255); middle: white opaque (250,250,250,255); right: transparent (255,0,0,0)
  const rgba = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (x < 80) {
        rgba[i] = 10; rgba[i + 1] = 10; rgba[i + 2] = 10; rgba[i + 3] = 255;
      } else if (x < 160) {
        rgba[i] = 250; rgba[i + 1] = 250; rgba[i + 2] = 250; rgba[i + 3] = 255;
      } else {
        rgba[i] = 255; rgba[i + 1] = 0; rgba[i + 2] = 0; rgba[i + 3] = 0;
      }
    }
  }
  const rawFile = path.join(dir, "sticker.raw");
  await writeFile(rawFile, rgba);
  await promisify(execFile)(ffmpeg, [
    "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${W}x${H}`,
    "-i", rawFile, "-frames:v", "1", "-y", stickerPng,
  ]);
  const digest = createHash("sha256").update(await readFile(stickerPng)).digest("hex");

  const makeSpec = (gradientMap: {stops: string[]; mix: number}, animMix?: number) => videoSpecSchema.parse({
    family: "video", format: 1, width: W, height: H, fps: {num: 24, den: 1}, duration_frames: 6,
    background: "#00FF00", sample_rate: 48000,
    provenance: {composition_id: "4d32b964-15c4-4698-9cd8-b44105cc4651", composition_version_id: "dfa47897-c356-47e9-a6fb-b0511c29e42a", content_digest: hash},
    tracks: [{
      track_id: "v", kind: "visual", role: "main", order: 0,
      clips: [{
        clip_id: "sticker", scene_id: "s", start_frame: 0, end_frame: 6,
        source: {url: "sticker.png", digest},
        object: {
          kind: "image", object_id: "sticker_obj", fit: "contain",
          layout: {x: 0, y: 0, width: W, height: H},
          transform: {x: 0, y: 0, scale: 1, rotation: 0, origin: "center"},
          opacity: 1,
          visual_fx: {gradient_map: gradientMap},
        },
        animations: animMix !== undefined
          ? [{animation_id: "gmix", target_object_id: "sticker_obj", target_text_part_id: null, property: "fx.gradient_map_mix", keyframes: [{at: 0, value: animMix, easing: {kind: "linear"}}]}]
          : [],
      }],
    }],
    fonts: [],
  });

  const renderFrame = async (label: string, s: VideoSpec) => {
    const sub = path.join(dir, label);
    await mkdir(sub, {recursive: true});
    const scenes = describeRuntimeScenes(s).map(({seed, ...sc}) => ({...sc, scene_digest: hash}));
    const manifest = await compileRuntimeBundle(s, sub, {
      mode: "export_offline", scenes, audioBuses: defaultAudioBuses,
      resolveAsset: () => stickerPng,
      runtime: {contract_version: 1, runtime_digest: hash, compiler_digest: hash, renderer_digest: hash},
    });
    const render = await createCdpRenderer(sub, manifest, s);
    const out = path.join(sub, "f0.png");
    try { await render.capture([0], (_f, bytes) => writeFile(out, bytes)); }
    finally { await render.close(); }
    const rgb = (await promisify(execFile)(ffmpeg,
      ["-v", "error", "-i", out, "-pix_fmt", "rgb24", "-f", "rawvideo", "-"], {encoding: "buffer"})).stdout;
    return (x: number, y: number) => [...rgb.subarray((y * W + x) * 3, (y * W + x) * 3 + 3)];
  };

  try {
    // Duotone dark indigo (#1D4E9E) -> warm red (#D94626) at mix=1
    const pxFull = await renderFrame("full", makeSpec({stops: ["#1D4E9E", "#D94626"], mix: 1}));
    const darkMapped = pxFull(40, 60);
    const brightMapped = pxFull(120, 60);
    const bgArea = pxFull(200, 60);
    // Shadow should map close to #1D4E9E (29, 78, 158)
    assert.ok(darkMapped[2] > darkMapped[0] + 60, `expected blue shadow, got rgb(${darkMapped})`);
    // Highlight should map close to #D94626 (217, 70, 38)
    assert.ok(brightMapped[0] > brightMapped[2] + 100, `expected red highlight, got rgb(${brightMapped})`);
    // Transparent PNG region must let pure #00FF00 background show through cleanly (no tinting!)
    assert.ok(bgArea[1] > 235 && bgArea[0] < 20 && bgArea[2] < 20, `expected transparent region showing #00FF00 bg, got rgb(${bgArea})`);

    // mix=0 (via animation override) must leave original gray pixels untouched
    const pxZero = await renderFrame("zero", makeSpec({stops: ["#1D4E9E", "#D94626"], mix: 1}, 0));
    const darkOrig = pxZero(40, 60);
    const brightOrig = pxZero(120, 60);
    assert.ok(Math.abs(darkOrig[0] - darkOrig[2]) < 10 && darkOrig[0] < 25, `expected original dark pixel, got rgb(${darkOrig})`);
    assert.ok(Math.abs(brightOrig[0] - brightOrig[2]) < 10 && brightOrig[0] > 235, `expected original bright pixel, got rgb(${brightOrig})`);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test("universal blur_px and animated filter.blur visibly blur a program/image layer without an adjustment layer", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rookie-universal-blur-"));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const W = 160, H = 120;
  const tf = {x: 0, y: 0, scale: 1, rotation: 0, origin: "center" as const};
  const {ffmpeg} = await mediaBinaries();
  const cardPng = path.join(dir, "card.png");
  await promisify(execFile)(ffmpeg, [
    "-v", "error", "-f", "lavfi", "-i", `color=c=#FFFFFF:s=${W}x${H}`, "-frames:v", "1", cardPng,
  ]);
  const digest = createHash("sha256").update(await readFile(cardPng)).digest("hex");

  const makeSpec = (blurPx: number | undefined, animated = false) => videoSpecSchema.parse({
    ...spec,
    width: W, height: H, duration_frames: 4, background: "#000000",
    tracks: [{
      track_id: "main", kind: "visual", role: "main", order: 0,
      clips: [
        // Sharp white box via image layer (no adjustment layer)
        {
          clip_id: "img", scene_id: "s", start_frame: 0, end_frame: 4,
          source: {url: "card.png", digest},
          object: {
            kind: "image", object_id: "img_obj", fit: "cover",
            layout: {x: 40, y: 20, width: 80, height: 80},
            transform: tf, opacity: 1,
            ...(blurPx !== undefined ? {blur_px: blurPx} : {}),
          },
          animations: animated ? [{
            animation_id: "rack_focus",
            target_object_id: "img_obj",
            target_text_part_id: null,
            property: "filter.blur",
            keyframes: [
              {at: 0, value: 0, easing: {kind: "linear"}},
              {at: 3, value: 14, easing: {kind: "linear"}},
            ],
          }] : [],
        },
        // Program badge with static blur_px
        {
          clip_id: "prog", scene_id: "s", start_frame: 0, end_frame: 4,
          source: null, animations: [],
          object: {
            ...solidProg("#FF0000"), object_id: "prog_obj",
            layout: {x: 10, y: 10, width: 20, height: 20},
            transform: tf, opacity: 1,
            ...(blurPx !== undefined ? {blur_px: blurPx} : {}),
          },
        },
      ],
    }],
  });

  const renderFrames = async (label: string, s: VideoSpec, frames: number[]) => {
    const sub = path.join(dir, label);
    await mkdir(sub, {recursive: true});
    const scenes = describeRuntimeScenes(s).map(({seed, ...sc}) => ({...sc, scene_digest: hash}));
    const manifest = await compileRuntimeBundle(s, sub, {
      mode: "export_offline", scenes, audioBuses: defaultAudioBuses,
      resolveAsset: () => cardPng,
      runtime: {contract_version: 1, runtime_digest: hash, compiler_digest: hash, renderer_digest: hash},
    });
    const render = await createCdpRenderer(sub, manifest, s);
    const out = new Map<number, Buffer>();
    try {
      await render.capture(frames, async (f, bytes) => {
        const png = path.join(sub, `f${f}.png`);
        await writeFile(png, bytes);
        const raw = (await promisify(execFile)(ffmpeg,
          ["-v", "error", "-i", png, "-pix_fmt", "rgb24", "-f", "rawvideo", "-"], {encoding: "buffer"})).stdout;
        out.set(f, raw);
      });
    } finally {
      await render.close();
    }
    return (f: number, x: number, y: number) => {
      const buf = out.get(f)!;
      const i = (y * W + x) * 3;
      return [buf[i], buf[i + 1], buf[i + 2]];
    };
  };

  // Sharp baseline (blur_px omitted)
  const sharp = await renderFrames("sharp", makeSpec(undefined), [0]);
  assert.deepEqual(sharp(0, 36, 60), [0, 0, 0], "4px left of sharp white card must be pure black");
  const sharpInside = sharp(0, 44, 60);
  assert.ok(sharpInside[0] >= 250 && sharpInside[1] >= 250 && sharpInside[2] >= 250, `4px inside sharp white card must be near-white, got rgb(${sharpInside})`);
  assert.deepEqual(sharp(0, 32, 20), [0, 0, 0], "2px right of sharp red program must be pure black");

  // Static blur_px=10 (NO adjustment layer, NO effects SVG filter)
  const blurred = await renderFrames("static", makeSpec(10), [0]);
  const outsideImg = blurred(0, 34, 60);
  const insideImg = blurred(0, 44, 60);
  const outsideProg = blurred(0, 34, 20);
  assert.ok(outsideImg[0] > 20, `static blur_px should bleed white card outside x=40, got rgb(${outsideImg})`);
  assert.ok(insideImg[0] < 245, `static blur_px should soften inside edge of white card, got rgb(${insideImg})`);
  assert.ok(outsideProg[0] > outsideProg[1] + 20 && outsideProg[0] > outsideProg[2] + 20, `static blur_px should bleed red program outside x=30, got rgb(${outsideProg})`);

  // Animated filter.blur rack-focus (0px at frame 0 -> 14px at frame 3)
  const anim = await renderFrames("anim", makeSpec(undefined, true), [0, 3]);
  assert.deepEqual(anim(0, 34, 60), [0, 0, 0], "frame 0 of rack-focus (0px) must be razor sharp");
  const animEndOutside = anim(3, 34, 60);
  assert.ok(animEndOutside[0] > 25, `frame 3 of rack-focus (14px) must blur outward, got rgb(${animEndOutside})`);
});

test("true 3D cinema stage preserves Z depth, avoids background occlusion, and produces parallax on camera.z dolly", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rookie-3d-stage-"));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const W = 320, H = 200;
  const {ffmpeg} = await mediaBinaries();

  const makeSpec = (camZ: number, camPanX: number, withGrade = false) => videoSpecSchema.parse({
    ...spec,
    width: W, height: H, duration_frames: 4, background: "#000000",
    ...(withGrade ? {
      color_grade: {
        intensity: 1, exposure: 0, contrast: 0, saturation: 0,
        temperature: 0, tint: 0, vignette: 0.2, grain: 0,
      },
    } : {}),
    camera: {
      perspective: 1200,
      animations: [
        {
          animation_id: "cam_z", target_object_id: "camera", target_text_part_id: null,
          property: "camera.z",
          keyframes: [{at: 0, value: camZ, easing: {kind: "linear"}}],
        },
        {
          animation_id: "cam_pan", target_object_id: "camera", target_text_part_id: null,
          property: "camera.pan",
          keyframes: [{at: 0, value: [camPanX, 0], easing: {kind: "linear"}}],
        },
      ],
    },
    tracks: [{
      track_id: "main", kind: "visual", role: "main", order: 0,
      clips: [
        // Far clip at z = -400 (red square, centered vertically, left side)
        {
          clip_id: "far", scene_id: "s", start_frame: 0, end_frame: 4,
          source: null, animations: [],
          object: {
            ...solidProg("#FF0000"), object_id: "far_obj",
            layout: {x: 80, y: 60, width: 80, height: 80},
            transform: {x: 0, y: 0, z: -400, scale: 1, rotation: 0, origin: "center"},
            opacity: 1,
          },
        },
        // Near clip at z = +200 (blue square, centered vertically, right side)
        {
          clip_id: "near", scene_id: "s", start_frame: 0, end_frame: 4,
          source: null, animations: [],
          object: {
            ...solidProg("#0000FF"), object_id: "near_obj",
            layout: {x: 160, y: 60, width: 80, height: 80},
            transform: {x: 0, y: 0, z: 200, scale: 1, rotation: 0, origin: "center"},
            opacity: 1,
          },
        },
      ],
    }],
  });

  const measure = async (label: string, s: VideoSpec) => {
    const sub = path.join(dir, label);
    await mkdir(sub, {recursive: true});
    const scenes = describeRuntimeScenes(s).map(({seed, ...sc}) => ({...sc, scene_digest: hash}));
    const manifest = await compileRuntimeBundle(s, sub, {
      mode: "export_offline", scenes, audioBuses: defaultAudioBuses,
      resolveAsset() { throw new Error("Unexpected asset"); },
      runtime: {contract_version: 1, runtime_digest: hash, compiler_digest: hash, renderer_digest: hash},
    });
    const render = await createCdpRenderer(sub, manifest, s);
    const png = path.join(sub, "f0.png");
    try { await render.capture([0], (_f, bytes) => writeFile(png, bytes)); }
    finally { await render.close(); }
    const raw = (await promisify(execFile)(ffmpeg,
      ["-v", "error", "-i", png, "-pix_fmt", "rgb24", "-f", "rawvideo", "-"], {encoding: "buffer"})).stdout;
    let redCount = 0, blueCount = 0, redSumX = 0, blueSumX = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 3;
        const r = raw[i], g = raw[i + 1], b = raw[i + 2];
        if (r > 180 && g < 40 && b < 40) { redCount++; redSumX += x; }
        if (b > 180 && g < 40 && r < 40) { blueCount++; blueSumX += x; }
      }
    }
    return {
      redCount, blueCount,
      redCx: redCount ? redSumX / redCount : -1,
      blueCx: blueCount ? blueSumX / blueCount : -1,
    };
  };

  const base = await measure("base", makeSpec(0, 0));
  assert.ok(base.redCount > 1000, `far clip at z=-400 must be visible (not occluded by worldContent bg), got ${base.redCount}px`);
  assert.ok(base.blueCount > base.redCount * 1.8, `near clip at z=+200 (${base.blueCount}px) must project significantly larger than far clip at z=-400 (${base.redCount}px)`);

  // Dolly forward (+300px) magnifies both layers in perspective space
  const dolly = await measure("dolly", makeSpec(300, 0));
  assert.ok(dolly.redCount > base.redCount * 1.35, `camera.z dolly forward must enlarge far clip (${dolly.redCount} vs ${base.redCount})`);
  assert.ok(dolly.blueCount > base.blueCount * 1.5, `camera.z dolly forward must enlarge near clip (${dolly.blueCount} vs ${base.blueCount})`);

  // Panning right shifts the near layer further in screen px than the far layer (true 3D parallax)
  const panned = await measure("panned", makeSpec(0, 40));
  const redShift = panned.redCx - base.redCx;
  const blueShift = panned.blueCx - base.blueCx;
  assert.ok(blueShift > redShift + 10, `near clip must shift faster than far clip on pan: blueShift=${blueShift.toFixed(1)} vs redShift=${redShift.toFixed(1)}`);

  // With a global color_grade pipeline active, preserve-3d must NOT flatten!
  const graded = await measure("graded", makeSpec(0, 0, true));
  assert.ok(graded.redCount > 1000, `far clip at z=-400 must stay visible with global color_grade active, got ${graded.redCount}px`);
  assert.ok(graded.blueCount > graded.redCount * 1.8, `near clip must still project larger than far clip with global color_grade active: blue=${graded.blueCount} vs red=${graded.redCount}`);
});
