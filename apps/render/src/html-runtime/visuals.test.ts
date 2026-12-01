import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { videoSpecSchema } from "@repurposer/video-spec";
import type { AudioBusGroup } from "@repurposer/html-runtime-contract";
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
