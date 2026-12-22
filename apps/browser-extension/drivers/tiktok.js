export const tiktokDriver = {
  id: "tiktok",
  shortKey: "tt",
  name: "TikTok",
  region: "global",
  cookieChecks: [{ url: "https://www.tiktok.com/", domain: "tiktok.com" }],
  loginCookies: new Set(["sessionid", "sessionid_ss", "sid_tt", "uid_tt"]),
  uploadUrl: "https://www.tiktok.com/tiktokstudio/upload",
  analyticsUrl: "https://www.tiktok.com/tiktokstudio/analytics",
  supportsScout: false,
  supportsReply: false,

  // L1 Prefill Handoff ONLY: NEVER click Post!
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

    const bodyText = (document.body?.innerText || "").slice(0, 1800)
    if (
      document.querySelector('#captcha-verify-container-main-page, .captcha_verify_container, [class*="captcha-verify"]') ||
      /verify to continue|drag the slider|puzzle/i.test(bodyText)
    ) {
      return { fieldsFilled: [], needsLogin: false, captchaDetected: true, fileInputFound: false }
    }
    if (location.pathname.includes("/login")) {
      return { fieldsFilled: [], needsLogin: true, captchaDetected: false, fileInputFound: false }
    }

    const fieldsFilled = []
    const title = (payload.title || "").trim()
    const body = (payload.body || "").trim()
    const tags = Array.isArray(payload.tags) ? payload.tags.map((t) => String(t).replace(/^#/, "").trim()).filter(Boolean) : []
    const tagLine = tags.length > 0 && !tags.every((t) => body.includes(`#${t}`)) ? tags.map((t) => `#${t}`).join(" ") : ""
    const caption = [title && !body.startsWith(title) ? title : "", body, tagLine].filter(Boolean).join(" ").trim()

    if (caption) {
      const editor = queryAllDeep('.public-DraftEditor-content[contenteditable="true"], [contenteditable="true"][role="textbox"], [contenteditable="true"]')[0]
      if (editor) {
        editor.focus()
        const sel = window.getSelection()
        const range = document.createRange()
        range.selectNodeContents(editor)
        sel?.removeAllRanges()
        sel?.addRange(range)
        const ok = document.execCommand("insertText", false, caption.slice(0, 2200))
        if (!ok || !(editor.textContent || "").includes(caption.slice(0, 6))) {
          editor.textContent = caption.slice(0, 2200)
        }
        editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: caption.slice(0, 2200) }))
        fieldsFilled.push("body")
      }
    }

    const fileInputFound = queryAllDeep('input[type="file"][accept*="video"], input[type="file"]').length > 0
    return { fieldsFilled, needsLogin: false, captchaDetected: false, fileInputFound }
  },

  extractCreatorMetrics() {
    if (location.pathname.includes("/login")) {
      return { loginGate: true, captchaDetected: false, metrics: {}, posts: [] }
    }
    if (document.querySelector('#captcha-verify-container-main-page, .captcha_verify_container')) {
      return { loginGate: false, captchaDetected: true, metrics: {}, posts: [] }
    }
    const metrics = {}
    for (const card of document.querySelectorAll('[class*="metric"], [class*="overview-card"]')) {
      const label = (card.querySelector('[class*="title"], [class*="label"]')?.textContent || "").trim()
      const val = (card.querySelector('[class*="value"], [class*="num"]')?.textContent || "").trim()
      if (label && val && label !== val) metrics[label.slice(0, 40)] = val.slice(0, 40)
    }
    return { loginGate: false, captchaDetected: false, metrics, posts: [] }
  },
}
