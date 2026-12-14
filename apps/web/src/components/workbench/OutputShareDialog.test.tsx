// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { OutputShareAction } from "./OutputShareDialog"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}))

const mockCreateShare = vi.fn()
const mockRevokeShare = vi.fn()

vi.mock("@/lib/outputShare", () => ({
  createOutputShare: (...args: unknown[]) => mockCreateShare(...args),
  revokeOutputShare: (...args: unknown[]) => mockRevokeShare(...args),
}))

describe("OutputShareAction", () => {
  afterEach(() => {
    cleanup()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    // jsdom <dialog> polyfill
    HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute("open", "")
    })
    HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
      this.removeAttribute("open")
    })
  })

  it("loads share link on click and opens dialog with public watch URL", async () => {
    mockCreateShare.mockResolvedValue({
      output_id: "out-1",
      share_token: "Ab3kX9mP2qR7vN1w",
      share_path: "/v/Ab3kX9mP2qR7vN1w",
      title: "Skillin Launch Promo",
      video_url: "https://cdn.example.com/out-1.mp4",
      poster_url: "https://cdn.example.com/out-1.jpg",
      shared_at: "2026-12-15T00:00:00Z",
    })

    render(<OutputShareAction outputId="out-1" videoUrl="https://cdn.example.com/out-1.mp4" />)

    fireEvent.click(screen.getByRole("button", { name: /workbench\.share\.exportAction/i }))

    await waitFor(() => {
      expect(mockCreateShare).toHaveBeenCalledWith("out-1", { regenerate: false })
    })

    const input = await screen.findByLabelText("workbench.share.publicLinkLabel")
    expect((input as HTMLInputElement).value).toContain("/v/Ab3kX9mP2qR7vN1w")
  })

  it("guides user to export when draft has no exported output yet", async () => {
    const onRequestExport = vi.fn()
    render(<OutputShareAction outputId={null} onRequestExport={onRequestExport} />)

    fireEvent.click(screen.getByRole("button", { name: /workbench\.share\.exportAction/i }))

    const askButton = await screen.findByRole("button", { name: /workbench\.share\.askToExport/i })
    fireEvent.click(askButton)
    expect(onRequestExport).toHaveBeenCalledTimes(1)
  })
})
