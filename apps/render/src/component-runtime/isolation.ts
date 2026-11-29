import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { browserExecutable, executable, renderRoot } from "./platform";

export const SEATBELT = "macos-seatbelt-loopback-and-workdir";
export const CONTAINER = "linux-container-no-net";
export const BWRAP = "linux-bwrap-no-net";
export const SIDECAR = "linux-sidecar-no-net";

export function bwrapArgs(work?: string): string[] {
  const repo = path.resolve(renderRoot, "../..");
  const reads = ["/usr", "/bin", "/lib", "/lib64", "/etc/fonts", "/etc/ld.so.cache",
    path.join(repo, "node_modules"), path.join(repo, "packages"), path.join(renderRoot, "node_modules"),
    path.join(renderRoot, "src"), path.join(renderRoot, "package.json"), path.join(renderRoot, "tsconfig.json")];
  for (const binary of [process.execPath, browserExecutable()]) {
    if (binary && !reads.some(root => binary.startsWith(root + "/"))) reads.push(binary);
  }
  return ["--die-with-parent", "--unshare-all", "--unshare-net", "--cap-drop", "ALL",
    ...reads.filter(existsSync).flatMap(p => ["--ro-bind", p, p]), "--proc", "/proc", "--dev", "/dev",
    "--dir", "/tmp", ...(work ? ["--bind", work, work, "--ro-bind", path.join(work, "public"), path.join(work, "public"), "--chdir", work] : []), "--remount-ro", "/"];
}

function containerVerified(): boolean {
  // Check the kernel view rather than trusting an operator-supplied mode flag.
  const mounts = readFileSync("/proc/self/mountinfo", "utf8").trim().split("\n").map(l => l.split(" "));
  const repo = path.resolve(renderRoot, "../..");
  const status = readFileSync("/proc/self/status", "utf8");
  // A no-net namespace can still list dormant kernel tunnel devices.
  const devices = readdirSync("/sys/class/net", { withFileTypes: true }).filter(d => d.isSymbolicLink());
  const onlyLoopbackUp = devices.some(d => d.name === "lo") && devices.every(d => {
    const flags = Number(readFileSync(`/sys/class/net/${d.name}/flags`, "utf8").trim());
    return Number.isInteger(flags) && (d.name === "lo" || (flags & 1) === 0);
  });
  return onlyLoopbackUp &&
    process.getuid?.() !== 0 && /^CapPrm:\s*0+$/m.test(status) && /^CapEff:\s*0+$/m.test(status) && /^NoNewPrivs:\s*1$/m.test(status) &&
    mounts.some(m => m[4] === "/" && m[5].split(",").includes("ro")) &&
    mounts.filter(m => m[4] === repo || m[4].startsWith(repo + "/")).every(m => m[5].split(",").includes("ro")) &&
    mounts.some(m => m[4] === (process.env.COMPONENT_STAGED_DIR ?? "/run/staged") && m[5].split(",").includes("ro")) &&
    executable("/usr/bin/flock") &&
    mounts.some(m => m[4] === "/tmp" && m[m.indexOf("-") + 1] === "tmpfs");
}

function bwrapVerified() {
  if (!executable("/usr/bin/bwrap")) return false;
  // Probe the actual mount and namespace configuration. Some Linux hosts
  // install bubblewrap but disallow unprivileged user namespaces.
  execFileSync("/usr/bin/bwrap", [...bwrapArgs(), "--", process.execPath, "--version"],
    { stdio: "ignore", timeout: 2000 });
  return true;
}

export function verifiedLinuxIsolation(mode = process.env.COMPONENT_ISOLATION_MODE,
  probes = { container: containerVerified, bwrap: bwrapVerified }) {
  try {
    if (mode === "container-no-net" && probes.container()) return CONTAINER;
    if (mode === "bwrap" && probes.bwrap()) return BWRAP;
  } catch { return "disabled"; }
  return "disabled";
}

export function localIsolation() {
  if (!browserExecutable() || !executable("/bin/ps") || !executable("/usr/bin/du")) return "disabled";
  if (process.platform === "darwin" && executable("/usr/bin/sandbox-exec")) {
    try {
      execFileSync("/usr/bin/sandbox-exec", ["-p", "(version 1)(allow default)(deny network-outbound)", "/usr/bin/true"],
        { stdio: "ignore", timeout: 2000 });
      return SEATBELT;
    } catch { return "disabled"; }
  }
  return process.platform === "linux" ? verifiedLinuxIsolation() : "disabled";
}
