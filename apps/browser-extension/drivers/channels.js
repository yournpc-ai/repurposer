export const channelsDriver = {
  id: "channels",
  shortKey: "wx",
  name: "微信视频号",
  region: "cn",
  cookieChecks: [{ url: "https://channels.weixin.qq.com/", domain: "channels.weixin.qq.com" }],
  loginCookies: new Set(["sessionid", "wxuin", "finder_raw", "ticket"]),
  uploadUrl: "https://channels.weixin.qq.com/platform/post/create",
  analyticsUrl: "https://channels.weixin.qq.com/platform/statistic/post",
  supportsScout: false,
  supportsReply: false,

  // L1 Prefill Handoff ONLY: NEVER click 发表!
  prefillPublish(payload = {}) {
    const queryAllDeep = (selector) => {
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
      visit(document)
      return out
    }

    const bodyText = (document.body?.innerText || "").slice(0, 1500)
    if (/安全验证|拖动滑块|人机验证/.test(bodyText)) {
      return { fieldsFilled: [], needsLogin: false, captchaDetected: true, fileInputFound: false }
    }
    const needsLogin = Boolean(
      location.pathname.includes("/login") ||
        queryAllDeep(".login-qrcode, [class*='login-content'] img").length > 0,
    )
    if (needsLogin) {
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
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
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
      const shortTitle = queryAllDeep('input[placeholder*="短标题"], input[placeholder*="标题"]')[0]
      if (shortTitle && setValue(shortTitle, title.slice(0, 16))) fieldsFilled.push("title")
    }

    const tagSuffix = tags.length > 0 && !tags.every((t) => body.includes(`#${t}`)) ? tags.map((t) => `#${t}`).join(" ") : ""
    const fullBody = [body, tagSuffix].filter(Boolean).join("\n").trim()
    if (fullBody) {
      const desc = queryAllDeep('.input-editor[contenteditable="true"], [contenteditable="true"][data-placeholder*="描述"], [contenteditable="true"][data-placeholder*="添加描述"]')[0]
      if (desc && setValue(desc, fullBody.slice(0, 1000))) fieldsFilled.push("body")
    }

    const fileInputFound = queryAllDeep('input[type="file"][accept*="video"], input[type="file"]').length > 0
    return { fieldsFilled, needsLogin: false, captchaDetected: false, fileInputFound }
  },

  extractCreatorMetrics() {
    if (location.pathname.includes("/login")) {
      return { loginGate: true, captchaDetected: false, metrics: {}, posts: [] }
    }
    const metrics = {}
    for (const item of document.querySelectorAll(".data-item, .stat-item, [class*='metric']")) {
      const label = (item.querySelector(".label, .name, .title")?.textContent || "").trim()
      const val = (item.querySelector(".value, .count, .num")?.textContent || "").trim()
      if (label && val && label !== val) metrics[label.slice(0, 40)] = val.slice(0, 40)
    }
    return { loginGate: false, captchaDetected: false, metrics, posts: [] }
  },
}
