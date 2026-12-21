import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

import type { SecretCipher } from "../models/store"
import {
  GmailService,
  buildRawMimeMessage,
  encodeHeaderUtf8,
  markdownToEmailHtml,
} from "./gmail"

function makeFakeCipher(): SecretCipher {
  return {
    isAvailable: () => true,
    encrypt: (plain) => Buffer.from(`enc:${plain}`, "utf8").toString("base64"),
    decrypt: (encoded) => {
      const text = Buffer.from(encoded, "base64").toString("utf8")
      if (!text.startsWith("enc:")) throw new Error("corrupt")
      return text.slice(4)
    },
  }
}

test("markdownToEmailHtml escapes raw HTML and buildRawMimeMessage encodes UTF-8 Chinese subjects", () => {
  const html = markdownToEmailHtml("# 日报 <script>bad()</script>\n- [HN](https://news.ycombinator.com)")
  assert.ok(!html.includes("<script>"))
  assert.ok(html.includes("&lt;script&gt;"))
  assert.ok(html.includes("href='https://news.ycombinator.com'"))

  assert.ok(encodeHeaderUtf8("[Rookie] 每日复盘日报").startsWith("=?UTF-8?B?"))
  assert.equal(encodeHeaderUtf8("Plain ASCII Subject"), "Plain ASCII Subject")

  const raw = buildRawMimeMessage({
    from: "founder@gmail.com",
    to: "founder@gmail.com",
    subject: "[Rookie] 每日复盘日报",
    markdown: "# 复盘\n- 完成 2 条视频",
  })
  const decoded = Buffer.from(raw.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")
  assert.ok(decoded.includes("From: founder@gmail.com"))
  assert.ok(decoded.includes("Subject: =?UTF-8?B?"))
  assert.ok(decoded.includes("multipart/alternative"))
})

test("GmailService connects via broker loopback OAuth, persists to Keychain, sends email, creates draft, refreshes token, and disconnects", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rookie-gmail-"))
  let nowMs = 1_700_000_000_000
  const apiCalls: Array<{ url: string; method: string; auth?: string; body?: string }> = []
  let openedUrl = ""
  let focused = 0

  const service = new GmailService({
    dataDir: dir,
    apiOrigin: "http://127.0.0.1:8018",
    cipher: makeFakeCipher(),
    now: () => nowMs,
    onFocusWindow: () => {
      focused += 1
    },
    openExternal: async (url) => {
      openedUrl = url
      const parsed = new URL(url)
      const port = parsed.searchParams.get("loopback_port")
      const state = parsed.searchParams.get("desktop_state")
      // Simulate Rookie API redirecting Google callback back to our ephemeral loopback server
      const cbRes = await fetch(`http://127.0.0.1:${port}/gmail/callback?code=broker_code_1&state=${state}`)
      assert.equal(cbRes.status, 200)
    },
    fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url)
      const headers = (init?.headers ?? {}) as Record<string, string>
      apiCalls.push({
        url: u,
        method: init?.method ?? "GET",
        auth: headers.Authorization,
        body: typeof init?.body === "string" ? init.body : undefined,
      })

      if (u.endsWith("/api/v1/auth/oauth/gmail/exchange")) {
        return new Response(
          JSON.stringify({
            email: "xymzhs@gmail.com",
            name: "Sylas",
            access_token: "ya29.initial",
            refresh_token: "1//refresh_tok",
            expires_in: 600,
            scopes: ["openid", "email", "https://www.googleapis.com/auth/gmail.send"],
          }),
          { status: 200 },
        )
      }
      if (u.endsWith("/api/v1/auth/oauth/gmail/refresh")) {
        return new Response(
          JSON.stringify({
            access_token: "ya29.refreshed",
            expires_in: 3600,
            scopes: ["openid", "email", "https://www.googleapis.com/auth/gmail.send"],
          }),
          { status: 200 },
        )
      }
      if (u.includes("gmail/v1/users/me/messages/send")) {
        return new Response(JSON.stringify({ id: "msg_1", threadId: "thr_1" }), { status: 200 })
      }
      if (u.includes("gmail/v1/users/me/drafts")) {
        return new Response(JSON.stringify({ id: "drf_1", message: { id: "msg_2", threadId: "thr_2" } }), { status: 200 })
      }
      if (u.includes("oauth2.googleapis.com/revoke")) {
        return new Response("", { status: 200 })
      }
      return new Response("unexpected", { status: 404 })
    }) as typeof fetch,
  })

  try {
    service.syncAuth("rookie-jwt")
    const status = await service.connect()
    assert.equal(status.connected, true)
    assert.equal(status.email, "xymzhs@gmail.com")
    assert.equal(status.mode, "broker")
    assert.ok(openedUrl.includes("/api/v1/auth/oauth/gmail/start"))
    assert.equal(focused, 1)

    // Send directly with initial token
    const sent = await service.sendEmail({
      subject: "[Rookie] 每日复盘日报",
      markdown: "# 今日复盘\n- 完成 3 条线索",
    })
    assert.equal(sent.id, "msg_1")
    assert.equal(sent.to, "xymzhs@gmail.com")
    assert.equal(sent.mode, "send")
    assert.equal(apiCalls.at(-1)?.auth, "Bearer ya29.initial")

    // Advance clock past expiry skew -> triggers automatic token refresh before creating draft
    nowMs += 500_000
    const draft = await service.createDraft({
      to: "partner@example.com",
      subject: "Draft Report",
      markdown: "Hello draft",
    })
    assert.equal(draft.id, "drf_1")
    assert.equal(draft.mode, "draft")
    assert.equal(apiCalls.at(-1)?.auth, "Bearer ya29.refreshed")

    // Disconnect revokes & clears Keychain
    const afterDisconnect = await service.disconnect()
    assert.equal(afterDisconnect.connected, false)
    assert.equal(afterDisconnect.email, null)
    assert.ok(apiCalls.some((c) => c.url.includes("oauth2.googleapis.com/revoke")))
  } finally {
    service.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("GmailService supports custom Google Desktop OAuth Client (pure local RFC 8252 direct-to-Google)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rookie-gmail-custom-"))
  let openedUrl = ""

  const service = new GmailService({
    dataDir: dir,
    apiOrigin: "http://127.0.0.1:8018",
    cipher: makeFakeCipher(),
    openExternal: async (url) => {
      openedUrl = url
      const parsed = new URL(url)
      const redirect = new URL(parsed.searchParams.get("redirect_uri")!)
      const state = parsed.searchParams.get("state")!
      const cbRes = await fetch(`${redirect.origin}${redirect.pathname}?code=google_direct_code&state=${state}`)
      assert.equal(cbRes.status, 200)
    },
    fetchImpl: (async (url: string | URL | Request) => {
      const u = String(url)
      if (u === "https://oauth2.googleapis.com/token") {
        return new Response(
          JSON.stringify({
            access_token: "ya29.direct",
            refresh_token: "1//direct_refresh",
            expires_in: 3600,
            scope: "openid email https://www.googleapis.com/auth/gmail.send",
          }),
          { status: 200 },
        )
      }
      if (u === "https://openidconnect.googleapis.com/v1/userinfo") {
        return new Response(
          JSON.stringify({ email: "direct@gmail.com", email_verified: true, name: "Direct User" }),
          { status: 200 },
        )
      }
      return new Response("unexpected", { status: 404 })
    }) as typeof fetch,
  })

  try {
    const saved = service.saveCustomClient({ clientId: "my-desktop-client.apps.googleusercontent.com", clientSecret: "sec-123" })
    assert.equal(saved.hasCustomClient, true)
    assert.equal(saved.customClientId, "my-desktop-client.apps.googleusercontent.com")

    const connected = await service.connect()
    assert.equal(connected.connected, true)
    assert.equal(connected.email, "direct@gmail.com")
    assert.equal(connected.mode, "custom")
    assert.ok(openedUrl.startsWith("https://accounts.google.com/o/oauth2/v2/auth"))
    assert.ok(openedUrl.includes("code_challenge_method=S256"))
  } finally {
    service.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})
