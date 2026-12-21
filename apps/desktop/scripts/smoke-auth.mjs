// End-to-end check of desktop sign-in without Google: a local fake API stands in for Rookie.
// Verifies rookie:// registration and delivery, state checks, PKCE exchange and session handoff.
// Note: step 1 opens a local "test sign-in" tab in your default browser (you can close it).
// Usage: pnpm --dir apps/desktop smoke:auth
import { execFileSync, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const electron = createRequire(import.meta.url)("electron")
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
const check = (name, ok, detail = "") => results.push({ name, ok: Boolean(ok), detail })

const fake = { challenge: null, state: null, exchanges: 0, verified: false }
const PAGE = `<!doctype html><title>fake rookie</title><script>
  window.__session = null; window.__errors = [];
  window.rookieDesktop?.auth.onSession((s) => { window.__session = s });
  window.rookieDesktop?.auth.onError((r) => { window.__errors.push(r) });
</script><p>fake rookie page</p>`

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://x")
  if (req.method === "GET" && url.pathname === "/api/v1/auth/oauth/google/start") {
    fake.challenge = url.searchParams.get("code_challenge")
    fake.state = url.searchParams.get("desktop_state")
    res.writeHead(200, { "content-type": "text/html" }).end("<p>Rookie desktop sign-in test. You can close this tab.</p>")
  } else if (req.method === "POST" && url.pathname === "/api/v1/auth/oauth/exchange") {
    let body = ""
    req.on("data", (c) => (body += c))
    req.on("end", () => {
      fake.exchanges++
      const { code, code_verifier } = JSON.parse(body)
      fake.verified = code === "test-code" && createHash("sha256").update(code_verifier ?? "").digest("base64url") === fake.challenge
      if (!fake.verified) return res.writeHead(400).end("{}")
      res.writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ token: "test-token", user: { id: "u-test", email: "test@rookie.local", name: "Test" } }))
    })
  } else {
    res.writeHead(200, { "content-type": "text/html" }).end(PAGE)
  }
})
await new Promise((r) => server.listen(0, "127.0.0.1", r))
const origin = `http://127.0.0.1:${server.address().port}`
const port = 9900 + Math.floor(Math.random() * 400)
const userData = mkdtempSync(join(tmpdir(), "rookie-auth-smoke-"))

const app = spawn(electron, [root, `--remote-debugging-port=${port}`], {
  env: { ...process.env, ROOKIE_DESKTOP_URL: `${origin}/`, ROOKIE_DESKTOP_API_URL: origin, ROOKIE_DESKTOP_USER_DATA: userData },
  stdio: "ignore",
})

async function pageSession() {
  for (let i = 0; i < 60; i++) {
    await sleep(500)
    const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).catch(() => [])
    const page = list.find((t) => t.type === "page" && t.url.startsWith(origin))
    if (page) {
      const ws = new WebSocket(page.webSocketDebuggerUrl)
      await new Promise((r) => (ws.onopen = r))
      let id = 0
      const pending = new Map()
      ws.onmessage = (e) => {
        const m = JSON.parse(e.data)
        pending.get(m.id)?.(m)
      }
      const evaluate = async (expression) => {
        const msgId = ++id
        ws.send(JSON.stringify({ id: msgId, method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true } }))
        return (await new Promise((r) => pending.set(msgId, r))).result?.result?.value
      }
      return { evaluate, close: () => ws.close() }
    }
  }
  return null
}
const openLink = (link) => execFileSync("open", [link])

try {
  const s = await pageSession()
  check("desktop window loads the trusted page", s)
  if (s) {
    for (let i = 0; i < 20 && !(await s.evaluate("Boolean(window.rookieDesktop?.auth)")); i++) await sleep(250)
    await s.evaluate("window.rookieDesktop.auth.startBrowserLogin('google').then(() => true)")
    for (let i = 0; i < 40 && !fake.state; i++) await sleep(250)
    check("browser sign-in starts with a PKCE challenge and state", /^[\w-]{43}$/.test(fake.challenge ?? "") && fake.state, `state=${fake.state}`)

    openLink("rookie://auth/callback?code=test-code&state=forged-state-0123456789")
    await sleep(2000)
    check("a forged callback is ignored", fake.exchanges === 0 && (await s.evaluate("window.__session")) === null)

    const good = `rookie://auth/callback?code=test-code&state=${fake.state}`
    openLink(good)
    let session = null
    for (let i = 0; i < 40 && !session; i++) {
      await sleep(250)
      session = await s.evaluate("window.__session")
    }
    check("rookie:// link reaches the running app and the code is exchanged with the verifier", fake.verified, `exchanges=${fake.exchanges}`)
    check("the session is handed to the page", session?.token === "test-token" && session?.user?.email === "test@rookie.local")

    openLink(good)
    await sleep(2000)
    check("replaying the same callback does not exchange again", fake.exchanges === 1, `exchanges=${fake.exchanges}`)
    s.close()
  }
} finally {
  app.kill("SIGTERM")
  server.close()
  await Promise.race([new Promise((r) => app.once("exit", r)), sleep(12000)])
  check("app quits cleanly after the flow", app.exitCode !== null || app.signalCode !== null)
  rmSync(userData, { recursive: true, force: true })
}

for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? `  (${r.detail})` : ""}`)
process.exit(results.some((r) => !r.ok) ? 1 : 0)
