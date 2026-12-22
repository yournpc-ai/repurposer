import { DRIVERS, encodePlatformStatusParam, getDriver } from "./drivers/index.js"

const BRIDGE_BASE = "http://127.0.0.1:47318"
const ALARM_NAME = "rookie-bridge-keepalive"
const MAX_INLINE_MEDIA_BYTES = 150 * 1024 * 1024 // 150 MB
const MEDIA_CHUNK_BYTES = 2 * 1024 * 1024 // 2 MB raw per executeScript call

const CLIENT_ID =
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `ext-${Date.now()}-${Math.random().toString(36).slice(2)}`

let polling = false
let lastConnected = false

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function uint8ToBase64(bytes) {
  const step = 0x8000
  let binary = ""
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(i + step, bytes.length))
    binary += String.fromCharCode.apply(null, slice)
  }
  return btoa(binary)
}

async function checkDriverLogin(driver) {
  const queries = []
  for (const check of driver.cookieChecks || []) {
    if (check.url) {
      queries.push(chrome.cookies.getAll({ url: check.url }).catch(() => []))
    }
    if (check.domain) {
      queries.push(chrome.cookies.getAll({ domain: check.domain }).catch(() => []))
    }
  }
  const batches = await Promise.all(queries)
  const cookies = batches.flat()
  return cookies.some(
    (c) => driver.loginCookies.has(c.name) && typeof c.value === "string" && c.value.length > 4 && c.value !== "0",
  )
}

