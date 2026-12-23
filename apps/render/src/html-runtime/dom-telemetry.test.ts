import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { VideoSpec } from "@rookie/video-spec";
import { captureFrames } from "../video";

function programClip(clipId: string, source: string, width: number, height: number, startFrame = 0, endFrame = 2) {
  return {
    scene_id: clipId,
    clip_id: clipId,
    start_frame: startFrame,
    end_frame: endFrame,
    source: null,
    animations: [],
    object: {
      object_id: clipId + "-obj",
      kind: "program" as const,
      source,
      sha256: createHash("sha256").update(source).digest("hex"),
      layout: { x: 0, y: 0, width, height },
      opacity: 1,
      transform: { x: 0, y: 0, scale: 1, rotation: 0, origin: "center" as const },
    },
  };
}

test("captureFrames returns dom_telemetry catching tiny text, overlap, clipping, and near-blank dot-only frame", { timeout: 90_000 }, async () => {
  const width = 1920;
  const height = 1080;

  // Frame 0: tiny text (<13px), overlapping text pair, and right-edge clipped text
  const defectScene = `export function render({ root }) {
    root.innerHTML = \`
      <div style="position:relative;width:100%;height:100%;">
        <div style="position:absolute;left:40px;top:40px;font-size:10px;color:#ffffff;">Tiny label</div>
        <div style="position:absolute;left:200px;top:200px;font-size:48px;color:#ffffff;">Hello World</div>
        <div style="position:absolute;left:220px;top:210px;font-size:48px;color:#ffaa00;">Overlap Copy</div>
        <div style="position:absolute;left:1860px;top:400px;font-size:40px;white-space:nowrap;color:#00ffcc;">Clipped Off Edge</div>
      </div>
    \`;
  }`;

  // Frame 1: near-blank faint dot-grid plate with a single 4px dot
  const blankDotScene = `export function render({ root }) {
    root.innerHTML = \`
      <div style="position:relative;width:100%;height:100%;background-image:radial-gradient(rgba(255,255,255,0.03) 1px, transparent 1px);background-size:32px 32px;">
        <div style="position:absolute;left:960px;top:540px;width:4px;height:4px;border-radius:50%;background:#ffffff;"></div>
      </div>
    \`;
  }`;

  const spec: VideoSpec = {
    family: "video",
    format: 1,
    width,
    height,
    background: "#0b0f17",
    sample_rate: 48000,
    fps: { num: 30, den: 1 },
    duration_frames: 4,
    fonts: [],
    tracks: [
      {
        track_id: "main",
        kind: "visual",
        role: "main",
        order: 0,
        clips: [
          programClip("defects", defectScene, width, height, 0, 2),
          programClip("dot-only", blankDotScene, width, height, 2, 4),
        ],
      },
    ],
    provenance: {
      composition_id: randomUUID(),
      composition_version_id: randomUUID(),
      content_digest: "b".repeat(64),
    },
  };

  const result = await captureFrames(spec, [0, 2], undefined, 640, true);
  assert.equal(result.audio, null);
  assert.equal(result.frames.length, 2);

  const [shot0, shot2] = result.frames;
  assert.equal(shot0.frame, 0);
  assert.equal(shot2.frame, 2);
  assert.equal(Buffer.from(shot0.png, "base64").toString("ascii", 1, 4), "PNG");
  assert.equal(Buffer.from(shot2.png, "base64").toString("ascii", 1, 4), "PNG");

  const t0 = shot0.dom_telemetry;
  assert.ok(t0, "frame 0 must include dom_telemetry");
  assert.ok(
    t0.tiny_text_nodes.some(n => n.text.includes("Tiny label") && n.font_size_1080p < 13),
    `expected tiny text node in ${JSON.stringify(t0.tiny_text_nodes)}`,
  );
  assert.ok(
    t0.text_overlap_pairs.some(
      p => (p.a.includes("Hello") && p.b.includes("Overlap")) || (p.b.includes("Hello") && p.a.includes("Overlap")),
    ),
    `expected overlapping text pair in ${JSON.stringify(t0.text_overlap_pairs)}`,
  );
  assert.ok(
    t0.clipped_text_nodes.some(n => n.text.includes("Clipped") && n.edge === "right"),
    `expected right-clipped text node in ${JSON.stringify(t0.clipped_text_nodes)}`,
  );

  const t2 = shot2.dom_telemetry;
  assert.ok(t2, "frame 2 must include dom_telemetry");
  assert.equal(t2.tiny_text_nodes.length, 0);
  assert.equal(t2.text_overlap_pairs.length, 0);
  assert.ok(
    t2.foreground_coverage_ratio < 0.01,
    `expected near-blank dot-only frame coverage < 0.01, got ${t2.foreground_coverage_ratio}`,
  );
});

