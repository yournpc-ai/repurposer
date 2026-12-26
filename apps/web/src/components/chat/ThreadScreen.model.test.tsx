// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { I18nextProvider } from "react-i18next"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { __resetComposerModelsCacheForTests } from "@/lib/composerModels"
import { __resetReasoningEffortCacheForTests } from "@/lib/reasoningEffort"
import { createI18n } from "@/lib/i18n"
import { ThreadScreen } from "./ThreadScreen"
import type { Turn } from "./store/threadReducer"

vi.mock("@/components/settings/settings-dialog-context", () => ({
  useSettingsDialog: () => ({ openCreditTopup: vi.fn() }),
}))
vi.mock("@/components/composer/ComposerSnowOverlay", () => ({ ComposerSnowOverlay: () => null }))

const CATALOG = {
  models: ["MiniMax-M4", "DeepSeek-Flash"],
  output_usd_per_million: { "MiniMax-M4": 1.2, "DeepSeek-Flash": 0.4 },
  default_model: "DeepSeek-Flash",
  media: {
    music: "music-3.0",
    video: "MiniMax-H3",
    voice: "speech-2.6-hd",
    image: "image-01",
  },
}

function questionTurn(turnId: string, questionId: string): Turn {
  return {
    turn_id: turnId,
    run_id: turnId,
    seq: 1,
    status: "awaiting_user_reply",
    user: { at: 1, text: "帮我做一个ai知识的科普视频" },
    active_dock: {
      id: questionId,
      approval: false,
      inline: false,
      question: {
        kind: "question",
        question: "最想讲哪一个知识点？",
        recommended_id: "next_token",
        options: [
          { id: "next_token", label: "AI 其实在猜下一个词" },
          { id: "hallucination", label: "AI 为什么会一本正经胡说" },
        ],
      },
    },
  }
}

beforeEach(() => {
  __resetComposerModelsCacheForTests()
  __resetReasoningEffortCacheForTests()
  localStorage.clear()
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} })
  HTMLElement.prototype.scrollTo = vi.fn()
})

afterEach(() => {
  cleanup()
  __resetComposerModelsCacheForTests()
  __resetReasoningEffortCacheForTests()
  localStorage.clear()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(HTMLElement.prototype, "scrollTo")
})

it("keeps each conversation bound to its own chat_model and reasoning_effort when answering despite global MiniMax-M4", async () => {
  // User's most recently used global model on Home is MiniMax-M4 with max effort.
  localStorage.setItem("repurposer:chat_model", "MiniMax-M4")
  localStorage.setItem("repurposer:reasoning_effort", "max")

  const answerPayloads: Array<Record<string, unknown>> = []

  const requests = vi.fn(async (url: string, init?: RequestInit) => {
    const route = new URL(url, "http://localhost").pathname
    if (route === "/api/v1/catalog/composer-models") {
      return Response.json(CATALOG)
    }
    if (route === "/api/v1/chat/conversations/conv-deepseek") {
      return Response.json({
        turns: [questionTurn("turn-ds", "q-ds")],
        chat_model: "DeepSeek-Flash",
        reasoning_effort: "high",
      })
    }
    if (route === "/api/v1/chat/messages/q-ds/answer") {
      answerPayloads.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>)
      return new Response("", {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      })
    }
    if (route.endsWith("/references")) return Response.json({ outputs: [], assets: [] })
    return Response.json([])
  })
  vi.stubGlobal("fetch", requests)

  render(
    <I18nextProvider i18n={createI18n("zh")}>
      <ThreadScreen
        projectId="proj-1"
        conversationId="conv-deepseek"
        onProjectChanged={vi.fn()}
      />
    </I18nextProvider>,
  )

  const option = await screen.findByText("AI 其实在猜下一个词")
  await waitFor(() => {
    const triggerLabel = document.querySelector(".ui-mdpc__swap-item")
    expect(triggerLabel?.textContent).toBe("DeepSeek Flash")
  })

  fireEvent.click(option)

  await waitFor(() => {
    expect(answerPayloads).toHaveLength(1)
  })
  expect(answerPayloads[0]).toMatchObject({
    kind: "option",
    option_id: "next_token",
    chat_model: "DeepSeek-Flash",
    reasoning_effort: "high",
  })
  // Global preference remains untouched.
  expect(localStorage.getItem("repurposer:chat_model")).toBe("MiniMax-M4")
  expect(localStorage.getItem("repurposer:reasoning_effort")).toBe("max")
})
