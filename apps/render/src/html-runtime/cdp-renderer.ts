import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { RuntimeManifest } from "@rookie/html-runtime-contract";
import type { VideoSpec } from "@rookie/video-spec";
import { mediaBinaries, runFfmpeg } from "../ffmpeg";
import { bundleHandler } from "./bundle-server";
import { type FrameFormat } from "./cdp";
import { openPooledPage, warmChromePool } from "./chrome-pool";
import { frameReuse, isStaticProgramSource } from "./frame-state";
import { frameIndexPath, type FrameIndex } from "./source-frames";
export { resolveChrome } from "./cdp";

export type DomTelemetry = {
  tiny_text_nodes: Array<{ text: string; font_size_1080p: number }>;
  clipped_text_nodes: Array<{ text: string; edge: "left" | "right" | "top" | "bottom" }>;
  text_overlap_pairs: Array<{ a: string; b: string; overlap_pct: number }>;
  bottom_zone_text_nodes?: Array<{ text: string; top_pct: number; bottom_pct: number }>;
  subtitle_canvas_clash?: { edge_ratio: number; contrast_span: number; boxed: boolean };
  foreground_coverage_ratio: number;
};

function domTelemetryExpression(width: number, height: number): string {
  return `(() => {
    const W = ${JSON.stringify(width)};
    const H = ${JSON.stringify(height)};
    const stageArea = Math.max(1, W * H);
    const root = document.querySelector("main") || document.body;
    const opacityCache = new WeakMap();
    const isTransparent = c => !c || c === "transparent" || c === "rgba(0, 0, 0, 0)" || /rgba\\([^)]*,\\s*0(?:\\.0+)?\\s*\\)/.test(c);
    const effectiveOpacity = el => {
      if (!el || el.nodeType !== 1) return 1;
      if (opacityCache.has(el)) return opacityCache.get(el);
      const st = getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden" || st.visibility === "collapse") {
        opacityCache.set(el, 0);
        return 0;
      }
      const own = parseFloat(st.opacity);
      const val = (Number.isFinite(own) ? own : 1) * (el.parentElement && el !== document.documentElement ? effectiveOpacity(el.parentElement) : 1);
      opacityCache.set(el, val);
      return val;
    };
    const clipByOverflow = (el, r) => {
      let l = r.left, t = r.top, ri = r.right, b = r.bottom;
      let cur = el.parentElement;
      while (cur && cur !== root && cur !== document.body && cur !== document.documentElement) {
        if (cur.hasAttribute("data-rookie-stage")) break;
        const st = getComputedStyle(cur);
        const ovx = st.overflowX, ovy = st.overflowY;
        const clipsX = ovx === "hidden" || ovx === "clip" || ovx === "scroll" || ovx === "auto";
        const clipsY = ovy === "hidden" || ovy === "clip" || ovy === "scroll" || ovy === "auto";
        if (clipsX || clipsY) {
          const cr = cur.getBoundingClientRect();
          if (clipsX) { l = Math.max(l, cr.left); ri = Math.min(ri, cr.right); }
          if (clipsY) { t = Math.max(t, cr.top); b = Math.min(b, cr.bottom); }
          if (ri <= l || b <= t) return null;
        }
        cur = cur.parentElement;
      }
      return { left: l, top: t, right: ri, bottom: b };
    };
    const skipTextParent = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TITLE", "DESC", "TEMPLATE"]);
    const tiny = [];
    const clipped = [];
    const bottomZone = [];
    const portrait = H > W;
    const textBoxes = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let node;
    while ((node = walker.nextNode())) {
      const raw = node.nodeValue || "";
      const text = raw.trim();
      if (!text) continue;
      const el = node.parentElement;
      if (!el || skipTextParent.has(el.tagName.toUpperCase())) continue;
      if (effectiveOpacity(el) <= 0.05) continue;
      range.selectNodeContents(node);
      const r = range.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const vis = clipByOverflow(el, r);
      if (!vis) continue;
      if (vis.right <= 0 || vis.left >= W || vis.bottom <= 0 || vis.top >= H) continue;
      const st = getComputedStyle(el);
      const fontSize1080 = parseFloat(st.fontSize) * (1080 / Math.max(1, H));
      if (Number.isFinite(fontSize1080) && fontSize1080 > 0 && fontSize1080 < 13 && tiny.length < 6) {
        tiny.push({ text: text.slice(0, 40), font_size_1080p: Math.round(fontSize1080 * 100) / 100 });
      }
      if (clipped.length < 6) {
        let edge = null;
        if (r.left < -3) edge = "left";
        else if (r.right > W + 3) edge = "right";
        else if (r.top < -3) edge = "top";
        else if (r.bottom > H + 3) edge = "bottom";
        if (edge) clipped.push({ text: text.slice(0, 40), edge });
      }
      if (portrait && bottomZone.length < 6 && vis.bottom > H * 0.78 && !el.closest("[data-rookie-subtitles]")) {
        bottomZone.push({
          text: text.slice(0, 40),
          top_pct: Math.round((vis.top / H) * 1000) / 10,
          bottom_pct: Math.round((vis.bottom / H) * 1000) / 10,
        });
      }
      if (textBoxes.length < 80) {
        textBoxes.push({
          text: text.slice(0, 40),
          el,
          l: Math.max(0, vis.left),
          t: Math.max(0, vis.top),
          r: Math.min(W, vis.right),
          b: Math.min(H, vis.bottom),
        });
      }
    }
    const overlaps = [];
    for (let i = 0; i < textBoxes.length && overlaps.length < 6; i++) {
      const a = textBoxes[i];
      const areaA = Math.max(0, a.r - a.l) * Math.max(0, a.b - a.t);
      if (areaA <= 0) continue;
      for (let j = i + 1; j < textBoxes.length && overlaps.length < 6; j++) {
        const b = textBoxes[j];
        if (a.el === b.el || a.el.contains(b.el) || b.el.contains(a.el)) continue;
        const ix = Math.min(a.r, b.r) - Math.max(a.l, b.l);
        const iy = Math.min(a.b, b.b) - Math.max(a.t, b.t);
        if (ix <= 0 || iy <= 0) continue;
        const areaB = Math.max(0, b.r - b.l) * Math.max(0, b.b - b.t);
        const smaller = Math.min(areaA, areaB);
        if (smaller <= 0) continue;
        const frac = (ix * iy) / smaller;
        if (frac > 0.15) {
          overlaps.push({ a: a.text, b: b.text, overlap_pct: Math.round(frac * 1000) / 10 });
        }
      }
    }
    const skipCov = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "DEFS", "CLIPPATH", "MASK", "LINEARGRADIENT", "RADIALGRADIENT", "FILTER", "PATTERN", "MARKER", "SYMBOL", "TITLE", "DESC", "STOP", "SVG", "G", "TEMPLATE"]);
    const svgShapes = new Set(["PATH", "CIRCLE", "ELLIPSE", "RECT", "POLYGON", "POLYLINE", "LINE", "TEXT", "IMAGE"]);
    const GW = 64, GH = 36;
    const grid = new Uint8Array(GW * GH);
    const cw = W / GW, ch = H / GH;
    let subCellArea = 0;
    const elements = root.querySelectorAll("*");
    for (const el of elements) {
      const tag = el.tagName.toUpperCase();
      if (skipCov.has(tag)) continue;
      if (el.hasAttribute("data-rookie-stage") || el.hasAttribute("data-rookie-stage-content") || el.hasAttribute("data-rookie-stage-plane") || el.hasAttribute("data-rookie-backdrop")) continue;
      if (effectiveOpacity(el) <= 0.05) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const vis = clipByOverflow(el, r);
      if (!vis) continue;
      const l = Math.max(0, vis.left), t = Math.max(0, vis.top), ri = Math.min(W, vis.right), b = Math.min(H, vis.bottom);
      const rw = ri - l, rh = b - t;
      if (rw <= 0 || rh <= 0) continue;
      const area = rw * rh;
      const isMedia = tag === "IMG" || tag === "VIDEO" || tag === "CANVAS";
      if (!isMedia && area >= stageArea * 0.9) continue;
      const st = getComputedStyle(el);
      const isSvgShape = svgShapes.has(tag) && el.namespaceURI === "http://www.w3.org/2000/svg";
      let painted = false;
      if (isSvgShape) {
        if (tag === "IMAGE" || tag === "TEXT") painted = true;
        else {
          const fillOk = st.fill && st.fill !== "none" && !isTransparent(st.fill);
          const strokeOk = st.stroke && st.stroke !== "none" && !isTransparent(st.stroke) && parseFloat(st.strokeWidth) > 0;
          painted = Boolean(fillOk || strokeOk);
        }
      } else if (isMedia || tag === "CANVAS") {
        painted = true;
      } else {
        const hasBg = !isTransparent(st.backgroundColor) || (st.backgroundImage && st.backgroundImage !== "none");
        const hasBorder = (parseFloat(st.borderTopWidth) > 0 && !isTransparent(st.borderTopColor))
          || (parseFloat(st.borderRightWidth) > 0 && !isTransparent(st.borderRightColor))
          || (parseFloat(st.borderBottomWidth) > 0 && !isTransparent(st.borderBottomColor))
          || (parseFloat(st.borderLeftWidth) > 0 && !isTransparent(st.borderLeftColor));
        let hasText = false;
        for (const chNode of el.childNodes) {
          if (chNode.nodeType === 3 && (chNode.nodeValue || "").trim()) { hasText = true; break; }
        }
        painted = Boolean(hasBg || hasBorder || hasText);
      }
      if (!painted) continue;
      if (rw < cw && rh < ch) {
        subCellArea += area;
      } else {
        const x0 = Math.max(0, Math.floor(l / cw));
        const x1 = Math.min(GW - 1, Math.floor((ri - 0.001) / cw));
        const y0 = Math.max(0, Math.floor(t / ch));
        const y1 = Math.min(GH - 1, Math.floor((b - 0.001) / ch));
        for (let gy = y0; gy <= y1; gy++) {
          const row = gy * GW;
          for (let gx = x0; gx <= x1; gx++) grid[row + gx] = 1;
        }
      }
    }
    let occupied = 0;
    for (let i = 0; i < grid.length; i++) occupied += grid[i];
    const coverage = Math.min(1, occupied / (GW * GH) + subCellArea / stageArea);
    let subCanvasClash = null;
    try {
      const subPlate = root.querySelector("[data-rookie-subtitles] [data-subtitle-plate]");
      if (subPlate && effectiveOpacity(subPlate) > 0.05) {
        const pr = subPlate.getBoundingClientRect();
        if (pr.width >= 16 && pr.height >= 12) {
          const pSt = getComputedStyle(subPlate);
          const boxed = !isTransparent(pSt.backgroundColor);
          const canvases = root.querySelectorAll("canvas");
          let worstEdge = 0;
          let worstSpan = 0;
          for (const cv of canvases) {
            if (effectiveOpacity(cv) <= 0.05 || cv.width <= 0 || cv.height <= 0) continue;
            const cr = cv.getBoundingClientRect();
            if (cr.width <= 0 || cr.height <= 0) continue;
            const il = Math.max(pr.left, cr.left);
            const it = Math.max(pr.top, cr.top);
            const ir = Math.min(pr.right, cr.right);
            const ib = Math.min(pr.bottom, cr.bottom);
            if (ir - il < 16 || ib - it < 12) continue;
            const sx = ((il - cr.left) / cr.width) * cv.width;
            const sy = ((it - cr.top) / cr.height) * cv.height;
            const sw = ((ir - il) / cr.width) * cv.width;
            const sh = ((ib - it) / cr.height) * cv.height;
            if (sw < 2 || sh < 2) continue;
            const dw = 128, dh = 32;
            const off = document.createElement("canvas");
            off.width = dw; off.height = dh;
            const octx = off.getContext("2d", { willReadFrequently: true });
            if (!octx) continue;
            octx.drawImage(cv, sx, sy, sw, sh, 0, 0, dw, dh);
            const px = octx.getImageData(0, 0, dw, dh).data;
            const lums = new Uint8Array(dw * dh);
            let opaqueCount = 0;
            for (let k = 0; k < dw * dh; k++) {
              const idx = k * 4;
              const a = px[idx + 3];
              if (a > 16) opaqueCount++;
              lums[k] = Math.round((0.299 * px[idx] + 0.587 * px[idx + 1] + 0.114 * px[idx + 2]) * (a / 255));
            }
            if (opaqueCount < dw * dh * 0.05) continue;
            let edges = 0;
            const total = (dw - 1) * (dh - 1);
            for (let yy = 0; yy < dh - 1; yy++) {
              const rowOff = yy * dw;
              for (let xx = 0; xx < dw - 1; xx++) {
                const v = lums[rowOff + xx];
                const gx = Math.abs(lums[rowOff + xx + 1] - v);
                const gy = Math.abs(lums[rowOff + dw + xx] - v);
                if (gx + gy >= 48) edges++;
              }
            }
            const sorted = Array.from(lums).sort((a, b) => a - b);
            const span = sorted[Math.floor(sorted.length * 0.95)] - sorted[Math.floor(sorted.length * 0.05)];
            const edgeRatio = edges / total;
            if (edgeRatio > worstEdge) { worstEdge = edgeRatio; worstSpan = span; }
          }
          const hit = boxed ? (worstEdge >= 0.12 && worstSpan >= 65) : (worstEdge >= 0.06 && worstSpan >= 45);
          if (hit) {
            subCanvasClash = {
              edge_ratio: Math.round(worstEdge * 1000) / 1000,
              contrast_span: Math.round(worstSpan),
              boxed,
            };
          }
        }
      }
    } catch {}
    return {
      tiny_text_nodes: tiny,
      clipped_text_nodes: clipped,
      text_overlap_pairs: overlaps,
      ...(bottomZone.length > 0 ? { bottom_zone_text_nodes: bottomZone } : {}),
      ...(subCanvasClash ? { subtitle_canvas_clash: subCanvasClash } : {}),
      foreground_coverage_ratio: Math.round(coverage * 10000) / 10000,
    };
  })()`;
}

