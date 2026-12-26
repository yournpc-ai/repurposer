import { describe, expect, it } from "vitest"

import { detectModelBrand } from "./ModelBrandIcons"

describe("detectModelBrand", () => {
  it("maps Gemini, Claude, OpenAI, DeepSeek, MiniMax, and Antigravity models cleanly", () => {
    expect(detectModelBrand("Gemini Neon")).toBe("gemini")
    expect(detectModelBrand("cli:agy:gemini-4-carbon-medium", "agy")).toBe("gemini")
    expect(detectModelBrand("local:gemini:gemini-2.5-pro")).toBe("gemini")
    expect(detectModelBrand("Claude Opus 5.5", "agy")).toBe("claude")
    expect(detectModelBrand("cli:claude-code:sonnet", "claude-code")).toBe("claude")
    expect(detectModelBrand("local:openai:gpt-5")).toBe("openai")
    expect(detectModelBrand("o4-mini")).toBe("openai")
    expect(detectModelBrand("DeepSeek-Flash")).toBe("deepseek")
    expect(detectModelBrand("MiniMax-M4")).toBe("minimax")
    expect(detectModelBrand("qwen3-tts-1.7b", "rookie")).toBe("qwen")
    expect(detectModelBrand("Qwen3-ASR 1.7B", "rookie")).toBe("qwen")
    expect(detectModelBrand("faster-whisper-base", "rookie")).toBe("openai")
    expect(detectModelBrand("ace-step-1.5", "rookie")).toBe("acestep")
    expect(detectModelBrand("minimal-underscore-v3", "programmatic")).toBe("rookie")
    expect(detectModelBrand("Orchestrator", "agy")).toBe("antigravity")
    expect(detectModelBrand("Antigravity CLI", "agy")).toBe("antigravity")
  })
})
