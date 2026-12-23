import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { AudioBusGroup } from "@rookie/html-runtime-contract";
import { videoSpecSchema } from "@rookie/video-spec";
import { mediaBinaries, runFfmpeg } from "../ffmpeg";
import { bundleHandler } from "./bundle-server";
import { createPage, launchChrome } from "./cdp";
import { createCdpRenderer } from "./cdp-renderer";
import { compileRuntimeBundle, describeRuntimeScenes } from "./compiler";
import { frameReuse, isStaticProgramSource } from "./frame-state";
import { auditProgram, compileProgram, programUsesHeavy3D, smokeTestProgram } from "./programs/audit";
import { extractTailwindCandidates } from "./tailwind";

const execFileAsync = promisify(execFile);
const HASH = "0".repeat(64);
const BUSES: AudioBusGroup[] = (["voice", "music", "sfx", "foley"] as const).map(
  bus => ({ bus, fx_chain: { version: 1, nodes: [] } }),
);

/** Build a 6-frame, 30fps, 64x64 all-intra BT.709 MP4 with 6 unmistakably distinct solid colors. */
async function generateColorSequenceVideo(dir: string): Promise<{ file: string; digest: string }> {
  const colors = ["#e02020", "#20d020", "#2040e0", "#e0d020", "#20d0e0", "#d020d0"];
  const inputs: string[] = [];
  const concatInputs: string[] = [];
  colors.forEach((hex, idx) => {
    inputs.push("-f", "lavfi", "-i", `color=c=${hex}:s=64x64:r=30:d=0.1`);
    concatInputs.push(`[${idx}:v]format=rgb24,trim=end_frame=1,setpts=PTS-STARTPTS[v${idx}]`);
  });
  const filter = `${concatInputs.join(";")};${colors.map((_, i) => `[v${i}]`).join("")}concat=n=${colors.length}:v=1:a=0,setpts=N/(30*TB),scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[out]`;
  const file = path.join(dir, "colors.mp4");
  await runFfmpeg([
    "-v", "error", "-y",
    ...inputs,
    "-filter_complex", filter,
    "-map", "[out]",
    "-c:v", "libx264", "-g", "1", "-bf", "0", "-crf", "16", "-preset", "ultrafast",
    "-pix_fmt", "yuv420p",
    "-color_range", "tv", "-color_primaries", "bt709", "-color_trc", "iec61966-2-1", "-colorspace", "bt709",
    "-fps_mode", "cfr", "-r", "30", "-frames:v", String(colors.length),
    file,
  ]);
  const digest = createHash("sha256").update(await readFile(file)).digest("hex");
  return { file, digest };
}

let pngSeq = 0;
async function pngToRgb(dir: string, pngBytes: Buffer): Promise<Buffer> {
  const file = path.join(dir, `frame-${pngSeq++}.png`);
  await writeFile(file, pngBytes);
  const { ffmpeg } = await mediaBinaries();
  const { stdout } = await execFileAsync(
    ffmpeg,
    ["-v", "error", "-i", file, "-pix_fmt", "rgb24", "-f", "rawvideo", "-"],
    { encoding: "buffer", maxBuffer: 8 * 1024 * 1024 },
  );
  return stdout as unknown as Buffer;
}

function maxChannelDelta(a: Buffer, b: Buffer): number {
  assert.equal(a.length, b.length, "RGB buffer sizes must match");
  let worst = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (d > worst) worst = d;
  }
  return worst;
}

function rgbAt(rgb: Buffer, width: number, x: number, y: number): [number, number, number] {
  const idx = (y * width + x) * 3;
  return [rgb[idx], rgb[idx + 1], rgb[idx + 2]];
}