export type CdpObserver = {
  frame?(frame: number, bytes: Buffer): void | Promise<void>;
  source?(sample: { frame: number; clipId: string; targetTicks: number; pts: number; timeBase: string; sourceIndex: number; sha256: string }): void;
  page?(sample: { startFrame: number; endFrame: number; frames: number; webglContexts: number; contextLosses: number;
    totalFrames: number; capturedFrames: number; reusedFrames: number }): void;
};

// One global budget across concurrently missing scenes and concurrent exports.
const configuredLimit = Number(process.env.ROOKIE_RENDER_PAGE_LIMIT);
export const pageLimit = Number.isInteger(configuredLimit) && configuredLimit >= 1 && configuredLimit <= 12 ? configuredLimit : 4;
let activePages = 0;

/**
 * Heavy 1080p SVG/backdrop filters (global post_process + per-clip fisheye/thermal/radial blur)
 * share one headless Chrome compositor process; running 4 concurrent 1080p tabs can starve
 * background tabs past the CDP Runtime.evaluate deadline. Scale shard concurrency adaptively.
 */
export function adaptiveShardLimit(spec: VideoSpec, options: RenderRangeOptions): number {
  // A long preview must leave room for still frames and style checks.
  const limit = options.frameStep === undefined ? pageLimit : Math.max(1, pageLimit - 1);
  const scale = options.scale ?? 1;
  const maxDim = Math.max(spec.width, spec.height) * scale;
  if (maxDim < 1280) return limit;
  const hasGlobalPost = Boolean(spec.post_process);
  let hasHeavyClipFx = false;
  for (const track of spec.tracks) {
    for (const clip of track.clips) {
      if (clip.object.kind === "audio") continue;
      const fx = clip.object.visual_fx;
      if (
        (fx && (fx.fisheye || fx.thermal || fx.gradient_map || fx.posterize)) ||
        clip.primitives?.motion_blur ||
        (clip.object.kind === "adjustment" && (clip.object.blur_px ?? 0) > 0) ||
        clip.animations.some(
          a =>
            a.property === "fx.fisheye" ||
            a.property === "fx.thermal" ||
            a.property === "fx.gradient_map_mix" ||
            a.property === "filter.motion_blur",
        )
      ) {
        hasHeavyClipFx = true;
        break;
      }
    }
    if (hasHeavyClipFx) break;
  }
  if (maxDim >= 1800 && hasGlobalPost && hasHeavyClipFx) return 1;
  if (hasGlobalPost || hasHeavyClipFx) return Math.min(limit, 2);
  return limit;
}
const waiting: Array<() => void> = [];
async function withPageSlot<T>(run: () => Promise<T>) {
  if (activePages === pageLimit) await new Promise<void>(resolve => waiting.push(resolve));
  else activePages++;
  try { return await run(); }
  finally {
    const next = waiting.shift();
    if (next) next(); else activePages--;
  }
}

