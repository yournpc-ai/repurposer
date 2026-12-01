import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  TUNE_SCHEMA,
  canonicalSoundSpecJson,
  synthesizeWav,
} from "@repurposer/sound-engine";
import { videoSpecSchema, type VideoSpec } from "@repurposer/video-spec";
import express from "express";
import { MAX_ACTIVE_BAKES, MAX_QUEUED_BAKES } from "./component-runtime/platform";
import { z } from "zod";
import { audioBusesSchema, audioDigestInputSchema, buildRuntimeCsp, type AudioEvent } from "@repurposer/html-runtime-contract";

import { CACHE_DIR, DisallowedPreviewSource, stageRemoteSource } from "./stage";
import { cachedFourBusAudio } from "./audio";
import { renderArtifacts, cachedArtifacts, ArtifactCacheMiss } from "./artifacts";
import type { Artifacts } from "./artifacts";
import { uploadFile, UploadError } from "./upload";
import { renderVideo, stageVideoSpecSources, resolveVideoEngine, IncompatibleVideoEngine, type VideoEngine } from "./video";
import { fileSha256, passiveAssetType } from "./html-runtime/bundle-server";
import { previewHandler, publishPreview } from "./html-runtime/preview-store";
import { compileStagedBundle, htmlScenePlan } from "./html-runtime/prepare";
import { defaultAudioBuses, videoAudioPlan } from "./video/audio-plan";
import {
  renderSidecarJob, auditedSources,
  componentIsolation,
  ComponentRenderError,
} from "./component-runtime/render";
import { validateComponent } from "./component-runtime/policy";

const app = express();

if (process.env.COMPONENT_LISTEN_SOCKET) {
  app.use((req, res, next) => {
    if (["/health", "/component-validate", "/render-isolated"].includes(req.path)) next();
    else res.sendStatus(404);
  });
}
// Locally staged sources (see stage.ts), served back to Remotion over
// loopback. CORS "*" because the composition's <Audio> fetches the staged URL
// from the bundle-server origin.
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

const PORT = Number(process.env.RENDER_PORT ?? 3001);

// Video family resource cap (same role, separate dial): the spec carries its
// own fps, so this is a pure frame budget, not a seconds claim.
const VIDEO_MAX_FRAMES = Number(process.env.VIDEO_MAX_FRAMES ?? 3600);
const renderInput = z.object({
  spec: videoSpecSchema, audio_buses: audioBusesSchema.optional(), engine: z.enum(["auto", "html", "remotion"]).optional(),
});

async function artifactInput({ engine, ...input }: z.infer<typeof renderInput>) {
  if (resolveVideoEngine(input.spec, engine) === "remotion") return input;
  return { ...input, engine: "html", scene_digests: (await htmlScenePlan(input.spec)).scenes.map(s => s.scene_digest) };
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
  if (err instanceof IncompatibleVideoEngine)
    return { status: 422, body: { error: err.message, code: "INCOMPATIBLE_RENDER_ENGINE" } };
  if (err instanceof ComponentRenderError) {
    return { status: err.sourceRepairable ? 422 : 503,
      body: { error: err.message, code: err.sourceRepairable ? "COMPONENT_RENDER_FAILED" : "COMPONENT_RUNNER_UNAVAILABLE",
        source_repairable: err.sourceRepairable } };
  }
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
  return {
    status: 500,
    body: {
      error: err instanceof UploadError ? err.message : "Video rendering failed",
      stage: err instanceof UploadError ? "upload" : "render",
      code: err instanceof UploadError ? err.code : "RENDER_FAILED",
    },
  };
}

app.get("/health", async (_req, res) => {
  const isolation = await componentIsolation();
  res.json({
    status: "ok",
    component_bake: {
      enabled: isolation !== "disabled",
      isolation,
      max_concurrency: MAX_ACTIVE_BAKES,
      max_queue: MAX_QUEUED_BAKES,
    },
  });
});

app.post("/component-validate", express.json({ limit: "1mb" }), (req, res) => {
  try {
    const { program_digest, dependencies } = validateComponent(req.body, true);
    res.json({ ok: true, program_digest, dependencies });
  } catch (error) {
    res.status(422).json({ error: String(error).slice(-4000), code: "INVALID_COMPONENT_REQUEST", source_repairable: true });
  }
});

if (process.env.COMPONENT_LISTEN_SOCKET) {
  app.post("/render-isolated", express.json({ limit: "8mb" }), async (req, res) => {
    const spec = videoSpecSchema.safeParse(req.body.spec);
    if (!spec.success || spec.data.duration_frames > VIDEO_MAX_FRAMES) { res.sendStatus(400); return; }
    const range = z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()])
      .refine(([start, end]) => start <= end && end < spec.data.duration_frames).optional().safeParse(req.body.frameRange);
    if (!range.success) { res.sendStatus(400); return; }
    try {
      const sources = auditedSources(spec.data, req.body.component_sources);
      await renderSidecarJob(req.body.job, { spec: spec.data, component_sources: sources, frameRange: range.data }, raw =>
        new Promise<void>((resolve, reject) =>
          res.type("application/octet-stream").sendFile(path.basename(raw), { root: path.dirname(raw) }, err => err ? reject(err) : resolve())));
    } catch (err) {
      const failure = failureBody(err);
      if (!res.headersSent) res.status(failure.status).json(failure.body);
    }
  });
}

