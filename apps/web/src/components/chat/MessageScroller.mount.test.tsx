// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { MessageScrollerButton, MessageScrollerProvider, MessageScrollerViewport } from "./MessageScroller"

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
afterEach(() => {
  window.getSelection()?.removeAllRanges()
  cleanup()
  vi.unstubAllGlobals()
})

it("preserves a selection on updates, then follows future updates after an explicit jump", () => {
  let resize!: () => void
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resize = callback }
    observe() {}
    disconnect() {}
  })
  const dom = render(
    <MessageScrollerProvider>
      <MessageScrollerViewport><div>Earlier draft</div></MessageScrollerViewport>
      <MessageScrollerButton />
    </MessageScrollerProvider>,
  )
  const text = dom.getByText("Earlier draft")
  const viewport = text.parentElement!
  let height = 960
  Object.defineProperties(viewport, {
    scrollHeight: { get: () => height },
    clientHeight: { value: 500 },
    scrollTop: { value: 120, writable: true },
    scrollTo: { value: () => { viewport.scrollTop = height - 500 } },
  })
  const selection = window.getSelection()!
  selection.selectAllChildren(text)
  act(() => resize())
  expect(viewport.scrollTop).toBe(120)
  expect(selection.toString()).toBe("Earlier draft")
  fireEvent.click(dom.getByRole("button"))
  expect(viewport.scrollTop).toBe(460)
  expect(selection.isCollapsed).toBe(true)
  height += 288
  act(() => resize())
  // jsdom doesn't clamp a direct scrollTop assignment to the maximum offset.
  expect(viewport.scrollTop).toBe(height)
})
