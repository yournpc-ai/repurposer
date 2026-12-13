// A one-minute composition for the production entry point. Every source is staged
// from HTTP. The camera clip deliberately uses another rational frame rate.
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { videoSpecSchema } from "@rookie/video-spec";
import { runFfmpeg } from "../ffmpeg";

export function orbitDiagram(scene_id: string, color = "#ef7800") {
  const source = `import { cubicBezier } from "motion";
export function render({root, frame, width, height}) {
  const p = cubicBezier(0.3, 0, 0.7, 1)(frame % 120 / 119);
  root.innerHTML = '<line x1="60%" x2="95%" y1="80%" y2="80%" stroke="white" stroke-width="2"/>' +
    '<circle cx="' + width*(0.6+p*0.35) + '" cy="80%" r="' + width*.03 + '" fill="${color}"/>' +
    '<text x="60%" y="90%" font-size="' + height*.04 + '" fill="white">Distance over time</text>';
}`;
  return programClip(scene_id, "svg", source, 720, 840, 1920, 1080);
}

export function programClip(scene_id: string, kind: "html"|"svg"|"canvas2d"|"webgl", source: string,
  start_frame: number, end_frame: number, width: number, height: number) {
  return { scene_id, clip_id:"graphic-"+scene_id, start_frame, end_frame, source:null, animations:[],
    object:{kind:"program" as const, program_kind:kind, object_id:"drawing-"+scene_id, source, sha256:sha256(source),
      layout:layout(0,0,width,height), opacity:1, transform:{...transform, origin:"center" as const}} };
}

export const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const repo = fileURLToPath(new URL("../../../../", import.meta.url));
const studio = path.join(repo, "apps/web/public/gallery/showcase/talking-head.mp4");
const assetRoot = path.join(repo, "docs/experiments/mg-render/baseline/assets");
const cool = ["#6bd7bb", "#ffad6a", "#b4a3ff", "#80d8f1"];
const transform = { x: 0, y: 0, scale: 1, rotation: 0, origin: "center" };
const layout = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
const scenes = ["Aperture", "Source time", "Silhouette", "Reflection", "Velocity", "Vector",
  "Letterforms", "Depth of field", "Iris", "Halation", "Resonance", "Light",
  "Contours", "Orbit", "End credits"];
const fromPath = "M24 24 L300 20 L280 180 L22 170 Z";
const toPath = "M160 8 L310 100 L180 182 L8 100 Z";

