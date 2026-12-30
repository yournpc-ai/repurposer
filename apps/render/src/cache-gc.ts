/**
 * Unified disk cache LRU/TTL garbage collection and orphan directory sweeping for apps/render.
 *
 * Every persistent cache directory in os.tmpdir() gets a bounded byte budget and TTL,
 * and startup sweeps dead-PID orphan Chrome profiles and interrupted review directories.
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const ORPHAN_STALE_MS = 30 * 60 * 1000;

export function envByteBudget(envName: string, defaultBytes: number): number {
  const raw = process.env[envName];
  if (!raw) return defaultBytes;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : defaultBytes;
}

export function isPidDead(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ESRCH";
  }
}

export async function directorySizeBytes(dirPath: string): Promise<number> {
  let total = 0;
  let entries;
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      total += await directorySizeBytes(full);
    } else if (entry.isFile()) {
      const st = await fs.stat(full).catch(() => null);
      if (st) total += st.size;
    }
  }
  return total;
}

/**
 * Prune flat cache files (e.g. repurposer-scene-cache/*.mp4) by TTL and LRU byte cap.
 */
export async function pruneFileCache(
  root: string,
  maxBytes: number,
  ttlMs = DEFAULT_TTL_MS,
  opts: { suffix?: string; skipPaths?: ReadonlySet<string> } = {},
): Promise<{ removed: number; freedBytes: number }> {
  let names: string[];
  try {
    names = await fs.readdir(root);
  } catch {
    return { removed: 0, freedBytes: 0 };
  }
  const now = Date.now();
  const suffix = opts.suffix;
  const entries: Array<{ full: string; size: number; mtimeMs: number }> = [];
  let removed = 0;
  let freedBytes = 0;

  for (const name of names) {
    const full = path.join(root, name);
    if (opts.skipPaths?.has(full)) continue;
    // Clean up orphaned temporary .scene-* / .concat-* entries older than 30m.
    if (name.startsWith(".")) {
      const st = await fs.stat(full).catch(() => null);
      if (st && now - st.mtimeMs > ORPHAN_STALE_MS) {
        const bytes = st.isDirectory() ? await directorySizeBytes(full) : st.size;
        await fs.rm(full, { recursive: true, force: true }).catch(() => {});
        removed++;
        freedBytes += bytes;
      }
      continue;
    }
    if (suffix && !name.endsWith(suffix)) continue;
    const st = await fs.stat(full).catch(() => null);
    if (!st || !st.isFile()) continue;
    entries.push({ full, size: st.size, mtimeMs: st.mtimeMs });
  }

  let totalBytes = entries.reduce((sum, e) => sum + e.size, 0);
  entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
  for (const entry of entries) {
    const expired = now - entry.mtimeMs > ttlMs;
    if (!expired && totalBytes <= maxBytes) break;
    await fs.rm(entry.full, { force: true }).catch(() => {});
    totalBytes -= entry.size;
    removed++;
    freedBytes += entry.size;
  }
  return { removed, freedBytes };
}

/**
 * Prune directory-per-entry caches (e.g. repurposer-four-bus-audio, repurposer-render-artifacts,
 * repurposer-runtime-bundles) by TTL and LRU byte cap.
 */
export async function pruneDirCache(
  root: string,
  maxBytes: number,
  ttlMs = DEFAULT_TTL_MS,
  opts: { skipPaths?: ReadonlySet<string> } = {},
): Promise<{ removed: number; freedBytes: number }> {
  let dirents;
  try {
    dirents = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return { removed: 0, freedBytes: 0 };
  }
  const now = Date.now();
  const entries: Array<{ full: string; size: number; mtimeMs: number }> = [];
  let removed = 0;
  let freedBytes = 0;

  for (const d of dirents) {
    if (!d.isDirectory()) continue;
    const full = path.join(root, d.name);
    if (opts.skipPaths?.has(full)) continue;
    const st = await fs.stat(full).catch(() => null);
    if (!st) continue;
    const size = await directorySizeBytes(full);
    entries.push({ full, size, mtimeMs: st.mtimeMs });
  }

  let totalBytes = entries.reduce((sum, e) => sum + e.size, 0);
  entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
  for (const entry of entries) {
    const expired = now - entry.mtimeMs > ttlMs;
    if (!expired && totalBytes <= maxBytes) break;
    await fs.rm(entry.full, { recursive: true, force: true }).catch(() => {});
    totalBytes -= entry.size;
    removed++;
    freedBytes += entry.size;
  }
  return { removed, freedBytes };
}

