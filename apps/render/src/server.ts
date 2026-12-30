import { auditProgram, compileProgram, smokeTestProgram } from "./html-runtime/programs/audit";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  CUSTOM_GRAPH_RECIPE_ID,
  TUNE_SCHEMA,
  canonicalSoundSpecJson,
  synthesizeCustomWav,
  synthesizeWav,
  type SoundGraph,
} from "@rookie/sound-engine";
import { videoSpecSchema, type VideoSpec } from "@rookie/video-spec";
import express from "express";
import { z } from "zod";
import { audioBusesSchema, audioDigestInputSchema, buildRuntimeCsp, type AudioEvent } from "@rookie/html-runtime-contract";

import { CACHE_DIR, DisallowedPreviewSource, stageRemoteSource } from "./stage";
import { sweepRenderCachesOnStartup } from "./cache-gc";
import { attachCoverArtToMp4, cachedFourBusAudio } from "./audio";
import { renderArtifacts, cachedArtifacts, ArtifactCacheMiss } from "./artifacts";
import type { Artifacts } from "./artifacts";
import { uploadFile, UploadError } from "./upload";
import { captureFrames, renderVideo, stageVideoSpecSources } from "./video";
import { fileSha256, passiveAssetType } from "./html-runtime/bundle-server";
import { shutdownChromePool, warmChromePool } from "./html-runtime/chrome-pool";
import { detectHardware, summarizeHardware } from "./hardware";
import { previewHandler, publishPreview } from "./html-runtime/preview-store";
import { compileStagedBundle, htmlScenePlan } from "./html-runtime/prepare";
import { defaultAudioBuses, videoAudioPlan } from "./video/audio-plan";

const app = express();

function traceContext(req: express.Request): Record<string, string> {
  const ctx: Record<string, string> = {};
  const map: Array<[string, string]> = [
    ["x-request-id", "request_id"],
    ["x-project-id", "project_id"],
    ["x-turn-id", "turn_id"],
    ["x-job-id", "job_id"],
  ];
  for (const [header, key] of map) {
    const raw = req.header(header)?.trim();
    if (raw) ctx[key] = raw.slice(0, 64);
  }
  return ctx;
}

function summarizeError(err: unknown): Record<string, string> {
  if (err instanceof Error) {
    const out: Record<string, string> = {
      error_type: err.name || "Error",
      error: err.message.replace(/\s+/g, " ").trim().slice(0, 800),
    };
    if (err.stack) {
      out.stack = err.stack.split("\n").slice(0, 6).join(" | ").slice(0, 1000);
    }
    return out;
  }
  return { error: String(err).slice(0, 800) };
}

function logRender(level: "info" | "warn" | "error", event: string, fields: Record<string, unknown> = {}) {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    service: "render",
    event,
    ...fields,
  });
  if (level === "error") {
    console.error(line);
  } else {
    console.log(line);
  }
}

app.use((req, res, next) => {
  if (req.method !== "POST") {
    next();
    return;
  }
  const started = Date.now();
  const ctx = traceContext(req);
  res.on("finish", () => {
    const duration_ms = Date.now() - started;
    const level = res.statusCode >= 500 ? "error" : res.statusCode >= 400 ? "warn" : "info";
    logRender(level, "render_http_request", {
      ...ctx,
      method: req.method,
      path: req.path,
      status: res.statusCode,
      duration_ms,
    });
  });
  next();
});

app.use(
  "/cache",
  (_req, res, next) => {
    res.setHeader("access-control-allow-origin", "*");
    next();
  },
  express.static(CACHE_DIR, { setHeaders(res, file) {
    res.setHeader("Content-Type", passiveAssetType(file));
    res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'");
    res.setHeader("X-Content-Type-Options", "nosniff");
  } }),
);

app.get("/health", async (_req, res) => {
  try {
    const hardware = summarizeHardware(await detectHardware());
    res.json({ status: "ok", hardware });
  } catch (err) {
    res.json({ status: "ok", hardware_error: err instanceof Error ? err.message : String(err) });
  }
});

