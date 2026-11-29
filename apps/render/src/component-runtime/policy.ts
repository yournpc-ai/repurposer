import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { VideoSpec } from "@repurposer/video-spec";
import path from "node:path";

import ts from "typescript";

import { componentValidateRequestSchema, type ComponentSourceBundle, type ProjectFile, type RemotionProject } from "./contract";

export class ComponentPolicyError extends Error {}

const BANNED_IDENTIFIERS = new Set([
  "require", "module", "exports", "eval", "Function", "fetch", "XMLHttpRequest",
  "WebSocket", "EventSource", "process", "global", "globalThis", "window", "document",
  "navigator", "localStorage", "sessionStorage", "Deno", "Bun", "Date", "performance",
  "setTimeout", "setInterval", "setImmediate", "queueMicrotask", "delayRender",
  "continueRender",
]);
const BANNED_MEDIA_TAGS = new Set([
  "img", "image", "video", "audio", "iframe", "script", "link",
]);
const ALLOWED_REMOTION_IMPORTS = new Set([
  "AbsoluteFill", "Composition", "Sequence", "Series", "useCurrentFrame",
  "useVideoConfig", "interpolate", "spring", "Easing", "random", "Img",
  "staticFile", "registerRoot",
]);
const ALLOWED_EXTERNAL_MODULES = new Set([
  "@repurposer/motion-kit",
  "@hugeicons/react",
  "@hugeicons/core-free-icons",
  "d3-scale",
  "d3-shape",
  "d3-interpolate",
  "@remotion/paths",
  "@remotion/shapes",
  "@remotion/noise",
]);
const WALL_CLOCK_ANIMATION_CLASS = /\banimate-(?:spin|pulse|bounce|ping)\b/;