async function checkPlatformStatus() {
  const now = new Date().toISOString()
  const entries = await Promise.all(
    DRIVERS.map(async (driver) => [driver.id, await checkDriverLogin(driver)]),
  )
  const platforms = {}
  const status = {
    browserName: "Chrome",
    platforms,
  }
  for (const [id, signedIn] of entries) {
    platforms[id] = Boolean(signedIn)
    status[id] = { signedIn: Boolean(signedIn), checkedAt: now }
  }
  return status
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

async function attachMediaToTab(tabId, { mediaUrl, filename, mimeType }) {
  if (!mediaUrl) {
    return { fileAttached: false, fileTooLargeForInline: false }
  }

  let res
  try {
    res = await fetch(mediaUrl, {
      method: "GET",
      headers: { "X-Rookie-Extension": "1" },
    })
  } catch (err) {
    return {
      fileAttached: false,
      fileTooLargeForInline: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }

  if (!res.ok) {
    return { fileAttached: false, fileTooLargeForInline: false, error: `Media fetch HTTP ${res.status}` }
  }

  const contentLengthHeader = res.headers.get("content-length")
  const declaredSize = contentLengthHeader ? Number.parseInt(contentLengthHeader, 10) : 0
  if (Number.isFinite(declaredSize) && declaredSize > MAX_INLINE_MEDIA_BYTES) {
    try {
      await res.body?.cancel()
    } catch {
      // ignore
    }
    return { fileAttached: false, fileTooLargeForInline: true }
  }

  const buffer = await res.arrayBuffer()
  if (buffer.byteLength > MAX_INLINE_MEDIA_BYTES) {
    return { fileAttached: false, fileTooLargeForInline: true }
  }

  const resolvedMime = (mimeType || res.headers.get("content-type") || "video/mp4").split(";")[0].trim()
  const resolvedName = filename || "rookie-video.mp4"

  // Wait briefly for a file input (including shadow roots and same-origin iframes) to mount.
  const [{ result: probeResult }] = await chrome.scripting.executeScript({
    target: { tabId },
    func: async (wantedMime) => {
      const findBestInput = () => {
        const inputs = []
        const visited = new Set()
        const visit = (root) => {
          if (!root || !root.querySelectorAll || visited.has(root)) return
          visited.add(root)
          let found = []
          try {
            found = root.querySelectorAll('input[type="file"]')
          } catch {
            found = []
          }
          for (const el of found) inputs.push(el)
          let nodes = []
          try {
            nodes = root.querySelectorAll("*")
          } catch {
            nodes = []
          }
          for (const n of nodes) {
            if (n.shadowRoot) visit(n.shadowRoot)
            if (n.tagName === "IFRAME") {
              try {
                if (n.contentDocument) visit(n.contentDocument)
              } catch {
                // cross-origin iframe
              }
            }
          }
        }
        visit(document)
        if (inputs.length === 0) return { input: null, count: 0 }
        const mime = (wantedMime || "").toLowerCase()
        const kind = mime.split("/")[0]
        const isImageOnly = (el) => {
          const acc = (el.getAttribute("accept") || "").toLowerCase()
          if (!acc) return false
          if (acc.includes("video") || acc.includes(".mp4") || acc.includes("*/*")) return false
          return acc.includes("image") || /\.(png|jpe?g|webp|gif)\b/.test(acc)
        }
        if (kind === "video") {
          const exact = inputs.find((el) => {
            const acc = (el.getAttribute("accept") || "").toLowerCase()
            return acc.includes("video") || acc.includes(".mp4")
          })
          if (exact) return { input: exact, count: inputs.length }
          const unrestricted = inputs.find((el) => {
            const acc = (el.getAttribute("accept") || "").toLowerCase().trim()
            return !acc || acc.includes("*/*")
          })
          if (unrestricted) return { input: unrestricted, count: inputs.length }
          const nonImage = inputs.find((el) => !isImageOnly(el))
          return { input: nonImage || null, count: inputs.length }
        }
        if (kind) {
          const matched = inputs.find((el) => (el.getAttribute("accept") || "").toLowerCase().includes(kind))
          if (matched) return { input: matched, count: inputs.length }
        }
        return { input: inputs[0], count: inputs.length }
      }
      let lastCount = 0
      for (let i = 0; i < 12; i++) {
        const res = findBestInput()
        lastCount = res.count
        if (res.input) return { found: true, inputCount: res.count, pageUrl: location.href }
        await new Promise((r) => setTimeout(r, 500))
      }
      return { found: false, inputCount: lastCount, pageUrl: location.href }
    },
    args: [resolvedMime],
  })

  if (!probeResult?.found) {
    return {
      fileAttached: false,
      fileTooLargeForInline: false,
      inputCount: probeResult?.inputCount ?? 0,
      pageUrl: probeResult?.pageUrl || "",
    }
  }

  const bytes = new Uint8Array(buffer)
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        window.__rookiePendingMedia = []
      },
    })

    for (let offset = 0; offset < bytes.length; offset += MEDIA_CHUNK_BYTES) {
      const chunk = bytes.subarray(offset, Math.min(offset + MEDIA_CHUNK_BYTES, bytes.length))
      const b64 = uint8ToBase64(chunk)
      await chrome.scripting.executeScript({
        target: { tabId },
        func: (part) => {
          if (!Array.isArray(window.__rookiePendingMedia)) window.__rookiePendingMedia = []
          window.__rookiePendingMedia.push(part)
        },
        args: [b64],
      })
    }

    const [{ result: attachOut }] = await chrome.scripting.executeScript({
      target: { tabId },
      func: (name, type) => {
        const findBestInput = () => {
          const dialogInputs = []
          const allInputs = []
          const visited = new Set()
          const visit = (root, inDialog) => {
            if (!root || !root.querySelectorAll || visited.has(root)) return
            visited.add(root)
            let found = []
            try {
              found = root.querySelectorAll('input[type="file"]')
            } catch {
              found = []
            }
            for (const el of found) {
              const insideDialog = inDialog || Boolean(el.closest && el.closest('[role="dialog"]'))
              if (insideDialog) dialogInputs.push(el)
              allInputs.push(el)
            }
            let nodes = []
            try {
              nodes = root.querySelectorAll("*")
            } catch {
              nodes = []
            }
            for (const n of nodes) {
              const nextDialog = inDialog || n.getAttribute?.("role") === "dialog"
              if (n.shadowRoot) visit(n.shadowRoot, nextDialog)
              if (n.tagName === "IFRAME") {
                try {
                  if (n.contentDocument) visit(n.contentDocument, nextDialog)
                } catch {
                  // cross-origin iframe
                }
              }
            }
          }
          visit(document, false)
          const pool = dialogInputs.length > 0 ? dialogInputs : allInputs
          if (pool.length === 0) return { input: null, count: 0 }
          const mime = (type || "").toLowerCase()
          const kind = mime.split("/")[0]
          const isImageOnly = (el) => {
            const acc = (el.getAttribute("accept") || "").toLowerCase()
            if (!acc) return false
            if (acc.includes("video") || acc.includes(".mp4") || acc.includes("*/*")) return false
            return acc.includes("image") || /\.(png|jpe?g|webp|gif)\b/.test(acc)
          }
          if (kind === "video") {
            const exact = pool.find((el) => {
              const acc = (el.getAttribute("accept") || "").toLowerCase()
              return acc.includes("video") || acc.includes(".mp4")
            })
            if (exact) return { input: exact, count: allInputs.length }
            const unrestricted = pool.find((el) => {
              const acc = (el.getAttribute("accept") || "").toLowerCase().trim()
              return !acc || acc.includes("*/*")
            })
            if (unrestricted) return { input: unrestricted, count: allInputs.length }
            const nonImage = pool.find((el) => !isImageOnly(el))
            return { input: nonImage || null, count: allInputs.length }
          }
          if (kind) {
            const matched = pool.find((el) => (el.getAttribute("accept") || "").toLowerCase().includes(kind))
            if (matched) return { input: matched, count: allInputs.length }
          }
          return { input: pool[0], count: allInputs.length }
        }

        const chunks = Array.isArray(window.__rookiePendingMedia) ? window.__rookiePendingMedia : []
        delete window.__rookiePendingMedia
        if (chunks.length === 0) return { ok: false, inputCount: 0, pageUrl: location.href }

        const { input, count } = findBestInput()
        if (!input) return { ok: false, inputCount: count, pageUrl: location.href }

        const parts = chunks.map((b64) => {
          const bin = atob(b64)
          const arr = new Uint8Array(bin.length)
          for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i)
          return arr
        })

        const win = input.ownerDocument?.defaultView || window
        const file = new win.File(parts, name, { type })
        const dt = new win.DataTransfer()
        dt.items.add(file)
        try {
          input.files = dt.files
        } catch {
          // fallback below
        }
        if (!input.files || input.files.length === 0) {
          const filesSetter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "files")?.set
          if (filesSetter) filesSetter.call(input, dt.files)
        }
        input.dispatchEvent(new win.Event("input", { bubbles: true }))
        input.dispatchEvent(new win.Event("change", { bubbles: true }))
        return { ok: true, inputCount: count, pageUrl: location.href }
      },
      args: [resolvedName, resolvedMime],
    })

    return {
      fileAttached: Boolean(attachOut?.ok),
      fileTooLargeForInline: false,
      inputCount: attachOut?.inputCount ?? probeResult?.inputCount ?? 0,
      pageUrl: attachOut?.pageUrl || probeResult?.pageUrl || "",
    }
  } catch (err) {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        delete window.__rookiePendingMedia
      },
    }).catch(() => undefined)
    return {
      fileAttached: false,
      fileTooLargeForInline: false,
      inputCount: probeResult?.inputCount ?? 0,
      pageUrl: probeResult?.pageUrl || "",
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

async function handleScout({ platform, query, maxResults = 8 }) {
  const driver = getDriver(platform)
  if (!driver) {
    return { platform, query, needsLogin: false, items: [], error: `Unsupported platform: ${platform}` }
  }
  if (!driver.supportsScout || !driver.buildSearchUrl || !driver.extractSearchItems) {
    return { platform: driver.id, query, needsLogin: false, items: [], error: `${driver.name} does not support scouting` }
  }

  const st = await checkPlatformStatus()
  if (driver.id === "x" && !st.x?.signedIn) {
    return { platform: "x", query, needsLogin: true, items: [] }
  }

  const url = driver.buildSearchUrl(query)
  // Inactive background tab so we never steal focus from the user.
  const tab = await chrome.tabs.create({ url, active: false })
  try {
    await waitForTabComplete(tab.id, 18000)
    await delay(driver.id === "x" || driver.id === "xiaohongshu" || driver.id === "douyin" ? 3200 : 2500)

    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => window.scrollBy(0, 800),
    }).catch(() => undefined)
    await delay(1000)

    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: driver.extractSearchItems,
      args: [maxResults],
    })

    if (result?.captchaDetected) {
      return { platform: driver.id, query, needsLogin: false, captchaDetected: true, items: [] }
    }
    if (result?.loginGate && (!result.items || result.items.length === 0)) {
      return { platform: driver.id, query, needsLogin: true, items: [] }
    }
    return {
      platform: driver.id,
      query,
      needsLogin: false,
      captchaDetected: false,
      items: Array.isArray(result?.items) ? result.items : [],
    }
  } finally {
    if (tab?.id) {
      await chrome.tabs.remove(tab.id).catch(() => undefined)
    }
  }
}