const PORT = Number(process.env.RENDER_PORT ?? 3001);

// Video family resource cap (same role, separate dial): the spec carries its
// own fps, so this is a pure frame budget, not a seconds claim.
const VIDEO_MAX_FRAMES = Number(process.env.VIDEO_MAX_FRAMES ?? 18000);
const renderInput = z.object({
  spec: videoSpecSchema,
  audio_buses: audioBusesSchema.optional(),
  engine: z.literal("html").optional(),
  frame_stride: z.number().int().min(1).max(10).optional(),
  scale: z.number().finite().min(0.25).max(1).optional(),
}).strict();

const coverImageSchema = z.object({
  url: z.string().min(1),
  digest: z.string().min(1).optional(),
}).strict();

const exportInput = renderInput.extend({
  render_id: z.string().optional(), upload_only: z.boolean().optional(),
  cover_image: coverImageSchema.optional(),
  outputs: z.object({ video: z.object({
    key: z.string(), put_url: z.string(), content_type: z.string().optional(),
    create_only: z.boolean().optional(), upload_id: z.string().optional(),
  }).strict() }).strict().optional(),
});

/**
 * Strip volatile URL strings (when content is already pinned by digest) and mutable
 * provenance version IDs so identical visual + audio specs hit the render-artifacts
 * cache across presigned URL rotations and no-op version saves.
 */
function canonicalSpecForArtifactIdentity(spec: VideoSpec) {
  const { provenance: _prov, ...rest } = spec;
  return {
    ...rest,
    fonts: spec.fonts.map(({ url: _url, ...font }) => font),
    ...(spec.program_assets
      ? {
          program_assets: Object.fromEntries(
            Object.entries(spec.program_assets).map(([id, asset]) => [
              id,
              asset.digest ? { ...asset, url: undefined } : asset,
            ]),
          ),
        }
      : {}),
    tracks: spec.tracks.map(track => ({
      ...track,
      clips: track.clips.map(clip => {
        const source = clip.source?.digest ? { ...clip.source, url: undefined } : clip.source;
        const audio_override = clip.audio_override?.digest
          ? { ...clip.audio_override, url: undefined }
          : clip.audio_override;
        const object =
          clip.object.kind === "program" && clip.object.video_slots?.length
            ? {
                ...clip.object,
                video_slots: clip.object.video_slots.map(slot =>
                  slot.digest ? { ...slot, url: undefined } : slot,
                ),
              }
            : clip.object;
        return { ...clip, source, audio_override, object };
      }),
    })),
  };
}

async function baseVideoIdentity({ spec, audio_buses, frame_stride, scale }: z.infer<typeof renderInput>) {
  return {
    spec: canonicalSpecForArtifactIdentity(spec),
    ...(audio_buses && { audio_buses }),
    ...(frame_stride && frame_stride > 1 ? { frame_stride } : {}),
    ...(scale && scale < 1 ? { scale } : {}),
    engine: "html",
    scene_digests: (await htmlScenePlan(spec)).scenes.map(s => s.scene_digest),
  };
}

// Serialize full-video renders (1 at a time) so concurrent projects don't thrash
// Chrome/VideoToolbox against each other; /preview-frames bypasses this queue.
let videoRenderBusy = false;
const videoRenderWaiters: Array<{ resolve: () => void; reject: (err: Error) => void; signal?: AbortSignal; onAbort?: () => void }> = [];
async function withVideoRenderSlot<T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) {
    const err = new Error("Render aborted");
    err.name = "AbortError";
    throw err;
  }
  if (videoRenderBusy) {
    await new Promise<void>((resolve, reject) => {
      const waiter: { resolve: () => void; reject: (err: Error) => void; signal?: AbortSignal; onAbort?: () => void } = {
        resolve,
        reject,
        signal,
      };
      if (signal) {
        waiter.onAbort = () => {
          const idx = videoRenderWaiters.indexOf(waiter);
          if (idx !== -1) videoRenderWaiters.splice(idx, 1);
          const err = new Error("Render aborted");
          err.name = "AbortError";
          reject(err);
        };
        signal.addEventListener("abort", waiter.onAbort, { once: true });
      }
      videoRenderWaiters.push(waiter);
    });
  } else {
    videoRenderBusy = true;
  }
  try {
    return await run();
  } finally {
    const next = videoRenderWaiters.shift();
    if (next) {
      if (next.signal && next.onAbort) next.signal.removeEventListener("abort", next.onAbort);
      next.resolve();
    } else {
      videoRenderBusy = false;
    }
  }
}

