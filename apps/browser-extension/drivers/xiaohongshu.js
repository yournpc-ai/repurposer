export const xiaohongshuDriver = {
  id: "xiaohongshu",
  shortKey: "xhs",
  name: "小红书",
  region: "cn",
  cookieChecks: [
    { url: "https://www.xiaohongshu.com/", domain: "xiaohongshu.com" },
    { url: "https://creator.xiaohongshu.com/", domain: "xiaohongshu.com" },
  ],
  loginCookies: new Set([
    "web_session",
    "customer-sso-sid",
    "access-token-creator.xiaohongshu.com",
    "x-user-id-creator.xiaohongshu.com",
    "galaxy_creator_session_id",
  ]),
  uploadUrl: "https://creator.xiaohongshu.com/publish/publish",
  analyticsUrl: "https://creator.xiaohongshu.com/statistics/data-analysis",
  supportsScout: true,
  supportsReply: true,

  buildSearchUrl(query) {
    const q = (query || "").trim() || "AI视频剪辑"
    return `https://www.xiaohongshu.com/search_result?keyword=${encodeURIComponent(q)}&source=web_search_result_notes`
  },

  extractSearchItems(limit = 8) {
    const bodyText = (document.body?.innerText || "").slice(0, 1800)
    const captchaDetected = Boolean(
      document.querySelector('.red-captcha, .captcha-container, [class*="captcha-modal"], iframe[src*="captcha"]') ||
        /请完成安全验证|拖动滑块|人机验证|滑动验证/.test(bodyText),
    )
    if (captchaDetected) return { loginGate: false, captchaDetected: true, items: [] }

    const loginGate = Boolean(
      document.querySelector('.login-container, [class*="login-modal"] input[type="tel"], .qrcode-img') &&
        document.querySelectorAll("section.note-item, .note-item").length === 0,
    )
    const out = []
    const seen = new Set()
    for (const card of document.querySelectorAll("section.note-item, .note-item")) {
      const link = card.querySelector('a.cover, a[href*="/explore/"], a[href*="/search_result/"]')
      const href = link?.getAttribute("href") || ""
      const fullUrl = href
        ? (href.startsWith("http") ? href : `https://www.xiaohongshu.com${href}`)
        : ""
      if (!fullUrl || seen.has(fullUrl)) continue
      seen.add(fullUrl)
      const title = (
        card.querySelector(".title span, a.title, .footer .title")?.textContent ||
        link?.getAttribute("title") ||
        ""
      ).trim()
      const author = (card.querySelector(".author .name, .author-wrapper .name")?.textContent || "").trim()
      const count = (card.querySelector(".like-wrapper .count, .count")?.textContent || "").trim()
      if (title || author) {
        out.push({
          platform: "xiaohongshu",
          title: (title || author).slice(0, 200),
          author: author.slice(0, 100),
          url: fullUrl,
          snippet: title.slice(0, 320),
          metricsText: count ? `${count} 赞` : "",
        })
      }
      if (out.length >= limit) break
    }
    return { loginGate, captchaDetected: false, items: out }
  },

  extractProfilePosts(limit = 12) {
    const bodyText = (document.body?.innerText || "").slice(0, 1800)
    const captchaDetected = Boolean(
      document.querySelector('.red-captcha, .captcha-container, iframe[src*="captcha"]') ||
        /请完成安全验证|拖动滑块|人机验证/.test(bodyText),
    )
    if (captchaDetected) return { loginGate: false, captchaDetected: true, items: [] }

    const profileName = (document.querySelector(".user-name, .info .name")?.textContent || "").trim()
    const out = []
    const seen = new Set()
    for (const card of document.querySelectorAll("section.note-item, .note-item")) {
      const link = card.querySelector('a.cover, a[href*="/explore/"], a[href*="/user/profile/"]')
      const href = link?.getAttribute("href") || ""
      if (!href) continue
      const fullUrl = href.startsWith("http") ? href : `https://www.xiaohongshu.com${href}`
      if (seen.has(fullUrl)) continue
      seen.add(fullUrl)
      const title = (card.querySelector(".title span, .title")?.textContent || "").trim()
      const likes = (card.querySelector(".like-wrapper .count, .count")?.textContent || "").trim()
      if (title) {
        out.push({
          platform: "xiaohongshu",
          title: title.slice(0, 200),
          author: profileName.slice(0, 100),
          url: fullUrl,
          metricsText: likes ? `${likes} 赞` : "",
        })
      }
      if (out.length >= limit) break
    }
    return { loginGate: false, captchaDetected: false, items: out }
  },

  prefillReply(text) {
    const bodyText = (document.body?.innerText || "").slice(0, 1500)
    if (
      document.querySelector('.red-captcha, .captcha-container, iframe[src*="captcha"]') ||
      /请完成安全验证|拖动滑块/.test(bodyText)
    ) {
      return { filled: false, needsLogin: false, captchaDetected: true }
    }
    if (document.querySelector(".login-container .qrcode-img")) {
      return { filled: false, needsLogin: true, captchaDetected: false }
    }
    const engageBar = document.querySelector(".engage-bar, .input-box")
    if (engageBar) engageBar.scrollIntoView({ behavior: "smooth", block: "center" })

    const box = document.querySelector(
      '#content-textarea[contenteditable="true"], p#content-textarea, .comment-input textarea, .input-box [contenteditable="true"], [contenteditable="true"].content-input',
    )
    if (!box) return { filled: false, needsLogin: false, captchaDetected: false }
    box.click()
    box.focus()
    if (box.tagName === "TEXTAREA" || box.tagName === "INPUT") {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set
      if (setter) setter.call(box, text)
      else box.value = text
      box.dispatchEvent(new Event("input", { bubbles: true }))
      box.dispatchEvent(new Event("change", { bubbles: true }))
    } else {
      document.execCommand("insertText", false, text)
      box.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }))
    }
    return { filled: true, needsLogin: false, captchaDetected: false }
  },

  // L1 Prefill Handoff ONLY: NEVER click 发布 / 提交 button!
  prefillPublish(payload = {}) {
    const bodyText = (document.body?.innerText || "").slice(0, 2000)
    const captchaDetected = Boolean(
      document.querySelector('.red-captcha, .captcha-container, [class*="captcha-modal"], iframe[src*="captcha"]') ||
        /请完成安全验证|拖动滑块|人机验证|滑动验证/.test(bodyText),
    )
    if (captchaDetected) {
      return { fieldsFilled: [], needsLogin: false, captchaDetected: true, fileInputFound: false }
    }
    const needsLogin = Boolean(
      location.pathname.includes("/login") ||
        document.querySelector('.login-box, .login-container, .qrcode-wrapper'),
    )
    if (needsLogin) {
      return { fieldsFilled: [], needsLogin: true, captchaDetected: false, fileInputFound: false }
    }

    const setValue = (el, val) => {
      if (!el || !val) return false
      el.focus()
      if (el.isContentEditable || el.getAttribute("contenteditable") === "true") {
        const sel = window.getSelection()
        const range = document.createRange()
        range.selectNodeContents(el)
        sel?.removeAllRanges()
        sel?.addRange(range)
        const ok = document.execCommand("insertText", false, val)
        if (!ok || !(el.textContent || "").includes(val.slice(0, 6))) {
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
      const titleInput = document.querySelector(
        'input.d-text[placeholder*="标题"], input[placeholder*="填写标题"], input[placeholder*="标题"], input[maxlength="20"]',
      )
      if (titleInput && setValue(titleInput, title.slice(0, 20))) {
        fieldsFilled.push("title")
      }
    }

    const tagSuffix = tags.length > 0 && !tags.every((t) => body.includes(`#${t}`)) ? tags.map((t) => `#${t}`).join(" ") : ""
    const fullBody = [body, tagSuffix].filter(Boolean).join("\n\n").trim()
    if (fullBody) {
      const editor = document.querySelector(
        '.tiptap.ProseMirror[contenteditable="true"], #post-textarea[contenteditable="true"], [contenteditable="true"][data-placeholder*="正文"], [contenteditable="true"][data-placeholder*="描述"], .ql-editor[contenteditable="true"], .post-content [contenteditable="true"]',
      )
      if (editor && setValue(editor, fullBody.slice(0, 1000))) {
        fieldsFilled.push("body")
      }
    }

    const fileInputFound = Boolean(
      document.querySelector('input.upload-input[type="file"], input[type="file"][accept*="video"], input[type="file"]'),
    )
    return { fieldsFilled, needsLogin: false, captchaDetected: false, fileInputFound }
  },

  extractCreatorMetrics() {
    const bodyText = (document.body?.innerText || "").slice(0, 2000)
    if (location.pathname.includes("/login") || document.querySelector(".login-box")) {
      return { loginGate: true, captchaDetected: false, metrics: {}, posts: [] }
    }
    if (
      document.querySelector('.red-captcha, .captcha-container, iframe[src*="captcha"]') ||
      /请完成安全验证|拖动滑块/.test(bodyText)
    ) {
      return { loginGate: false, captchaDetected: true, metrics: {}, posts: [] }
    }
    const parseNum = (raw) => {
      const s = (raw || "").replace(/,/g, "").trim()
      const m = s.match(/([\d.]+)\s*(w|W|万|k|K|亿)?/)
      if (!m) return null
      let n = parseFloat(m[1])
      const u = (m[2] || "").toLowerCase()
      if (u === "k") n *= 1e3
      else if (u === "w" || u === "万") n *= 1e4
      else if (u === "亿") n *= 1e8
      return Number.isFinite(n) ? Math.round(n) : null
    }
    const metrics = {}
    for (const card of document.querySelectorAll('.data-card, .metric-item, .overview-item, [class*="data-item"], [class*="stat-card"]')) {
      const label = (card.querySelector('.label, .title, .name, [class*="label"], [class*="title"]')?.textContent || "").trim()
      const val = (card.querySelector('.value, .num, .number, [class*="num"], [class*="value"]')?.textContent || "").trim()
      if (label && val && label !== val) {
        const parsed = parseNum(val)
        metrics[label.slice(0, 40)] = parsed ?? val.slice(0, 40)
      }
    }
    const posts = []
    for (const row of document.querySelectorAll("table tbody tr, .note-row, [class*='note-item']")) {
      const title = (row.querySelector(".title, td:first-child")?.textContent || "").trim()
      const cells = Array.from(row.querySelectorAll("td")).map((td) => (td.textContent || "").trim())
      if (title && cells.length >= 2) {
        posts.push({
          title: title.slice(0, 160),
          views: parseNum(cells[1]) ?? undefined,
          likes: parseNum(cells[2]) ?? undefined,
          comments: parseNum(cells[3]) ?? undefined,
        })
      }
      if (posts.length >= 20) break
    }
    return { loginGate: false, captchaDetected: false, metrics, posts }
  },
}
