import { BrowserWindow, clipboard, session, shell } from "electron"

import {
  COMMUNITY_PARTITION,
  buildPlatformSearchUrl,
  hasPlatformLoginCookie,
  isAllowedCommunityUrl,
  parseYouTubeSearchHtml,
  type BrowserScoutItem,
  type BrowserScoutResult,
  type CommunityBrowserStatus,
  type CommunityPlatform,
  type ExtensionInstallResult,
  type OpenReplyInput,
  type OpenReplyResult,
  type PlatformAccessMode,
  type PlatformSessionStatus,
} from "./communityBrowserHelpers"
import type { ExtensionBridgeServer } from "./extensionBridge"

export * from "./communityBrowserHelpers"

const DEFAULT_CHROME_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36"

const YOUTUBE_EXTRACT_JS = `(() => {
  const out = [];
  const seen = new Set();
  const renderers = document.querySelectorAll('ytd-video-renderer');
  for (const el of renderers) {
    const link = el.querySelector('a#video-title');
    if (!link) continue;
    const href = link.getAttribute('href') || '';
    if (!href.startsWith('/watch')) continue;
    const url = 'https://www.youtube.com' + href.split('&')[0];
    if (seen.has(url)) continue;
    seen.add(url);
    const title = (link.getAttribute('title') || link.textContent || '').trim();
    const channel = (el.querySelector('ytd-channel-name a, #channel-name a')?.textContent || '').trim();
    const metas = Array.from(el.querySelectorAll('#metadata-line span')).map(s => (s.textContent || '').trim()).filter(Boolean);
    const snippet = (el.querySelector('.metadata-snippet-text, #description-text')?.textContent || '').trim();
    if (title) {
      out.push({
        platform: 'youtube',
        title: title.slice(0, 200),
        author: channel.slice(0, 100),
        url,
        snippet: snippet.slice(0, 320),
        metricsText: metas[0] || '',
        publishedText: metas[1] || '',
      });
    }
    if (out.length >= 12) break;
  }
  return out;
})()`

const X_EXTRACT_JS = `(() => {
  const loginGate = Boolean(
    location.pathname.startsWith('/i/flow/login') ||
    location.pathname.startsWith('/login') ||
    document.querySelector('[data-testid="loginButton"]')
  );
  const out = [];
  const seen = new Set();
  const articles = document.querySelectorAll('article[data-testid="tweet"]');
  for (const art of articles) {
    const timeEl = art.querySelector('time');
    const postLink = timeEl ? timeEl.closest('a') : art.querySelector('a[href*="/status/"]');
    const href = postLink ? (postLink.getAttribute('href') || '') : '';
    if (!href.includes('/status/')) continue;
    const url = href.startsWith('http') ? href : ('https://x.com' + href.split('?')[0]);
    if (seen.has(url)) continue;
    seen.add(url);
    const text = (art.querySelector('[data-testid="tweetText"]')?.textContent || '').trim();
    const userBlock = art.querySelector('[data-testid="User-Name"]');
    const author = (userBlock?.textContent || '').replace(/\\s+/g, ' ').trim();
    const publishedText = (timeEl?.getAttribute('datetime') || timeEl?.textContent || '').trim();
    const replyLabel = art.querySelector('[data-testid="reply"]')?.getAttribute('aria-label') || '';
    const likeLabel = art.querySelector('[data-testid="like"]')?.getAttribute('aria-label') || '';
    if (text) {
      out.push({
        platform: 'x',
        title: text.slice(0, 120),
        author: author.slice(0, 120),
        url,
        snippet: text.slice(0, 400),
        publishedText,
        metricsText: [replyLabel, likeLabel].filter(Boolean).join(' · ').slice(0, 120),
      });
    }
    if (out.length >= 12) break;
  }
  return { loginGate, items: out };
})()`

function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new Error("Aborted"))
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(new Error("Aborted"))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

function resolveAllowedStoreUrl(raw: string | undefined): string | null {
  if (!raw || !raw.trim()) return null
  try {
    const u = new URL(raw.trim())
    if (u.protocol !== "https:") return null
    const h = u.hostname.toLowerCase()
    if (h === "chromewebstore.google.com" || h === "chrome.google.com") return u.toString()
    return null
  } catch {
    return null
  }
}