function parseCompactCount(raw) {
  if (typeof raw === "number" && Number.isFinite(raw)) return Math.round(raw)
  const s = String(raw || "").replace(/,/g, "").trim()
  const m = s.match(/([\d.]+)\s*(w|W|万|k|K|m|M|b|B|亿)?/)
  if (!m) return 0
  let n = parseFloat(m[1])
  const u = (m[2] || "").toLowerCase()
  if (u === "k") n *= 1e3
  else if (u === "w" || u === "万") n *= 1e4
  else if (u === "m") n *= 1e6
  else if (u === "亿") n *= 1e8
  else if (u === "b") n *= 1e9
  return Number.isFinite(n) ? Math.round(n) : 0
}

function normalizeScoutProfileItem(item) {
  const postUrl = item.postUrl || item.url || ""
  const metricsText = String(item.metricsText || "")
  const inferredLikes =
    typeof item.likes === "number"
      ? item.likes
      : /赞|like/i.test(metricsText)
        ? parseCompactCount(metricsText)
        : 0
  const inferredViews =
    typeof item.views === "number"
      ? item.views
      : /view|播放|观看/i.test(metricsText)
        ? parseCompactCount(metricsText)
        : 0
  return {
    ...item,
    url: postUrl,
    postUrl,
    publishedAt: item.publishedAt || item.publishedText || undefined,
    views: inferredViews,
    likes: inferredLikes,
    bookmarks: typeof item.bookmarks === "number" ? item.bookmarks : 0,
    comments: typeof item.comments === "number" ? item.comments : 0,
  }
}

