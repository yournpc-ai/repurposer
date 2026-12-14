// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { createRef } from "react"
import { I18nextProvider } from "react-i18next"
import { afterEach, expect, it, vi } from "vitest"

import { MentionEditor, type MentionEditorHandle } from "@/components/mentions/MentionEditor"
import { createI18n } from "@/lib/i18n"
import type { ChatMention } from "@/lib/mentions"
import type { RuntimeIdentity } from "@/lib/rookieRuntimeBridge"
import type { HtmlRuntimePreview } from "@/lib/workbench"
import { LiveRuntimeIframePlayer } from "./LiveRuntimeIframePlayer"

const audio = vi.hoisted(() => ({
  prepare: vi.fn(async () => {}), play: vi.fn(), pause: vi.fn(),
  seek: vi.fn(), dispose: vi.fn(async () => {}),
}))
vi.mock("@/lib/fourBusWebAudio", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/fourBusWebAudio")>(),
  createFourBusWebAudio: () => audio,
}))

const english = createI18n("en")
const compositionId = "00000000-0000-4000-8000-000000000001"
const original = { version_id: "00000000-0000-4000-8000-000000000002", content_digest: "a".repeat(64) }
const revision = { version_id: "00000000-0000-4000-8000-000000000003", content_digest: "b".repeat(64) }
const object = {
  scene_id: "intro", clip_id: "hero-title", object_id: "Headline", object_kind: "text",
  bbox: { x: 0.125, y: 0.25, width: 0.5, height: 0.375 },
}
function descriptor(identity: RuntimeIdentity): HtmlRuntimePreview {
  const manifest = {
    contract_version: 1 as const, mode: "preview_live" as const, entry: "index.html",
    provenance: { ...identity, composition_id: compositionId, runtime_digest: "c".repeat(64) },
    duration_frames: 90, output: { width: 320, height: 160, timebase: 90000, fps: { num: 30, den: 1 } },
    scenes: [{ scene_id: "intro", start_frame: 0, end_frame: 90, heavy_3d: false, scene_digest: "d".repeat(64) }],
    assets: [{ path: "index.html", sha256: "e".repeat(64) }, { path: "voice.wav", sha256: "f".repeat(64) }],
    audio_buses: ["voice", "music", "sfx", "foley"].map(bus => ({ bus, fx_chain: { version: 1, nodes: [] } })),
  }
  return {
    opening_frame: 0,
    entry_url: "http://localhost/preview/" + identity.version_id + "/index.html", manifest,
    audio_events: [{
      bus: "voice", source_sha256: "f".repeat(64), start_sample: 0, duration_samples: 48000,
      source_in_sample: 0, source_out_sample: 48000, gain_db: 0, fade_in_samples: 0, fade_out_samples: 0, ducking: false,
    }],
  }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

function mount(openingFrame = 0, startSeconds?: number) {
  const editor = createRef<MentionEditorHandle>()
  const onChange = vi.fn<(text: string, mentions: ChatMention[]) => void>()
  const onCite = vi.fn((mention: ChatMention) => {
    editor.current!.insertMention(mention)
    return true
  })
  const view = (identity: RuntimeIdentity) => (
    <I18nextProvider i18n={english}>
      <LiveRuntimeIframePlayer preview={{ ...descriptor(identity), opening_frame: openingFrame }} versionId={identity.version_id}
        compositionId={compositionId} contentDigest={identity.content_digest} startSeconds={startSeconds} onCite={onCite} />
      <MentionEditor ref={editor} onChange={onChange} onSubmit={vi.fn()} />
    </I18nextProvider>
  )
  const app = render(view(original))
  return {
    editor, onChange, onCite,
    frame: () => app.container.querySelector("iframe")!,
    revise: () => app.rerender(view(revision)),
  }
}

function runtime(frame: HTMLIFrameElement, identity: RuntimeIdentity) {
  const peer = frame.contentWindow!
  const post = vi.spyOn(peer, "postMessage").mockImplementation(() => undefined)
  function requests(type: string) {
    return post.mock.calls.map(([message]) => message as {
      type: string; request_id: string; frame: number; point?: unknown; box?: unknown
    }).filter(command => command.type === type)
  }
  async function send(message: Record<string, unknown>) {
    await act(async () => {
      window.dispatchEvent(new MessageEvent("message", {
        data: { channel: "rookie-runtime-v1", ...identity, ...message }, source: peer, origin: "null",
      }))
    })
  }
  return { post, requests, send }
}

function surface(mode: "point" | "box") {
  const overlay = document.querySelector<HTMLElement>(`[data-runtime-selection="${mode}"]`)!
  // 2:1 content fills x=10..410, y=120..320 within a 400 px square.
  vi.spyOn(overlay.parentElement!, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 20, 400, 400))
  return overlay
}
async function clickPoint(overlay: HTMLElement, x: number, y: number) {
  await act(async () => { fireEvent.click(overlay, { clientX: x, clientY: y }) })
}

