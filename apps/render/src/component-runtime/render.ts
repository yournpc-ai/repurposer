import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import type { VideoSpec } from "@repurposer/video-spec";
import { CACHE_DIR, verifyDigest } from "../stage";
import { stageVideoSpecSources } from "../video/staging";
import { hasAudio } from "../video/raw";
import { sourcesForSpec } from "./policy";
import { execFile, execFileSync, spawn } from "node:child_process";
import fs from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { browserExecutable, MAX_ACTIVE_BAKES, MAX_QUEUED_BAKES } from "./platform";
import { BWRAP, CONTAINER, SEATBELT, SIDECAR, bwrapArgs, localIsolation } from "./isolation";
import { ComponentRenderError, forwardRender, sidecarVerified } from "./sidecar";
export { ComponentRenderError } from "./sidecar";
import type { IsolatedRequest } from "./sidecar";

const require = createRequire(import.meta.url);
const WORKER = fileURLToPath(new URL("./worker.ts", import.meta.url));
const TSX_LOADER = require.resolve("tsx");
const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));
const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
const sharedStage = process.env.COMPONENT_STAGED_DIR ?? "/run/staged";
const RENDER_TIMEOUT_MS = 600_000;
const CPU_SECONDS = 1800;
const MEMORY_KB = 8 * 1024 * 1024;
const TEMP_QUOTA_KB = 2 * 1024 * 1024;
let activeRenders = 0;
const waiters: Array<() => void> = [];

export async function componentIsolation() {
  if (process.env.COMPONENT_BAKE_ENABLED === "false") return "disabled";
  if (process.platform === "linux" && process.env.COMPONENT_ISOLATION_MODE === "sidecar-no-net") {
    return await sidecarVerified() ? SIDECAR : "disabled";
  }
  return localIsolation();
}

function diagnosticTail(value: string): string {
  return value.trim().slice(-4000);
}

function quoted(value: string): string {
  return JSON.stringify(value);
}

export function sandboxProfile(work: string, ports: number[] = []): string {
  const readable = ["/System", "/usr/bin", "/usr/sbin", "/usr/lib", "/usr/share", "/usr/libexec", "/bin", "/sbin", "/Library/Fonts", "/Library/Apple",
    "/private/etc", "/dev", process.execPath,
    path.join(REPO_ROOT, "node_modules"), path.join(REPO_ROOT, "packages"),
    path.join(REPO_ROOT, "apps/render/src"), path.join(REPO_ROOT, "apps/render/node_modules"), work];
  return [
    "(version 1)", "(allow default)", "(deny network-outbound)",
    ...ports.map(port => `(allow network-outbound (remote tcp "localhost:${port}"))`),
    "(deny file-read-data)", "(deny file-write*)",
    `(allow file-read-data (literal "/") ${readable.map(p => `(subpath ${quoted(p)})`).join(" ")}
      (literal ${quoted(path.join(REPO_ROOT, "apps/render/package.json"))})
      (literal ${quoted(path.join(REPO_ROOT, "apps/render/tsconfig.json"))}))`,
    `(allow file-write* (subpath ${quoted(work)}) (literal "/dev/null") (literal "/dev/urandom"))`,
    `(deny file-write* (subpath ${quoted(path.join(work, "public"))}))`,
  ].join("\n");
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>(resolve => server.close(() => resolve()));
  return port;
}

export async function withRenderSlot<T>(run: () => Promise<T>) {
  if (activeRenders < MAX_ACTIVE_BAKES) activeRenders++;
  else {
    if (waiters.length >= MAX_QUEUED_BAKES) throw new ComponentRenderError("component render queue is full", false);
    await new Promise<void>(resolve => waiters.push(resolve));
  }
  try {
    return await run();
  } finally {
    const next = waiters.shift();
    if (next) next(); // Transfer the occupied slot directly to the oldest waiter.
    else activeRenders--;
  }
}

const stagedName = /^[a-f0-9]{40}(?:\.[a-z0-9]{1,8})?$/i;

export function auditedSources(spec: VideoSpec, input?: Record<string, unknown>) {
  try { return sourcesForSpec(spec, input); }
  catch (error) { throw new ComponentRenderError(String(error).slice(-4000)); }
}

// flock(2) locks the inherited open file description. The Node parent owns it
// until close, including while a disconnected client waits for worker cleanup.
async function withDirectoryLock<T>(dir: string, run: () => Promise<T>) {
  const file = await fs.open(dir, "r");
  try {
    const lock = spawn("/usr/bin/flock", ["-x", "3"], { stdio: ["ignore", "ignore", "ignore", file.fd] });
    await new Promise<void>((resolve, reject) => {
      lock.once("error", reject);
      lock.once("close", code => code === 0 ? resolve() : reject(new Error("could not lock staged directory")));
    });
    return await run();
  } finally { await file.close(); }
}

