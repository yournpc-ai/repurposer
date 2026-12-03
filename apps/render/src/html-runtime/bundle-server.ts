import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { RequestListener } from "node:http";
import { auditProgram } from "./programs/audit";
import { programs } from "./programs/registry";
import { buildRuntimeCsp, runtimeManifestSchema, type RuntimeManifest } from "@rookie/html-runtime-contract";

export async function fileSha256(file: string) {
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest("hex");
}

const contentTypes: Record<string, string> = {
  ".json": "application/json",
  ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif",
  ".svg": "image/svg+xml", ".avif": "image/avif", ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime",
  ".mp3": "audio/mpeg", ".aac": "audio/aac", ".wav": "audio/wav", ".m4a": "audio/mp4", ".ogg": "audio/ogg",
};

export function passiveAssetType(file: string) {
  return contentTypes[path.extname(file).toLowerCase()] ?? "application/octet-stream";
}

function byteRange(value: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1] && !match[2])) return;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (Number.isSafeInteger(start) && Number.isSafeInteger(end) && start <= end && start < size) return { start, end };
}

/** Mount once, before Chrome navigation or publishing a preview URL. The mount owns an immutable bundle directory. */
export async function bundleHandler(dir: string, value: RuntimeManifest, allowedMediaOrigins: readonly string[] = []): Promise<RequestListener> {
  const manifest = runtimeManifestSchema.parse(value), root = await realpath(dir);
  const csp = buildRuntimeCsp(manifest.mode, allowedMediaOrigins);
  const scripts = new Set<string>();
  for (const { program } of manifest.scenes) {
    if (!program) continue;
    if (program.asset_path === "assets/programs/" + program.sha256 + ".mjs") {
      const file = path.join(root,program.asset_path);
      if (await realpath(file) !== file || (await stat(file)).size > 65536)
        throw new Error("Invalid authored scene program file");
      const audited = auditProgram({kind:program.kind,source:await readFile(file,"utf8")});
      if (audited.sha256 !== program.sha256) throw new Error("Authored scene program digest mismatch");
      continue; // Only the compiler's lowered drawing executes. Serve author bytes as passive data.
    }
    if (!programs.some(p => p.kind === program.kind && p.asset_path === program.asset_path && p.sha256 === program.sha256))
      throw new Error("Unregistered scene program: " + program.asset_path);
    scripts.add(program.asset_path);
  }
  const files = new Map<string, { file: string; size: number; type: string }>();
  async function register(asset: RuntimeManifest["assets"][number]) {
    if (asset.path !== manifest.entry && !asset.path.startsWith("assets/")) throw new Error("Asset outside assets/: " + asset.path);
    const file = path.join(root, asset.path);
    if (await realpath(file) !== file) throw new Error("Linked bundle path: " + asset.path);
    const st = await stat(file);
    if (!st.isFile() || await fileSha256(file) !== asset.sha256) throw new Error("Invalid bundle bytes: " + asset.path);
    const type = asset.path === manifest.entry ? "text/html; charset=utf-8" :
      scripts.has(asset.path) ? "text/javascript" : passiveAssetType(file);
    files.set("/" + asset.path, { file, size: st.size, type });
  }
  // Bound open files and hash streams independently of the length of the composition.
  for (let i = 0; i < manifest.assets.length; i += 8) await Promise.all(manifest.assets.slice(i, i + 8).map(register));
  const manifestBytes = Buffer.from(JSON.stringify(manifest));
  return (req, res) => {
    res.setHeader("Content-Security-Policy", req.url === "/" + manifest.entry ? csp : csp + "; sandbox");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Access-Control-Allow-Origin", "*");
    if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405, { Allow: "GET, HEAD" }).end(); return; }
    if (req.url === "/manifest.json") {
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": manifestBytes.length }).end(req.method === "HEAD" ? undefined : manifestBytes);
      return;
    }
    const asset = files.get(req.url ?? "");
    if (!asset) { res.writeHead(404).end(); return; }
    const range = req.headers.range && byteRange(req.headers.range, asset.size);
    if (req.headers.range && !range) { res.writeHead(416, { "Content-Range": "bytes */" + asset.size }).end(); return; }
    if (range) res.setHeader("Content-Range", `bytes ${range.start}-${range.end}/${asset.size}`);
    res.writeHead(range ? 206 : 200, { "Content-Type": asset.type, "Accept-Ranges": "bytes",
      "Content-Length": range ? range.end - range.start + 1 : asset.size, "Cache-Control": "no-store" });
    if (req.method === "HEAD") { res.end(); return; }
    const stream = createReadStream(asset.file, range || undefined);
    res.once("close", () => stream.destroy());
    stream.on("error", error => res.destroy(error)).pipe(res);
  };
}