it("opens a timed workbench link at the requested project frame instead of the poster", async () => {
  const app = mount(2, 1.5)
  const transport = runtime(app.frame(), original)
  await transport.send({ type: "ready" })
  expect(transport.requests("seek").map(request => request.frame)).toEqual([45])
})

it("mounts a scripts-only preview at frame zero, ignores the letterbox and cites a hit into the editor", async () => {
  const app = mount()
  const frame = app.frame()
  expect(frame.getAttribute("src")).toBe(descriptor(original).entry_url)
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts")
  const transport = runtime(frame, original)
  const overlay = surface("point")
  await clickPoint(overlay, 90, 170)
  expect(transport.post).not.toHaveBeenCalled()
  await transport.send({ type: "ready" })
  expect(transport.post).not.toHaveBeenCalled()
  await clickPoint(overlay, 90, 70)
  expect(transport.post).not.toHaveBeenCalled()
  await clickPoint(overlay, 90, 170)
  const [command] = transport.requests("hit_test")
  expect(command.point).toEqual({ x: 0.2, y: 0.25 })
  expect(transport.post.mock.lastCall?.[1]).toBe("*")
  await transport.send({ type: "hit_result", request_id: command.request_id, hit: object })
  const outline = screen.getAllByText("0s · Selection 1")[0].parentElement!
  expect([outline.style.left, outline.style.top, outline.style.width, outline.style.height])
    .toEqual(["12.5%", "25%", "50%", "37.5%"])
  fireEvent.click(screen.getByRole("button", { name: "Reference 0s · Selection 1 in chat" }))
  expect(app.onCite).toHaveBeenCalledOnce()
  expect(app.onChange.mock.lastCall?.[1]).toMatchObject([{
    type: "runtime_object", target: { ...original, frame: 0, ...object },
  }])
  expect(app.editor.current!.getSubmitText()).toContain("@0s · Selection 1")
})

it("inserts a reverse drag into the composer as one region with all overlapping targets", async () => {
  const app = mount()
  const transport = runtime(app.frame(), original)
  await transport.send({ type: "ready" })
  fireEvent.click(screen.getByRole("button", { name: "Select a region" }))
  const overlay = surface("box")
  Object.defineProperty(overlay, "setPointerCapture", { value: vi.fn(), configurable: true })
  const pointer = { button: 0, pointerId: 3 }
  await act(async () => {
    fireEvent.pointerDown(overlay, { ...pointer, clientX: 310, clientY: 270 })
    fireEvent.pointerMove(overlay, { ...pointer, clientX: 210, clientY: 220 })
    fireEvent.pointerUp(overlay, { ...pointer, clientX: 110, clientY: 170 })
  })
  const [command] = transport.requests("hit_test_box")
  expect(command.box).toEqual({ x: 0.25, y: 0.25, width: 0.5, height: 0.5 })
  const background = {
    ...object, clip_id: "background-clip", object_id: "Backdrop", object_kind: "shape",
    bbox: { x: 0, y: 0, width: 1, height: 1 },
  }
  await transport.send({ type: "box_result", request_id: command.request_id, hits: [object, background] })
  expect(app.onCite).toHaveBeenCalledOnce()
  expect(app.editor.current!.getSubmitText()).toContain("@0s · Selected region")
  expect(app.onChange.mock.lastCall?.[1]).toEqual([expect.objectContaining({
    target: { ...original, frame: 0, ...object, bbox: command.box },
    additionalTargets: [{ ...original, frame: 0, ...background, bbox: command.box }],
  })])
})

