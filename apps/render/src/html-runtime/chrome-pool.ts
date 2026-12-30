/**
 * Persistent warm multi-process Headless Chrome pool for apps/render.
 *
 * Maintains up to `computeChromePoolSize()` independent Chrome daemon processes
 * (each with its own GPU/compositor process and isolated user-data-dir) so
 * parallel render shards and concurrent exports do not starve a single shared
 * compositor. Slot 0 warms at service boot; additional slots scale up lazily
 * only when concurrency demands them.
 *
 * Every page runs inside its own isolated incognito BrowserContext
 * (Target.createBrowserContext -> Target.createTarget -> disposeBrowserContext)
 * so concurrent requests never share cookies, cache, storage, or WebGL state.
 * If any daemon crashes, its slot transparently respawns a fresh instance.
 */
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { computeChromePoolSize } from "../hardware";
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

interface BrowserSlot {
  browser: PooledBrowser | null;
  launching: Promise<PooledBrowser> | null;
  activeLeases: number;
}

let keepWarmForever = false;
let idleTimer: NodeJS.Timeout | undefined;
const slots: BrowserSlot[] = [];

function targetPoolSize(): number {
  return computeChromePoolSize();
}

function totalActiveLeases(): number {
  return slots.reduce((sum, s) => sum + s.activeLeases, 0);
}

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
  await fs.writeFile(path.join(profileDir, ".owner-pid"), String(process.pid)).catch(() => undefined);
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

async function ensureSlotBrowser(slot: BrowserSlot): Promise<PooledBrowser> {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = undefined;
  }
  if (slot.browser && slot.browser.alive() && slot.browser.wsHealthy()) {
    return slot.browser;
  }
  if (slot.browser) {
    const stale = slot.browser;
    slot.browser = null;
    void stale.close().catch(() => undefined);
  }
  if (!slot.launching) {
    slot.launching = startPooledBrowser()
      .then(b => { slot.browser = b; return b; })
      .finally(() => { slot.launching = null; });
  }
  return slot.launching;
}

function selectSlot(): BrowserSlot {
  const maxSlots = targetPoolSize();
  // Prefer an existing idle slot before spawning additional Chrome processes.
  const idle = slots.find(s => s.activeLeases === 0);
  if (idle) return idle;
  if (slots.length < maxSlots) {
    const fresh: BrowserSlot = { browser: null, launching: null, activeLeases: 0 };
    slots.push(fresh);
    return fresh;
  }
  let best = slots[0];
  for (const slot of slots) {
    if (slot.activeLeases < best.activeLeases) best = slot;
  }
  return best;
}

function scheduleIdleCloseIfTestMode() {
  if (keepWarmForever || totalActiveLeases() > 0 || idleTimer) return;
  idleTimer = setTimeout(() => {
    idleTimer = undefined;
    if (!keepWarmForever && totalActiveLeases() === 0) {
      void shutdownChromePool();
    }
  }, 1500);
  idleTimer.unref();
}

/**
 * Warm up the primary Chrome daemon at service startup. Additional pool slots
 * up to `poolSize` launch on demand under parallel load.
 */
export async function warmChromePool(options: { keepWarm?: boolean } = {}): Promise<{ endpoints: string[]; poolSize: number }> {
  if (options.keepWarm !== undefined) keepWarmForever = options.keepWarm;
  const poolSize = targetPoolSize();
  if (slots.length === 0) {
    slots.push({ browser: null, launching: null, activeLeases: 0 });
  }
  const primary = await ensureSlotBrowser(slots[0]);
  const endpoints = slots
    .map(s => s.browser?.endpoint)
    .filter((ep): ep is string => Boolean(ep));
  return { endpoints: endpoints.length ? endpoints : [primary.endpoint], poolSize };
}

/**
 * Open an isolated incognito BrowserContext + CDP page on the least-loaded
 * Chrome process in the pool. Calling page.close() destroys both the tab and
 * its BrowserContext cleanly.
 */
export async function openPooledPage(
  url: string,
  width: number,
  height: number,
  preload: string,
  options: Omit<CreatePageOptions, "allocateTarget"> = {},
) {
  const slot = selectSlot();
  slot.activeLeases++;
  let released = false;
  const finishLease = () => {
    if (released) return;
    released = true;
    slot.activeLeases = Math.max(0, slot.activeLeases - 1);
    scheduleIdleCloseIfTestMode();
  };
  try {
    const browser = await ensureSlotBrowser(slot);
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
  const activeSlots = slots.splice(0);
  await Promise.all(
    activeSlots.map(async (slot) => {
      const current = slot.browser ?? (slot.launching ? await slot.launching.catch(() => null) : null);
      slot.browser = null;
      slot.launching = null;
      if (current) {
        await current.close().catch(() => undefined);
      }
    }),
  );
}
