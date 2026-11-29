import assert from "node:assert/strict";
import test from "node:test";

import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { MAX_ACTIVE_BAKES, MAX_QUEUED_BAKES, browserExecutable } from "./platform";
import { BWRAP, CONTAINER, verifiedLinuxIsolation } from "./isolation";
import { ComponentRenderError, renderIsolatedVideo, sandboxProfile, withRenderSlot } from "./render";
import { COMPONENT_DEPENDENCIES, type ComponentSourceBundle } from "./contract";
import { programDigest } from "./policy";
import { videoSpecSchema } from "@repurposer/video-spec";
import { renderVideo } from "../video";
import { verifyAudioWindow } from "../audio";
import { synthesizeWav } from "@repurposer/sound-engine";

test("browser lookup respects override, CPU architecture and installed Linux browser", () => {
  for (const [os, arch, target] of [
    ["darwin", "arm64", "mac-arm64"], ["darwin", "x64", "mac-x64"],
    ["linux", "arm64", "linux-arm64"], ["linux", "x64", "linux64"],
  ] as const) {
    const found = browserExecutable(os, arch, "", () => true);
    assert.ok(found?.endsWith(`/${target}/chrome-headless-shell-${target}/chrome-headless-shell`));
  }
  assert.equal(browserExecutable("linux", "x64", "", p => p === "/usr/bin/chromium"), "/usr/bin/chromium");
  assert.equal(browserExecutable("linux", "x64", "/override", () => false), undefined);
  assert.equal(browserExecutable("linux", "arm64", "/override", () => true), "/override");
});

test("Linux local modes require a successful probe of the selected backend", () => {
  const healthy = { container: () => true, bwrap: () => true };
  const denied = { container: () => false, bwrap: () => { throw new Error("unshare unavailable"); } };
  assert.equal(verifiedLinuxIsolation("container-no-net", healthy), CONTAINER);
  assert.equal(verifiedLinuxIsolation("bwrap", healthy), BWRAP);
  for (const mode of ["container-no-net", "bwrap", "", "unrecognized"]) {
    assert.equal(verifiedLinuxIsolation(mode, denied), "disabled");
  }
});

