import fs from "node:fs/promises";
import path from "node:path";
import { bundle } from "@remotion/bundler";

import { COMPONENT_DEPENDENCIES, type ComponentSourceBundle } from "./contract";
import { scopedImports } from "./policy";
import { browserExecutable, renderRoot } from "./platform";
import type { VideoMotionBlockObject } from "@repurposer/video-spec";
import type { IsolatedRequest } from "./sidecar";
import { renderRawVideo } from "../video/raw";
import { createMotionKitWebpack, TAILWIND_CSS_ENTRY, VIDEO_REMOTION_SRC } from "../video/tailwindWebpack";

const shim = `import React from "react";
import { CustomComponentScopeContext } from "@repurposer/video-remotion";
export { AbsoluteFill, Sequence, Series, useCurrentFrame, interpolate, spring, Easing, random, Img } from "remotion";
export function useVideoConfig() {
  const {width, height, fps, durationInFrames} = React.useContext(CustomComponentScopeContext);
  return {width, height, fps, durationInFrames};
}
export function scoped(Scene) {
  return function ClipScene(props) {
    // A digest pins the same resource identities for every instance. Also
    // support staticFile calls during module initialization and in callbacks.
    resources = React.useContext(CustomComponentScopeContext).resources;
    return <Scene {...props}/>;
  };
}
export function staticFile(path) {
  const resource = resources.find(r => r.path === path);
  if (!resource) throw new Error("staticFile path is not a declared fixed resource: " + path);
  return resource.url;
}
const Props = React.createContext(null);
let Root;
export function registerRoot(component) { Root = component; }
export function Composition({id, component: Scene, defaultProps}) {
  const {props, selected} = React.useContext(Props);
  if (id !== compositionId) return null;
  selected.current = true;
  return <Scene {...defaultProps} {...props}/>;
}
export function RegisteredScene(props) {
  const selected = React.useRef(false);
  selected.current = false;
  React.useLayoutEffect(() => {
    if (!selected.current) throw new Error("Missing registered composition " + compositionId);
  });
  return <Props.Provider value={{props, selected}}><Root/></Props.Provider>;
}`;

async function writeComponent(work: string, source: ComponentSourceBundle, resources: VideoMotionBlockObject["resources"]) {
  const dir = path.join(work, source.program_digest);
  await fs.mkdir(dir);
  const shimPath = path.join(dir, "shim.tsx");
  const project = source.project;
  await fs.writeFile(shimPath, shim + "\nconst compositionId = " + JSON.stringify(project?.composition_id ?? "Scene")
    + ";\nlet resources = " + JSON.stringify(resources.map(({path, url}) => ({path, url}))) + ";");
  if (!project) {
    const generated = path.join(dir, "scene.tsx");
    await fs.writeFile(generated, 'import React from "react";\nimport {AbsoluteFill,Sequence,Series,useCurrentFrame,useVideoConfig,interpolate,spring,Easing,random} from "./shim";\n' + source.code);
    return generated;
  }
  for (const file of project.files) {
    const destination = path.join(dir, "project", file.path);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.writeFile(destination, scopedImports(file, shimPath), { flag: "wx" });
  }
  const entry = path.join(dir, "project", project.entry);
  // The API registration has exactly one direct Scene export. Other authored
  // roots keep their registration and select the requested Composition by id.
  const root = project.files.find(file => file.path === project.entry)!.content;
  const simpleRoot = `import React from "react";
import { AbsoluteFill, Composition, registerRoot } from "remotion";
import Scene from "./Scene";
const output = ${JSON.stringify(source.output)};
const Root = () => <Composition id={${JSON.stringify(project.composition_id)}} component={Scene}
  width={output.width} height={output.height} fps={output.fps} durationInFrames={output.duration_frames} />;
registerRoot(Root);
`;
  if (project.entry === "src/Root.tsx" && root === simpleRoot) return path.join(dir, "project/src/Scene.tsx");
  const adapter = path.join(dir, "component.tsx");
  await fs.writeFile(adapter, `import ${JSON.stringify(entry)};\nexport { RegisteredScene as default } from "./shim";`);
  return adapter;
}

async function main() {
  for (const [name, version] of Object.entries(COMPONENT_DEPENDENCIES)) {
    const manifestPath = path.join(renderRoot, "node_modules", name, "package.json");
    const installed = JSON.parse(await fs.readFile(manifestPath, "utf8")).version;
    if (installed !== version) throw new Error("Unexpected dependency version: " + name);
  }
  const [requestPath, resultPath, publicDir] = process.argv.slice(2);
  const { spec, component_sources, frameRange }: IsolatedRequest = JSON.parse(await fs.readFile(requestPath, "utf8"));
  const work = path.dirname(requestPath);
  const imports = [], registry = [];
  const resources = new Map<string, VideoMotionBlockObject["resources"]>();
  for (const track of spec.tracks) for (const { object } of track.clips) {
    if (object.kind !== "custom_component") continue;
    // Equal digests pin identical ordered image identities, even if two
    // signed URLs staged those bytes under different cache filenames.
    object.resources = resources.get(object.program_digest) ?? object.resources;
    resources.set(object.program_digest, object.resources);
  }
  for (const [i, source] of Object.values(component_sources).entries()) {
    const file = await writeComponent(work, source, resources.get(source.program_digest)!);
    imports.push(`import {scoped as scope${i}} from "./${source.program_digest}/shim";`);
    imports.push(`import Scene${i} from ${JSON.stringify(file)};`);
    registry.push(`${JSON.stringify(source.program_digest)}: scope${i}(Scene${i})`);
  }
  await fs.writeFile(
    path.join(work, "tailwind.css"),
    `@import ${JSON.stringify(TAILWIND_CSS_ENTRY)};\n@source ${JSON.stringify(VIDEO_REMOTION_SRC)};\n@source "./";\n.mk-deterministic, .mk-deterministic * { animation: none !important; transition: none !important; }\n`,
  );
  const entryPoint = path.join(work, "entry.tsx");
  await fs.writeFile(entryPoint, `import "./tailwind.css";
import React from "react";
import { Composition, registerRoot } from "remotion";
import { Video } from "@repurposer/video-remotion";
${imports.join("\n")}
const customComponents = {${registry.join(",")}};
const Movie = ({spec}) => <Video spec={spec} customComponents={customComponents}/>;
registerRoot(() => <Composition id="Video" component={Movie} width={${spec.width}} height={${spec.height}}
  fps={${spec.fps.num / spec.fps.den}} durationInFrames={${spec.duration_frames}}/>);`);
  const serveUrl = await bundle({
    entryPoint, rootDir: work, publicDir,
    outDir: path.join(work, "bundle"), enableCaching: false,
    webpackOverride: createMotionKitWebpack(work),
  });
  const browser = browserExecutable();
  if (!browser) throw new Error("Isolated browser unavailable");
  await renderRawVideo(spec, serveUrl, resultPath, browser, frameRange);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