async function captureLiveAndOffline(
  dir: string,
  spec: ReturnType<typeof videoSpecSchema.parse>,
  videoFile: string,
  framesToCheck: number[],
) {
  const scenes = describeRuntimeScenes(spec).map(({ seed: _seed, ...s }) => ({ ...s, scene_digest: HASH }));
  const runtime = { contract_version: 1 as const, runtime_digest: HASH, compiler_digest: HASH, renderer_digest: HASH };

  const liveDir = path.join(dir, "live");
  const liveManifest = await compileRuntimeBundle(spec, liveDir, {
    mode: "preview_live",
    audioBuses: BUSES,
    scenes,
    resolveAsset: () => videoFile,
    runtime,
  });
  const liveRgb = new Map<number, Buffer>();
  const server = createServer(await bundleHandler(liveDir, liveManifest)).listen(0, "127.0.0.1");
  await once(server, "listening");
  const chrome = await launchChrome(path.join(dir, "live-profile"));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/index.html`;
    const page = await createPage(chrome.endpoint, url, spec.width, spec.height, "window.__ROOKIE_EXPORT__=false;");
    try {
      for (const f of framesToCheck) {
        await page.evaluate(`window.__ROOKIE_RUNTIME__.seek(${f})`);
        const png = await page.screenshot();
        liveRgb.set(f, await pngToRgb(dir, png));
      }
    } finally {
      await page.close();
    }
  } finally {
    await chrome.close();
    server.close();
    server.closeAllConnections();
  }

  const offDir = path.join(dir, "offline");
  const offManifest = await compileRuntimeBundle(spec, offDir, {
    mode: "export_offline",
    audioBuses: BUSES,
    scenes,
    resolveAsset: () => videoFile,
    runtime,
  });
  const shuffled = [...framesToCheck].reverse();
  const offRgbShuffled = new Map<number, Buffer>();
  const offPngForward = new Map<number, Buffer>();
  const offPngShuffled = new Map<number, Buffer>();
  const renderer = await createCdpRenderer(offDir, offManifest, spec);
  try {
    await renderer.capture(framesToCheck, async (f, bytes) => {
      offPngForward.set(f, bytes);
    });
    await renderer.capture(shuffled, async (f, bytes) => {
      offPngShuffled.set(f, bytes);
      offRgbShuffled.set(f, await pngToRgb(dir, bytes));
    });
  } finally {
    await renderer.close();
  }

  for (const f of framesToCheck) {
    assert.ok(
      offPngForward.get(f)!.equals(offPngShuffled.get(f)!),
      `offline shuffled seek must be byte-identical to forward seek at frame ${f}`,
    );
  }
  return { liveRgb, offRgbShuffled };
}

test("scene modules accept frame-driven JavaScript and reject external effects", () => {
  const wrap = (statement:string) => "export function render({root, frame}){" + statement + "}";
  for (const source of [
    "import x from 'other';" + wrap(""),
    ...["fetch('x')","Date.now()","Math.random()","setTimeout(fn)","eval('x')","import('x')",
        "new WebSocket('wss://outside.test')","window.open('about:blank')","navigator.sendBeacon('x')",
        "crypto.getRandomValues(bytes)","requestAnimationFrame(fn)","performance.now()","new Function('x')",
        "root.src='//outside.test/x'", "root.src=`https://outside.test/x`"].map(wrap),
  ]) assert.throws(() => auditProgram({source}));
  const d3Audit = auditProgram({source:
    "import {line} from 'd3';" + wrap("for(let i=0;i<frame;i++) root.setAttribute('d',line()([[i,0],[1,2]]))")});
  assert.equal(d3Audit.heavy3d, false);
  const program = compileProgram(d3Audit);
  assert.match(program.source,/export/);
  assert.doesNotMatch(program.source,/WebGLRenderer/);

  const threeAudit = auditProgram({ source: "import * as THREE from 'three';" + wrap("void THREE; root.innerHTML='<div>ok</div>';") });
  assert.equal(threeAudit.heavy3d, true);
  assert.equal(programUsesHeavy3D(threeAudit.source), true);
  assert.equal(programUsesHeavy3D(d3Audit.source), false);
});