async function copyFileCow(src: string, dest: string): Promise<void> {
  try {
    await fs.copyFile(src, dest, fs.constants.COPYFILE_FICLONE);
  } catch {
    await fs.copyFile(src, dest);
  }
}

async function renderOrReuseBaseMp4(
  parsed: z.infer<typeof renderInput>,
  baseId: Awaited<ReturnType<typeof baseVideoIdentity>>,
  uploadOnly = false,
  signal?: AbortSignal,
): Promise<Artifacts> {
  return artifactsForRequest(
    baseId,
    uploadOnly,
    (outDir) => withVideoRenderSlot(
      () => renderVideo(parsed.spec, outDir, "video", parsed.audio_buses, {
        frameStride: parsed.frame_stride,
        scale: parsed.scale,
        signal,
      }),
      signal,
    ),
  );
}

async function artifactsForRequest(
  identity: unknown,
  uploadOnly: boolean,
  render: (directory: string) => Promise<Artifacts>,
): Promise<Artifacts> {
  if (!uploadOnly) return renderArtifacts(identity, render);
  const cached = await cachedArtifacts(identity);
  if (!cached) throw new ArtifactCacheMiss();
  return cached;
}

function failureBody(err: unknown) {
  if (err instanceof DisallowedPreviewSource)
    return { status: 422, body: { error: err.message, code: "DISALLOWED_PREVIEW_SOURCE" } };
  if (err instanceof ArtifactCacheMiss) {
    return {
      status: 409,
      body: {
        error: "Rendered files are no longer cached; render again before uploading",
        stage: "recovery",
        code: "ARTIFACT_CACHE_MISS",
      },
    };
  }
  const rawMessage = err instanceof Error ? err.message : "Video rendering failed";
  const safeMessage = rawMessage.replace(/\s+/g, " ").trim().slice(0, 600) || "Video rendering failed";
  return {
    status: 500,
    body: {
      error: safeMessage,
      stage: err instanceof UploadError ? "upload" : "render",
      code: err instanceof UploadError ? err.code : "RENDER_FAILED",
    },
  };
}


// Direct MP4 render for self-contained slot-promo exports (bounded by VIDEO_MAX_FRAMES).
// Mounted before the 8mb default JSON parser so inline wireframe PNGs + WAVs fit comfortably.
app.post("/render-mp4", express.json({ limit: "32mb" }), async (req, res) => {
  const parsed = renderInput.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "a valid video-spec is required" });
    return;
  }
  if (parsed.data.spec.duration_frames > VIDEO_MAX_FRAMES) {
    res.status(400).json({
      error: `video spec ${parsed.data.spec.duration_frames} frames exceeds cap ${VIDEO_MAX_FRAMES}`,
    });
    return;
  }
  const ac = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) {
      logRender("warn", "render_mp4_client_disconnected", {
        ...traceContext(req),
        frames: parsed.data.spec.duration_frames,
        frame_stride: parsed.data.frame_stride ?? 1,
        scale: parsed.data.scale ?? 1,
      });
      ac.abort();
    }
  };
  res.once("close", onClose);
  try {
    const baseId = await baseVideoIdentity(parsed.data);
    const { videoPath } = await renderOrReuseBaseMp4(parsed.data, baseId, false, ac.signal);
    if (ac.signal.aborted || res.writableEnded) return;
    res.type("video/mp4").sendFile(path.basename(videoPath), { root: path.dirname(videoPath) });
  } catch (err) {
    if (ac.signal.aborted) return;
    logRender("error", "video_render_mp4_failed", {
      ...traceContext(req),
      frames: parsed.data.spec.duration_frames,
      ...summarizeError(err),
    });
    const failure = failureBody(err);
    if (!res.headersSent) res.status(failure.status).json(failure.body);
  } finally {
    res.off("close", onClose);
  }
});