test("captureFrames reports portrait bottom_zone_text_nodes inside bottom 22% caption zone", { timeout: 90_000 }, async () => {
  const width = 1080;
  const height = 1920;
  const portraitScene = `export function render({ root }) {
    root.innerHTML = \`
      <div style="position:relative;width:100%;height:100%;background:#181412;">
        <div style="position:absolute;left:80px;top:160px;font-size:64px;color:#ffffff;">Safe Headline</div>
        <div style="position:absolute;left:80px;top:1720px;font-size:36px;color:#f5d0a9;">Footer Inside Caption Zone</div>
      </div>
    \`;
  }`;

  const spec: VideoSpec = {
    family: "video",
    format: 1,
    width,
    height,
    background: "#181412",
    sample_rate: 48000,
    fps: { num: 30, den: 1 },
    duration_frames: 2,
    fonts: [],
    tracks: [
      {
        track_id: "main",
        kind: "visual",
        role: "main",
        order: 0,
        clips: [programClip("portrait-footer", portraitScene, width, height, 0, 2)],
      },
    ],
    provenance: {
      composition_id: randomUUID(),
      composition_version_id: randomUUID(),
      content_digest: "c".repeat(64),
    },
  };

  const result = await captureFrames(spec, [0], undefined, 640, true);
  const t0 = result.frames[0]?.dom_telemetry;
  assert.ok(t0, "portrait frame must include dom_telemetry");
  assert.ok(
    (t0.bottom_zone_text_nodes ?? []).some(n => n.text.includes("Footer Inside Caption Zone") && n.bottom_pct > 78),
    `expected bottom_zone_text_nodes to report footer, got ${JSON.stringify(t0.bottom_zone_text_nodes)}`,
  );
  assert.ok(
    !(t0.bottom_zone_text_nodes ?? []).some(n => n.text.includes("Safe Headline")),
    "headline in upper safe region must not be flagged as bottom-zone text",
  );
});

test("captureFrames counts full-bleed canvas stages in foreground_coverage_ratio", { timeout: 90_000 }, async () => {
  const width = 1280;
  const height = 720;
  const canvasScene = `export function render({ root, width, height }) {
    root.innerHTML = "";
    const cv = document.createElement("canvas");
    cv.width = width;
    cv.height = height;
    cv.style.cssText = "position:absolute;inset:0;width:100%;height:100%;";
    const ctx = cv.getContext("2d");
    ctx.fillStyle = "#181a1f";
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = "#e6d8c3";
    ctx.fillRect(240, 140, 320, 440);
    root.appendChild(cv);
    const label = document.createElement("div");
    label.style.cssText = "position:absolute;left:48px;top:40px;font-size:20px;color:#fff;";
    label.textContent = "TWO MACHINES";
    root.appendChild(label);
  }`;

  const spec: VideoSpec = {
    family: "video",
    format: 1,
    width,
    height,
    background: "#121316",
    sample_rate: 48000,
    fps: { num: 30, den: 1 },
    duration_frames: 2,
    fonts: [],
    tracks: [
      {
        track_id: "main",
        kind: "visual",
        role: "main",
        order: 0,
        clips: [programClip("canvas-stage", canvasScene, width, height, 0, 2)],
      },
    ],
    provenance: {
      composition_id: randomUUID(),
      composition_version_id: randomUUID(),
      content_digest: "d".repeat(64),
    },
  };

  const result = await captureFrames(spec, [0], undefined, 640, true);
  const t0 = result.frames[0]?.dom_telemetry;
  assert.ok(t0, "canvas stage must include dom_telemetry");
  assert.ok(
    t0.foreground_coverage_ratio >= 0.9,
    `expected full-bleed canvas stage coverage >= 0.9, got ${t0.foreground_coverage_ratio}`,
  );
});

