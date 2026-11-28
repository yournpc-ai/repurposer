import { Client } from "undici";
import { CONTAINER } from "./isolation";
import { MAX_QUEUED_BAKES } from "./platform";
import type { ComponentBakeRequest } from "./contract";

export class ComponentBakeError extends Error {
  constructor(message: string, readonly sourceRepairable = true, readonly unavailable = false) {
    super(message);
  }
}

// The control socket is the only route into a container with network_mode:none.
async function sidecarRequest(request?: ComponentBakeRequest) {
  const url = new URL(process.env.COMPONENT_SIDECAR_URL ?? "");
  const unix = url.protocol === "unix:";
  if (unix ? url.host || url.pathname === "/" : !["http:", "https:"].includes(url.protocol)) {
    throw new Error("invalid component sidecar address");
  }
  const timeout = request ? (MAX_QUEUED_BAKES + 1) * 240_000 + 10_000 : 2000;
  const client = new Client(unix ? "http://localhost" : url.origin, {
    socketPath: unix ? url.pathname : undefined, headersTimeout: timeout,
    maxResponseSize: request ? 40 * 1024 * 1024 : 4096,
  });
  try {
    const { statusCode, body } = await client.request({
      path: request ? "/component-bake" : "/health", method: request ? "POST" : "GET",
      headers: { "content-type": "application/json" }, body: request && JSON.stringify(request),
      signal: AbortSignal.timeout(timeout),
    });
    const data = await body.json() as Record<string, unknown>;
    if (statusCode !== 200) throw new ComponentBakeError(String(data.error ?? "sidecar unavailable").slice(-4000),
      statusCode === 422 && data.source_repairable === true, statusCode === 503);
    return data;
  } finally { await client.destroy(); }
}

export async function sidecarVerified() {
  try {
    const health = (await sidecarRequest()).component_bake as Record<string, unknown> | undefined;
    return health?.enabled === true && health.isolation === CONTAINER;
  } catch { return false; }
}

export async function forwardBake(request: ComponentBakeRequest) {
  try { return await sidecarRequest(request); } catch (error) {
    if (error instanceof ComponentBakeError) throw error;
    throw new ComponentBakeError("component sidecar transport failed", false);
  }
}
