// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest"

import {
  AGENT_TARGETS,
  buildAgentLaunchUrl,
  buildAgentPrompt,
  createAgentPromptContext,
  extractProjectId,
  getAgentTarget,
  launchAgentTarget,
} from "./agentHandoff"

describe("agentHandoff", () => {
  it("extracts projectId from project routes and ignores other routes", () => {
    expect(extractProjectId("/projects/prj_123")).toBe("prj_123")
    expect(extractProjectId("/projects/prj_123/timeline")).toBe("prj_123")
    expect(extractProjectId("/projects/my%20proj")).toBe("my proj")
    expect(extractProjectId("/projects")).toBeNull()
    expect(extractProjectId("/home")).toBeNull()
    expect(extractProjectId("")).toBeNull()
    expect(extractProjectId(null)).toBeNull()
  })

  it("builds self-bootstrapping prompts with and without projectId and never embeds keys", () => {
    const baseCtx = createAgentPromptContext(null, "https://app.rookie.ai/")
    expect(baseCtx.skillUrl).toBe("https://app.rookie.ai/api/v1/agent/skill.md")
    expect(baseCtx.mcpUrl).toBe("https://app.rookie.ai/api/v1/mcp")

    const globalPrompt = buildAgentPrompt(baseCtx)
    expect(globalPrompt).toContain("https://app.rookie.ai/api/v1/agent/skill.md")
    expect(globalPrompt).toContain("https://app.rookie.ai/api/v1/mcp")
    expect(globalPrompt).toContain("ROOKIE_API_KEY")
    expect(globalPrompt).not.toContain("projectId:")

    const projectPrompt = buildAgentPrompt(
      createAgentPromptContext("prj_abc", "https://app.rookie.ai"),
    )
    expect(projectPrompt).toContain("projectId: prj_abc")
  })

  it("generates valid web/deeplink URLs and marks clipboard-only clients cleanly", () => {
    const ctx = createAgentPromptContext("prj_42", "https://app.rookie.ai")

    expect(buildAgentLaunchUrl("claude", ctx)).toMatch(
      /^https:\/\/claude\.ai\/new\?q=/,
    )
    expect(buildAgentLaunchUrl("claude-code", ctx)).toMatch(
      /^claude:\/\/code\/new\?q=/,
    )
    expect(buildAgentLaunchUrl("chatgpt", ctx)).toMatch(
      /^https:\/\/chatgpt\.com\/\?q=/,
    )
    expect(buildAgentLaunchUrl("codex", ctx)).toMatch(
      /^codex:\/\/new\?prompt=/,
    )
    expect(buildAgentLaunchUrl("workbuddy", ctx)).toBeNull()
    expect(buildAgentLaunchUrl("dsh", ctx)).toBeNull()
    expect(AGENT_TARGETS.map((t) => t.id)).toEqual([
      "claude",
      "claude-code",
      "chatgpt",
      "codex",
      "workbuddy",
      "dsh",
    ])
  })

  it("handles web, desktop deeplink, and clipboard handoff modes", () => {
    const ctx = createAgentPromptContext("prj_42", "https://app.rookie.ai")
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null)
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {})

    const claudeResult = launchAgentTarget(getAgentTarget("claude")!, ctx)
    expect(claudeResult.mode).toBe("web")
    expect(openSpy).toHaveBeenCalledWith(
      claudeResult.url,
      "_blank",
      "noopener,noreferrer",
    )
    expect(clickSpy).not.toHaveBeenCalled()

    openSpy.mockClear()

    const codexResult = launchAgentTarget(getAgentTarget("codex")!, ctx)
    expect(codexResult.mode).toBe("deeplink")
    expect(openSpy).not.toHaveBeenCalled()
    expect(clickSpy).toHaveBeenCalledTimes(1)
    expect(codexResult.url).toMatch(/^codex:\/\/new\?prompt=/)

    clickSpy.mockClear()

    const dshResult = launchAgentTarget(getAgentTarget("dsh")!, ctx)
    expect(dshResult.mode).toBe("clipboard")
    expect(dshResult.url).toBeUndefined()
    expect(dshResult.prompt).toContain("projectId: prj_42")
    expect(openSpy).not.toHaveBeenCalled()
    expect(clickSpy).not.toHaveBeenCalled()

    openSpy.mockRestore()
    clickSpy.mockRestore()
  })
})
