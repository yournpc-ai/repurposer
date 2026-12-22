import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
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
