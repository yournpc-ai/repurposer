const BRIDGE_BASE = "http://127.0.0.1:47318"
const ALARM_NAME = "rookie-bridge-keepalive"
const CLIENT_ID =
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `ext-${Date.now()}-${Math.random().toString(36).slice(2)}`

const YOUTUBE_LOGIN_COOKIES = new Set(["SID", "SAPISID", "__Secure-3PSID", "LOGIN_INFO"])
const X_LOGIN_COOKIES = new Set(["auth_token", "twid"])

let polling = false
let lastConnected = false
let lastStatus = { youtube: false, x: false }

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function checkPlatformStatus() {
  const [ytByUrl, ytByDomain, xByUrl, xByDomain, twByUrl, twByDomain] = await Promise.all([
    chrome.cookies.getAll({ url: "https://www.youtube.com/" }).catch(() => []),
    chrome.cookies.getAll({ domain: "youtube.com" }).catch(() => []),
    chrome.cookies.getAll({ url: "https://x.com/" }).catch(() => []),
    chrome.cookies.getAll({ domain: "x.com" }).catch(() => []),
    chrome.cookies.getAll({ url: "https://twitter.com/" }).catch(() => []),
    chrome.cookies.getAll({ domain: "twitter.com" }).catch(() => []),
  ])
  const ytCookies = [...ytByUrl, ...ytByDomain]
  const xCookies = [...xByUrl, ...xByDomain, ...twByUrl, ...twByDomain]
  const youtube = ytCookies.some((c) => YOUTUBE_LOGIN_COOKIES.has(c.name) && c.value && c.value.length > 4)
  const x = xCookies.some((c) => X_LOGIN_COOKIES.has(c.name) && c.value && c.value.length > 4)
  lastStatus = { youtube, x }
  return {
    browserName: "Chrome",
    youtube: { signedIn: youtube, checkedAt: new Date().toISOString() },
    x: { signedIn: x, checkedAt: new Date().toISOString() },
  }
}

function buildSearchUrl(platform, query) {
  const q = (query || "").trim() || (platform === "youtube" ? "AI video editor workflow" : "AI video editor")
  if (platform === "youtube") {
    const p = new URLSearchParams({ search_query: q, sp: "CAI%3D" })
    return `https://www.youtube.com/results?${p.toString()}`
  }
  const p = new URLSearchParams({ q, src: "typed_query", f: "live" })
  return `https://x.com/search?${p.toString()}`
}

function waitForTabComplete(tabId, timeoutMs = 20000) {
  return new Promise((resolve) => {
    let settled = false
    const done = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      chrome.tabs.onUpdated.removeListener(onUpdated)
      resolve()
    }
    const timer = setTimeout(done, timeoutMs)
    const onUpdated = (id, info) => {
      if (id === tabId && info.status === "complete") done()
    }
    chrome.tabs.onUpdated.addListener(onUpdated)
    chrome.tabs.get(tabId).then((tab) => {
      if (tab && tab.status === "complete") done()
    }).catch(done)
  })
}

async function handleScout({ platform, query, maxResults = 8 }) {
  const st = await checkPlatformStatus()
  if (platform === "x" && !st.x.signedIn) {
    return { platform, query, needsLogin: true, items: [] }
  }

  const url = buildSearchUrl(platform, query)
  // Open an inactive background tab so we never steal focus from the user.
  const tab = await chrome.tabs.create({ url, active: false })
  try {
    await waitForTabComplete(tab.id, 18000)
    await delay(platform === "x" ? 3200 : 2500)

    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => window.scrollBy(0, 800),
    }).catch(() => undefined)
    await delay(1000)

    if (platform === "youtube") {
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: (limit) => {
          const out = []
          const seen = new Set()
          for (const el of document.querySelectorAll("ytd-video-renderer")) {
            const link = el.querySelector("a#video-title")
            if (!link) continue
            const href = link.getAttribute("href") || ""
            if (!href.startsWith("/watch")) continue
            const fullUrl = "https://www.youtube.com" + href.split("&")[0]
            if (seen.has(fullUrl)) continue
            seen.add(fullUrl)
            const title = (link.getAttribute("title") || link.textContent || "").trim()
            const channel = (el.querySelector("ytd-channel-name a, #channel-name a")?.textContent || "").trim()
            const metas = Array.from(el.querySelectorAll("#metadata-line span"))
              .map((s) => (s.textContent || "").trim())
              .filter(Boolean)
            const snippet = (el.querySelector(".metadata-snippet-text, #description-text")?.textContent || "").trim()
            if (title) {
              out.push({
                platform: "youtube",
                title: title.slice(0, 200),
                author: channel.slice(0, 100),
                url: fullUrl,
                snippet: snippet.slice(0, 320),
                metricsText: metas[0] || "",
                publishedText: metas[1] || "",
              })
            }
            if (out.length >= limit) break
          }
          return out
        },
        args: [maxResults],
      })
      return {
        platform: "youtube",
        query,
        needsLogin: false,
        items: Array.isArray(result) ? result : [],
      }
    }

    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: (limit) => {
        const loginGate = Boolean(
          location.pathname.startsWith("/i/flow/login") ||
            location.pathname.startsWith("/login") ||
            document.querySelector('[data-testid="loginButton"]'),
        )
        const out = []
        const seen = new Set()
        for (const art of document.querySelectorAll('article[data-testid="tweet"]')) {
          const timeEl = art.querySelector("time")
          const postLink = timeEl ? timeEl.closest("a") : art.querySelector('a[href*="/status/"]')
          const href = postLink ? postLink.getAttribute("href") || "" : ""
          if (!href.includes("/status/")) continue
          const fullUrl = href.startsWith("http") ? href : "https://x.com" + href.split("?")[0]
          if (seen.has(fullUrl)) continue
          seen.add(fullUrl)
          const text = (art.querySelector('[data-testid="tweetText"]')?.textContent || "").trim()
          const userBlock = art.querySelector('[data-testid="User-Name"]')
          const author = (userBlock?.textContent || "").replace(/\s+/g, " ").trim()
          const publishedText = (timeEl?.getAttribute("datetime") || timeEl?.textContent || "").trim()
          const replyLabel = art.querySelector('[data-testid="reply"]')?.getAttribute("aria-label") || ""
          const likeLabel = art.querySelector('[data-testid="like"]')?.getAttribute("aria-label") || ""
          if (text) {
            out.push({
              platform: "x",
              title: text.slice(0, 120),
              author: author.slice(0, 120),
              url: fullUrl,
              snippet: text.slice(0, 400),
              publishedText,
              metricsText: [replyLabel, likeLabel].filter(Boolean).join(" · ").slice(0, 120),
            })
          }
          if (out.length >= limit) break
        }
        return { loginGate, items: out }
      },
      args: [maxResults],
    })
    if (result?.loginGate && (!result.items || result.items.length === 0)) {
      return { platform: "x", query, needsLogin: true, items: [] }
    }
    return {
      platform: "x",
      query,
      needsLogin: false,
      items: Array.isArray(result?.items) ? result.items : [],
    }
  } finally {
    if (tab?.id) {
      await chrome.tabs.remove(tab.id).catch(() => undefined)
    }
  }
}

