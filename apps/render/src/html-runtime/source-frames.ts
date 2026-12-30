import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { RuntimeManifest } from "@rookie/html-runtime-contract";
import { evaluateSourceTicksAtFrame, SOURCE_TICKS_PER_SECOND, type VideoSpec } from "@rookie/video-spec";
import { envByteBudget } from "../cache-gc";
import { mediaBinaries, runFfmpeg, runFfprobe } from "../ffmpeg";
import { fileSha256 } from "./bundle-server";
import { binaryDigest } from "./tool-identity";

type Asset = RuntimeManifest["assets"][number];
type Plate = { pts: number; sourceIndex: number; timeBase: string; sha256: string };
export type FrameIndex = Record<string, Array<Omit<Plate, "sha256"> & { clip_id: string; asset_path: string; targetTicks: number }>>;
export const frameIndexPath = "assets/frame-index.json";
const pending = new Map<string, Promise<void>>();
const hash = (s: string) => createHash("sha256").update(s).digest("hex");

function selectOrdinals(indices: number[]) {
  const terms: string[] = [];
  for (let i = 0; i < indices.length; i++) {
    const start = indices[i];
    while (i + 1 < indices.length && indices[i + 1] === indices[i] + 1) i++;
    terms.push(start === indices[i] ? `eq(n,${start})` : `between(n,${start},${indices[i]})`);
  }
  return "select='" + terms.join("+") + "'";
}

/** Select on the integer container clock, retaining only the previous PTS and the requested frames. */
async function sourceFrames(source: string, ticks: readonly number[]) {
  if (!ticks.length || ticks.some((t, i) => !Number.isSafeInteger(t) || t < 0 || (i > 0 && t < ticks[i - 1])))
    throw new RangeError("Source ticks must be nonnegative, sorted integers");
  const probe = await runFfprobe(["-v", "error", "-select_streams", "v:0", "-show_entries",
    "stream=time_base,start_pts,duration_ts,codec_name:stream_tags=alpha_mode", "-of", "json", source]);
  const data: { streams: { time_base: string; start_pts?: number; duration_ts?: number; codec_name: string; tags?: Record<string, string> }[] } = JSON.parse(probe.stdout);
  const stream = data.streams[0], timeBase = stream?.time_base;
  if (!timeBase || !/^[1-9]\d*\/[1-9]\d*$/.test(timeBase)) throw new Error("Source has no video time base");
  const [num, den] = timeBase.split("/").map(BigInt);
  const scale = num * BigInt(SOURCE_TICKS_PER_SECOND);
  const { ffprobe } = await mediaBinaries();
  const child = spawn(ffprobe, ["-v", "error", "-select_streams", "v:0", "-show_entries",
    "frame=best_effort_timestamp,duration,pkt_duration", "-of", "compact", source], { stdio: ["ignore", "pipe", "pipe"] });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr = (stderr + chunk).slice(-8192); });
  const closed = new Promise<number | null | Error>(resolve => {
    child.once("error", resolve);
    child.once("close", resolve);
  });
  const rows: { sourceIndex: number; pts: number; timeBase: string }[] = [];
  let previous: number | undefined, ordinal = -1, origin = 0n, duration = NaN;
  function finishBefore(boundary: bigint) {
    while (rows.length < ticks.length && BigInt(ticks[rows.length]) * den < boundary) {
      if (previous === undefined) throw new RangeError("Source frame precedes the video presentation window");
      rows.push({ sourceIndex: ordinal, pts: previous, timeBase });
    }
  }
  try {
    for await (const line of lines) {
      if (!line.startsWith("frame|")) continue;
      const pts = Number(/\|best_effort_timestamp=(-?\d+)(?:\||$)/.exec(line)?.[1]);
      if (!Number.isSafeInteger(pts) || (previous !== undefined && pts <= previous))
        throw new Error("Expected strictly increasing source video PTS");
      if (previous === undefined) origin = BigInt(stream.start_pts ?? pts);
      finishBefore((BigInt(pts) - origin) * scale);
      ordinal++;
      previous = pts;
      duration = Number(/\|duration=(\d+)(?:\||$)/.exec(line)?.[1] ?? /\|pkt_duration=(\d+)(?:\||$)/.exec(line)?.[1]);
    }
    const code = await closed;
    if (code !== 0) throw new Error("Source frame probe failed: " + (stderr || code));
    if (previous === undefined) throw new Error("Source has no video presentation timestamps");
    const end = stream.duration_ts ?? (previous - Number(origin) + duration);
    if (!Number.isSafeInteger(end) || end <= 0) throw new Error("Missing exclusive source video end timestamp");
    if (BigInt(ticks.at(-1)!) * den >= BigInt(end) * scale)
      throw new RangeError("Source frame is outside the video presentation window");
    finishBefore(BigInt(end) * scale);
    const alpha = stream.tags?.alpha_mode === "1" || stream.tags?.ALPHA_MODE === "1";
    const decoder = alpha && ({ vp9: "libvpx-vp9", vp8: "libvpx" } as Record<string, string>)[stream.codec_name];
    if (alpha && !decoder) throw new Error("Unsupported WebM alpha codec");
    return { rows, decoder };
  } finally {
    lines.close();
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await closed;
  }
}

