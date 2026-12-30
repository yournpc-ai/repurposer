import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import https from "node:https";
import { pipeline } from "node:stream/promises";
import { HttpProxyAgent } from "http-proxy-agent";
import { HttpsProxyAgent } from "https-proxy-agent";

import { Agent, ProxyAgent } from "undici";
import { envByteBudget } from "./cache-gc";

/**
 * Source staging: a video-spec's remote `source.url` is downloaded once into a
 * local cache. Proxy-aware downloads are deduplicated per URL.
 *
 * 素材源缓存 (2026-10-07): this dir is SHARED with the api side
 * (providers/storage.download_to_cache) — the render payload's optional
 * `source_key` envelope field names the object key, and both sides hash it
 * with the same sha1 law, so a source the processing chain already pulled
 * (ASR / source preparation) is a zero-network hit here. Without the key
 * sources without an object key use a URL-based cache key.
 */

export const CACHE_DIR = path.join(os.tmpdir(), "repurposer-source-cache");
const CACHE_MAX_BYTES = envByteBudget("ROOKIE_SOURCE_CACHE_MAX_BYTES", 1536 * 1024 * 1024);
/** Hard cap for one source download; stalls die much earlier via bodyTimeout. */
const HARD_TIMEOUT_MS = 15 * 60 * 1000;
const MAX_STAGE_ATTEMPTS = 3;
const TRANSIENT_STAGE_CODES = new Set([
  "ECONNRESET", "EPIPE", "ECONNREFUSED", "ETIMEDOUT", "EAI_AGAIN",
  "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT",
]);

const RENDER_PORT = Number(process.env.RENDER_PORT ?? 3001);

/** In-flight dedup: concurrent renders of clips sharing one source download it once. */
const inflight = new Map<string, Promise<string>>();

const SAFE_EXT = /^\.[a-z0-9]{1,8}$/i;
const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])$/i;

function proxyEnv(): string | undefined {
  const raw =
    process.env.HTTPS_PROXY ??
    process.env.https_proxy ??
    process.env.HTTP_PROXY ??
    process.env.http_proxy;
  if (!raw) return undefined;
  // ProxyAgent's uri must be absolute — a bare host:port gets http://.
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
}

/** Proxy-aware dispatcher shared by source staging AND result upload —
 * loopback skips the proxy; a remote host rides HTTPS_PROXY when present
 * (the direct TOS link from this network is throttled to ~300 KB/s). */
export function dispatcherFor(url: string, timeoutMs = 300_000): Agent | ProxyAgent {
  // bodyTimeout is an idle (between-chunks) timeout, not a total one — slow
  // but flowing transfers survive; the caller's AbortSignal bounds the total.
  const opts = { headersTimeout: timeoutMs, bodyTimeout: timeoutMs };
  const host = new URL(url).hostname;
  const proxy = LOOPBACK_HOST.test(host) ? undefined : proxyEnv();
  return proxy ? new ProxyAgent({ uri: proxy, ...opts }) : new Agent(opts);
}

function cachePathFor(url: string, cacheKey?: string): string {
  // One hashing law with the api side (providers/storage.source_cache_path):
  // sha1 of the object key when the envelope names one, sha1 of the URL
  // otherwise — so an api-side download and a render-side staging of the
  // same source land on the SAME path.
  const hash = createHash("sha1")
    .update(cacheKey ?? url)
    .digest("hex");
  let ext = "";
  try {
    ext = path.extname(cacheKey ?? new URL(url).pathname);
  } catch {
    // keep "" — content-type comes from the extension, so a bogus one is worse
  }
  if (!SAFE_EXT.test(ext)) ext = "";
  return path.join(CACHE_DIR, hash + ext);
}

/** Resolve only opaque names produced by this service's staging cache. */
export function stagedFile(url: string): string {
  const name = url.slice(url.lastIndexOf("/") + 1);
  if (!/^[a-f0-9]{40}(?:\.[a-z0-9]{1,8})?$/i.test(name) || url !== toLoopbackUrl(name))
    throw new Error("Expected a pinned local staging URL");
  return path.join(CACHE_DIR, name);
}

function toLoopbackUrl(filePath: string): string {
  return `http://127.0.0.1:${RENDER_PORT}/cache/${path.basename(filePath)}`;
}

function transientStageFailure(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const item = current as { name?: string; code?: unknown; cause?: unknown };
    if (item.name === "TimeoutError") return true;
    if (typeof item.code === "string" && TRANSIENT_STAGE_CODES.has(item.code)) return true;
    current = item.cause;
  }
  return false;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const DATA_URL_MIME_EXT: Record<string, string> = {
  "video/webm": ".webm",
  "video/mp4": ".mp4",
  "font/woff2": ".woff2",
  "font/woff": ".woff",
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/mpeg": ".mp3",
  "font/otf": ".otf",
  "font/ttf": ".ttf",
};

async function stageDataUrl(url: string, expectedSha256?: string): Promise<string> {
  const match = /^data:([^;,]+);base64,(.+)$/i.exec(url);
  if (!match) return url;
  const mime = match[1].toLowerCase();
  const buf = Buffer.from(match[2], "base64");
  const digest = createHash("sha256").update(buf).digest("hex");
  if (expectedSha256 && digest !== expectedSha256) {
    throw new Error("inline data source does not match its pinned sha256");
  }
  await fs.mkdir(CACHE_DIR, { recursive: true });
  const ext = DATA_URL_MIME_EXT[mime] ?? "";
  const hash = createHash("sha1").update(`data:${mime}:${digest}`).digest("hex");
  const dest = path.join(CACHE_DIR, hash + ext);
  const existing = await fs.stat(dest).catch(() => null);
  if (!existing || existing.size !== buf.length) {
    const tmp = `${dest}.part-${randomUUID()}`;
    await fs.writeFile(tmp, buf);
    await fs.rename(tmp, dest);
  }
  return toLoopbackUrl(dest);
}

