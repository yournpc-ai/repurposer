/**
 * Persistent warm Headless Chrome pool for apps/render.
 *
 * One Chrome daemon is started once at service boot (or lazily on first use in
 * standalone tests) and shared safely across all concurrent API requests
 * (/audit-program, /preview-frames, /preview, /render, /prepare-export).
 *
 * Every page runs inside its own isolated incognito BrowserContext
 * (Target.createBrowserContext -> Target.createTarget -> disposeBrowserContext)
 * so concurrent requests never share cookies, cache, storage, or WebGL state.
 * If the daemon crashes, the pool transparently respawns a fresh instance.
 */
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createPage, launchChrome, type CreatePageOptions } from "./cdp";

type Body = Record<string, any>;

type PooledBrowser = {
  endpoint: string;
  browserWsUrl: string;
  profileDir: string;
  alive: () => boolean;
  send: (method: string, params?: Body) => Promise<Body>;
  close: () => Promise<void>;
  wsHealthy: () => boolean;
};

let keepWarmForever = false;
let activeLeases = 0;
let idleTimer: NodeJS.Timeout | undefined;
let instance: PooledBrowser | null = null;
let launching: Promise<PooledBrowser> | null = null;

async function connectBrowserCdp(browserWsUrl: string) {
  const ws = new WebSocket(browserWsUrl);
  await once(ws, "open", { signal: AbortSignal.timeout(10_000) });
  let seq = 0;
  let open = true;
  const pending = new Map<number, (m: Body) => void>();
  ws.onclose = () => {
    open = false;
    for (const resolve of pending.values()) {
      resolve({ error: { message: "Browser CDP socket closed" } });
    }
    pending.clear();
  };
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(String(data));
    if (m.id) pending.get(m.id)?.(m);
  };
  function send(method: string, params: Body = {}): Promise<Body> {
    if (!open || ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("Browser CDP socket is closed"));
    }
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("Browser CDP timeout: " + method));
      }, 15_000);
      pending.set(id, m => {
        clearTimeout(timer);
        pending.delete(id);
        if (m.error) reject(new Error(method + ": " + m.error.message));
        else resolve(m.result);
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  return {
    send,
    wsHealthy: () => open && ws.readyState === WebSocket.OPEN,
    closeWs: () => { open = false; ws.close(); },
  };
}

async function startPooledBrowser(): Promise<PooledBrowser> {
  const profileDir = await fs.mkdtemp(path.join(os.tmpdir(), "rookie-chrome-pool-"));
  const chrome = await launchChrome(profileDir);
  try {
    const cdp = await connectBrowserCdp(chrome.browserWsUrl);
    const pooled: PooledBrowser = {
      endpoint: chrome.endpoint,
      browserWsUrl: chrome.browserWsUrl,
      profileDir,
      alive: chrome.alive,
      send: cdp.send,
      wsHealthy: cdp.wsHealthy,
      close: async () => {
        cdp.closeWs();
        try { await chrome.close(); }
        finally { await fs.rm(profileDir, { recursive: true, force: true }).catch(() => undefined); }
      },
    };
    return pooled;
  } catch (err) {
    await chrome.close().catch(() => undefined);
    await fs.rm(profileDir, { recursive: true, force: true }).catch(() => undefined);
    throw err;
  }
}

async function ensureBrowser(): Promise<PooledBrowser> {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = undefined;
  }
  if (instance && instance.alive() && instance.wsHealthy()) {
    return instance;
  }
  if (instance) {
    const stale = instance;
    instance = null;
    void stale.close().catch(() => undefined);
  }
  if (!launching) {
    launching = startPooledBrowser()
      .then(b => { instance = b; return b; })
      .finally(() => { launching = null; });
  }
  return launching;
}

function scheduleIdleCloseIfTestMode() {
  if (keepWarmForever || activeLeases > 0 || idleTimer) return;
  idleTimer = setTimeout(() => {
    idleTimer = undefined;
    if (!keepWarmForever && activeLeases === 0) {
      void shutdownChromePool();
    }
  }, 1500);
  idleTimer.unref();
}

/**
 * Warm up the persistent Chrome daemon once at service startup (docker up / dev).
 */
export async function warmChromePool(options: { keepWarm?: boolean } = {}): Promise<{ endpoint: string }> {
  if (options.keepWarm !== undefined) keepWarmForever = options.keepWarm;
  const b = await ensureBrowser();
  return { endpoint: b.endpoint };
}

/**
 * Open an isolated incognito BrowserContext + CDP page on the warm Chrome pool.
 * Calling page.close() destroys both the tab and its BrowserContext cleanly.
 */
export async function openPooledPage(
  url: string,
  width: number,
  height: number,
  preload: string,
  options: Omit<CreatePageOptions, "allocateTarget"> = {},
) {
  const browser = await ensureBrowser();
  activeLeases++;
  let released = false;
  const finishLease = () => {
    if (released) return;
    released = true;
    activeLeases = Math.max(0, activeLeases - 1);
    scheduleIdleCloseIfTestMode();
  };
  try {
    const page = await createPage(browser.endpoint, url, width, height, preload, {
      ...options,
      allocateTarget: async () => {
        const { browserContextId } = await browser.send("Target.createBrowserContext", {
          disposeOnDetach: true,
        });
        let targetId: string | undefined;
        try {
          const created = await browser.send("Target.createTarget", {
            url: "about:blank",
            browserContextId,
          });
          targetId = String(created.targetId);
        } catch (err) {
          await browser.send("Target.disposeBrowserContext", { browserContextId }).catch(() => undefined);
          throw err;
        }
        const hostPort = new URL(browser.endpoint).host;
        const webSocketDebuggerUrl = `ws://${hostPort}/devtools/page/${targetId}`;
        return {
          id: targetId,
          webSocketDebuggerUrl,
          release: async () => {
            try {
              if (targetId) {
                await browser.send("Target.closeTarget", { targetId }).catch(() => undefined);
              }
              await browser.send("Target.disposeBrowserContext", { browserContextId }).catch(() => undefined);
            } finally {
              finishLease();
            }
          },
        };
      },
    });
    return page;
  } catch (err) {
    finishLease();
    throw err;
  }
}

export async function shutdownChromePool(): Promise<void> {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = undefined;
  }
  const current = instance;
  instance = null;
  if (current) {
    await current.close().catch(() => undefined);
  }
}