test("Motion named imports and ctx.libs.motion can seek in either direction", async () => {
  const program = auditProgram({source:`
    import { transform, spring, easeOut } from "motion";
    const curve = transform([0, 3], [0, 90], {ease:easeOut});
    const bounce = spring({keyframes:[0,1], stiffness:140, damping:18});
    export function render({libs,localTime:t,root}) {
      const x = curve(t);
      const y = bounce.next(t*1000).value;
      if (!Number.isFinite(x+y) || x !== libs.motion.transform([0,3],[0,90],{ease:libs.motion.easeOut})(t))
        throw Error("Motion sampling mismatch");
      bounce.next(3000);
      if (y !== bounce.next(t*1000).value) throw Error("Non-repeatable spring");
      const c = document.createElement("canvas"); c.width = 16; c.height = 16;
      const ctx2d = c.getContext("2d"); ctx2d.fillStyle = "#ff5500"; ctx2d.fillRect(0,0,10,10);
      root.append(c);
    }`});
  await smokeTestProgram(program);
  assert.match(compileProgram(program).source, /export/);
  for (const api of ["animate", "frame", "scroll", "delay"]) {
    assert.throws(() => auditProgram({source:
      "import {"+api+"} from 'motion';export function render(){}"}), /frame-driven Motion/);
  }
});

test("the renderer's internal math library is not an authoring API", async () => {
  assert.throws(() => auditProgram({source:
    "import { speedGraph } from '@rookie/motion-math'; export function render(){}"}), /Unavailable program import/);
  await smokeTestProgram(auditProgram({source:
    "export function render({libs, root}){if ('motionMath' in libs || !libs.motion) throw Error('Wrong animation API'); root.innerHTML='<div>ok</div>';}"}));
});

test("unified HTML stage supports Three.js + RoomEnvironment + getThreeRenderer and rejects pitch-black canvas", async () => {
  const good3d = auditProgram({
    source: `export function render(ctx) {
      const THREE = ctx.libs.THREE;
      if (!THREE || !ctx.libs.RoomEnvironment || typeof ctx.getThreeRenderer !== 'function' || typeof ctx.createStudioEnv !== 'function') {
        throw new Error('Missing unified 3D stage helpers');
      }
      if (!ctx.state.scene) {
        const canvas = document.createElement('canvas');
        canvas.width = 640;
        canvas.height = 360;
        const renderer = ctx.getThreeRenderer(canvas);
        const scene = new THREE.Scene();
        scene.environment = ctx.createStudioEnv(renderer);
        const camera = new THREE.PerspectiveCamera(45, 640 / 360, 0.1, 100);
        camera.position.set(0, 0, 3);
        const mesh = new THREE.Mesh(
          new THREE.SphereGeometry(1.1, 24, 24),
          new THREE.MeshStandardMaterial({ color: 0xff6633, roughness: 0.25, metalness: 0.3 })
        );
        scene.add(mesh);
        ctx.state.canvas = canvas;
        ctx.state.renderer = renderer;
        ctx.state.scene = scene;
        ctx.state.camera = camera;
        ctx.state.mesh = mesh;
      }
      ctx.state.mesh.rotation.y = ctx.localTime * 1.2;
      ctx.state.renderer.render(ctx.state.scene, ctx.state.camera);
      ctx.root.append(ctx.state.canvas);
    }`,
  });
  assert.equal(good3d.heavy3d, true);
  await smokeTestProgram(good3d);

  const blackCanvas = auditProgram({
    source: `export function render(ctx) {
      if (!ctx.state.canvas) {
        const canvas = document.createElement('canvas');
        canvas.width = 320;
        canvas.height = 180;
        const renderer = ctx.getThreeRenderer(canvas);
        const scene = new ctx.libs.THREE.Scene();
        const camera = new ctx.libs.THREE.PerspectiveCamera(45, 16 / 9, 0.1, 100);
        camera.position.set(0, 0, 5);
        ctx.state.canvas = canvas;
        ctx.state.renderer = renderer;
        ctx.state.scene = scene;
        ctx.state.camera = camera;
      }
      ctx.state.renderer.setClearColor(0x000000, 1);
      ctx.state.renderer.render(ctx.state.scene, ctx.state.camera);
      ctx.root.append(ctx.state.canvas);
    }`,
  });
  assert.equal(blackCanvas.heavy3d, true);
  await assert.rejects(
    () => smokeTestProgram(blackCanvas),
    /blank or pitch-black <canvas>/,
  );
});

