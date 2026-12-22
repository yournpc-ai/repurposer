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

function setBadge(el, ok, yesText, noText) {
  if (!el) return
  el.textContent = ok ? yesText : noText
  el.className = `badge ${ok ? "ok" : "off"}`
}

function setDot(id, signedIn) {
  const el = document.getElementById(`dot-${id}`)
  if (!el) return
  el.className = `dot ${signedIn ? "ok" : "off"}`
  el.title = signedIn ? "已登录" : "未登录"
}

function refresh() {
  chrome.runtime.sendMessage({ type: "popup_status" }, (res) => {
    if (!res) return
    setBadge(document.getElementById("bridge"), Boolean(res.connected), "已连接", "等待桌面端")
    const map = res.status?.platforms || {}
    for (const id of PLATFORM_IDS) {
      const signedIn = Boolean(map[id] ?? res.status?.[id]?.signedIn)
      setDot(id, signedIn)
    }
  })
}

document.getElementById("reconnect").addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "reconnect" }, () => {
    setTimeout(refresh, 500)
  })
})

refresh()
