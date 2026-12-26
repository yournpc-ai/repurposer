// @vitest-environment jsdom
import { describe, expect, it } from "vitest"

import {
  clearContextUsage,
  formatContextRatio,
  formatContextTokens,
  modelContextCapacity,
  remainingContext,
  rememberContextUsage,
} from "./contextUsage"
import { formatElapsed } from "./elapsed"

describe("formatElapsed", () => {
  it("shows sub-second tenths accurately and rounds full seconds cleanly", () => {
    expect(formatElapsed(0)).toBe("0s")
    expect(formatElapsed(40)).toBe("0.1s")
    expect(formatElapsed(160)).toBe("0.2s")
    expect(formatElapsed(570)).toBe("0.6s")
    expect(formatElapsed(960)).toBe("1s")
    expect(formatElapsed(9_958)).toBe("10s")
    expect(formatElapsed(66_000)).toBe("1m 6s")
    expect(formatElapsed(0, "zh")).toBe("0秒")
    expect(formatElapsed(570, "zh")).toBe("0.6秒")
    expect(formatElapsed(60_000, "zh")).toBe("1分 0秒")
    expect(formatElapsed(3_660_000, "zh")).toBe("1小时 1分")
  })
})

describe("contextUsage", () => {
  it("formats compact xxk/1m ratios cleanly", () => {
    expect(formatContextTokens(0)).toBe("0k")
    expect(formatContextTokens(450)).toBe("1k")
    expect(formatContextTokens(86_400)).toBe("86k")
    expect(formatContextTokens(200_000)).toBe("200k")
    expect(formatContextTokens(1_000_000)).toBe("1m")
    expect(formatContextRatio(143_039, 1_000_000)).toBe("143k/1m")
    expect(formatContextRatio(76_000, 200_000)).toBe("76k/200k")
  })

  it("maps per-model capacities consistently", () => {
    expect(modelContextCapacity("DeepSeek-Flash")).toBe(1_000_000)
    expect(modelContextCapacity("deepseek-v4.1-flash")).toBe(1_000_000)
    expect(modelContextCapacity("claude-sonnet-5.5")).toBe(200_000)
    expect(modelContextCapacity("gpt-5.2")).toBe(400_000)
    expect(modelContextCapacity("deepseek-chat")).toBe(128_000)
  })

  it("stores exact inputTokens and capacity for tooltip rendering", () => {
    const cid = "conv-ratio-test"
    clearContextUsage(cid)
    rememberContextUsage({
      conversation_id: cid,
      input_tokens: 140_200,
      capacity: 1_000_000,
      observed_at: 100,
      estimated: false,
    })
    const stored = remainingContext(cid)
    expect(stored?.inputTokens).toBe(140_200)
    expect(stored?.capacity).toBe(1_000_000)
    expect(stored?.usedPercent).toBe(14)
    expect(formatContextRatio(stored!.inputTokens, stored!.capacity)).toBe("140k/1m")
    clearContextUsage(cid)
  })
})
