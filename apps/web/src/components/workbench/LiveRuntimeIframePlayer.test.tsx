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
  const onCite = vi.fn((mention: ChatMention, note?: string) => {
    editor.current!.insertMention(mention)
    if (note) editor.current!.insertText(note)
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

function surface() {
  const overlay = document.querySelector<HTMLElement>("[data-runtime-selection]")!
  // 2:1 content fills x=10..410, y=120..320 within a 400 px square.
  vi.spyOn(overlay.parentElement!, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 20, 400, 400))
  return overlay
}

async function enterAnnotate() {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Annotate frame" }))
  })
}

async function commitPopover(note?: string) {
  const input = await screen.findByPlaceholderText("Describe what to change here…")
  await act(async () => {
    if (note) fireEvent.change(input, { target: { value: note } })
    fireEvent.keyDown(input, { key: "Enter" })
  })
}

async function tapPoint(overlay: HTMLElement, x: number, y: number, pointerId = 1) {
  await act(async () => {
    fireEvent.pointerDown(overlay, { button: 0, pointerId, clientX: x, clientY: y })
    fireEvent.pointerUp(overlay, { button: 0, pointerId, clientX: x + 2, clientY: y + 2 })
  })
}

async function dragBox(
  overlay: HTMLElement,
  from: [number, number],
  to: [number, number],
  pointerId = 3,
) {
  const mid: [number, number] = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]
  await act(async () => {
    fireEvent.pointerDown(overlay, { button: 0, pointerId, clientX: from[0], clientY: from[1] })
    fireEvent.pointerMove(overlay, { button: 0, pointerId, clientX: mid[0], clientY: mid[1] })
    fireEvent.pointerUp(overlay, { button: 0, pointerId, clientX: to[0], clientY: to[1] })
  })
}

it("opens a timed workbench link at the requested project frame instead of the poster", async () => {
  const app = mount(2, 1.5)
  const transport = runtime(app.frame(), original)
  await transport.send({ type: "ready" })
  expect(transport.requests("seek").map(request => request.frame)).toEqual([45])
})

it("uses one unified annotate toggle, ignores the letterbox, and pins a pixel point without hit_test RPC", async () => {
  const app = mount()
  const frame = app.frame()
  expect(frame.getAttribute("src")).toBe(descriptor(original).entry_url)
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts")
  const transport = runtime(frame, original)
  expect(screen.queryByRole("button", { name: "Select an object" })).toBeNull()
  expect(screen.queryByRole("button", { name: "Select a region" })).toBeNull()
  expect(screen.getByRole("button", { name: "Annotate frame" }).hasAttribute("disabled")).toBe(true)

  const overlay = surface()
  await tapPoint(overlay, 90, 170)
  expect(app.onCite).not.toHaveBeenCalled()
  await transport.send({ type: "ready" })
  expect(screen.getByRole("button", { name: "Annotate frame" }).hasAttribute("disabled")).toBe(false)

  await enterAnnotate()
  expect(overlay.dataset.runtimeSelection).toBe("annotate")
  expect(screen.getByText("Click to pin or drag to select a region")).toBeTruthy()

  // Outside the 2:1 content rect (letterbox) is ignored.
  await tapPoint(overlay, 90, 70)
  expect(app.onCite).not.toHaveBeenCalled()

  // Short drag (< 6px) resolves as a single-click pin centered on (64, 40), opening the inline note popover.
  await tapPoint(overlay, 90, 170)
  expect(transport.requests("hit_test")).toHaveLength(0)
  expect(transport.requests("hit_test_box")).toHaveLength(0)
  expect(app.onCite).not.toHaveBeenCalled()
  const marker = document.querySelector<HTMLElement>("[data-runtime-annotation='point']")!
  expect([marker.style.left, marker.style.top]).toEqual(["20%", "25%"])
  await commitPopover("Move up")
  expect(app.onCite).toHaveBeenCalledOnce()
  expect(overlay.dataset.runtimeSelection).toBe("idle")
  expect(app.onChange.mock.lastCall?.[1]).toEqual([expect.objectContaining({
    type: "output",
    id: original.version_id,
    region: expect.objectContaining({
      coordinateSpace: "source_pixels",
      mediaTimeMs: 0,
      sourceSize: { width: 320, height: 160 },
      sourceRect: { x: 62, y: 38, width: 4, height: 4 },
    }),
  })])
  expect(app.editor.current!.getSubmitText()).toMatch(/@0s · Selection 1 · 4×4 \(62,38\).*Move up/)
})