export async function minuteFixture(directory: string) {
  const filmPath = path.join(directory, "camera.mp4");
  await runFfmpeg(["-v", "error", "-i", process.env.ROOKIE_TEST_FOOTAGE ?? studio, "-t", "3",
    "-vf", "scale=960:540:force_original_aspect_ratio=increase,crop=960:540,fps=24000/1001",
    "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", filmPath]);
  const still = path.join(directory, "image.png"), bed = path.join(directory, "bed.wav");
  await Promise.all([
    runFfmpeg(["-v", "error", "-ss", "1.5", "-i", filmPath, "-frames:v", "1", still]),
    runFfmpeg(["-v", "error", "-f", "lavfi", "-i", "aevalsrc=0.08*sin(2*PI*132*t)+0.04*sin(2*PI*197*t):s=48000:d=60",
      "-c:a", "pcm_s16le", bed]),
  ]);
  const files = new Map<string, Buffer>();
  for (const [name, file] of Object.entries({ "camera.mp4": filmPath, "image.png": still, "bed.wav": bed,
    "type.ttf": path.join(repo, "apps/api/assets/fonts/Inter-Variable.ttf"), "voice.wav": path.join(assetRoot, "voice.wav"),
    "impact.wav": path.join(assetRoot, "impact1.wav"), "foley.wav": path.join(assetRoot, "whoosh.wav") }))
    files.set(name, await readFile(file));

  const host = createServer((req, res) => {
    if (req.url === "/reference") {
      res.writeHead(200, {"content-type": "text/html"}).end('<!doctype html><body style="margin:0;overflow:hidden"><img style="display:block" id="plate"><script>window.__ROOKIE_RUNTIME__={ready:Promise.resolve()}</script>');
      return;
    }
    const bytes = files.get(req.url!.slice(1));
    if (!bytes) { res.writeHead(404).end(); return; }
    res.writeHead(200, { "content-length": bytes.length }).end(bytes);
  }).listen(0, "127.0.0.1");
  await once(host, "listening");
  const origin = "http://127.0.0.1:" + (host.address() as AddressInfo).port;
  const source = (name: string) => ({ url: origin + "/" + name, digest: sha256(files.get(name)!) });
  const font = source("type.ttf");
  const clip = (id: string, scene: number, object: object, extra: object = {}) => ({
    clip_id: id, scene_id: "s" + scene, start_frame: scene * 120, end_frame: (scene + 1) * 120,
    object: { ...object, object_id: id }, source: null, animations: [], ...extra,
  });
  const main = scenes.map((_, i) => clip("rule" + i, i, {
    kind: "shape", shape: "rect", layout: layout(96, 948, 1040, 14), corner_radius: 7,
    fill: cool[i % 4], stroke: null, stroke_width: 0, path: null, opacity: 1, transform,
  }, { animations: [{ animation_id: "travel" + i, property: "transform.position", target_object_id: "rule" + i,
    target_text_part_id: null, keyframes: [{ at: 0, value: [0, 0], easing: { kind: "linear" } },
      { at: 119, value: [480, 0], easing: { kind: "linear" } }] }] }));
  const titles = scenes.map((label, i) => clip("title" + i, i, {
    kind: "text", text: label, layout: layout(96, 740, 1728, 160), transform, opacity: 1,
    segmentation_version: "scalar-grapheme-v1", layout_version: "explicit-line-inline-v1",
    style: { font_size: 100, weight: 700, color: "#f3f3f0", background: null, align: "left", line_height: 1,
      font: { font_id: "Inter", digest: font.digest } },
    parts: [{ part_id: "line", kind: "line", text: label,
      text_range: { start: 0, end: label.length }, layout_range: { start: 0, end: label.length } }],
  }, { primitives: { typography: { position_px: [[0, 16], [48, 0]], wght: [400, 750], letter_spacing_px: [0, 3],
    line_height: [1.05, 1], reveal: [0.25, 1], stroke_length_px: 0, word_windows: [] } } }));
  const picture = { layout: layout(144, 128, 960, 540), fit: "cover", transform, opacity: 1 };
  const overlays = [clip("camera", 1, { ...picture,
    kind: "video", gain_db: 0, muted: true }, { source: { ...source("camera.mp4"), start_frame: 6, end_frame: 81 },
    source_time_curve: [{ out_frame: 0, source_ticks: 18000, easing: "ease_in" },
      { out_frame: 42, source_ticks: 90000 }, { out_frame: 72, source_ticks: 90000, easing: "ease_out" },
      { out_frame: 120, source_ticks: 243000 }] }),
    ...[2, 3, 4, 8, 9].map(i => clip("image" + i, i, { ...picture, kind: "image",
      ...(i === 9 && { color_grade: { intensity: 0.8, temperature: 0.3, tint: 0.1, contrast: 0.2,
        exposure: 0.1, saturation: -0.2, vignette: 0.1, grain: 0.03 } }) }, { source: source("image.png"),
      primitives: i === 2 ? { mask: { kind: "svg_path_mask", from_path: fromPath, to_path: toPath } } :
        i === 3 ? { mirror_tile: { translation_px: [24, 8], rotation_deg: 8, scale: [0.55, 0.55], expansion: 1 } } :
        i === 4 ? { motion_blur: { kind: "directional", samples: 7, velocity_px: [48, 12], shutter_angle_deg: 180 } } :
        i === 8 ? { mask: { kind: "iris_circle", center: [0.5, 0.5] } } :
        { motion_blur: { kind: "radial", samples: 7, center_px: [480, 270], strength: 0.13 } } })),
    clip("morph", 6, { ...picture, kind: "image" }, { source: source("image.png"),
      primitives: { mask: { kind: "svg_path_mask",
        from_path: "M10 20H940V520H10Z M410 180H580V340H410Z",
        to_path: "M480 4L944 264 480 532 8 264Z M440 255L480 200 536 260 480 322Z" } } }),
    ...[10, 11, 12, 13, 14].map(i => clip("plate" + i, i, {
      ...picture, kind: "image", layout: layout(144 + (i%3)*192, 72, 960, 540)
    }, { source: source("image.png"),
      ...(i === 10 && { end_frame: 1330 }), ...(i === 11 && { start_frame: 1310 }),
      primitives: { mask: i % 2 ? { kind: "stepped_blinds", bands: 12, stagger: 0.35 }
        : { kind: "diagonal_wipe", angle_deg: 42 } } })),
    clip("bokeh", 7, { kind: "shape", shape: "path", layout: layout(120, 200, 800, 480),
      transform, opacity: 1, fill: "#ffc668", stroke: null, stroke_width: 0, corner_radius: 0, path: fromPath },
    { primitives: { particles: { kind: "particle_transition", from_path: fromPath, to_path: toPath,
      count: 384, seed: 71, turns: 2.5, spread: 72, depth: 160, radius: 3, focus_z: 5, aperture: 0.09, color: "#ffbb70" } } })];
  const audio = (role: string, name: string, at: number, length: number, gain: number) => ({
    track_id: role, kind: "audio", role, order: 0, clips: [{ clip_id: role, scene_id: null, start_frame: at,
      end_frame: at + length, source: { ...source(name), start_frame: 0, end_frame: length }, animations: [],
      object: { kind: "audio", object_id: role, gain_db: gain } }],
  });
  const spec = videoSpecSchema.parse({ family: "video", format: 1, fps: { num: 30, den: 1 }, sample_rate: 48000,
    width: 1920, height: 1080, background: "#16202c", duration_frames: 1800,
    fonts: [{ font_id: "Inter", family: "Inter", format: "truetype", weight: 700, ...font, font_set_digest: font.digest }],
    tracks: [{ track_id: "scenes", kind: "visual", role: "main", order: 0, clips: main },
      { track_id: "visuals", kind: "visual", role: "overlay", order: 1, clips: overlays },
      { track_id: "titles", kind: "visual", role: "title", order: 2, clips: titles },
      { track_id:"graphics", kind:"visual", role:"overlay", order:3, clips:[orbitDiagram("s6")] },
      audio("music", "bed.wav", 0, 1800, -15), audio("voice", "voice.wav", 80, 100, -4),
      audio("sfx", "impact.wav", 719, 12, -9), audio("foley", "foley.wav", 877, 16, -11)],
    transitions: [{ transition_id: "blend", kind: "crossfade", from_clip_id: "plate10", to_clip_id: "plate11",
      start_frame: 1310, cut_frame: 1320, end_frame: 1330 }],
    provenance: { composition_id: "1d80bf69-f473-4056-9aee-6ae27c088257",
      composition_version_id: "1d80bf69-f473-4056-9aee-6ae27c088258", content_digest: sha256("camera-studies-v1") } });
  return { spec, filmPath, origin, exposePlate(bytes: Buffer) {
    const name = sha256(bytes) + ".png";
    files.set(name, bytes);
    return origin + "/" + name;
  }, close: () => new Promise<void>(resolve => { host.close(() => resolve()); host.closeAllConnections(); }) };
}
