import { minuteFixture, orbitDiagram } from "./acceptance-fixture";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildRuntimeCsp, iframeToHostMessageSchema, runtimeManifestSchema, type AudioBusGroup } from "@rookie/html-runtime-contract";
import { synthesizeWav } from "@rookie/sound-engine";
import type { VideoSpec } from "@rookie/video-spec";
import { prepareHtmlBundle } from "../video";
import { defaultAudioBuses } from "../video/audio-plan";
import { createPage, launchChrome } from "./cdp";

const spec: VideoSpec = {
  family: "video", format: 1, width: 96, height: 64, background: "#111111", sample_rate: 48000,
  fps: { num: 30, den: 1 }, duration_frames: 4, fonts: [],
  tracks: [{ track_id: "main", kind: "visual", role: "main", order: 0, clips: [{
    scene_id: "opening", clip_id: "subject", start_frame: 0, end_frame: 4, source: null, animations: [],
    object: { object_id: "badge", kind: "shape", shape: "rect", layout: { x: 8, y: 8, width: 72, height: 48 },
      fill: "#22ff22", opacity: 1, stroke: null, stroke_width: 0, corner_radius: 0, path: null,
      transform: { x: 0, y: 0, scale: 1, rotation: 0, origin: "center" } },
  }] }],
  provenance: { composition_id: randomUUID(), composition_version_id: randomUUID(), content_digest: "a".repeat(64) },
};