function parseSource(file: ProjectFile): ts.SourceFile {
  const source = ts.createSourceFile(file.path, file.content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const transpiled = ts.transpileModule(file.content, {
    fileName: file.path,
    reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const syntax = (transpiled.diagnostics ?? []).find((item) => item.category === ts.DiagnosticCategory.Error);
  if (syntax) {
    const position = syntax.start === undefined ? null : source.getLineAndCharacterOfPosition(syntax.start);
    const location = position ? `:${position.line + 1}:${position.character + 1}` : "";
    const excerpt = position ? source.text.split(/\r?\n/)[position.line]?.trim() : "";
    throw new ComponentPolicyError(
      `${file.path}${location}: TSX syntax error: ${ts.flattenDiagnosticMessageText(syntax.messageText, " ")}` +
      (excerpt ? `\nSource: ${excerpt.slice(0, 240)}` : ""),
    );
  }
  return source;
}

function resolveProjectImport(from: string, specifier: string, paths: ReadonlySet<string>): void {
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) {
    throw new ComponentPolicyError(`undeclared dependency ${specifier} is not available`);
  }
  if (!/^[A-Za-z0-9_./-]+$/.test(specifier)) throw new ComponentPolicyError("invalid project import path");
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier));
  const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`];
  if (base.startsWith("../") || !candidates.some((candidate) => paths.has(candidate))) {
    throw new ComponentPolicyError(`relative import ${specifier} does not resolve to a declared source file`);
  }
}

function assertImports(source: ts.SourceFile, paths: ReadonlySet<string> | null): void {
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) {
      if (paths === null) throw new ComponentPolicyError("imports and re-exports are not available");
      if (!ts.isStringLiteral(statement.moduleSpecifier)) {
        throw new ComponentPolicyError("import module specifiers must be fixed strings");
      }
      const specifier = statement.moduleSpecifier.text;
      if (specifier === "react") continue;
      if (ALLOWED_EXTERNAL_MODULES.has(specifier)) {
        if (specifier === "@hugeicons/core-free-icons") {
          const clause = statement.importClause;
          if (!clause || clause.name || !clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) {
            throw new ComponentPolicyError(
              "@hugeicons/core-free-icons requires named icon imports; namespace imports are disabled to keep sandbox builds fast",
            );
          }
        }
        continue;
      }
      if (specifier === "remotion") {
        const clause = statement.importClause;
        if (!clause || clause.name || clause.isTypeOnly && !clause.namedBindings) {
          throw new ComponentPolicyError("remotion imports must name their audited APIs");
        }
        if (clause.namedBindings && !ts.isNamedImports(clause.namedBindings)) {
          throw new ComponentPolicyError("namespace Remotion imports are not available");
        }
        if (clause.namedBindings) {
          for (const element of clause.namedBindings.elements) {
            const imported = element.propertyName?.text ?? element.name.text;
            if (!ALLOWED_REMOTION_IMPORTS.has(imported)) {
              throw new ComponentPolicyError(`remotion.${imported} is not an allowed API`);
            }
            if (imported === "staticFile" && element.name.text !== "staticFile") {
              throw new ComponentPolicyError("staticFile must be imported without an alias so its resource guard cannot be bypassed");
            }
          }
        }
        continue;
      }
      resolveProjectImport(source.fileName, specifier, paths);
      continue;
    }
    if (ts.isImportEqualsDeclaration(statement) ||
        (ts.isExportDeclaration(statement) && statement.moduleSpecifier)) {
      throw new ComponentPolicyError("require-style imports and re-exports are not available");
    }
  }
}

function assertStaticFileCall(
  node: ts.CallExpression,
  resourcePaths: ReadonlySet<string> | null,
): void {
  if (resourcePaths === null) {
    throw new ComponentPolicyError("staticFile is not available without declared resources");
  }
  const argument = node.arguments.length === 1 ? node.arguments[0] : undefined;
  if (!argument || ts.isSpreadElement(argument)) {
    throw new ComponentPolicyError("staticFile requires exactly one resource path");
  }
  // Dynamic props, variables and computed paths are ordinary authoring code.
  // The execution copy wraps every call with the exact per-Clip whitelist below.
  // Reject a known-bad literal early; every other value is checked at runtime.
  if (ts.isStringLiteralLike(argument) && !resourcePaths.has(argument.text)) {
    throw new ComponentPolicyError(`staticFile path is not a declared fixed resource: ${argument.text}`);
  }
}

/** Rewrite module specifiers only in the disposable execution copy. */
export function scopedImports(file: ProjectFile, shim: string): string {
  if (file.path.endsWith(".json")) return file.content;
  const source = ts.createSourceFile(file.path, file.content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let content = file.content;
  for (const node of [...source.statements].reverse()) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === "remotion") {
      const specifier = node.moduleSpecifier;
      content = content.slice(0, specifier.getStart(source)) + JSON.stringify(shim) + content.slice(specifier.end);
    }
  }
  return content;
}

const LOCAL_SVG_FRAGMENT_URL = /url\(\s*#[A-Za-z_][A-Za-z0-9_.:-]*\s*\)/gi;

function containsExternalResourceText(text: string): boolean {
  // A bare local fragment never leaves the document and is required for inline
  // SVG filters, masks and paint servers. Every other URL/data form stays shut.
  const withoutLocalFragments = text.replace(LOCAL_SVG_FRAGMENT_URL, "");
  return /url\s*\(|@import\b|\bdata:|https?:\/\//i.test(withoutLocalFragments);
}

function assertNodes(source: ts.SourceFile, resourcePaths: ReadonlySet<string> | null): void {
  const visit = (node: ts.Node): void => {
    if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) {
      throw new ComponentPolicyError("import.meta is not available");
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      throw new ComponentPolicyError("dynamic import is not available");
    }
    if (ts.isIdentifier(node) && BANNED_IDENTIFIERS.has(node.text)) {
      throw new ComponentPolicyError(`${node.text} is not available`);
    }
    if (ts.isIdentifier(node) && node.text === "staticFile") {
      const importedName = ts.isImportSpecifier(node.parent);
      const directCall = ts.isCallExpression(node.parent) && node.parent.expression === node;
      if (!importedName && !directCall) {
        throw new ComponentPolicyError("staticFile must be called directly so its resource guard cannot be bypassed");
      }
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "staticFile") {
      assertStaticFileCall(node, resourcePaths);
    }
    if (ts.isPropertyAccessExpression(node) &&
        ts.isIdentifier(node.expression) && node.expression.text === "Math" && node.name.text === "random") {
      throw new ComponentPolicyError("Math.random is not deterministic; use the supplied random(seed)");
    }
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      if (ts.isIdentifier(node.tagName) && BANNED_MEDIA_TAGS.has(node.tagName.text)) {
        throw new ComponentPolicyError(`<${node.tagName.text}> is not an allowed visual element`);
      }
      for (const attribute of node.attributes.properties) {
        if (!ts.isJsxAttribute(attribute) || !ts.isIdentifier(attribute.name)) continue;
        const name = attribute.name.text.toLowerCase();
        if (!["src", "srcset", "href", "poster", "xlink:href"].includes(name)) continue;
        const initializer = attribute.initializer;
        const fixedImg = ts.isIdentifier(node.tagName) && node.tagName.text === "Img" && name === "src" &&
          initializer && ts.isJsxExpression(initializer) && initializer.expression &&
          ts.isCallExpression(initializer.expression) && ts.isIdentifier(initializer.expression.expression) &&
          initializer.expression.expression.text === "staticFile";
        if (!fixedImg) throw new ComponentPolicyError(`JSX attribute ${attribute.name.text} may not load a resource`);
      }
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (containsExternalResourceText(node.text)) {
        throw new ComponentPolicyError("external URLs, CSS and data resources are not available");
      }
      if (WALL_CLOCK_ANIMATION_CLASS.test(node.text)) {
        throw new ComponentPolicyError("wall-clock CSS animation classes (animate-spin/pulse/bounce/ping) are not frame-deterministic; drive motion with useCurrentFrame() or @repurposer/motion-kit");
      }
    }
    if (ts.isTemplateExpression(node)) {
      const synthetic = node.head.text + node.templateSpans.map((span) => `__EXPR__${span.literal.text}`).join("");
      if (containsExternalResourceText(synthetic)) {
        throw new ComponentPolicyError("external URLs, CSS and data resources are not available");
      }
      if (WALL_CLOCK_ANIMATION_CLASS.test(synthetic)) {
        throw new ComponentPolicyError("wall-clock CSS animation classes (animate-spin/pulse/bounce/ping) are not frame-deterministic; drive motion with useCurrentFrame() or @repurposer/motion-kit");
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

/** Validate historical single-component source with its implicit imports. */
export function assertComponentSource(code: string): void {
  const file = { path: "generated.tsx", content: code, digest: "" };
  const source = parseSource(file);
  assertImports(source, null);
  assertNodes(source, null);
  const hasDefaultExport = source.statements.some((statement) =>
    ts.isExportAssignment(statement) && !statement.isExportEquals ||
    (ts.canHaveModifiers(statement) && ts.getModifiers(statement)?.some(
      (modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword,
    )),
  );
  if (!hasDefaultExport) throw new ComponentPolicyError("remotion-project needs a default export");
}

function assertProps(project: RemotionProject): void {
  const required = new Set(project.props_schema.required ?? []);
  for (const key of required) {
    if (!(key in project.props)) throw new ComponentPolicyError(`required prop ${key} is absent`);
  }
  for (const [key, value] of Object.entries(project.props)) {
    const expected = project.props_schema.properties[key]?.type;
    const actual = value === null ? "null" : Array.isArray(value) ? "array" :
      typeof value === "number" && Number.isInteger(value) ? "integer" : typeof value;
    if (actual !== expected && !(expected === "number" && actual === "integer")) {
      throw new ComponentPolicyError(`prop ${key} does not match props_schema`);
    }
  }
}

export function assertRemotionProject(
  project: RemotionProject,
  resources: readonly { path: string }[],
): void {
  assertProps(project);
  const paths = new Set(project.files.map(({ path: filePath }) => filePath));
  const resourcePaths = new Set(resources.map(({ path: resourcePath }) => resourcePath));
  const modules = new Map<string, ts.SourceFile>();
  for (const file of project.files) {
    const actual = createHash("sha256").update(file.content, "utf8").digest("hex");
    if (actual !== file.digest) throw new ComponentPolicyError(`${file.path}: source digest mismatch`);
    if (file.path.endsWith(".json")) {
      try {
        JSON.parse(file.content, (_key, value: unknown) => {
          if (typeof value === "string" && containsExternalResourceText(value)) {
            throw new ComponentPolicyError("external URLs, CSS and data resources are not available");
          }
          return value;
        });
      } catch (error) {
        if (error instanceof ComponentPolicyError) throw error;
        throw new ComponentPolicyError(`${file.path}: project data file must contain valid JSON`);
      }
      continue;
    }
    const source = parseSource(file);
    modules.set(file.path, source);
    assertImports(source, paths);
    assertNodes(source, resourcePaths);
  }
  for (const [from, mod] of modules) for (const stmt of mod.statements) {
    if (!ts.isImportDeclaration(stmt) || !stmt.importClause?.name || stmt.importClause.isTypeOnly ||
        !ts.isStringLiteral(stmt.moduleSpecifier) || !stmt.moduleSpecifier.text.startsWith(".")) continue;
    const base = path.posix.join(path.posix.dirname(from), stmt.moduleSpecifier.text);
    const imported = [base, base + ".ts", base + ".tsx", base + "/index.ts", base + "/index.tsx"].find(p => paths.has(p));
    if (!imported || imported.endsWith(".json")) continue;
    const hasDefault = modules.get(imported)!.statements.some(s => ts.isExportAssignment(s) && !s.isExportEquals ||
      ts.canHaveModifiers(s) && ts.getModifiers(s)?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword) ||
      ts.isExportDeclaration(s) && s.exportClause && ts.isNamedExports(s.exportClause) &&
      s.exportClause.elements.some(e => e.name.text === "default"));
    if (!hasDefault) throw new ComponentPolicyError(imported + ": missing default export");
  }
  const entry = modules.get(project.entry)!;
  const registrars = new Set(entry.statements.flatMap(stmt => {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier) || stmt.moduleSpecifier.text !== "remotion") return [];
    const names = stmt.importClause?.namedBindings;
    return names && ts.isNamedImports(names) ? names.elements.filter(e =>
      (e.propertyName ?? e.name).text === "registerRoot").map(e => e.name.text) : [];
  }));
  let registersRoot = false;
  const inspectEntry = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && registrars.has(node.expression.text) && node.arguments.length === 1) {
      registersRoot = true;
    }
    ts.forEachChild(node, inspectEntry);
  };
  inspectEntry(entry);
  if (!registersRoot) throw new ComponentPolicyError("project entry must call registerRoot");
}

function canonical(value: unknown, props?: object, spelling?: string): string {
  if (spelling !== undefined && value === props) return spelling;
  if (Array.isArray(value)) return "[" + value.map(v => canonical(v, props, spelling)).join(",") + "]";
  if (!value || typeof value !== "object") return JSON.stringify(value);
  const entries = Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return "{" + entries.map(([k, v]) => JSON.stringify(k) + ":" + canonical(v, props, spelling)).join(",") + "}";
}

export function programDigest(source: ComponentSourceBundle): string {
  const { project, producer, code, parameters, dependencies, output, props_json } = source;
  const props = project?.props ?? parameters;
  if (props_json !== undefined && !isDeepStrictEqual(JSON.parse(props_json), props)) {
    throw new ComponentPolicyError("serialized props differ from program props");
  }
  const identity = project ? { producer, project, output } : { producer, code, parameters, dependencies, output };
  return createHash("sha256").update(canonical(identity, props, props_json)).digest("hex");
}

export function validateComponent(input: unknown, editing = false): ComponentSourceBundle {
  const source = componentValidateRequestSchema.parse(input);
  if (source.resources && !editing) throw new ComponentPolicyError("rendering requires pinned project resources");
  if (source.project) assertRemotionProject(source.project, source.resources ?? source.project.resources);
  else assertComponentSource(source.code!);
  if (!source.resources && source.program_digest !== programDigest(source)) throw new ComponentPolicyError("program digest mismatch");
  return source;
}

export function sourcesForSpec(spec: VideoSpec, input: Record<string, unknown> = {}) {
  const sources: Record<string, ComponentSourceBundle> = {};
  for (const { clips } of spec.tracks) for (const { object } of clips) {
    if (object.kind !== "custom_component") continue;
    const key = object.program_digest;
    if (!input?.[key]) throw new ComponentPolicyError(`missing component source ${key}`);
    const source = sources[key] ??= validateComponent(input[key]);
    const resources = source.project?.resources ?? [];
    if (source.program_digest !== key || source.output.background !== object.background ||
        !isDeepStrictEqual(object.props, source.project?.props ?? { parameters: source.parameters }) ||
        resources.length !== object.resources.length || resources.some((r, i) => {
          const pinned = object.resources[i];
          return r.path !== pinned.path || r.snapshot_digest !== pinned.digest || r.content_type !== pinned.content_type;
        })) throw new ComponentPolicyError(`clip declaration differs from component ${key}`);
  }
  return sources;
}
