import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AudioBusGroup, RuntimeMode } from "@rookie/html-runtime-contract";
import type { VideoSpec } from "@rookie/video-spec";
import { mediaBinaries } from "../ffmpeg";
import { detectHardware } from "../hardware";
import { stagedFile } from "../stage";
import { sceneKey } from "../video/scene-cache";
import { binaryDigest } from "./tool-identity";
import { angleBackend, resolveChrome, type FrameFormat } from "./cdp";
import { pageLimit } from "./cdp-renderer";
import { compileRuntimeBundle, describeRuntimeScenes, runtimeBuildIdentity } from "./compiler";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
// Pin loaded Node code once. Binary paths are resolved again when runtime configuration changes.
const code = [
  "apps/render/src/hardware.ts",
  "apps/render/src/html-runtime/chrome-pool.ts",
  "apps/render/src/html-runtime/cdp.ts",
  "apps/render/src/html-runtime/cdp-renderer.ts",
  "apps/render/src/html-runtime/frame-state.ts",
  "apps/render/src/html-runtime/source-frames.ts",
  "apps/render/src/html-runtime/bundle-server.ts",
  "pnpm-lock.yaml",
].map(name => createHash("sha256").update(readFileSync(path.join(root, name))).digest("hex"));
export async function htmlRenderIdentity(frameFormat: FrameFormat = "jpeg") {
  const [{ ffmpeg, ffprobe }, hardware] = await Promise.all([mediaBinaries(), detectHardware()]);
  const [chrome, encoder, probe] = await Promise.all([resolveChrome(), ffmpeg, ffprobe].map(binaryDigest));
  const renderer_digest = createHash("sha256").update(JSON.stringify([
    "html-cdp-v2", chrome, encoder, probe, code, os.platform(), os.arch(), os.release(), process.version,
    angleBackend(), hardware.videoEncoder.id, frameFormat, pageLimit, process.env.ROOKIE_RENDERER_DIGEST,
  ])).digest("hex");
  return { contract_version: 1 as const, ...await runtimeBuildIdentity(), renderer_digest };
}

export interface BundleOptions {
  mode: RuntimeMode;
  parentOrigin?: string;
  allowedMediaOrigins?: readonly string[];
  audioBuses?: AudioBusGroup[];
  sampleFrames?: readonly number[];
}

export async function htmlScenePlan(staged: VideoSpec, frameFormat?: FrameFormat) {
  const runtime = await htmlRenderIdentity(frameFormat);
  const [first, ...tail] = await Promise.all(describeRuntimeScenes(staged).map(async scene => {
    const { scene_id, start_frame, end_frame, heavy_3d } = scene;
    return { scene_id, start_frame, end_frame, heavy_3d,
      scene_digest: await sceneKey(staged, scene, runtime) };
  }));
  if (!first) throw new Error("Empty scene plan");
  return { runtime, scenes: [first, ...tail] as [typeof first, ...typeof tail] };
}

export async function compileStagedBundle(staged: VideoSpec, directory: string, options: BundleOptions, buses: AudioBusGroup[],
  plan: Awaited<ReturnType<typeof htmlScenePlan>>) {
  return compileRuntimeBundle(staged, directory, {
    mode: options.mode, sampleFrames: options.sampleFrames, parentOrigin: options.parentOrigin, audioBuses: buses, resolveAsset: stagedFile, ...plan,
  });
}