async function checkComponentRequest(spec: VideoSpec, sources: Record<string, unknown>, engine?: VideoEngine) {
  if (resolveVideoEngine(spec, engine) === "html") return;
  if (spec.tracks.some(t => t.clips.some(c => c.object.kind === "custom_component"))) {
    auditedSources(spec, sources);
    if (await componentIsolation() === "disabled") throw new ComponentRenderError("no verified isolated component runner", false);
  }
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
    await checkComponentRequest(parsed.data.spec, req.body.component_sources, parsed.data.engine);
    const { videoPath } = await renderArtifacts(
      { direct: await artifactInput(parsed.data) },
      (outDir) => renderVideo(parsed.data.spec, outDir, "video", req.body.component_sources, parsed.data.audio_buses, { engine: parsed.data.engine }),
    );
    res.type("video/mp4").sendFile(path.basename(videoPath), { root: path.dirname(videoPath) });
  } catch (err) {
    console.error("video_render_mp4_failed", { error: err });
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
    const { spec, engine, audio_buses } = parsed.data;
    if (resolveVideoEngine(spec, engine) !== "html")
      throw new IncompatibleVideoEngine("A runtime bundle requires an HTML composition");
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
    console.error("runtime_bundle_failed", { error });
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
  recipe_id: z.string().min(1).max(64),
  params: z.record(z.string(), z.number().finite()).optional(),
  seed: z.number().int().min(0).max(0xffffffff).optional(),
});

// Pure-math deterministic SFX synthesis via shared @repurposer/sound-engine.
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
    const result = synthesizeWav({
      recipeId: parsed.data.recipe_id,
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

// Bounded working-draft evidence only: the API has already sliced and pinned
// the spec. This path neither uploads nor creates an Output or saved version.
app.post("/preview", async (req, res) => {
  const parsed = renderInput.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid preview video spec" });
    return;
  }
  if (parsed.data.spec.duration_frames > 720) {
    res.status(422).json({ error: "a working-draft preview is limited to 720 frames" });
    return;
  }
  try {
    await checkComponentRequest(parsed.data.spec, req.body.component_sources, parsed.data.engine);
    const { videoPath } = await renderArtifacts(
      { preview: await artifactInput(parsed.data) },
      (outDir) => renderVideo(parsed.data.spec, outDir, "video", req.body.component_sources, parsed.data.audio_buses, { engine: parsed.data.engine }),
    );
    res.type("video/mp4").sendFile(path.basename(videoPath), { root: path.dirname(videoPath) });
  } catch (err) {
    console.error("video_preview_failed", { error: err });
    const failure = failureBody(err);
    res.status(failure.status).json(failure.body);
  }
});

// The only render contract is video-spec. Upload-only recovery never renders on cache miss.
app.post(["/render", "/prepare-export", "/upload"], async (req, res) => {
  if (req.path === "/upload") req.body.upload_only = true;
  const { outputs, render_id, upload_only } = req.body as {
    render_id?: string;
    upload_only?: boolean;
    outputs?: { video?: { key: string; put_url: string; content_type?: string; create_only?: boolean; upload_id?: string } };
  };
  const parsed = renderInput.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "a valid video-spec is required" });
    return;
  }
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
    if (!upload_only) await checkComponentRequest(parsed.data.spec, req.body.component_sources, parsed.data.engine);
    const { videoPath } = await artifactsForRequest(
      { id: render_id ?? outputs!.video!.key, ...await artifactInput(parsed.data) },
      upload_only === true,
      (outDir) => renderVideo(parsed.data.spec, outDir, "video", req.body.component_sources, parsed.data.audio_buses, { engine: parsed.data.engine }),
    );
    if (prepareOnly) {
      res.json({ ready: true, single_put: true, upload_identity: true });
      return;
    }
    const video = outputs!.video!;
    await uploadFile(video.put_url, videoPath, video.content_type, video.create_only, video.upload_id);
    res.json({ ok: true, video: video.key });
  } catch (err) {
    console.error("video_render_failed", { render_id, error: err });
    const failure = failureBody(err);
    res.status(failure.status).json(failure.body);
  }
});

const endpoint = process.env.COMPONENT_LISTEN_SOCKET ?? PORT;
app.listen(endpoint, (error?: Error) => {
  if (error) throw error;
  console.log(`[render] video render service on ${endpoint}`);
});