export type RenderRangeOptions = {
  frameFormat?: FrameFormat;
  scale?: number;
  crf?: number;
  preset?: string;
  frameStep?: number;
};

async function encode(
  file: string,
  fps: VideoSpec["fps"],
  draw: (write: (bytes: Buffer) => Promise<void>) => Promise<void>,
  options: RenderRangeOptions,
) {
  const { ffmpeg } = await mediaBinaries();
  const vf = options.scale && options.scale < 1
    ? "scale=trunc(iw/2)*2:trunc(ih/2)*2:out_color_matrix=bt709"
    : "scale=out_color_matrix=bt709";
  const crf = String(options.crf ?? 18);
  const preset = options.preset ?? "veryfast";
  const inputCodec = options.frameFormat === "png" ? "png" : "mjpeg";
  const child = spawn(ffmpeg, ["-nostdin", "-hide_banner", "-v", "error", "-f", "image2pipe", "-c:v", inputCodec,
    "-framerate", `${fps.num}/${fps.den}`, "-threads", "1", "-i", "pipe:0", "-an",
    "-vf", vf, "-c:v", "libx264", "-threads", "2", "-bf", "0", "-preset", preset,
    "-crf", crf, "-pix_fmt", "yuv420p", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
    "-movie_timescale", String(fps.num), "-video_track_timescale", String(fps.num), "-y", file],
  { stdio: ["pipe", "ignore", "pipe"] });
  let stderr = "", streamError: Error | undefined;
  child.stderr.setEncoding("utf8").on("data", s => { stderr = (stderr + s).slice(-8192); });
  child.stdin.on("error", (error: Error) => { streamError = error; });
  const closed = new Promise<Error | number | null>(resolve => {
    child.once("error", resolve);
    child.once("close", resolve);
  });
  try {
    await draw(async bytes => {
      if (streamError || child.exitCode !== null || child.signalCode !== null) throw new Error("Frame encoder stopped: " + stderr, { cause: streamError });
      // A write callback bounds retained output to one frame, even when the encoder exits mid-write.
      await new Promise<void>((resolve, reject) => child.stdin.write(bytes, error => error ? reject(error) : resolve()));
    });
    child.stdin.end();
    const code = await closed;
    if (code !== 0) throw new Error("Frame encoder exited " + code + ": " + stderr);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await closed;
  }
}

