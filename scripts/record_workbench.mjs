#!/usr/bin/env node
/**
 * Frame-exact PC Workbench screen recorder for Rookie (S1 bottom dock & P2 product demos).
 *
 * Uses native Chrome DevTools Protocol (zero Playwright/Puppeteer dependency) + ffmpeg
 * to capture 2x Retina, zero-chrome, 100% playhead-synced MP4 recordings of the live
 * Rookie Semantic Workbench (Story / Motion / Emotion & Audio / Transcript) in zh or en.
 *
 * Sanctioned Auth (pick one):
 *   1) Pass your signed-in session token via --token <JWT> or ROOKIE_TOKEN env var
 *      (in your signed-in localhost:3000 tab console: copy(localStorage.getItem('repurposer-token')))
 *   2) Attach to your own Chrome launched with --remote-debugging-port=9222 via --cdp-url
 *
 * Examples:
 *   # 1. Verify framing with a single PNG frame first (--dry-run):
 *   ROOKIE_TOKEN="..." node scripts/record_workbench.mjs \
 *     --url "http://localhost:3000/projects/<id>?c=<conv>" \
 *     --lang zh --mode dock --dry-run --out scratch/workbench_zh.png
 *
 *   # 2. Record a 30s frame-exact 30fps MP4 cropped to the right Workbench pane (for S1):
 *   ROOKIE_TOKEN="..." node scripts/record_workbench.mjs \
 *     --url "http://localhost:3000/projects/<id>?c=<conv>" \
 *     --lang zh --mode dock --start 0 --duration 30 --fps 30 --out scratch/workbench_zh.mp4
 *
 *   # 3. Record English 1920x1080 full PC workspace (for P2 / S1-EN):
 *   ROOKIE_TOKEN="..." node scripts/record_workbench.mjs \
 *     --url "http://localhost:3000/projects/<id>?c=<conv>" \
 *     --lang en --mode full --start 0 --duration 30 --fps 30 --out scratch/workbench_en_full.mp4
 */

import { spawn } from "node:child_process";
import { accessSync, constants, existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const opts = {
    url: "",
    out: "",
    lang: "zh",
    mode: "dock", // "dock" (crops [data-slot="workbench-pane"]) | "full" (1920x1080 full app)
    fps: 30,
    start: 0,
    duration: 0, // 0 = auto-detect from workbench <video>.duration
    width: 1680,
    height: 1050,
    scale: 2,
    outWidth: 0, // 0 = natural crop or 1904x980 for dock / 1920x1080 for full
    outHeight: 0,
    token: process.env.ROOKIE_TOKEN || "",
    cdpUrl: "",
    waitMs: 3500,
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => argv[++i];
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--url") opts.url = next();
    else if (arg === "--out") opts.out = next();
    else if (arg === "--lang") opts.lang = next();
    else if (arg === "--mode") opts.mode = next();
    else if (arg === "--fps") opts.fps = Number(next());
    else if (arg === "--start") opts.start = Number(next());
    else if (arg === "--duration") opts.duration = Number(next());
    else if (arg === "--width") opts.width = Number(next());
    else if (arg === "--height") opts.height = Number(next());
    else if (arg === "--scale") opts.scale = Number(next());
    else if (arg === "--out-width") opts.outWidth = Number(next());
    else if (arg === "--out-height") opts.outHeight = Number(next());
    else if (arg === "--token") opts.token = next();
    else if (arg === "--cdp-url") opts.cdpUrl = next();
    else if (arg === "--wait-ms") opts.waitMs = Number(next());
    else throw new Error(`Unknown option: ${arg}`);
  }
  return opts;
}

