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

  it("renders uploaded image attachments as a compact strip above the text bubble", () => {
    const { container, getByText } = render(
      <UserBubble
        text="Fix subtitle alignment"
        showActions={false}
        assets={[
          { id: "img-1", type: "image", title: "Shot 1", file_url: "https://cdn.example.com/1.png", stream_url: null, processing_status: "completed" },
          { id: "img-2", type: "image", title: "Shot 2", file_url: "https://cdn.example.com/2.png", stream_url: null, processing_status: "completed" },
        ]}
      />,
    )
    const strip = container.querySelector("[data-slot='user-message-images']")
    const bubble = getByText("Fix subtitle alignment").closest(".ui-th-user__bubble")
    expect(strip).toBeTruthy()
    expect(bubble).toBeTruthy()
    expect(strip!.querySelectorAll("img").length).toBe(2)
    expect(strip!.compareDocumentPosition(bubble!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it("renders uploaded image and video attachments (including reference chips) in the same compact strip without a full video player", () => {
    const { container, getByText } = render(
      <UserBubble
        text="Make a similar video for https://getskillin.app/"
        showActions={false}
        assets={[
          { id: "img-1", type: "image", title: "Shot 1", file_url: "https://cdn.example.com/1.png", stream_url: null, processing_status: "completed" },
          { id: "vid-1", type: "video", title: "Stripe — SaaS Launch", file_url: "https://cdn.example.com/ref.mp4", stream_url: "https://cdn.example.com/ref.mp4", processing_status: "completed" },
        ]}
      />,
    )
    const strip = container.querySelector("[data-slot='user-message-images']")
    const bubble = getByText("Make a similar video for https://getskillin.app/").closest(".ui-th-user__bubble")
    expect(strip).toBeTruthy()
    expect(bubble).toBeTruthy()
    expect(strip!.querySelectorAll("a").length).toBe(2)
    expect(strip!.querySelectorAll("img").length).toBe(1)
    const video = strip!.querySelector("video")
    expect(video).toBeTruthy()
    expect(video!.hasAttribute("controls")).toBe(false)
    expect(video!.getAttribute("src")).toBe("https://cdn.example.com/ref.mp4#t=0.001")
    expect(strip!.compareDocumentPosition(bubble!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})
