import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";

// Reviewed immutable source versions. Keep earlier rows/files addressable by their pinned hash.
const color = z.string().regex(/^#[0-9a-f]{6}$/i);
const periodic = z.object({ color: color.optional(), accent: color.optional(),
  period_frames: z.number().int().positive().optional() }).strict();
const grid = z.object({ color: color.optional(), spacing_px:z.number().int().min(4).max(512).optional(),
  speed_px:z.number().finite().min(-256).max(256).optional() }).strict();
const reviewed = [
  { id:"canvas2d", file:"canvas2d.js", kind:"canvas2d", params:periodic, sha256:"b5f0999759edb3ea12861a9ad2b3b017e9f8512e84fb76eab4132e1aded83813" },
  { id:"grid", file:"grid.js", kind:"canvas2d", params:grid, sha256:"23250beef257bb53c7b44f52f13fb8e055c0f9803eb81322ea98021268d75b21" },
  { id:"svg", file:"svg.js", kind:"svg", params:periodic, sha256:"327c3a771fa50193fb39afa393d36ad33eac08858760eafca354997013d858c7" },
  { id:"webgl", file:"webgl.js", kind:"webgl", params:periodic.omit({accent:true}), sha256:"3412981bc12dde90bad7a72db70099692fc5208e17b75901b6d9b84a4a2c6c76" },
] as const;
export const programs = reviewed.map(p => {
  const source = readFileSync(new URL(p.file, import.meta.url));
  if (createHash("sha256").update(source).digest("hex") !== p.sha256) throw new Error("Reviewed program bytes changed: " + p.file);
  return { ...p, source, asset_path: "assets/programs/" + p.sha256 + ".js" };
});