it("drops a late hit after changing the mounted version and content digest", async () => {
  const app = mount()
  const firstFrame = app.frame()
  const old = runtime(firstFrame, original)
  await old.send({ type: "ready" })
  await clickPoint(surface("point"), 210, 220)
  const [request] = old.requests("hit_test")
  app.revise()
  expect(app.frame()).not.toBe(firstFrame)
  const current = runtime(app.frame(), revision)
  await current.send({ type: "ready" })
  await old.send({ type: "hit_result", request_id: request.request_id, hit: object })
  expect(screen.queryByRole("button", { name: "Reference 0s · Selection 1 in chat" })).toBeNull()
  expect(app.onCite).not.toHaveBeenCalled()
  await clickPoint(surface("point"), 210, 220)
  const [newRequest] = current.requests("hit_test")
  await current.send({ type: "hit_result", request_id: newRequest.request_id, hit: object })
  fireEvent.click(screen.getByRole("button", { name: "Reference 0s · Selection 1 in chat" }))
  expect(app.onChange.mock.lastCall?.[1]).toMatchObject([{ target: { ...revision, frame: 0, ...object } }])
})

function frameClock() {
  let now = 1000, frameId = 0
  const callbacks = new Map<number, FrameRequestCallback>()
  vi.spyOn(performance, "now").mockImplementation(() => now)
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
    callbacks.set(++frameId, fn)
    return frameId
  })
  vi.stubGlobal("cancelAnimationFrame", (id: number) => callbacks.delete(id))
  return async function advance(ms: number) {
    now += ms
    const waiting = Array.from(callbacks.values())
    callbacks.clear()
    await act(async () => { waiting.forEach(fn => fn(now)) })
  }
}

it("selects the parked title frame and starts playback from zero", async () => {
  frameClock()
  const app = mount(12)
  const transport = runtime(app.frame(), original)
  await transport.send({ type: "ready" })
  const [poster] = transport.requests("seek")
  expect(poster.frame).toBe(12)
  await transport.send({ type: "seeked", request_id: poster.request_id, frame: 12 })
  await clickPoint(surface("point"), 90, 170)
  const [hit] = transport.requests("hit_test")
  await transport.send({ type: "hit_result", request_id: hit.request_id, hit: object })
  fireEvent.click(screen.getByRole("button", { name: "Reference 0.4s · Selection 1 in chat" }))
  expect(app.onChange.mock.lastCall?.[1]).toMatchObject([{ target: { frame: 12 } }])
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Play draft" })) })
  const [, start] = transport.requests("seek")
  expect(start.frame).toBe(0)
  await transport.send({ type: "seeked", request_id: start.request_id, frame: 0 })
  expect(audio.play).toHaveBeenCalledWith(0)
})

it("advances playback through acknowledged, serial seeks and stops the clock on pause", async () => {
  const advance = frameClock()
  const app = mount()
  const transport = runtime(app.frame(), original)
  await transport.send({ type: "ready" })
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Play draft" })) })
  expect(transport.requests("play")).toHaveLength(0)
  expect(audio.play).toHaveBeenCalledWith(0)
  await advance(0)
  await advance(100)
  const [first] = transport.requests("seek")
  expect(first.frame).toBeGreaterThan(0)
  await advance(100)
  expect(transport.requests("seek")).toHaveLength(1)
  await transport.send({ type: "seeked", request_id: first.request_id, frame: first.frame })
  await advance(100)
  const [, next] = transport.requests("seek")
  expect(next.frame).toBeGreaterThan(first.frame)
  await transport.send({ type: "seeked", request_id: next.request_id, frame: next.frame })
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Pause draft" })) })
  expect(transport.requests("pause")).toHaveLength(0)
  expect(audio.pause).toHaveBeenCalled()
  const count = transport.requests("seek").length
  await advance(500)
  expect(transport.requests("seek")).toHaveLength(count)

  const slider = screen.getByRole("slider", { name: "Draft frame" }) as HTMLInputElement
  await act(async () => { fireEvent.change(slider, { target: { value: "45" } }) })
  const scrub = transport.requests("seek").at(-1)!
  expect(scrub.frame).toBe(45)
  expect(audio.seek).not.toHaveBeenCalled()
  await transport.send({ type: "seeked", request_id: scrub.request_id, frame: 45 })
  expect(slider.value).toBe("45")
  expect(audio.seek).toHaveBeenCalledWith(1.5)
  await clickPoint(surface("point"), 210, 220)
  const [lookup] = transport.requests("hit_test")
  await transport.send({ type: "hit_result", request_id: lookup.request_id, hit: object })
  fireEvent.click(screen.getByRole("button", { name: "Reference 1.5s · Selection 1 in chat" }))
  expect(app.onChange.mock.lastCall?.[1]).toMatchObject([{ target: { ...original, frame: 45, ...object } }])
})

