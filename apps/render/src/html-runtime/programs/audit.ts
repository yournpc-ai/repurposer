import { parse, type AnyNode } from "acorn";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { buildSync, transformSync } from "esbuild";
import { z } from "zod";
import * as motion from "./motion";
import { openPooledPage } from "../chrome-pool";
import { compileTailwindForPrograms } from "../tailwind";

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
  const hasExportedRender = ast.body.some(s => s.type === "ExportNamedDeclaration" && s.declaration?.type === "FunctionDeclaration"
    && s.declaration.id?.name === "render" && !s.declaration.generator);
  const hasTopLevelRender = !hasExportedRender && ast.body.some(s => s.type === "FunctionDeclaration"
    && s.id?.name === "render" && !s.generator);
  if (!hasExportedRender && !hasTopLevelRender)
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
  return {kind, source, sha256:hash(source), needsExportShim: hasTopLevelRender};
}

// Scene descriptors and mount validation may resolve the same module many times.
const compiled = new Map<string, {source:string; sha256:string; asset_path:string}>();
export function compileProgram(program: ReturnType<typeof auditProgram>) {
  const cached = compiled.get(program.sha256);
  if (cached) return cached;
  const compileSource = program.needsExportShim ? `${program.source}\nexport { render };\n` : program.source;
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

let auditLibsBundle: string | undefined;
function getAuditLibsBundle(): string {
  if (!auditLibsBundle) {
    const resolveDir = fileURLToPath(new URL(".", import.meta.url));
    auditLibsBundle = buildSync({
      stdin: {
        contents: `
          import * as motion from "./motion";
          import rough from "roughjs";
          import * as d3 from "./d3.js";
          window.__ROOKIE_AUDIT_LIBS__ = { motion, rough, d3 };
        `,
        resolveDir,
        sourcefile: "audit-libs.mjs",
      },
      write: false,
      platform: "browser",
      target: "chrome120",
      bundle: true,
      format: "iife",
      minify: true,
      logLevel: "silent",
    }).outputFiles[0].text;
  }
  return auditLibsBundle;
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
  const libsScript = getAuditLibsBundle();
  const twCss = program.kind === "html" ? await compileTailwindForPrograms([program.source]) : "";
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
        const family = opts.family || "sans-serif";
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

      const kind = ${JSON.stringify(program.kind)};
      const host = document.createElement("div");
      host.style.cssText = "position:fixed;left:0;top:0;width:1920px;height:1080px;overflow:hidden;";
      document.body.appendChild(host);

      const assetsProxy = new Proxy({}, { get: () => placeholderUrl });
      const assetMetaProxy = new Proxy({}, {
        get: () => ({ url: placeholderUrl, width: 1280, height: 720, image: placeholderImg }),
      });
      const videosProxy = new Proxy({}, {
        get: () => ({ url: placeholderUrl, width: 1280, height: 720, source: placeholderImg, currentTime: 0 }),
      });

      const frames = kind === "webgl" ? [0, 45] : [0, 45, 89];
      for (const frame of frames) {
        let el;
        if (kind === "canvas2d" || kind === "webgl") {
          el = document.createElement("canvas");
          el.width = 1920;
          el.height = 1080;
        } else if (kind === "svg") {
          el = document.createElementNS("http://www.w3.org/2000/svg", "svg");
          el.setAttribute("viewBox", "0 0 1920 1080");
          el.setAttribute("width", "1920");
          el.setAttribute("height", "1080");
        } else {
          el = document.createElement("div");
          el.style.cssText = "position:relative;width:1920px;height:1080px;overflow:hidden;";
        }
        host.replaceChildren(el);
        const ctx2d = kind === "canvas2d" ? el.getContext("2d") : undefined;
        const localTime = frame / 30;
        const ctx = {
          width: 1920, height: 1080, fps: 30, durationFrames: 90,
          sceneStartFrame: 0, sceneEndFrame: 90,
          frame, progress: frame / 89,
          localFrame: frame, localDurationFrames: 90, localProgress: frame / 89,
          time: localTime, localTime, localDuration: 3,
          state: smokeState,
          onDispose(fn) { if (typeof fn === "function") disposers.push(fn); },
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
          root: ctx2d ?? el,
          canvas: kind === "canvas2d" || kind === "webgl" ? el : undefined,
          ctx2d,
          el,
          assets: assetsProxy,
          assetMeta: assetMetaProxy,
          videos: videosProxy,
          libs: window.__ROOKIE_AUDIT_LIBS__,
        };
        try {
          const out = await Promise.race([
            Promise.resolve(render(ctx)),
            new Promise((_, reject) => setTimeout(() => reject(new Error("Program smoke test timed out (>1500ms)")), 1500)),
          ]);
          if (typeof out === "string" && (kind === "html" || kind === "svg") && out.trim()) {
            el.innerHTML = out.trim();
          }
          if (
            frame === 45 &&
            (kind === "svg" || kind === "html") &&
            el.children.length === 0 &&
            !String(el.innerHTML || "").trim() &&
            !String(el.textContent || "").trim()
          ) {
            throw new Error(
              "Rendered empty " + kind + " output at midpoint: ctx.root is a fresh empty element on every frame — build DOM/HTML unconditionally on each render(ctx) call (do not guard DOM creation behind ctx.state).",
            );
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
