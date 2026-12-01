import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import type { RequestListener } from "node:http";
import os from "node:os";
import path from "node:path";
import type { RuntimeManifest } from "@repurposer/html-runtime-contract";
import { bundleHandler } from "./bundle-server";

const root = path.join(os.tmpdir(), "repurposer-runtime-bundles");
const lifetime = 24 * 60 * 60 * 1000;
const mounts = new Map<string, Promise<RequestListener>>();
const tokenPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
let lastSweep = 0;

async function statExisting(file: string) {
  try { return await fs.stat(file); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}

function mount(token: string, deadline: number, create: Promise<RequestListener>) {
  const timer = setTimeout(() => {
    mounts.delete(token);
    void fs.rm(path.join(root, token), { recursive: true, force: true }).catch(error => console.error("preview_cleanup_failed", error));
  }, Math.max(1, deadline - Date.now())).unref();
  const serve = create.catch(error => { clearTimeout(timer); mounts.delete(token); throw error; });
  mounts.set(token, serve);
  return serve;
}

export async function publishPreview(compile: (directory: string) => Promise<RuntimeManifest>, allowed: readonly string[]) {
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  if (Date.now() - lastSweep > 3_600_000) {
    lastSweep = Date.now();
    for (const old of await fs.readdir(root)) {
      if (!tokenPattern.test(old)) continue;
      const dir = path.join(root, old), st = await statExisting(dir);
      if (st && st.mtimeMs < Date.now() - lifetime) await fs.rm(dir, { recursive: true, force: true });
    }
  }
  const token = randomUUID(), directory = path.join(root, token);
  await fs.mkdir(directory, { mode: 0o700 });
  try {
    const manifest = await compile(directory);
    const serve = await bundleHandler(directory, manifest, allowed);
    // Neither this process nor another worker serves a directory until every asset has passed verification.
    await fs.writeFile(path.join(directory, "ready"), "");
    await mount(token, Date.now() + lifetime, Promise.resolve(serve));
    return { token, manifest };
  } catch (error) {
    await fs.rm(directory, { recursive: true, force: true });
    throw error;
  }
}

export async function previewHandler(token: string, allowed: readonly string[]) {
  if (!tokenPattern.test(token)) return;
  const cached = mounts.get(token);
  if (cached) return cached;
  const directory = path.join(root, token);
  const marker = await statExisting(path.join(directory, "ready"));
  if (!marker || Date.now() >= marker.mtimeMs + lifetime) return;
  const concurrent = mounts.get(token);
  if (concurrent) return concurrent;
  const reopened = fs.readFile(path.join(directory, "manifest.json"), "utf8").then(text => {
    const manifest: RuntimeManifest = JSON.parse(text);
    if (manifest.mode !== "preview_live") throw new Error("Expected a published preview manifest");
    return bundleHandler(directory, manifest, allowed);
  });
  return mount(token, marker.mtimeMs + lifetime, reopened);
}