function resolveChrome() {
  const candidates = process.env.ROOKIE_CHROME
    ? [process.env.ROOKIE_CHROME]
    : process.platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
        ]
      : ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"];
  const found = candidates.find((p) => {
    try {
      accessSync(p, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
  if (!found) throw new Error("Chrome/Chromium not found. Set ROOKIE_CHROME.");
  return found;
}

function resolveFfmpeg() {
  const local = path.join(REPO_ROOT, "scratch/ffmpeg-static/ffmpeg");
  if (existsSync(local)) return local;
  return "ffmpeg";
}

class CdpSession {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.ws = null;
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evalJs(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || "JS error");
    }
    return res.result?.value;
  }

  close() {
    try {
      this.ws?.close();
    } catch {}
  }
}

async function launchHeadlessChrome(width, height) {
  const profileDir = await fs.mkdtemp(path.join(os.tmpdir(), "rookie-wb-rec-"));
  const chrome = resolveChrome();
  const child = spawn(
    chrome,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      "--remote-debugging-address=127.0.0.1",
      `--user-data-dir=${profileDir}`,
      `--window-size=${width},${height}`,
      "--no-first-run",
      "--disable-extensions",
      "--hide-scrollbars",
      "--autoplay-policy=no-user-gesture-required",
      "--force-color-profile=srgb",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );

  const lines = createInterface({ input: child.stderr });
  const endpoint = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out launching Chrome")), 20_000);
    lines.on("line", (line) => {
      const m = /DevTools listening on ws:\/\/(127\.0\.0\.1:\d+)\//.exec(line);
      if (m) {
        clearTimeout(timer);
        resolve(`http://${m[1]}`);
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (${code})`));
    });
  });
  lines.close();

  const close = async () => {
    if (child.exitCode === null) child.kill("SIGTERM");
    await fs.rm(profileDir, { recursive: true, force: true }).catch(() => {});
  };
  return { endpoint, close };
}

async function openTargetPage(endpoint, cdpUrl, targetUrl) {
  const base = (cdpUrl || endpoint).replace(/\/$/, "");
  const targets = await (await fetch(`${base}/json/list`)).json();
  let pageTarget = targets.find((t) => t.type === "page");
  if (!pageTarget) {
    pageTarget = await (await fetch(`${base}/json/new?${encodeURIComponent(targetUrl)}`, { method: "PUT" })).json();
  }
  const cdp = new CdpSession(pageTarget.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Network.enable");
  return cdp;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || !opts.url || !opts.out) {
    console.log(
      [
        "Usage: node scripts/record_workbench.mjs --url <project-url> --out <file.mp4|file.png> [options]",
        "",
        "Options:",
        "  --lang zh|en          UI locale cookie ('repurposer-lang', default: zh)",
        "  --mode dock|full      'dock' crops [data-slot='workbench-pane'] for S1; 'full' captures 16:9 workspace",
        "  --start <sec>         Start timestamp in seconds (default: 0)",
        "  --duration <sec>      Recording length in seconds (default: full video duration)",
        "  --fps <num>           Output FPS (default: 30)",
        "  --width / --height    Viewport CSS size (default: 1680x1050; full mode defaults to 1920x1080)",
        "  --scale <num>         Device scale factor (default: 2 for Retina)",
        "  --out-width/height    Final MP4 pixel dimensions (dock default: 1904x980; full default: 1920x1080)",
        "  --token <jwt>         Signed-in session JWT (or set ROOKIE_TOKEN env var)",
        "  --cdp-url <http://>   Attach to your existing Chrome remote debugging endpoint",
        "  --dry-run             Save a single verification PNG frame and exit",
      ].join("\n"),
    );
    process.exit(opts.help ? 0 : 1);
  }

  if (!opts.cdpUrl && !opts.token) {
    throw new Error(
      "Provide either --token / ROOKIE_TOKEN (from your signed-in browser's localStorage.getItem('repurposer-token')) or --cdp-url.",
    );
  }

  const parsedUrl = new URL(opts.url);
  const vpWidth = opts.mode === "full" && opts.width === 1680 ? 1920 : opts.width;
  const vpHeight = opts.mode === "full" && opts.height === 1050 ? 1080 : opts.height;
  const scale = opts.mode === "full" ? 1 : opts.scale;
  const outWidth = opts.outWidth || (opts.mode === "dock" ? 1904 : 1920);
  const outHeight = opts.outHeight || (opts.mode === "dock" ? 980 : 1080);

  let launcher = null;
  let cdp = null;
  try {
    if (!opts.cdpUrl) {
      launcher = await launchHeadlessChrome(vpWidth, vpHeight);
    }
    cdp = await openTargetPage(launcher?.endpoint, opts.cdpUrl, opts.url);
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: vpWidth,
      height: vpHeight,
      deviceScaleFactor: scale,
      mobile: false,
    });

    // Set sanctioned language cookie on origin before loading the project
    await cdp.send("Network.setCookie", {
      name: "repurposer-lang",
      value: opts.lang === "en" ? "en" : "zh",
      url: parsedUrl.origin,
      path: "/",
    });

    if (opts.token) {
      // Seed the signed-in session token on the exact origin before opening the project route
      await cdp.send("Page.navigate", { url: parsedUrl.origin });
      await new Promise((r) => setTimeout(r, 800));
      await cdp.evalJs(`(() => {
        localStorage.setItem("repurposer-token", ${JSON.stringify(opts.token)});
        localStorage.setItem("repurposer-workbench-width", ${JSON.stringify(opts.mode === "dock" ? "1180" : "1120")});
        document.cookie = "repurposer-lang=${opts.lang === "en" ? "en" : "zh"};path=/;max-age=31536000;samesite=lax";
      })()`);
    }

    await cdp.send("Page.navigate", { url: opts.url });
    await new Promise((r) => setTimeout(r, opts.waitMs));

    // Wait for workbench pane and its <video> player to mount and load metadata
    const probe = await cdp.evalJs(`(async () => {
      const deadline = Date.now() + 20000;
      while (Date.now() < deadline) {
        const pane = document.querySelector('[data-slot="workbench-pane"]');
        const video = (pane || document).querySelector("video");
        if (video && Number.isFinite(video.duration) && video.duration > 0 && video.readyState >= 1) {
          video.pause();
          video.muted = true;
          const rect = pane ? pane.getBoundingClientRect() : { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight };
          return {
            foundPane: Boolean(pane),
            duration: video.duration,
            rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
          };
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      return { foundPane: Boolean(document.querySelector('[data-slot="workbench-pane"]')), duration: 0, rect: null };
    })()`);

    if (!probe || !probe.duration) {
      throw new Error(
        "Workbench <video> did not become ready within 20s. Make sure the project has an output video open and your token/session is valid.",
      );
    }

    const clipRegion =
      opts.mode === "dock" && probe.rect
        ? {
            x: Math.max(0, Math.round(probe.rect.x)),
            y: Math.max(0, Math.round(probe.rect.y)),
            width: Math.max(100, Math.round(probe.rect.width)),
            height: Math.max(100, Math.round(probe.rect.height)),
            scale: 1,
          }
        : { x: 0, y: 0, width: vpWidth, height: vpHeight, scale: 1 };

    const seekTo = async (sec) => {
      await cdp.evalJs(`(async () => {
        const pane = document.querySelector('[data-slot="workbench-pane"]') || document;
        const video = pane.querySelector("video");
        if (!video) return;
        const target = Math.max(0, Math.min(video.duration - 0.01, ${sec}));
        if (Math.abs(video.currentTime - target) > 0.002) {
          await new Promise((resolve) => {
            const done = () => { video.removeEventListener("seeked", done); resolve(); };
            video.addEventListener("seeked", done, { once: true });
            video.currentTime = target;
            setTimeout(done, 400);
          });
        }
        video.dispatchEvent(new Event("timeupdate"));
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      })()`);
    };

    const outPath = path.resolve(opts.out);
    await fs.mkdir(path.dirname(outPath), { recursive: true });

    if (opts.dryRun) {
      await seekTo(opts.start);
      const { data } = await cdp.send("Page.captureScreenshot", {
        format: "png",
        clip: clipRegion,
      });
      await fs.writeFile(outPath, Buffer.from(data, "base64"));
      console.log(JSON.stringify({ mode: opts.mode, lang: opts.lang, clipRegion, duration: probe.duration, out: outPath }, null, 2));
      return;
    }

    const totalSec = opts.duration > 0 ? Math.min(opts.duration, Math.max(0.1, probe.duration - opts.start)) : Math.max(0.1, probe.duration - opts.start);
    const totalFrames = Math.max(1, Math.round(totalSec * opts.fps));
    const ffmpegBin = resolveFfmpeg();

    const ff = spawn(
      ffmpegBin,
      [
        "-y",
        "-f", "image2pipe",
        "-vcodec", "png",
        "-r", String(opts.fps),
        "-i", "-",
        "-vf", `scale=${outWidth}:${outHeight}:force_original_aspect_ratio=increase,crop=${outWidth}:${outHeight}`,
        "-c:v", "libx264",
        "-pix_fmt", "yuv420p",
        "-crf", "16",
        "-preset", "fast",
        "-movflags", "+faststart",
        outPath,
      ],
      { stdio: ["pipe", "ignore", "pipe"] },
    );

    let ffErr = "";
    ff.stderr.on("data", (chunk) => {
      ffErr += String(chunk);
    });

    for (let f = 0; f < totalFrames; f++) {
      const t = opts.start + f / opts.fps;
      await seekTo(t);
      const { data } = await cdp.send("Page.captureScreenshot", {
        format: "png",
        clip: clipRegion,
      });
      const buf = Buffer.from(data, "base64");
      if (!ff.stdin.write(buf)) {
        await new Promise((resolve) => ff.stdin.once("drain", resolve));
      }
      if ((f + 1) % 30 === 0 || f === totalFrames - 1) {
        process.stdout.write(`\rCaptured ${f + 1}/${totalFrames} frames (${t.toFixed(1)}s)`);
      }
    }
    process.stdout.write("\n");
    ff.stdin.end();
    const exitCode = await new Promise((resolve) => ff.once("close", resolve));
    if (exitCode !== 0) {
      throw new Error(`ffmpeg exited with code ${exitCode}:\n${ffErr.slice(-800)}`);
    }
    console.log(JSON.stringify({ ok: true, out: outPath, frames: totalFrames, fps: opts.fps, duration: totalSec, lang: opts.lang, mode: opts.mode }, null, 2));
  } finally {
    cdp?.close();
    if (launcher) await launcher.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