it("draws a live box on reverse drag (>= 6px) and cites pixel region with typed note without hit_test_box RPC", async () => {
  const app = mount()
  const transport = runtime(app.frame(), original)
  await transport.send({ type: "ready" })
  await enterAnnotate()
  const overlay = surface()
  await dragBox(overlay, [310, 270], [110, 170])
  expect(transport.requests("hit_test")).toHaveLength(0)
  expect(transport.requests("hit_test_box")).toHaveLength(0)
  const box = document.querySelector<HTMLElement>("[data-runtime-annotation='box']")!
  expect([box.style.left, box.style.top, box.style.width, box.style.height])
    .toEqual(["25%", "25%", "50%", "50%"])
  await commitPopover("Make larger")
  expect(app.onCite).toHaveBeenCalledOnce()
  expect(app.editor.current!.getSubmitText()).toMatch(/@0s · Selected region · 160×80 \(80,40\).*Make larger/)
  expect(app.onChange.mock.lastCall?.[1]).toEqual([expect.objectContaining({
    type: "output",
    id: original.version_id,
    region: expect.objectContaining({
      coordinateSpace: "source_pixels",
      mediaTimeMs: 0,
      sourceSize: { width: 320, height: 160 },
      sourceRect: { x: 80, y: 40, width: 160, height: 80 },
      normalizedRect: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 },
    }),
  })])
})

it("toggles playback when clicking the canvas outside annotate mode and resets annotation on version change", async () => {
  const app = mount()
  const firstFrame = app.frame()
  const old = runtime(firstFrame, original)
  await old.send({ type: "ready" })
  const overlay = surface()
  await act(async () => { fireEvent.click(overlay) })
  expect(audio.play).toHaveBeenCalledWith(0)

  await enterAnnotate()
  expect(audio.pause).toHaveBeenCalled()
  app.revise()
  expect(app.frame()).not.toBe(firstFrame)
  const current = runtime(app.frame(), revision)
  await current.send({ type: "ready" })
  await enterAnnotate()
  await tapPoint(surface(), 210, 220)
  await commitPopover()
  expect(app.onCite).toHaveBeenCalledOnce()
  expect(app.onChange.mock.lastCall?.[1]).toMatchObject([{
    type: "output",
    id: revision.version_id,
    region: expect.objectContaining({ mediaTimeMs: 0, sourceSize: { width: 320, height: 160 } }),
  }])
  expect(current.requests("hit_test")).toHaveLength(0)
  expect(current.requests("hit_test_box")).toHaveLength(0)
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

it("pins the parked title frame and starts playback from zero", async () => {
  frameClock()
  const app = mount(12)
  const transport = runtime(app.frame(), original)
  await transport.send({ type: "ready" })
  const [poster] = transport.requests("seek")
  expect(poster.frame).toBe(12)
  await transport.send({ type: "seeked", request_id: poster.request_id, frame: 12 })
  await enterAnnotate()
  await tapPoint(surface(), 90, 170)
  await commitPopover()
  expect(transport.requests("hit_test")).toHaveLength(0)
  expect(app.onChange.mock.lastCall?.[1]).toMatchObject([{
    type: "output",
    id: original.version_id,
    region: expect.objectContaining({ mediaTimeMs: 400 }),
  }])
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
  await enterAnnotate()
  await tapPoint(surface(), 210, 220)
  await commitPopover()
  expect(transport.requests("hit_test")).toHaveLength(0)
  expect(app.onChange.mock.lastCall?.[1]).toMatchObject([{
    type: "output",
    id: original.version_id,
    region: expect.objectContaining({ mediaTimeMs: 1500 }),
  }])
})

it("keeps the visual draft annotatable when audio preparation fails", async () => {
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
  await enterAnnotate()
  await tapPoint(surface(), 210, 220)
  await commitPopover()
  expect(transport.requests("hit_test")).toHaveLength(0)
  expect(app.onChange.mock.lastCall?.[1]).toMatchObject([{
    type: "output",
    id: original.version_id,
    region: expect.objectContaining({
      mediaTimeMs: 0,
      sourceRect: { x: 158, y: 78, width: 4, height: 4 },
    }),
  }])
})

it("stops the playing clock and waits for an in-flight seek before citing the selected frame", async () => {
  const advance = frameClock()
  const app = mount()
  const transport = runtime(app.frame(), original)
  await transport.send({ type: "ready" })
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Play draft" })) })
  await advance(100)
  const [seek] = transport.requests("seek")
  expect(seek.frame).toBe(3)
  await enterAnnotate()
  await tapPoint(surface(), 210, 220)
  expect(audio.pause).toHaveBeenCalled()
  expect(app.onCite).not.toHaveBeenCalled()
  await advance(500)
  expect(transport.requests("seek")).toHaveLength(1)
  await transport.send({ type: "seeked", request_id: seek.request_id, frame: seek.frame })
  await commitPopover()
  expect(transport.requests("hit_test")).toHaveLength(0)
  expect(transport.requests("hit_test_box")).toHaveLength(0)
  expect(app.onChange.mock.lastCall?.[1]).toMatchObject([{
    type: "output",
    id: original.version_id,
    region: expect.objectContaining({ mediaTimeMs: 100 }),
  }])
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