test("Seatbelt enforces the workdir boundary and denies outbound connections", {
  skip: process.platform !== "darwin",
}, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "seatbelt-check-"));
  const work = await realpath(await mkdtemp(path.join(root, "work-")));
  try {
    await writeFile(path.join(work, "probe.txt"), "sentinel");
    const probe = (args: string[]) => spawnSync("/usr/bin/sandbox-exec", ["-p", sandboxProfile(work), ...args],
      { encoding: "utf8", timeout: 5000 });
    await writeFile(path.join(root, "unrelated"), "other job");
    assert.notEqual(probe(["/bin/cat", path.join(root, "unrelated")]).status, 0);
    assert.equal(probe(["/usr/bin/touch", path.join(work, "allowed")]).status, 0);
    assert.notEqual(probe(["/usr/bin/touch", path.join(root, "outside")]).status, 0);
    const network = probe([process.execPath, "-e", `
      const socket = require("net").connect(80, "192.0.2.1");
      socket.on("error", err => process.exit(err.code === "EPERM" || err.code === "EACCES" ? 0 : 1));
      socket.on("connect", () => process.exit(2));
    `]);
    assert.equal(network.status, 0, network.stderr);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("isolated render queue is bounded and transfers slots in FIFO order", async () => {
  const starts: number[] = [];
  const release: Array<() => void> = [];
  const jobs = Array.from({ length: MAX_ACTIVE_BAKES + MAX_QUEUED_BAKES }, (_, i) =>
    withRenderSlot(async () => { starts.push(i); await new Promise<void>(resolve => release.push(resolve)); }));
  await assert.rejects(withRenderSlot(async () => {}), /queue is full/);
  for (let i = 0; i < jobs.length; i++) {
    release.shift()!();
    await jobs[i];
  }
  assert.deepEqual(starts, jobs.map((_, i) => i));
});

const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
function fixture() {
  const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jogsAAAAASUVORK5CYII=", "base64");
  const layout = { x: 0, y: 0, width: 160, height: 96 };
  const transform = { x: 0, y: 0, scale: 1, rotation: 0, origin: "center" };
  const common = { layout, transform, opacity: 1, fit: "cover" };
  const clip = (id: string, object: object, start = 0) => ({ clip_id: id, start_frame: start, end_frame: 15,
    object: { ...object, object_id: id }, source: null, scene_id: null, animations: [] });
  const sources: Record<string, ComponentSourceBundle> = {};
  const tracks = ["#123456", "transparent"].map((background, i) => {
    const png = Buffer.concat([pixel, Buffer.from([i])]);
    const name = createHash("sha1").update("data:image/png:" + sha(png)).digest("hex") + ".png";
    const props = { frames: i ? 10 : 15, file: "logo.png", name };
    const files = [
      ["src/Root.tsx", 'import React from "react";import {Composition,registerRoot} from "remotion";import Scene from "./Scene";registerRoot(() => <Composition id="Demo" component={Scene}/>);'],
      ["src/Scene.tsx", `import React from "react";import {Img,staticFile,useVideoConfig} from "remotion";
import {GlassCard,Reveal,PathDraw,useThemeTokens,useClipConfig} from "@repurposer/motion-kit";
import {HugeiconsIcon} from "@hugeicons/react";
import {ArrowRight01Icon} from "@hugeicons/core-free-icons";
import {scaleLinear} from "d3-scale";
const fixed = staticFile("logo.png");
export default ({frames,file,name}) => {
  const {width,height,fps,durationInFrames} = useVideoConfig();
  const kitCfg = useClipConfig();
  const tokens = useThemeTokens();
  if (width !== 160 || height !== 96 || fps !== 30 || frames !== durationInFrames) throw new Error("wrong clip scope");
  if (kitCfg.durationInFrames !== frames || kitCfg.width !== 160 || !tokens.accent) throw new Error("wrong kit clip scope");
  let denied = false;
  try { staticFile(file + ".missing"); } catch { denied = true; }
  if (!denied || fixed !== staticFile(file) || !fixed.endsWith(name)) throw new Error("wrong fixed resource scope");
  const x = scaleLinear().domain([0, frames]).range([0, 40])(5);
  return <GlassCard className="flex items-center gap-1 rounded-lg bg-[var(--mk-surface)] p-1">
    <Reveal durationFrames={6}><Img src={staticFile(file)} style={{width:12,height:12}}/></Reveal>
    <HugeiconsIcon icon={ArrowRight01Icon} size={10} color={tokens.accent}/>
    <svg width={44} height={12}><PathDraw d={\`M 2 6 L \${x.toFixed(1)} 6\`} durationFrames={6}/></svg>
  </GlassCard>;
};`],
    ].map(([path, content]) => ({ path, content, digest: sha(content) }));
    const source: ComponentSourceBundle = { producer: "remotion-project", program_digest: "", dependencies: COMPONENT_DEPENDENCIES,
      parameters: {}, output: { width:160, height:96, fps:30, duration_frames: props.frames, background },
      project: { schema_version: 1, entry: "src/Root.tsx", composition_id: "Demo", files, props, dependencies: COMPONENT_DEPENDENCIES,
        props_schema: { type: "object", additionalProperties: false, properties: { frames: {type:"integer"}, file: {type:"string"}, name: {type:"string"} } },
        resources: [{ path: "logo.png", snapshot_id: "557d61e1-a073-4946-b042-4743acc9c122", snapshot_digest: sha(png), content_type: "image/png" }] } };
    source.program_digest = programDigest(source);
    sources[source.program_digest] = source;
    return { track_id: "scene" + i, kind: "visual", role: i ? "overlay" : "main", order: i, clips: [clip("c" + i, {
      ...common, kind: "custom_component", program_digest: source.program_digest, props, background,
      resources: [{ path: "logo.png", digest: sha(png), url: "data:image/png;base64," + png.toString("base64"), content_type: "image/png" }],
    }, i ? 5 : 0)] };
  });
  tracks.push({track_id:"motion", kind:"visual", role:"overlay", order:2, clips:[clip("block", {
    ...common, kind:"motion_block", block_id:"code_terminal", block_version:1, props:{lines:["Play"]}, resources:[],
  })]});
  tracks.push({track_id:"title",kind:"visual",role:"title",order:3,clips:[clip("title",{
    layout, transform, opacity:1, kind:"text", text:"A", style:{font_size:12,color:"#FFFFFF",background:null,weight:400,
      align:"left",line_height:1,font:{font_id:"font",digest:"f".repeat(64)}},
    segmentation_version:"scalar-grapheme-v1",layout_version:"explicit-line-inline-v1",
    parts:[{part_id:"line",kind:"line",text:"A",text_range:{start:0,end:1},layout_range:{start:0,end:1}}],
  })]});
  return { sources, tracks };
}

test("isolated single tree renders native text, motion, solid and transparent components", {
  skip: process.platform !== "darwin",
}, async t => {
  const {sources, tracks} = fixture();
  const font = await readFile(new URL("../../../api/assets/fonts/MotionPreviewLatin.otf", import.meta.url));
  const wav = Buffer.from(synthesizeWav({recipeId:"click", seed:1}).wav);
  const audio = {track_id:"audio",kind:"audio",role:"effect",order:0,clips:[{
    clip_id:"sound", scene_id:null, start_frame:0,end_frame:1,animations:[],
    object:{kind:"audio",object_id:"sound",gain_db:0},
    source:{url:"data:audio/wav;base64,"+wav.toString("base64"),digest:sha(wav),start_frame:0,end_frame:1},
  }]};
  const spec = videoSpecSchema.parse({family:"video",format:1,width:160,height:96,fps:{num:30,den:1},background:"#000000",
    sample_rate:48000,duration_frames:15,tracks:[...tracks,audio],fonts:[{font_id:"font",family:"Fixture",weight:400,format:"opentype",
      font_set_digest:"f".repeat(64),digest:sha(font),url:"data:font/otf;base64,"+font.toString("base64")}],
    provenance:{composition_id:"fixture",composition_version_id:"fixed",content_digest:"d".repeat(64)}});
  const dir = await mkdtemp(path.join(tmpdir(),"single-tree-test-"));
  const original = process.env.COMPONENT_BAKE_ENABLED;
  try {
    process.env.COMPONENT_BAKE_ENABLED = "false";
    await assert.rejects(renderIsolatedVideo(spec, sources, dir), /no verified/);
    delete process.env.COMPONENT_BAKE_ENABLED;
    const start = performance.now();
    const result = await renderVideo(spec,dir,"scene",sources);
    assert.equal((await readFile(result.videoPath)).subarray(4,8).toString(),"ftyp");
    assert.equal(await verifyAudioWindow(result.videoPath, 24000, "baseline", {requireAudio:true}), true);
    t.diagnostic(`single-tree render ${Math.round(performance.now()-start)} ms`);
    const object = spec.tracks[0].clips[0].object;
    assert.ok(object.kind === "custom_component");
    const broken = structuredClone(sources[object.program_digest]);
    broken.project!.props.frames = 99;
    broken.program_digest = programDigest(broken);
    object.program_digest = broken.program_digest;
    object.props = broken.project!.props;
    await assert.rejects(renderVideo(spec, dir, "broken", {...sources, [broken.program_digest]:broken}),
      (error: ComponentRenderError) => error.sourceRepairable && /wrong clip scope/.test(error.message));
  } finally {
    if (original === undefined) delete process.env.COMPONENT_BAKE_ENABLED;
    else process.env.COMPONENT_BAKE_ENABLED = original;
    await rm(dir,{recursive:true,force:true});
  }
});