export interface CommunityBrowserOptions {
  extensionBridge?: ExtensionBridgeServer
  extensionPath: string
  storeUrl?: string
  onChanged?: (status: CommunityBrowserStatus) => void
  openExternal?: (url: string) => Promise<void> | void
  showItemInFolder?: (path: string) => void
}

/**
 * 3-tier Browser Synergy Engine for Rookie Desktop's YouTube & X community automations:
 *
 * - Tier 1 (Primary): Rookie Chrome Companion Extension over loopback RPC (`127.0.0.1:47318`).
 *   Directly reuses the user's real Chrome session, cookies, and proxy for silent inactive-tab
 *   scouting and 1-click "open post + pre-fill reply box" (never clicks Send).
 * - Tier 2 (Zero-extension fallback): Fast public YouTube HTML (`ytInitialData`) scouting and
 *   system default browser handoff (`shell.openExternal` + clipboard copy of reply draft).
 * - Tier 3 (Optional isolated fallback): Electron's `persist:rookie-community` session for users
 *   who prefer a separate secondary account without installing the Chrome extension.
 */
export class CommunityBrowserService {
  private loginWindows = new Map<CommunityPlatform, BrowserWindow>()
  private readonly extensionBridge?: ExtensionBridgeServer
  private readonly extensionPath: string
  private readonly storeUrl: string | null
  private readonly onChanged?: (status: CommunityBrowserStatus) => void
  private readonly openExternalFn: (url: string) => Promise<void> | void
  private readonly showItemInFolderFn: (path: string) => void
  private uaConfigured = false
  private lastEmittedStatusKey = ""

  constructor(options: CommunityBrowserOptions) {
    this.extensionBridge = options.extensionBridge
    this.extensionPath = options.extensionPath
    this.storeUrl = resolveAllowedStoreUrl(options.storeUrl)
    this.onChanged = options.onChanged
    this.openExternalFn = options.openExternal ?? ((u) => shell.openExternal(u))
    this.showItemInFolderFn = options.showItemInFolder ?? ((p) => shell.showItemInFolder(p))
  }

  private getSession() {
    const ses = session.fromPartition(COMMUNITY_PARTITION)
    if (!this.uaConfigured) {
      this.uaConfigured = true
      const cleanUa = ses
        .getUserAgent()
        .replace(/\s*Electron\/[^\s]+/g, "")
        .replace(/\s*RookieDesktop\/[^\s]+/g, "")
        .replace(/\s*Rookie\/[^\s]+/g, "")
      ses.setUserAgent(cleanUa)
    }
    return ses
  }

  async getStatus(): Promise<CommunityBrowserStatus> {
    const ses = this.getSession()
    const [ytCookies, xCookies, twCookies] = await Promise.all([
      ses.cookies.get({ url: "https://www.youtube.com/" }).catch(() => []),
      ses.cookies.get({ url: "https://x.com/" }).catch(() => []),
      ses.cookies.get({ url: "https://twitter.com/" }).catch(() => []),
    ])
    const builtinYt = hasPlatformLoginCookie("youtube", ytCookies)
    const builtinX = hasPlatformLoginCookie("x", [...xCookies, ...twCookies])
    const ext = this.extensionBridge?.getSnapshot() ?? {
      connected: false,
      youtubeSignedIn: false,
      xSignedIn: false,
      platforms: {},
      lastSeenAt: null,
    }
    const now = new Date().toISOString()

    const ytMode: PlatformAccessMode =
      ext.connected && ext.youtubeSignedIn
        ? "extension"
        : builtinYt
          ? "builtin"
          : "public"
    const xMode: PlatformAccessMode =
      ext.connected && ext.xSignedIn
        ? "extension"
        : builtinX
          ? "builtin"
          : "none"

    const youtubeStatus: PlatformSessionStatus = {
      signedIn: ytMode === "extension" || ytMode === "builtin",
      mode: ytMode,
      checkedAt: now,
    }
    const xStatus: PlatformSessionStatus = {
      signedIn: xMode === "extension" || xMode === "builtin",
      mode: xMode,
      checkedAt: now,
    }

    const extraIds = ["tiktok", "instagram", "xiaohongshu", "douyin", "bilibili", "channels"] as const
    const platforms: Record<string, PlatformSessionStatus> = {
      youtube: youtubeStatus,
      x: xStatus,
    }
    for (const id of extraIds) {
      const signedIn = Boolean(ext.connected && ext.platforms?.[id])
      platforms[id] = {
        signedIn,
        mode: signedIn ? "extension" : "none",
        checkedAt: now,
      }
    }

    return {
      extensionConnected: ext.connected,
      extensionPath: this.extensionPath,
      youtube: youtubeStatus,
      x: xStatus,
      platforms,
    }
  }