export class DisallowedPreviewSource extends Error {}

/**
 * Stage a remote source URL (or inline base64 data: URL) into the local cache;
 * returns its loopback URL. Other non-http(s) inputs are returned unchanged.
 * `cacheKey` is the object-store key when the caller knows it (render payload's
 * `source_key`) — the api side's shared source cache is indexed by it, so a
 * hit costs zero network.
 */
export async function stageRemoteSource(
  url: string,
  cacheKey?: string,
  expectedSha256?: string,
  allowedOrigins?: readonly string[],
): Promise<string> {
  if (/^data:/i.test(url)) return stageDataUrl(url, expectedSha256);
  if (url.startsWith(`http://127.0.0.1:${RENDER_PORT}/cache/`)) {
    const file = stagedFile(url);
    await verifyDigest(file, expectedSha256);
    return url;
  }
  if (allowedOrigins && (!URL.canParse(url) || !allowedOrigins.includes(new URL(url).origin)))
    throw new DisallowedPreviewSource("Source origin is outside the preview media allowlist");
  if (!/^https?:\/\//i.test(url)) return url;
  const requestKey = JSON.stringify([cacheKey ?? url, expectedSha256, Boolean(allowedOrigins)]);
  const pending = inflight.get(requestKey);
  if (pending) return pending;
  const p = (async () => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await doStage(url, cacheKey, expectedSha256, Boolean(allowedOrigins));
      } catch (error) {
        // A source is downloaded once per render. A transient connect/stall
        // must not kill the whole paid production on its first attempt;
        // HTTP, digest and unknown programming errors still fail immediately.
        if (attempt >= MAX_STAGE_ATTEMPTS || !transientStageFailure(error)) throw error;
        await wait(250 * 2 ** (attempt - 1));
      }
    }
  })().finally(() => inflight.delete(requestKey));
  inflight.set(requestKey, p);
  return p;
}

export async function verifyDigest(filePath: string, expectedSha256?: string): Promise<void> {
  if (!expectedSha256) return;
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  if (hash.digest("hex") !== expectedSha256) {
    throw new Error(`staged source ${filePath} does not match its pinned sha256`);
  }
}

async function downloadMedia(url: URL, file: string, forbidRedirects: boolean): Promise<void> {
  const signal = AbortSignal.timeout(HARD_TIMEOUT_MS);
  for (let redirects = 0; ; redirects++) {
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Invalid media protocol");
    const secure = url.protocol === "https:";
    const proxy = LOOPBACK_HOST.test(url.hostname) ? undefined : proxyEnv();
    const agent = proxy ? (secure ? new HttpsProxyAgent(proxy) : new HttpProxyAgent(proxy)) : undefined;
    try {
      const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
        const request = (secure ? https : http).get(url, { agent, signal }, resolve);
        request.on("error", reject);
        request.setTimeout(300_000, () => request.destroy(Object.assign(
          new Error("Media download stalled"), { code: "ETIMEDOUT" },
        )));
      });
      const status = response.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status)) {
        response.destroy();
        if (forbidRedirects || redirects >= 10 || !response.headers.location)
          throw new Error("Media redirect rejected");
        url = new URL(response.headers.location, url);
        continue;
      }
      if (status < 200 || status >= 300) {
        response.destroy();
        throw new Error(`source staging got HTTP ${status}`);
      }
      await pipeline(response, createWriteStream(file), { signal });
      return;
    } finally {
      agent?.destroy();
    }
  }
}

async function doStage(url: string, cacheKey?: string, expectedSha256?: string, forbidRedirects = false): Promise<string> {
  await fs.mkdir(CACHE_DIR, { recursive: true });
  const dest = cachePathFor(url, cacheKey);
  const existing = await fs.stat(dest).catch(() => null);
  if (existing && existing.size > 0) {
    await verifyDigest(dest, expectedSha256);
    // LRU touch — eviction sorts by mtime.
    await fs.utimes(dest, new Date(), new Date()).catch(() => {});
    return toLoopbackUrl(dest);
  }

  const tmp = `${dest}.part-${randomUUID()}`;
  try {
    await downloadMedia(new URL(url), tmp, forbidRedirects);
    await verifyDigest(tmp, expectedSha256);
    await fs.rename(tmp, dest);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }

  evictCache().catch((err) => console.error("render cache eviction failed:", err));
  return toLoopbackUrl(dest);
}

/** Oldest-mtime-first eviction once the cache exceeds CACHE_MAX_BYTES. */
async function evictCache(): Promise<void> {
  const names = await fs.readdir(CACHE_DIR).catch(() => [] as string[]);
  const entries = (
    await Promise.all(
      names
        .filter((n) => !n.includes(".part"))
        .map(async (name) => {
          const s = await fs.stat(path.join(CACHE_DIR, name)).catch(() => null);
          return s ? { name, size: s.size, mtimeMs: s.mtimeMs } : null;
        }),
    )
  ).filter((e): e is { name: string; size: number; mtimeMs: number } => e !== null);

  let total = entries.reduce((acc, e) => acc + e.size, 0);
  entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
  for (const e of entries) {
    if (total <= CACHE_MAX_BYTES) break;
    await fs.rm(path.join(CACHE_DIR, e.name), { force: true }).catch(() => {});
    total -= e.size;
  }
}
