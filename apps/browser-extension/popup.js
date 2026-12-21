function setBadge(el, ok, yesText, noText) {
  el.textContent = ok ? yesText : noText
  el.className = `badge ${ok ? "ok" : "off"}`
}

function refresh() {
  chrome.runtime.sendMessage({ type: "popup_status" }, (res) => {
    if (!res) return
    setBadge(document.getElementById("bridge"), res.connected, "Connected", "Waiting for Desktop")
    setBadge(document.getElementById("yt"), Boolean(res.status?.youtube?.signedIn), "Signed in", "Public mode")
    setBadge(document.getElementById("x"), Boolean(res.status?.x?.signedIn), "Signed in", "Not signed in")
  })
}

document.getElementById("reconnect").addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "reconnect" }, () => {
    setTimeout(refresh, 500)
  })
})

refresh()
