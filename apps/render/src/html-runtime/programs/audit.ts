import { parse, type AnyNode } from "acorn";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { buildSync } from "esbuild";
import { z } from "zod";
import * as motion from "./motion";
import rough from "roughjs";
// @ts-expect-error — local JS re-export of d3-scale/d3-shape/d3-interpolate
import * as d3 from "./d3.js";

export const programSubmission = z.object({
  kind: z.enum(["html", "svg", "canvas2d", "webgl"]),
  source: z.string().min(1).max(524288),
}).strict();

const imports = new Set([
  "motion", "roughjs", "three",
  "d3", "d3-array", "d3-axis", "d3-chord", "d3-color", "d3-contour", "d3-delaunay",
  "d3-ease", "d3-force", "d3-format", "d3-geo", "d3-hierarchy", "d3-interpolate",
  "d3-path", "d3-polygon", "d3-quadtree", "d3-scale", "d3-scale-chromatic",
  "d3-selection", "d3-shape", "d3-time", "d3-time-format",
]);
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
      if (external.test(stripped)) throw new Error("External URL in program");
    }
  }
  function visit(node: AnyNode) {
    switch (node.type) {
      case "ImportDeclaration":
        if (node.source.value === "motion") {
          for (const spec of node.specifiers) {
            if (spec.type !== "ImportSpecifier" || spec.imported.type !== "Identifier" ||
                !Object.hasOwn(motion, spec.imported.name))
              throw new Error("Use named, frame-driven Motion imports (" + Object.keys(motion).join(", ") +
                ") or ctx.libs.motion. Sample at ctx.localTime instead of running a live animation.");
          }
        }
        if (!imports.has(String(node.source.value)) || node.source.value === "three" && kind !== "webgl")
          throw new Error("Unavailable program import: " + node.source.value);
        break;
      case "ExportNamedDeclaration":
        if (!node.source) break;
        throw new Error("Programs cannot re-export another module");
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
    write:false, platform:"browser", target:"chrome120", bundle:true, format:"esm", minify:true,
    legalComments:"inline", logLevel:"silent",
  }).outputFiles[0].text;
  const sha256 = hash(source);
  const result = {source, sha256, asset_path:"assets/programs/" + sha256 + ".mjs"};
  if (compiled.size >= 32) compiled.delete(compiled.keys().next().value!);
  compiled.set(program.sha256, result);
  return result;
}

/** Lightweight 3-frame (start/mid/end) JS smoke check for canvas2d/svg/html ProgramObjects.
 * Catches runtime ReferenceErrors / TypeErrors (e.g. ctx.root.setTransform vs ctx2d) immediately at audit time. */