test("published preview serves the export entry bytes and answers a real sandboxed iframe; /preview still sends MP4", { timeout: 120_000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rookie-live-http-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const portProbe = createServer().listen(0, "127.0.0.1");
  await once(portProbe, "listening");
  const port = (portProbe.address() as AddressInfo).port;
  await new Promise<void>(resolve => portProbe.close(() => resolve()));
  const base = "http://127.0.0.1:" + port;
  let stderr = "";
  const startService = () => {
    const server = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
      cwd: fileURLToPath(new URL("../../", import.meta.url)),
      env: { ...process.env, TMPDIR: dir, RENDER_PORT: String(port), ROOKIE_PREVIEW_MEDIA_ORIGINS: "", ROOKIE_PREVIEW_PARENT_ORIGIN: "" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const exited = once(server, "close");
    server.stderr.setEncoding("utf8").on("data", data => { stderr += data; });
    const ready = Promise.race([once(server.stdout, "data"), exited.then(() => { throw new Error("Preview service exited: " + stderr); })]);
    return { ready, async close() { server.kill(); await exited; } };
  };
  let service = startService();
  t.after(() => service.close());
  await service.ready;
  const post = (route: string, body = spec, engine = "html", audio_buses?: AudioBusGroup[]) => fetch(base + route, { method: "POST",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ spec: body, engine, audio_buses }) });
  const roughSpec = structuredClone(spec);
  const shape = roughSpec.tracks[0].clips[0].object;
  assert.equal(shape.kind, "shape");
  if (shape.kind === "shape") shape.rough = { seed: 1, roughness: 1, bowing: 1 };
  const roughBundle = await post("/runtime-bundle", roughSpec);
  assert.equal(roughBundle.status, 201, await roughBundle.clone().text());

  const published = await post("/runtime-bundle");
  assert.equal(published.status, 201, await published.clone().text() + stderr);
  assert.equal(published.headers.get("cache-control"), "no-store");
  assert.equal(published.headers.get("content-security-policy"), buildRuntimeCsp("preview_live"));
  const { entry_url, manifest_url, manifest: inlineManifest, audio_events } = await published.json();
  const manifest = runtimeManifestSchema.parse(inlineManifest);
  assert.deepEqual(manifest, await (await fetch(base + manifest_url)).json());
  assert.deepEqual(audio_events, []);
  assert.equal(manifest.mode, "preview_live");
  const entry = await fetch(base + entry_url);
  const bytes = Buffer.from(await entry.arrayBuffer());
  assert.equal(entry.headers.get("Content-Security-Policy"), buildRuntimeCsp("preview_live"));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), manifest.assets.find(a => a.path === manifest.entry)?.sha256);
  const output = path.join(dir, "export");
  await prepareHtmlBundle(spec, output, { mode: "export_offline", parentOrigin: "" });
  const sha = (data: Buffer) => createHash("sha256").update(data).digest("hex");
  assert.equal(sha(bytes), sha(await fs.readFile(path.join(output, "index.html"))), "live and offline entry bytes");
  const withSound = structuredClone(spec);
  const wav = Buffer.from(synthesizeWav({ recipeId: "impact", seed: 1 }).wav);
  const digest = sha(wav);
  withSound.tracks.push({ track_id: "fx", kind: "audio", role: "sfx", order: 1, clips: [{
    clip_id: "opening-fx", scene_id: null, start_frame: 1, end_frame: 4, animations: [],
    source: { url: "data:audio/wav;base64," + wav.toString("base64"), digest, start_frame: 0, end_frame: 3 },
    object: { object_id: "impact", kind: "audio", gain_db: -3 },
  }] });
  await t.test("sample a full minute at 60 fps with independent sound metering", async t => {
    const minute = structuredClone(withSound);
    minute.fps.num = 60;
    minute.duration_frames = minute.tracks[0].clips[0].end_frame = 3600;
    const frames = [0, 900, 1800, 2700, 3599];
    const start = performance.now();
    const response = await fetch(base + "/preview-frames", {method: "POST",
      headers: {"Content-Type": "application/json"}, body: JSON.stringify({spec: minute, frames})});
    assert.equal(response.status, 200, response.ok ? undefined : await response.text() + stderr);
    const review = await response.json();
    assert.deepEqual(review.frames.map((shot: {frame: number}) => shot.frame), frames);
    for (const shot of review.frames) assert.equal(Buffer.from(shot.png, "base64").toString("ascii", 1, 4), "PNG");
    assert.ok(review.audio.buses.sfx.peak_dbfs < 0 && review.audio.buses.sfx.peak_dbfs !== null);
    assert.equal(review.audio.buses.voice.peak_dbfs, null);
    assert.deepEqual(review.audio.masking, []);
    t.diagnostic(`60 s / 60 fps sampled in ${Math.round(performance.now() - start)} ms`);
  });
  await t.test("review a minute of camera footage, graphics and four overlapping audio buses", async t => {
    const fixture = await minuteFixture(dir);
    try {
      // The initial page paints the camera at frame zero although the first requested sample is later.
      const camera = fixture.spec.tracks.flatMap(track => track.clips).find(clip => clip.clip_id === "camera")!;
      camera.start_frame = 0;
      camera.end_frame = 120;
      camera.scene_id = "s0";
      const frames = [37, 163, 337, 720, 1320, 1799];
      const voice = fixture.spec.tracks.find(track => track.role === "voice")!.clips[0];
      const music = fixture.spec.tracks.find(track => track.role === "music")!.clips[0];
      assert.ok(voice.object.kind === "audio" && music.object.kind === "audio");
      voice.object.gain_db = -18;
      music.object.gain_db = 6;
      const start = performance.now();
      const response = await fetch(base + "/preview-frames", { method: "POST",
        headers: {"Content-Type": "application/json"}, body: JSON.stringify({spec: fixture.spec, frames}) });
      assert.equal(response.status, 200, response.ok ? undefined : await response.text() + stderr);
      const review = await response.json();
      const elapsed = Math.round(performance.now() - start);
      assert.deepEqual(review.frames.map((shot: {frame: number}) => shot.frame), frames);
      for (const bus of ["voice", "music", "sfx", "foley"]) {
        assert.ok(Number.isFinite(review.audio.buses[bus].peak_dbfs), bus);
      }
      assert.ok(review.audio.masking.some((row: {bus: string}) => row.bus === "music"));
      t.diagnostic(`60 s / 1080p mixed media, six frames and four buses in ${elapsed} ms`);
    } finally { await fixture.close(); }
  });
  const sounded = await post("/runtime-bundle", withSound);
  assert.equal(sounded.status, 201, await sounded.clone().text());
  const soundedBundle = await sounded.json();
  assert.deepEqual(soundedBundle.audio_events, [{
    bus: "sfx", source_sha256: digest, start_sample: 1600, duration_samples: 4800,
    source_in_sample: 0, source_out_sample: 4800, gain_db: -3, fade_in_samples: 0, fade_out_samples: 0, ducking: false,
  }]);
  const soundAsset = runtimeManifestSchema.parse(soundedBundle.manifest).assets.find(a => a.sha256 === digest);
  assert.ok(soundAsset);
  const soundBytes = await fetch(new URL(soundAsset.path, base + soundedBundle.entry_url));
  assert.equal(soundBytes.headers.get("content-type"), "audio/wav");
  assert.equal(sha(Buffer.from(await soundBytes.arrayBuffer())), digest);
  const fxBuses: AudioBusGroup[] = defaultAudioBuses.map(({bus}) => ({
    bus, fx_chain: {version: 1, nodes: [{type: "volume", params: {volume: 0.8}}]},
  }));
  const cache = path.join(dir, "repurposer-four-bus-audio");
  await t.test("pitch-changing rate stays live with its source and bus effects", async () => {
    const live = structuredClone(withSound);
    const clip = live.tracks[1].clips[0];
    clip.playback_rate = 2;
    clip.preserve_pitch = false;
    clip.source!.end_frame = 6;
    const res = await post("/runtime-bundle", live, "html", fxBuses);
    assert.equal(res.status, 201, await res.clone().text());
    const preview = await res.json();
    assert.deepEqual(preview.audio_events, [{ ...soundedBundle.audio_events[0], source_out_sample: 9600,
      playback_rate: 2, preserve_pitch: false }]);
    assert.deepEqual(preview.manifest.audio_buses, fxBuses);
    await assert.rejects(fs.stat(cache), {code: "ENOENT"});
  });
  for (const name of ["time curve", "pitch-preserving rate", "sidechain ducking"] as const) {
    await t.test(name + " publishes one dry full-length mix with verified bytes", async () => {
      const complex = structuredClone(withSound);
      const soundTrack = complex.tracks[1], clip = soundTrack.clips[0];
      if (name === "time curve") {
        clip.source_time_curve = [{out_frame: 0, source_ticks: 0}, {out_frame: 1, source_ticks: 1500},
          {out_frame: 3, source_ticks: 9000}];
      } else if (name === "pitch-preserving rate") {
        clip.playback_rate = 2;
        clip.source!.end_frame = 6;
      } else {
        soundTrack.role = "voice";
        complex.tracks.push({...soundTrack, track_id: "music", role: "music", order: 2, clips: [{
          ...clip, clip_id: "bed", object: {...clip.object, object_id: "bed"},
        }]});
      }
      const res = await post("/runtime-bundle", complex, "html", fxBuses);
      assert.equal(res.status, 201, await res.clone().text() + stderr);
      const preview = await res.json();
      const mixed = runtimeManifestSchema.parse(preview.manifest);
      assert.deepEqual(mixed.audio_buses, defaultAudioBuses);
      const [event] = preview.audio_events;
      assert.deepEqual(preview.audio_events, [{bus: "sfx", source_sha256: event.source_sha256, start_sample: 0,
        duration_samples: 6400, source_in_sample: 0, source_out_sample: 6400, gain_db: 0,
        fade_in_samples: 0, fade_out_samples: 0, ducking: false}]);
      assert.notEqual(event.source_sha256, digest);
      const asset = mixed.assets.find(a => a.sha256 === event.source_sha256);
      assert.ok(asset);
      const resAudio = await fetch(new URL(asset.path, base + preview.entry_url));
      assert.equal(resAudio.headers.get("content-type"), "audio/mp4");
      assert.equal(sha(Buffer.from(await resAudio.arrayBuffer())), event.source_sha256);
      const file = path.join(dir, "repurposer-runtime-bundles", preview.manifest_url.split("/")[2], "manifest.json");
      assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), mixed);
      assert.deepEqual(await (await fetch(base + preview.manifest_url)).json(), mixed);
      if (name === "time curve") {
        const [key] = await fs.readdir(cache);
        const cacheFile = path.join(cache, key, "audio.m4a");
        const cold = await fs.stat(cacheFile);
        const repeat = await post("/runtime-bundle", complex, "html", fxBuses);
        assert.equal(repeat.status, 201, await repeat.clone().text());
        assert.deepEqual((await repeat.json()).audio_events, preview.audio_events);
        const warm = await fs.stat(cacheFile);
        assert.deepEqual([warm.ino, warm.mtimeMs], [cold.ino, cold.mtimeMs]);
      }
    });
  }
  await service.close();
  service = startService();
  await service.ready;
  assert.equal((await fetch(base + entry_url)).status, 200, "published URL survives a service restart");
  const prefix = entry_url.slice(0, -manifest.entry.length);
  assert.equal((await fetch(base + prefix + "assets/absent.js")).status, 404);
  assert.equal((await fetch(base + prefix + "ready")).status, 404);
  assert.equal((await fetch(base + entry_url, { method: "POST" })).status, 405);
  const unsafe = structuredClone(spec);
  unsafe.fonts = [{ font_id: "unsafe", digest: "a".repeat(64), font_set_digest: "b".repeat(64),
    family: "Unsafe", weight: 400, format: "opentype", url: "https://not-authorized.invalid/font.woff2" }];
  const denied = await post("/runtime-bundle", unsafe);
  assert.equal(denied.status, 422, await denied.clone().text());
  assert.equal((await denied.json() as { code: string }).code, "DISALLOWED_PREVIEW_SOURCE");
  const diagram = orbitDiagram("opening");
  const audit = await fetch(base + "/audit-scene-program", {method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({kind:"svg",source:diagram.params.source})});
  assert.deepEqual(await audit.json(), {sha256:diagram.sha256});
  const submitted = await post("/runtime-bundle", {...spec,scene_programs:[diagram],provenance:{
    ...spec.provenance,content_digest:"d".repeat(64),composition_version_id:randomUUID()}});
  assert.equal(submitted.status,201,await submitted.clone().text());
  const dynamic = await submitted.json();
  const entryText = await (await fetch(base + dynamic.entry_url)).text();
  const executable = entryText.match(/<script>([\s\S]+)<\/script><\/body>/)?.[1];
  assert.ok(executable);
  const hash = createHash("sha256").update(executable).digest("base64");
  assert.ok(entryText.includes(`content="script-src 'sha256-${hash}'"`));
  const raw = await fetch(new URL(dynamic.manifest.scenes[0].program.asset_path, base + dynamic.entry_url));
  assert.equal(raw.headers.get("content-type"),"application/octet-stream");
  assert.equal(sha(await raw.arrayBuffer().then(Buffer.from)),dynamic.manifest.scenes[0].program.sha256);
  // A single-origin frontend reverse proxy leaves the sandboxed child with an opaque origin.
  const host = createServer(async (req, res) => {
    if (req.url === "/layout-timeout") {
      res.writeHead(200, { "Content-Type": "text/html" }).end(`<!doctype html><script>
        const messages = [];
        const handshake = new Promise(resolve => {
          addEventListener("message", e => {
            if (e.source !== document.querySelector("iframe").contentWindow || e.origin !== location.origin || e.data.type !== "ready") return;
            messages.push(e.data);
            resolve();
          });
        });
        const load = new Promise(resolve => window.frameLoaded = resolve);
        window.__ROOKIE_RUNTIME__ = {ready: load.then(async () => {
          const frame = document.querySelector("iframe"), runtime = frame.contentWindow.__ROOKIE_RUNTIME__;
          window.firstAttempt = await runtime.ready.then(() => "ready", error => error.message);
          window.messagesWhileCollapsed = messages.length;
          frame.style.width = "144px";
          frame.style.height = "96px";
          await Promise.all([runtime.ready, handshake]);
          await runtime.seek(2);
          window.recoveredHit = runtime.hitTest({x:.5, y:.5});
          window.readyCount = () => messages.length;
        })};
      </script><iframe style="width:0;height:0;border:0" onload="frameLoaded()" src="${entry_url}"></iframe>`);
      return;
    }
    const diagramPage = req.url === "/diagram";
    const iframeVersion = diagramPage ? dynamic.manifest.provenance : manifest.provenance;
    const collapsed = req.url === "/collapsed";
    if (req.url !== "/" && !collapsed && !diagramPage) {
      const resource = await fetch(base + req.url);
      res.writeHead(resource.status, Object.fromEntries(resource.headers)).end(Buffer.from(await resource.arrayBuffer()));
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html" }).end(`<!doctype html><script>
      const messages = [], sizes = [];
      const version = {channel:"rookie-runtime-v1",version_id:${JSON.stringify(iframeVersion.version_id)},content_digest:${JSON.stringify(iframeVersion.content_digest)}};
      const ask = data => document.querySelector("iframe").contentWindow.postMessage({...version,...data}, "*");
      const ready = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("No ready/seeked/box_result from the iframe: " + JSON.stringify(messages))), 15000);
        addEventListener("message", e => {
          const iframe = document.querySelector("iframe"), m = e.data;
          if (e.source !== iframe.contentWindow || e.origin !== "null" || m.channel !== "rookie-runtime-v1") return;
          messages.push(m);
          sizes.push([iframe.clientWidth, iframe.clientHeight]);
          if (m.type === "error" && m.request_id === "collapsed") {
            iframe.style.width = "192px";
            iframe.style.height = "128px";
          }
          if (m.type === "ready") ask({type:"seek",request_id:"jump",frame:${diagramPage ? 0 : 2}});
          if (m.type === "seeked" && ${diagramPage}) ask({type:"hit_test",request_id:"point",point:{x:0.6,y:0.8}});
          else if (m.type === "seeked" || m.type === "hit_result") ask({type:"hit_test_box",request_id:"selection",box:{x:0,y:0,width:1,height:1}});
          if (m.type === "box_result") { clearTimeout(timer); resolve(); }
        });
      });
      window.__ROOKIE_RUNTIME__ = {ready};
      window.readReplies = () => messages;
      window.readSizes = () => sizes;
      window.probeCollapsed = () => ask({type:"hit_test_box",request_id:"collapsed",box:{x:0,y:0,width:1,height:1}});
    </script><iframe ${collapsed ? 'style="width:0;height:0;border:0" onload="probeCollapsed()"' : ''} sandbox="allow-scripts" src="${diagramPage ? dynamic.entry_url : entry_url}"></iframe>`);
  }).listen(0, "127.0.0.1");
  await once(host, "listening");
  t.after(() => new Promise<void>(resolve => host.close(() => resolve())));
  const chrome = await launchChrome(path.join(dir, "profile"));
  try {
    const page = await createPage(chrome.endpoint, "http://127.0.0.1:" + (host.address() as AddressInfo).port + "/", 320, 240, "");
    try {
      const replies = (await page.evaluate<unknown[]>("readReplies()")).map(m => iframeToHostMessageSchema.parse(m));
      assert.deepEqual(replies.map(m => m.type), ["ready", "seeked", "box_result"]);
      for (const msg of replies) assert.equal(msg.version_id, spec.provenance.composition_version_id);
      assert.ok(replies[1].type === "seeked" && replies[1].request_id === "jump" && replies[1].frame === 2);
      assert.ok(replies[2].type === "box_result" && replies[2].request_id === "selection");
      assert.deepEqual(replies[2].hits.map(h => [h.scene_id, h.clip_id, h.object_id]), [["opening", "subject", "badge"]]);
    } finally { await page.close(); }
    await t.test("authored SVG is selectable on the first live frame", async () => {
      const page = await createPage(chrome.endpoint, "http://127.0.0.1:" + (host.address() as AddressInfo).port + "/diagram", 320,240,"");
      try {
        const replies = (await page.evaluate<unknown[]>("readReplies()")).map(m => iframeToHostMessageSchema.parse(m));
        assert.deepEqual(replies.map(m=>m.type),["ready","seeked","hit_result","box_result"]);
        assert.ok(replies[1].type === "seeked" && replies[1].frame === 0);
        assert.ok(replies[2].type === "hit_result" && replies[2].hit?.object_id === "opening:program");
        assert.ok(replies[3].type === "box_result" && replies[3].hits.some(h=>h.object_kind === "program"));
      } finally { await page.close(); }
    });
    for (const kind of ["html","canvas2d","webgl"]) {
      await t.test(kind + " overlays retain the main clip through transparent pixels", async () => {
        const operation = kind === "webgl" ? `const gl=root.getContext("webgl2"); gl.enable(gl.SCISSOR_TEST);
          gl.scissor(32,14,32,38);gl.clearColor(1,.4,0,1);gl.clear(gl.COLOR_BUFFER_BIT)`
          : kind === "canvas2d" ? 'root.fillStyle="#ff6600";root.fillRect(32,12,32,38)'
          : `root.innerHTML='<div style="position:absolute;left:32px;top:12px;width:32px;height:38px;background:#ff6600"></div>'`;
        const source = "export function render({root}){" + operation + ";}";
        const bundle = await post("/runtime-bundle",{...spec,scene_programs:[{scene_id:"opening",
          module:"authored-"+kind, params:{source}, sha256:sha(Buffer.from(source))}]});
        assert.equal(bundle.status,201,await bundle.clone().text());
        const published = await bundle.json();
        const page = await createPage(chrome.endpoint,base+published.entry_url,96,64,"");
        try {
          assert.equal(await page.evaluate('window.__ROOKIE_RUNTIME__.hitTest({x:.5,y:.5}).object_kind'),"program");
          assert.equal(await page.evaluate('window.__ROOKIE_RUNTIME__.hitTest({x:.2,y:.5}).clip_id'),"subject");
        } finally { await page.close(); }
      });
    }
    await t.test("a zero-size iframe waits for layout and answers the next seek and selection", async () => {
      const url = "http://127.0.0.1:" + (host.address() as AddressInfo).port + "/collapsed";
      const page = await createPage(chrome.endpoint, url, 320, 240, "");
      try {
        const messages = (await page.evaluate<unknown[]>("readReplies()")).map(m => iframeToHostMessageSchema.parse(m));
        assert.deepEqual(messages.map(m => m.type), ["error", "ready", "seeked", "box_result"]);
        assert.ok(messages[0].type === "error" && messages[0].request_id === "collapsed" && messages[0].code === "runtime_error");
        assert.deepEqual(await page.evaluate("readSizes()"), [[0, 0], [192, 128], [192, 128], [192, 128]]);
        assert.ok(messages[2].type === "seeked" && messages[2].frame === 2);
        assert.ok(messages[3].type === "box_result" && messages[3].request_id === "selection");
        const [hit] = messages[3].hits;
        assert.equal(hit.clip_id, "subject");
        assert.equal(hit.object_id, "badge");
        assert.deepEqual(hit.bbox, {x: 8 / 96, y: 8 / 64, width: 72 / 96, height: 48 / 64});
      } finally { await page.close(); }
    });
    await t.test("a persistent zero-size preview rejects its readiness promise and recovers on a later read", async () => {
      const url = "http://127.0.0.1:" + (host.address() as AddressInfo).port + "/layout-timeout";
      const page = await createPage(chrome.endpoint, url, 320, 240, "");
      try {
        assert.equal(await page.evaluate("firstAttempt"), "Runtime viewport has no measurable layout");
        assert.equal(await page.evaluate("messagesWhileCollapsed"), 0);
        assert.equal(await page.evaluate("recoveredHit.object_id"), "badge");
        assert.equal(await page.evaluate("readyCount()"), 1);
      } finally { await page.close(); }
    });
  } finally { await chrome.close(); }
  const preview = await post("/preview");
  assert.equal(preview.status, 200, preview.ok ? undefined : await preview.text() + stderr);
  assert.equal(preview.headers.get("Content-Type"), "video/mp4");
  assert.equal(Buffer.from(await preview.arrayBuffer()).toString("ascii", 4, 8), "ftyp");
  t.diagnostic(`/runtime-bundle 201, sandbox origin=null, ready → seeked(2) → box_result(opening/subject/badge); /preview 200 video/mp4. Entry SHA-256 ${createHash("sha256").update(bytes).digest("hex")}`);
});

test("only the entry and reviewed programs receive active document or script MIME types", async t => {
  const { bundleHandler } = await import("./bundle-server");
  const { programs } = await import("./programs/registry");
  const approved = programs[0];
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rookie-asset-types-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dir, "assets/programs"), { recursive: true });
  const contents = new Map([
    ["index.html", Buffer.from("<!doctype html><title>Entry</title>")],
    ["assets/from-upload.html", Buffer.from("HTML file from a source")],
    ["assets/from-upload.js", Buffer.from("JavaScript file from a source")],
    ["assets/image.svg", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><circle r="3"/></svg>')],
    [approved.asset_path, approved.source],
  ]);
  const assets = [];
  for (const [name, bytes] of contents) {
    await fs.writeFile(path.join(dir, name), bytes);
    assets.push({ path: name, sha256: createHash("sha256").update(bytes).digest("hex") });
  }
  const manifest = runtimeManifestSchema.parse({ contract_version: 1, mode: "preview_live", entry: "index.html",
    provenance: { composition_id: randomUUID(), version_id: randomUUID(), content_digest: "a".repeat(64), runtime_digest: "b".repeat(64) },
    output: { width: 8, height: 8, fps: { num: 30, den: 1 }, timebase: 90000 }, duration_frames: 1, assets,
    scenes: [{ start_frame: 0, end_frame: 1, scene_id: "one", scene_digest: "c".repeat(64), heavy_3d: false,
      program: { kind: approved.kind, asset_path: approved.asset_path, sha256: approved.sha256, params: {} } }],
    audio_buses: ["voice", "music", "sfx", "foley"].map(bus => ({ bus, fx_chain: { nodes: [], version: 1 } })),
  });
  const service = createServer(await bundleHandler(dir, manifest)).listen(0, "127.0.0.1");
  await once(service, "listening");
  t.after(() => new Promise<void>(resolve => { service.close(() => resolve()); service.closeAllConnections(); }));
  const origin = "http://127.0.0.1:" + (service.address() as AddressInfo).port;
  for (const [name, type] of [["index.html", "text/html; charset=utf-8"], [approved.asset_path, "text/javascript"],
    ["assets/from-upload.html", "application/octet-stream"], ["assets/from-upload.js", "application/octet-stream"],
    ["assets/image.svg", "image/svg+xml"]]) {
    const response = await fetch(origin + "/" + name, { method: "HEAD" });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), type);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
    assert.equal(response.headers.get("content-security-policy"), buildRuntimeCsp("preview_live") + (name === "index.html" ? "" : "; sandbox"));
  }
  const ordinary = assets.find(a => a.path === "assets/from-upload.js")!;
  manifest.scenes[0].program = { asset_path: ordinary.path, sha256: ordinary.sha256, kind: approved.kind, params: {} };
  await assert.rejects(bundleHandler(dir, manifest), /Unregistered scene program/);
});
