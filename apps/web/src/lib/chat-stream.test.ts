import { describe, expect, it, vi } from "vitest"

const fetchEventSourceMock = vi.hoisted(() => vi.fn())

vi.mock("@microsoft/fetch-event-source", () => ({
  fetchEventSource: fetchEventSourceMock,
}))
vi.mock("@/lib/api", () => ({
  API_URL: "http://localhost:8000",
  UNAUTHORIZED_EVENT: "test:unauthorized",
}))
vi.mock("@/lib/auth", () => ({
  clearAuth: vi.fn(),
  getToken: () => "test-token",
}))
vi.mock("@/lib/i18n", () => ({
  default: { language: "en" },
}))
vi.mock("@/lib/sse-probe", () => ({
  sseProbe: vi.fn(),
}))

import { streamChat } from "@/lib/chat-stream"
import { makeRuntimeObjectMention } from "@/lib/mentions"

describe("chat stream Stop transport", () => {
  it("rejects when the dependency resolves after an external abort", async () => {
    // @microsoft/fetch-event-source@2.0.1 resolves on the caller's abort.
    fetchEventSourceMock.mockImplementation(
      (_url: string, options: { signal?: AbortSignal }) =>
        new Promise<void>((resolve) => {
          options.signal?.addEventListener("abort", () => resolve(), { once: true })
        }),
    )
    const controller = new AbortController()
    const pending = streamChat(
      { project_id: "project-1", message: "find sound effects" },
      { signal: controller.signal },
    )
    const rejection = expect(pending).rejects.toMatchObject({ name: "AbortError" })

    controller.abort()

    await rejection
  })
})

it("sends a draft object's identity and normalized region in the chat message alongside valid entity mentions", async () => {
  const target = {
    version_id: "5f669fec-d39f-4c42-a554-9ca1891864d1", content_digest: "b".repeat(64),
    frame: 14, scene_id: "s1", clip_id: "title1", object_id: "heading", object_kind: "title",
    bbox: { x: 0.2, y: 0.1, width: 0.6, height: 0.3 },
  }
  const asset = { type: "asset" as const, id: "logo", label: "Logo" }
  const message = "@heading 把这个标题改大一点 @Logo"
  const capture = vi.fn((_url: string, options: { body: string }) => JSON.parse(options.body))
  fetchEventSourceMock.mockImplementation(async (url, options) => {
    capture(url, options)
    throw new Error("request captured")
  })
  await expect(streamChat({
    project_id: "project", message, mentions: [makeRuntimeObjectMention(target, "Headline"), asset],
  }, { signal: new AbortController().signal })).rejects.toThrow("request captured")
  expect(capture.mock.results[0].value).toEqual({
    project_id: "project",
    message: `${message}\n\n${JSON.stringify({ runtime_objects: [target] })}`,
    mentions: [asset],
  })
})
