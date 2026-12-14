// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { useTypewriter } from "./useTypewriter"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it("paints a restored streaming prefix on mount and types only subsequent text", () => {
  vi.useFakeTimers()
  const prefix = "I found two openings in the material."
  const hook = renderHook((text: string) => useTypewriter(text, { restored: true, streaming: true }), {
    initialProps: prefix,
  })
  expect(hook.result.current.shown).toBe(prefix)
  const next = prefix + " The second one tells the story better."
  hook.rerender(next)
  expect(hook.result.current.shown).toBe(prefix)
  act(() => vi.advanceTimersByTime(1200))
  expect(hook.result.current.shown).toBe(next)
})

it("keeps painting through a continuous stream faster than the animation timer", () => {
  vi.useFakeTimers()
  const hook = renderHook(({ text, streaming }) => useTypewriter(text, { streaming }), {
    initialProps: { text: "", streaming: true },
  })
  for (let i = 1; i <= 18; ++i) {
    hook.rerender({ text: "一个镜头".repeat(i), streaming: true })
    act(() => vi.advanceTimersByTime(9))
  }
  const prior = hook.result.current.shown
  expect(prior.length).toBeGreaterThan(8)
  const text = "一个镜头".repeat(18)
  hook.rerender({ text, streaming: false })
  expect(hook.result.current.shown).toBe(prior)
  act(() => vi.advanceTimersByTime(2000))
  expect(hook.result.current).toEqual({ shown: text, drained: true })
})

it("does not pause over a hidden URL or bisect a grapheme on a burst", () => {
  vi.useFakeTimers()
  const target = "#workbench:document/" + "x".repeat(500)
  const text = "开👩🏽‍💻灯，再读[第二稿](" + target + ")结尾。"
  const hook = renderHook(() => useTypewriter(text))
  for (let i = 0; i < 10; i++) {
    act(() => vi.advanceTimersByTime(24))
    const { shown } = hook.result.current
    if (shown.includes("👩")) expect(shown).toContain("👩🏽‍💻")
    if (shown.includes("#")) expect(shown).toContain(target)
  }
  expect(hook.result.current).toEqual({ shown: text, drained: true })
})

it("respects reduced motion and exposes no incomplete destination", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }))
  const text = "看一下这份[编导稿](#workbench:docu"
  const hook = renderHook(() => useTypewriter(text, { streaming: true }))
  expect(hook.result.current).toEqual({ shown: "看一下这份[编导稿]", drained: true })
})

it("waits briefly for a split emoji without withholding adjacent prose", () => {
  vi.useFakeTimers()
  const hook = renderHook((text: string) => useTypewriter(text, { streaming: true }), {
    initialProps: "开场👩",
  })
  for (const part of ["👩", "👩🏽", "👩🏽‍"]) {
    hook.rerender("开场" + part)
    act(() => vi.advanceTimersByTime(18))
    expect(hook.result.current.shown).toBe("开场")
  }
  hook.rerender("开场👩🏽‍💻。")
  expect(hook.result.current.shown).toBe("开场👩🏽‍💻。")
  hook.rerender("开场👩🏽‍💻。🎬")
  act(() => vi.advanceTimersByTime(150))
  expect(hook.result.current.shown).toBe("开场👩🏽‍💻。🎬")
})