export async function smokeTestProgram(program: ReturnType<typeof auditProgram>) {
  if (program.kind === "webgl") return; // WebGL requires GPU/headless context; skip mock VM check.
  const cjs = buildSync({
    stdin: { contents: program.source, resolveDir: fileURLToPath(new URL("../../../", import.meta.url)), sourcefile: "scene.mjs" },
    write: false, platform: "browser", target: "es2022", bundle: true, format: "cjs",
    logLevel: "silent",
  }).outputFiles[0].text;

  const SVG_NS = "http://www.w3.org/2000/svg";
  const doc: any = {
    documentElement: null as any,
    createElement: (t: string) => makeEl(t, "http://www.w3.org/1999/xhtml"),
    createElementNS: (ns: string, t: string) => makeEl(t, ns || SVG_NS),
    createTextNode: (t: string) => ({ nodeType: 3, nodeValue: String(t ?? ""), parentNode: null }),
    querySelector: () => null,
    querySelectorAll: () => [],
    fonts: { ready: Promise.resolve() },
  };
  const makeEl = (tag: string, ns = SVG_NS): any => {
    const styleObj: Record<string, string> = {};
    const children: any[] = [];
    const attrs: Record<string, string> = {};
    const link = (node: any) => {
      if (node && typeof node === "object") node.parentNode = el;
      return node;
    };
    const el: any = {
      nodeType: 1,
      tagName: ns === SVG_NS ? tag : tag.toUpperCase(),
      nodeName: ns === SVG_NS ? tag : tag.toUpperCase(),
      localName: tag.toLowerCase(),
      namespaceURI: ns,
      ownerDocument: doc,
      parentNode: null,
      get firstChild() { return children[0] ?? null; },
      get lastChild() { return children[children.length - 1] ?? null; },
      get nextSibling() {
        const siblings = el.parentNode?.childNodes;
        if (!Array.isArray(siblings)) return null;
        const idx = siblings.indexOf(el);
        return idx >= 0 && idx + 1 < siblings.length ? siblings[idx + 1] : null;
      },
      style: new Proxy(styleObj, {
        get: (t, p) => {
          if (p === "setProperty") return (k: string, v: string) => { t[k] = String(v); };
          if (p === "removeProperty") return (k: string) => { const prev = t[k] ?? ""; delete t[k]; return prev; };
          if (p === "getPropertyValue") return (k: string) => t[k] ?? "";
          return t[String(p)] ?? "";
        },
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
      setAttributeNS(_ns: string | null, k: string, v: string) { attrs[k] = String(v); },
      getAttribute(k: string) { return attrs[k] ?? null; },
      getAttributeNS(_ns: string | null, k: string) { return attrs[k] ?? null; },
      removeAttribute(k: string) { delete attrs[k]; },
      removeAttributeNS(_ns: string | null, k: string) { delete attrs[k]; },
      hasAttribute(k: string) { return k in attrs; },
      append(...nodes: any[]) { for (const n of nodes) children.push(link(n)); },
      appendChild(n: any) { children.push(link(n)); return n; },
      insertBefore(n: any, ref: any) {
        link(n);
        const idx = ref ? children.indexOf(ref) : -1;
        if (idx >= 0) children.splice(idx, 0, n);
        else children.push(n);
        return n;
      },
      removeChild(n: any) {
        const idx = children.indexOf(n);
        if (idx >= 0) children.splice(idx, 1);
        if (n && typeof n === "object") n.parentNode = null;
        return n;
      },
      replaceChildren(...nodes: any[]) { children.length = 0; for (const n of nodes) children.push(link(n)); },
      remove() { el.parentNode?.removeChild?.(el); },
      matches: () => false,
      querySelector: () => null,
      querySelectorAll: () => [],
      getBoundingClientRect: () => ({ x: 0, y: 0, width: 1920, height: 1080, top: 0, left: 0, right: 1920, bottom: 1080 }),
      getBBox: () => ({ x: 0, y: 0, width: 100, height: 24 }),
      getTotalLength: () => 100,
      getComputedTextLength: () => 100,
      getAnimations: () => [],
      getContext: (mode: string) => (mode === "2d" ? makeCtx2d(el) : null),
    };
    return el;
  };
  doc.documentElement = makeEl("html", "http://www.w3.org/1999/xhtml");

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

  const ImageMock = class {
    src = ""; crossOrigin = ""; width = 1920; height = 1080; naturalWidth = 1920; naturalHeight = 1080; complete = true;
    decode() { return Promise.resolve(); }
  };
  const Path2DMock = class {
    addPath() {} moveTo() {} lineTo() {} bezierCurveTo() {} quadraticCurveTo() {} arc() {} arcTo() {} ellipse() {} rect() {} roundRect() {} closePath() {}
  };
  const DOMParserMock = class {
    parseFromString(str: string, mime?: string) {
      const isSvg = typeof mime === "string" && mime.includes("svg");
      const rootNode = makeEl(isSvg ? "svg" : "div", isSvg ? "http://www.w3.org/2000/svg" : "http://www.w3.org/1999/xhtml");
      rootNode.innerHTML = String(str ?? "");
      const placeholder = makeEl(isSvg ? "g" : "div", rootNode.namespaceURI);
      rootNode.appendChild(placeholder);
      return { documentElement: rootNode, body: rootNode, firstChild: rootNode, childNodes: [rootNode], children: [rootNode] };
    }
  };
  const mod = { exports: {} as any };
  const sandbox = vm.createContext({
    module: mod, exports: mod.exports, console: { log() {}, warn() {}, error() {} },
    document: doc, window: { devicePixelRatio: 1, DOMParser: DOMParserMock }, Image: ImageMock, Path2D: Path2DMock, DOMParser: DOMParserMock,
    SVGElement: Object, HTMLElement: Object, HTMLCanvasElement: Object,
    Math, Number, String, Boolean, Array, Object, Map, Set, JSON, RegExp, Error, TypeError, RangeError,
    Uint8ClampedArray, Uint8Array, Float32Array, Float64Array, Int32Array, Promise,
  });
  vm.runInContext(cjs, sandbox, { timeout: 200 });
  const render = mod.exports?.render;
  if (typeof render !== "function") throw new Error("Program did not export a callable render(ctx) function");

  const libs = { motion, rough, d3 };
  const smokeState: Record<string, unknown> = {};
  const smokeDisposers: Array<() => void> = [];
  const smokeRng = (seed = 1337) => {
    let s = (seed >>> 0) || 0x9e3779b9;
    return () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  const smokeMeasureText = (text: string, opts?: { size?: number; letterSpacing?: number }) => {
    const size = Math.max(1, Number(opts?.size ?? 64));
    const ls = Number(opts?.letterSpacing ?? 0);
    const s = String(text ?? "");
    return {
      width: Math.max(0, s.length * size * 0.58 + Math.max(0, s.length - 1) * ls),
      height: size,
      ascent: size * 0.78,
      descent: size * 0.22,
    };
  };
  for (const frame of [0, 45, 89]) {
    const el = makeEl(program.kind === "canvas2d" ? "canvas" : program.kind === "svg" ? "svg" : "div");
    const ctx2d = program.kind === "canvas2d" ? makeCtx2d(el) : undefined;
    const localTime = frame / 30;
    const ctx = {
      width: 1920, height: 1080, fps: 30, durationFrames: 90,
      sceneStartFrame: 0, sceneEndFrame: 90,
      frame, progress: frame / 89,
      localFrame: frame, localDurationFrames: 90, localProgress: frame / 89,
      time: localTime, localTime, localDuration: 3,
      state: smokeState,
      onDispose(fn: () => void) { if (typeof fn === "function") smokeDisposers.push(fn); },
      theme: {
        background: "#0B0B0D", accent: "#FF3B30", surface: "#16161A",
        text: "#F5F5F7", muted: "#9A9AA4", primaryFont: "Inter", aspect: "16:9",
      },
      safeArea: { top: 65, right: 115, bottom: 86, left: 115 },
      audio: {
        bpm: 120,
        beats: [0, 0.5, 1.0, 1.5, 2.0, 2.5],
        onsets: [0, 0.5, 1.0, 1.5, 2.0, 2.5],
        words: [],
        rms: () => 0.4,
        speechActive: () => false,
      },
      measureText: smokeMeasureText,
      rand: (seed?: number) => smokeRng(seed ?? 1337),
      noise2D: (x: number, y: number) => Math.sin(x * 1.7 + y * 2.3) * 0.5,
      root: ctx2d ?? el,
      canvas: program.kind === "canvas2d" ? el : undefined,
      ctx2d,
      el,
      assets: new Proxy({}, { get: () => "data:image/png;base64," }),
      assetMeta: new Proxy({}, { get: () => ({ url: "data:image/png;base64,", width: 1280, height: 720, image: new ImageMock() }) }),
      videos: new Proxy({}, { get: () => ({ url: "data:image/png;base64,", width: 1280, height: 720, source: new ImageMock(), currentTime: localTime }) }),
      libs,
    };
    try {
      const res = render(ctx);
      let out: unknown = res;
      if (res && typeof res.then === "function") {
        out = await Promise.race([
          res,
          new Promise((_, reject) => setTimeout(() => reject(new Error("Program smoke test timed out (>200ms)")), 200)),
        ]);
      }
      if (
        frame === 45 &&
        (program.kind === "svg" || program.kind === "html") &&
        el.children.length === 0 &&
        !String(el.innerHTML ?? "").trim() &&
        !String(el.textContent ?? "").trim() &&
        !(typeof out === "string" && out.trim().length > 0)
      ) {
        throw new Error(
          `Rendered empty ${program.kind} output at midpoint: mutate ctx.root (e.g. d3.select(ctx.root) or ctx.root.innerHTML = ...) or return an ${program.kind.toUpperCase()} markup string.`,
        );
      }
    } catch (err: unknown) {
      const msg = err && typeof err === "object" && "message" in err ? String((err as { message: unknown }).message) : String(err);
      throw new Error(`Program runtime error at localFrame=${frame}: ${msg}`);
    }
  }
}
