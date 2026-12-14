// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}))

import { UserBubble } from "./UserMessage"

afterEach(() => cleanup())

describe("UserBubble long-message collapse", () => {
  it("collapses long bubbles to max-height and toggles auto height on click", () => {
    const scrollHeightSpy = vi
      .spyOn(HTMLElement.prototype, "scrollHeight", "get")
      .mockReturnValue(420)
    try {
      const { getByRole, queryByText } = render(
        <UserBubble text={"Line\n".repeat(30)} showActions={false} />,
      )
      const bubble = getByRole("button")
      expect(bubble.className).toContain("ui-th-user__bubble--collapsed")
      expect(bubble.getAttribute("aria-expanded")).toBe("false")
      expect(queryByText("chat.userActions.more")).toBeTruthy()

      fireEvent.click(bubble)
      expect(bubble.className).not.toContain("ui-th-user__bubble--collapsed")
      expect(bubble.getAttribute("aria-expanded")).toBe("true")
      expect(queryByText("chat.userActions.more")).toBeNull()

      fireEvent.click(bubble)
      expect(bubble.className).toContain("ui-th-user__bubble--collapsed")
      expect(bubble.getAttribute("aria-expanded")).toBe("false")
      expect(queryByText("chat.userActions.more")).toBeTruthy()
    } finally {
      scrollHeightSpy.mockRestore()
    }
  })

  it("keeps short bubbles plain and non-collapsible", () => {
    const scrollHeightSpy = vi
      .spyOn(HTMLElement.prototype, "scrollHeight", "get")
      .mockReturnValue(40)
    try {
      const { queryByRole, getByText } = render(
        <UserBubble text="Short prompt" showActions={false} />,
      )
      expect(queryByRole("button")).toBeNull()
      expect(getByText("Short prompt").className).not.toContain("ui-th-user__bubble--collapsed")
    } finally {
      scrollHeightSpy.mockRestore()
    }
  })
})