test("extractTailwindCandidates fast-skips programs without class/className attributes", () => {
  const pureInline = `export function render(ctx) { const flex = 1; ctx.root.innerHTML = '<div style="display:flex">hi</div>'; }`;
  assert.deepEqual(extractTailwindCandidates([pureInline]), []);
  const withClass = `export function render(ctx) { ctx.root.innerHTML = '<div class="flex bg-accent p-6">hi</div>'; }`;
  assert.ok(extractTailwindCandidates([withClass]).includes("bg-accent"));
});

test("HTML ProgramObject with <div data-video-slot='screen'> renders advancing frames identically in live and shuffled offline export", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rookie-prog-vslot-html-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { file: videoFile, digest } = await generateColorSequenceVideo(dir);
  const source = `export function render() {
    return '<div style="width:100%;height:100%;padding:8px;background:#101010">'
      + '<div data-video-slot="screen" style="width:48px;height:48px;object-fit:cover;overflow:hidden"></div>'
      + '</div>';
  }`;
  const audited = auditProgram({ source });
  const spec = videoSpecSchema.parse({
    family: "video",
    format: 1,
    width: 64,
    height: 64,
    duration_frames: 6,
    background: "#000000",
    fonts: [],
    sample_rate: 48000,
    fps: { num: 30, den: 1 },
    provenance: {
      composition_id: "4d32b964-15c4-4698-9cd8-b44105cc4651",
      composition_version_id: "dfa47897-c356-47e9-a6fb-b0511c29e42a",
      content_digest: HASH,
    },
    tracks: [{
      track_id: "main",
      order: 0,
      role: "main",
      kind: "visual",
      clips: [{
        clip_id: "prog_html",
        scene_id: "s1",
        start_frame: 0,
        end_frame: 6,
        source: null,
        animations: [],
        object: {
          kind: "program",
          object_id: "obj_prog_html",
          source: audited.source,
          sha256: audited.sha256,
          video_slots: [{
            name: "screen",
            url: "colors.mp4",
            digest,
            start_frame: 0,
            playback_rate: 1,
            loop: false,
          }],
          layout: { x: 0, y: 0, width: 64, height: 64 },
          transform: { x: 0, y: 0, scale: 1, rotation: 0, origin: "center" },
          opacity: 1,
        },
      }],
    }],
  });

  const frames = [0, 1, 2, 3, 4, 5];
  const { liveRgb, offRgbShuffled } = await captureLiveAndOffline(dir, spec, videoFile, frames);
  const centers: Array<[number, number, number]> = [];
  for (const f of frames) {
    const live = liveRgb.get(f)!;
    const off = offRgbShuffled.get(f)!;
    const delta = maxChannelDelta(live, off);
    assert.ok(
      delta <= 4,
      `HTML live vs offline pixel delta too high at frame ${f}: ${delta} (live=${rgbAt(live, 64, 32, 32)} off=${rgbAt(off, 64, 32, 32)})`,
    );
    // Border pixel stays dark frame (#101010)
    assert.deepEqual(rgbAt(off, 64, 2, 2), [16, 16, 16]);
    centers.push(rgbAt(off, 64, 32, 32));
  }
  // Verify frames advance cleanly across the 6 distinct color frames (R, G, B, Y, C, M)
  assert.ok(centers[0][0] > 180 && centers[0][1] < 80 && centers[0][2] < 80, `frame 0 should be red, got ${centers[0]}`);
  assert.ok(centers[1][1] > 170 && centers[1][0] < 80 && centers[1][2] < 80, `frame 1 should be green, got ${centers[1]}`);
  assert.ok(centers[2][2] > 180 && centers[2][0] < 80 && centers[2][1] < 100, `frame 2 should be blue, got ${centers[2]}`);
  assert.ok(centers[3][0] > 180 && centers[3][1] > 170 && centers[3][2] < 80, `frame 3 should be yellow, got ${centers[3]}`);
  assert.ok(centers[4][1] > 170 && centers[4][2] > 180 && centers[4][0] < 80, `frame 4 should be cyan, got ${centers[4]}`);
  assert.ok(centers[5][0] > 170 && centers[5][2] > 170 && centers[5][1] < 80, `frame 5 should be magenta, got ${centers[5]}`);
});