async function stageJob(work: string, spec: VideoSpec) {
  const staged = path.join(work, "public/__staged__");
  await fs.mkdir(staged, { recursive: true });
  const copies = new Map<string, Promise<void>>();
  const local = await stageVideoSpecSources(spec, async (url) => {
    const name = url.split("/").pop()!;
    if (!stagedName.test(name) || url !== `http://127.0.0.1:${process.env.RENDER_PORT ?? 3001}/cache/${name}`) {
      throw new Error("isolated render requires a staged asset");
    }
    if (!copies.has(name)) copies.set(name, fs.copyFile(path.join(CACHE_DIR, name), path.join(staged, name)));
    await copies.get(name);
    return "/public/__staged__/" + name;
  });
  for (const track of local.tracks) for (const { object } of track.clips) {
    if (object.kind !== "custom_component") continue;
    const sizes = await Promise.all(object.resources.map(async r => (await fs.stat(path.join(work, r.url))).size));
    if (sizes.some(size => !size || size > 16 * 1024 * 1024) ||
        sizes.reduce((a, b) => a + b, 0) > 32 * 1024 * 1024) throw new Error("component resources exceed their byte budget");
  }
  await verifyStagedSpec(work, local);
  return local;
}

export async function renderIsolatedVideo(spec: VideoSpec, input: Record<string, unknown> | undefined, destination: string) {
  const sources = auditedSources(spec, input);
  await withRenderSlot(async () => {
    const isolation = await componentIsolation();
    if (isolation === "disabled") throw new ComponentRenderError("no verified isolated component runner", false);
    if (isolation === SIDECAR) {
      // Each offline container has a dedicated volume. Publish only one job
      // at a time, even across host restarts or multiple render processes.
      await withDirectoryLock(sharedStage, async () => {
        const removeJob = (dir: string) => withDirectoryLock(dir, () => fs.rm(dir, { recursive: true }));
        for (const entry of await fs.readdir(sharedStage)) {
          if (!jobId.test(entry)) throw new Error("unexpected entry on component staging volume");
          await removeJob(path.join(sharedStage, entry));
        }
        const job = randomUUID(), work = path.join(sharedStage, job);
        await fs.mkdir(work);
        try {
          await forwardRender({ spec: await stageJob(work, spec), component_sources: sources, job }, destination);
        } finally { await removeJob(work); }
      });
      return;
    }
    if (isolation === CONTAINER) throw new ComponentRenderError("container renders require a sidecar job", false);
    const work = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "isolated-video-")));
    try { await runWorker({ spec: await stageJob(work, spec), component_sources: sources }, work, isolation, destination); }
    finally { await fs.rm(work, { recursive: true, force: true }); }
  });
}

const jobId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

async function verifyStagedSpec(work: string, spec: VideoSpec) {
  await stageVideoSpecSources(spec, async (url, _key, digest) => {
    const name = url.slice("/public/__staged__/".length);
    if (!stagedName.test(name) || url !== "/public/__staged__/" + name || !digest) throw new Error("invalid staged reference");
    await verifyDigest(path.join(work, "public/__staged__", name), digest);
    return url;
  });
}

export async function renderSidecarJob(job: string, request: IsolatedRequest, send: (file: string) => Promise<void>) {
  if (!jobId.test(job) || !process.env.COMPONENT_LISTEN_SOCKET || await componentIsolation() !== CONTAINER) {
    throw new ComponentRenderError("no verified sidecar job", false);
  }
  const dir = path.join(sharedStage, job);
  await withRenderSlot(() => withDirectoryLock(dir, async () => {
    const entries = await fs.readdir(sharedStage);
    if (entries.length !== 1 || entries[0] !== job) throw new Error("staged volume is not exclusive to this job");
    await verifyStagedSpec(dir, request.spec);
    const work = await fs.mkdtemp(path.join(os.tmpdir(), "isolated-video-"));
    try {
      const result = path.join(work, "result");
      await runWorker(request, work, CONTAINER, result, path.join(dir, "public"));
      await send(result);
    } finally { await fs.rm(work, { recursive: true, force: true }); }
  }));
}