async function handleOpenReply({ platform, url, commentDraft }) {
  const tab = await chrome.tabs.create({ url, active: true })
  if (tab.windowId) {
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined)
  }
  await waitForTabComplete(tab.id, 15000)
  await delay(1800)

  const draft = (commentDraft || "").trim()
  if (draft && tab.id) {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: (plat, text) => {
        if (plat === "youtube") {
          const comments = document.querySelector("#comments")
          if (comments) comments.scrollIntoView({ behavior: "smooth", block: "center" })
          setTimeout(() => {
            const placeholder = document.querySelector("#simplebox-placeholder")
            if (placeholder) placeholder.click()
            setTimeout(() => {
              const box = document.querySelector('#contenteditable-root[contenteditable="true"]')
              if (box) {
                box.focus()
                document.execCommand("insertText", false, text)
              }
            }, 600)
          }, 800)
        } else {
          const box = document.querySelector('[data-testid="tweetTextarea_0"][contenteditable="true"]')
          if (box) {
            box.scrollIntoView({ behavior: "smooth", block: "center" })
            box.focus()
            document.execCommand("insertText", false, text)
          }
        }
      },
      args: [platform, draft],
    }).catch(() => undefined)
  }
  return { opened: true, browser: "chrome" }
}

async function dispatchRpc(req) {
  switch (req.method) {
    case "get_status":
      return await checkPlatformStatus()
    case "scout":
      return await handleScout(req.params || {})
    case "open_reply":
      return await handleOpenReply(req.params || {})
    default:
      throw new Error(`Unknown RPC method: ${req.method}`)
  }
}

async function pollLoop() {
  if (polling) return
  polling = true
  try {
    while (polling) {
      try {
        const startedAt = Date.now()
        const statusSnap = await checkPlatformStatus()
        const params = new URLSearchParams({
          cid: CLIENT_ID,
          yt: statusSnap.youtube.signedIn ? "1" : "0",
          x: statusSnap.x.signedIn ? "1" : "0",
        })
        const res = await fetch(`${BRIDGE_BASE}/poll?${params.toString()}`, {
          method: "GET",
          headers: { "X-Rookie-Extension": "1" },
        })
        if (res.status === 204) {
          lastConnected = true
          // Guard against tight spin loops if a server ever returns 204 immediately.
          if (Date.now() - startedAt < 1000) {
            await delay(1500)
          }
          continue
        }
        if (!res.ok) {
          lastConnected = false
          await delay(3000)
          continue
        }
        lastConnected = true
        const rpc = await res.json()
        if (rpc && rpc.id && rpc.method) {
          // Execute asynchronously so we can reply cleanly
          try {
            const result = await dispatchRpc(rpc)
            await fetch(`${BRIDGE_BASE}/reply`, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-Rookie-Extension": "1",
              },
              body: JSON.stringify({ id: rpc.id, cid: CLIENT_ID, ok: true, result }),
            })
          } catch (err) {
            await fetch(`${BRIDGE_BASE}/reply`, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-Rookie-Extension": "1",
              },
              body: JSON.stringify({
                id: rpc.id,
                cid: CLIENT_ID,
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              }),
            }).catch(() => undefined)
          }
        }
      } catch {
        lastConnected = false
        await delay(3000)
      }
    }
  } finally {
    polling = false
  }
}

chrome.alarms.create(ALARM_NAME, { periodInMinutes: 0.5 })
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) void pollLoop()
})

chrome.runtime.onInstalled.addListener(() => {
  void pollLoop()
})
chrome.runtime.onStartup.addListener(() => {
  void pollLoop()
})

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "popup_status") {
    void checkPlatformStatus().then((status) => {
      sendResponse({ connected: lastConnected, status })
    })
    return true
  }
  if (msg?.type === "reconnect") {
    void pollLoop()
    sendResponse({ ok: true })
    return false
  }
  return false
})

void pollLoop()