/**
 * Sweep dead-PID orphan `rookie-chrome-pool-*` and stale `rookie-review-*` directories in os.tmpdir().
 */
export async function sweepOrphanTempDirs(
  tmpRoot = os.tmpdir(),
  activeProfileDirs: ReadonlySet<string> = new Set(),
): Promise<{ removed: number; freedBytes: number }> {
  let dirents;
  try {
    dirents = await fs.readdir(tmpRoot, { withFileTypes: true });
  } catch {
    return { removed: 0, freedBytes: 0 };
  }
  const now = Date.now();
  let removed = 0;
  let freedBytes = 0;

  for (const d of dirents) {
    if (!d.isDirectory()) continue;
    const full = path.join(tmpRoot, d.name);
    if (d.name.startsWith("rookie-chrome-pool-")) {
      if (activeProfileDirs.has(full)) continue;
      const pidText = await fs.readFile(path.join(full, ".owner-pid"), "utf8").catch(() => null);
      let shouldRemove = false;
      if (pidText !== null) {
        shouldRemove = isPidDead(Number(pidText.trim()));
      } else {
        const st = await fs.stat(full).catch(() => null);
        // Legacy profile without .owner-pid: only sweep when stale and no active SingletonLock symlink
        if (st && now - st.mtimeMs > ORPHAN_STALE_MS) {
          const lockTarget = await fs.readlink(path.join(full, "SingletonLock")).catch(() => null);
          const lockPid = lockTarget ? Number(lockTarget.split("-").at(-1)) : NaN;
          shouldRemove = !Number.isInteger(lockPid) || isPidDead(lockPid);
        }
      }
      if (shouldRemove) {
        const size = await directorySizeBytes(full);
        await fs.rm(full, { recursive: true, force: true }).catch(() => {});
        removed++;
        freedBytes += size;
      }
    } else if (d.name.startsWith("rookie-review-")) {
      const st = await fs.stat(full).catch(() => null);
      if (st && now - st.mtimeMs > ORPHAN_STALE_MS) {
        const size = await directorySizeBytes(full);
        await fs.rm(full, { recursive: true, force: true }).catch(() => {});
        removed++;
        freedBytes += size;
      }
    }
  }
  return { removed, freedBytes };
}

/**
 * Enforce all render disk cache budgets once at server boot.
 */
export async function sweepRenderCachesOnStartup(tmpRoot = os.tmpdir()) {
  const [orphans, scenes, audio, artifacts, bundles] = await Promise.all([
    sweepOrphanTempDirs(tmpRoot),
    pruneFileCache(
      path.join(tmpRoot, "repurposer-scene-cache"),
      envByteBudget("ROOKIE_SCENE_CACHE_MAX_BYTES", 1536 * 1024 * 1024),
      DEFAULT_TTL_MS,
      { suffix: ".mp4" },
    ),
    pruneDirCache(
      path.join(tmpRoot, "repurposer-four-bus-audio"),
      envByteBudget("ROOKIE_AUDIO_CACHE_MAX_BYTES", 512 * 1024 * 1024),
      DEFAULT_TTL_MS,
    ),
    pruneDirCache(
      path.join(tmpRoot, "repurposer-render-artifacts"),
      envByteBudget("ROOKIE_ARTIFACT_CACHE_MAX_BYTES", 1536 * 1024 * 1024),
      DEFAULT_TTL_MS,
    ),
    pruneDirCache(
      path.join(tmpRoot, "repurposer-runtime-bundles"),
      envByteBudget("ROOKIE_RUNTIME_BUNDLE_MAX_BYTES", 512 * 1024 * 1024),
      DEFAULT_TTL_MS,
    ),
  ]);
  return {
    removed: orphans.removed + scenes.removed + audio.removed + artifacts.removed + bundles.removed,
    freed_mb: Number(
      ((orphans.freedBytes + scenes.freedBytes + audio.freedBytes + artifacts.freedBytes + bundles.freedBytes) / (1024 * 1024)).toFixed(2),
    ),
  };
}
