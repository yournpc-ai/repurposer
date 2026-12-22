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
      const visit = (root) => {
        if (!root || !root.querySelectorAll) return
        try {
          for (const el of root.querySelectorAll(selector)) results.push(el)
        } catch {
          // ignore
        }
        const nodes = root.querySelectorAll("*")
        for (const n of nodes) {
          if (n.shadowRoot) visit(n.shadowRoot)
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

    const setInputValue = (el, val) => {
      if (!el || !val) return false
      el.focus()
      if (el.isContentEditable || el.getAttribute("contenteditable") === "true") {
        const sel = window.getSelection()
        const range = document.createRange()
        range.selectNodeContents(el)
        sel?.removeAllRanges()
        sel?.addRange(range)
        const ok = document.execCommand("insertText", false, val)
        if (!ok || !(el.textContent || "").includes(val.slice(0, 8))) {
          el.textContent = val
        }
        el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: val }))
        el.dispatchEvent(new Event("change", { bubbles: true }))
        return true
      }
      const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set
      if (setter) setter.call(el, val)
      else el.value = val
      el.dispatchEvent(new Event("input", { bubbles: true }))
      el.dispatchEvent(new Event("change", { bubbles: true }))
      el.dispatchEvent(new Event("blur", { bubbles: true }))
      return true
    }

    const fieldsFilled = []
    const title = (payload.title || "").trim()
    const body = (payload.body || "").trim()
    const tags = Array.isArray(payload.tags) ? payload.tags.map((t) => String(t).replace(/^#/, "").trim()).filter(Boolean) : []

    if (title) {
      const titleBox = queryAllDeep(
        '#title-textarea #textbox[contenteditable="true"], ytcp-social-suggestions-textbox#title-textarea [contenteditable="true"], input[aria-label*="title" i]',
      )[0]
      if (titleBox && setInputValue(titleBox, title.slice(0, 100))) {
        fieldsFilled.push("title")
      }
    }

    const fullBody = [
      body,
      tags.length > 0 && !tags.every((t) => body.includes(`#${t}`)) ? tags.map((t) => `#${t}`).join(" ") : "",
    ]
      .filter(Boolean)
      .join("\n\n")
      .trim()

    if (fullBody) {
      const descBox = queryAllDeep(
        '#description-textarea #textbox[contenteditable="true"], ytcp-social-suggestions-textbox#description-textarea [contenteditable="true"], textarea[aria-label*="description" i]',
      )[0]
      if (descBox && setInputValue(descBox, fullBody.slice(0, 5000))) {
        fieldsFilled.push("body")
      }
    }

    if (tags.length > 0) {
      const tagInput = queryAllDeep(
        '#tags-container input#text-input, ytcp-chip-bar input#text-input, input[aria-label*="tag" i]',
      )[0]
      if (tagInput) {
        setInputValue(tagInput, tags.join(", "))
        fieldsFilled.push("tags")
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
    if (document.querySelector('iframe[src*="recaptcha"], #captcha-form')) {
      return { loginGate: false, captchaDetected: true, metrics: {}, posts: [] }
    }
    const metrics = {}
    const parseNum = (raw) => {
      const s = (raw || "").replace(/,/g, "").trim()
      const m = s.match(/([\d.]+)\s*([KMB万亿])?/i)
      if (!m) return null
      let n = parseFloat(m[1])
      const u = (m[2] || "").toUpperCase()
      if (u === "K") n *= 1e3
      else if (u === "M") n *= 1e6
      else if (u === "B") n *= 1e9
      else if (u === "万") n *= 1e4
      else if (u === "亿") n *= 1e8
      return Number.isFinite(n) ? Math.round(n) : null
    }
    const subEl = document.querySelector('#subscriber-count, [id*="subscriber"] .metric-value, .metric-value')
    if (subEl?.textContent) {
      const parsed = parseNum(subEl.textContent)
      metrics.subscribers = parsed ?? subEl.textContent.trim()
    }
    for (const card of document.querySelectorAll("ytcp-metric-card, .metric-card, .summary-card, [class*='metric']")) {
      const label = (card.querySelector(".label, #metric-label, .metric-name")?.textContent || "").trim()
      const val = (card.querySelector(".value, #metric-total, .metric-value")?.textContent || "").trim()
      if (label && val) {
        const parsed = parseNum(val)
        metrics[label.slice(0, 60)] = parsed ?? val.slice(0, 40)
      }
    }
    const posts = []
    for (const row of document.querySelectorAll("ytcp-video-row, #video-list ytcp-video-row")) {
      const title = (row.querySelector("#video-title")?.textContent || "").trim()
      const link = row.querySelector('a[href*="/video/"]')?.getAttribute("href") || ""
      const viewsRaw = (row.querySelector(".tablecell-views")?.textContent || "").trim()
      const commentsRaw = (row.querySelector(".tablecell-comments")?.textContent || "").trim()
      if (title) {
        posts.push({
          title: title.slice(0, 200),
          url: link ? (link.startsWith("http") ? link : "https://studio.youtube.com" + link) : undefined,
          views: parseNum(viewsRaw) ?? undefined,
          comments: parseNum(commentsRaw) ?? undefined,
        })
      }
      if (posts.length >= 20) break
    }
    return { loginGate: false, captchaDetected: false, metrics, posts }
  },
}
