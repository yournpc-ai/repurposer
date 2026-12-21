import assert from "node:assert/strict"
import test from "node:test"

import { ExtensionBridgeServer } from "./extensionBridge"

test("ExtensionBridgeServer rejects untrusted web origins and completes Chrome extension RPC round-trip", async () => {
  const bridge = new ExtensionBridgeServer({ port: 0 })
  const port = await bridge.start()

  try {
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

test("ExtensionBridgeServer supports multiple Chrome profiles without 204 ping-pong flicker and routes RPC to signed-in profile", async () => {
  const changes: Array<{ yt: boolean; x: boolean }> = []
  const bridge = new ExtensionBridgeServer({
    port: 0,
    onChanged: (snap) => changes.push({ yt: snap.youtubeSignedIn, x: snap.xSignedIn }),
  })
  const port = await bridge.start()

  try {
    const extHeaders = {
      Origin: "chrome-extension://abcdefghijklmnop",
      "X-Rookie-Extension": "1",
    }
    // Profile A (signed into YouTube + X) and Profile B (only YouTube) connect concurrently
    const pollA = fetch(`http://127.0.0.1:${port}/poll?cid=profile-a&yt=1&x=1`, { headers: extHeaders })
    await new Promise((r) => setTimeout(r, 30))
    const pollB = fetch(`http://127.0.0.1:${port}/poll?cid=profile-b&yt=1&x=0`, { headers: extHeaders })
    await new Promise((r) => setTimeout(r, 30))

    // Neither client should have been kicked out, and aggregated snapshot stays stably signed in!
    const snap = bridge.getSnapshot()
    assert.equal(snap.connected, true)
    assert.equal(snap.youtubeSignedIn, true)
    assert.equal(snap.xSignedIn, true)
    // Only 1 state transition (false -> true), zero oscillation!
    assert.equal(changes.length, 1)

    // Dispatching an X scout RPC must route specifically to Profile A (not Profile B)
    const rpcPromise = bridge.scout("x", "AI video editor", 5)
    const resA = await pollA
    assert.equal(resA.status, 200)
    const rpc = (await resA.json()) as { id: string; method: string }
    assert.equal(rpc.method, "scout")

    await fetch(`http://127.0.0.1:${port}/reply`, {
      method: "POST",
      headers: { ...extHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        id: rpc.id,
        cid: "profile-a",
        ok: true,
        result: { platform: "x", query: "AI video editor", needsLogin: false, items: [] },
      }),
    })
    const out = await rpcPromise
    assert.equal(out.platform, "x")
    // Clean up pending pollB on dispose
    void pollB.catch(() => undefined)
  } finally {
    bridge.dispose()
  }
})

test("ExtensionBridgeServer isolates two legacy Chrome profiles without cid sharing the same Origin", async () => {
  const changes: Array<{ yt: boolean; x: boolean }> = []
  const bridge = new ExtensionBridgeServer({
    port: 0,
    onChanged: (snap) => changes.push({ yt: snap.youtubeSignedIn, x: snap.xSignedIn }),
  })
  const port = await bridge.start()

  try {
    const extHeaders = {
      Origin: "chrome-extension://sameextensionid",
      "X-Rookie-Extension": "1",
    }
    // Two separate sockets without ?cid= must NOT collide or oscillate
    const poll1 = fetch(`http://127.0.0.1:${port}/poll?yt=1&x=1`, { headers: extHeaders })
    await new Promise((r) => setTimeout(r, 30))
    const poll2 = fetch(`http://127.0.0.1:${port}/poll?yt=1&x=0`, { headers: extHeaders })
    await new Promise((r) => setTimeout(r, 30))

    const snap = bridge.getSnapshot()
    assert.equal(snap.connected, true)
    assert.equal(snap.youtubeSignedIn, true)
    assert.equal(snap.xSignedIn, true)
    assert.equal(changes.length, 1)
    void poll1.catch(() => undefined)
    void poll2.catch(() => undefined)
  } finally {
    bridge.dispose()
  }
})