async function handleScoutProfile({ platform, profileUrl, handle, maxResults, maxItems = 12 }) {
  const limit = Number(maxResults || maxItems || 12)
  const driver = getDriver(platform)
  if (!driver || !driver.extractProfilePosts) {
    return {
      platform: driver?.id || platform,
      profileUrl,
      needsLogin: false,
      items: [],
      error: `Profile scouting not supported for ${platform}`,
    }
  }

  let targetUrl = (profileUrl || "").trim()
  if (!targetUrl && handle) {
    const clean = String(handle).trim().replace(/^@/, "")
    if (driver.id === "youtube") targetUrl = `https://www.youtube.com/@${clean}/videos`
    else if (driver.id === "x") targetUrl = `https://x.com/${clean}`
    else if (driver.id === "xiaohongshu") targetUrl = `https://www.xiaohongshu.com/user/profile/${clean}`
    else if (driver.id === "douyin") targetUrl = `https://www.douyin.com/user/${clean}`
    else if (driver.id === "bilibili") targetUrl = `https://space.bilibili.com/${clean}/video`
  }
  if (!targetUrl) {
    return { platform: driver.id, needsLogin: false, items: [], error: "Missing profileUrl or handle" }
  }

  const tab = await chrome.tabs.create({ url: targetUrl, active: false })
  try {
    await waitForTabComplete(tab.id, 18000)
    await delay(2800)
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => window.scrollBy(0, 700),
    }).catch(() => undefined)
    await delay(900)

    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: driver.extractProfilePosts,
      args: [limit],
    })
    const normalizedItems = Array.isArray(result?.items)
      ? result.items.map(normalizeScoutProfileItem).filter((it) => Boolean(it.postUrl))
      : []
    return {
      platform: driver.id,
      profileUrl: targetUrl,
      needsLogin: Boolean(result?.loginGate && normalizedItems.length === 0),
      captchaDetected: Boolean(result?.captchaDetected),
      followerCount: typeof result?.followerCount === "number" ? result.followerCount : null,
      items: normalizedItems,
    }
  } finally {
    if (tab?.id) {
      await chrome.tabs.remove(tab.id).catch(() => undefined)
    }
  }
}

