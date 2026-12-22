export const channelsDriver = {
  id: "channels",
  shortKey: "wx",
  name: "微信视频号",
  region: "cn",
  cookieChecks: [{ url: "https://channels.weixin.qq.com/", domain: "channels.weixin.qq.com" }],
  loginCookies: new Set(["sessionid", "wxuin", "finder_raw", "ticket"]),
  uploadUrl: "https://channels.weixin.qq.com/platform/post/create",
  analyticsUrl: "https://channels.weixin.qq.com/platform/post/list",
  supportsScout: false,
  supportsReply: false,

  // L1 Prefill Handoff ONLY: NEVER click 发表!
  prefillPublish(payload = {}) {
    const collectRoots = () => {
      const roots = []
      const visited = new Set()
      const visit = (root) => {
        if (!root || !root.querySelectorAll || visited.has(root)) return
        visited.add(root)
        roots.push(root)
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
      return roots
    }

    const queryAllDeep = (selector) => {
      const out = []
      for (const root of collectRoots()) {
        try {
          for (const el of root.querySelectorAll(selector)) out.push(el)
        } catch {
          // ignore
        }
      }
      return out
    }

    const collectDeepText = () => {
      const chunks = []
      for (const root of collectRoots()) {
        const target = root.body || root
        if (target?.innerText) chunks.push(String(target.innerText).slice(0, 1200))
      }
      return chunks.join("\n").slice(0, 3000)
    }

    const deepText = collectDeepText()
    if (/安全验证|拖动滑块|人机验证/.test(deepText)) {
      return { fieldsFilled: [], needsLogin: false, captchaDetected: true, fileInputFound: false }
    }

    const findTitleInput = () =>
      queryAllDeep(
        'input[placeholder*="填写短标题"], input[placeholder*="短标题"], input[placeholder*="标题"]',
      ).find((el) => {
        if (el.disabled || el.type === "hidden") return false
        const ph = el.getAttribute("placeholder") || ""
        return !/搜索|位置/.test(ph)
      }) || null

    const findDescEditor = () =>
      queryAllDeep(
        '.input-editor[contenteditable="true"], [contenteditable="true"][data-placeholder*="添加描述"], [contenteditable="true"][data-placeholder*="描述"], [contenteditable="true"][placeholder*="添加描述"], [contenteditable="true"][placeholder*="描述"], textarea[placeholder*="添加描述"]',
      ).find((el) => !el.disabled) || null

    const fileInputFound = queryAllDeep('input[type="file"][accept*="video"], input[type="file"]').length > 0
    const hasEditorOrUpload = Boolean(findTitleInput() || findDescEditor() || fileInputFound)

    const needsLogin = Boolean(
      location.pathname.includes("/login") ||
        queryAllDeep('.login-qrcode, [class*="qrcode"], [class*="login-content"] img').length > 0 ||
        (!hasEditorOrUpload && /微信扫码登录|扫码登录视频号|请使用微信扫一扫/.test(deepText)),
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

    const setValue = (el, val) => {
      if (!el || !val) return false
      const doc = el.ownerDocument || document
      const win = doc.defaultView || window
      const probe = val.slice(0, Math.min(6, val.length))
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
    const fullBody = [body, tagSuffix].filter(Boolean).join("\n").trim()

    const tryFillFields = () => {
      const filled = []
      if (title) {
        const shortTitle = findTitleInput()
        if (shortTitle) {
          const target = title.slice(0, 16)
          const probe = target.slice(0, Math.min(6, target.length))
          if (readText(shortTitle).includes(probe)) {
            filled.push("title")
          } else if (setValue(shortTitle, target)) {
            filled.push("title")
          }
        }
      }
      if (fullBody) {
        const desc = findDescEditor()
        if (desc) {
          const target = fullBody.slice(0, 1000)
          const probe = target.slice(0, Math.min(10, target.length))
          if (readText(desc).includes(probe)) {
            filled.push("body")
          } else if (setValue(desc, target)) {
            filled.push("body")
          }
        }
      }
      return filled
    }

    const fieldsFilled = tryFillFields()
    const wantTitle = Boolean(title)
    const wantBody = Boolean(fullBody)
    const allFilled =
      (!wantTitle || fieldsFilled.includes("title")) && (!wantBody || fieldsFilled.includes("body"))

    // WeChat Channels (<wujie-app> Shadow DOM + same-origin iframe) mounts/unlocks form asynchronously after upload.
    if (!allFilled && (wantTitle || wantBody)) {
      if (typeof window.__rookieChannelsPrefillCleanup === "function") {
        window.__rookieChannelsPrefillCleanup()
      }
      const observers = []
      const timers = []
      const observed = new Set()
      let stopped = false

      const cleanup = () => {
        if (stopped) return
        stopped = true
        for (const obs of observers) {
          try {
            obs.disconnect()
          } catch {
            // ignore
          }
        }
        for (const t of timers) clearTimeout(t)
        if (window.__rookieChannelsPrefillCleanup === cleanup) {
          window.__rookieChannelsPrefillCleanup = null
        }
      }

      const attachObservers = () => {
        if (stopped) return
        for (const root of collectRoots()) {
          const target = root.body || root
          if (!target || observed.has(target)) continue
          observed.add(target)
          try {
            const obs = new MutationObserver(() => runCheck())
            obs.observe(target, { childList: true, subtree: true })
            observers.push(obs)
          } catch {
            // ignore
          }
        }
      }

      const runCheck = () => {
        if (stopped) return
        attachObservers()
        const later = tryFillFields()
        const doneTitle = !wantTitle || later.includes("title")
        const doneBody = !wantBody || later.includes("body")
        if (doneTitle && doneBody) {
          cleanup()
        }
      }

      attachObservers()
      for (const waitMs of [2000, 5000, 10000, 20000]) {
        timers.push(setTimeout(runCheck, waitMs))
      }
      timers.push(setTimeout(cleanup, 120_000))
      window.__rookieChannelsPrefillCleanup = cleanup
    }

    return { fieldsFilled, needsLogin: false, captchaDetected: false, fileInputFound }
  },

  extractCreatorMetrics() {
    if (location.pathname.includes("/login")) {
      return { loginGate: true, captchaDetected: false, metrics: {}, posts: [] }
    }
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
          : new URL(href, location.origin)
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
      /^(编辑|删除|置顶|查看数据|分享|已发表|审核中|草稿|动态管理|视频管理|全部动态)$/.test(t)
    const isStandaloneNum = (raw) => {
      const s = String(raw || "").trim()
      if (!s || /[:：\-年月日/%]/.test(s)) return false
      return /^[\d.,]+\s*[wW万kKmMbB亿]?$/.test(s)
    }

    const metrics = {}
    for (const item of queryAllDeep(".data-item, .stat-item, [class*='metric']")) {
      const label = (item.querySelector(".label, .name, .title")?.textContent || "").trim()
      const val = (item.querySelector(".value, .count, .num")?.textContent || "").trim()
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

    for (const row of queryAllDeep("table tbody tr")) {
      const title = (row.querySelector(".title, td:first-child a, td:first-child")?.textContent || "").trim()
      const link = row.querySelector("a[href]")?.getAttribute("href") || ""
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
        '[class*="post-item"]',
        '[class*="feed-item"]',
        ".finder-list-item",
        '[class*="content-item"]',
      ]
      for (const sel of selectorGroups) {
        for (const card of queryAllDeep(sel)) {
          const text = (card.innerText || card.textContent || "").trim()
          if (!text || text.length < 4 || text.length > 1500) continue
          const linkEl = card.querySelector("a[href]")
          const postUrl = linkEl?.getAttribute("href") || ""
          const titleCandidates = Array.from(
            card.querySelectorAll('[class*="title"], [class*="desc"], [class*="content"], .name, p, h3, h4'),
          )
            .map((el) => (el.textContent || "").replace(/\s+/g, " ").trim())
            .filter((t) => !isNoiseText(t) && t.length <= 200)
          const firstLine = text.split("\n").map((l) => l.trim()).find((l) => !isNoiseText(l) && l.length >= 2 && l.length <= 160) || ""
          const title = titleCandidates[0] || (linkEl?.getAttribute("title") || "").trim() || firstLine
          if (isNoiseText(title)) continue

          let views = extractLabeled(text, "播放[量数]?|浏览[量数]?|观看[量数]?")
          let likes = extractLabeled(text, "点赞[数]?|喜欢|获赞|(?<![\\u4e00-\\u9fff])赞")
          let bookmarks = extractLabeled(text, "收藏[数]?")
          let comments = extractLabeled(text, "评论[数]?")
          let shares = extractLabeled(text, "分享[数]?|转发[数]?|推荐[数]?")

          if (views === null && likes === null && comments === null && bookmarks === null && shares === null) {
            const nums = []
            const scope = card.querySelector('[class*="stat"], [class*="data"], [class*="metric"], [class*="count"], [class*="action"]') || card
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
