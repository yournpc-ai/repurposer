const PLATFORM_IDS = [
  "youtube",
  "x",
  "tiktok",
  "instagram",
  "xiaohongshu",
  "douyin",
  "bilibili",
  "channels",
]

function setDot(id, signedIn) {
  const el = document.getElementById(`dot-${id}`)
  if (!el) return
  el.className = `dot ${signedIn ? "ok" : "off"}`
  el.title = signedIn ? "已登录" : "未登录"
}

function setLoading(loading) {
  const btn = document.getElementById("reconnect")
  const spinner = document.getElementById("reconnect-spinner")
  const label = document.getElementById("reconnect-label")
  if (btn) btn.disabled = loading
  if (spinner) spinner.hidden = !loading
  if (label) label.textContent = loading ? "正在连接 Rookie Desktop…" : "重新连接 Rookie Desktop"
}

function setHint(text) {
  const hint = document.getElementById("reconnect-hint")
  if (!hint) return
  hint.textContent = text || ""
  hint.hidden = !text
}

function renderState(res) {
  if (!res) return
  const connected = Boolean(res.connected)
  const connectedEl = document.getElementById("connected-status")
  const reconnectBtn = document.getElementById("reconnect")
  if (connectedEl) connectedEl.hidden = !connected
  if (reconnectBtn) reconnectBtn.hidden = connected
  if (connected) setHint("")

  const map = res.status?.platforms || {}
  for (const id of PLATFORM_IDS) {
    const signedIn = Boolean(map[id] ?? res.status?.[id]?.signedIn)
    setDot(id, signedIn)
  }
}

function refresh() {
  chrome.runtime.sendMessage({ type: "popup_status" }, (res) => {
    if (chrome.runtime.lastError || !res) {
      renderState({ connected: false, status: {} })
      return
    }
    renderState(res)
  })
}

document.getElementById("reconnect").addEventListener("click", () => {
  setLoading(true)
  setHint("")
  const startedAt = Date.now()
  chrome.runtime.sendMessage({ type: "reconnect" }, (res) => {
    const remaining = Math.max(0, 320 - (Date.now() - startedAt))
    setTimeout(() => {
      setLoading(false)
      if (chrome.runtime.lastError || !res) {
        renderState({ connected: false, status: {} })
        setHint("未能连接到桌面端，请先打开 Rookie Desktop")
        return
      }
      renderState(res)
      if (!res.connected) {
        setHint("未检测到 Rookie Desktop，请确认桌面端已打开")
      }
    }, remaining)
  })
})

refresh()
