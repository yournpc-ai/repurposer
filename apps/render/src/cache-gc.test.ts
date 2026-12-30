import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pruneDirCache, pruneFileCache, sweepOrphanTempDirs } from "./cache-gc";

test("pruneFileCache evicts oldest files beyond byte budget while respecting skipPaths", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rookie-gc-file-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const oldFile = path.join(dir, "old.mp4");
  const pinnedFile = path.join(dir, "pinned.mp4");
  const newFile = path.join(dir, "new.mp4");
  await fs.writeFile(oldFile, Buffer.alloc(600));
  await fs.writeFile(pinnedFile, Buffer.alloc(600));
  await fs.writeFile(newFile, Buffer.alloc(600));
  const now = Date.now();
  await fs.utimes(oldFile, (now - 30_000) / 1000, (now - 30_000) / 1000);
  await fs.utimes(pinnedFile, (now - 20_000) / 1000, (now - 20_000) / 1000);
  await fs.utimes(newFile, now / 1000, now / 1000);

  const res = await pruneFileCache(dir, 1000, 3_600_000, {
    suffix: ".mp4",
    skipPaths: new Set([pinnedFile]),
  });
  assert.equal(res.removed, 1);
  const remaining = (await fs.readdir(dir)).sort();
  assert.deepEqual(remaining, ["new.mp4", "pinned.mp4"]);
});

test("pruneDirCache evicts expired and over-budget subdirectories", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rookie-gc-dir-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const a = path.join(dir, "a");
  const b = path.join(dir, "b");
  await fs.mkdir(a);
  await fs.mkdir(b);
  await fs.writeFile(path.join(a, "audio.m4a"), Buffer.alloc(800));
  await fs.writeFile(path.join(b, "audio.m4a"), Buffer.alloc(800));
  const past = (Date.now() - 10_000) / 1000;
  await fs.utimes(a, past, past);

  const res = await pruneDirCache(dir, 1000, 3_600_000);
  assert.equal(res.removed, 1);
  assert.deepEqual(await fs.readdir(dir), ["b"]);
});

test("sweepOrphanTempDirs removes dead-PID chrome profiles and preserves live-PID ones", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rookie-gc-orphan-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const deadProfile = path.join(dir, "rookie-chrome-pool-dead");
  const liveProfile = path.join(dir, "rookie-chrome-pool-live");
  await fs.mkdir(deadProfile);
  await fs.mkdir(liveProfile);
  await fs.writeFile(path.join(deadProfile, ".owner-pid"), "9999999");
  await fs.writeFile(path.join(liveProfile, ".owner-pid"), String(process.pid));

  const res = await sweepOrphanTempDirs(dir);
  assert.equal(res.removed, 1);
  assert.deepEqual(await fs.readdir(dir), ["rookie-chrome-pool-live"]);
});
