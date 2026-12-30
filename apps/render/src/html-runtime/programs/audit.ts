import { parse, type AnyNode } from "acorn";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { buildSync, transformSync } from "esbuild";
import { z } from "zod";
import * as motion from "./motion";
import { openPooledPage } from "../chrome-pool";
import { compileTailwindForPrograms } from "../tailwind";
import { detectHeavy3D, programUsesHeavy3D } from "./heavy3d";
export { programUsesHeavy3D };

export const programSubmission = z.object({
  source: z.string().min(1).max(524288),
  template_vars: z
    .record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,47}$/), z.string().max(1000))
    .refine((v) => Object.keys(v).length <= 32, { message: "template_vars supports at most 32 keys" })
    .optional(),
}).strict();

const imports = new Set([
  "motion", "roughjs", "three", "three/tsl", "three/webgpu",
  "d3", "d3-array", "d3-axis", "d3-chord", "d3-color", "d3-contour", "d3-delaunay",
  "d3-ease", "d3-force", "d3-format", "d3-geo", "d3-hierarchy", "d3-interpolate",
  "d3-path", "d3-polygon", "d3-quadtree", "d3-scale", "d3-scale-chromatic",
  "d3-selection", "d3-shape", "d3-time", "d3-time-format",
]);
const THREE_SUBPATH_IMPORT = /^three\/(?:addons|examples\/jsm)\/[a-zA-Z0-9/_-]+\.js$/;
const forbidden = new Set(["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "sendBeacon", "importScripts",
  "eval", "Function", "require", "setTimeout", "setInterval", "requestAnimationFrame", "Date", "performance",
  "getRandomValues"]);