  async emitStatus(): Promise<CommunityBrowserStatus> {
    const status = await this.getStatus()
    const platKey = Object.entries(status.platforms ?? {})
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}:${v.mode}`)
      .join(",")
    const key = `${status.extensionConnected}|${status.youtube.mode}|${status.x.mode}|${platKey}`
    if (key !== this.lastEmittedStatusKey) {
      this.lastEmittedStatusKey = key
      this.onChanged?.(status)
    }
    return status
  }

  async openExtensionInstall(): Promise<ExtensionInstallResult> {
    if (this.storeUrl) {
      await this.openExternalFn(this.storeUrl)
      return {
        mode: "store",
        target: this.storeUrl,
        path: this.extensionPath,
        copiedUrl: false,
      }
    }
    // Guided unpacked install: copy chrome://extensions and highlight extension folder in Finder
    // (ready for drag-and-drop into chrome://extensions; no extra webpage tab opened).
    clipboard.writeText("chrome://extensions")
    this.showItemInFolderFn(this.extensionPath)
    return {
      mode: "guided",
      target: "chrome://extensions",
      path: this.extensionPath,
      copiedUrl: true,
    }
  }

  async openLogin(platform: CommunityPlatform): Promise<CommunityBrowserStatus> {
    const existing = this.loginWindows.get(platform)
    if (existing && !existing.isDestroyed()) {
      existing.show()
      existing.focus()
      return this.getStatus()
    }

    const startUrl =
      platform === "youtube"
        ? "https://www.youtube.com/"
        : "https://x.com/i/flow/login"

    const ses = this.getSession()
    const win = new BrowserWindow({
      width: 1080,
      height: 760,
      title: platform === "youtube" ? "Sign in to YouTube · Rookie" : "Sign in to X · Rookie",
      show: true,
      webPreferences: {
        session: ses,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })
    this.loginWindows.set(platform, win)

    const pollTimer = setInterval(() => {
      void this.getStatus().then((st) => {
        const ok = platform === "youtube" ? st.youtube.signedIn : st.x.signedIn
        if (ok) {
          this.onChanged?.(st)
        }
      })
    }, 2500)

    win.on("closed", () => {
      clearInterval(pollTimer)
      this.loginWindows.delete(platform)
      void this.emitStatus()
    })

    await win.loadURL(startUrl).catch(() => undefined)
    return this.emitStatus()
  }

  async logout(platform: CommunityPlatform): Promise<CommunityBrowserStatus> {
    const ses = this.getSession()
    const origins =
      platform === "youtube"
        ? ["https://www.youtube.com", "https://youtube.com", "https://accounts.google.com"]
        : ["https://x.com", "https://twitter.com"]
    for (const origin of origins) {
      await ses.clearStorageData({ origin }).catch(() => undefined)
    }
    return this.emitStatus()
  }

  private async scoutPublicYouTube(
    query: string,
    maxResults: number,
    signal?: AbortSignal,
  ): Promise<BrowserScoutResult | null> {
    const url = buildPlatformSearchUrl("youtube", query)
    const ac = new AbortController()
    const onParentAbort = () => ac.abort()
    signal?.addEventListener("abort", onParentAbort, { once: true })
    const timer = setTimeout(() => ac.abort(), 12_000)
    timer.unref()

    try {
      const res = await fetch(url, {
        headers: {
          "User-Agent": DEFAULT_CHROME_UA,
          "Accept-Language": "en-US,en;q=0.9",
        },
        signal: ac.signal,
      })
      if (!res.ok) return null
      const html = await res.text()
      const items = parseYouTubeSearchHtml(html, maxResults)
      if (items.length === 0) return null
      return {
        platform: "youtube",
        query,
        needsLogin: false,
        items,
        via: "public_http",
      }
    } catch {
      return null
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener("abort", onParentAbort)
    }
  }

  /** Silent background browser scouting for YouTube or X (3-tier synergy with AbortSignal support). */
  async scout(
    platform: CommunityPlatform,
    query: string,
    maxResults = 8,
    signal?: AbortSignal,
  ): Promise<BrowserScoutResult> {
    if (signal?.aborted) {
      return { platform, query, needsLogin: false, items: [], error: "Aborted" }
    }

    const status = await this.getStatus()

    // Tier 1: Chrome Companion Extension (reuses user's real Chrome login + proxy)
    if (this.extensionBridge?.isConnected()) {
      const extSnap = this.extensionBridge.getSnapshot()
      if (platform === "youtube" || extSnap.xSignedIn) {
        try {
          const extRes = await this.extensionBridge.scout(platform, query, maxResults, signal)
          if (signal?.aborted) {
            return { platform, query, needsLogin: false, items: [], error: "Aborted" }
          }
          if (!extRes.needsLogin && extRes.items.length > 0) {
            return { ...extRes, via: "extension" }
          }
          if (platform === "x" && extRes.needsLogin && status.x.mode !== "builtin") {
            return { ...extRes, via: "extension" }
          }
        } catch (err) {
          if (signal?.aborted) {
            return { platform, query, needsLogin: false, items: [], error: "Aborted" }
          }
          // Fall through cleanly to Tier 2 / Tier 3
          if (platform === "x" && status.x.mode !== "builtin") {
            return {
              platform,
              query,
              needsLogin: false,
              items: [],
              via: "extension",
              error: err instanceof Error ? err.message : String(err),
            }
          }
        }
      } else if (platform === "x" && status.x.mode !== "builtin") {
        return { platform, query, needsLogin: true, items: [], via: "extension" }
      }
    }

    // Tier 2: Fast public YouTube HTML (`ytInitialData`) — works without login or Electron window
    if (platform === "youtube") {
      const fast = await this.scoutPublicYouTube(query, maxResults, signal)
      if (fast) return fast
      if (signal?.aborted) {
        return { platform, query, needsLogin: false, items: [], error: "Aborted" }
      }
    }

    // Tier 3: Optional built-in isolated Electron BrowserWindow
    if (platform === "x" && status.x.mode !== "builtin") {
      return {
        platform,
        query,
        needsLogin: true,
        items: [],
      }
    }

    const ses = this.getSession()
    const url = buildPlatformSearchUrl(platform, query)
    const win = new BrowserWindow({
      width: 1280,
      height: 900,
      show: false,
      webPreferences: {
        session: ses,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })
    win.webContents.setAudioMuted(true)

    const onAbort = () => {
      if (!win.isDestroyed()) win.destroy()
    }
    signal?.addEventListener("abort", onAbort, { once: true })

    try {
      await Promise.race([
        win.loadURL(url),
        abortableDelay(18_000, signal).then(() => {
          throw new Error(`Timed out loading ${platform} search page`)
        }),
      ])
      await abortableDelay(platform === "x" ? 3_500 : 2_500, signal)
      if (win.isDestroyed()) throw new Error("Aborted")
      await win.webContents.executeJavaScript("window.scrollBy(0, 700)").catch(() => undefined)
      await abortableDelay(1_000, signal)
      if (win.isDestroyed()) throw new Error("Aborted")

      if (platform === "youtube") {
        const items = (await win.webContents.executeJavaScript(YOUTUBE_EXTRACT_JS)) as BrowserScoutItem[]
        return {
          platform,
          query,
          needsLogin: false,
          items: Array.isArray(items) ? items.slice(0, maxResults) : [],
          via: "builtin",
        }
      }

      const raw = (await win.webContents.executeJavaScript(X_EXTRACT_JS)) as {
        loginGate?: boolean
        items?: BrowserScoutItem[]
      }
      if (raw?.loginGate && (!raw.items || raw.items.length === 0)) {
        return { platform, query, needsLogin: true, items: [], via: "builtin" }
      }
      return {
        platform,
        query,
        needsLogin: false,
        items: Array.isArray(raw?.items) ? raw.items.slice(0, maxResults) : [],
        via: "builtin",
      }
    } catch (err) {
      return {
        platform,
        query,
        needsLogin: false,
        items: [],
        via: "builtin",
        error: signal?.aborted ? "Aborted" : err instanceof Error ? err.message : String(err),
      }
    } finally {
      signal?.removeEventListener("abort", onAbort)
      if (!win.isDestroyed()) win.destroy()
    }
  }

  /**
   * 3-tier reply handoff (always human-in-the-loop — never clicks Send):
   * 1. Chrome Extension connected -> opens tab in main Chrome + scrolls & pre-fills reply box.
   * 2. Built-in isolated session signed in -> opens visible Rookie window + pre-fills reply box.
   * 3. Default zero-friction fallback -> copies reply draft to clipboard + opens post in default browser.
   */
  async openReplyInBrowser(input: OpenReplyInput): Promise<OpenReplyResult> {
    if (!isAllowedCommunityUrl(input.url)) {
      throw new Error("Only https:// YouTube and X URLs are supported.")
    }
    const draft = input.commentDraft.trim()
    let copiedToClipboard = false
    if (draft) {
      clipboard.writeText(draft)
      copiedToClipboard = true
    }

    // Tier 1: Main Chrome via Rookie Extension
    if (this.extensionBridge?.isConnected()) {
      try {
        await this.extensionBridge.openReply(input)
        return { opened: true, copiedToClipboard, via: "extension" }
      } catch {
        // Fall through cleanly
      }
    }

    // Tier 3 (only when user explicitly signed into built-in session for this platform)
    const st = await this.getStatus()
    const platformMode = input.platform === "youtube" ? st.youtube.mode : st.x.mode
    if (platformMode === "builtin") {
      const ses = this.getSession()
      const win = new BrowserWindow({
        width: 1180,
        height: 820,
        title: input.platform === "youtube" ? "YouTube · Rookie Reply Assist" : "X · Rookie Reply Assist",
        show: true,
        webPreferences: {
          session: ses,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      })

      await win.loadURL(input.url).catch(() => undefined)

      if (draft) {
        const safeDraftJson = JSON.stringify(draft)
        setTimeout(() => {
          if (win.isDestroyed()) return
          if (input.platform === "youtube") {
            void win.webContents
              .executeJavaScript(
                `(() => {
                  const comments = document.querySelector('#comments');
                  if (comments) comments.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  setTimeout(() => {
                    const placeholder = document.querySelector('#simplebox-placeholder');
                    if (placeholder) placeholder.click();
                    setTimeout(() => {
                      const box = document.querySelector('#contenteditable-root[contenteditable="true"]');
                      if (box) {
                        box.focus();
                        document.execCommand('insertText', false, ${safeDraftJson});
                      }
                    }, 600);
                  }, 900);
                })()`,
              )
              .catch(() => undefined)
          } else {
            void win.webContents
              .executeJavaScript(
                `(() => {
                  const box = document.querySelector('[data-testid="tweetTextarea_0"][contenteditable="true"]');
                  if (box) {
                    box.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    box.focus();
                    document.execCommand('insertText', false, ${safeDraftJson});
                  }
                })()`,
              )
              .catch(() => undefined)
          }
        }, 2200)
      }

      return { opened: true, copiedToClipboard, via: "builtin" }
    }

    // Tier 2: Zero-friction external default browser handoff (draft already copied to clipboard)
    await this.openExternalFn(input.url)
    return { opened: true, copiedToClipboard, via: "external" }
  }

  dispose(): void {
    for (const win of this.loginWindows.values()) {
      if (!win.isDestroyed()) win.destroy()
    }
    this.loginWindows.clear()
  }
}
