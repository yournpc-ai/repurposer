import { parse, type AnyNode } from "acorn";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { z } from "zod";

export const programSubmission = z.object({
  kind: z.enum(["html", "svg", "canvas2d", "webgl"]),
  source: z.string().min(1).max(524288),
}).strict();

const imports = new Set(["@rookie/motion-math", "roughjs", "d3", "d3-scale", "d3-shape", "d3-interpolate", "three"]);
const forbidden = new Set(["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "sendBeacon", "importScripts",
  "eval", "Function", "require", "setTimeout", "setInterval", "requestAnimationFrame", "Date", "performance",
  "getRandomValues"]);
const external = /(?:https?:|wss?:)?\/\//i;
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