async function handleOpenReply({ platform, url, commentDraft }) {
  const driver = getDriver(platform)
  const tab = await chrome.tabs.create({ url, active: true })
  if (tab.windowId) {
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined)
  }
  await waitForTabComplete(tab.id, 15000)
  await delay(1800)

  const draft = (commentDraft || "").trim()
  if (draft && tab.id && driver?.prefillReply) {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: driver.prefillReply,
      args: [draft],
    }).catch(() => undefined)
  }
  return { opened: true, browser: "chrome" }
}

/**
 * L1 Prefill Handoff ONLY:
 * Opens platform upload/compose page in an active tab, optionally attaches local media via
 * DataTransfer, fills title/body/tags, focuses the tab, and NEVER clicks Publish/Post/Send/Submit.
 */
async function handleOpenPublishPrefill(params = {}) {
  const driver = getDriver(params.platform)
  if (!driver) {
    return {
      opened: false,
      platform: params.platform,
      fileAttached: false,
      fieldsFilled: [],
      needsLogin: false,
      captchaDetected: false,
      error: `Unsupported platform: ${params.platform}`,
    }
  }

  let targetUploadUrl = params.uploadUrl || driver.uploadUrl
  if (driver.id === "x") {
    const title = String(params.title || "").trim()
    const body = String(params.body || "").trim()
    const tags = Array.isArray(params.tags)
      ? params.tags.map((t) => String(t).replace(/^#/, "").trim()).filter(Boolean)
      : []
    const tagLine =
      tags.length > 0 && !tags.every((t) => body.includes(`#${t}`))
        ? tags.map((t) => `#${t}`).join(" ")
        : ""
    const composed = [title && !body.startsWith(title) ? title : "", body, tagLine]
      .filter(Boolean)
      .join("\n\n")
      .trim()
    if (composed) {
      targetUploadUrl = `https://x.com/intent/post?text=${encodeURIComponent(composed)}`
    }
  }

  const tab = await chrome.tabs.create({ url: targetUploadUrl, active: true })
  if (tab.windowId) {
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined)
  }
  await waitForTabComplete(tab.id, 22000)
  await delay(2500)

  let fileAttached = false
  let fileTooLargeForInline = false
  let attachInputCount = undefined
  let attachPageUrl = ""
  let prefillOut = { fieldsFilled: [], needsLogin: false, captchaDetected: false, draftBannerDetected: false }

  if (params.mediaUrl && driver.prefillPublish) {
    // Quick login/captcha probe before transferring media chunks.
    const [{ result: gateProbe }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: driver.prefillPublish,
      args: [{ title: "", body: "", tags: [] }],
    }).catch(() => [{ result: null }])
    if (gateProbe && (gateProbe.needsLogin || gateProbe.captchaDetected)) {
      const finalTab = await chrome.tabs.get(tab.id).catch(() => tab)
      const finalUrl = finalTab?.url || tab.url || driver.uploadUrl
      return {
        opened: true,
        platform: driver.id,
        fileAttached: false,
        fileTooLargeForInline: false,
        fieldsFilled: [],
        needsLogin: Boolean(gateProbe.needsLogin),
        captchaDetected: Boolean(gateProbe.captchaDetected),
        draftBannerDetected: Boolean(gateProbe.draftBannerDetected),
        tabUrl: finalUrl,
        diagnostic: `url=${finalUrl}; attached=false; filled=none; needsLogin=${Boolean(gateProbe.needsLogin)}; captcha=${Boolean(gateProbe.captchaDetected)}`,
      }
    }
  }

  if (params.mediaUrl) {
    const attachRes = await attachMediaToTab(tab.id, {
      mediaUrl: params.mediaUrl,
      filename: params.mediaFilename || params.filename,
      mimeType: params.mediaMimeType || params.mimeType,
    })
    fileAttached = Boolean(attachRes.fileAttached)
    fileTooLargeForInline = Boolean(attachRes.fileTooLargeForInline)
    if (typeof attachRes.inputCount === "number") attachInputCount = attachRes.inputCount
    if (attachRes.pageUrl) attachPageUrl = attachRes.pageUrl
    if (fileAttached) {
      // Allow two-stage upload UIs (YouTube Studio / XHS / Channels / Douyin) to mount the form asynchronously.
      await delay(3500)
    }
  }

  if (driver.prefillPublish) {
    const maxAttempts = fileAttached ? 8 : 3
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: driver.prefillPublish,
        args: [
          {
            title: params.title || "",
            body: params.body || "",
            tags: Array.isArray(params.tags) ? params.tags : [],
            aiLabeled: params.aiLabeled !== false,
            visibility: params.visibility || "",
            extra: params.extra || {},
          },
        ],
      }).catch(() => [{ result: prefillOut }])
      if (result) prefillOut = result
      if (
        prefillOut.needsLogin ||
        prefillOut.captchaDetected ||
        (Array.isArray(prefillOut.fieldsFilled) && prefillOut.fieldsFilled.length > 0)
      ) {
        break
      }
      if (attempt < maxAttempts - 1) {
        const waitMs = fileAttached ? (attempt < 4 ? 2000 : 2500) : 1500
        await delay(waitMs)
      }
    }
  }

  const finalTab = await chrome.tabs.get(tab.id).catch(() => tab)
  const finalUrl = finalTab?.url || attachPageUrl || tab.url || driver.uploadUrl
  const fieldsFilled = Array.isArray(prefillOut.fieldsFilled) ? prefillOut.fieldsFilled : []
  const diagParts = [
    `url=${finalUrl}`,
    `attached=${fileAttached}`,
    `filled=${fieldsFilled.join(",") || "none"}`,
  ]
  if (typeof attachInputCount === "number" && !fileAttached) {
    diagParts.push(`inputs=${attachInputCount}`)
  }
  if (prefillOut.draftBannerDetected) {
    diagParts.push("draftBanner=true")
  }

  return {
    opened: true,
    platform: driver.id,
    fileAttached,
    fileTooLargeForInline,
    fieldsFilled,
    needsLogin: Boolean(prefillOut.needsLogin),
    captchaDetected: Boolean(prefillOut.captchaDetected),
    draftBannerDetected: Boolean(prefillOut.draftBannerDetected),
    tabUrl: finalUrl,
    diagnostic: diagParts.join("; "),
  }
}