test("captureFrames reports subtitle_canvas_clash when canvas text collides with unboxed subtitle, and stays silent on clean canvas", { timeout: 90_000 }, async () => {
  const width = 1080;
  const height = 1920;
  const clashScene = `
export function render(ctx) {
  let canvas = ctx.root.querySelector("canvas");
  if (!canvas) {
    canvas = document.createElement("canvas");
    canvas.width = ctx.width;
    canvas.height = ctx.height;
    canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;";
    ctx.root.append(canvas);
  }
  const c = canvas.getContext("2d");
  c.fillStyle = "#101216";
  c.fillRect(0, 0, ctx.width, ctx.height);
  // Draw high-contrast canvas text directly inside the portrait subtitle band (~74%-79% height)
  c.fillStyle = "#E6E8EC";
  c.font = "bold 46px sans-serif";
  c.textAlign = "center";
  c.fillText("RENDER & TIMELINE ENGINE MISSING", ctx.width / 2, ctx.height * 0.755);
  c.fillText("3D STAGE COLLISION TEXT LAYER", ctx.width / 2, ctx.height * 0.785);
}
`;
  const cleanScene = `
export function render(ctx) {
  let canvas = ctx.root.querySelector("canvas");
  if (!canvas) {
    canvas = document.createElement("canvas");
    canvas.width = ctx.width;
    canvas.height = ctx.height;
    canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;";
    ctx.root.append(canvas);
  }
  const c = canvas.getContext("2d");
  c.fillStyle = "#101216";
  c.fillRect(0, 0, ctx.width, ctx.height);
}
`;
  const fontBytes = await readFile(fileURLToPath(new URL("../../../api/assets/fonts/Inter-Variable.ttf", import.meta.url)));
  const fontDigest = createHash("sha256").update(fontBytes).digest("hex");
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "font/ttf" });
    res.end(fontBytes);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const fontUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/Inter-Variable.ttf`;
  try {
  const makeSpec = (source: string): VideoSpec => ({
    family: "video",
    format: 1,
    width,
    height,
    background: "#101216",
    sample_rate: 48000,
    fps: { num: 30, den: 1 },
    duration_frames: 2,
    fonts: [
      {
        font_id: "inter",
        family: "Inter",
        format: "truetype",
        weight: 700,
        url: fontUrl,
        digest: fontDigest,
        font_set_digest: fontDigest,
      },
    ],
    subtitles: {
      render_mode: "builtin",
      style: {
        preset: "clean",
        font: { font_id: "inter", digest: fontDigest },
        font_size: 48,
        weight: 700,
        color: "#FFFFFF",
        highlight_color: "#F59E0B",
        position: "bottom",
        y_offset_px: 0,
        line_height: 1.25,
        letter_spacing: 0,
        text_transform: "none",
        secondary_line_scale: 0.75,
        secondary_line_opacity: 0.85,
        karaoke: false,
        background: null,
        background_mode: "box",
        background_opacity: 0,
        background_padding: [0, 0],
        background_radius: 0,
        border: null,
        strokes: [],
        shadows: [],
      },
      cues: [
        { cue_id: "c0", start_s: 0, end_s: 1, text: "不是套千篇一律模板，\n就是音画错拍、叠字穿帮" },
      ],
    },
    tracks: [
      {
        track_id: "main",
        kind: "visual",
        role: "main",
        order: 0,
        clips: [programClip("stage", source, width, height, 0, 2)],
      },
    ],
    provenance: {
      composition_id: randomUUID(),
      composition_version_id: randomUUID(),
      content_digest: "e".repeat(64),
    },
  });

  const clashRes = await captureFrames(makeSpec(clashScene), [0], undefined, 640, true);
  const clashTel = clashRes.frames[0]?.dom_telemetry;
  assert.ok(clashTel?.subtitle_canvas_clash, `expected subtitle_canvas_clash on colliding canvas text, got ${JSON.stringify(clashTel)}`);
  assert.equal(clashTel.subtitle_canvas_clash.boxed, false);

  const cleanRes = await captureFrames(makeSpec(cleanScene), [0], undefined, 640, true);
  const cleanTel = cleanRes.frames[0]?.dom_telemetry;
  assert.equal(cleanTel?.subtitle_canvas_clash, undefined, `expected no clash on clean canvas, got ${JSON.stringify(cleanTel)}`);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
