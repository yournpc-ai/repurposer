export const youtubeDriver = {
  id: "youtube",
  shortKey: "yt",
  name: "YouTube",
  region: "global",
  cookieChecks: [
    { url: "https://www.youtube.com/", domain: "youtube.com" },
    { url: "https://studio.youtube.com/", domain: "youtube.com" },
  ],
  loginCookies: new Set(["SID", "SAPISID", "__Secure-3PSID", "LOGIN_INFO"]),
  uploadUrl: "https://www.youtube.com/upload",
  analyticsUrl: "https://studio.youtube.com/",
  supportsScout: true,
  supportsReply: true,

  buildSearchUrl(query) {
    const q = (query || "").trim() || "AI video editor workflow"
    const p = new URLSearchParams({ search_query: q, sp: "CAI%3D" })
    return `https://www.youtube.com/results?${p.toString()}`
  },

  extractSearchItems(limit = 8) {
    const hasCaptcha = () =>
      Boolean(
        document.querySelector(
          'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], #captcha-form, .g-recaptcha',
        ) || /unusual traffic|not a robot|人机验证/i.test((document.body?.innerText || "").slice(0, 1500)),
      )
    if (hasCaptcha()) return { loginGate: false, captchaDetected: true, items: [] }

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
    return { loginGate: false, captchaDetected: false, items: out }
  },

  extractProfilePosts(limit = 12) {
    const hasCaptcha = Boolean(
      document.querySelector('iframe[src*="recaptcha"], #captcha-form, .g-recaptcha'),
    )
    if (hasCaptcha) return { loginGate: false, captchaDetected: true, items: [] }

    const channelName = (
      document.querySelector("ytd-channel-name #text, #channel-header #text, yt-dynamic-text-view-model h1")?.textContent || ""
    ).trim()
    const out = []
    const seen = new Set()
    const cards = document.querySelectorAll(
      "ytd-rich-item-renderer, ytd-grid-video-renderer, ytd-video-renderer",
    )
    for (const el of cards) {
      const link = el.querySelector('a#video-title-link, a#video-title, a[href*="/watch?v="], a[href*="/shorts/"]')
      if (!link) continue
      const href = link.getAttribute("href") || ""
      if (!href.includes("/watch") && !href.includes("/shorts/")) continue
      const fullUrl = href.startsWith("http") ? href : "https://www.youtube.com" + href.split("&")[0]
      if (seen.has(fullUrl)) continue
      seen.add(fullUrl)
      const title = (
        el.querySelector("#video-title")?.textContent ||
        link.getAttribute("title") ||
        link.textContent ||
        ""
      ).trim()
      const metas = Array.from(el.querySelectorAll("#metadata-line span"))
        .map((s) => (s.textContent || "").trim())
        .filter(Boolean)
      if (title) {
        out.push({
          platform: "youtube",
          title: title.slice(0, 200),
          author: channelName.slice(0, 100),
          url: fullUrl,
          metricsText: metas[0] || "",
          publishedText: metas[1] || "",
        })
      }
      if (out.length >= limit) break
    }
    return { loginGate: false, captchaDetected: false, items: out }
  },

  prefillReply(text) {
    const captcha = Boolean(document.querySelector('iframe[src*="recaptcha"], #captcha-form'))
    if (captcha) return { filled: false, needsLogin: false, captchaDetected: true }

    const comments = document.querySelector("#comments")
    if (comments) comments.scrollIntoView({ behavior: "smooth", block: "center" })
    const placeholder = document.querySelector("#simplebox-placeholder")
    if (placeholder) placeholder.click()

    const setContent = () => {
      const box = document.querySelector('#contenteditable-root[contenteditable="true"]')
      if (!box) return false
      box.focus()
      document.execCommand("insertText", false, text)
      box.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }))
      return true
    }

    if (setContent()) {
      return { filled: true, needsLogin: false, captchaDetected: false }
    }
    setTimeout(() => {
      setContent()
    }, 800)
    return { filled: false, needsLogin: false, captchaDetected: false }
  },

  // L1 Prefill Handoff ONLY: NEVER click Publish / Next / Done / Schedule.
  prefillPublish(payload = {}) {
    const queryAllDeep = (selector) => {
      const results = []
      const visited = new Set()
      const visit = (root) => {
        if (!root || !root.querySelectorAll || visited.has(root)) return
        visited.add(root)
        try {
          for (const el of root.querySelectorAll(selector)) results.push(el)
        } catch {
          // ignore
        }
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
      return results
    }

    const bodyText = (document.body?.innerText || "").slice(0, 2000)
    const captchaDetected = Boolean(
      document.querySelector('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], #captcha-form') ||
        /verify it's you|unusual traffic|not a robot/i.test(bodyText),
    )
    if (captchaDetected) {
      return { fieldsFilled: [], needsLogin: false, captchaDetected: true, fileInputFound: false }
    }

    const needsLogin = Boolean(
      location.hostname.includes("accounts.google.com") ||
        /\/signin|\/ServiceLogin/i.test(location.pathname),
    )
    if (needsLogin) {
      return { fieldsFilled: [], needsLogin: true, captchaDetected: false, fileInputFound: false }
    }

    const readText = (el) => {
      if (!el) return ""
      if (el.isContentEditable || el.getAttribute("contenteditable") === "true") {
        return (el.textContent || "").trim()
      }
      return String(el.value || "").trim()
    }

    const setInputValue = (el, val) => {
      if (!el || !val) return false
      const doc = el.ownerDocument || document
      const win = doc.defaultView || window
      const probe = val.slice(0, Math.min(8, val.length))
      el.click?.()
      el.focus()
      if (el.isContentEditable || el.getAttribute("contenteditable") === "true") {
        try {
          const sel = win.getSelection()
          const range = doc.createRange()
          range.selectNodeContents(el)
          sel?.removeAllRanges()
          sel?.addRange(range)
        } catch {
          // ignore selection errors
        }
        let ok = false
        try {
          ok = doc.execCommand("insertText", false, val)
        } catch {
          ok = false
        }
        if (!ok || !(el.textContent || "").includes(probe)) {
          try {
            const dt = new win.DataTransfer()
            dt.setData("text/plain", val)
            el.dispatchEvent(
              new win.ClipboardEvent("paste", {
                bubbles: true,
                cancelable: true,
                clipboardData: dt,
              }),
            )
          } catch {
            // ignore paste fallback errors
          }
        }
        if (!(el.textContent || "").includes(probe)) {
          el.textContent = val
        }
        el.dispatchEvent(new win.InputEvent("input", { bubbles: true, inputType: "insertText", data: val }))
        el.dispatchEvent(new win.Event("change", { bubbles: true }))
        return (el.textContent || "").includes(probe)
      }
      const proto = el.tagName === "TEXTAREA" ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set
      if (setter) setter.call(el, val)
      else el.value = val
      el.dispatchEvent(new win.Event("input", { bubbles: true }))
      el.dispatchEvent(new win.Event("change", { bubbles: true }))
      el.dispatchEvent(new win.Event("blur", { bubbles: true }))
      return String(el.value || "").includes(probe)
    }

    const title = (payload.title || "").trim()
    const body = (payload.body || "").trim()
    const tags = Array.isArray(payload.tags) ? payload.tags.map((t) => String(t).replace(/^#/, "").trim()).filter(Boolean) : []
    const tagSuffix =
      tags.length > 0 && !tags.every((t) => body.toLowerCase().includes(`#${t.toLowerCase()}`))
        ? tags.map((t) => `#${t}`).join(" ")
        : ""
    const fullBody = [body, tagSuffix].filter(Boolean).join("\n\n").trim()

    const findBoxes = () => {
      let boxes = queryAllDeep('#textbox[contenteditable="true"]')
      if (boxes.length === 0) {
        boxes = queryAllDeep('ytcp-social-suggestions-textbox [contenteditable="true"]')
      }
      const getLabel = (el) => (el.getAttribute("aria-label") || "").trim()
      const titleBox =
        boxes.find((el) => /title|标题/i.test(getLabel(el))) ||
        boxes[0] ||
        queryAllDeep('input[aria-label*="title" i]')[0] ||
        null
      const descBox =
        boxes.find((el) => el !== titleBox && /description|说明|介绍|tell viewers/i.test(getLabel(el))) ||
        boxes.find((el) => el !== titleBox) ||
        queryAllDeep('textarea[aria-label*="description" i]')[0] ||
        null
      return { titleBox, descBox }
    }

    const tryFillFields = () => {
      const filled = []
      const { titleBox, descBox } = findBoxes()

      if (title && titleBox) {
        const targetTitle = title.slice(0, 100)
        if (readText(titleBox) === targetTitle) {
          filled.push("title")
        } else if (setInputValue(titleBox, targetTitle)) {
          filled.push("title")
        }
      }

      if (fullBody && descBox) {
        const targetBody = fullBody.slice(0, 5000)
        const existingBody = readText(descBox)
        const probe = targetBody.slice(0, Math.min(20, targetBody.length))
        if (existingBody && existingBody.includes(probe)) {
          filled.push("body")
        } else if (setInputValue(descBox, targetBody)) {
          filled.push("body")
        }
      }

      if (tags.length > 0) {
        const tagInput = queryAllDeep(
          '#tags-container input#text-input, ytcp-chip-bar input#text-input, input[aria-label*="tag" i]',
        )[0]
        if (tagInput && setInputValue(tagInput, tags.join(", "))) {
          filled.push("tags")
        }
      }

      return { filled, hasDescBox: Boolean(descBox), hasTitleBox: Boolean(titleBox) }
    }

    const initial = tryFillFields()
    const fieldsFilled = initial.filled

    const wantTitle = Boolean(title)
    const wantBody = Boolean(fullBody)
    const missingField =
      (wantTitle && !fieldsFilled.includes("title")) ||
      (wantBody && (!initial.hasDescBox || !fieldsFilled.includes("body")))

    if (missingField && (wantTitle || wantBody) && !window.__rookieYtPrefillObserver) {
      let timer = null
      const cleanup = (obs) => {
        if (timer) clearTimeout(timer)
        try {
          obs.disconnect()
        } catch {
          // ignore
        }
        if (window.__rookieYtPrefillObserver === obs) {
          window.__rookieYtPrefillObserver = null
        }
      }
      const obs = new MutationObserver(() => {
        const next = tryFillFields()
        const doneTitle = !wantTitle || next.filled.includes("title")
        const doneBody = !wantBody || next.filled.includes("body")
        if (doneTitle && doneBody) {
          cleanup(obs)
        }
      })
      if (document.body) {
        obs.observe(document.body, { childList: true, subtree: true })
        window.__rookieYtPrefillObserver = obs
        timer = setTimeout(() => cleanup(obs), 60_000)
      }
    }

    const fileInputFound = queryAllDeep('input[type="file"][name="Filedata"], input[type="file"]').length > 0
    return { fieldsFilled, needsLogin: false, captchaDetected: false, fileInputFound }
  },

  extractCreatorMetrics() {
    const bodyText = (document.body?.innerText || "").slice(0, 2000)
    if (/accounts\.google\.com/i.test(location.hostname) || /\/signin/i.test(location.pathname)) {
      return { loginGate: true, captchaDetected: false, metrics: {}, posts: [] }
    }
    if (document.querySelector('iframe[src*="recaptcha"], #captcha-form') || /unusual traffic|not a robot/i.test(bodyText)) {
      return { loginGate: false, captchaDetected: true, metrics: {}, posts: [] }
    }
    const queryAllDeep = (selector, rootNode = document) => {
      const out = []
      const visit = (root) => {
        if (!root || !root.querySelectorAll) return
        try {
          for (const el of root.querySelectorAll(selector)) out.push(el)
        } catch {
          // ignore
        }
        for (const n of root.querySelectorAll("*")) {
          if (n.shadowRoot) visit(n.shadowRoot)
        }
      }
      visit(rootNode)
      return out
    }
    const parseNum = (raw) => {
      if (typeof raw === "number" && Number.isFinite(raw)) return Math.round(raw)
      const s = String(raw || "").replace(/,/g, "").replace(/\s+/g, "").trim()
      if (!s || /^[-—暂无]+$/.test(s) || /\d+:\d+/.test(s) || /^\d{4}[-/年]\d{1,2}/.test(s)) return null
      const m = s.match(/([\d.]+)([KMBwW万亿])?/i)
      if (!m) return null
      let n = parseFloat(m[1])
      const u = (m[2] || "").toLowerCase()
      if (u === "k") n *= 1e3
      else if (u === "w" || u === "万") n *= 1e4
      else if (u === "m") n *= 1e6
      else if (u === "b") n *= 1e9
      else if (u === "亿") n *= 1e8
      return Number.isFinite(n) ? Math.round(n) : null
    }
    const cleanUrl = (raw) => {
      const href = (raw || "").trim()
      if (!href || /^javascript:/i.test(href)) return undefined
      try {
        const u = href.startsWith("http") ? new URL(href) : new URL(href, "https://studio.youtube.com")
        if (u.protocol !== "https:" && u.protocol !== "http:") return undefined
        return u.href.split("#")[0]
      } catch {
        return undefined
      }
    }
    const extractLabeled = (text, labelPattern) => {
      const colonRe = new RegExp(`(?:${labelPattern})\\s*[:：]\\s*([\\d.,]+\\s*(?:[wW万kKmMbB亿])?)(?!\\s*[:：\\d])`, "i")
      const mc = text.match(colonRe)
      if (mc) return parseNum(mc[1])
      const backward = new RegExp(`([\\d.,]+\\s*(?:[wW万kKmMbB亿])?)\\s*(?:${labelPattern})`, "i")
      const m2 = text.match(backward)
      if (m2) return parseNum(m2[1])
      const forward = new RegExp(`(?:${labelPattern})\\s+([\\d.,]+\\s*(?:[wW万kKmMbB亿])?)(?!\\s*[:：\\d])`, "i")
      const m1 = text.match(forward)
      if (m1) return parseNum(m1[1])
      return null
    }

    const metrics = {}
    const subEl = queryAllDeep('#subscriber-count, [id*="subscriber"] .metric-value, .metric-value')[0]
    if (subEl?.textContent) {
      const parsed = parseNum(subEl.textContent)
      metrics.subscribers = parsed ?? subEl.textContent.trim()
    }
    for (const card of queryAllDeep("ytcp-metric-card, .metric-card, .summary-card, [class*='metric']")) {
      const label = (card.querySelector(".label, #metric-label, .metric-name")?.textContent || "").trim()
      const val = (card.querySelector(".value, #metric-total, .metric-value")?.textContent || "").trim()
      if (label && val) {
        const parsed = parseNum(val)
        metrics[label.slice(0, 60)] = parsed ?? val.slice(0, 40)
      }
    }

    const posts = []
    const seenUrls = new Set()
    const seenTitles = new Set()
    const pushPost = (entry) => {
      const title = (entry.title || "").replace(/\s+/g, " ").trim().slice(0, 200)
      const postUrl = cleanUrl(entry.postUrl || entry.url)
      if (!title && !postUrl) return
      const urlKey = postUrl ? postUrl.split("?")[0].toLowerCase() : ""
      const titleKey = title.toLowerCase()
      if ((urlKey && seenUrls.has(urlKey)) || (titleKey && seenTitles.has(titleKey))) return
      if (urlKey) seenUrls.add(urlKey)
      if (titleKey) seenTitles.add(titleKey)
      posts.push({
        title,
        postUrl,
        url: postUrl,
        views: entry.views,
        likes: entry.likes,
        bookmarks: entry.bookmarks,
        comments: entry.comments,
        shares: entry.shares,
      })
    }

    for (const row of queryAllDeep("ytcp-video-row, #video-list ytcp-video-row")) {
      const titleEl = queryAllDeep("#video-title, #video-title-link, a#video-title", row)[0]
      const title = (titleEl?.getAttribute("title") || titleEl?.textContent || "").trim()
      const linkEl = queryAllDeep('a[href*="/video/"], a#video-title-link, a#video-title', row)[0]
      const link = linkEl?.getAttribute("href") || ""
      const rowText = (row.innerText || row.textContent || "").trim()
      const viewsRaw = (queryAllDeep(".tablecell-views", row)[0]?.textContent || "").trim()
      const commentsRaw = (queryAllDeep(".tablecell-comments", row)[0]?.textContent || "").trim()
      const likesRaw = (queryAllDeep(".tablecell-likes, [aria-label*='like' i]", row)[0]?.textContent || "").trim()
      const sharesRaw = (queryAllDeep(".tablecell-shares, [aria-label*='share' i]", row)[0]?.textContent || "").trim()
      const views = parseNum(viewsRaw) ?? extractLabeled(rowText, "views?|播放[量数]?|观看[量数]?")
      const comments = parseNum(commentsRaw) ?? extractLabeled(rowText, "comments?|评论[数]?")
      const likes = parseNum(likesRaw) ?? extractLabeled(rowText, "likes?|点赞[数]?|赞")
      const shares = parseNum(sharesRaw) ?? extractLabeled(rowText, "shares?|分享[数]?|转发[数]?")
      if (title || link) {
        pushPost({
          title,
          postUrl: link,
          views: views ?? undefined,
          likes: likes ?? undefined,
          bookmarks: undefined,
          comments: comments ?? undefined,
          shares: shares ?? undefined,
        })
      }
      if (posts.length >= 30) break
    }

    if (posts.length === 0) {
      for (const card of queryAllDeep("ytcp-video-list-cell-video, [class*='video-card'], table tbody tr")) {
        const text = (card.innerText || card.textContent || "").trim()
        if (!text || text.length > 1500) continue
        const linkEl = queryAllDeep('a[href*="/video/"], a[href*="/watch?v="]', card)[0]
        const postUrl = linkEl?.getAttribute("href") || ""
        const titleEl = queryAllDeep("#video-title, [class*='title'], a[href]", card)[0]
        const title = (titleEl?.getAttribute("title") || titleEl?.textContent || "").trim()
        if (!title && !postUrl) continue
        const views = extractLabeled(text, "views?|播放[量数]?|观看[量数]?")
        const likes = extractLabeled(text, "likes?|点赞[数]?|赞")
        const comments = extractLabeled(text, "comments?|评论[数]?")
        const shares = extractLabeled(text, "shares?|分享[数]?|转发[数]?")
        pushPost({
          title,
          postUrl,
          views: views ?? undefined,
          likes: likes ?? undefined,
          bookmarks: undefined,
          comments: comments ?? undefined,
          shares: shares ?? undefined,
        })
        if (posts.length >= 30) break
      }
    }

    return { loginGate: false, captchaDetected: false, metrics, posts }
  },
}
