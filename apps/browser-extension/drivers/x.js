export const xDriver = {
  id: "x",
  shortKey: "x",
  name: "X (Twitter)",
  region: "global",
  cookieChecks: [
    { url: "https://x.com/", domain: "x.com" },
    { url: "https://twitter.com/", domain: "twitter.com" },
  ],
  loginCookies: new Set(["auth_token", "twid"]),
  uploadUrl: "https://x.com/compose/post",
  analyticsUrl: "https://x.com/i/account_analytics",
  supportsScout: true,
  supportsReply: true,

  buildSearchUrl(query) {
    const q = (query || "").trim() || "AI video editor"
    const p = new URLSearchParams({ q, src: "typed_query", f: "live" })
    return `https://x.com/search?${p.toString()}`
  },

  extractSearchItems(limit = 8) {
    const captchaDetected = Boolean(
      document.querySelector('iframe[src*="arkose"], iframe[src*="funcaptcha"], iframe[src*="turnstile"], iframe[src*="recaptcha"]') ||
        /authenticate your account|are you a robot|human verification/i.test((document.body?.innerText || "").slice(0, 1500)),
    )
    if (captchaDetected) return { loginGate: false, captchaDetected: true, items: [] }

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
    return { loginGate, captchaDetected: false, items: out }
  },

  extractProfilePosts(limit = 12) {
    const captchaDetected = Boolean(
      document.querySelector('iframe[src*="arkose"], iframe[src*="funcaptcha"], iframe[src*="turnstile"]'),
    )
    if (captchaDetected) return { loginGate: false, captchaDetected: true, items: [] }

    const loginGate = Boolean(
      location.pathname.startsWith("/i/flow/login") || location.pathname.startsWith("/login"),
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
      const author = (art.querySelector('[data-testid="User-Name"]')?.textContent || "").replace(/\s+/g, " ").trim()
      const publishedText = (timeEl?.getAttribute("datetime") || timeEl?.textContent || "").trim()
      const replyLabel = art.querySelector('[data-testid="reply"]')?.getAttribute("aria-label") || ""
      const likeLabel = art.querySelector('[data-testid="like"]')?.getAttribute("aria-label") || ""
      const viewsText = (art.querySelector('a[href$="/analytics"]')?.getAttribute("aria-label") || "").trim()
      if (text) {
        out.push({
          platform: "x",
          title: text.slice(0, 120),
          author: author.slice(0, 120),
          url: fullUrl,
          snippet: text.slice(0, 400),
          publishedText,
          metricsText: [viewsText, likeLabel, replyLabel].filter(Boolean).join(" · ").slice(0, 160),
        })
      }
      if (out.length >= limit) break
    }
    return { loginGate, captchaDetected: false, items: out }
  },

  prefillReply(text) {
    const captchaDetected = Boolean(
      document.querySelector('iframe[src*="arkose"], iframe[src*="turnstile"]'),
    )
    if (captchaDetected) return { filled: false, needsLogin: false, captchaDetected: true }
    const loginGate = Boolean(location.pathname.startsWith("/i/flow/login") || document.querySelector('[data-testid="loginButton"]'))
    if (loginGate) return { filled: false, needsLogin: true, captchaDetected: false }

    const box = document.querySelector('[data-testid="tweetTextarea_0"][contenteditable="true"]')
    if (!box) return { filled: false, needsLogin: false, captchaDetected: false }
    box.scrollIntoView({ behavior: "smooth", block: "center" })
    box.focus()
    document.execCommand("insertText", false, text)
    box.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }))
    return { filled: true, needsLogin: false, captchaDetected: false }
  },

  // L1 Prefill Handoff ONLY: NEVER click tweetButton / tweetButtonInline.
  prefillPublish(payload = {}) {
    const captchaDetected = Boolean(
      document.querySelector('iframe[src*="arkose"], iframe[src*="funcaptcha"], iframe[src*="turnstile"], iframe[src*="recaptcha"]'),
    )
    if (captchaDetected) {
      return { fieldsFilled: [], needsLogin: false, captchaDetected: true, fileInputFound: false }
    }
    const needsLogin = Boolean(
      location.pathname.startsWith("/i/flow/login") ||
        location.pathname.startsWith("/login") ||
        document.querySelector('[data-testid="loginButton"]'),
    )
    if (needsLogin) {
      return { fieldsFilled: [], needsLogin: true, captchaDetected: false, fileInputFound: false }
    }

    const fieldsFilled = []
    const title = (payload.title || "").trim()
    const body = (payload.body || "").trim()
    const tags = Array.isArray(payload.tags) ? payload.tags.map((t) => String(t).replace(/^#/, "").trim()).filter(Boolean) : []
    const tagLine = tags.length > 0 && !tags.every((t) => body.includes(`#${t}`)) ? tags.map((t) => `#${t}`).join(" ") : ""
    const composed = [title && !body.startsWith(title) ? title : "", body, tagLine].filter(Boolean).join("\n\n").trim()

    if (composed) {
      // Prioritize the open compose modal dialog over the background timeline composer.
      const box =
        document.querySelector('[role="dialog"] [data-testid="tweetTextarea_0"] [contenteditable="true"]') ||
        document.querySelector('[role="dialog"] [data-testid="tweetTextarea_0"][contenteditable="true"]') ||
        document.querySelector('[role="dialog"] [role="textbox"][contenteditable="true"]') ||
        document.querySelector('[role="dialog"] [role="textbox"][data-testid*="tweetTextarea"]') ||
        document.querySelector('[data-testid="tweetTextarea_0"] [contenteditable="true"]') ||
        document.querySelector('[data-testid="tweetTextarea_0"][contenteditable="true"]') ||
        document.querySelector('[role="textbox"][data-testid*="tweetTextarea"]')
      if (box) {
        const existing = (box.textContent || "").trim()
        const probe = composed.slice(0, Math.min(8, composed.length))
        if (existing && (existing.includes(probe) || existing.length >= Math.min(20, composed.length))) {
          fieldsFilled.push("body")
        } else {
          box.click()
          box.focus()
          try {
            const sel = window.getSelection()
            const range = document.createRange()
            range.selectNodeContents(box)
            range.collapse(false)
            sel?.removeAllRanges()
            sel?.addRange(range)
          } catch {
            // ignore selection errors
          }
          let inserted = false
          try {
            const dt = new DataTransfer()
            dt.setData("text/plain", composed)
            const pasteEv = new ClipboardEvent("paste", {
              bubbles: true,
              cancelable: true,
              clipboardData: dt,
            })
            box.dispatchEvent(pasteEv)
            inserted = (box.textContent || "").includes(probe)
          } catch {
            inserted = false
          }
          if (!inserted) {
            try {
              box.dispatchEvent(
                new InputEvent("beforeinput", {
                  bubbles: true,
                  cancelable: true,
                  inputType: "insertText",
                  data: composed,
                }),
              )
            } catch {
              // ignore
            }
            document.execCommand("insertText", false, composed)
            box.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: composed }))
          }
          if ((box.textContent || "").trim().length > 0) {
            fieldsFilled.push("body")
          }
        }
      }
    }

    const fileInputFound = Boolean(
      document.querySelector('[role="dialog"] input[data-testid="fileInput"], input[data-testid="fileInput"], input[type="file"]'),
    )
    return { fieldsFilled, needsLogin: false, captchaDetected: false, fileInputFound }
  },

  extractCreatorMetrics() {
    if (location.pathname.startsWith("/i/flow/login") || location.pathname.startsWith("/login")) {
      return { loginGate: true, captchaDetected: false, metrics: {}, posts: [] }
    }
    if (document.querySelector('iframe[src*="arkose"], iframe[src*="turnstile"]')) {
      return { loginGate: false, captchaDetected: true, metrics: {}, posts: [] }
    }
    const parseNum = (raw) => {
      const s = (raw || "").replace(/,/g, "").trim()
      const m = s.match(/([\d.]+)\s*([KMB])?/i)
      if (!m) return null
      let n = parseFloat(m[1])
      const u = (m[2] || "").toUpperCase()
      if (u === "K") n *= 1e3
      else if (u === "M") n *= 1e6
      else if (u === "B") n *= 1e9
      return Number.isFinite(n) ? Math.round(n) : null
    }
    const metrics = {}
    const labels = ["Impressions", "Engagement rate", "Engagements", "Profile visits", "Replies", "Likes", "Reposts", "Bookmarks", "New follows"]
    const textLines = (document.body?.innerText || "").split("\n").map((l) => l.trim()).filter(Boolean)
    for (let i = 0; i < textLines.length - 1; i++) {
      const line = textLines[i]
      if (labels.some((l) => l.toLowerCase() === line.toLowerCase())) {
        const nextVal = textLines[i + 1]
        if (/^[\d.,KMB%+-]+$/i.test(nextVal)) {
          metrics[line] = nextVal.includes("%") ? nextVal : (parseNum(nextVal) ?? nextVal)
        }
      }
    }
    return { loginGate: false, captchaDetected: false, metrics, posts: [] }
  },
}
