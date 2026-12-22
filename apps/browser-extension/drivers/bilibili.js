export const bilibiliDriver = {
  id: "bilibili",
  shortKey: "bili",
  name: "B站",
  region: "cn",
  cookieChecks: [
    { url: "https://www.bilibili.com/", domain: "bilibili.com" },
    { url: "https://member.bilibili.com/", domain: "bilibili.com" },
  ],
  loginCookies: new Set(["SESSDATA", "DedeUserID"]),
  uploadUrl: "https://member.bilibili.com/platform/upload/video/frame",
  analyticsUrl: "https://member.bilibili.com/platform/data-up/index",
  supportsScout: true,
  supportsReply: true,

  buildSearchUrl(query) {
    const q = (query || "").trim() || "AI视频剪辑"
    return `https://search.bilibili.com/all?keyword=${encodeURIComponent(q)}`
  },

  extractSearchItems(limit = 8) {
    const bodyText = (document.body?.innerText || "").slice(0, 1500)
    if (
      document.querySelector('.geetest_panel, .geetest_widget, .bili-captcha, iframe[src*="captcha"]') ||
      /请完成验证|拖动滑块|人机验证/.test(bodyText)
    ) {
      return { loginGate: false, captchaDetected: true, items: [] }
    }
    const out = []
    const seen = new Set()
    for (const card of document.querySelectorAll(".bili-video-card")) {
      const link = card.querySelector('a[href*="/video/"]')
      const href = link?.getAttribute("href") || ""
      if (!href) continue
      const fullUrl = href.startsWith("//")
        ? `https:${href.split("?")[0]}`
        : href.startsWith("http")
          ? href.split("?")[0]
          : `https://www.bilibili.com${href.split("?")[0]}`
      if (seen.has(fullUrl)) continue
      seen.add(fullUrl)
      const title = (card.querySelector(".bili-video-card__info--tit")?.textContent || link?.getAttribute("title") || "").trim()
      const author = (card.querySelector(".bili-video-card__info--author")?.textContent || "").trim()
      const date = (card.querySelector(".bili-video-card__info--date")?.textContent || "").replace(/^·\s*/, "").trim()
      const views = (card.querySelector(".bili-video-card__stats--item span")?.textContent || "").trim()
      if (title) {
        out.push({
          platform: "bilibili",
          title: title.slice(0, 200),
          author: author.slice(0, 100),
          url: fullUrl,
          snippet: title.slice(0, 320),
          publishedText: date,
          metricsText: views ? `${views} 播放` : "",
        })
      }
      if (out.length >= limit) break
    }
    return { loginGate: false, captchaDetected: false, items: out }
  },

  extractProfilePosts(limit = 12) {
    if (document.querySelector('.geetest_panel, .geetest_widget')) {
      return { loginGate: false, captchaDetected: true, items: [] }
    }
    const author = (document.querySelector("#h-name, .nickname")?.textContent || "").trim()
    const out = []
    const seen = new Set()
    for (const card of document.querySelectorAll(".small-item, .list-item, .bili-video-card")) {
      const link = card.querySelector('a[href*="/video/"]')
      const href = link?.getAttribute("href") || ""
      if (!href) continue
      const fullUrl = href.startsWith("//")
        ? `https:${href.split("?")[0]}`
        : href.startsWith("http")
          ? href.split("?")[0]
          : `https://www.bilibili.com${href.split("?")[0]}`
      if (seen.has(fullUrl)) continue
      seen.add(fullUrl)
      const title = (card.querySelector(".title, .bili-video-card__info--tit")?.textContent || link?.getAttribute("title") || "").trim()
      const views = (card.querySelector(".play span, .bili-video-card__stats--item span")?.textContent || "").trim()
      if (title) {
        out.push({
          platform: "bilibili",
          title: title.slice(0, 200),
          author: author.slice(0, 100),
          url: fullUrl,
          metricsText: views ? `${views} 播放` : "",
        })
      }
      if (out.length >= limit) break
    }
    return { loginGate: false, captchaDetected: false, items: out }
  },

  prefillReply(text) {
    if (document.querySelector('.geetest_panel, .geetest_widget')) {
      return { filled: false, needsLogin: false, captchaDetected: true }
    }
    const box = document.querySelector("textarea.reply-box-textarea, textarea[placeholder*='评论']")
    if (!box) return { filled: false, needsLogin: false, captchaDetected: false }
    box.scrollIntoView({ behavior: "smooth", block: "center" })
    box.focus()
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set
    if (setter) setter.call(box, text)
    else box.value = text
    box.dispatchEvent(new Event("input", { bubbles: true }))
    box.dispatchEvent(new Event("change", { bubbles: true }))
    return { filled: true, needsLogin: false, captchaDetected: false }
  },

  // L1 Prefill Handoff ONLY: NEVER click 立即投稿!
  prefillPublish(payload = {}) {
    const bodyText = (document.body?.innerText || "").slice(0, 2000)
    if (
      document.querySelector('.geetest_panel, .geetest_widget, iframe[src*="captcha"]') ||
      /请完成验证|拖动滑块|人机验证/.test(bodyText)
    ) {
      return { fieldsFilled: [], needsLogin: false, captchaDetected: true, fileInputFound: false }
    }
    if (location.hostname.includes("passport.bilibili.com") || location.pathname.includes("/login")) {
      return { fieldsFilled: [], needsLogin: true, captchaDetected: false, fileInputFound: false }
    }

    const setValue = (el, val) => {
      if (!el || !val) return false
      el.focus()
      if (el.isContentEditable || el.getAttribute("contenteditable") === "true") {
        const ok = document.execCommand("insertText", false, val)
        if (!ok || !(el.textContent || "").includes(val.slice(0, 6))) el.textContent = val
        el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: val }))
        return true
      }
      const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set
      if (setter) setter.call(el, val)
      else el.value = val
      el.dispatchEvent(new Event("input", { bubbles: true }))
      el.dispatchEvent(new Event("change", { bubbles: true }))
      return true
    }

    const fieldsFilled = []
    const title = (payload.title || "").trim()
    const body = (payload.body || "").trim()
    const tags = Array.isArray(payload.tags) ? payload.tags.map((t) => String(t).replace(/^#/, "").trim()).filter(Boolean) : []

    if (title) {
      const titleInput = document.querySelector('input[placeholder*="标题"], input[maxlength="80"]')
      if (titleInput && setValue(titleInput, title.slice(0, 80))) fieldsFilled.push("title")
    }
    if (body) {
      const descEl = document.querySelector('.ql-editor[contenteditable="true"], textarea[placeholder*="简介"], textarea[placeholder*="描述"]')
      if (descEl && setValue(descEl, body.slice(0, 2000))) fieldsFilled.push("body")
    }
    if (tags.length > 0) {
      const tagInput = document.querySelector('input[placeholder*="按回车键Enter创建标签"], input[placeholder*="标签"]')
      if (tagInput) {
        setValue(tagInput, tags[0])
        fieldsFilled.push("tags")
      }
    }

    const fileInputFound = Boolean(document.querySelector('input[type="file"][accept*="mp4"], input[type="file"][accept*="video"], input[type="file"]'))
    return { fieldsFilled, needsLogin: false, captchaDetected: false, fileInputFound }
  },

  extractCreatorMetrics() {
    if (location.hostname.includes("passport.bilibili.com")) {
      return { loginGate: true, captchaDetected: false, metrics: {}, posts: [] }
    }
    if (document.querySelector('.geetest_panel, .geetest_widget')) {
      return { loginGate: false, captchaDetected: true, metrics: {}, posts: [] }
    }
    const metrics = {}
    for (const card of document.querySelectorAll(".data-card, .overview-card, [class*='data-item']")) {
      const label = (card.querySelector(".title, .label, .name")?.textContent || "").trim()
      const val = (card.querySelector(".value, .count, .num")?.textContent || "").trim()
      if (label && val && label !== val) metrics[label.slice(0, 40)] = val.slice(0, 40)
    }
    return { loginGate: false, captchaDetected: false, metrics, posts: [] }
  },
}
