import { execFile, execFileSync, spawn } from "node:child_process";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { browserExecutable, MAX_ACTIVE_BAKES, MAX_QUEUED_BAKES } from "./platform";
import { BWRAP, SEATBELT, SIDECAR, bwrapArgs, localIsolation } from "./isolation";
import { ComponentBakeError, forwardBake, sidecarVerified } from "./sidecar";
export { ComponentBakeError } from "./sidecar";
import type { ComponentBakeRequest } from "./contract";

const require = createRequire(import.meta.url);
const WORKER = fileURLToPath(new URL("./worker.ts", import.meta.url));
const TSX_CLI = require.resolve("tsx/cli");
const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));
const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
const MAX_RESULT_BYTES = 40 * 1024 * 1024;
const BAKE_TIMEOUT_MS = 240_000;
const CPU_SECONDS = 220;
const MEMORY_KB = 8 * 1024 * 1024;
const TEMP_QUOTA_KB = 512 * 1024;
let activeBakes = 0;
const waiters: Array<() => void> = [];

export async function componentIsolation() {
  if (process.env.COMPONENT_BAKE_ENABLED !== "true") return "disabled";
  if (process.platform === "linux" && process.env.COMPONENT_ISOLATION_MODE === "sidecar-no-net") {
    return await sidecarVerified() ? SIDECAR : "disabled";
  }
  return localIsolation();
}

export async function componentBakeEnabled() {
  return await componentIsolation() !== "disabled";
}

function diagnosticTail(value: string): string {
  return value.trim().slice(-4000);
}

function quoted(value: string): string {
  return JSON.stringify(value);
}

export function sandboxProfile(work: string): string {
  const home = os.homedir();
  const readable = [
    path.join(REPO_ROOT, "node_modules"),
    path.join(REPO_ROOT, "apps", "render"),
    path.join(REPO_ROOT, "packages"),
    work,
  ];
  return [
    "(version 1)",
    "(allow default)",
    "(deny network-outbound)",
    '(allow network-outbound (remote tcp "localhost:*") (local unix))',
    '(deny network-outbound (remote tcp "localhost:5432") (remote tcp "localhost:3306") (remote tcp "localhost:6379"))',
    "(deny file-write*)",
    `(allow file-write* (subpath ${quoted(work)}) (literal "/dev/null") (literal "/dev/urandom"))`,
    `(deny file-read* (subpath ${quoted(home)}))`,
    `(allow file-read-metadata (literal "/Users") (literal ${quoted(home)}) (literal ${quoted(path.resolve(REPO_ROOT))}) (literal ${quoted(path.join(REPO_ROOT, "apps"))}))`,
    `(allow file-read* ${readable.map((root) => `(subpath ${quoted(root)})`).join(" ")})`,
  ].join("\n");
}

export async function bakeComponent(request: ComponentBakeRequest): Promise<unknown> {
  if (activeBakes < MAX_ACTIVE_BAKES) activeBakes++;
  else {
    if (waiters.length >= MAX_QUEUED_BAKES) throw new ComponentBakeError("component bake queue is full", false);
    await new Promise<void>(resolve => waiters.push(resolve));
  }
  try {
    const isolation = await componentIsolation();
    if (isolation === "disabled") throw new ComponentBakeError("no verified isolated component runner", false, true);
    if (isolation === SIDECAR) return await forwardBake(request);
    const work = await fs.mkdtemp(path.join(os.tmpdir(), "remotion-project-"));
    try { return await runWorker(request, await fs.realpath(work), isolation); }
    finally { await fs.rm(work, { recursive: true, force: true }); }
  } finally {
    const next = waiters.shift();
    if (next) next(); // Transfer the occupied slot directly to the oldest waiter.
    else activeBakes--;
  }
}

async function runWorker(request: ComponentBakeRequest, realWork: string, isolation: string) {
  const requestPath = path.join(realWork, "request.json");
  const resultPath = path.join(realWork, "result.json");
  const profilePath = path.join(realWork, "runner.sb");
  const temp = path.join(realWork, "tmp");
  await fs.mkdir(temp);
  await fs.writeFile(requestPath, JSON.stringify(request), "utf8");
  const command = [process.execPath, TSX_CLI, WORKER, requestPath, resultPath];
  if (isolation === SEATBELT) {
    await fs.writeFile(profilePath, sandboxProfile(realWork), "utf8");
    command.unshift(SANDBOX_EXEC, "-f", profilePath);
  } else if (isolation === BWRAP) {
    command.unshift("/usr/bin/bwrap", ...bwrapArgs(realWork), "--");
  }
  const shellLimits = `set -e; ulimit -t ${CPU_SECONDS}; ulimit -n 256; ulimit -f 262144; exec "$@"`;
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
      COMPONENT_BROWSER_EXECUTABLE: browserExecutable(),
      COMPONENT_WORKER_ISOLATION: isolation,
      COMPONENT_MAX_ACTIVE_BAKES: String(MAX_ACTIVE_BAKES),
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
  const timer = setTimeout(() => { timedOut = true; killGroup(); }, BAKE_TIMEOUT_MS);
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
        resourceFailure = "component bake exceeded its 8GiB process-group memory budget";
        killGroup();
      }
      execFile("/usr/bin/du", ["-sk", realWork], (duError, duOutput) => {
        monitorBusy = false;
        if (finished) return;
        if (duError) { resourceFailure = "component temporary storage monitor failed"; killGroup(); return; }
        const used = Number.parseInt(duOutput.trim().split(/\s+/, 1)[0] ?? "0", 10);
        if (used > TEMP_QUOTA_KB) {
          resourceFailure = "component bake exceeded its 512MiB temporary-storage budget";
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
      throw new ComponentBakeError(
        `component bake exceeded its 240s process budget${diagnostics ? `: ${diagnostics}` : ""}`,
        false,
      );
    }
    if (resourceFailure) throw new ComponentBakeError(resourceFailure, false);
    if (exitCode === null) throw new ComponentBakeError("component worker was terminated by a signal", false);
    if (exitCode !== 0) {
      throw new ComponentBakeError(diagnosticTail(stderr || stdout) || `bake worker exited ${exitCode}`);
    }
    const stat = await fs.stat(resultPath);
    if (stat.size > MAX_RESULT_BYTES) throw new ComponentBakeError("component bake result exceeded its byte budget", false);
    return JSON.parse(await fs.readFile(resultPath, "utf8"));
  } catch (error) {
    if (error instanceof SyntaxError) throw new ComponentBakeError("bake worker returned malformed JSON", false);
    throw error;
  } finally {
    finished = true;
    clearTimeout(timer);
    clearInterval(monitor);
    killGroup();
  }
}
