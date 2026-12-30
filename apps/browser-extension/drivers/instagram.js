export const instagramDriver = {
  id: "instagram",
  shortKey: "ig",
  name: "Instagram",
  region: "global",
  cookieChecks: [{ url: "https://www.instagram.com/", domain: "instagram.com" }],
  loginCookies: new Set(["sessionid", "ds_user_id"]),
  uploadUrl: "https://www.instagram.com/",
  analyticsUrl: "https://www.instagram.com/",
  supportsScout: false,
  supportsReply: false,

  // L1 Prefill Handoff ONLY: NEVER click Share / Post!
  prefillPublish(payload = {}) {
    const bodyText = (document.body?.innerText || "").slice(0, 1800)
    if (
      document.querySelector('iframe[src*="recaptcha"], iframe[src*="hcaptcha"]') ||
      /confirm it's you|suspicious login|security check/i.test(bodyText)
    ) {
      return { fieldsFilled: [], needsLogin: false, captchaDetected: true, fileInputFound: false }
    }
    if (location.pathname.includes("/accounts/login") || document.querySelector('input[name="password"]')) {
      return { fieldsFilled: [], needsLogin: true, captchaDetected: false, fileInputFound: false }
    }

    // Instagram hides its file input until the "+ Create" modal is opened.
    const findFileInput = () =>
      document.querySelector('input[type="file"][accept*="video"], input[type="file"][accept*="mp4"], input[type="file"]')

    if (!findFileInput()) {
      const candidates = Array.from(document.querySelectorAll('a, button, [role="button"], [role="link"]'))
      const createBtn = candidates.find((el) => {
        const label = (el.getAttribute("aria-label") || el.textContent || "").trim().toLowerCase()
        const svgLabel = (el.querySelector("svg")?.getAttribute("aria-label") || "").trim().toLowerCase()
        return (
          label === "create" ||
          label === "new post" ||
          label === "创建" ||
          label === "新帖子" ||
          svgLabel === "new post" ||
          svgLabel === "新帖子"
        )
      })
      if (createBtn && typeof createBtn.click === "function") {
        createBtn.click()
      }
    }

    const fieldsFilled = []
    const title = (payload.title || "").trim()
    const body = (payload.body || "").trim()
    const tags = Array.isArray(payload.tags) ? payload.tags.map((t) => String(t).replace(/^#/, "").trim()).filter(Boolean) : []
    const tagLine = tags.length > 0 && !tags.every((t) => body.includes(`#${t}`)) ? tags.map((t) => `#${t}`).join(" ") : ""
    const caption = [title && !body.startsWith(title) ? title : "", body, tagLine].filter(Boolean).join("\n\n").trim()

    const writeCaption = () => {
      if (!caption) return false
      const box = document.querySelector(
        'textarea[aria-label*="caption" i], div[contenteditable="true"][aria-label*="caption" i], div[contenteditable="true"][aria-label*="说明" i], [role="textbox"][contenteditable="true"]',
      )
      if (!box) return false
      const currentText = (box.tagName === "TEXTAREA" ? box.value : box.textContent || "").trim()
      if (currentText.length >= Math.min(20, caption.length)) return true
      box.focus()
      if (box.tagName === "TEXTAREA") {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set
        if (setter) setter.call(box, caption.slice(0, 2200))
        else box.value = caption.slice(0, 2200)
        box.dispatchEvent(new Event("input", { bubbles: true }))
        box.dispatchEvent(new Event("change", { bubbles: true }))
      } else {
        document.execCommand("insertText", false, caption.slice(0, 2200))
        box.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: caption.slice(0, 2200) }))
      }
      return true
    }

    if (writeCaption()) {
      fieldsFilled.push("body")
    } else if (caption) {
      // Disconnect any prior observer from an earlier prefill attempt so observers never stack.
      if (window.__rookieIgCaptionObserver) {
        try {
          window.__rookieIgCaptionObserver.disconnect()
        } catch {}
        window.__rookieIgCaptionObserver = null
      }
      if (window.__rookieIgCaptionTimer) {
        clearTimeout(window.__rookieIgCaptionTimer)
        window.__rookieIgCaptionTimer = null
      }
      // Watch for the Caption step after the user uploads video & clicks Next -> Next (up to 180s)
      const observer = new MutationObserver(() => {
        if (writeCaption()) {
          observer.disconnect()
          window.__rookieIgCaptionObserver = null
          if (window.__rookieIgCaptionTimer) {
            clearTimeout(window.__rookieIgCaptionTimer)
            window.__rookieIgCaptionTimer = null
          }
        }
      })
      window.__rookieIgCaptionObserver = observer
      observer.observe(document.body, { childList: true, subtree: true })
      window.__rookieIgCaptionTimer = setTimeout(() => {
        observer.disconnect()
        if (window.__rookieIgCaptionObserver === observer) {
          window.__rookieIgCaptionObserver = null
        }
        window.__rookieIgCaptionTimer = null
      }, 180_000)
    }

    const fileInputFound = Boolean(findFileInput())
    return { fieldsFilled, needsLogin: false, captchaDetected: false, fileInputFound }
  },
}