const previewOrigins = (process.env.ROOKIE_PREVIEW_MEDIA_ORIGINS ?? "").split(",").map(v => v.trim()).filter(Boolean);
const previewCsp = buildRuntimeCsp("preview_live", previewOrigins);

app.post("/runtime-bundle", express.json({ limit: "32mb" }), async (req, res) => {
  const parsed = renderInput.safeParse(req.body);
  if (!parsed.success || parsed.data.spec.duration_frames > VIDEO_MAX_FRAMES) {
    res.status(400).json({ error: "Expected a video-spec within the render frame budget" });
    return;
  }
  try {
    const { spec, audio_buses } = parsed.data;
    let audioEvents: AudioEvent[] = [];
    const { token, manifest } = await publishPreview(async directory => {
      const staged = await stageVideoSpecSources(spec, (url, key, digest) =>
        stageRemoteSource(url, key, digest, previewOrigins), { prepareSpeedAudio: false });
      const { input, sources } = await videoAudioPlan(staged, audio_buses);
      const events = audioDigestInputSchema.parse(input).events;
      const needsMix = events.some(e => e.source_time_curve || ((e.playback_rate ?? 1) !== 1 && e.preserve_pitch !== false))
        || (events.some(e => e.bus === "voice") && events.some(e => e.bus === "music" && e.ducking));
      // A baked mix includes every original bus effect. The host and iframe publish dry buses for playback.
      const manifest = await compileStagedBundle(staged, directory, {
        mode: "preview_live", allowedMediaOrigins: previewOrigins,
        parentOrigin: process.env.ROOKIE_PREVIEW_PARENT_ORIGIN,
      }, needsMix ? defaultAudioBuses : input.audio_buses, await htmlScenePlan(staged));
      if (!needsMix) {
        audioEvents = events;
        return manifest;
      }
      const mix = await cachedFourBusAudio(input, sources);
      const sha256 = await fileSha256(mix.path);
      const asset = { path: `assets/${sha256}.m4a`, sha256 };
      if (!manifest.assets.some(a => a.path === asset.path)) {
        await fs.copyFile(mix.path, path.join(directory, asset.path), fs.constants.COPYFILE_FICLONE);
        manifest.assets.push(asset);
        manifest.assets.sort((a, b) => a.path.localeCompare(b.path));
        await fs.writeFile(path.join(directory, "manifest.json"), JSON.stringify(manifest));
      }
      audioEvents = [{ bus: "sfx", source_sha256: sha256, start_sample: 0, duration_samples: input.duration_samples,
        source_in_sample: 0, source_out_sample: input.duration_samples, gain_db: 0,
        fade_in_samples: 0, fade_out_samples: 0, ducking: false }];
      return manifest;
    }, previewOrigins);
    const prefix = "/runtime-bundle/" + token + "/";
    res.set({ "Content-Security-Policy": previewCsp, "Cache-Control": "no-store" }).status(201).json({
      entry_url: prefix + manifest.entry, manifest_url: prefix + "manifest.json", ...manifest.provenance,
      manifest, audio_events: audioEvents,
    });
  } catch (error) {
    logRender("error", "runtime_bundle_failed", {
      ...traceContext(req),
      frames: parsed.data.spec.duration_frames,
      ...summarizeError(error),
    });
    const failure = failureBody(error);
    res.status(failure.status).json(failure.body);
  }
});

