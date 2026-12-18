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
import { createPage, launchChrome, type FrameFormat } from "./cdp";
import { frameReuse, isStaticProgramSource } from "./frame-state";
import { frameIndexPath, type FrameIndex } from "./source-frames";
export { resolveChrome } from "./cdp";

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
        (fx && (fx.fisheye || fx.thermal || fx.posterize)) ||
        clip.primitives?.motion_blur ||
        (clip.object.kind === "adjustment" && (clip.object.blur_px ?? 0) > 0) ||
        clip.animations.some(a => a.property === "fx.fisheye" || a.property === "fx.thermal" || a.property === "filter.motion_blur")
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
      isStaticProgramSource(object.source, object.program_kind)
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
  let chrome: Awaited<ReturnType<typeof launchChrome>>;
  const close = async () => {
    try { if (chrome) await chrome.close(); }
    finally {
      if (server.listening) {
        const closed = once(server, "close");
        server.close();
        server.closeAllConnections();
        await closed;
      }
      await fs.rm(scratch, { recursive: true, force: true });
    }
  };
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    chrome = await launchChrome(path.join(scratch, "profile"));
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
  async function captureWindows(frames: readonly number[], receive: (frame: number, bytes: Buffer) => void | Promise<void>,
    options: { sample?: ReadonlySet<number>; singlePage?: boolean; scale?: number; frameFormat?: FrameFormat } = {}) {
    if (frames.some(n => !Number.isSafeInteger(n) || n < 0 || n >= manifest.duration_frames)) throw new RangeError("Invalid capture frame");
    const windowSize = options.singlePage ? frames.length : pageFrames;
    const contiguous = !options.sample && frames.length > 1 && frames.every((f, i) => f === frames[0] + i);
    const canReuse = contiguous && await (reusePlan ??= planReuse());
    for (let i = 0; i < frames.length; i += windowSize) {
      const window = frames.slice(i, i + windowSize);
      const page = await createPage(chrome.endpoint, url, manifest.output.width, manifest.output.height, init);
      try {
        let previous: Buffer | undefined;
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
          }
          await receive(frame, previous);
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
