import { parse, type AnyNode } from "acorn";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { buildSync } from "esbuild";
import { z } from "zod";
import * as motionMath from "@rookie/motion-math";
import rough from "roughjs";
// @ts-expect-error — local JS re-export of d3-scale/d3-shape/d3-interpolate
import * as d3 from "./d3.js";

export const programSubmission = z.object({
  kind: z.enum(["html", "svg", "canvas2d", "webgl"]),
  source: z.string().min(1).max(524288),
}).strict();

const imports = new Set(["@rookie/motion-math", "roughjs", "d3", "d3-scale", "d3-shape", "d3-interpolate", "three"]);
const forbidden = new Set(["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "sendBeacon", "importScripts",
  "eval", "Function", "require", "setTimeout", "setInterval", "requestAnimationFrame", "Date", "performance",
  "getRandomValues"]);
const external = /(?:https?:\/\/|wss?:\/\/|(?:^|[\s"'`(])\/\/[a-z0-9][a-z0-9.-]*\.[a-z]{2,})/i;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

export function auditProgram(input: unknown) {
  const {kind, source} = programSubmission.parse(input);
  const ast = parse(source, { ecmaVersion: "latest", sourceType: "module" });
  if (!ast.body.some(s => s.type === "ExportNamedDeclaration" && s.declaration?.type === "FunctionDeclaration"
    && s.declaration.id?.name === "render" && !s.declaration.generator))
    throw new Error("Export a render(ctx) function");

  function checkLiteral(value:unknown) {
    // DOM namespace identifiers do not resolve or request a resource, including inline xmlns attributes.
    if (typeof value === "string") {
      const stripped = value.replaceAll("http://www.w3.org/2000/svg", "").replaceAll("http://www.w3.org/1999/xlink", "");
      if (external.test(stripped)) throw new Error("External URL in scene program");
    }
  }
  function visit(node: AnyNode) {
    switch (node.type) {
      case "ImportDeclaration":
        if (!imports.has(String(node.source.value)) || node.source.value === "three" && kind !== "webgl")
          throw new Error("Unavailable scene program import: " + node.source.value);
        break;
      case "ExportNamedDeclaration":
        if (!node.source) break;
        throw new Error("Scene programs cannot re-export another module");
      case "ImportExpression":
      case "ExportAllDeclaration":
      case "MetaProperty":
        throw new Error("Only static library imports are supported");
      case "Literal":
        checkLiteral(node.value);
        break;
      case "TemplateElement":
        checkLiteral(node.value.cooked);
        break;
      case "Identifier":
        if (forbidden.has(node.name)) throw new Error("Unavailable scene API: " + node.name);
        break;
      case "MemberExpression": {
        const key = node.property.type === "Identifier" && !node.computed ? node.property.name :
          node.property.type === "Literal" ? node.property.value : undefined;
        if (typeof key === "string" && (forbidden.has(key) || ["random", "open", "getRandomValues"].includes(key)))
          throw new Error("Unavailable scene API: " + key);
        break;
      }
    }
    for (const value of Object.values(node)) {
      for (const child of Array.isArray(value) ? value : [value])
        if (child && typeof child.type === "string") visit(child);
    }
  }
  visit(ast);
  return {kind, source, sha256:hash(source)};
}

// Scene descriptors and mount validation may resolve the same module many times.
const compiled = new Map<string, {source:string; sha256:string; asset_path:string}>();
export function compileProgram(program: ReturnType<typeof auditProgram>) {
  const cached = compiled.get(program.sha256);
  if (cached) return cached;
  const source = buildSync({
    stdin: {contents:program.source, resolveDir:fileURLToPath(new URL("../../../", import.meta.url)), sourcefile:"scene.mjs"},
    alias:{d3:fileURLToPath(new URL("./d3.js", import.meta.url))},
    write:false, platform:"browser", target:"chrome120", bundle:true, format:"esm", minify:true,
    legalComments:"inline", logLevel:"silent",
  }).outputFiles[0].text;
  const sha256 = hash(source);
  const result = {source, sha256, asset_path:"assets/programs/" + sha256 + ".mjs"};
  if (compiled.size >= 32) compiled.delete(compiled.keys().next().value!);
  compiled.set(program.sha256, result);
  return result;
}

/** Lightweight 3-frame (start/mid/end) JS smoke check for canvas2d/svg/html ScenePrograms.
 * Catches runtime ReferenceErrors / TypeErrors (e.g. ctx.root.setTransform vs ctx2d) immediately at audit time. */
export async function smokeTestProgram(program: ReturnType<typeof auditProgram>) {
  if (program.kind === "webgl") return; // WebGL requires GPU/headless context; skip mock VM check.
  const cjs = buildSync({
    stdin: { contents: program.source, resolveDir: fileURLToPath(new URL("../../../", import.meta.url)), sourcefile: "scene.mjs" },
    alias: { d3: fileURLToPath(new URL("./d3.js", import.meta.url)) },
    write: false, platform: "browser", target: "es2022", bundle: true, format: "cjs",
    logLevel: "silent",
  }).outputFiles[0].text;

  const makeEl = (tag: string): any => {
    const styleObj: Record<string, string> = {};
    const children: any[] = [];
    const attrs: Record<string, string> = {};
    const el: any = {
      tagName: tag.toUpperCase(),
      style: new Proxy(styleObj, {
        get: (t, p) => (p === "setProperty" ? (k: string, v: string) => { t[k] = String(v); } : t[String(p)] ?? ""),
        set: (t, p, v) => { t[String(p)] = String(v); return true; },
      }),
      dataset: {},
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      children,
      childNodes: children,
      innerHTML: "",
      textContent: "",
      width: 1920,
      height: 1080,
      setAttribute(k: string, v: string) { attrs[k] = String(v); },
      getAttribute(k: string) { return attrs[k] ?? null; },
      removeAttribute(k: string) { delete attrs[k]; },
      append(...nodes: any[]) { children.push(...nodes); },
      appendChild(n: any) { children.push(n); return n; },
      replaceChildren(...nodes: any[]) { children.length = 0; children.push(...nodes); },
      remove() {},
      querySelector: () => null,
      querySelectorAll: () => [],
      getBoundingClientRect: () => ({ x: 0, y: 0, width: 1920, height: 1080, top: 0, left: 0, right: 1920, bottom: 1080 }),
      getTotalLength: () => 100,
      getComputedTextLength: () => 100,
      getAnimations: () => [],
      getContext: (mode: string) => (mode === "2d" ? makeCtx2d(el) : null),
    };
    return el;
  };

  const makeGradient = () => ({ addColorStop() {} });
  const makeCtx2d = (canvasEl: any): any => ({
    canvas: canvasEl,
    fillStyle: "#000", strokeStyle: "#000", lineWidth: 1, lineCap: "butt", lineJoin: "miter",
    miterLimit: 10, lineDashOffset: 0, shadowBlur: 0, shadowColor: "transparent", shadowOffsetX: 0, shadowOffsetY: 0,
    font: "10px sans-serif", textAlign: "start", textBaseline: "alphabetic", globalAlpha: 1,
    globalCompositeOperation: "source-over", filter: "none", imageSmoothingEnabled: true,
    save() {}, restore() {}, reset() {}, scale() {}, rotate() {}, translate() {}, transform() {},
    setTransform() {}, resetTransform() {}, clearRect() {}, fillRect() {}, strokeRect() {},
    beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, bezierCurveTo() {}, quadraticCurveTo() {},
    arc() {}, arcTo() {}, ellipse() {}, rect() {}, roundRect() {}, fill() {}, stroke() {}, clip() {},
    fillText() {}, strokeText() {}, measureText: (t: string) => ({ width: String(t ?? "").length * 12 }),
    drawImage() {}, setLineDash() {}, getLineDash: () => [],
    createLinearGradient: makeGradient, createRadialGradient: makeGradient, createConicGradient: makeGradient,
    createPattern: () => ({}),
    createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    getImageData: (x: number, y: number, w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    putImageData() {},
  });

  const doc = {
    createElement: (t: string) => makeEl(t),
    createElementNS: (_ns: string, t: string) => makeEl(t),
    createTextNode: (t: string) => ({ nodeValue: t }),
    querySelector: () => null,
    querySelectorAll: () => [],
    fonts: { ready: Promise.resolve() },
  };
  const ImageMock = class {
    src = ""; crossOrigin = ""; width = 1920; height = 1080; naturalWidth = 1920; naturalHeight = 1080; complete = true;
    decode() { return Promise.resolve(); }
  };
  const Path2DMock = class {
    addPath() {} moveTo() {} lineTo() {} bezierCurveTo() {} quadraticCurveTo() {} arc() {} arcTo() {} ellipse() {} rect() {} roundRect() {} closePath() {}
  };
  const mod = { exports: {} as any };
  const sandbox = vm.createContext({
    module: mod, exports: mod.exports, console: { log() {}, warn() {}, error() {} },
    document: doc, window: { devicePixelRatio: 1 }, Image: ImageMock, Path2D: Path2DMock,
    SVGElement: Object, HTMLElement: Object, HTMLCanvasElement: Object,
    Math, Number, String, Boolean, Array, Object, Map, Set, JSON, RegExp, Error, TypeError, RangeError,
    Uint8ClampedArray, Uint8Array, Float32Array, Float64Array, Int32Array, Promise,
  });
  vm.runInContext(cjs, sandbox, { timeout: 200 });
  const render = mod.exports?.render;
  if (typeof render !== "function") throw new Error("Scene program did not export a callable render(ctx) function");

  const libs = { motionMath, rough, d3 };
  for (const frame of [0, 45, 89]) {
    const el = makeEl(program.kind === "canvas2d" ? "canvas" : program.kind === "svg" ? "svg" : "div");
    const ctx2d = program.kind === "canvas2d" ? makeCtx2d(el) : undefined;
    const ctx = {
      width: 1920, height: 1080, fps: 30, durationFrames: 90,
      sceneStartFrame: 0, sceneEndFrame: 90,
      frame, progress: frame / 89,
      localFrame: frame, localDurationFrames: 90, localProgress: frame / 89,
      root: ctx2d ?? el,
      canvas: program.kind === "canvas2d" ? el : undefined,
      ctx2d,
      el,
      assets: new Proxy({}, { get: () => "data:image/png;base64," }),
      libs,
    };
    try {
      const res = render(ctx);
      if (res && typeof res.then === "function") {
        await Promise.race([
          res,
          new Promise((_, reject) => setTimeout(() => reject(new Error("Scene program smoke test timed out (>200ms)")), 200)),
        ]);
      }
    } catch (err: unknown) {
      const msg = err && typeof err === "object" && "message" in err ? String((err as { message: unknown }).message) : String(err);
      throw new Error(`Scene program runtime error at localFrame=${frame}: ${msg}`);
    }
  }
}
