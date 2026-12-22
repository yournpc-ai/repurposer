import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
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
    assert.equal(snap.platforms.youtube, true)
    assert.equal(snap.platforms.x, true)
    assert.equal(snap.platforms.xiaohongshu, false)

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

test("ExtensionBridgeServer aggregates 8 platforms (canonical + short keys) and routes new RPCs", async () => {
  const changeCount: Record<string, boolean>[] = []
  const bridge = new ExtensionBridgeServer({
    port: 0,
    onChanged: (snap) => changeCount.push({ ...snap.platforms }),
  })
  const port = await bridge.start()

  try {
    const extHeaders = {
      Origin: "chrome-extension://abcdefghijklmnop",
      "X-Rookie-Extension": "1",
    }
    // Client 1 signed into global platforms + Bilibili using canonical names
    const pollGlobal = fetch(
      `http://127.0.0.1:${port}/poll?cid=global&p=youtube:1,x:1,tiktok:0,instagram:1,xiaohongshu:0,douyin:0,bilibili:1,channels:0`,
      { headers: extHeaders },
    )
    await new Promise((r) => setTimeout(r, 30))

    // Client 2 signed into XHS & Douyin using short keys
    const pollCn = fetch(
      `http://127.0.0.1:${port}/poll?cid=cn&p=xhs:1,dy:1,wx:0,tt:0`,
      { headers: extHeaders },
    )
    await new Promise((r) => setTimeout(r, 30))

    const statuses = bridge.getPlatformStatuses()
    assert.deepEqual(statuses, {
      youtube: true,
      x: true,
      tiktok: false,
      instagram: true,
      xiaohongshu: true,
      douyin: true,
      bilibili: true,
      channels: false,
    })
    assert.equal(changeCount.length, 2)

    // openPublishPrefill for xiaohongshu must route to client "cn"
    const prefillPromise = bridge.openPublishPrefill({
      platform: "xiaohongshu",
      title: "Demo title",
      body: "Demo body",
      tags: ["AI", "效率"],
    })
    const cnRes = await pollCn
    assert.equal(cnRes.status, 200)
    const cnRpc = (await cnRes.json()) as { id: string; method: string; params: { platform: string } }
    assert.equal(cnRpc.method, "open_publish_prefill")
    assert.equal(cnRpc.params.platform, "xiaohongshu")

    await fetch(`http://127.0.0.1:${port}/reply`, {
      method: "POST",
      headers: { ...extHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        id: cnRpc.id,
        cid: "cn",
        ok: true,
        result: {
          opened: true,
          fileAttached: false,
          fieldsFilled: ["title", "body"],
          needsLogin: false,
          captchaDetected: false,
        },
      }),
    })
    const prefillOut = await prefillPromise
    assert.equal(prefillOut.opened, true)
    assert.deepEqual(prefillOut.fieldsFilled, ["title", "body"])

    // Re-poll cn for scoutProfile, and route readCreatorMetrics for bilibili to global
    const pollCn2 = fetch(`http://127.0.0.1:${port}/poll?cid=cn&p=xhs:1,dy:1`, { headers: extHeaders })
    await new Promise((r) => setTimeout(r, 30))

    const metricsPromise = bridge.readCreatorMetrics({ platform: "bilibili" })
    const globalRes = await pollGlobal
    const globalRpc = (await globalRes.json()) as { id: string; method: string; params: { platform: string } }
    assert.equal(globalRpc.method, "read_creator_metrics")
    assert.equal(globalRpc.params.platform, "bilibili")

    await fetch(`http://127.0.0.1:${port}/reply`, {
      method: "POST",
      headers: { ...extHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        id: globalRpc.id,
        cid: "global",
        ok: true,
        result: {
          platform: "bilibili",
          needsLogin: false,
          metrics: { views: 12345 },
          extractedAt: new Date().toISOString(),
        },
      }),
    })
    const metricsOut = await metricsPromise
    assert.equal(metricsOut.metrics.views, 12345)

    const profilePromise = bridge.scoutProfile({ platform: "douyin", handle: "rookie" })
    const cnRes2 = await pollCn2
    const cnRpc2 = (await cnRes2.json()) as { id: string; method: string; params: { platform: string } }
    assert.equal(cnRpc2.method, "scout_profile")
    assert.equal(cnRpc2.params.platform, "douyin")

    await fetch(`http://127.0.0.1:${port}/reply`, {
      method: "POST",
      headers: { ...extHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        id: cnRpc2.id,
        cid: "cn",
        ok: true,
        result: { platform: "douyin", needsLogin: false, items: [] },
      }),
    })
    const profileOut = await profilePromise
    assert.equal(profileOut.platform, "douyin")
  } finally {
    bridge.dispose()
  }
})

test("ExtensionBridgeServer serves one-time local media strictly to extension and deletes token after use", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rookie-media-test-"))
  const videoPath = join(dir, "sample-clip.mp4")
  const payload = Buffer.from("FAKE_MP4_BYTES_1234567890")
  writeFileSync(videoPath, payload)

  const bridge = new ExtensionBridgeServer({ port: 0 })
  await bridge.start()

  try {
    // Rejects directory paths
    assert.throws(() => bridge.registerOneTimeMedia(dir, "video/mp4"))

    const reg = bridge.registerOneTimeMedia(videoPath, "video/mp4", 30_000)
    assert.equal(reg.filename, "sample-clip.mp4")
    assert.equal(reg.sizeBytes, payload.byteLength)
    assert.ok(reg.url.startsWith(`http://127.0.0.1:${bridge.port}/media/`))

    // Normal webpage / missing header must be blocked with 403
    const evilRes = await fetch(reg.url, { headers: { Origin: "https://evil.example" } })
    assert.equal(evilRes.status, 403)
    const noExtRes = await fetch(reg.url)
    assert.equal(noExtRes.status, 403)

    // Extension request succeeds once with exact bytes and headers
    const extHeaders = {
      Origin: "chrome-extension://abcdefghijklmnop",
      "X-Rookie-Extension": "1",
    }
    const okRes = await fetch(reg.url, { headers: extHeaders })
    assert.equal(okRes.status, 200)
    assert.equal(okRes.headers.get("content-type"), "video/mp4")
    assert.equal(okRes.headers.get("content-length"), String(payload.byteLength))
    assert.equal(okRes.headers.get("cache-control"), "no-store")
    const received = Buffer.from(await okRes.arrayBuffer())
    assert.deepEqual(received, payload)

    // Second fetch must return 404 (one-time token deleted)
    const secondRes = await fetch(reg.url, { headers: extHeaders })
    assert.equal(secondRes.status, 404)

    // Expired token must return 404
    const expiredReg = bridge.registerOneTimeMedia(videoPath, "video/mp4", 1_000)
    await new Promise((r) => setTimeout(r, 1_050))
    const expiredRes = await fetch(expiredReg.url, { headers: extHeaders })
    assert.equal(expiredRes.status, 404)
  } finally {
    bridge.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})