it("keeps the visual draft selectable when audio preparation fails", async () => {
  audio.prepare.mockRejectedValueOnce(new Error("Audio source cannot be decoded"))
  const app = mount()
  const frame = app.frame()
  const transport = runtime(frame, original)
  await transport.send({ type: "ready" })
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Play draft" })) })
  expect(audio.pause).toHaveBeenCalled()
  expect(audio.dispose).toHaveBeenCalledOnce()
  expect(audio.play).not.toHaveBeenCalled()
  expect(transport.requests("play")).toHaveLength(0)
  expect(screen.getByRole("alert").textContent).toBe(english.t("workbench.player.live.audioError"))
  expect(app.frame()).toBe(frame)
  await clickPoint(surface("point"), 210, 220)
  const [lookup] = transport.requests("hit_test")
  expect(lookup.point).toEqual({ x: 0.5, y: 0.5 })
  await transport.send({ type: "hit_result", request_id: lookup.request_id, hit: object })
  fireEvent.click(screen.getByRole("button", { name: "Reference 0s · Selection 1 in chat" }))
  expect(app.onChange.mock.lastCall?.[1]).toMatchObject([{ target: { ...original, frame: 0, ...object } }])
})

it("stops the playing clock and waits for an in-flight seek before querying the selected frame", async () => {
  const advance = frameClock()
  const app = mount()
  const transport = runtime(app.frame(), original)
  await transport.send({ type: "ready" })
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Play draft" })) })
  await advance(100)
  const [seek] = transport.requests("seek")
  expect(seek.frame).toBe(3)
  await clickPoint(surface("point"), 210, 220)
  expect(audio.pause).toHaveBeenCalled()
  expect(transport.requests("hit_test")).toHaveLength(0)
  await advance(500)
  expect(transport.requests("seek")).toHaveLength(1)
  await transport.send({ type: "seeked", request_id: seek.request_id, frame: seek.frame })
  const [lookup] = transport.requests("hit_test")
  await transport.send({ type: "hit_result", request_id: lookup.request_id, hit: object })
  fireEvent.click(screen.getByRole("button", { name: "Reference 0.1s · Selection 1 in chat" }))
  expect(app.onChange.mock.lastCall?.[1]).toMatchObject([{ target: { ...original, frame: 3, ...object } }])
  await advance(500)
  expect(transport.requests("seek")).toHaveLength(1)
  expect(audio.play).toHaveBeenCalledOnce()
})

it("submits only the latest scrub target behind an in-flight playback frame", async () => {
  const advance = frameClock()
  const app = mount()
  const transport = runtime(app.frame(), original)
  await transport.send({ type: "ready" })
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Play draft" })) })
  await advance(100)
  const [pending] = transport.requests("seek")
  expect(pending.frame).toBe(3)
  const slider = screen.getByRole("slider", { name: "Draft frame" }) as HTMLInputElement
  await act(async () => { fireEvent.change(slider, { target: { value: "18" } }) })
  await act(async () => { fireEvent.change(slider, { target: { value: "54" } }) })
  expect(transport.requests("seek")).toHaveLength(1)
  await transport.send({ type: "seeked", request_id: pending.request_id, frame: pending.frame })
  const seeks = transport.requests("seek")
  expect(seeks.map(seek => seek.frame)).toEqual([3, 54])
  await transport.send({ type: "seeked", request_id: seeks[1].request_id, frame: 54 })
  expect(slider.value).toBe("54")
  expect(audio.seek).toHaveBeenCalledExactlyOnceWith(1.8)
})
