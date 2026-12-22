export const douyinDriver = {
  id: "douyin",
  shortKey: "dy",
  name: "抖音",
  region: "cn",
  cookieChecks: [
    { url: "https://www.douyin.com/", domain: "douyin.com" },
    { url: "https://creator.douyin.com/", domain: "douyin.com" },
  ],
  loginCookies: new Set(["sessionid", "sessionid_ss", "sid_tt", "uid_tt", "uid_tt_ss", "sid_guard"]),
  uploadUrl: "https://creator.douyin.com/creator-micro/content/upload",
  analyticsUrl: "https://creator.douyin.com/creator-micro/content/manage",
  supportsScout: true,
  supportsReply: true,

  buildSearchUrl(query) {
    const q = (query || "").trim() || "AI视频剪辑"
    return `https://www.douyin.com/search/${encodeURIComponent(q)}?type=video`
  },

  extractSearchItems(limit = 8) {
    const bodyText = (document.body?.innerText || "").slice(0, 1800)
    const captchaDetected = Boolean(
      document.querySelector('#captcha_container, .secsdk-captcha-wrapper, .captcha_verify_container, iframe[src*="captcha"]') ||
        /请完成安全验证|拖动滑块|滑动验证|验证中间/.test(bodyText),
    )
    if (captchaDetected) return { loginGate: false, captchaDetected: true, items: [] }

    const out = []
    const seen = new Set()
    const cards = document.querySelectorAll('[data-e2e="scroll-list"] li, .search-result-card, [class*="search-result-card"]')
    for (const card of cards) {
      const link = card.querySelector('a[href*="/video/"]')
      const href = link?.getAttribute("href") || ""
      if (!href) continue
      const fullUrl = href.startsWith("http") ? href.split("?")[0] : `https://www.douyin.com${href.split("?")[0]}`
      if (seen.has(fullUrl)) continue
      seen.add(fullUrl)
      const title = (
        card.querySelector('[class*="title"], [class*="desc"], p')?.textContent ||
        link?.getAttribute("title") ||
        ""
      ).trim()
      const author = (card.querySelector('[class*="author"], [data-e2e*="user"]')?.textContent || "").trim()
      const likes = (card.querySelector('[class*="like"], [class*="count"]')?.textContent || "").trim()
      if (title) {
        out.push({
          platform: "douyin",
          title: title.slice(0, 200),
          author: author.slice(0, 100),
          url: fullUrl,
          snippet: title.slice(0, 320),
          metricsText: likes ? `${likes} 赞` : "",
        })
      }
      if (out.length >= limit) break
    }
    const loginGate = out.length === 0 && Boolean(document.querySelector('#login-pannel, .login-guide, [class*="login-panel"]'))
    return { loginGate, captchaDetected: false, items: out }
  },

  extractProfilePosts(limit = 12) {
    const bodyText = (document.body?.innerText || "").slice(0, 1800)
    if (
      document.querySelector('#captcha_container, .secsdk-captcha-wrapper, .captcha_verify_container') ||
      /请完成安全验证|拖动滑块/.test(bodyText)
    ) {
      return { loginGate: false, captchaDetected: true, items: [] }
    }
    const authorName = (document.querySelector('[data-e2e="user-info"] h1, h1')?.textContent || "").trim()
    const out = []
    const seen = new Set()
    for (const item of document.querySelectorAll('[data-e2e="user-post-list"] li, [data-e2e="user-post-list"] a[href*="/video/"]')) {
      const link = item.tagName === "A" ? item : item.querySelector('a[href*="/video/"]')
      const href = link?.getAttribute("href") || ""
      if (!href) continue
      const fullUrl = href.startsWith("http") ? href.split("?")[0] : `https://www.douyin.com${href.split("?")[0]}`
      if (seen.has(fullUrl)) continue
      seen.add(fullUrl)
      const title = (item.querySelector("p, img")?.textContent || item.querySelector("img")?.getAttribute("alt") || "").trim()
      const likes = (item.querySelector('[class*="like"], [class*="count"]')?.textContent || "").trim()
      out.push({
        platform: "douyin",
        title: (title || "抖音视频").slice(0, 200),
        author: authorName.slice(0, 100),
        url: fullUrl,
        metricsText: likes ? `${likes} 赞` : "",
      })
      if (out.length >= limit) break
    }
    return { loginGate: false, captchaDetected: false, items: out }
  },

  prefillReply(text) {
    const bodyText = (document.body?.innerText || "").slice(0, 1500)
    if (
      document.querySelector('#captcha_container, .secsdk-captcha-wrapper, .captcha_verify_container') ||
      /请完成安全验证|拖动滑块/.test(bodyText)
    ) {
      return { filled: false, needsLogin: false, captchaDetected: true }
    }
    const box = document.querySelector(
      '[data-e2e="comment-input"] [contenteditable="true"], .public-DraftEditor-content[contenteditable="true"], div[contenteditable="true"][data-placeholder*="善语结善缘"]',
    )
    if (!box) return { filled: false, needsLogin: false, captchaDetected: false }
    box.scrollIntoView({ behavior: "smooth", block: "center" })
    box.click()
    box.focus()
    document.execCommand("insertText", false, text)
    box.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }))
    return { filled: true, needsLogin: false, captchaDetected: false }
  },

  // L1 Prefill Handoff ONLY: NEVER click 发布 button!
  prefillPublish(payload = {}) {
    const bodyText = (document.body?.innerText || "").slice(0, 2000)
    const captchaDetected = Boolean(
      document.querySelector('#captcha_container, .secsdk-captcha-wrapper, .captcha_verify_container, iframe[src*="captcha"]') ||
        /请完成安全验证|拖动滑块|滑动验证|安全验证/.test(bodyText),
    )
    if (captchaDetected) {
      return { fieldsFilled: [], needsLogin: false, captchaDetected: true, fileInputFound: false }
    }
    const needsLogin = Boolean(
      location.pathname.includes("/login") ||
        document.querySelector('.semi-modal-body [class*="login"], [class*="login-panel"], .login-qrcode'),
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

    const title = (payload.title || "").trim()
    const body = (payload.body || "").trim()
    const tags = Array.isArray(payload.tags) ? payload.tags.map((t) => String(t).replace(/^#/, "").trim()).filter(Boolean) : []

    const tryFillFields = () => {
      const filled = []
      if (title) {
        const titleInput = document.querySelector(
          'input[placeholder*="填写作品标题"], input[placeholder*="作品标题"], input[placeholder*="标题"], input.semi-input[maxlength]',
        )
        if (titleInput && setValue(titleInput, title.slice(0, 30))) {
          filled.push("title")
        }
      }

      const tagSuffix = tags.length > 0 && !tags.every((t) => body.includes(`#${t}`)) ? tags.map((t) => `#${t}`).join(" ") : ""
      const fullBody = [body, tagSuffix].filter(Boolean).join(" ").trim()
      if (fullBody) {
        const editor = document.querySelector(
          '.zone-container[contenteditable="true"], .DraftEditor-root [contenteditable="true"], [contenteditable="true"][data-placeholder*="作品简介"], [contenteditable="true"][data-placeholder*="描述"], [contenteditable="true"].editor-kit-container',
        )
        if (editor && setValue(editor, fullBody.slice(0, 1000))) {
          filled.push("body")
        }
      }
      return filled
    }

    const fieldsFilled = tryFillFields()

    // Two-stage upload page: if user drops a video manually, auto-fill details as soon as the form mounts (never clicks Publish).
    if (fieldsFilled.length === 0 && (title || body) && !window.__rookieDouyinPrefillObserver) {
      const obs = new MutationObserver(() => {
        const later = tryFillFields()
        if (later.length > 0) {
          obs.disconnect()
          window.__rookieDouyinPrefillObserver = null
        }
      })
      obs.observe(document.body, { childList: true, subtree: true })
      window.__rookieDouyinPrefillObserver = obs
      setTimeout(() => {
        if (window.__rookieDouyinPrefillObserver === obs) {
          obs.disconnect()
          window.__rookieDouyinPrefillObserver = null
        }
      }, 180_000)
    }

    const fileInputFound = Boolean(
      document.querySelector('input.semi-upload-hidden-input[type="file"], input[type="file"][accept*="video"], input[type="file"]'),
    )
    return { fieldsFilled, needsLogin: false, captchaDetected: false, fileInputFound }
  },

  async extractCreatorMetrics() {
    const bodyText = (document.body?.innerText || "").slice(0, 2000)
    if (
      location.pathname.includes("/login") ||
      location.pathname === "/creator-micro/home" ||
      location.hostname.includes("sso.douyin.com") ||
      document.querySelector('[class*="login-panel"], .login-qrcode, [class*="qrcode-login"]') ||
      (/扫码登录|手机登录|短信登录/.test(bodyText) && !/作品管理|视频管理|全部作品/.test(bodyText))
    ) {
      return { loginGate: true, captchaDetected: false, metrics: {}, posts: [] }
    }
    if (
      document.querySelector('#captcha_container, .secsdk-captcha-wrapper, .captcha_verify_container') ||
      /请完成安全验证|拖动滑块/.test(bodyText)
    ) {
      return { loginGate: false, captchaDetected: true, metrics: {}, posts: [] }
    }

    // Read-only same-origin fetch inside the logged-in creator tab (cookies never leave Chrome).
    let apiDiag = ""
    const mapDouyinItem = (item) => {
      const st = item?.statistics || item?.metrics || item?.item_stats || {}
      const id = item?.aweme_id || item?.item_id || item?.item_id_plain || ""
      const url = id ? `https://www.douyin.com/video/${id}` : undefined
      const title = String(item?.item_title || item?.title || item?.desc || "抖音作品")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 160)
      const pickInt = (...vals) => {
        for (const v of vals) {
          if (typeof v === "number" && Number.isFinite(v)) return Math.round(v)
          if (typeof v === "string" && /^\d+$/.test(v.trim())) return Number(v.trim())
        }
        return 0
      }
      return {
        title,
        postUrl: url,
        url,
        views: pickInt(st.play_count, st.view_count, item?.play_count),
        likes: pickInt(st.digg_count, st.like_count, item?.digg_count),
        bookmarks: pickInt(st.collect_count, st.favorite_count, item?.collect_count),
        comments: pickInt(st.comment_count, item?.comment_count),
        shares: pickInt(st.share_count, item?.share_count),
      }
    }

    const creatorEndpoints = [
      "/janus/douyin/creator/pc/work_list?status=0&count=15&max_cursor=0&scene=star_atlas&device_platform=android&aid=1128",
      "/aweme/v1/creator/item/list/?cursor=0&count=15&status=0",
    ]
    for (const endpoint of creatorEndpoints) {
      try {
        const apiRes = await fetch(endpoint, { method: "GET", credentials: "include" })
        apiDiag += `${endpoint.split("?")[0]}:${apiRes.status}`
        if (apiRes.status === 401 || apiRes.status === 403) {
          return { loginGate: true, captchaDetected: false, metrics: {}, posts: [], diagnostic: apiDiag }
        }
        if (apiRes.ok) {
          const data = await apiRes.json().catch(() => null)
          if (data) {
            const keys = Object.keys(data).slice(0, 8).join(",")
            apiDiag += `(code=${data.status_code ?? data.code ?? "?"},keys=${keys}) `
            if (data.status_code === 8 || data.status_code === 2151 || data.status_code === 2483) {
              return { loginGate: true, captchaDetected: false, metrics: {}, posts: [], diagnostic: apiDiag }
            }
            const list = Array.isArray(data.aweme_list)
              ? data.aweme_list
              : Array.isArray(data.item_info_list)
                ? data.item_info_list
                : Array.isArray(data.data?.item_info_list)
                  ? data.data.item_info_list
                  : Array.isArray(data.data?.aweme_list)
                    ? data.data.aweme_list
                    : []
            if (list.length > 0) {
              return {
                loginGate: false,
                captchaDetected: false,
                metrics: {},
                posts: list.slice(0, 20).map(mapDouyinItem),
                diagnostic: apiDiag,
              }
            }
          }
        }
      } catch (e) {
        apiDiag += `err:${String(e?.message || e).slice(0, 40)} `
      }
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
          : new URL(href, href.startsWith("/video/") || href.startsWith("/note/") ? "https://www.douyin.com" : location.origin)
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
      /^(编辑|删除|置顶|查看数据|分享|权限设置|已发布|审核中|草稿|定时发布|仅自己可见|全部作品|作品管理)$/.test(t)

    const isStandaloneNum = (raw) => {
      const s = String(raw || "").trim()
      if (!s || /[:：\-年月日/%]/.test(s)) return false
      return /^[\d.,]+\s*[wW万kKmMbB亿]?$/.test(s)
    }

    const metrics = {}
    for (const card of document.querySelectorAll('[class*="data-card"], [class*="metric"], [class*="overview-item"], [class*="stat-card"]')) {
      const label = (card.querySelector('[class*="label"], [class*="title"], [class*="name"]')?.textContent || "").trim()
      const val = (card.querySelector('[class*="value"], [class*="num"], [class*="count"]')?.textContent || "").trim()
      if (label && val && label !== val && label.length < 30 && val.length < 30) {
        const parsed = parseNum(val)
        metrics[label] = parsed ?? val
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

    // Strategy 1: HTML table rows if rendered
    for (const row of document.querySelectorAll("table tbody tr")) {
      const titleEl = row.querySelector("[class*='title'], td:first-child a, td:first-child")
      const title = (titleEl?.textContent || "").trim()
      const link = row.querySelector('a[href*="/video/"], a[href*="/note/"], a[href]')?.getAttribute("href") || ""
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

    // Strategy 2: Creator studio card/list containers
    if (posts.length === 0) {
      const selectorGroups = [
        '[class*="video-card"]',
        '[class*="content-card"]',
        '[class*="card-container"]',
        '[class*="item-info"]',
        '[class*="list-item"]',
      ]
      for (const sel of selectorGroups) {
        const nodes = Array.from(document.querySelectorAll(sel))
        for (const card of nodes) {
          const text = (card.innerText || card.textContent || "").trim()
          if (!text || text.length < 4 || text.length > 1500) continue
          const linkEl = card.querySelector('a[href*="/video/"], a[href*="/note/"], a[href*="douyin.com"]')
          const postUrl = linkEl?.getAttribute("href") || ""
          const titleCandidates = Array.from(
            card.querySelectorAll('[class*="title"], [class*="desc"], [class*="name"], [class*="caption"], p, h3, h4'),
          )
            .map((el) => (el.textContent || "").replace(/\s+/g, " ").trim())
            .filter((t) => !isNoiseText(t) && t.length <= 200)
          const firstLine = text.split("\n").map((l) => l.trim()).find((l) => !isNoiseText(l) && l.length >= 4 && l.length <= 160) || ""
          const title = titleCandidates[0] || (linkEl?.getAttribute("title") || "").trim() || firstLine
          if (isNoiseText(title)) continue

          let views = extractLabeled(text, "播放[量数]?|观看[量数]?|浏览[量数]?")
          let likes = extractLabeled(text, "点赞[数]?|获赞|(?<![\\u4e00-\\u9fff])赞")
          let bookmarks = extractLabeled(text, "收藏[数]?")
          let comments = extractLabeled(text, "评论[数]?")
          let shares = extractLabeled(text, "分享[数]?|转发[数]?")

          if (views === null && likes === null && comments === null && bookmarks === null && shares === null) {
            const nums = []
            const spanSelector = '[class*="metric"] span, [class*="stat"] span, [class*="data"] span, [class*="count"] span, [class*="info"] span, [class*="icon"] + span, span'
            const scope = card.querySelector('[class*="metric"], [class*="stat"], [class*="data"], [class*="counts"], [class*="footer"]') || card
            for (const el of scope.querySelectorAll(spanSelector)) {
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

    return { loginGate: false, captchaDetected: false, metrics, posts, diagnostic: apiDiag }
  },
}
