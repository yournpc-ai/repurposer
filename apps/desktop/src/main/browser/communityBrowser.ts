import { BrowserWindow, clipboard, session } from "electron"

import {
  COMMUNITY_PARTITION,
  buildPlatformSearchUrl,
  hasPlatformLoginCookie,
  isAllowedCommunityUrl,
  type BrowserScoutItem,
  type BrowserScoutResult,
  type CommunityBrowserStatus,
  type CommunityPlatform,
  type OpenReplyInput,
} from "./communityBrowserHelpers"

export * from "./communityBrowserHelpers"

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

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

/**
 * Rookie Desktop's built-in persistent Chromium engine for YouTube & X community automations.
 *
 * - Runs completely silently in hidden off-screen BrowserWindows (`show: false`) for scouting.
 * - Uses Electron's isolated `persist:rookie-community` partition so cookies persist across restarts
 *   without touching the user's personal Chrome profile or needing external Playwright binaries.
 * - Opens visible windows ONLY when the user explicitly clicks Login or "Open & Pre-fill Reply"
 *   (human-in-the-loop safe: never clicks Send on the user's behalf).
 */
export class CommunityBrowserService {
  private loginWindows = new Map<CommunityPlatform, BrowserWindow>()
  private readonly onChanged?: (status: CommunityBrowserStatus) => void

  private uaConfigured = false

  constructor(options: { onChanged?: (status: CommunityBrowserStatus) => void } = {}) {
    this.onChanged = options.onChanged
  }

  private getSession() {
    const ses = session.fromPartition(COMMUNITY_PARTITION)
    if (!this.uaConfigured) {
      this.uaConfigured = true
      // Strip Electron / RookieDesktop tokens so Google/YouTube & X sign-in treat this as standard Chrome.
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
    const [ytCookies, xCookies] = await Promise.all([
      ses.cookies.get({ domain: "youtube.com" }).catch(() => []),
      ses.cookies.get({ domain: "x.com" }).catch(() => []),
    ])
    const now = new Date().toISOString()
    return {
      youtube: { signedIn: hasPlatformLoginCookie("youtube", ytCookies), checkedAt: now },
      x: { signedIn: hasPlatformLoginCookie("x", xCookies), checkedAt: now },
    }
  }

  private async emitStatus(): Promise<CommunityBrowserStatus> {
    const status = await this.getStatus()
    this.onChanged?.(status)
    return status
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

  /** Silent background browser scouting for YouTube or X (never shows a window). */
  async scout(platform: CommunityPlatform, query: string, maxResults = 8): Promise<BrowserScoutResult> {
    const status = await this.getStatus()
    if (platform === "x" && !status.x.signedIn) {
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
    // Mute background audio so autoplaying YouTube/X previews stay completely silent.
    win.webContents.setAudioMuted(true)

    try {
      await Promise.race([
        win.loadURL(url),
        delay(20_000).then(() => {
          throw new Error(`Timed out loading ${platform} search page`)
        }),
      ])
      // Allow client-side SPA hydration + one gentle scroll for additional results.
      await delay(platform === "x" ? 3_500 : 2_800)
      await win.webContents.executeJavaScript("window.scrollBy(0, 700)").catch(() => undefined)
      await delay(1_200)

      if (platform === "youtube") {
        const items = (await win.webContents.executeJavaScript(YOUTUBE_EXTRACT_JS)) as BrowserScoutItem[]
        return {
          platform,
          query,
          needsLogin: false,
          items: Array.isArray(items) ? items.slice(0, maxResults) : [],
        }
      }

      const raw = (await win.webContents.executeJavaScript(X_EXTRACT_JS)) as {
        loginGate?: boolean
        items?: BrowserScoutItem[]
      }
      if (raw?.loginGate && (!raw.items || raw.items.length === 0)) {
        return { platform, query, needsLogin: true, items: [] }
      }
      return {
        platform,
        query,
        needsLogin: false,
        items: Array.isArray(raw?.items) ? raw.items.slice(0, maxResults) : [],
      }
    } catch (err) {
      return {
        platform,
        query,
        needsLogin: false,
        items: [],
        error: err instanceof Error ? err.message : String(err),
      }
    } finally {
      if (!win.isDestroyed()) win.destroy()
    }
  }

  /**
   * Opens the exact YouTube video or X post in a visible Rookie browser window (with persistent
   * login cookies), copies the reply draft to clipboard, and focuses/pre-fills the comment box.
   * Never clicks Send — the user reviews and posts manually.
   */
  async openReplyInBrowser(input: OpenReplyInput): Promise<{ opened: true; copiedToClipboard: boolean }> {
    if (!isAllowedCommunityUrl(input.url)) {
      throw new Error("Only https:// YouTube and X URLs are supported.")
    }
    const draft = input.commentDraft.trim()
    let copiedToClipboard = false
    if (draft) {
      clipboard.writeText(draft)
      copiedToClipboard = true
    }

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

    // Best-effort scroll to & pre-fill the reply box (user still clicks Send themselves).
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

    return { opened: true, copiedToClipboard }
  }

  dispose(): void {
    for (const win of this.loginWindows.values()) {
      if (!win.isDestroyed()) win.destroy()
    }
    this.loginWindows.clear()
  }
}
