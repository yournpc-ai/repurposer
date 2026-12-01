// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest"

import { createRookieRuntimeBridge, isRuntimeIdentity, resolveRuntimeEntryUrl } from "./rookieRuntimeBridge"

const identity = {
  version_id: "00000000-0000-4000-8000-000000000002",
  content_digest: "a".repeat(64),
}
const newer = { version_id: "00000000-0000-4000-8000-000000000003", content_digest: "b".repeat(64) }
const hit = {
  scene_id: "motion", clip_id: "tile-clip", object_id: "tile", object_kind: "shape",
  bbox: { x: 0.25, y: 0.25, width: 0.25, height: 0.5 },
}
const cleanup: Array<() => void> = []
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose()
  document.body.replaceChildren()
  vi.useRealTimers()
})

function mount(version = identity) {
  const frame = document.createElement("iframe")
  document.body.append(frame)
  const peer = frame.contentWindow!
  const sent = vi.spyOn(peer, "postMessage").mockImplementation(() => undefined)
  const bridge = createRookieRuntimeBridge(frame, version, 90)
  cleanup.push(bridge.dispose)
  function receive(message: Record<string, unknown>, source: Window | null = peer, origin = "null") {
    window.dispatchEvent(new MessageEvent("message", {
      data: { channel: "rookie-runtime-v1", ...version, ...message }, source, origin,
    }))
  }
  function requestId(index: number) {
    return (sent.mock.calls[index][0] as { request_id: string }).request_id
  }
  return { frame, peer, bridge, sent, receive, requestId }
}

