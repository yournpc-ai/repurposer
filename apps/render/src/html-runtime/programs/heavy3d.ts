import { parse, type AnyNode } from "acorn";

const HEAVY_3D_IDENTIFIERS = new Set([
  "THREE", "THREE_WEBGPU", "TSL", "RoomEnvironment", "WebGLRenderer", "WebGPURenderer",
  "getThreeRenderer", "getWebGPURenderer", "createStudioEnv",
  "EffectComposer", "RenderPass", "UnrealBloomPass", "BokehPass", "OutputPass", "ShaderPass",
  "RoundedBoxGeometry", "GLTFLoader", "mergeGeometries", "models",
]);
const HEAVY_3D_LITERALS = new Set(["webgl", "webgl2"]);

export function detectHeavy3D(ast: ReturnType<typeof parse>): boolean {
  let heavy = false;
  function walk(node: AnyNode) {
    if (heavy) return;
    switch (node.type) {
      case "ImportDeclaration":
        if (String(node.source.value) === "three" || String(node.source.value).startsWith("three/")) {
          heavy = true;
          return;
        }
        break;
      case "Identifier":
        if (HEAVY_3D_IDENTIFIERS.has(node.name)) {
          heavy = true;
          return;
        }
        break;
      case "MemberExpression": {
        const key = node.property.type === "Identifier" && !node.computed ? node.property.name :
          node.property.type === "Literal" ? node.property.value : undefined;
        if (typeof key === "string" && HEAVY_3D_IDENTIFIERS.has(key)) {
          heavy = true;
          return;
        }
        break;
      }
      case "Literal":
        if (typeof node.value === "string" && HEAVY_3D_LITERALS.has(node.value)) {
          heavy = true;
          return;
        }
        break;
    }
    for (const value of Object.values(node)) {
      for (const child of Array.isArray(value) ? value : [value])
        if (child && typeof child.type === "string") walk(child);
    }
  }
  walk(ast);
  return heavy;
}

export function programUsesHeavy3D(source: string): boolean {
  if (!source) return false;
  try {
    return detectHeavy3D(parse(source, { ecmaVersion: "latest", sourceType: "module" }));
  } catch {
    return false;
  }
}
