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
  analyticsUrl: "https://member.bilibili.com/platform/upload-manager/article",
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

  async extractCreatorMetrics() {
    if (location.hostname.includes("passport.bilibili.com")) {
      return { loginGate: true, captchaDetected: false, metrics: {}, posts: [] }
    }
    if (document.querySelector('.geetest_panel, .geetest_widget')) {
      return { loginGate: false, captchaDetected: true, metrics: {}, posts: [] }
    }

    // Read-only same-origin fetch inside the logged-in creator tab (cookies never leave Chrome).
    try {
      const apiRes = await fetch("/x/web/archives?status=pubed&pn=1&ps=15", {
        method: "GET",
        credentials: "include",
      })
      if (apiRes.ok) {
        const data = await apiRes.json().catch(() => null)
        if (data && data.code === -101) {
          return { loginGate: true, captchaDetected: false, metrics: {}, posts: [] }
        }
        const arcs = Array.isArray(data?.data?.arc_audits) ? data.data.arc_audits : []
        if (arcs.length > 0) {
          const apiPosts = arcs.slice(0, 20).map((row) => {
            const arc = row?.Archive || {}
            const st = row?.stat || {}
            const bvid = arc?.bvid || ""
            const url = bvid ? `https://www.bilibili.com/video/${bvid}` : undefined
            const title = String(arc?.title || "B站稿件").replace(/\s+/g, " ").trim().slice(0, 160)
            return {
              title,
              postUrl: url,
              url,
              views: typeof st.view === "number" ? st.view : 0,
              likes: typeof st.like === "number" ? st.like : 0,
              bookmarks: typeof st.favorite === "number" ? st.favorite : 0,
              comments: typeof st.reply === "number" ? st.reply : 0,
              shares: typeof st.share === "number" ? st.share : 0,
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
          : new URL(href, href.startsWith("/video/") ? "https://www.bilibili.com" : location.origin)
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
      /^(编辑|删除|数据|更多|申诉|已通过|审核中|未通过|稿件管理|全部稿件|视频管理|互动数据)$/.test(t)
    const isStandaloneNum = (raw) => {
      const s = String(raw || "").trim()
      if (!s || /[:：\-年月日/%]/.test(s)) return false
      return /^[\d.,]+\s*[wW万kKmMbB亿]?$/.test(s)
    }

    const metrics = {}
    for (const card of document.querySelectorAll(".data-card, .overview-card, [class*='data-item']")) {
      const label = (card.querySelector(".title, .label, .name")?.textContent || "").trim()
      const val = (card.querySelector(".value, .count, .num")?.textContent || "").trim()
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
      const link = row.querySelector('a[href*="/video/"], a[href]')?.getAttribute("href") || ""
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
        ".article-list .article-card",
        '[class*="article-item"]',
        '[class*="archive-item"]',
        '[class*="video-item"]',
        '[class*="content-item"]',
      ]
      for (const sel of selectorGroups) {
        for (const card of document.querySelectorAll(sel)) {
          const text = (card.innerText || card.textContent || "").trim()
          if (!text || text.length < 4 || text.length > 1500) continue
          const linkEl = card.querySelector('a[href*="/video/"], a[href*="bilibili.com"]')
          const postUrl = linkEl?.getAttribute("href") || ""
          const titleCandidates = Array.from(
            card.querySelectorAll('.meta-title .name, .meta-title a, .name, .title, [class*="title"], h3, h4'),
          )
            .map((el) => (el.textContent || "").replace(/\s+/g, " ").trim())
            .filter((t) => !isNoiseText(t) && t.length <= 200)
          const firstLine = text.split("\n").map((l) => l.trim()).find((l) => !isNoiseText(l) && l.length >= 2 && l.length <= 160) || ""
          const title = titleCandidates[0] || (linkEl?.getAttribute("title") || "").trim() || firstLine
          if (isNoiseText(title)) continue

          const readBySelector = (s) => {
            const el = card.querySelector(s)
            if (!el) return null
            return parseNum(el.textContent || el.getAttribute("title") || "")
          }
          let views = readBySelector('.meta-view, [class*="view"], [class*="play"]') ?? extractLabeled(text, "播放[量数]?|观看[量数]?|浏览[量数]?")
          let likes = readBySelector('[class*="like"]') ?? extractLabeled(text, "点赞[数]?|获赞|(?<![\\u4e00-\\u9fff])赞")
          let bookmarks = readBySelector('[class*="collect"], [class*="fav"]') ?? extractLabeled(text, "收藏[数]?")
          let comments = readBySelector('[class*="comment"], [class*="reply"]') ?? extractLabeled(text, "评论[数]?")
          let shares = readBySelector('[class*="share"]') ?? extractLabeled(text, "分享[数]?|转发[数]?")

          if (views === null && likes === null && comments === null && bookmarks === null && shares === null) {
            const nums = []
            const scope = card.querySelector('.meta-footer, [class*="meta-footer"], [class*="stat"], [class*="data"]') || card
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
