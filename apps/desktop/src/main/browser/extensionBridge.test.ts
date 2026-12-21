import assert from "node:assert/strict"
import test from "node:test"

import { ExtensionBridgeServer } from "./extensionBridge"

test("ExtensionBridgeServer rejects untrusted web origins and completes Chrome extension RPC round-trip", async () => {
  const bridge = new ExtensionBridgeServer({ port: 0 })
  const port = await bridge.start()

  try {
    // Local guided install page & read-only status endpoint work in the browser
    const installRes = await fetch(`http://127.0.0.1:${port}/install`)
    assert.equal(installRes.status, 200)
    const installHtml = await installRes.text()
    assert.ok(installHtml.includes("chrome://extensions"))

    const statusBefore = (await (await fetch(`http://127.0.0.1:${port}/status`)).json()) as {
      connected: boolean
    }
    assert.equal(statusBefore.connected, false)

    // Untrusted website origin must be rejected with 403 on RPC endpoints
    const badRes = await fetch(`http://127.0.0.1:${port}/poll`, {
      headers: {
        Origin: "https://evil.example",
        "X-Rookie-Extension": "1",
      },
    })
    assert.equal(badRes.status, 403)

    // Simulate Chrome MV3 extension opening a long-poll with live login flags
    const extHeaders = {
      Origin: "chrome-extension://abcdefghijklmnop",
      "X-Rookie-Extension": "1",
    }
    const pollPromise = fetch(`http://127.0.0.1:${port}/poll?yt=1&x=1`, { headers: extHeaders })

    // Wait briefly for poll to register
    await new Promise((r) => setTimeout(r, 40))
    const snap = bridge.getSnapshot()
    assert.equal(snap.connected, true)
    assert.equal(snap.youtubeSignedIn, true)
    assert.equal(snap.xSignedIn, true)

    // Desktop dispatches a scout RPC -> extension receives it immediately on the hanging poll
    const rpcPromise = bridge.scout("youtube", "AI video editor", 5)
    const pollRes = await pollPromise
    assert.equal(pollRes.status, 200)
    const rpc = (await pollRes.json()) as { id: string; method: string; params: { platform: string; query: string } }
    assert.equal(rpc.method, "scout")
    assert.equal(rpc.params.platform, "youtube")

    // Extension posts result back to /reply
    const replyRes = await fetch(`http://127.0.0.1:${port}/reply`, {
      method: "POST",
      headers: { ...extHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        id: rpc.id,
        ok: true,
        result: {
          platform: "youtube",
          query: "AI video editor",
          needsLogin: false,
          items: [
            {
              platform: "youtube",
              title: "AI Video Editing 2026",
              author: "StudioLab",
              url: "https://www.youtube.com/watch?v=xyz123",
              snippet: "Fast workflow",
            },
          ],
        },
      }),
    })
    assert.equal(replyRes.status, 200)

    const scoutResult = await rpcPromise
    assert.equal(scoutResult.items.length, 1)
    assert.equal(scoutResult.items[0]?.url, "https://www.youtube.com/watch?v=xyz123")
  } finally {
    bridge.dispose()
  }
})