test("Unified HTML stage drawing ctx.videos.screen.source onto <canvas> renders advancing frames identically in live and offline export", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rookie-prog-vslot-c2d-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { file: videoFile, digest } = await generateColorSequenceVideo(dir);
  const source = `export function render(ctx) {
    const c = document.createElement("canvas");
    c.width = ctx.width;
    c.height = ctx.height;
    const g = c.getContext("2d");
    g.fillStyle = "#181818";
    g.fillRect(0, 0, ctx.width, ctx.height);
    const v = ctx.videos.screen;
    if (v && v.source) {
      g.drawImage(v.source, 8, 8, 48, 48);
    }
    ctx.root.append(c);
  }`;
  const audited = auditProgram({ source });
  const spec = videoSpecSchema.parse({
    family: "video",
    format: 1,
    width: 64,
    height: 64,
    duration_frames: 6,
    background: "#000000",
    fonts: [],
    sample_rate: 48000,
    fps: { num: 30, den: 1 },
    provenance: {
      composition_id: "4d32b964-15c4-4698-9cd8-b44105cc4651",
      composition_version_id: "dfa47897-c356-47e9-a6fb-b0511c29e42a",
      content_digest: HASH,
    },
    tracks: [{
      track_id: "main",
      order: 0,
      role: "main",
      kind: "visual",
      clips: [{
        clip_id: "prog_c2d",
        scene_id: "s1",
        start_frame: 0,
        end_frame: 6,
        source: null,
        animations: [],
        object: {
          kind: "program",
          object_id: "obj_prog_c2d",
          source: audited.source,
          sha256: audited.sha256,
          video_slots: [{
            name: "screen",
            url: "colors.mp4",
            digest,
            start_frame: 0,
            playback_rate: 1,
            loop: false,
          }],
          layout: { x: 0, y: 0, width: 64, height: 64 },
          transform: { x: 0, y: 0, scale: 1, rotation: 0, origin: "center" },
          opacity: 1,
        },
      }],
    }],
  });

  const frames = [0, 1, 2, 3, 4, 5];
  const { liveRgb, offRgbShuffled } = await captureLiveAndOffline(dir, spec, videoFile, frames);
  const centers: Array<[number, number, number]> = [];
  for (const f of frames) {
    const live = liveRgb.get(f)!;
    const off = offRgbShuffled.get(f)!;
    const delta = maxChannelDelta(live, off);
    assert.ok(
      delta <= 4,
      `Canvas2D live vs offline pixel delta too high at frame ${f}: ${delta} (live=${rgbAt(live, 64, 32, 32)} off=${rgbAt(off, 64, 32, 32)})`,
    );
    assert.deepEqual(rgbAt(off, 64, 2, 2), [24, 24, 24]);
    centers.push(rgbAt(off, 64, 32, 32));
  }
  assert.ok(centers[0][0] > 180 && centers[0][1] < 80, `frame 0 should be red, got ${centers[0]}`);
  assert.ok(centers[1][1] > 170 && centers[1][0] < 80, `frame 1 should be green, got ${centers[1]}`);
  assert.ok(centers[2][2] > 180 && centers[2][0] < 80, `frame 2 should be blue, got ${centers[2]}`);
  assert.ok(centers[5][0] > 170 && centers[5][2] > 170, `frame 5 should be magenta, got ${centers[5]}`);
});

