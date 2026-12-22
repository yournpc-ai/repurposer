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

  // L1 Prefill Handoff ONLY: NEVER click Share!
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

    const fieldsFilled = []
    const title = (payload.title || "").trim()
    const body = (payload.body || "").trim()
    const tags = Array.isArray(payload.tags) ? payload.tags.map((t) => String(t).replace(/^#/, "").trim()).filter(Boolean) : []
    const tagLine = tags.length > 0 && !tags.every((t) => body.includes(`#${t}`)) ? tags.map((t) => `#${t}`).join(" ") : ""
    const caption = [title && !body.startsWith(title) ? title : "", body, tagLine].filter(Boolean).join("\n\n").trim()

    if (caption) {
      const box = document.querySelector(
        'textarea[aria-label*="caption" i], div[contenteditable="true"][aria-label*="caption" i], [role="textbox"][contenteditable="true"]',
      )
      if (box) {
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
        fieldsFilled.push("body")
      }
    }

    const fileInputFound = Boolean(document.querySelector('input[type="file"][accept*="video"], input[type="file"]'))
    return { fieldsFilled, needsLogin: false, captchaDetected: false, fileInputFound }
  },
}
