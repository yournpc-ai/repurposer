import { describe, expect, it } from "vitest"

import { desktopCallbackUrl } from "./desktop"

describe("desktopCallbackUrl", () => {
  it("forwards only code, state and error to the rookie:// handler", () => {
    const url = desktopCallbackUrl("?code=a.b.c&state=s_1-2&next=https://evil.example&token=x")
    expect(url).toBe("rookie://auth/callback?code=a.b.c&state=s_1-2")
  })

  it("passes a provider error through", () => {
    expect(desktopCallbackUrl("?error=cancelled")).toBe("rookie://auth/callback?error=cancelled")
  })
})