test("ProgramObject with video_slots is never classified as static in frame-state.ts", () => {
  const slotHtml = 'export function render() { return \'<div data-video-slot="screen"></div>\'; }';
  const videosJs = "export function render(ctx) { return String(ctx.videos.screen.url); }";
  assert.equal(isStaticProgramSource(slotHtml), false);
  assert.equal(isStaticProgramSource(videosJs), false);

  const assetPath = "assets/programs/" + "a".repeat(64) + ".mjs";
  const spec = videoSpecSchema.parse({
    family: "video",
    format: 1,
    width: 64,
    height: 64,
    duration_frames: 4,
    background: "#000000",
    fonts: [],
    sample_rate: 48000,
    fps: { num: 30, den: 1 },
    provenance: {
      composition_id: "4d32b964-15c4-4698-9cd8-b44105cc4651",
      composition_version_id: "dfa47897-c356-47e9-a6fb-b0511c29e42a",
      content_digest: HASH,
    },
    tracks: [{
      track_id: "main",
      order: 0,
      role: "main",
      kind: "visual",
      clips: [{
        clip_id: "prog_vslot",
        scene_id: "s1",
        start_frame: 0,
        end_frame: 4,
        source: null,
        animations: [],
        object: {
          kind: "program",
          object_id: "obj_prog_vslot",
          source: "export function render() { return '<div>plain</div>'; }",
          sha256: HASH,
          asset_path: assetPath,
          video_slots: [{
            name: "screen",
            url: "assets/v.mp4",
            digest: HASH,
            start_frame: 0,
            playback_rate: 1,
            loop: false,
          }],
          layout: { x: 0, y: 0, width: 64, height: 64 },
          transform: { x: 0, y: 0, scale: 1, rotation: 0, origin: "center" },
          opacity: 1,
        },
      }],
    }],
  });

  // Even if overrides were identical and staticProgramPaths mistakenly included assetPath,
  // frameReuse MUST return false for any ProgramObject carrying video_slots.
  const reuse = frameReuse(spec, [{ start_frame: 0 }], {}, new Set(), new Set([assetPath]));
  assert.equal(reuse(1), false);
  assert.equal(reuse(2), false);
});

test("real-Chrome smokeTestProgram supports querySelector on innerHTML and flags ctx.state-guarded empty midpoint", async () => {
  const { smokeTestProgram } = await import("./programs/audit");
  // Previously crashed fake DOM because querySelector returned null!
  const good = auditProgram({
    source: `export function render(ctx) {
      ctx.root.innerHTML = '<div id="band" class="flex items-center p-6 bg-accent"><span data-k="0">ok</span></div>';
      const band = ctx.root.querySelector('#band');
      const items = ctx.root.querySelectorAll('[data-k]');
      band.style.opacity = String(0.5 + 0.5 * ctx.localProgress);
      items[0].style.color = '#fff';
    }`,
  });
  await smokeTestProgram(good);

  // Guarding DOM build behind ctx.state renders empty at midpoint because pen.ts provides a fresh root each frame.
  const staleState = auditProgram({
    source: `export function render(ctx) {
      if (!ctx.state.ready) {
        ctx.state.ready = true;
        ctx.root.innerHTML = '<div>only frame 0</div>';
      }
    }`,
  });
  await assert.rejects(
    () => smokeTestProgram(staleState),
    /fresh empty <div> on every frame/,
  );
});

