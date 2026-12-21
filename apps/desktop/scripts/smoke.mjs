// Launches the real desktop shell and checks the trust boundary over CDP.
// Usage: pnpm --dir apps/desktop smoke [startUrl]
// Uses plain-HTTP targets for the negative checks so nothing opens in the system browser.
import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const electron = createRequire(import.meta.url)("electron")
const startUrl = process.argv[2] ?? "https://rookie.neuronworks.co.uk/home"
const port = 9333 + Math.floor(Math.random() * 500)
const userData = mkdtempSync(join(tmpdir(), "rookie-smoke-"))

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
const check = (name, ok, detail = "") => results.push({ name, ok: Boolean(ok), detail })

// Mimic a Finder launch: launchd gives apps only the system PATH, so CLI discovery
// must come from the login shell, not from this terminal's environment.
const finderEnv = {
  HOME: process.env.HOME,
  USER: process.env.USER,
  SHELL: process.env.SHELL,
  TMPDIR: process.env.TMPDIR,
  PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
}
const app = spawn(electron, [root, `--remote-debugging-port=${port}`], {
  env: { ...finderEnv, ROOKIE_DESKTOP_URL: startUrl, ROOKIE_DESKTOP_USER_DATA: userData },
  stdio: ["ignore", "ignore", "pipe"],
})
let stderr = ""
app.stderr.on("data", (d) => (stderr += d))

async function targets() {
  try {
    return await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  } catch {
    return []
  }
}

function session(wsUrl) {
  const ws = new WebSocket(wsUrl)
  let id = 0
  const pending = new Map()
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data)
    pending.get(msg.id)?.(msg)
    pending.delete(msg.id)
  }
  const ready = new Promise((r) => (ws.onopen = r))
  const evaluate = async (expression) => {
    await ready
    const msgId = ++id
    ws.send(JSON.stringify({ id: msgId, method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true } }))
    const msg = await new Promise((r) => pending.set(msgId, r))
    return msg.result?.result?.value
  }
  return { evaluate, close: () => ws.close() }
}

try {
  let page
  for (let i = 0; i < 60 && !page; i++) {
    await sleep(500)
    page = (await targets()).find((t) => t.type === "page" && t.url.startsWith(new URL(startUrl).origin))
  }
  check("window loads the trusted start page", page, page?.url ?? "no page target")
  if (page) {
    const s = session(page.webSocketDebuggerUrl)
    const origin = new URL(startUrl).origin
    let loaded = false
    for (let i = 0; i < 60 && !loaded; i++) {
      loaded = await s.evaluate(`location.origin === ${JSON.stringify(origin)} && document.readyState === 'complete'`)
      if (!loaded) await sleep(500)
    }
    check("page commits on the trusted origin", loaded, await s.evaluate("location.href"))
    const env = await s.evaluate("JSON.stringify(window.rookieDesktop?.env ?? null)")
    check("bridge exposed on the top-level Rookie page", JSON.parse(env)?.isDesktop === true, env)
    check("bridge is frozen", await s.evaluate("typeof window.rookieDesktop === 'object' && Object.isFrozen(window.rookieDesktop)"))
    check("no Node globals in the page", await s.evaluate("typeof require === 'undefined' && typeof process === 'undefined'"))

    const popup = await s.evaluate("window.open('http://example.com/') === null")
    check("popups are denied", popup)

    const before = await s.evaluate("location.href")
    await s.evaluate("location.href = 'http://example.com/'; true")
    await sleep(1500)
    const after = await s.evaluate("location.href")
    check("navigation to an untrusted origin is blocked", loaded && after === before, `${before} -> ${after}`)

    const providers = JSON.parse(await s.evaluate("rookieDesktop.agents.listProviders().then((p) => JSON.stringify(p))"))
    check("local CLIs are found from a Finder-style launch", Array.isArray(providers) && providers.some((p) => p.installed),
      providers.map((p) => `${p.id}=${p.installed ? p.version ?? "installed" : "missing"}`).join(", "))
    const tasks = await s.evaluate("rookieDesktop.automations.list().then((t) => t.map((x) => x.id).join(','))")
    check("built-in daily leads task is seeded", tasks?.includes("builtin-daily-leads"), tasks)
    const summary = await s.evaluate("rookieDesktop.leads.summary().then((x) => JSON.stringify(x))")
    check("ledger answers a daily summary", JSON.parse(summary ?? "null")?.leads === 0, summary)
    const rejected = await s.evaluate("rookieDesktop.automations.runNow('../etc').then(() => 'accepted', (e) => String(e.message))")
    check("malformed IPC input is rejected", rejected !== "accepted", rejected)
    const protectedBuiltin = await s.evaluate("rookieDesktop.automations.remove('builtin-daily-leads').then(() => 'removed', () => 'refused')")
    check("built-in task cannot be removed", protectedBuiltin === "refused")

    const frames = (await targets()).filter((t) => t.type === "iframe")
    for (const frame of frames) {
      const fs = session(frame.webSocketDebuggerUrl)
      const leaked = await fs.evaluate("typeof window.rookieDesktop !== 'undefined'")
      check(`bridge absent in iframe ${new URL(frame.url).origin}`, leaked === false)
      fs.close()
    }
    if (!frames.length) check("iframe isolation (no out-of-process iframes on this page)", true, "skipped")
    s.close()
  }
} finally {
  app.kill("SIGTERM")
  await Promise.race([new Promise((r) => app.once("exit", r)), sleep(12000)])
  check("app quits cleanly", app.exitCode !== null || app.signalCode !== null)
  check("ledger file created in the isolated data dir", existsSync(join(userData, "desktop.db")))
  rmSync(userData, { recursive: true, force: true })
}

for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? `  (${r.detail})` : ""}`)
const failed = results.filter((r) => !r.ok).length
if (failed && stderr) console.error(stderr.slice(-2000))
process.exit(failed ? 1 : 0)
