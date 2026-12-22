import { describe, expect, it } from "vitest"

import { desktopCallbackUrl, desktopPlatformFromUserAgent, isDesktopUserAgent } from "./desktop"

describe("desktopCallbackUrl", () => {
  it("forwards only code, state and error to the rookie:// handler", () => {
    const url = desktopCallbackUrl("?code=a.b.c&state=s_1-2&next=https://evil.example&token=x")
    expect(url).toBe("rookie://auth/callback?code=a.b.c&state=s_1-2")
  })

  it("passes a provider error through", () => {
    expect(desktopCallbackUrl("?error=cancelled")).toBe("rookie://auth/callback?error=cancelled")
  })
})

describe("desktop User-Agent detection", () => {
  it("recognizes RookieDesktop UA tokens and ignores regular browsers", () => {
    expect(
      isDesktopUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 RookieDesktop/0.0.1"),
    ).toBe(true)
    expect(
      isDesktopUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0"),
    ).toBe(false)
    expect(isDesktopUserAgent(undefined)).toBe(false)
  })

  it("extracts the desktop platform from the UA", () => {
    expect(desktopPlatformFromUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X) RookieDesktop/0.0.1")).toBe("darwin")
    expect(desktopPlatformFromUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64) RookieDesktop/0.0.1")).toBe("win32")
    expect(desktopPlatformFromUserAgent("Mozilla/5.0 (X11; Linux x86_64) RookieDesktop/0.0.1")).toBe("linux")
  })
})
