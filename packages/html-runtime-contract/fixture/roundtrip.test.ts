import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createHash, createHmac, createPublicKey, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import type { RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { audioBusGroupSchema, buildRuntimeCsp, hitResultSchema, runtimeManifestSchema } from "../src/index";

const file = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const manifest = runtimeManifestSchema.parse(JSON.parse(readFileSync(file("manifest.json"), "utf8")));
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
// Resolve the fixture's compiled import from verified package bytes before mounting
// either document. Offline script execution needs no URL, fetch or relaxed CSP.
const assets = new Map(manifest.assets.map(a => {
  const bytes = readFileSync(file(a.path));
  assert.equal(sha(bytes), a.sha256, a.path);
  return [a.path, bytes.toString("utf8")];
}));
const program = {asset_path:"motion.js", params:{fill:"#256966",accent:"#ffbc80",step:3}};
const entry = assets.get(manifest.entry)!;
const binding = 'import { draw } from "./' + program.asset_path + '";';
assert.ok(entry.includes(binding), "fixture imports its pinned drawing");
const html = entry.replace(binding, () => assets.get(program.asset_path)!);
const pin = JSON.parse(readFileSync(file("../../../docs/experiments/mg-render/boundary/evidence/manifest.json"), "utf8")).binary_sha256.chromium;
const chrome = process.env.ROOKIE_CHROME || file("../../../scratch/html-contract-verification/chrome-headless-shell-mac-arm64/chrome-headless-shell");
const readBuses = `Array.from(document.querySelectorAll("rookie-audio-group"), el => ({
  bus: el.id, fx_chain: JSON.parse(el.getAttribute("data-fx-chain"))
}))`;
const deadline = 12_000;

async function browser(t: TestContext, dir: string, certPin: string) {
  assert.equal(sha(readFileSync(chrome)), pin, "chrome-headless-shell must match the repository replay pin");
  const child = spawn(chrome, ["--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0",
    "--user-data-dir=" + join(dir, "chrome"), "--disable-background-networking", "--disable-extensions",
    "--no-first-run", "--force-device-scale-factor=1", "--force-color-profile=srgb",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "--ignore-certificate-errors-spki-list=" + certPin,
    "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const closed = once(child, "exit");
  t.after(async () => { if (child.exitCode === null) child.kill(); await closed });
  const lines = createInterface({ input: child.stderr });
  for await (const line of lines) {
    const endpoint = line.match(/DevTools listening on (ws:\/\/[^/]+)/);
    if (endpoint) {
      lines.close();
      child.stderr.resume();
      return endpoint[1].replace("ws:", "http:");
    }
  }
  throw new Error("Chrome exited before opening CDP");
}

// Only the CDP wire is dynamically typed. Runtime messages go through the shipped schemas.
type EventBody = Record<string, any>;
async function page(t: TestContext, endpoint: string) {
  const response = await fetch(endpoint + "/json/new?about:blank", { method: "PUT" });
  assert.equal(response.status, 200);
  const ws = new WebSocket((await response.json()).webSocketDebuggerUrl);
  await once(ws, "open");
  t.after(() => ws.close());
  let id = 0;
  const listeners = new Map<string, Set<(x: EventBody) => void>>();
  const replies = new Map<number, (message: EventBody) => void>();
  ws.onmessage = e => {
    const m = JSON.parse(String(e.data));
    if (m.id) replies.get(m.id)?.(m);
    else listeners.get(m.method)?.forEach(f => f(m.params));
  };
  function send(method: string, params: EventBody = {}): Promise<EventBody> {
    const key = ++id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { replies.delete(key); reject(new Error("CDP timeout: " + method)) }, deadline);
      replies.set(key, m => {
        clearTimeout(timer); replies.delete(key);
        if (m.error) reject(new Error(method + ": " + m.error.message));
        else resolve(m.result);
      });
      ws.send(JSON.stringify({ id: key, method, params }));
    });
  }
  function on(name: string, fn: (x: EventBody) => void) {
    const set = listeners.get(name) ?? new Set();
    set.add(fn); listeners.set(name, set);
    return () => set.delete(fn);
  }
  const requests: string[] = [];
  const contexts = new Map<string, number>();
  on("Network.requestWillBeSent", m => requests.push(m.request.url));
  on("Network.webSocketCreated", m => requests.push(m.url));
  on("Runtime.executionContextCreated", ({ context }) => {
    if (context.auxData?.isDefault) contexts.set(context.auxData.frameId, context.id);
  });
  await Promise.all([send("Page.enable"), send("Runtime.enable"), send("Network.enable"),
    send("Emulation.setDeviceMetricsOverride", { width: 320, height: 180, deviceScaleFactor: 1, mobile: false })]);
  async function navigate(url: string) {
    const loaded = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { off(); reject(new Error("document load timed out")) }, deadline);
      const off = on("Page.loadEventFired", () => { clearTimeout(timer); off(); resolve() });
    });
    const [r] = await Promise.all([send("Page.navigate", { url }), loaded]);
    assert.equal(r.errorText, undefined);
  }
  async function evaluate<T>(expression: string, contextId?: number): Promise<T> {
    const r = await send("Runtime.evaluate", { expression, contextId, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value as T;
  }
  return { send, navigate, evaluate, requests, contexts };
}
type Page = Awaited<ReturnType<typeof page>>;

async function captureRgb(p: Page) {
  const shot = await p.send("Page.captureScreenshot", { format: "png", fromSurface: true });
  // Decode lossless screenshot bytes in a detached canvas. Do not hash PNG containers or DOM state.
  const rgb = await p.evaluate<string>(`(async () => {
    const png = Uint8Array.from(atob(` + JSON.stringify(shot.data) + `), c => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([png], {type:"image/png"}));
    const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
    ctx.drawImage(bitmap, 0, 0); bitmap.close();
    const rgba = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height).data;
    let binary = "";
    for (let i=0; i<rgba.length; i+=4) binary += String.fromCharCode(rgba[i], rgba[i+1], rgba[i+2]);
    return btoa(binary);
  })()`);
  const bytes = Buffer.from(rgb, "base64");
  assert.equal(bytes.length, manifest.output.width * manifest.output.height * 3);
  return bytes;
}
async function programPixels(p: Page, contextId?: number) {
  const rgba = await p.evaluate<string>(`(() => {
    const c = document.getElementById("tile");
    const pixels = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    return btoa(String.fromCharCode(...pixels));
  })()`, contextId);
  return sha(Buffer.from(rgba, "base64"));
}

async function offline(t: TestContext, endpoint: string) {
  const surfaces = new Map<number, string>();
  const sample = [89, 0, 44, 45, 13];
  const expected = new Map<number, Buffer>();
  for (const sequential of [true, false]) {
    const p = await page(t, endpoint);
    await p.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    // data: has no response headers. Install the verified bundle's CSP before its first element.
    const tag = '<meta http-equiv="Content-Security-Policy" content="' + buildRuntimeCsp("export_offline") + '">';
    await p.navigate("data:text/html;base64," + Buffer.from(html.replace("<head>", "<head>" + tag)).toString("base64"));
    await p.evaluate("window.__ROOKIE_RUNTIME__.ready");
    const buses = await p.evaluate<unknown[]>(readBuses);
    assert.deepEqual(await p.evaluate("JSON.parse(document.querySelector('[data-scene-id=motion]').dataset.programParams)"), program.params);
    assert.deepEqual(buses.map(b => audioBusGroupSchema.parse(b)), manifest.audio_buses);
    const order = sequential ? Array.from({ length: manifest.duration_frames }, (_, i) => i) : sample;
    for (const frame of order) {
      await p.evaluate("window.__ROOKIE_RUNTIME__.seek(" + frame + ")");
      if (!sample.includes(frame)) continue;
      if (frame >= manifest.scenes[1].start_frame) {
        const surface = await programPixels(p);
        if (sequential) surfaces.set(frame, surface);
        else assert.equal(surface, surfaces.get(frame));
      }
      const pixels = await captureRgb(p);
      if (sequential) { expected.set(frame, pixels); continue }
      const reference = expected.get(frame)!;
      const mae = pixels.reduce((sum, v, i) => sum + Math.abs(v - reference[i]), 0) / pixels.length;
      assert.equal(mae, 0);
      assert.equal(sha(pixels), sha(reference));
      t.diagnostic("frame=" + frame + " RGB8 sha256=" + sha(pixels) + " MAE=" + mae);
    }
    assert.deepEqual(p.requests.filter(url => /^(https?|wss?):/.test(url)), []);
  }
  assert.equal(new Set([...expected.values()].map(sha)).size, sample.length);
  assert.equal(new Set(surfaces.values()).size, 2);
  t.diagnostic("offline: 90 sequential seeks / 5 random seeks; network requests=0");
  return surfaces;
}

function wav() {
  const samples = 800;
  const b = Buffer.alloc(44 + samples * 2);
  b.write("RIFF"); b.writeUInt32LE(b.length - 8, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(samples * 2, 40);
  return b;
}
// This is the host side of the protocol, running inside the real top-level document.
const hostScript = `
const expected = MANIFEST.provenance;
const channel = "rookie-runtime-v1";
const child = document.createElement("iframe");
child.setAttribute("sandbox", "allow-scripts");
child.width = 320; child.height = 180;
const traffic = [], rejected = {source:0, identity:0}, pending = new Map();
let markReady;
const ready = new Promise(resolve => { markReady = resolve });
addEventListener("message", e => {
  if (e.source !== child.contentWindow || e.origin !== "null") { rejected.source++; return }
  const parsed = Contract.iframeToHostMessageSchema.safeParse(e.data);
  if (!parsed.success) return;
  const m = parsed.data;
  try { Contract.assertRuntimeMessageMatchesVersion(m, expected) }
  catch { rejected.identity++; return }
  traffic.push(m);
  if (m.type === "ready") { markReady(); return }
  const done = pending.get(m.request_id);
  if (done) { pending.delete(m.request_id); done(m) }
});
let counter = 0;
function outgoing(fields) {
  return Contract.hostToIframeMessageSchema.parse({channel, version_id:expected.version_id,
    content_digest:expected.content_digest, request_id:String(++counter), ...fields});
}
function command(fields) {
  const m = outgoing(fields);
  const reply = new Promise(resolve => pending.set(m.request_id, resolve));
  child.contentWindow.postMessage(m, "*");
  return reply;
}
child.src = "/fixture";
document.body.append(child);
`;

test("pinned Chrome: offline pixels, opaque iframe protocol, CSP media and four audio buses",
  { timeout: 75_000 }, async t => {
    const dir = mkdtempSync(join(tmpdir(), "rookie-v1-"));
    // Remove the temporary profile after the browser has stopped.
    try {
      const keyFile = join(dir, "key.pem"), certFile = join(dir, "cert.pem");
      execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
        "-keyout", keyFile, "-out", certFile, "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"],
        { stdio: "pipe" });
      const tls = { key: readFileSync(keyFile), cert: readFileSync(certFile) };
      const spki = createPublicKey(tls.cert).export({ type: "spki", format: "der" });
      const endpoint = await browser(t, dir, createHash("sha256").update(spki).digest("base64"));
      t.diagnostic("chrome-headless-shell " + execFileSync(chrome, ["--version"], { encoding: "utf8" }).trim() + " sha256=" + pin);
      const surfaces = await offline(t, endpoint);

      async function serve(handler: RequestListener) {
        const server = createServer(tls, handler);
        server.listen(0, "127.0.0.1"); await once(server, "listening");
        t.after(async () => {
          const closed = once(server, "close");
          server.close(); server.closeAllConnections(); await closed;
        });
        return "https://127.0.0.1:" + (server.address() as AddressInfo).port;
      }
      const secret = randomBytes(32);
      const sign = (expires: string) => createHmac("sha256", secret).update("/clip.wav|" + expires).digest("hex");
      const expires = String(Math.floor(Date.now()/1000) + 300);
      const signed = "/clip.wav?expires=" + expires + "&sig=" + sign(expires);
      const origins: string[] = [];
      let denied = 0, blocked = 0, localScripts = 0;
      const media = await serve((req, res) => {
        const url = new URL(req.url!, "https://127.0.0.1");
        res.setHeader("Access-Control-Allow-Origin", "*");
        const expiry = url.searchParams.get("expires") ?? "";
        if (url.pathname !== "/clip.wav" || Number(expiry) < Date.now()/1000 || sign(expiry) !== url.searchParams.get("sig")) {
          denied++; res.writeHead(403).end(); return;
        }
        origins.push(String(req.headers.origin));
        res.writeHead(200, { "Content-Type": "audio/wav", "Cache-Control": "no-store" }).end(wav());
      });
      const unlisted = await serve((_req, res) => { blocked++; res.writeHead(200).end(wav()) });
      const contract = await build({ entryPoints: [file("../src/index.ts")], bundle: true, format: "iife",
        globalName: "Contract", write: false, target: "es2022" });
      const live = runtimeManifestSchema.parse({ ...manifest, mode: "preview_live" });
      const fontRequests: { origin?: string; cookie?: string }[] = [];
      const font = readFileSync(file("../../../apps/api/assets/fonts/MotionPreviewLatin.otf"));
      const host = await serve((req, res) => {
        switch (req.url) {
          case "/assets/font.otf":
            fontRequests.push({ origin: req.headers.origin, cookie: req.headers.cookie });
            res.writeHead(200, { "Content-Type": "font/otf", "Access-Control-Allow-Origin": "*" }).end(font);
            break;
          case "/fixture": res.writeHead(200, { "Content-Type": "text/html", "Content-Security-Policy": buildRuntimeCsp(live.mode, [media]) }).end(html); break;
          case "/contract.js": res.writeHead(200, { "Content-Type": "text/javascript" }).end(contract.outputFiles[0].contents); break;
          case "/local.js": localScripts++; res.writeHead(200, { "Content-Type": "text/javascript" }).end("window.localScriptExecuted = true"); break;
          case "/": res.writeHead(200, { "Content-Type": "text/html" }).end('<body><script src="/contract.js"></script><script>const MANIFEST=Contract.runtimeManifestSchema.parse(' +
            JSON.stringify(live) + ');' + hostScript + '</script>'); break;
          default: res.writeHead(404).end();
        }
      });
      const p = await page(t, endpoint);
      await p.navigate(host + "/"); await p.evaluate("ready");
      const frameId = (await p.send("Page.getFrameTree")).frameTree.childFrames[0].frame.id;
      const ctx = p.contexts.get(frameId);
      assert.ok(ctx, "opaque iframe has its own default JS context");
      assert.equal(await p.evaluate("self.origin", ctx), "null");
      assert.equal(await p.evaluate("child.getAttribute('sandbox')"), "allow-scripts");
      const fontStatus = await p.evaluate<string>(`(async () => {
        const face = new FontFace("Pinned fixture", "url(./assets/font.otf)");
        document.fonts.add(await face.load());
        return face.status;
      })()`, ctx);
      assert.equal(fontStatus, "loaded");
      assert.deepEqual(fontRequests, [{ origin: "null", cookie: undefined }]);
      t.diagnostic("sandbox relative font loaded; CORS Origin=null, credentials absent");
      const buses = await p.evaluate<unknown[]>(readBuses, ctx);
      assert.deepEqual(buses.map(b => audioBusGroupSchema.parse(b)), manifest.audio_buses);

      for (const frame of [89, 0, 45, 44, 89, 45]) {
        const seeked = await p.evaluate<EventBody>("command({type:'seek',frame:" + frame + "})");
        assert.equal(seeked.type, "seeked"); assert.equal(seeked.frame, frame);
        if (surfaces.has(frame)) assert.equal(await programPixels(p, ctx), surfaces.get(frame));
      }
      assert.deepEqual(await p.evaluate("Array.from(document.getElementById('tile').getContext('2d').getImageData(55,0,1,1).data)", ctx),
        [255, 188, 128, 255]);
      t.diagnostic("canvas2d program: verified bytes; opaque iframe and offline RGBA match after cross-scene seeks");
      const target = { scene_id: "motion", clip_id: "tile-clip", object_id: "tile", object_kind: "shape",
        bbox: { x: 0.25, y: 0.25, width: 0.25, height: 0.5 } };
      // The valid hit request is a causal barrier for the two previous (stale) seeks.
      await p.evaluate(`child.contentWindow.postMessage(outgoing({type:"seek", request_id:"stale-v", frame:0,
        version_id:MANIFEST.provenance.composition_id}), "*");
        child.contentWindow.postMessage(outgoing({type:"seek", request_id:"stale-d", frame:0,content_digest:"0".repeat(64)}), "*")`);
      const point = await p.evaluate<EventBody>("command({type:'hit_test', point:{x:0.3,y:0.5}})");
      assert.equal(point.type, "hit_result"); assert.deepEqual(hitResultSchema.parse(point.hit), target);
      const selection = await p.evaluate<EventBody>("command({type:'hit_test_box',box:{x:0,y:0,width:1,height:1}})");
      assert.deepEqual(selection.hits, [target]);
      assert.equal((await p.evaluate<EventBody>("command({type:'seek',frame:90})")).code, "invalid_frame");
      assert.equal((await p.evaluate<EventBody>("command({type:'seek',frame:1,frame_overrides:[{clip_id:'tile-clip',asset_path:'x.png'}]})")).code, "invalid_override");
      assert.equal((await p.evaluate<EventBody>("command({type:'play'})")).type, "playing");
      const readyMessage = await p.evaluate<EventBody>("traffic[0]");
      assert.equal(readyMessage.type, "ready");
      await p.evaluate("parent.postMessage(" + JSON.stringify({ ...readyMessage, content_digest: "0".repeat(64) }) + "," + JSON.stringify(host) + ")", ctx);
      // A sibling with the same opaque origin AND valid identity can only be rejected by source.
      await p.evaluate(`new Promise(resolve => {
        const other = document.createElement("iframe");
        other.setAttribute("sandbox", "allow-scripts");
        function received(e) {
          if (e.source !== other.contentWindow) return;
          removeEventListener("message", received);
          other.remove();
          resolve(e.origin);
        }
        addEventListener("message", received);
        other.srcdoc = "<script>parent.postMessage(" + JSON.stringify(traffic[0]) + "," +
          JSON.stringify(location.origin) + ")</script>";
        document.body.append(other);
      })`).then(origin => assert.equal(origin, "null"));
      assert.equal((await p.evaluate<EventBody>("command({type:'pause'})")).type, "paused");
      assert.deepEqual(await p.evaluate("rejected"), { source: 1, identity: 1 });
      assert.equal(await p.evaluate("traffic.some(m => m.request_id?.startsWith('stale-'))"), false);
      const probe = await p.evaluate<EventBody>(`(async () => {
        const violations = [];
        document.addEventListener("securitypolicyviolation", e => violations.push(e.effectiveDirective));
        const script = document.createElement("script"); script.src = "/local.js";
        const loaded = new Promise(resolve => { script.onload=()=>resolve(true); script.onerror=()=>resolve(false) });
        document.head.append(script);
        const localScript = await loaded && window.localScriptExecuted;
        async function audio(url) {
          const el = document.createElement("audio"); el.crossOrigin="anonymous"; el.preload="auto";
          const result = new Promise(resolve => { el.onloadedmetadata=()=>resolve(el.duration); el.onerror=()=>resolve("error") });
          el.src=url; document.body.append(el); return result;
        }
        const duration = await audio(` + JSON.stringify(media + signed) + `);
        const invalid = await audio(` + JSON.stringify(media + "/clip.wav?expires=" + expires + "&sig=invalid") + `);
        const violation = new Promise(resolve => document.addEventListener("securitypolicyviolation", e => resolve(e.effectiveDirective), {once:true}));
        const forbidden = await audio(` + JSON.stringify(unlisted + signed) + `);
        return {localScript, duration, invalid, forbidden, violation:await violation, violations};
      })()`, ctx);
      assert.equal(probe.duration, 0.1); assert.equal(probe.invalid, "error");
      assert.equal(probe.forbidden, "error"); assert.equal(probe.violation, "media-src");
      assert.equal(probe.localScript, true, JSON.stringify(probe)); assert.equal(localScripts, 1);
      assert.ok(origins.length > 0 && origins.every(o => o === "null")); assert.ok(denied >= 1); assert.equal(blocked, 0);
      assert.deepEqual(p.requests.filter(url => /^https?:/.test(url) && ![host, media, unlisted].includes(new URL(url).origin)), []);
      t.diagnostic("live: origin=null ready -> seek(45) -> hit_test tile bbox=" + JSON.stringify(target.bbox) +
        "; stale seeks=2 silent, wrong source/identity rejected=1/1");
      t.diagnostic("CSP: inline + local classic script executed; signed WAV=0.100s, Origin=null; bad signature=403; unlisted media requests=0");
      t.diagnostic("audio buses (manifest = offline DOM = live DOM): " + buses.map(b => audioBusGroupSchema.parse(b).bus).join(", "));
    } finally {
      t.after(() => rmSync(dir, { recursive: true, force: true }));
    }
  });