// Image sources are not necessarily stills (APNG, animated WebP, GIF, SVG).
// Only accept known static bytes from the already verified bundle, never a URL suffix.
async function stillImages(dir: string, spec: VideoSpec, assets: Map<string, string>) {
  const images = new Map<string, string>();
  for (const track of spec.tracks) for (const {object, source} of track.clips) {
    if (object.kind === "image" && source && assets.get(source.url) === source.digest)
      images.set(source.digest, source.url);
  }
  const stills = new Set<string>();
  for (const [digest, name] of images) {
    const bytes = await fs.readFile(path.join(dir, name));
    if (bytes.subarray(0, 3).toString("hex") === "ffd8ff" ||
        (bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" && !bytes.includes("acTL")) ||
        (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP" && !bytes.includes("ANIM"))) {
      stills.add(digest);
    }
  }
  return stills;
}

// Only verified HTML/SVG programs whose source references no clock, randomness,
// animation, or external asset/media APIs can reuse static frames.
function staticProgramPaths(spec: VideoSpec, assets: Map<string, string>) {
  const paths = new Set<string>();
  for (const track of spec.tracks) for (const { object } of track.clips) {
    if (
      object.kind === "program" &&
      object.asset_path &&
      assets.has(object.asset_path) &&
      !object.scrub &&
      !object.asset_ids?.length &&
      !object.video_slots?.length &&
      isStaticProgramSource(object.source)
    ) {
      paths.add(object.asset_path);
    }
  }
  return paths;
}

export async function createCdpRenderer(bundleDir: string, manifest: RuntimeManifest, spec: VideoSpec, observe: CdpObserver = {}) {
  if (manifest.mode !== "export_offline" || manifest.duration_frames !== spec.duration_frames) throw new Error("Offline bundle required");
  const handler = await bundleHandler(bundleDir, manifest);
  const assets = new Map(manifest.assets.map(a => [a.path, a.sha256]));
  if (!assets.has(frameIndexPath)) throw new Error("Missing verified frame index");
  const index: FrameIndex = JSON.parse(await fs.readFile(path.join(bundleDir, frameIndexPath), "utf8"));
  const overrides = Object.fromEntries(Object.entries(index).map(([frame, rows]) => [frame, rows.map(({ clip_id, asset_path }) => {
    const digest = assets.get(asset_path);
    if (!digest || asset_path !== "assets/frames/" + digest + ".png") throw new Error("Unverified source frame " + asset_path);
    return { clip_id, asset_path };
  })]));
  const init = `window.__ROOKIE_EXPORT__=true;window.__ROOKIE_FRAME_INDEX__=${JSON.stringify(overrides)};
    window.__ROOKIE_GL__={webglContexts:0,contextLosses:0};
    (() => {
      const contexts = new WeakSet(), get = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function(kind, ...args) {
        const ctx = get.call(this, kind, ...args);
        if (ctx && /^(webgl|webgl2|experimental-webgl)$/.test(kind) && !contexts.has(ctx)) {
          contexts.add(ctx);
          window.__ROOKIE_GL__.webglContexts++;
          this.addEventListener("webglcontextlost", () => window.__ROOKIE_GL__.contextLosses++);
        }
        return ctx;
      };
    })();`;
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "rookie-cdp-"));
  const server = createServer((req, res) => {
    if (req.headers.host !== (server.address() as AddressInfo).address + ":" + (server.address() as AddressInfo).port) {
      res.writeHead(403).end(); return;
    }
    handler(req, res);
  });
  const close = async () => {
    if (server.listening) {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    }
    await fs.rm(scratch, { recursive: true, force: true });
  };
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    await warmChromePool();
  } catch (error) { await close(); throw error; }
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/${manifest.entry}`;
  const pageFrames = manifest.scenes.some(s => s.heavy_3d) ? 120 : 600;
  async function planReuse() {
    // Compare the exact normalized spec embedded in this page, independent of caller mutations.
    if (!assets.has("assets/spec.json")) return () => false;
    const pinned: VideoSpec = JSON.parse(await fs.readFile(path.join(bundleDir, "assets/spec.json"), "utf8"));
    return frameReuse(
      pinned,
      manifest.scenes,
      overrides,
      await stillImages(bundleDir, pinned, assets),
      staticProgramPaths(pinned, assets),
    );
  }
  let reusePlan: ReturnType<typeof planReuse> | undefined;
  async function captureWindows(frames: readonly number[], receive: (frame: number, bytes: Buffer, telemetry?: DomTelemetry) => void | Promise<void>,
    options: { sample?: ReadonlySet<number>; singlePage?: boolean; scale?: number; frameFormat?: FrameFormat; collectDomTelemetry?: boolean } = {}) {
    if (frames.some(n => !Number.isSafeInteger(n) || n < 0 || n >= manifest.duration_frames)) throw new RangeError("Invalid capture frame");
    const windowSize = options.singlePage ? frames.length : pageFrames;
    const contiguous = !options.sample && frames.length > 1 && frames.every((f, i) => f === frames[0] + i);
    const canReuse = contiguous && await (reusePlan ??= planReuse());
    const telemetryExpr = options.collectDomTelemetry ? domTelemetryExpression(manifest.output.width, manifest.output.height) : undefined;
    for (let i = 0; i < frames.length; i += windowSize) {
      const window = frames.slice(i, i + windowSize);
      const page = await openPooledPage(url, manifest.output.width, manifest.output.height, init);
      try {
        let previous: Buffer | undefined;
        let previousTelemetry: DomTelemetry | undefined;
        let capturedFrames = 0, reusedFrames = 0;
        for (const frame of window) {
          const reuse = canReuse && previous && canReuse(frame);
          if (!reuse) await page.evaluate(`window.__ROOKIE_RUNTIME__.seek(${frame},${JSON.stringify(overrides[frame] ?? [])})`);
          for (const row of index[frame] ?? []) observe.source?.({ frame, clipId: row.clip_id, targetTicks: row.targetTicks,
            sourceIndex: row.sourceIndex, pts: row.pts, timeBase: row.timeBase, sha256: assets.get(row.asset_path)! });
          if (options.sample && !options.sample.has(frame)) continue;
          if (previous && reuse) {
            reusedFrames++;
          } else {
            previous = await page.screenshot(options.scale, options.frameFormat);
            capturedFrames++;
            if (telemetryExpr) {
              try {
                previousTelemetry = await page.evaluate<DomTelemetry>(telemetryExpr);
              } catch {
                previousTelemetry = undefined;
              }
            }
          }
          await receive(frame, previous, telemetryExpr ? previousTelemetry : undefined);
        }
        const gl = await page.evaluate<{ contextLosses: number; webglContexts: number }>("window.__ROOKIE_GL__");
        observe.page?.({ startFrame: window[0], endFrame: window.at(-1)! + 1, frames: window.length,
          totalFrames: capturedFrames + reusedFrames, capturedFrames, reusedFrames, ...gl });
        if (gl.contextLosses) throw new Error("WebGL context lost during frame capture");
      } finally { await page.close(); }
    }
  }
  function capture(...args: Parameters<typeof captureWindows>) {
    return withPageSlot(() => captureWindows(...args));
  }
  async function renderRange(start: number, end: number, file: string, options: RenderRangeOptions = {}) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end <= start || start < 0 || end > manifest.duration_frames)
      throw new RangeError("Invalid render range");
    const step = Math.max(1, Math.floor(options.frameStep ?? 1));
    const allFrames: number[] = [];
    for (let f = start; f < end; f += step) allFrames.push(f);
    if (!allFrames.length) allFrames.push(start);
    const outFps = { num: spec.fps.num, den: spec.fps.den * step };
    const temp = await fs.mkdtemp(path.join(scratch, "shards-"));
    try {
      const shardCap = adaptiveShardLimit(spec, options);
      const count = Math.min(shardCap, Math.max(1, Math.ceil(allFrames.length / 30)));
      const shards = Array.from({ length: count }, (_, i) => {
        const lo = Math.floor(i * allFrames.length / count);
        const hi = Math.floor((i + 1) * allFrames.length / count);
        return { frames: allFrames.slice(lo, hi), name: "shard-" + i + ".mp4" };
      }).filter(s => s.frames.length > 0);
      const jobs = await Promise.allSettled(shards.map(shard =>
        withPageSlot(() => encode(path.join(temp, shard.name), outFps, write =>
          captureWindows(shard.frames, async (frame, bytes) => {
            await observe.frame?.(frame, bytes);
            await write(bytes);
          }, { scale: options.scale, frameFormat: options.frameFormat ?? "jpeg" }), options)),
      ));
      for (const job of jobs) if (job.status === "rejected") throw job.reason;
      const { num, den } = outFps;
      const us = (n: number) => Math.round(n * den * 1e6 / num);
      const lines = shards.map(s => `file ${s.name}\nduration ${us(s.frames.length) / 1e6}`);
      await fs.writeFile(path.join(temp, "list"), lines.join("\n") + "\n");
      await runFfmpeg(["-v", "error", "-f", "concat", "-safe", "1", "-i", "list", "-c:v", "copy", "-an",
        "-video_track_timescale", String(num), "-movie_timescale", String(num), "-y", path.resolve(file)], temp);
    } finally { await fs.rm(temp, { recursive: true, force: true }); }
  }
  return { capture, renderRange, close };
}