describe("v1 iframe mount", () => {
  it("accepts only the bound opaque window and exact version/channel envelopes, including ready", async () => {
    const { bridge, receive, sent } = mount()
    let ready = false
    const handshake = bridge.ready.then(() => { ready = true })
    receive({ type: "ready" }, window)
    receive({ type: "ready" }, null)
    receive({ type: "ready" }, undefined, "https://studio.example")
    receive({ type: "ready", channel: "other" })
    receive({ type: "ready", version_id: newer.version_id })
    receive({ type: "ready", content_digest: newer.content_digest })
    receive({ type: "ready", request_id: "unexpected" })
    await Promise.resolve()
    expect(ready).toBe(false)
    await expect(bridge.play()).rejects.toThrow("unavailable")
    expect(sent).not.toHaveBeenCalled()
    receive({ type: "ready" })
    await handshake
    expect(ready).toBe(true)
  })

  it("correlates out-of-order responses by ID, direction, response type and committed frame", async () => {
    const { bridge, receive, sent, requestId } = mount()
    receive({ type: "ready" })
    const first = bridge.seek(42)
    const second = bridge.seek(43)
    const play = bridge.play()
    const pause = bridge.pause()
    expect(sent.mock.calls[0]).toEqual([{
      channel: "rookie-runtime-v1", ...identity, request_id: requestId(0), type: "seek", frame: 42,
    }, "*"])
    expect(new Set([0, 1, 2, 3].map(requestId)).size).toBe(4)
    let settled = false
    first.then(() => { settled = true })
    const firstReply = { type: "seeked", frame: 42, request_id: requestId(0) }
    receive({ ...firstReply, type: "seek" })
    receive({ ...firstReply, frame: 43 })
    receive({ ...firstReply, request_id: "unknown" })
    receive({ ...firstReply, version_id: newer.version_id })
    receive({ ...firstReply, content_digest: newer.content_digest })
    receive({ ...firstReply, extra: true })
    receive(firstReply, window)
    receive(firstReply, undefined, "https://runtime.example")
    receive({ type: "paused", request_id: requestId(3) })
    receive({ type: "playing", request_id: requestId(2) })
    receive({ type: "seeked", frame: 43, request_id: requestId(1) })
    await Promise.all([pause, play, second])
    expect(settled).toBe(false)
    receive(firstReply)
    await first
    expect(settled).toBe(true)
  })

  it("validates the normalized viewport, nested hit identity, nullable miss and ordered box hits", async () => {
    const { bridge, receive, requestId, sent } = mount()
    receive({ type: "ready" })
    await expect(bridge.seek(90)).rejects.toThrow("invalid_frame")
    await expect(bridge.seek(0.5)).rejects.toThrow("invalid_frame")
    await expect(bridge.hitTest({ x: NaN, y: 0 })).rejects.toThrow()
    await expect(bridge.hitTestBox({ x: 0.9, y: 0, width: 0.2, height: 1 })).rejects.toThrow()
    await expect(bridge.hitTestBox({ x: 0, y: 0, width: 0, height: 1 })).rejects.toThrow()
    expect(sent).not.toHaveBeenCalled()
    const point = bridge.hitTest({ x: 0, y: 1 })
    const box = bridge.hitTestBox({ x: 0, y: 0, width: 1, height: 1 })
    const pointId = requestId(0), boxId = requestId(1)
    const reply = { type: "hit_result", request_id: pointId }
    receive({ ...reply, hit: { ...hit, scene_id: "" } })
    receive({ ...reply, hit: { ...hit, clip_id: null } })
    receive({ ...reply, hit: { ...hit, object_id: 2 } })
    receive({ ...reply, hit: { ...hit, object_kind: "" } })
    receive({ ...reply, hit: { ...hit, bbox: { ...hit.bbox, y: 0.9 } } })
    receive({ ...reply, hit: { ...hit, bbox: { ...hit.bbox, extra: true } } })
    receive({ ...reply, hit: { ...hit, extra: true } })
    receive({ ...reply, hit: null })
    await expect(point).resolves.toBeNull()
    receive({ type: "box_result", request_id: boxId, hits: [hit, null] })
    const hits = [hit, { ...hit, object_id: "background" }]
    receive({ type: "box_result", request_id: boxId, hits })
    await expect(box).resolves.toEqual(hits)
  })

  it("rejects only the request carrying a recognized v1 error", async () => {
    const { receive, bridge, requestId } = mount()
    receive({ type: "ready" })
    const seek = bridge.seek(10)
    receive({ type: "error", request_id: requestId(0), code: "unexpected_error" })
    receive({ type: "error", request_id: requestId(0), code: "invalid_override" })
    await expect(seek).rejects.toThrow("invalid_override")
  })

  it("resets pending work and refuses messages from the previous mount", async () => {
    const old = mount()
    old.receive({ type: "ready" })
    const pending = old.bridge.hitTest({ x: 0.5, y: 0.5 })
    const result = expect(pending).rejects.toMatchObject({ name: "AbortError" })
    old.bridge.dispose()
    await result
    await expect(old.bridge.pause()).rejects.toThrow("unavailable")
    const next = mount(newer)
    next.receive({ type: "ready" })
    const point = next.bridge.hitTest({ x: 0.5, y: 0.5 })
    const reply = { type: "hit_result", request_id: next.requestId(0), hit }
    next.receive(reply, old.peer)
    next.receive({ ...reply, ...identity })
    next.receive({ ...reply, request_id: old.requestId(0) })
    next.receive({ ...reply, hit: null })
    await expect(point).resolves.toBeNull()
  })

  it("expires a missing ready, pending requests, and removes timers on disposal", async () => {
    vi.useFakeTimers()
    const unopened = mount()
    const readiness = expect(unopened.bridge.ready).rejects.toThrow("readiness timed out")
    await vi.runAllTimersAsync()
    await readiness
    unopened.receive({ type: "ready" })
    await expect(unopened.bridge.play()).rejects.toThrow("unavailable")
    const live = mount()
    live.receive({ type: "ready" })
    const request = expect(live.bridge.play()).rejects.toThrow("request timed out")
    await vi.runAllTimersAsync()
    await request
    const pending = expect(live.bridge.pause()).rejects.toMatchObject({ name: "AbortError" })
    live.bridge.dispose()
    await pending
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe("controlled preview entry", () => {
  const page = "https://studio.example/chat/1"
  const api = "https://api.example:8443/v1"
  const resolve = (url: string, development = false) => resolveRuntimeEntryUrl(url, page, api, development)

  it("requires a v1 UUID and lowercase SHA-256", () => {
    expect(isRuntimeIdentity({ ...identity, entry_url: "/entry" })).toBe(true)
    expect(isRuntimeIdentity({ ...identity, version_id: "current" })).toBe(false)
    expect(isRuntimeIdentity({ ...identity, content_digest: "A".repeat(64) })).toBe(false)
  })

  it("allows same-origin and configured API HTTPS documents", () => {
    expect(resolve("/runtime/index.html?q=a")).toBe("https://studio.example/runtime/index.html?q=a")
    expect(resolve("https://api.example:8443/runtime")).toBe("https://api.example:8443/runtime")
    expect(resolve("https://api.example/runtime")).toBeNull()
    expect(resolve("https://api.example.evil.test:8443/runtime")).toBeNull()
    expect(resolve("https://other.example/index.html")).toBeNull()
    expect(resolve("https://user:password@studio.example/index.html")).toBeNull()
    expect(resolve("http://localhost:8000/r")).toBeNull()
    expect(resolve("//studio.example/index.html")).toBeNull()
    expect(resolve("blob:https://studio.example/123")).toBeNull()
    expect(resolve("data:text/html,preview")).toBeNull()
    expect(resolve("javascript:void(0)")).toBeNull()
  })

  it("allows HTTP loopback and relative same-origin development entries", () => {
    expect(resolve("http://localhost:4321/entry", true)).toBe("http://localhost:4321/entry")
    expect(resolve("http://127.0.0.1:4321/entry", true)).toBe("http://127.0.0.1:4321/entry")
    expect(resolve("http://localhost.other.tld/entry", true)).toBeNull()
    expect(resolve("http://api.example:8443/entry", true)).toBeNull()
    const lan = "http://devbox.local:3000/session"
    expect(resolveRuntimeEntryUrl("./entry", lan, api, true)).toBe("http://devbox.local:3000/entry")
    expect(resolveRuntimeEntryUrl("./entry", lan, api, false)).toBeNull()
  })
})
