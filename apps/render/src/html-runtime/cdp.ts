import { spawn } from "node:child_process";
import { once } from "node:events";
import { basename } from "node:path";
import { createInterface } from "node:readline";
import { accessSync, constants } from "node:fs";

export function resolveChrome() {
  const defaults = process.platform === "darwin"
    ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium"]
    : ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"];
  const candidates = process.env.ROOKIE_CHROME ? [process.env.ROOKIE_CHROME, ...defaults] : defaults;
  const file = candidates.find(candidate => {
    try { accessSync(candidate, constants.X_OK); return true; } catch { return false; }
  });
  if (!file) throw new Error("No executable Chromium. Set ROOKIE_CHROME to a Chromium or headless shell executable.");
  return file;
}

export function angleBackend(): "metal" | "swiftshader" {
  const backend = process.env.ROOKIE_ANGLE_BACKEND ?? (process.platform === "darwin" ? "metal" : "swiftshader");
  if (backend === "swiftshader" || (backend === "metal" && process.platform === "darwin")) return backend;
  throw new Error("Unsupported ROOKIE_ANGLE_BACKEND for " + process.platform + ": " + backend);
}

export async function launchChrome(profile: string) {
  const backend = angleBackend();
  const chrome = resolveChrome();
  const headlessShell = ["chrome-headless-shell", "headless_shell"].includes(basename(chrome));
  const child = spawn(chrome, [...(headlessShell ? [] : ["--headless=new"]),
    ...(process.env.CHROME_NO_SANDBOX === "true" ? ["--no-sandbox"] : []),
    "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1",
    "--user-data-dir=" + profile, "--disable-background-networking", "--disable-extensions", "--no-first-run",
    "--force-device-scale-factor=1", "--force-color-profile=srgb", "--disable-lcd-text", "--disable-partial-raster",
    // Keep 2D/SVG CDP frame rasterization on CPU Skia by default on Metal so 1080p@60fps
    // Page.captureScreenshot avoids 2800+ synchronous GPU->CPU ReadPixels pipeline stalls
    // (empirically ~2x faster while keeping WebGL/WebGPU on ANGLE/Metal and H.264 on VideoToolbox).
    // Opt into GPU rasterization with ROOKIE_ENABLE_GPU_RASTERIZATION=true for benchmarking.
    ...(backend === "metal"
      ? [
          ...(process.env.ROOKIE_ENABLE_GPU_RASTERIZATION === "true"
            ? ["--enable-gpu-rasterization", "--ignore-gpu-blocklist"]
            : ["--disable-gpu-rasterization"]),
          "--run-all-compositor-stages-before-draw",
        ]
      : []),
    "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "--disable-background-timer-throttling",
    "--use-gl=angle", "--use-angle=" + backend, ...(backend === "swiftshader" ? ["--enable-unsafe-swiftshader"] : []),
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const killOnExit = () => {
    try {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    } catch { /* ignore */ }
  };
  process.once("exit", killOnExit);
  const stopped = new Promise<void>(resolve => child.once("close", () => {
    process.off("exit", killOnExit);
    resolve();
  }));
  let force: NodeJS.Timeout | undefined;
  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      force = setTimeout(() => child.kill("SIGKILL"), 2000);
    }
    await stopped;
    clearTimeout(force);
  };
  const lines = createInterface({ input: child.stderr });
  const deadline = setTimeout(() => child.kill("SIGKILL"), 20_000);
  try {
    const { endpoint, browserWsUrl } = await new Promise<{ endpoint: string; browserWsUrl: string }>((resolve, reject) => {
      let last = "";
      lines.on("line", line => {
        last = line;
        const m = /DevTools listening on (ws:\/\/(127\.0\.0\.1:\d+)\/\S+)/.exec(line);
        if (m) resolve({ endpoint: "http://" + m[2], browserWsUrl: m[1] });
      });
      child.once("error", reject);
      child.once("exit", code => reject(new Error("Chrome exited " + code + ": " + last)));
    });
    const alive = () => child.exitCode === null && child.signalCode === null;
    return { endpoint, browserWsUrl, alive, close };
  } catch (error) { await close(); throw error; }
  finally { clearTimeout(deadline); lines.close(); child.stderr.resume(); }
}

type Body = Record<string, any>; // The typed runtime boundary sits above the JSON CDP wire.
export type FrameFormat = "png" | "jpeg";
export type CreatePageOptions = {
  /** Optional browser-level CDP allocator for an isolated incognito BrowserContext. */
  allocateTarget?: () => Promise<{ id: string; webSocketDebuggerUrl: string; release: () => Promise<void> }>;
  /** JS expression awaited after Page.loadEventFired. Set to null to skip waiting. */
  waitReadyExpr?: string | null;
  /** Allow data: URLs / subresources only within page origin (default true). */
  enforceOfflineOrigin?: boolean;
};