app.use("/runtime-bundle/:token", async (req, res) => {
  const serve = await previewHandler(req.params.token, previewOrigins);
  if (!serve) { res.sendStatus(404); return; }
  return serve(req, res);
});

app.use(express.json({ limit: "8mb" }));

const synthesizeSfxRequestSchema = z.object({
  tune: z.object(Object.fromEntries(Object.entries(TUNE_SCHEMA).map(([key, axis]) =>
    [key, z.number().finite().min(axis.min).max(axis.max).optional()]))).strict().optional(),
  recipe_id: z.string().min(1).max(64).optional(),
  params: z.record(z.string(), z.number().finite()).optional(),
  graph: z.record(z.string(), z.unknown()).optional(),
  seed: z.number().int().min(0).max(0xffffffff).optional(),
}).refine((v) => Boolean(v.recipe_id || v.graph), { message: "Specify recipe_id or graph" });

app.post("/audit-program", async (req, res) => {
  try {
    const program = auditProgram(req.body);
    compileProgram(program);
    await smokeTestProgram(program);
    res.json({ sha256: program.sha256, heavy3d: program.heavy3d });
  } catch (error) {
    const msg = error && typeof error === "object" && "message" in error
      ? String((error as { message: unknown }).message)
      : "Invalid program";
    res.status(422).json({error: msg});
  }
});

// Pure-math deterministic SFX synthesis via shared @rookie/sound-engine.
// Zero Headless Chrome, zero OfflineAudioContext, byte-identical to Web preview.
app.post("/synthesize-sfx", (req, res) => {
  const parsed = synthesizeSfxRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
      code: "INVALID_SFX_REQUEST",
    });
    return;
  }
  try {
    const result = parsed.data.graph && (!parsed.data.recipe_id || parsed.data.recipe_id === CUSTOM_GRAPH_RECIPE_ID)
      ? synthesizeCustomWav({
        graph: parsed.data.graph as unknown as SoundGraph,
        tune: parsed.data.tune,
        seed: parsed.data.seed,
      })
      : synthesizeWav({
        recipeId: parsed.data.recipe_id!,
        params: parsed.data.params,
        tune: parsed.data.tune,
        seed: parsed.data.seed,
      });
    const specSha256 = createHash("sha256")
      .update(canonicalSoundSpecJson(result.spec))
      .digest("hex");
    const wavBuf = Buffer.from(result.wav);
    const wavSha256 = createHash("sha256").update(wavBuf).digest("hex");
    res.json({
      content_type: "audio/wav",
      wav_base64: wavBuf.toString("base64"),
      spec: result.spec,
      spec_sha256: specSha256,
      wav_sha256: wavSha256,
      acoustics: result.acoustics,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "SFX synthesis failed";
    res.status(400).json({ error: message, code: "SFX_SYNTHESIS_FAILED" });
  }
});

const frameReview = renderInput.extend({
  frames: z.array(z.number().int().nonnegative()).max(6),
  picture_only: z.boolean().optional(),
  max_dimension: z.number().int().min(320).max(1920).optional(),
});
app.post("/preview-frames", async (req, res) => {
  const parsed = frameReview.safeParse(req.body);
  if (!parsed.success || parsed.data.spec.duration_frames > VIDEO_MAX_FRAMES ||
      parsed.data.frames.some(frame => frame >= parsed.data.spec.duration_frames)) {
    res.status(422).json({error: "Invalid review specification or frame indices"});
    return;
  }
  try {
    const {spec, frames, audio_buses, max_dimension} = parsed.data;
    res.json(await captureFrames(spec, frames, audio_buses, max_dimension ?? 640, parsed.data.picture_only));
  } catch (err) {
    logRender("error", "video_review_failed", {
      ...traceContext(req),
      frames_requested: parsed.data.frames.length,
      ...summarizeError(err),
    });
    const failure = failureBody(err);
    res.status(failure.status).json(failure.body);
  }
});