const external = /(?:https?:\/\/|wss?:\/\/|(?:^|[\s"'`(])\/\/[a-z0-9][a-z0-9.-]*\.[a-z]{2,})/i;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

function astReferencesCtx(node: AnyNode): boolean {
  if (node.type === "Identifier" && node.name === "ctx") return true;
  for (const [key, value] of Object.entries(node)) {
    if (key === "property" && node.type === "MemberExpression" && !(node as { computed?: boolean }).computed) {
      continue;
    }
    for (const child of Array.isArray(value) ? value : [value]) {
      if (child && typeof child.type === "string" && astReferencesCtx(child)) return true;
    }
  }
  return false;
}

export function auditProgram(input: unknown) {
  const { source, template_vars } = programSubmission.parse(input);
  let ast: ReturnType<typeof parse>;
  let needsBodyWrap = false;
  try {
    ast = parse(source, { ecmaVersion: "latest", sourceType: "module" });
  } catch (err) {
    // Models occasionally emit a bare render(ctx) body containing an early `return;`,
    // which is a SyntaxError at module top-level until wrapped inside `export function render(ctx)`.
    const msg = err instanceof Error ? err.message : "";
    if (/return.*outside of function|await.*only valid|Unexpected token/i.test(msg)) {
      const wrapped = `export async function render(ctx) {\n${source}\n}\n`;
      const wrappedAst = parse(wrapped, { ecmaVersion: "latest", sourceType: "module" });
      if (!astReferencesCtx(wrappedAst)) throw err;
      ast = wrappedAst;
      needsBodyWrap = true;
    } else {
      throw err;
    }
  }
  const hasExportedRender = ast.body.some(s => s.type === "ExportNamedDeclaration" && s.declaration?.type === "FunctionDeclaration"
    && s.declaration.id?.name === "render" && !s.declaration.generator);
  const hasTopLevelRender = !hasExportedRender && ast.body.some(s => s.type === "FunctionDeclaration"
    && s.id?.name === "render" && !s.generator);
  if (!hasExportedRender && !hasTopLevelRender) {
    const hasModuleDecl = ast.body.some(s =>
      s.type === "ImportDeclaration"
      || s.type === "ExportNamedDeclaration"
      || s.type === "ExportDefaultDeclaration"
      || s.type === "ExportAllDeclaration",
    );
    if (!hasModuleDecl && astReferencesCtx(ast)) {
      ast = parse(`export function render(ctx) {\n${source}\n}\n`, { ecmaVersion: "latest", sourceType: "module" });
      needsBodyWrap = true;
    } else {
      throw new Error("Export a render(ctx) function");
    }
  }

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
        const src = String(node.source.value);
        if (!imports.has(src) && !THREE_SUBPATH_IMPORT.test(src))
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
  return {
    source,
    sha256: hash(source),
    needsExportShim: hasTopLevelRender,
    needsBodyWrap,
    heavy3d: detectHeavy3D(ast),
    templateVars: template_vars ?? {},
  };
}

// Scene descriptors and mount validation may resolve the same module many times.
const compiled = new Map<string, {source:string; sha256:string; asset_path:string}>();
export function compileProgram(program: ReturnType<typeof auditProgram>) {
  const cached = compiled.get(program.sha256);
  if (cached) return cached;
  const compileSource = program.needsBodyWrap
    ? `export async function render(ctx) {\n${program.source}\n}\n`
    : program.needsExportShim
      ? `${program.source}\nexport { render };\n`
      : program.source;
  const source = buildSync({
    stdin: {contents:compileSource, resolveDir:fileURLToPath(new URL("../../../", import.meta.url)), sourcefile:"scene.mjs"},
    write:false, platform:"browser", target:"chrome120", bundle:true, format:"esm", minify:true,
    legalComments:"inline", logLevel:"silent",
  }).outputFiles[0].text;
  const sha256 = hash(source);
  const result = {source, sha256, asset_path:"assets/programs/" + sha256 + ".mjs"};
  if (compiled.size >= 32) compiled.delete(compiled.keys().next().value!);
  compiled.set(program.sha256, result);
  return result;
}

const auditLibsBundles = new Map<boolean, string>();
function getAuditLibsBundle(heavy3d: boolean): string {
  let cached = auditLibsBundles.get(heavy3d);
  if (!cached) {
    const resolveDir = fileURLToPath(new URL(".", import.meta.url));
    const contents = heavy3d
      ? `
          import * as motion from "./motion";
          import rough from "roughjs";
          import * as d3 from "./d3.js";
          import * as THREE from "three";
          import * as THREE_WEBGPU from "three/webgpu";
          import * as TSL_CORE from "three/tsl";
          import { bloom } from "three/examples/jsm/tsl/display/BloomNode.js";
          import { dof } from "three/examples/jsm/tsl/display/DepthOfFieldNode.js";
          import { chromaticAberration } from "three/examples/jsm/tsl/display/ChromaticAberrationNode.js";
          import { film } from "three/examples/jsm/tsl/display/FilmNode.js";
          import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
          import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
          import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
          import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
          import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
          import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
          import { BokehPass } from "three/examples/jsm/postprocessing/BokehPass.js";
          import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
          import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
          import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
          import { buildStudioEnv, normalizeModelGroup } from "./three-helpers";
          const TSL = { ...TSL_CORE, bloom, dof, chromaticAberration, film };
          window.__ROOKIE_AUDIT_LIBS__ = {
            motion, rough, d3, THREE, THREE_WEBGPU, TSL, RoomEnvironment,
            RoundedBoxGeometry, GLTFLoader, EffectComposer, RenderPass,
            UnrealBloomPass, BokehPass, OutputPass, ShaderPass, mergeGeometries,
          };
          window.__ROOKIE_AUDIT_THREE_HELPERS__ = { buildStudioEnv, normalizeModelGroup };
        `
      : `
          import * as motion from "./motion";
          import rough from "roughjs";
          import * as d3 from "./d3.js";
          window.__ROOKIE_AUDIT_LIBS__ = { motion, rough, d3 };
        `;
    cached = buildSync({
      stdin: {
        contents,
        resolveDir,
        sourcefile: heavy3d ? "audit-libs-heavy.mjs" : "audit-libs-base.mjs",
      },
      write: false,
      platform: "browser",
      target: "chrome120",
      bundle: true,
      format: "iife",
      minify: true,
      logLevel: "silent",
    }).outputFiles[0].text;
    auditLibsBundles.set(heavy3d, cached);
  }
  return cached;
}

const AUDIT_PLACEHOLDER_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
const AUDIT_BLANK_HTML =
  "data:text/html;charset=utf-8," +
  encodeURIComponent("<!doctype html><html><head><meta charset='utf-8'></head><body style='margin:0;overflow:hidden;background:#000'></body></html>");

/**
 * Real-Chrome 3-frame (start / midpoint / end) smoke audit running inside an
 * isolated incognito BrowserContext on the persistent warm Chrome pool.
 * Zero fake-DOM mocks: querySelector, layout, SVG, Canvas2D, and WebGL execute
 * against the exact Chromium engine used for preview and export.
 */
export async function smokeTestProgram(program: ReturnType<typeof auditProgram>) {
  const compiled = compileProgram(program);
  const programIife = transformSync(compiled.source, {
    format: "iife",
    globalName: "__ROOKIE_AUDIT_MOD__",
    minify: false,
  }).code;
  const libsScript = getAuditLibsBundle(program.heavy3d);
  const twCss = await compileTailwindForPrograms([program.source]);
  const blankHtml = twCss
    ? "data:text/html;charset=utf-8," +
      encodeURIComponent(
        `<!doctype html><html><head><meta charset='utf-8'><style>*{box-sizing:border-box}body{margin:0;overflow:hidden;background:#000}\n${twCss}</style></head><body></body></html>`,
      )
    : AUDIT_BLANK_HTML;
  const page = await openPooledPage(blankHtml, 1920, 1080, "", {
    waitReadyExpr: null,
    enforceOfflineOrigin: true,
  });
  try {
    const evalExpr = `(async () => {
      ${libsScript}
      ${programIife}
      const mod = typeof __ROOKIE_AUDIT_MOD__ !== "undefined" ? __ROOKIE_AUDIT_MOD__ : null;
      const render = mod && typeof mod.render === "function" ? mod.render : null;
      if (!render) throw new Error("Program did not export a callable render(ctx) function");

      const placeholderUrl = ${JSON.stringify(AUDIT_PLACEHOLDER_PNG)};
      const placeholderImg = new Image();
      placeholderImg.src = placeholderUrl;
      await placeholderImg.decode().catch(() => undefined);

      const smokeState = {};
      const disposers = [];
      const smokeRng = (seed = 1337) => {
        let s = (seed >>> 0) || 0x9e3779b9;
        return () => {
          s = (s + 0x6d2b79f5) >>> 0;
          let t = Math.imul(s ^ (s >>> 15), 1 | s);
          t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
      };
      const measureCanvas = document.createElement("canvas");
      const mCtx = measureCanvas.getContext("2d");
      const measureText = (text, opts = {}) => {
        const size = Math.max(1, Number(opts.size ?? 64));
        const family = opts.font || opts.family || "sans-serif";
        const weight = opts.weight || 400;
        const ls = Number(opts.letterSpacing ?? 0);
        const s = String(text ?? "");
        if (mCtx) {
          mCtx.font = weight + " " + size + "px " + family;
          const m = mCtx.measureText(s);
          return {
            width: Math.max(0, m.width + Math.max(0, s.length - 1) * ls),
            height: size,
            ascent: m.actualBoundingBoxAscent || size * 0.78,
            descent: m.actualBoundingBoxDescent || size * 0.22,
          };
        }
        return { width: Math.max(0, s.length * size * 0.58), height: size, ascent: size * 0.78, descent: size * 0.22 };
      };

      const heavy3d = ${JSON.stringify(program.heavy3d)};
      const onDispose = (fn) => { if (typeof fn === "function" && !disposers.includes(fn)) disposers.push(fn); };
      const createStudioEnv = heavy3d ? (renderer, preset = "neutral_studio") => {
        const libs = window.__ROOKIE_AUDIT_LIBS__;
        const threeMod = (renderer && renderer.isWebGPURenderer) ? libs.THREE_WEBGPU : libs.THREE;
        const envTex = window.__ROOKIE_AUDIT_THREE_HELPERS__.buildStudioEnv(threeMod, libs.RoomEnvironment, renderer, preset);
        onDispose(() => envTex.dispose());
        return envTex;
      } : undefined;
      const getWebGPURenderer = heavy3d ? async (canvasOrOpts, maybeOpts) => {
        const libs = window.__ROOKIE_AUDIT_LIBS__;
        const key = "__rookie_webgpu_renderer__";
        const explicitCanvas = canvasOrOpts instanceof HTMLCanvasElement ? canvasOrOpts : undefined;
        const opts = explicitCanvas ? maybeOpts : (canvasOrOpts && typeof canvasOrOpts === "object" ? canvasOrOpts : maybeOpts);
        let entry = smokeState[key];
        let targetCanvas = explicitCanvas || (entry && entry.canvas);
        if (!targetCanvas) {
          targetCanvas = document.createElement("canvas");
          targetCanvas.width = 1920;
          targetCanvas.height = 1080;
          targetCanvas.style.cssText = "display:block;width:100%;height:100%;";
        }
        if (entry && explicitCanvas && entry.canvas !== explicitCanvas) {
          if (explicitCanvas.width > 0) entry.canvas.width = explicitCanvas.width;
          if (explicitCanvas.height > 0) entry.canvas.height = explicitCanvas.height;
          if (explicitCanvas.style.cssText) entry.canvas.style.cssText = explicitCanvas.style.cssText;
          if (explicitCanvas.className) entry.canvas.className = explicitCanvas.className;
          if (explicitCanvas.parentNode) explicitCanvas.replaceWith(entry.canvas);
          targetCanvas = entry.canvas;
        } else if (!entry) {
          const renderer = new libs.THREE_WEBGPU.WebGPURenderer({
            canvas: targetCanvas,
            alpha: true,
            antialias: true,
            forceWebGL: true,
            ...(opts && typeof opts === "object" ? opts : {}),
          });
          renderer.toneMapping = libs.THREE_WEBGPU.ACESFilmicToneMapping;
          renderer.toneMappingExposure = (opts && typeof opts.toneMappingExposure === "number") ? opts.toneMappingExposure : 1.0;
          if (renderer.shadowMap) renderer.shadowMap.enabled = true;
          await renderer.init();
          const origRenderAsync = typeof renderer.renderAsync === "function" ? renderer.renderAsync.bind(renderer) : null;
          if (origRenderAsync) {
            renderer.renderAsync = (...rArgs) => {
              smokeState.__rookie_3d_rendered_frame__ = smokeState.__rookie_current_frame__;
              return origRenderAsync(...rArgs);
            };
          }
          const origRender = typeof renderer.render === "function" ? renderer.render.bind(renderer) : null;
          if (origRender) {
            renderer.render = (...rArgs) => {
              smokeState.__rookie_3d_rendered_frame__ = smokeState.__rookie_current_frame__;
              return origRender(...rArgs);
            };
          }
          entry = { canvas: targetCanvas, renderer };
          smokeState[key] = entry;
          onDispose(() => {
            if (smokeState[key] && smokeState[key].renderer === renderer) delete smokeState[key];
            if (typeof renderer.dispose === "function") renderer.dispose();
          });
        }
        const w = Math.max(1, targetCanvas.width || 1920);
        const h = Math.max(1, targetCanvas.height || 1080);
        entry.renderer.setPixelRatio(1);
        entry.renderer.setSize(w, h, false);
        return entry.renderer;
      } : undefined;
      const getThreeRenderer = heavy3d ? (canvasOrOpts, maybeOpts) => {
        const libs = window.__ROOKIE_AUDIT_LIBS__;
        const key = "__rookie_three_renderer__";
        const explicitCanvas = canvasOrOpts instanceof HTMLCanvasElement ? canvasOrOpts : undefined;
        const opts = explicitCanvas ? maybeOpts : (canvasOrOpts && typeof canvasOrOpts === "object" ? canvasOrOpts : maybeOpts);
        let entry = smokeState[key];
        let targetCanvas = explicitCanvas || (entry && entry.canvas);
        if (!targetCanvas) {
          targetCanvas = document.createElement("canvas");
          targetCanvas.width = 1920;
          targetCanvas.height = 1080;
          targetCanvas.style.cssText = "display:block;width:100%;height:100%;";
        }
        if (entry && explicitCanvas && entry.canvas !== explicitCanvas) {
          if (explicitCanvas.width > 0) entry.canvas.width = explicitCanvas.width;
          if (explicitCanvas.height > 0) entry.canvas.height = explicitCanvas.height;
          if (explicitCanvas.style.cssText) entry.canvas.style.cssText = explicitCanvas.style.cssText;
          if (explicitCanvas.className) entry.canvas.className = explicitCanvas.className;
          if (explicitCanvas.parentNode) explicitCanvas.replaceWith(entry.canvas);
          targetCanvas = entry.canvas;
        } else if (!entry) {
          const renderer = new libs.THREE.WebGLRenderer({
            canvas: targetCanvas,
            alpha: true,
            antialias: true,
            preserveDrawingBuffer: true,
            ...(opts && typeof opts === "object" ? opts : {}),
          });
          renderer.toneMapping = libs.THREE.ACESFilmicToneMapping;
          renderer.toneMappingExposure = (opts && typeof opts.toneMappingExposure === "number") ? opts.toneMappingExposure : 1.0;
          renderer.shadowMap.enabled = true;
          renderer.shadowMap.type = libs.THREE.PCFSoftShadowMap;
          const origGlRender = typeof renderer.render === "function" ? renderer.render.bind(renderer) : null;
          if (origGlRender) {
            renderer.render = (...rArgs) => {
              smokeState.__rookie_3d_rendered_frame__ = smokeState.__rookie_current_frame__;
              return origGlRender(...rArgs);
            };
          }
          entry = { canvas: targetCanvas, renderer };
          smokeState[key] = entry;
          onDispose(() => {
            if (smokeState[key] && smokeState[key].renderer === renderer) delete smokeState[key];
            renderer.dispose();
          });
        }
        const w = Math.max(1, targetCanvas.width || 1920);
        const h = Math.max(1, targetCanvas.height || 1080);
        entry.renderer.setPixelRatio(1);
        entry.renderer.setSize(w, h, false);
        return entry.renderer;
      } : undefined;

      const host = document.createElement("div");
      host.style.cssText = "position:fixed;left:0;top:0;width:1920px;height:1080px;overflow:hidden;";
      document.body.appendChild(host);

      const assetsProxy = new Proxy({}, { get: () => placeholderUrl });
      const assetMetaProxy = new Proxy({}, {
        get: () => ({ url: placeholderUrl, width: 1280, height: 720, image: placeholderImg }),
      });
      const modelsProxy = heavy3d ? new Proxy({}, {
        get: (_t, prop) => {
          if (typeof prop === "symbol") return undefined;
          const libs = window.__ROOKIE_AUDIT_LIBS__;
          const makePlaceholder = () => {
            const g = new libs.THREE.Group();
            const m = new libs.THREE.Mesh(
              new libs.RoundedBoxGeometry(0.8, 0.8, 0.8, 4, 0.08),
              new libs.THREE.MeshStandardMaterial({ color: 0xc8b89a, roughness: 0.35, metalness: 0.25 }),
            );
            m.position.y = 0.4;
            g.add(m);
            return g;
          };
          const scene = makePlaceholder();
          return {
            url: "placeholder.glb",
            scene,
            size: { x: 0.8, y: 0.8, z: 0.8 },
            clone: (targetSize = 1.0) => window.__ROOKIE_AUDIT_THREE_HELPERS__.normalizeModelGroup(libs.THREE, scene, targetSize),
          };
        },
      }) : {};
      const videosProxy = new Proxy({}, {
        get: () => ({ url: placeholderUrl, width: 1280, height: 720, source: placeholderImg, currentTime: 0 }),
      });

      const rawTemplateVars = ${JSON.stringify(program.templateVars ?? {})};
      const varsProxy = new Proxy(rawTemplateVars, {
        get(target, prop) {
          if (typeof prop !== "string") return undefined;
          if (Object.prototype.hasOwnProperty.call(target, prop)) return target[prop];
          if (prop in Object.prototype) return target[prop];
          return prop;
        },
      });
      const frames = heavy3d ? [0, 45] : [0, 45, 89];
      for (const frame of frames) {
        smokeState.__rookie_current_frame__ = frame;
        const el = document.createElement("div");
        el.style.cssText = "position:relative;width:1920px;height:1080px;overflow:hidden;";
        host.replaceChildren(el);
        const localTime = frame / 30;
        const ctx = {
          width: 1920, height: 1080, fps: 30, durationFrames: 90,
          sceneStartFrame: 0, sceneEndFrame: 90,
          frame, progress: frame / 89,
          localFrame: frame, localDurationFrames: 90, localProgress: frame / 89,
          time: localTime, localTime, localDuration: 3,
          state: smokeState,
          onDispose,
          ...(createStudioEnv ? { createStudioEnv } : {}),
          ...(getThreeRenderer ? { getThreeRenderer } : {}),
          ...(getWebGPURenderer ? { getWebGPURenderer } : {}),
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
          subtitles: {
            active: null,
            cues: [],
            style: null,
            renderMode: null,
          },
          measureText,
          spring: (delaySec = 0, opts) => {
            const dt = localTime - (Number.isFinite(delaySec) ? delaySec : 0);
            if (dt <= 0) return 0;
            const spec = opts && typeof opts === "object" ? opts : { stiffness: 260, damping: 24, mass: 1 };
            const gen = window.__ROOKIE_AUDIT_LIBS__.motion.spring({ keyframes: [0, 1], ...spec });
            const res = gen.next(dt * 1000);
            return Number.isFinite(res.value) ? res.value : 1;
          },
          mixColor: (from, to, p) => {
            const m = window.__ROOKIE_AUDIT_LIBS__.motion;
            return m.mixColor(from, to)(m.clamp(0, 1, Number.isFinite(p) ? p : 0));
          },
          keyframes: (times, values, opts) => {
            const m = window.__ROOKIE_AUDIT_LIBS__.motion;
            const ease = typeof opts?.ease === "string" ? (m[opts.ease] || m.easeOut) : opts?.ease;
            return m.transform([...times], [...values], { ...(ease ? { ease } : {}), ...(opts?.clamp !== undefined ? { clamp: opts.clamp } : {}) })(localTime);
          },
          rand: (seed) => smokeRng(seed ?? 1337),
          noise2D: (x, y) => Math.sin(x * 1.7 + y * 2.3) * 0.5,
          root: el,
          el,
          assets: assetsProxy,
          assetMeta: assetMetaProxy,
          models: modelsProxy,
          videos: videosProxy,
          vars: varsProxy,
          libs: window.__ROOKIE_AUDIT_LIBS__,
        };
        try {
          const timeoutMs = heavy3d ? 4500 : 1500;
          const out = await Promise.race([
            Promise.resolve(render(ctx)),
            new Promise((_, reject) => setTimeout(() => reject(new Error("Program smoke test timed out (>" + timeoutMs + "ms)")), timeoutMs)),
          ]);
          if (typeof out === "string" && out.trim()) {
            el.innerHTML = out.trim();
          }
          if (
            frame === 45 &&
            el.children.length === 0 &&
            !String(el.innerHTML || "").trim() &&
            !String(el.textContent || "").trim()
          ) {
            throw new Error(
              "Rendered empty output at midpoint: ctx.root is a fresh empty <div> on every frame — build DOM/HTML unconditionally on each render(ctx) call (do not guard DOM creation behind ctx.state).",
            );
          }
          if (frame === 45) {
            const has3dRenderer = Boolean(
              smokeState.__rookie_webgpu_renderer__ || smokeState.__rookie_three_renderer__,
            );
            if (has3dRenderer && smokeState.__rookie_3d_rendered_frame__ !== 45) {
              throw new Error(
                "3D renderer was created but never drew on midpoint frame: call await renderer.renderAsync(scene, camera) (WebGPU) or renderer.render(scene, camera) (WebGL) on every render(ctx) call.",
              );
            }
            const canvases = Array.from(el.querySelectorAll("canvas")).filter(
              (c) => c.width > 0 && c.height > 0 && c.style.display !== "none" && c.style.visibility !== "hidden",
            );
            if (canvases.length > 0) {
              const probe = document.createElement("canvas");
              probe.width = 32;
              probe.height = 18;
              const pCtx = probe.getContext("2d");
              let hasVisibleCanvas = false;
              for (const c of canvases) {
                if (!pCtx) {
                  hasVisibleCanvas = true;
                  break;
                }
                pCtx.clearRect(0, 0, 32, 18);
                try {
                  pCtx.drawImage(c, 0, 0, 32, 18);
                } catch {
                  if (smokeState.__rookie_3d_rendered_frame__ === 45) {
                    hasVisibleCanvas = true;
                    break;
                  }
                  continue;
                }
                const data = pCtx.getImageData(0, 0, 32, 18).data;
                for (let i = 0; i < data.length; i += 4) {
                  if (data[i + 3] > 0 && (data[i] > 0 || data[i + 1] > 0 || data[i + 2] > 0)) {
                    hasVisibleCanvas = true;
                    break;
                  }
                }
                if (hasVisibleCanvas) break;
              }
              if (!hasVisibleCanvas) {
                throw new Error(
                  "Rendered blank or pitch-black <canvas> output at midpoint: ensure your Canvas2D/WebGL/WebGPU program draws visible non-black pixels (for WebGPU call await renderer.renderAsync(scene, camera); for Three.js add ctx.createStudioEnv(renderer) or lights).",
                );
              }
            }
          }
        } catch (err) {
          const msg = err && err.message ? String(err.message) : String(err);
          throw new Error("Program runtime error at localFrame=" + frame + ": " + msg);
        }
      }
      for (const fn of disposers) { try { fn(); } catch {} }
      return "ok";
    })()`;
    await page.evaluate(evalExpr);
  } finally {
    await page.close();
  }
}