export async function selectSourceFrames(source: string, ticks: readonly number[]) {
  return (await sourceFrames(source, ticks)).rows;
}

async function extract(source: string, ticks: number[], dir: string) {
  const { rows: selected, decoder } = await sourceFrames(source, ticks);
  const ordinals = [...new Set(selected.map(row => row.sourceIndex))];
  const script = path.join(dir, "select.txt");
  await fs.writeFile(script, selectOrdinals(ordinals));
  // Decode presentation order exactly once, including reordered B frames and VFR. No fps converter or timestamp seek.
  await runFfmpeg(["-v", "error", "-threads", "2", ...(decoder ? ["-c:v", decoder] : []), "-i", source, "-map", "0:v:0", "-an", "-sn",
    "-filter_script:v", script, "-fps_mode", "passthrough", "-frames:v", String(ordinals.length), "-start_number", "0",
    "-pix_fmt", decoder ? "rgba" : "rgb24", "-threads", "2", "-compression_level", "1", path.join(dir, "%09d.png")]);
  const hashes = new Map<number, string>();
  const stored = new Set<string>();
  let size = 0;
  for (const [i, sourceIndex] of ordinals.entries()) {
    const file = path.join(dir, String(i).padStart(9, "0") + ".png"), sha256 = await fileSha256(file);
    if (!stored.has(sha256)) { size += (await fs.stat(file)).size; stored.add(sha256); }
    await fs.rename(file, path.join(dir, sha256 + ".png"));
    hashes.set(sourceIndex, sha256);
  }
  await fs.unlink(script);
  const metadata = JSON.stringify(selected.map(row => ({ ...row, sha256: hashes.get(row.sourceIndex)! })));
  await fs.writeFile(path.join(dir, "index.json"), metadata);
  await fs.writeFile(path.join(dir, "size"), String(size + Buffer.byteLength(metadata)));
}

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
function dead(pid: number) {
  try { process.kill(pid, 0); return false; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") return true; throw error; }
}

async function recoverAdmission(dir: string) {
  // A process killed between closing admission and removing the directory leaves its PID on the retiring index.
  try {
    for (const name of await fs.readdir(dir)) {
      const pid = /^retiring-(\d+)-/.exec(name)?.[1];
      if (pid && dead(Number(pid))) await fs.rename(path.join(dir, name), path.join(dir, "index.json"));
    }
  } catch (error) { if (!missing(error)) throw error; }
}

async function pinPlates(root: string, key: string, source: string, ticks: number[], lease: string) {
  const dir = path.join(root, key), index = path.join(dir, "index.json");
  for (;;) {
    try {
      await fs.link(index, lease);
      return dir;
    } catch (error) { if (!missing(error)) throw error; }
    await recoverAdmission(dir);
    let job = pending.get(dir);
    if (!job) {
      job = (async () => {
        const temp = await fs.mkdtemp(path.join(root, ".extract-" + process.pid + "-"));
        try {
          await extract(source, ticks, temp);
          try { await fs.rename(temp, dir); }
          catch (error) {
            if (!["ENOTEMPTY", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
          }
        } finally { await fs.rm(temp, { recursive: true, force: true }); }
      })().finally(() => pending.delete(dir));
      pending.set(dir, job);
    }
    await job;
  }
}

async function prunePlates(root: string) {
  const entries = [];
  let total = 0;
  for (const key of await fs.readdir(root)) {
    if (!/^[0-9a-f]{64}$/.test(key)) {
      const owner = /^\.(?:pin|extract|trash)-(\d+)-/.exec(key)?.[1];
      if (owner && dead(Number(owner))) await fs.rm(path.join(root, key), { recursive: true, force: true });
      continue;
    }
    const dir = path.join(root, key), marker = path.join(dir, "size");
    try {
      const size = Number(await fs.readFile(marker, "utf8")), { mtimeMs } = await fs.stat(marker);
      entries.push({ dir, size, mtimeMs });
      total += size;
    } catch (error) { if (!missing(error)) throw error; }
  }
  const maxBytes = envByteBudget("ROOKIE_SOURCE_PLATES_MAX_BYTES", 1536 * 1024 * 1024);
  const expires = Date.now() - 24 * 3600_000;
  for (const { dir, size, mtimeMs } of entries.sort((a, b) => a.mtimeMs - b.mtimeMs)) {
    if (total <= maxBytes && mtimeMs >= expires) break;
    const index = path.join(dir, "index.json"), claim = path.join(dir, "retiring-" + process.pid + "-" + randomUUID());
    // Removing the public index closes admission. Its hard-link count includes every active reader's lease.
    try { await fs.rename(index, claim); }
    catch (error) { if (missing(error)) continue; throw error; }
    if ((await fs.stat(claim)).nlink > 1) { await fs.rename(claim, index); continue; }
    const trash = path.join(root, ".trash-" + process.pid + "-" + randomUUID());
    await fs.rename(dir, trash);
    await fs.rm(trash, { recursive: true, force: true });
    total -= size;
  }
}

async function probeVideoDurationTicks(source: string): Promise<number> {
  const probe = await runFfprobe([
    "-v", "error", "-select_streams", "v:0",
    "-show_entries", "stream=time_base,start_pts,duration_ts:format=duration",
    "-of", "json", source,
  ]);
  const data: {
    streams?: { time_base?: string; duration_ts?: number }[];
    format?: { duration?: string };
  } = JSON.parse(probe.stdout);
  const stream = data.streams?.[0];
  if (stream?.time_base && /^[1-9]\d*\/[1-9]\d*$/.test(stream.time_base) &&
      typeof stream.duration_ts === "number" && Number.isSafeInteger(stream.duration_ts) && stream.duration_ts > 0) {
    const [num, den] = stream.time_base.split("/").map(BigInt);
    const ticks = Number((BigInt(stream.duration_ts) * num * BigInt(SOURCE_TICKS_PER_SECOND)) / den);
    if (Number.isSafeInteger(ticks) && ticks > 0) return ticks;
  }
  const fmtDur = Number(data.format?.duration);
  if (Number.isFinite(fmtDur) && fmtDur > 0) {
    return Math.max(1, Math.floor(fmtDur * SOURCE_TICKS_PER_SECOND));
  }
  throw new Error("Could not determine video duration for program video slot: " + source);
}

/** Include every used override in manifest.assets before sealing the bundle. PNG bytes are shared by content hash. */
export async function prepareSourceFrames(bundleDir: string, spec: VideoSpec, assets: readonly Asset[], sampleFrames?: readonly number[]): Promise<Asset[]> {
  const index: FrameIndex = {};
  const added = new Map<string, Asset>();
  const files = new Map(assets.map(a => [a.path, a.sha256]));
  const requested = new Map<string, { source: string; digest: string; refs: { frame: number; clipId: string; tick: number }[] }>();
  const durationCache = new Map<string, number>();
  for (const track of spec.tracks) for (const clip of track.clips) {
    if (clip.object.kind === "program" && clip.object.video_slots?.length) {
      const scrub = clip.object.scrub;
      const scrubOffset = scrub?.offset ?? 0;
      const sceneStart = scrub?.start ?? clip.start_frame;
      for (const slot of clip.object.video_slots) {
        if (!slot.url.startsWith("assets/") || slot.url.split("/").includes("..") || files.get(slot.url) !== slot.digest)
          throw new Error("Unlisted program video slot source " + slot.url);
        const group = requested.get(slot.digest) ?? { source: slot.url, digest: slot.digest, refs: [] };
        requested.set(slot.digest, group);
        const fullPath = path.join(bundleDir, slot.url);
        let mediaDurTicks = durationCache.get(fullPath);
        if (mediaDurTicks === undefined) {
          mediaDurTicks = await probeVideoDurationTicks(fullPath);
          durationCache.set(fullPath, mediaDurTicks);
        }
        const startTicks = Math.round(slot.start_frame * SOURCE_TICKS_PER_SECOND * spec.fps.den / spec.fps.num);
        const declaredEndTicks = slot.end_frame !== undefined
          ? Math.round(slot.end_frame * SOURCE_TICKS_PER_SECOND * spec.fps.den / spec.fps.num)
          : mediaDurTicks;
        const endTicks = Math.min(mediaDurTicks, declaredEndTicks);
        const spanTicks = Math.max(1, endTicks - startTicks);
        const maxTick = Math.max(startTicks, Math.min(mediaDurTicks - 1, endTicks - 1));
        const syntheticClipId = `${clip.clip_id}::slot::${slot.name}`;
        const addSlot = (frame: number) => {
          const localFrame = Math.max(0, frame + scrubOffset - sceneStart);
          const elapsedTicks = Math.round(localFrame * slot.playback_rate * SOURCE_TICKS_PER_SECOND * spec.fps.den / spec.fps.num);
          const rawTick = slot.loop
            ? startTicks + (elapsedTicks % spanTicks)
            : Math.min(startTicks + elapsedTicks, maxTick);
          const tick = Math.max(0, Math.min(rawTick, Math.max(0, mediaDurTicks! - 1)));
          group.refs.push({ frame, clipId: syntheticClipId, tick });
        };
        if (sampleFrames) {
          for (const frame of sampleFrames) if (clip.start_frame <= frame && frame < clip.end_frame) addSlot(frame);
        } else {
          for (let frame = Math.max(0, clip.start_frame); frame < Math.min(spec.duration_frames, clip.end_frame); frame++) addSlot(frame);
        }
      }
      continue;
    }
    if (clip.object.kind !== "video") continue;
    const source = clip.source!;
    if (!source.url.startsWith("assets/") || source.url.split("/").includes("..") || files.get(source.url) !== source.digest)
      throw new Error("Unlisted video source " + source.url);
    const group = requested.get(source.digest) ?? { source: source.url, digest: source.digest, refs: [] };
    requested.set(source.digest, group);
    const mapping = { fps: spec.fps, source_start_ticks: Math.round((source.start_frame ?? 0) * SOURCE_TICKS_PER_SECOND * spec.fps.den / spec.fps.num),
      playback_rate: clip.playback_rate, source_time_curve: clip.source_time_curve };
    const maxTicks = source.end_frame !== undefined
      ? Math.max(0, Math.round(source.end_frame * SOURCE_TICKS_PER_SECOND * spec.fps.den / spec.fps.num) - 1)
      : undefined;
    const add = (frame: number) => {
      const raw = evaluateSourceTicksAtFrame(mapping, frame - clip.start_frame);
      const clamped = maxTicks !== undefined ? Math.max(0, Math.min(raw, maxTicks)) : Math.max(0, raw);
      group.refs.push({ frame, clipId: clip.clip_id, tick: clamped });
    };
    if (sampleFrames) {
      for (const frame of sampleFrames) if (clip.start_frame <= frame && frame < clip.end_frame) add(frame);
    } else {
      for (let frame = Math.max(0, clip.start_frame); frame < Math.min(spec.duration_frames, clip.end_frame); frame++) add(frame);
    }
  }
  if (requested.size) {
    const root = process.env.ROOKIE_SOURCE_FRAME_CACHE ?? path.join(os.tmpdir(), "repurposer-source-plates");
    await fs.mkdir(root, { recursive: true });
    await fs.mkdir(path.join(bundleDir, "assets/frames"), { recursive: true });
    const binaries = await mediaBinaries();
    const [encoder, probe] = await Promise.all([binaryDigest(binaries.ffmpeg), binaryDigest(binaries.ffprobe)]);
    for (const { source, digest, refs } of requested.values()) {
      if (!refs.length) continue;
      const ticks = [...new Set(refs.map(r => r.tick))].sort((a, b) => a - b);
      const key = hash(JSON.stringify(["alpha-plates-v3", encoder, probe, digest, ticks]));
      const lease = path.join(root, ".pin-" + process.pid + "-" + randomUUID());
      const dir = await pinPlates(root, key, path.join(bundleDir, source), ticks, lease);
      try {
        const plates: Plate[] = JSON.parse(await fs.readFile(lease, "utf8"));
        if (plates.length !== ticks.length || plates.some(p => !/^[0-9a-f]{64}$/.test(p.sha256))) throw new Error("Invalid source frame index");
        const byTick = new Map(ticks.map((tick, i) => [tick, plates[i]]));
        for (const { frame, clipId, tick } of refs) {
          const { sha256, ...timing } = byTick.get(tick)!;
          const asset_path = "assets/frames/" + sha256 + ".png";
          if (!added.has(asset_path)) {
            const from = path.join(dir, sha256 + ".png"), to = path.join(bundleDir, asset_path);
            try { await fs.link(from, to); }
            catch (error) {
              if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
              await fs.copyFile(from, to);
            }
            added.set(asset_path, { path: asset_path, sha256 });
          }
          (index[frame] ??= []).push({ clip_id: clipId, asset_path, targetTicks: tick, ...timing });
        }
        const now = new Date();
        await fs.utimes(path.join(dir, "size"), now, now);
      } finally { await fs.unlink(lease); }
    }
    await prunePlates(root);
  }
  const bytes = JSON.stringify(index);
  await fs.writeFile(path.join(bundleDir, frameIndexPath), bytes);
  return [...added.values(), { path: frameIndexPath, sha256: hash(bytes) }];
}