test("offline Tailwind CSS v4 utilities and global theme tokens render exact pixels in headless Chrome", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rookie-prog-tw-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = `export function render(ctx) {
    ctx.root.innerHTML = '<div class="w-full h-full flex items-center justify-center bg-bg p-2">'
      + '<div class="w-full h-full rounded-none bg-accent"></div>'
      + '</div>';
  }`;
  const audited = auditProgram({ source });
  const spec = videoSpecSchema.parse({
    family: "video",
    format: 1,
    width: 64,
    height: 64,
    duration_frames: 2,
    background: "#0B0F16",
    style: {
      preset_id: "custom",
      theme: "dark",
      backdrop_style: "clean",
      canvas_bg: "#0B0F16",
      surface_bg: "#161B26",
      ink: "#F5F5F7",
      secondary_ink: "#9A9AA4",
      line_color: "#2C3444",
      accent: "#FF5A36",
      accent_secondary: "#38BDF8",
      accent_ink: "#FFFFFF",
      accent_text: "#FF5A36",
      card_treatment: "minimal_hairline",
      headline_treatment: "clean",
      heading_weight: 700,
      default_transition: "crossfade",
      caption_style: {
        color: "#FFFFFF",
        background: "#000000",
        weight: 700,
        strokes: [],
        shadows: [],
      },
    },
    fonts: [],
    sample_rate: 48000,
    fps: { num: 30, den: 1 },
    provenance: {
      composition_id: "4d32b964-15c4-4698-9cd8-b44105cc4651",
      composition_version_id: "dfa47897-c356-47e9-a6fb-b0511c29e42a",
      content_digest: HASH,
    },
    tracks: [{
      track_id: "main",
      order: 0,
      role: "main",
      kind: "visual",
      clips: [{
        clip_id: "prog_tw",
        scene_id: "s1",
        start_frame: 0,
        end_frame: 2,
        source: null,
        animations: [],
        object: {
          kind: "program",
          object_id: "obj_prog_tw",
          source,
          sha256: audited.sha256,
          asset_path: "assets/programs/placeholder.mjs",
          layout: { x: 0, y: 0, width: 64, height: 64 },
          transform: { x: 0, y: 0, scale: 1, rotation: 0, origin: "center" },
          opacity: 1,
        },
      }],
    }],
  });
  const bundleDir = path.join(dir, "bundle");
  const scenes = describeRuntimeScenes(spec).map(({ seed: _seed, ...s }) => ({ ...s, scene_digest: HASH }));
  const manifest = await compileRuntimeBundle(spec, bundleDir, {
    mode: "export_offline",
    scenes,
    runtime: { contract_version: 1, runtime_digest: HASH, compiler_digest: HASH, renderer_digest: HASH },
    audioBuses: BUSES,
    resolveAsset: () => { throw new Error("unexpected asset"); },
  });
  const renderer = await createCdpRenderer(bundleDir, manifest, spec);
  t.after(() => renderer.close());
  const shots = new Map<number, Buffer>();
  await renderer.capture([0], (frame, bytes) => { shots.set(frame, bytes); }, { singlePage: true, frameFormat: "png" });
  const png = shots.get(0);
  assert.ok(png);
  const rgb = await pngToRgb(dir, png);
  const center = rgbAt(rgb, 64, 32, 32);
  const edge = rgbAt(rgb, 64, 1, 1);
  // Center is bg-accent (#FF5A36 -> 255, 90, 54); 1px border (p-2 = 8px padding) is bg-bg (#0B0F16 -> 11, 15, 22)!
  assert.ok(Math.abs(center[0] - 255) <= 4 && Math.abs(center[1] - 90) <= 4 && Math.abs(center[2] - 54) <= 4,
    `expected center bg-accent (255,90,54), got ${center.join(",")}`);
  assert.ok(Math.abs(edge[0] - 11) <= 4 && Math.abs(edge[1] - 15) <= 4 && Math.abs(edge[2] - 22) <= 4,
    `expected edge bg-bg (11,15,22), got ${edge.join(",")}`);
});

test("auditProgram auto-wraps bare render(ctx) body while keeping full security audit and digest", () => {
  const bareBody = `
    const root = ctx.root;
    const T = ctx.libs.THREE;
    if (!root) return;
    root.innerHTML = "<div style='color:#fff'>ok</div>";
  `;
  const audited = auditProgram({ source: bareBody });
  assert.equal(audited.needsBodyWrap, true);
  assert.equal(audited.heavy3d, true);
  assert.equal(audited.sha256, createHash("sha256").update(bareBody).digest("hex"));
  const compiled = compileProgram(audited);
  assert.ok(compiled.source.includes("render"));

  // Forbidden API inside bare body is still rejected.
  assert.throws(
    () => auditProgram({ source: `const x = ctx.width; fetch("https://example.com");` }),
    /Unavailable scene API|External URL/,
  );

  // Bare code that does not reference ctx is still rejected.
  assert.throws(
    () => auditProgram({ source: `const x = 42;` }),
    /Export a render\(ctx\) function/,
  );
});
