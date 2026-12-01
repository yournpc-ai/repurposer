import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { Client } from "undici";
import { CONTAINER } from "./isolation";
import { MAX_QUEUED_BAKES } from "./platform";
import type { VideoSpec } from "@repurposer/video-spec";
import type { ComponentSourceBundle } from "./contract";

export interface IsolatedRequest {
  spec: VideoSpec;
  frameRange?: [number, number];
  component_sources: Record<string, ComponentSourceBundle>;
}

export class ComponentRenderError extends Error {
  constructor(message: string, readonly sourceRepairable = true) {
    super(message);
  }
}

async function sidecarRequest(request?: IsolatedRequest & { job: string }, destination?: string) {
  const url = new URL(process.env.COMPONENT_SIDECAR_URL ?? "");
  if (url.protocol !== "unix:" || url.host || url.pathname === "/") throw new Error("invalid component socket");
  const timeout = request ? (MAX_QUEUED_BAKES + 1) * 240_000 + 10_000 : 2000;
  const client = new Client("http://localhost", {
    socketPath: url.pathname, headersTimeout: timeout, maxResponseSize: request ? 512 * 1024 * 1024 : 4096,
  });
  try {
    const { statusCode, body } = await client.request({
      path: request ? "/render-isolated" : "/health", method: request ? "POST" : "GET",
      headers: { "content-type": "application/json" }, body: request && JSON.stringify(request),
      signal: AbortSignal.timeout(timeout),
    });
    if (statusCode === 200 && destination) {
      await pipeline(body, createWriteStream(destination));
      return;
    }
    const data = await body.json() as Record<string, unknown>;
    if (statusCode !== 200) throw new ComponentRenderError(String(data.error ?? "sidecar unavailable").slice(-4000),
      statusCode === 422 && data.source_repairable === true);
    return data;
  } finally { await client.destroy(); }
}

export async function sidecarVerified() {
  try {
    const health = (await sidecarRequest())?.component_bake as Record<string, unknown> | undefined;
    return health?.enabled === true && health.isolation === CONTAINER;
  } catch { return false; }
}

export async function forwardRender(request: IsolatedRequest & { job: string }, destination: string) {
  try { await sidecarRequest(request, destination); } catch (error) {
    if (error instanceof ComponentRenderError) throw error;
    throw new ComponentRenderError("component sidecar transport failed", false);
  }
}