async function runWorker(request: IsolatedRequest, realWork: string, isolation: string, destination: string,
                         publicDir = path.join(realWork, "public")) {
  const requestPath = path.join(realWork, "request.json");
  const resultPath = path.join(realWork, hasAudio(request.spec) ? "mix.mov" : "raw.mp4");
  const profilePath = path.join(realWork, "runner.sb");
  const temp = path.join(realWork, "tmp");
  await fs.mkdir(temp);
  await fs.writeFile(requestPath, JSON.stringify(request), "utf8");
  const command = [process.execPath, "--import", TSX_LOADER, WORKER, requestPath, resultPath, publicDir];
  let browser = browserExecutable();
  let port: number | undefined;
  if (isolation === SEATBELT) {
    port = await freePort();
    let cdp = await freePort();
    while (cdp === port) cdp = await freePort();
    const wrapper = path.join(realWork, "chrome");
    await fs.writeFile(wrapper, `#!/bin/sh\nexec "$COMPONENT_CHROME" "$@" --remote-debugging-port=${cdp}\n`, { mode: 0o700 });
    browser = wrapper;
    await fs.writeFile(profilePath, sandboxProfile(realWork, [port, cdp]), "utf8");
    command.unshift(SANDBOX_EXEC, "-f", profilePath);
  } else if (isolation === BWRAP) {
    command.unshift("/usr/bin/bwrap", ...bwrapArgs(realWork), "--");
  }
  const shellLimits = `set -e; ulimit -t ${CPU_SECONDS}; ulimit -n 1024; ulimit -f 2097152; exec "$@"`;
  const child = spawn("/bin/sh", [
    "-c", shellLimits, "component-runner", ...command,
  ], {
    cwd: realWork,
    detached: true,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: realWork,
      TMPDIR: temp,
      NODE_NO_WARNINGS: "1",
      NO_PROXY: "*",
      COMPONENT_BROWSER_EXECUTABLE: browser,
      COMPONENT_CHROME: browserExecutable(),
      COMPONENT_RENDER_PORT: port?.toString(),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  let stdout = "";
  child.stderr.on("data", (chunk: Buffer) => { stderr = diagnosticTail(stderr + chunk.toString()); });
  child.stdout.on("data", (chunk: Buffer) => { stdout = diagnosticTail(stdout + chunk.toString()); });
  let timedOut = false;
  let resourceFailure: string | null = null;
  const trackedGroups = new Set<number>(child.pid ? [child.pid] : []);
  const collectDescendantGroups = () => {
    if (child.pid === undefined) return false;
    try {
      const rows = execFileSync("/bin/ps", ["-A", "-o", "pid=,ppid=,pgid="], { encoding: "utf8" })
        .split("\n")
        .map((line) => line.trim().split(/\s+/).map(Number))
        .filter(([pid, ppid, pgid]) => Number.isFinite(pid) && Number.isFinite(ppid) && Number.isFinite(pgid));
      const descendants = new Set<number>([child.pid]);
      let changed = true;
      while (changed) {
        changed = false;
        for (const [pid, ppid] of rows) {
          if (!descendants.has(pid) && descendants.has(ppid)) {
            descendants.add(pid);
            changed = true;
          }
        }
      }
      for (const [pid, , pgid] of rows) if (descendants.has(pid)) trackedGroups.add(pgid);
      return true;
    } catch { return false; }
  };
  const killGroup = () => {
    if (child.pid === undefined) return;
    // Chrome creates its own process group. Track the whole descendant tree,
    // not just the shell's pgid, and retain those groups after orphaning.
    collectDescendantGroups();
    for (const group of trackedGroups) {
      try { process.kill(-group, "SIGKILL"); } catch { /* already reaped */ }
    }
  };
  const timer = setTimeout(() => { timedOut = true; killGroup(); }, RENDER_TIMEOUT_MS);
  let monitorBusy = false;
  let finished = false;
  const monitor = setInterval(() => {
    if (monitorBusy || child.pid === undefined) return;
    monitorBusy = true;
    if (!collectDescendantGroups()) {
      resourceFailure = "component process-group monitor failed";
      killGroup();
      return;
    }
    execFile("/bin/ps", ["-A", "-o", "pgid=,rss="], (error, output) => {
      if (finished) return;
      if (error) {
        monitorBusy = false;
        resourceFailure = "component RSS monitor failed";
        killGroup();
        return;
      }
      const rss = output.split("\n").reduce((sum, line) => {
        const [pgid, kb] = line.trim().split(/\s+/).map(Number);
        return trackedGroups.has(pgid) && Number.isFinite(kb) ? sum + kb : sum;
      }, 0);
      if (rss > MEMORY_KB) {
        resourceFailure = "component render exceeded its 8GiB process-group memory budget";
        killGroup();
      }
      execFile("/usr/bin/du", ["-sk", realWork], (duError, duOutput) => {
        monitorBusy = false;
        if (finished) return;
        if (duError) { resourceFailure = "component temporary storage monitor failed"; killGroup(); return; }
        const used = Number.parseInt(duOutput.trim().split(/\s+/, 1)[0] ?? "0", 10);
        if (used > TEMP_QUOTA_KB) {
          resourceFailure = "component render exceeded its 2GiB temporary-storage budget";
          killGroup();
        }
      });
    });
  }, 2000);
  monitor.unref();

  try {
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code) => resolve(code));
    });
    if (timedOut) {
      const diagnostics = diagnosticTail(stderr || stdout);
      throw new ComponentRenderError(
        `component render exceeded its ${RENDER_TIMEOUT_MS / 1000}s process budget${diagnostics ? `: ${diagnostics}` : ""}`,
        false,
      );
    }
    if (resourceFailure) throw new ComponentRenderError(resourceFailure, false);
    if (exitCode === null) throw new ComponentRenderError("component worker was terminated by a signal", false);
    if (exitCode !== 0) {
      throw new ComponentRenderError(diagnosticTail(stderr || stdout) || `render worker exited ${exitCode}`);
    }
    const result = await fs.open(resultPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const stat = await result.stat();
      if (!stat.isFile() || !stat.size || stat.size > TEMP_QUOTA_KB * 1024) {
        throw new ComponentRenderError("isolated renderer produced invalid output", false);
      }
      await pipeline(result.createReadStream(), createWriteStream(destination));
    } finally { await result.close(); }
  } finally {
    finished = true;
    clearTimeout(timer);
    clearInterval(monitor);
    killGroup();
  }
}
