import { parse, type Expression, type SpreadElement } from "acorn";
import { createHash } from "node:crypto";
import { z } from "zod";

export const programSubmission = z.object({
  kind: z.enum(["html", "svg", "canvas2d", "webgl"]),
  source: z.string().min(1).max(16384),
}).strict();

function reject(reason: string): never {
  throw new Error("Scene program: " + reason);
}

// Emit only known operations and compiler-owned bindings. No author syntax is copied
// into the executable document, including comments, identifier spellings or imports.
export function auditProgram(input: unknown) {
  const { kind, source } = programSubmission.parse(input);
  const body = parse(source, { ecmaVersion: 2022, sourceType: "module" }).body;
  const imported = body[0]?.type === "ImportDeclaration" ? body.shift() : undefined;
  if (imported && (imported.type !== "ImportDeclaration" || imported.source.value !== "@rookie/motion-math" ||
      imported.specifiers.length !== 1 || imported.specifiers[0].type !== "ImportSpecifier" ||
      imported.specifiers[0].imported.type !== "Identifier" || imported.specifiers[0].imported.name !== "speedGraph" ||
      imported.specifiers[0].local.name !== "speedGraph")) reject("only the named speedGraph import is available");
  const stmt = body[0];
  if (body.length !== 1 || stmt?.type !== "ExportNamedDeclaration" || stmt.declaration?.type !== "FunctionDeclaration")
    reject("export one draw(pen, frame, width, height) function");
  const fn = stmt.declaration;
  if (fn.id?.name !== "draw" || fn.async || fn.generator || fn.params.length !== 4 ||
      fn.params.some((p,i) => p.type !== "Identifier" || p.name !== ["pen","frame","width","height"][i]))
    reject("expected draw(pen, frame, width, height)");
  const names = new Map(["frame","width","height"].map(name => [name,name]));
  let nodes = 0;
  function number(e: Expression | SpreadElement, depth = 0): string {
    if (++nodes > 2048 || depth > 32) reject("expression budget exceeded");
    if (e.type === "Literal" && typeof e.value === "number" && Number.isFinite(e.value)) return String(e.value);
    if (e.type === "Identifier" && names.has(e.name)) return names.get(e.name)!;
    if (e.type === "UnaryExpression" && e.operator === "-") return "(-" + number(e.argument,depth+1) + ")";
    if (e.type === "BinaryExpression" && e.left.type !== "PrivateIdentifier" && ["+","-","*","/","%"].includes(e.operator))
      return "(" + number(e.left,depth+1) + " " + e.operator + " " + number(e.right,depth+1) + ")";
    if (e.type === "CallExpression" && !e.optional && e.callee.type === "MemberExpression" &&
        !e.callee.computed && !e.callee.optional && e.callee.object.type === "Identifier" &&
        e.callee.object.name === "Math" && e.callee.property.type === "Identifier") {
      const name = e.callee.property.name;
      const arity = ["sin","cos","abs"].includes(name) ? 1 : ["min","max"].includes(name) ? 2 : 0;
      if (!arity || e.arguments.length !== arity) reject("unknown math operation or argument count");
      return "Math." + name + "(" + e.arguments.map(arg => number(arg,depth+1)).join(",") + ")";
    }
    if (e.type === "CallExpression" && !e.optional && imported && e.callee.type === "Identifier" &&
        e.callee.name === "speedGraph" && e.arguments.length === 5)
      return "ease(" + e.arguments.map(arg => number(arg,depth+1)).join(",") + ")";
    return reject(`expected a numeric expression at character ${e.start + 1}; use frame, width, height, numeric constants or Math.min/Math.max`);
  }
  const signatures = {rect:"nnnnc", circle:"nnnc", line:"nnnnnc", text:"nnnsc", triangle:"nnnnnnc"} as const;
  const lines: string[] = [];
  let draws = 0;
  if (fn.body.body.length > 128) reject("128 statements per frame maximum");
  for (const s of fn.body.body) {
    if (s.type === "VariableDeclaration" && s.kind === "const" && s.declarations.length === 1) {
      const v = s.declarations[0];
      if (v.id.type !== "Identifier" || !v.init || names.has(v.id.name) || ["pen","speedGraph","draw","Math"].includes(v.id.name))
        reject("declare a fresh numeric constant");
      const local = "v" + names.size;
      lines.push("const " + local + "=" + number(v.init) + ";");
      names.set(v.id.name,local);
      continue;
    }
    if (s.type !== "ExpressionStatement" || s.expression.type !== "CallExpression") reject("expected a pen operation");
    const call = s.expression, method = call.callee;
    if (call.optional || method.type !== "MemberExpression" || method.optional || method.computed ||
        method.object.type !== "Identifier" || method.object.name !== "pen" || method.property.type !== "Identifier" ||
        !Object.hasOwn(signatures,method.property.name)) reject("unknown pen operation");
    const op = method.property.name as keyof typeof signatures;
    if ((kind === "webgl") !== (op === "triangle") || (kind === "html" && op === "line"))
      reject("operation unavailable on this surface");
    const signature = signatures[op];
    if (signature.length !== call.arguments.length) reject("invalid arguments to " + op);
    const args = call.arguments.map((e,i) => {
      if (signature[i] === "n") return "coordinate(" + number(e) + ")";
      if (e.type !== "Literal" || typeof e.value !== "string" || e.value.length > 320 ||
          (signature[i] === "c" && !/^#[a-f0-9]{6}$/i.test(e.value))) reject("expected literal text or #rrggbb color");
      return JSON.stringify(e.value).replaceAll("<","\\u003c");
    });
    lines.push("pen." + op + "(" + args.join(",") + ");");
    draws++;
  }
  if (!draws) reject("empty drawing");
  const sha256 = createHash("sha256").update(source).digest("hex");
  return {kind, source, sha256, asset_path:"assets/programs/" + sha256 + ".mjs",
    code:"(pen,frame,width,height,ease,coordinate)=>{" + lines.join("\n") + "}"};
}
