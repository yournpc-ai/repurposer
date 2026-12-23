import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build, transformSync } from "esbuild";
import {
  runtimeManifestSchema, type AudioBusGroup, type RuntimeManifest, type RuntimeMode, type SceneDigestInput,
} from "@rookie/html-runtime-contract";
import { SOURCE_TICKS_PER_SECOND, videoSpecSchema, type VideoSpec } from "@rookie/video-spec";
import { auditProgram, compileProgram, programUsesHeavy3D } from "./programs/audit";
import { compileTailwindForPrograms } from "./tailwind";
import { busFilters } from "../four-bus";
import { prepareSourceFrames } from "./source-frames";

const here = fileURLToPath(new URL(".", import.meta.url));
const sha = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const json = (data: unknown) => JSON.stringify(data).replaceAll("<", "\\u003c");
const compilerDigest = sha(Buffer.concat(["compiler.ts", "programs/audit.ts"].map(file => readFileSync(path.join(here,file)))));

/** Cut on the editorial cut_frame when centered transitions overlap their adjacent main clips. */
export function describeRuntimeScenes(spec: VideoSpec): SceneDigestInput["scene"][] {
  const clips = spec.tracks.filter(t => t.kind === "visual" && t.role === "main").flatMap(t => t.clips);
  // A title-only scene has its own editorial cut.
  // Titles over footage use the main clip's cut, including centered transitions.
  const footageScenes = new Set(clips.map(clip => clip.scene_id));
  for (const track of spec.tracks) {
    if (track.kind === "visual" && track.role === "title") {
      clips.push(...track.clips.filter(clip => !footageScenes.has(clip.scene_id)));
    }
  }
  const starts = new Map<string, number>();
  for (const clip of clips) if (clip.scene_id && clip.start_frame < spec.duration_frames) {
    const cut = spec.transitions?.find(t => t.to_clip_id === clip.clip_id)?.cut_frame ?? clip.start_frame;
    starts.set(clip.scene_id, Math.max(0, Math.min(starts.get(clip.scene_id) ?? cut, cut)));
  }
  const ordered = spec.scene_cuts?.map(c => [c.scene_id, c.start_frame] as const) ?? [...starts].sort((a, b) => a[1] - b[1]);
  if (!ordered.length || ordered[0][1] > 0) {
    let synthetic = "timeline";
    while (starts.has(synthetic)) synthetic += "-";
    ordered.unshift([synthetic, 0]);
  }
  return ordered.map(([scene_id, start_frame], i) => {
    const end_frame = ordered[i + 1]?.[1] ?? spec.duration_frames;
    if (end_frame <= start_frame) throw new Error("Ambiguous main-track scene cut");
    const heavy_3d = spec.tracks.some(t => t.clips.some(c => {
      if (!(c.start_frame < end_frame && start_frame < c.end_frame)) return false;
      if (c.primitives?.particles) return true;
      if (c.object.kind !== "program") return false;
      if (programUsesHeavy3D(c.object.source)) return true;
      return Boolean(c.object.asset_ids?.some(id => /\.gl(?:b|tf)(?:$|\?)/i.test(spec.program_assets?.[id]?.url ?? "")));
    }));
    return { scene_id, start_frame, end_frame, heavy_3d, seed: 0 };
  });
}

const builds = new Map<boolean, Promise<string>>();
function script(heavy: boolean) {
  let bundle = builds.get(heavy);
  if (!bundle) {
    bundle = build({
      absWorkingDir: here, entryPoints: ["browser.ts"], write: false, bundle: true, format: "iife",
      platform: "browser", target: "chrome120", minify: true, legalComments: "inline",
      banner: {js: "/*! Rough.js\n" + readFileSync(createRequire(import.meta.url).resolve("roughjs/LICENSE"), "utf8") + "\n*/"},
      define: { ROOKIE_HEAVY: String(heavy), "process.env.NODE_ENV": '"production"' },
    }).then(r => r.outputFiles[0].text);
    builds.set(heavy, bundle);
    bundle.catch(() => builds.delete(heavy));
  }
  return bundle;
}