// The only render contract is video-spec. Upload-only recovery never renders on cache miss.
app.post(["/render", "/prepare-export", "/upload"], async (req, res) => {
  if (req.path === "/upload") req.body.upload_only = true;
  const parsed = exportInput.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "a valid video-spec is required" });
    return;
  }
  const { outputs, render_id, upload_only } = parsed.data;
  const prepareOnly = req.path === "/prepare-export";
  if (prepareOnly && !render_id) {
    res.status(400).json({ error: "A render identity is required" });
    return;
  }
  if (!prepareOnly && !outputs?.video?.put_url) {
    res.status(400).json({ error: "outputs.video.put_url is required" });
    return;
  }
  if (parsed.data.spec.duration_frames > VIDEO_MAX_FRAMES) {
    res.status(400).json({ error: `video spec ${parsed.data.spec.duration_frames} frames exceeds cap ${VIDEO_MAX_FRAMES}` });
    return;
  }
  const ac = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) {
      logRender("warn", "video_render_client_disconnected", {
        ...traceContext(req),
        render_id,
        path: req.path,
        frames: parsed.data.spec.duration_frames,
      });
      ac.abort();
    }
  };
  res.once("close", onClose);
  try {
    const baseId = await baseVideoIdentity(parsed.data);
    const cover = parsed.data.cover_image;
    const { videoPath } = cover?.url
      ? await artifactsForRequest(
          { ...baseId, cover_image: cover.digest ?? cover.url },
          upload_only === true,
          async (outDir) => {
            const base = await renderOrReuseBaseMp4(parsed.data, baseId, false, ac.signal);
            const dest = path.join(outDir, "video.mp4");
            await copyFileCow(base.videoPath, dest);
            const stagedCover = await stageRemoteSource(cover.url, undefined, cover.digest);
            await attachCoverArtToMp4(dest, stagedCover);
            return { videoPath: dest };
          },
        )
      : await renderOrReuseBaseMp4(parsed.data, baseId, upload_only === true, ac.signal);
    if (ac.signal.aborted || res.writableEnded) return;
    if (prepareOnly) {
      res.json({ ready: true, single_put: true, upload_identity: true });
      return;
    }
    const video = outputs!.video!;
    await uploadFile(video.put_url, videoPath, video.content_type, video.create_only, video.upload_id);
    res.json({ ok: true, video: video.key });
  } catch (err) {
    if (ac.signal.aborted) return;
    logRender("error", "video_render_failed", {
      ...traceContext(req),
      render_id,
      path: req.path,
      frames: parsed.data.spec.duration_frames,
      ...summarizeError(err),
    });
    const failure = failureBody(err);
    if (!res.headersSent) res.status(failure.status).json(failure.body);
  } finally {
    res.off("close", onClose);
  }
});

const endpoint = PORT;
const httpServer = app.listen(endpoint, (error?: Error) => {
  if (error) throw error;
  logRender("info", "render_service_listening", { port: endpoint });
  void sweepRenderCachesOnStartup()
    .then((gc) => {
      if (gc.removed > 0) logRender("info", "cache_startup_gc", gc);
    })
    .catch((err) => logRender("warn", "cache_startup_gc_failed", summarizeError(err)));
  void detectHardware()
    .then((hw) => logRender("info", "hardware_probe_ready", summarizeHardware(hw) as unknown as Record<string, unknown>))
    .catch((err) => logRender("warn", "hardware_probe_failed", summarizeError(err)));
  void warmChromePool({ keepWarm: true })
    .then(({ endpoints, poolSize }) => logRender("info", "chrome_pool_ready", { cdp_endpoints: endpoints, pool_size: poolSize }))
    .catch((err) => logRender("error", "chrome_pool_warmup_failed", summarizeError(err)));
});
httpServer.requestTimeout = 0;
httpServer.setTimeout(0);

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.once(sig, () => {
    const forceExit = setTimeout(() => process.exit(0), 5_000);
    forceExit.unref();
    httpServer.close(() => {
      void shutdownChromePool().finally(() => process.exit(0));
    });
    httpServer.closeAllConnections();
  });
}
