import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { test } from "node:test"

import { DesktopAuth, createPkce, parseCallback } from "./desktopAuth"

const API = "https://rookie.example"

function harness(response: { ok: boolean; body?: unknown } = { ok: true, body: { token: "jwt", user: { id: "u1", email: "a@b.com", name: "A" } } }) {
  const opened: string[] = []
  const requests: Array<{ url: string; body: Record<string, string> }> = []
  let clock = 1_000_000
  const auth = new DesktopAuth({
    apiOrigin: API,
    openExternal: (url) => void opened.push(url),
    now: () => clock,
    fetchImpl: (async (url: string, init: RequestInit) => {
      requests.push({ url, body: JSON.parse(String(init.body)) })
      return { ok: response.ok, json: async () => response.body } as Response
    }) as unknown as typeof fetch,
  })
  return { auth, opened, requests, advance: (ms: number) => (clock += ms) }
}

const stateOf = (url: string) => new URL(url).searchParams.get("desktop_state")!

test("PKCE challenge is the S256 of the verifier", () => {
  const { verifier, challenge } = createPkce()
  assert.match(verifier, /^[A-Za-z0-9_-]{43}$/)
  assert.equal(challenge, createHash("sha256").update(verifier).digest("base64url"))
})

test("start opens the browser with a challenge, never the verifier", async () => {
  const { auth, opened } = harness()
  const url = await auth.start("google")
  assert.equal(opened[0], url)
  const parsed = new URL(url)
  assert.equal(parsed.origin + parsed.pathname, `${API}/api/v1/auth/oauth/google/start`)
  assert.equal(parsed.searchParams.get("client"), "desktop")
  assert.match(parsed.searchParams.get("code_challenge")!, /^[A-Za-z0-9_-]{43}$/)
  assert.match(stateOf(url), /^[A-Za-z0-9_-]{16,128}$/)
})

test("a matching callback exchanges code + verifier exactly once", async () => {
  const { auth, requests } = harness()
  const url = await auth.start("google")
  const challenge = new URL(url).searchParams.get("code_challenge")!
  const cb = `rookie://auth/callback?code=c1&state=${stateOf(url)}`

  const first = await auth.handleCallback(cb)
  assert.deepEqual(first, { ok: true, session: { token: "jwt", user: { id: "u1", email: "a@b.com", name: "A" } } })
  assert.equal(requests[0]!.url, `${API}/api/v1/auth/oauth/exchange`)
  assert.equal(createHash("sha256").update(requests[0]!.body.code_verifier!).digest("base64url"), challenge)

  const replay = await auth.handleCallback(cb)
  assert.equal(replay.ok, false)
  assert.equal(requests.length, 1, "replayed state must not reach the API")
})

test("callbacks with unknown or expired state are ignored", async () => {
  const { auth, requests, advance } = harness()
  await auth.handleCallback("rookie://auth/callback?code=attacker&state=forged-state-value")
  const url = await auth.start("github")
  advance(11 * 60 * 1000)
  const expired = await auth.handleCallback(`rookie://auth/callback?code=c&state=${stateOf(url)}`)
  assert.deepEqual(expired, { ok: false, reason: "unknown_state", matched: false })
  assert.equal(requests.length, 0)
})

test("provider errors settle pending logins", async () => {
  const { auth } = harness()
  await auth.start("google")
  assert.deepEqual(await auth.handleCallback("rookie://auth/callback?error=cancelled"), { ok: false, reason: "cancelled", matched: true })
  assert.equal(auth.hasPending, false)
})

test("a rejected or malformed exchange is a failure", async () => {
  for (const response of [{ ok: false }, { ok: true, body: { token: "" } }]) {
    const { auth } = harness(response)
    const url = await auth.start("google")
    const out = await auth.handleCallback(`rookie://auth/callback?code=c&state=${stateOf(url)}`)
    assert.deepEqual(out, { ok: false, reason: "exchange_failed", matched: true })
  }
})

test("only rookie://auth/callback is accepted", () => {
  assert.equal(parseCallback("https://auth/callback?code=x"), null)
  assert.equal(parseCallback("rookie://evil/callback?code=x"), null)
  assert.equal(parseCallback("rookie://auth/other?code=x"), null)
  assert.deepEqual(parseCallback("rookie://auth/callback?code=x&state=y"), { code: "x", state: "y", error: undefined })
})