let identity: Promise<{ compiler_digest: string; runtime_digest: string }> | undefined;
export function runtimeBuildIdentity() {
  identity ??= Promise.all([script(true), script(false)]).then(code => ({
    compiler_digest: compilerDigest,
    runtime_digest: sha(JSON.stringify(code)),
  })).catch(error => { identity = undefined; throw error; });
  return identity;
}

type Options = {
  mode: RuntimeMode; scenes: RuntimeManifest["scenes"][number][]; audioBuses: AudioBusGroup[];
  resolveAsset(url: string): string | Promise<string>; runtime: SceneDigestInput["runtime"];
  parentOrigin?: string;
  sampleFrames?: readonly number[];
};

async function hashFile(file: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

export async function compileRuntimeBundle(input: VideoSpec, directory: string, options: Options): Promise<RuntimeManifest> {
  const spec = videoSpecSchema.parse(input);
  for (const bus of options.audioBuses) busFilters(bus);
  const clips = spec.tracks.flatMap(t => t.clips);
  if (new Set(clips.map(c => c.clip_id)).size !== clips.length) throw new Error("Duplicate runtime clip ID");
  for (const c of clips) {
    const obj = c.object;
    if (obj.kind === "image" && !c.source) throw new Error("Missing media source for "+c.clip_id);
    for (const a of c.animations) if (a.target_object_id !== obj.object_id || a.target_text_part_id !== null)
      throw new Error("Animation targets an unknown object: "+a.animation_id);
  }
  if (spec.subtitles) {
    const sf = spec.subtitles.style.font;
    if (!spec.fonts.some(f => f.font_id === sf.font_id && f.font_set_digest === sf.digest)) {
      throw new Error("Missing pinned font set for subtitles");
    }
  }
  const assets = new Map<string, string>();
  await fs.mkdir(path.join(directory, "assets", "programs"), { recursive: true });
  async function write(name: string, data: Buffer | string) {
    await fs.writeFile(path.join(directory, name), data);
    assets.set(name, sha(data));
  }
  // Sources have already gone through host staging. URL metadata never reaches the browser.
  const copies = new Map<string, string>();
  async function pin(source: {url: string; digest?: string}) {
    const src = await options.resolveAsset(source.url);
    const known = copies.get(src);
    if (known) {
      if (source.digest && source.digest !== assets.get(known)) throw new Error("Conflicting asset digest");
      source.url = known;
      return;
    }
    const ext = path.extname(src).toLowerCase();
    if (ext && !/^\.[a-z0-9]{1,8}$/.test(ext)) throw new Error("Invalid staged asset extension");
    const digest = await hashFile(src);
    if (source.digest && source.digest !== digest) throw new Error("Staged asset digest mismatch");
    const name = "assets/" + digest + ext;
    if (!assets.has(name)) await fs.copyFile(src, path.join(directory, name), fs.constants.COPYFILE_FICLONE);
    copies.set(src, name);
    assets.set(name, digest);
    source.url = name;
  }
  const inlineModels: Array<{ url: string; b64: string }> = [];
  for (const asset of Object.values(spec.program_assets ?? {})) {
    await pin(asset);
    if (/\.gl(?:b|tf)(?:$|\?)/i.test(asset.url)) {
      const bytes = await fs.readFile(path.join(directory, asset.url));
      inlineModels.push({ url: asset.url, b64: bytes.toString("base64") });
    }
  }
  for (const font of spec.fonts) await pin(font);
  for (const t of spec.tracks) for (const c of t.clips) {
    if (c.source) await pin(c.source);
    if (c.audio_override) await pin(c.audio_override);
    if (c.object.kind === "program" && c.object.video_slots?.length) {
      for (const slot of c.object.video_slots) await pin(slot);
    }
  }
  const { scenes, audioBuses } = options;
  const declarations = describeRuntimeScenes(spec);
  if (declarations.length !== scenes.length || declarations.some((s, i) => {
    const m = scenes[i];
    return m.scene_id !== s.scene_id || m.start_frame !== s.start_frame || m.end_frame !== s.end_frame ||
      m.heavy_3d !== s.heavy_3d;
  })) throw new Error("Compiled scene projection does not match scene cache");
  const bound: string[] = [];
  const htmlProgramSources: string[] = [];
  for (const track of spec.tracks) {
    for (const clip of track.clips) {
      if (clip.object.kind !== "program") continue;
      const audited = auditProgram({ source: clip.object.source });
      if (audited.sha256 !== clip.object.sha256) throw new Error("Program clip sha256 mismatch: " + clip.clip_id);
      htmlProgramSources.push(clip.object.source);
      const compiled = compileProgram(audited);
      clip.object.asset_path = compiled.asset_path;
      if (assets.has(compiled.asset_path)) continue;
      await write(compiled.asset_path, compiled.source);
      const code = transformSync(compiled.source, { format: "iife", globalName: "program", minify: true }).code;
      const binding = "window.__ROOKIE_RENDER__[" + json(compiled.asset_path) + "]";
      bound.push(binding + "=(ctx)=>{ " + code + ";return program.render(ctx); };");
    }
  }
  const tailwindCss = htmlProgramSources.length > 0
    ? await compileTailwindForPrograms(htmlProgramSources, spec)
    : "";
  const version = {
    composition_id: spec.provenance.composition_id,
    version_id: spec.provenance.composition_version_id,
    content_digest: spec.provenance.content_digest,
    runtime_digest: options.runtime.runtime_digest,
  };
  await write("assets/spec.json", json(spec));
  if (options.mode === "export_offline") {
    const frames = await prepareSourceFrames(directory, spec, [...assets].map(([path, sha256]) => ({path, sha256})), options.sampleFrames);
    for (const f of frames) assets.set(f.path, f.sha256);
  }
  const config = { spec, scenes, audioBuses, version, parentOrigin: options.parentOrigin };
  const browser = await script(scenes.some(s => s.heavy_3d));
  const executable = "window.__ROOKIE_RENDER__=Object.create(null);"
    + bound.join("\n").replace(/<\/script/gi, "<\\/script") + "\n" + browser.replace(/<\/script/gi, "<\\/script");
  // This policy intersects the preview/export response policy. Only the lowered
  // executable has this hash, including on a direct navigation to the bundle.
  const digest = createHash("sha256").update(executable).digest("base64");
  const scriptPolicy = `<meta http-equiv="Content-Security-Policy" content="script-src 'sha256-${digest}'">`;
  const html = '<!doctype html><html><head><meta charset="utf-8">' + scriptPolicy +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<style>*{box-sizing:border-box}body,html{margin:0;width:100%;height:100%;overflow:hidden;background:black}' +
    'main{position:absolute;overflow:hidden;isolation:isolate;transform-origin:top left}section{position:absolute;inset:0;overflow:hidden}' +
    '[data-object-kind="program"] div > *,[data-object-kind="program"] svg > *{pointer-events:auto}' +
    // Only the local surface is selectable, even if a child paints beyond its bounds.
    '[data-object-kind="program"] [data-program-surface] *{pointer-events:none!important}' +
    '[hidden]{display:none!important}canvas,img,video,svg{display:block}' +
    (tailwindCss ? "\n" + tailwindCss : "") +
    '</style></head><body><main></main>' +
    inlineModels.map(m => `<script type="application/octet-stream" data-rookie-model="${m.url}">${m.b64}</script>`).join("") +
    '<script type="application/json" id="config">' + json(config) + '</script><script>' + executable + '</script></body></html>';
  await write("index.html", html);
  const manifest = runtimeManifestSchema.parse({
    contract_version: 1, mode: options.mode, entry: "index.html", provenance: version,
    output: { width: spec.width, height: spec.height, fps: spec.fps, timebase: SOURCE_TICKS_PER_SECOND },
    duration_frames: spec.duration_frames, scenes, audio_buses: audioBuses,
    assets: [...assets].map(([path, sha256]) => ({ path, sha256 })).sort((a,b) => a.path.localeCompare(b.path)),
  });
  await fs.writeFile(path.join(directory, "manifest.json"), JSON.stringify(manifest));
  return manifest;
}