export async function createPage(
  endpoint: string,
  url: string,
  width: number,
  height: number,
  preload: string,
  options: CreatePageOptions = {},
) {
  let id: string;
  let webSocketDebuggerUrl: string;
  let releaseTarget: () => Promise<void>;
  if (options.allocateTarget) {
    const allocated = await options.allocateTarget();
    id = allocated.id;
    webSocketDebuggerUrl = allocated.webSocketDebuggerUrl;
    releaseTarget = allocated.release;
  } else {
    const target = await fetch(endpoint + "/json/new?about:blank", { method: "PUT", signal: AbortSignal.timeout(10_000) });
    if (!target.ok) throw new Error("Cannot create Chrome target: " + target.status);
    const created = await target.json() as { id: string; webSocketDebuggerUrl: string };
    id = created.id;
    webSocketDebuggerUrl = created.webSocketDebuggerUrl;
    releaseTarget = async () => {
      const response = await fetch(endpoint + "/json/close/" + id, { signal: AbortSignal.timeout(10_000) });
      if (!response.ok) throw new Error("Cannot close Chrome target " + id);
    };
  }
  const ws = new WebSocket(webSocketDebuggerUrl);
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    ws.close();
    await releaseTarget();
  };
  const enforceOrigin = options.enforceOfflineOrigin !== false;
  const waitReadyExpr = options.waitReadyExpr === undefined ? "window.__ROOKIE_RUNTIME__.ready" : options.waitReadyExpr;
  try {
    await once(ws, "open", { signal: AbortSignal.timeout(10_000) });
    let seq = 0, failure: Error | undefined;
    const pending = new Map<number, (m: Body) => void>();
    let loaded: (() => void) | undefined;
    ws.onclose = () => {
      failure = new Error("CDP target disconnected");
      for (const reply of pending.values()) reply({ error: { message: failure.message } });
    };
    ws.onmessage = ({ data }) => {
      const m = JSON.parse(String(data));
      if (m.id) { pending.get(m.id)?.(m); return; }
      if (m.method === "Page.loadEventFired") loaded?.();
      if (m.method === "Runtime.exceptionThrown") failure = new Error(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
      if (m.method === "Fetch.requestPaused") {
        const reqUrl = String(m.params.request.url ?? "");
        const allowed = !enforceOrigin || reqUrl.startsWith("data:") || reqUrl.startsWith("blob:") || reqUrl.startsWith(new URL(url).origin + "/");
        if (!allowed) failure = new Error("Blocked offline request: " + reqUrl);
        void send(allowed ? "Fetch.continueRequest" : "Fetch.failRequest", {
          requestId: m.params.requestId, ...(allowed ? {} : { errorReason: "BlockedByClient" }),
        }).catch(error => { failure = error; });
      }
    };
    function send(method: string, params: Body = {}): Promise<Body> {
      if (ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error("CDP target is closed"));
      const id = ++seq;
      return new Promise((resolve, reject) => {
        const timeoutMs = method === "Runtime.evaluate" ? 60_000 : 30_000;
        const timer = setTimeout(() => { pending.delete(id); reject(new Error("CDP timeout: " + method)); }, timeoutMs);
        pending.set(id, m => {
          clearTimeout(timer); pending.delete(id);
          if (m.error) reject(new Error(method + ": " + m.error.message));
          else resolve(m.result);
        });
        ws.send(JSON.stringify({ id, method, params }));
      });
    }
    async function evaluate<T>(expression: string): Promise<T> {
      if (failure) throw failure;
      const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      if (failure) throw failure;
      return r.result.value;
    }
    await Promise.all([send("Page.enable"), send("Runtime.enable"), send("Fetch.enable", { patterns: [{ urlPattern: "*" }] }),
      send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }),
      send("Page.addScriptToEvaluateOnNewDocument", { source: preload })]);
    let timeout: NodeJS.Timeout;
    const load = new Promise<void>((resolve, reject) => {
      loaded = resolve;
      timeout = setTimeout(() => reject(new Error("Runtime bundle load timed out")), 30_000);
    });
    try {
      const [navigation] = await Promise.all([send("Page.navigate", { url }), load]);
      if (navigation.errorText) throw new Error(navigation.errorText);
    } finally { loaded = undefined; clearTimeout(timeout!); }
    if (waitReadyExpr) await evaluate(waitReadyExpr);
    return { evaluate, screenshot: async (scale = 1, format: FrameFormat = "png") => {
      const shot = await send("Page.captureScreenshot", { format, ...(format === "jpeg" && {quality: 98}),
        fromSurface: true, optimizeForSpeed: true,
        ...(scale < 1 && {clip: {x: 0, y: 0, width, height, scale}}) });
      if (failure) throw failure;
      return Buffer.from(shot.data, "base64");
    }, close };
  } catch (error) { await close(); throw error; }
}
