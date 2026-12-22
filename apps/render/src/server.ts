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
import { cachedFourBusAudio } from "./audio";
import { renderArtifacts, cachedArtifacts, ArtifactCacheMiss } from "./artifacts";
import type { Artifacts } from "./artifacts";
import { uploadFile, UploadError } from "./upload";
import { captureFrames, renderVideo, stageVideoSpecSources } from "./video";
import { fileSha256, passiveAssetType } from "./html-runtime/bundle-server";
import { shutdownChromePool, warmChromePool } from "./html-runtime/chrome-pool";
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

app.get("/health", (_req, res) => res.json({ status: "ok" }));

const PORT = Number(process.env.RENDER_PORT ?? 3001);

// Video family resource cap (same role, separate dial): the spec carries its
// own fps, so this is a pure frame budget, not a seconds claim.
const VIDEO_MAX_FRAMES = Number(process.env.VIDEO_MAX_FRAMES ?? 18000);
const renderInput = z.object({
  spec: videoSpecSchema, audio_buses: audioBusesSchema.optional(), engine: z.literal("html").optional(),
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

async function artifactInput({ spec, audio_buses, cover_image }: z.infer<typeof exportInput>) {
  return {
    spec,
    ...(audio_buses && { audio_buses }),
    ...(cover_image && { cover_image: cover_image.digest ?? cover_image.url }),
    engine: "html",
    scene_digests: (await htmlScenePlan(spec)).scenes.map(s => s.scene_digest),
  };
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
  try {
    const { videoPath } = await renderArtifacts(
      { direct: await artifactInput(parsed.data) },
      (outDir) => renderVideo(parsed.data.spec, outDir, "video", parsed.data.audio_buses),
    );
    res.type("video/mp4").sendFile(path.basename(videoPath), { root: path.dirname(videoPath) });
  } catch (err) {
    logRender("error", "video_render_mp4_failed", {
      ...traceContext(req),
      frames: parsed.data.spec.duration_frames,
      ...summarizeError(err),
    });
    const failure = failureBody(err);
    res.status(failure.status).json(failure.body);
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

// Bounded working-draft evidence only: the API has already sliced and pinned
// the spec. This path neither uploads nor creates an Output or saved version.
app.post("/preview", async (req, res) => {
  const parsed = renderInput.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid preview video spec" });
    return;
  }
  if (parsed.data.spec.duration_frames > VIDEO_MAX_FRAMES) {
    res.status(422).json({ error: `Preview exceeds the ${VIDEO_MAX_FRAMES} frame limit` });
    return;
  }
  try {
    const { videoPath } = await renderArtifacts(
      { preview: "lite-v1", ...await artifactInput(parsed.data) },
      (outDir) => renderVideo(parsed.data.spec, outDir, "video", parsed.data.audio_buses, { preview: true }),
    );
    res.type("video/mp4").sendFile(path.basename(videoPath), { root: path.dirname(videoPath) });
  } catch (err) {
    logRender("error", "video_preview_failed", {
      ...traceContext(req),
      frames: parsed.data.spec.duration_frames,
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
  try {
    const { videoPath } = await artifactsForRequest(
      { id: render_id ?? outputs!.video!.key, ...await artifactInput(parsed.data) },
      upload_only === true,
      (outDir) => renderVideo(parsed.data.spec, outDir, "video", parsed.data.audio_buses, {
        coverImage: parsed.data.cover_image,
      }),
    );
    if (prepareOnly) {
      res.json({ ready: true, single_put: true, upload_identity: true });
      return;
    }
    const video = outputs!.video!;
    await uploadFile(video.put_url, videoPath, video.content_type, video.create_only, video.upload_id);
    res.json({ ok: true, video: video.key });
  } catch (err) {
    logRender("error", "video_render_failed", {
      ...traceContext(req),
      render_id,
      path: req.path,
      frames: parsed.data.spec.duration_frames,
      ...summarizeError(err),
    });
    const failure = failureBody(err);
    res.status(failure.status).json(failure.body);
  }
});

const endpoint = PORT;
const httpServer = app.listen(endpoint, (error?: Error) => {
  if (error) throw error;
  logRender("info", "render_service_listening", { port: endpoint });
  void warmChromePool({ keepWarm: true })
    .then(({ endpoint: cdpEndpoint }) => logRender("info", "chrome_pool_ready", { cdp_endpoint: cdpEndpoint }))
    .catch((err) => logRender("error", "chrome_pool_warmup_failed", summarizeError(err)));
});

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.once(sig, () => {
    httpServer.close(() => {
      void shutdownChromePool().finally(() => process.exit(0));
    });
  });
}