async function handleReadCreatorMetrics({ platform, analyticsUrl }) {
  const driver = getDriver(platform)
  const extractedAt = new Date().toISOString()
  if (!driver || !driver.extractCreatorMetrics) {
    return {
      platform: driver?.id || platform,
      needsLogin: false,
      captchaDetected: false,
      metrics: {},
      posts: [],
      extractedAt,
      error: `Creator metrics not supported for ${platform}`,
    }
  }
  const targetUrl = (analyticsUrl || driver.analyticsUrl || "").trim()
  if (!targetUrl) {
    return {
      platform: driver.id,
      needsLogin: false,
      metrics: {},
      posts: [],
      extractedAt,
      error: "Missing analyticsUrl",
    }
  }

  const tab = await chrome.tabs.create({ url: targetUrl, active: false })
  try {
    await waitForTabComplete(tab.id, 20000)
    await delay(2200)
    let result = null
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt === 1) {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: () => window.scrollBy(0, 420),
        }).catch(() => undefined)
        await delay(800)
      }
      const injected = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: driver.extractCreatorMetrics,
      }).catch(() => [{ result: null }])
      result = injected?.[0]?.result ?? result
      if (
        result?.loginGate ||
        result?.captchaDetected ||
        (Array.isArray(result?.posts) && result.posts.length > 0)
      ) {
        break
      }
      if (attempt < 3) await delay(1500)
    }
    const finalTab = await chrome.tabs.get(tab.id).catch(() => tab)
    const rawPosts = Array.isArray(result?.posts) ? result.posts : []
    const normalizedPosts = rawPosts.map((p) => ({
      ...p,
      postUrl: p.postUrl || p.url || undefined,
    }))
    const diagParts = [
      finalTab?.url ? `url=${finalTab.url}` : "",
      finalTab?.title ? `title=${finalTab.title}` : "",
      result?.diagnostic ? `api=${result.diagnostic}` : "",
    ].filter(Boolean)
    return {
      platform: driver.id,
      needsLogin: Boolean(result?.loginGate),
      captchaDetected: Boolean(result?.captchaDetected),
      metrics: result?.metrics && typeof result.metrics === "object" ? result.metrics : {},
      posts: normalizedPosts,
      items: normalizedPosts,
      diagnostic: diagParts.join(" | ").slice(0, 400),
      extractedAt,
    }
  } finally {
    if (tab?.id) {
      await chrome.tabs.remove(tab.id).catch(() => undefined)
    }
  }
}

