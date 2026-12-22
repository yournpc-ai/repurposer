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
  analyticsUrl: "https://creator.xiaohongshu.com/new/note-manager",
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

    const isVisible = (el) => {
      if (!el) return false
      const rect = el.getBoundingClientRect?.()
      return !rect || (rect.width > 0 && rect.height > 0)
    }

    const readText = (el) => {
      if (!el) return ""
      if (el.isContentEditable || el.getAttribute("contenteditable") === "true") {
        return (el.textContent || "").trim()
      }
      return String(el.value || "").trim()
    }

    const setValue = (el, val) => {
      if (!el || !val) return false
      const doc = el.ownerDocument || document
      const win = doc.defaultView || window
      const probe = val.slice(0, Math.min(6, val.length))
      if (readText(el).includes(probe)) return true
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
          // ignore
        }
        // TipTap/ProseMirror handles native paste events cleanly and updates internal state.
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
          // ignore
        }
        if (!(el.textContent || "").includes(probe)) {
          try {
            doc.execCommand("insertText", false, val)
          } catch {
            // ignore
          }
        }
        if (!(el.textContent || "").includes(probe)) {
          const p = doc.createElement("p")
          p.textContent = val
          el.replaceChildren(p)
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

    const findTitleInput = () => {
      const direct = Array.from(
        document.querySelectorAll(
          'input.d-text[placeholder*="填写标题"], input.d-text[placeholder*="标题"], input[placeholder*="填写标题"], input[placeholder*="标题"], input[maxlength="20"]',
        ),
      ).find((el) => {
        if (el.disabled || el.type === "hidden") return false
        const ph = el.getAttribute("placeholder") || ""
        return !/搜索/.test(ph)
      })
      if (direct) return direct
      for (const container of document.querySelectorAll('[class*="title"]')) {
        const inputs = container.querySelectorAll('input[type="text"], input:not([type])')
        for (const inp of inputs) {
          const ph = inp.getAttribute("placeholder") || ""
          if (!inp.disabled && !/搜索/.test(ph) && isVisible(inp)) return inp
        }
      }
      return null
    }

    const findBodyEditor = () => {
      const direct = document.querySelector(
        '.tiptap.ProseMirror[contenteditable="true"], .ProseMirror[contenteditable="true"], #post-textarea[contenteditable="true"], .ql-editor[contenteditable="true"], [contenteditable="true"][data-placeholder*="正文"], [contenteditable="true"][data-placeholder*="描述"], [role="textbox"][contenteditable="true"]',
      )
      if (direct) return direct
      const placeholderNodes = document.querySelectorAll(
        '[data-placeholder*="输入正文"], [data-placeholder*="正文描述"]',
      )
      for (const node of placeholderNodes) {
        const editable = node.closest('[contenteditable="true"]')
        if (editable) return editable
      }
      return null
    }

    const title = (payload.title || "").trim()
    const body = (payload.body || "").trim()
    const tags = Array.isArray(payload.tags) ? payload.tags.map((t) => String(t).replace(/^#/, "").trim()).filter(Boolean) : []
    const tagSuffix =
      tags.length > 0 && !tags.every((t) => body.toLowerCase().includes(`#${t.toLowerCase()}`))
        ? tags.map((t) => `#${t}`).join(" ")
        : ""
    const fullBody = [body, tagSuffix].filter(Boolean).join("\n\n").trim()

    const tryFillFields = () => {
      const filled = []
      if (title) {
        const titleInput = findTitleInput()
        const target = title.slice(0, 20)
        if (titleInput && setValue(titleInput, target)) {
          filled.push("title")
        }
      }
      if (fullBody) {
        const editor = findBodyEditor()
        const target = fullBody.slice(0, 1000)
        if (editor && setValue(editor, target)) {
          filled.push("body")
        }
      }
      return filled
    }

    const fieldsFilled = tryFillFields()
    const wantTitle = Boolean(title)
    const wantBody = Boolean(fullBody)
    const allFilled =
      (!wantTitle || fieldsFilled.includes("title")) && (!wantBody || fieldsFilled.includes("body"))

    // Two-stage upload page & post-upload hydration reset: watch & re-check until both fields stick.
    if (!allFilled && (wantTitle || wantBody)) {
      if (typeof window.__rookieXhsPrefillCleanup === "function") {
        window.__rookieXhsPrefillCleanup()
      }
      const timers = []
      let obs = null
      let stopped = false

      const cleanup = () => {
        if (stopped) return
        stopped = true
        try {
          obs?.disconnect()
        } catch {
          // ignore
        }
        for (const t of timers) clearTimeout(t)
        window.__rookieXhsPrefillObserver = null
        if (window.__rookieXhsPrefillCleanup === cleanup) {
          window.__rookieXhsPrefillCleanup = null
        }
      }

      const runCheck = () => {
        if (stopped) return
        const later = tryFillFields()
        const doneTitle = !wantTitle || later.includes("title")
        const doneBody = !wantBody || later.includes("body")
        if (doneTitle && doneBody) {
          cleanup()
        }
      }

      if (document.body) {
        obs = new MutationObserver(() => runCheck())
        obs.observe(document.body, { childList: true, subtree: true })
        window.__rookieXhsPrefillObserver = obs
      }
      for (const waitMs of [2000, 5000, 10000]) {
        timers.push(setTimeout(runCheck, waitMs))
      }
      timers.push(setTimeout(cleanup, 180_000))
      window.__rookieXhsPrefillCleanup = cleanup
    }

    const fileInputFound = Boolean(
      document.querySelector('input.upload-input[type="file"], input[type="file"][accept*="video"], input[type="file"]'),
    )
    return { fieldsFilled, needsLogin: false, captchaDetected: false, fileInputFound }
  },

  async extractCreatorMetrics() {
    const bodyText = (document.body?.innerText || "").slice(0, 2000)
    if (
      location.pathname.includes("/login") ||
      document.querySelector(".login-box, .login-container, .qrcode-wrapper")
    ) {
      return { loginGate: true, captchaDetected: false, metrics: {}, posts: [] }
    }
    if (
      document.querySelector('.red-captcha, .captcha-container, iframe[src*="captcha"]') ||
      /请完成安全验证|拖动滑块/.test(bodyText)
    ) {
      return { loginGate: false, captchaDetected: true, metrics: {}, posts: [] }
    }

    // Read-only same-origin fetch inside the logged-in creator tab (cookies never leave Chrome).
    try {
      const apiRes = await fetch("/api/galaxy/creator/note/user/posted?tab=0&page=0", {
        method: "GET",
        credentials: "include",
      })
      if (apiRes.status === 401 || apiRes.status === 403) {
        return { loginGate: true, captchaDetected: false, metrics: {}, posts: [] }
      }
      if (apiRes.ok) {
        const data = await apiRes.json().catch(() => null)
        if (data && data.code === -100) {
          return { loginGate: true, captchaDetected: false, metrics: {}, posts: [] }
        }
        const notes = Array.isArray(data?.data?.notes) ? data.data.notes : []
        if (notes.length > 0) {
          const apiPosts = notes.slice(0, 20).map((note) => {
            const id = note?.id || note?.note_id || ""
            const url = id ? `https://www.xiaohongshu.com/explore/${id}` : undefined
            const title = String(note?.display_title || note?.title || "小红书笔记").replace(/\s+/g, " ").trim().slice(0, 160)
            return {
              title,
              postUrl: url,
              url,
              views: typeof note?.view_count === "number" ? note.view_count : 0,
              likes: typeof note?.likes === "number" ? note.likes : 0,
              bookmarks: typeof note?.collected_count === "number" ? note.collected_count : 0,
              comments: typeof note?.comments_count === "number" ? note.comments_count : 0,
              shares: typeof note?.shared_count === "number" ? note.shared_count : 0,
            }
          })
          return { loginGate: false, captchaDetected: false, metrics: {}, posts: apiPosts }
        }
      }
    } catch {
      // Fall through to DOM extraction below.
    }
    const parseNum = (raw) => {
      if (typeof raw === "number" && Number.isFinite(raw)) return Math.round(raw)
      const s = String(raw || "").replace(/,/g, "").replace(/\s+/g, "").trim()
      if (!s || /^[-—暂无]+$/.test(s) || /\d+:\d+/.test(s) || /^\d{4}[-/年]\d{1,2}/.test(s)) return null
      const m = s.match(/([\d.]+)(w|W|万|k|K|m|M|b|B|亿)?/)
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
    const extractLabeled = (text, labelPattern) => {
      const colonRe = new RegExp(`(?:${labelPattern})\\s*[:：]\\s*([\\d.,]+\\s*(?:[wW万kKmMbB亿])?)(?!\\s*[:：\\d])`)
      const mc = text.match(colonRe)
      if (mc) return parseNum(mc[1])
      const tightSuffix = new RegExp(`([\\d.,]+[wW万kKmMbB亿]?)(?:${labelPattern})`)
      const mt = text.match(tightSuffix)
      if (mt) return parseNum(mt[1])
      const forward = new RegExp(`(?:${labelPattern})\\s*([\\d.,]+\\s*(?:[wW万kKmMbB亿])?)(?!\\s*[:：\\d])`)
      const m1 = text.match(forward)
      if (m1) return parseNum(m1[1])
      const backward = new RegExp(`([\\d.,]+\\s*(?:[wW万kKmMbB亿])?)\\s*(?:${labelPattern})`)
      const m2 = text.match(backward)
      if (m2) return parseNum(m2[1])
      return null
    }
    const cleanUrl = (raw) => {
      const href = (raw || "").trim()
      if (!href || /^javascript:/i.test(href)) return undefined
      try {
        const u = href.startsWith("//")
          ? new URL(`https:${href}`)
          : new URL(href, href.startsWith("/explore/") || href.startsWith("/discovery/") ? "https://www.xiaohongshu.com" : location.origin)
        if (u.protocol !== "https:" && u.protocol !== "http:") return undefined
        return u.href.split("#")[0]
      } catch {
        return undefined
      }
    }
    const isNoiseText = (t) =>
      !t ||
      t.length < 2 ||
      /^[\d.,:\-\/\s]+$/.test(t) ||
      /^(编辑|删除|置顶|查看数据|分享|权限|已发布|审核中|草稿|定时发布|仅自己可见|全部笔记|笔记管理|视频|图文)$/.test(t)

    const isStandaloneNum = (raw) => {
      const s = String(raw || "").trim()
      if (!s || /[:：\-年月日/%]/.test(s)) return false
      return /^[\d.,]+\s*[wW万kKmMbB亿]?$/.test(s)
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
    const seenUrls = new Set()
    const seenTitles = new Set()
    const pushPost = (entry) => {
      const title = (entry.title || "").replace(/\s+/g, " ").trim().slice(0, 160)
      const postUrl = cleanUrl(entry.postUrl || entry.url)
      if (!title && !postUrl) return
      const hasAnyMetric =
        entry.views !== undefined ||
        entry.likes !== undefined ||
        entry.bookmarks !== undefined ||
        entry.comments !== undefined ||
        entry.shares !== undefined
      if (!hasAnyMetric && !postUrl) return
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

    for (const row of document.querySelectorAll("table tbody tr")) {
      const title = (row.querySelector(".title, td:first-child a, td:first-child")?.textContent || "").trim()
      const link = row.querySelector('a[href*="/explore/"], a[href*="/discovery/"], a[href]')?.getAttribute("href") || ""
      const cells = Array.from(row.querySelectorAll("td")).map((td) => (td.textContent || "").trim())
      if (!isNoiseText(title) && cells.length >= 2) {
        pushPost({
          title,
          postUrl: link,
          views: parseNum(cells[1]) ?? undefined,
          likes: parseNum(cells[2]) ?? undefined,
          comments: parseNum(cells[3]) ?? undefined,
          bookmarks: parseNum(cells[4]) ?? undefined,
          shares: parseNum(cells[5]) ?? undefined,
        })
      }
      if (posts.length >= 30) break
    }

    if (posts.length === 0) {
      const selectorGroups = [
        ".note",
        '[class*="note-item"]',
        '[class*="note-card"]',
        '[class*="content-item"]',
      ]
      for (const sel of selectorGroups) {
        for (const card of document.querySelectorAll(sel)) {
          const text = (card.innerText || card.textContent || "").trim()
          if (!text || text.length < 4 || text.length > 1500) continue
          const linkEl = card.querySelector('a[href*="/explore/"], a[href*="/discovery/"], a[href*="xiaohongshu.com"]')
          const postUrl = linkEl?.getAttribute("href") || ""
          const titleCandidates = Array.from(
            card.querySelectorAll('.name, .title, [class*="title"], [class*="desc"], p, h3, h4'),
          )
            .map((el) => (el.textContent || "").replace(/\s+/g, " ").trim())
            .filter((t) => !isNoiseText(t) && t.length <= 200)
          const firstLine = text.split("\n").map((l) => l.trim()).find((l) => !isNoiseText(l) && l.length >= 2 && l.length <= 160) || ""
          const title = titleCandidates[0] || (linkEl?.getAttribute("title") || "").trim() || firstLine
          if (isNoiseText(title)) continue

          let views = extractLabeled(text, "观看[量数]?|浏览[量数]?|曝光[量数]?|阅读[量数]?")
          let likes = extractLabeled(text, "点赞[数]?|获赞|(?<![\\u4e00-\\u9fff])赞")
          let bookmarks = extractLabeled(text, "收藏[数]?")
          let comments = extractLabeled(text, "评论[数]?")
          let shares = extractLabeled(text, "分享[数]?|转发[数]?")

          // Check tooltip / aria-label hints on icon metric items
          for (const el of card.querySelectorAll('[aria-label], [title]')) {
            const hint = `${el.getAttribute("aria-label") || ""} ${el.getAttribute("title") || ""}`.trim()
            if (!hint) continue
            const val = parseNum(el.textContent || hint)
            if (val === null) continue
            if (views === null && /观看|浏览|曝光|阅读|view/i.test(hint)) views = val
            else if (likes === null && /点赞|获赞|like/i.test(hint)) likes = val
            else if (bookmarks === null && /收藏|save|bookmark/i.test(hint)) bookmarks = val
            else if (comments === null && /评论|comment/i.test(hint)) comments = val
            else if (shares === null && /分享|转发|share/i.test(hint)) shares = val
          }

          if (views === null && likes === null && comments === null && bookmarks === null && shares === null) {
            const nums = []
            const scope = card.querySelector('[class*="icon_list"], [class*="icon-list"], [class*="data"], [class*="metric"], [class*="count"]') || card
            for (const el of scope.querySelectorAll("span, div")) {
              if (el.children.length > 0) continue
              const raw = (el.textContent || "").trim()
              if (!isStandaloneNum(raw)) continue
              const n = parseNum(raw)
              if (n !== null) nums.push(n)
              if (nums.length >= 5) break
            }
            if (nums.length > 0) {
              views = nums[0] ?? null
              likes = nums[1] ?? null
              comments = nums[2] ?? null
              bookmarks = nums[3] ?? null
              shares = nums[4] ?? null
            }
          }

          if (views !== null || likes !== null || bookmarks !== null || comments !== null || shares !== null || postUrl) {
            pushPost({
              title,
              postUrl,
              views: views ?? undefined,
              likes: likes ?? undefined,
              bookmarks: bookmarks ?? undefined,
              comments: comments ?? undefined,
              shares: shares ?? undefined,
            })
          }
          if (posts.length >= 30) break
        }
        if (posts.length > 0) break
      }
    }

    return { loginGate: false, captchaDetected: false, metrics, posts }
  },
}