async function dispatchRpc(req) {
  switch (req.method) {
    case "get_status":
      return await checkPlatformStatus()
    case "scout":
      return await handleScout(req.params || {})
    case "open_reply":
      return await handleOpenReply(req.params || {})
    case "open_publish_prefill":
      return await handleOpenPublishPrefill(req.params || {})
    case "scout_profile":
      return await handleScoutProfile(req.params || {})
    case "read_creator_metrics":
      return await handleReadCreatorMetrics(req.params || {})
    default:
      throw new Error(`Unknown RPC method: ${req.method}`)
  }
}

let pollAbortController = null

async function pingBridge(timeoutMs = 1500) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(`${BRIDGE_BASE}/ping`, {
      method: "GET",
      headers: { "X-Rookie-Extension": "1" },
      signal: controller.signal,
    })
    lastConnected = res.ok
    return lastConnected
  } catch {
    lastConnected = false
    return false
  } finally {
    clearTimeout(timer)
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
          yt: statusSnap.youtube?.signedIn ? "1" : "0",
          x: statusSnap.x?.signedIn ? "1" : "0",
          p: encodePlatformStatusParam(statusSnap.platforms),
        })
        pollAbortController = new AbortController()
        const res = await fetch(`${BRIDGE_BASE}/poll?${params.toString()}`, {
          method: "GET",
          headers: { "X-Rookie-Extension": "1" },
          signal: pollAbortController.signal,
        })
        pollAbortController = null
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
      } catch (err) {
        pollAbortController = null
        if (err && err.name === "AbortError") {
          continue
        }
        lastConnected = false
        await delay(3000)
      }
    }
  } finally {
    pollAbortController = null
    polling = false
  }
}

chrome.alarms.create(ALARM_NAME, { periodInMinutes: 0.5 })
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) void pollLoop()
})

chrome.runtime.onInstalled.addListener(() => {
  void pingBridge().then(() => pollLoop())
})
chrome.runtime.onStartup.addListener(() => {
  void pingBridge().then(() => pollLoop())
})

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "popup_status") {
    void Promise.all([pingBridge(), checkPlatformStatus()]).then(([connected, status]) => {
      if (connected && !polling) void pollLoop()
      sendResponse({ connected, status })
    })
    return true
  }
  if (msg?.type === "reconnect") {
    void (async () => {
      const connected = await pingBridge(2000)
      if (connected) {
        if (pollAbortController) {
          try {
            pollAbortController.abort()
          } catch {
            // ignore
          }
        }
        if (!polling) void pollLoop()
      }
      const status = await checkPlatformStatus()
      sendResponse({ ok: true, connected, status })
    })()
    return true
  }
  return false
})

void pingBridge().then(() => pollLoop())
