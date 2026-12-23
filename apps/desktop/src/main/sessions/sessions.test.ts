import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

import { Ledger } from "../ledger/store"
import type { SecretCipher } from "../models/store"
import { evaluateAgyToolPermission } from "./capabilities"
import { AuthorizedFoldersStore, DesktopMcpToolProvider } from "./desktopTools"
import { LocalMcpBridge } from "./localMcpBridge"
import { ProjectMcpKeyStore } from "./projectKeys"
import type { WorkbenchVersionRef } from "./types"

const fakeCipher: SecretCipher = {
  isAvailable: () => true,
  encrypt: (s) => `enc:${Buffer.from(s, "utf8").toString("base64")}`,
  decrypt: (s) => Buffer.from(s.replace(/^enc:/, ""), "base64").toString("utf8"),
}

test("ProjectMcpKeyStore issues, Keychain-caches, invalidates on 401, and revokes on logout", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rookie-projkeys-"))
  try {
    let issued = 0
    const revoked: string[] = []
    const store = new ProjectMcpKeyStore({
      dataDir: dir,
      apiOrigin: "http://127.0.0.1:8018",
      cipher: fakeCipher,
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        const u = String(url)
        if (init?.method === "POST" && u.endsWith("/api/v1/api-keys")) {
          issued += 1
          return new Response(
            JSON.stringify({ id: `key-${issued}`, api_key: `rookie_mcp_secret_${issued}` }),
            { status: 201 },
          )
        }
        if (init?.method === "DELETE" && u.includes("/api/v1/api-keys/")) {
          revoked.push(u.split("/").pop()!)
          return new Response(null, { status: 204 })
        }
        return new Response("not found", { status: 404 })
      }) as typeof fetch,
    })

    store.syncAuth("user-jwt-token")
    const k1 = await store.ensureKey("proj-111")
    const k2 = await store.ensureKey("proj-111")
    assert.equal(k1, "rookie_mcp_secret_1")
    assert.equal(k2, "rookie_mcp_secret_1")
    assert.equal(issued, 1)

    // Plaintext must not be on disk
    const raw = readFileSync(join(dir, "project-mcp-keys.json"), "utf8")
    assert.equal(raw.includes("rookie_mcp_secret_1"), false)

    // Invalidate re-issues
    store.invalidate("proj-111")
    const k3 = await store.ensureKey("proj-111")
    assert.equal(k3, "rookie_mcp_secret_2")
    assert.equal(issued, 2)

    await store.clearAll()
    assert.deepEqual(revoked, ["key-2"])
    assert.equal(store.getCachedKey("proj-111"), null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("LocalMcpBridge isolates keys, triggers workbench versionUpdated, and spills preview images", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rookie-mcpbridge-"))
  const framesDir = join(dir, "frames")
  const seenRefs: WorkbenchVersionRef[] = []
  let upstreamAuth = ""

  const keyStore = new ProjectMcpKeyStore({
    dataDir: dir,
    apiOrigin: "http://127.0.0.1:8018",
    cipher: fakeCipher,
    fetchImpl: (async () =>
      new Response(JSON.stringify({ id: "k1", api_key: "rookie_mcp_real_secret" }), { status: 201 })) as typeof fetch,
  })
  keyStore.syncAuth("user-jwt")

  // 1x1 PNG base64
  const pngB64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
  const bridge = new LocalMcpBridge({
    apiOrigin: "http://127.0.0.1:8018",
    keyStore,
    fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
      upstreamAuth = String((init?.headers as Record<string, string>)?.Authorization ?? "")
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 7,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  version_ref: { composition_id: "c1", composition_version_id: "cv_999", version: 3 },
                }),
              },
              { type: "image", mimeType: "image/png", data: pngB64 },
            ],
            isError: false,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )
    }) as typeof fetch,
  })

  try {
    const { url, token } = await bridge.registerSession({
      projectId: "proj-abc",
      framesDir,
      onVersionUpdated: (ref) => seenRefs.push(ref),
    })

    // Unauthorized request rejected
    const unauth = await fetch(url, { method: "POST", body: "{}" })
    assert.equal(unauth.status, 401)

    // Authorized tools/call forwarded with real key, spills image, emits versionRef
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name: "rookie_preview_timeline", arguments: {} },
      }),
    })
    assert.equal(res.status, 200)
    assert.equal(upstreamAuth, "Bearer rookie_mcp_real_secret")
    assert.equal(seenRefs.length, 1)
    assert.equal(seenRefs[0]?.composition_version_id, "cv_999")

    const body = (await res.json()) as { result: { content: Array<Record<string, unknown>> } }
    // Keeps original text + original native image + adds saved local frame path note
    assert.equal(body.result.content.length, 3)
    const note = String(body.result.content[2]?.text ?? "")
    assert.equal(note.includes("frame_1.png"), true)
    assert.equal(existsSync(join(framesDir, "frame_1.png")), true)
  } finally {
    await bridge.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("Ledger persists and cascades local_sessions and local_turns", () => {
  const dir = mkdtempSync(join(tmpdir(), "rookie-localsess-"))
  const ledger = new Ledger(join(dir, "desktop.db"))
  try {
    const sess = ledger.createLocalSession({
      projectId: "proj-1",
      providerId: "agy",
      model: "gemini-4-neon-high",
      title: "Promo cut",
    })
    assert.equal(sess.id.startsWith("local:"), true)
    assert.equal(ledger.listLocalSessions("proj-1").length, 1)

    ledger.upsertLocalTurn(sess.id, "t1", 1, { turn_id: "t1", status: "working" })
    ledger.upsertLocalTurn(sess.id, "t1", 4, { turn_id: "t1", status: "completed", final_reply: { text: "Done" } })
    const turns = ledger.listLocalTurns(sess.id)
    assert.equal(turns.length, 1)
    assert.equal(turns[0]?.status, "completed")

    ledger.updateLocalSession(sess.id, { remoteSessionId: "acp-uuid-42" })
    assert.equal(ledger.getLocalSession(sess.id)?.remoteSessionId, "acp-uuid-42")

    ledger.deleteLocalSession(sess.id)
    assert.equal(ledger.listLocalSessions("proj-1").length, 0)
    assert.equal(ledger.listLocalTurns(sess.id).length, 0)
  } finally {
    ledger.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("Single-Owner ACP permission broker enforces rookie_capture_web vs browser_* and allows native research/image", () => {
  const ctx = {
    sessionDir: "/tmp/rookie-sess-1",
    authorizedFolders: ["/Users/demo/Footage"],
    mcpSchemaRoot: "/Users/demo/.gemini/antigravity-cli/mcp/rookie",
    antigravityBrainRoot: "/Users/demo/.gemini/antigravity/brain",
  }

  // Allowed
  assert.equal(evaluateAgyToolPermission({ name: "call_mcp_tool", rawInput: { ServerName: "rookie", ToolName: "rookie_set_subtitles" } }, ctx), true)
  assert.equal(evaluateAgyToolPermission({ name: "rookie_capture_web" }, ctx), true)
  assert.equal(evaluateAgyToolPermission({ name: "desktop_upload_local_file" }, ctx), true)
  assert.equal(evaluateAgyToolPermission({ name: "search_web" }, ctx), true)
  assert.equal(evaluateAgyToolPermission({ name: "read_url_content" }, ctx), true)
  assert.equal(evaluateAgyToolPermission({ name: "generate_image" }, ctx), true)
  assert.equal(evaluateAgyToolPermission({ name: "view_file", rawInput: { AbsolutePath: "/Users/demo/Footage/clip.mp4" } }, ctx), true)
  assert.equal(evaluateAgyToolPermission({ name: "view_file", rawInput: { AbsolutePath: "/Users/demo/.gemini/antigravity/brain/gen.png" } }, ctx), true)

  // Denied (conflicts & escapes)
  assert.equal(evaluateAgyToolPermission({ name: "browser_subagent" }, ctx), false)
  assert.equal(evaluateAgyToolPermission({ name: "browser_open" }, ctx), false)
  assert.equal(evaluateAgyToolPermission({ name: "run_command" }, ctx), false)
  assert.equal(evaluateAgyToolPermission({ name: "write_to_file" }, ctx), false)
  assert.equal(evaluateAgyToolPermission({ name: "schedule" }, ctx), false)
  assert.equal(evaluateAgyToolPermission({ name: "call_mcp_tool", rawInput: { ServerName: "other" } }, ctx), false)
  assert.equal(evaluateAgyToolPermission({ name: "view_file", rawInput: { AbsolutePath: "/etc/passwd" } }, ctx), false)

  // Bare MCP tool names allowed via allowedMcpTools or serverName === "rookie" (or disambiguated "rookie_<hex>")
  const ctxWithBare = { ...ctx, allowedMcpTools: new Set(["insert_program", "preview"]) }
  assert.equal(evaluateAgyToolPermission({ name: "insert_program" }, ctxWithBare), true)
  assert.equal(evaluateAgyToolPermission({ name: "configure_timeline", serverName: "rookie" }, ctx), true)
  assert.equal(evaluateAgyToolPermission({ name: "configure_timeline", mcpServer: "rookie_53d86d8b" }, ctx), true)
  assert.equal(
    evaluateAgyToolPermission({ name: "call_mcp_tool", rawInput: { ServerName: "rookie_53d86d8b", ToolName: "update_focus" } }, ctx),
    true,
  )
  assert.equal(
    evaluateAgyToolPermission({ name: "call_mcp_tool", rawInput: { ServerName: "other_53d86d8b", ToolName: "update_focus" } }, ctx),
    false,
  )
  assert.equal(evaluateAgyToolPermission({ name: "unknown_tool" }, ctxWithBare), false)
  assert.equal(evaluateAgyToolPermission({ name: "run_command", serverName: "rookie" }, ctxWithBare), false)
})

test("LocalMcpBridge merges desktop_* tools, runs desktop_upload_local_file, and hot-reloads Studio on any rookie_* version_ref", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rookie-desktools-"))
  const mediaDir = join(dir, "media")
  const sessionDir = join(dir, "sess")
  const framesDir = join(sessionDir, "frames")
  mkdirSync(mediaDir, { recursive: true })
  const imgPath = join(mediaDir, "hero.png")
  writeFileSync(imgPath, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"))

  const ledger = new Ledger(join(dir, "desktop.db"))
  const folders = new AuthorizedFoldersStore(dir)
  folders.add(mediaDir)
  const notifications: Array<{ title: string; body: string }> = []
  let putCalled = false

  const desktopTools = new DesktopMcpToolProvider({
    folders,
    ledger,
    shellEnv: async () => ({ PATH: process.env.PATH ?? "" }),
    notify: (title, body) => notifications.push({ title, body }),
    fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).startsWith("https://tos.test/upload") && init?.method === "PUT") {
        putCalled = true
        return new Response(null, { status: 200 })
      }
      return new Response("unexpected", { status: 404 })
    }) as typeof fetch,
  })

  const keyStore = new ProjectMcpKeyStore({
    dataDir: dir,
    apiOrigin: "http://127.0.0.1:8018",
    cipher: fakeCipher,
    fetchImpl: (async () =>
      new Response(JSON.stringify({ id: "k1", api_key: "rookie_mcp_real_secret" }), { status: 201 })) as typeof fetch,
  })
  keyStore.syncAuth("user-jwt")

  const seenRefs: WorkbenchVersionRef[] = []
  const bridge = new LocalMcpBridge({
    apiOrigin: "http://127.0.0.1:8018",
    keyStore,
    desktopTools,
    fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
      const req = JSON.parse(String(init?.body || "{}")) as {
        id: unknown
        method: string
        params?: { name?: string; arguments?: Record<string, unknown> }
      }
      if (req.method === "tools/list") {
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { tools: [{ name: "rookie_set_subtitles" }] } }),
          { status: 200 },
        )
      }
      const name = req.params?.name
      if (name === "rookie_create_media_upload") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: req.id,
            result: {
              content: [{ type: "text", text: JSON.stringify({ upload_url: "https://tos.test/upload/hero.png", headers: { "Content-Type": "image/png" } }) }],
              isError: false,
            },
          }),
          { status: 200 },
        )
      }
      if (name === "rookie_register_media") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: req.id,
            result: {
              content: [{ type: "text", text: JSON.stringify({ source_id: "snap_77", asset_id: "asset_77", kind: "image" }) }],
              isError: false,
            },
          }),
          { status: 200 },
        )
      }
      // Bridged rookie_set_subtitles returning a fresh version_ref
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: req.id,
          result: {
            content: [{ type: "text", text: JSON.stringify({ version_ref: { composition_id: "c1", composition_version_id: "cv_text_1" } }) }],
            isError: false,
          },
        }),
        { status: 200 },
      )
    }) as typeof fetch,
  })

  try {
    const { url, token } = await bridge.registerSession({
      projectId: "proj-1",
      sessionDir,
      framesDir,
      onVersionUpdated: (ref) => seenRefs.push(ref),
    })

    const rpc = async (method: string, params?: Record<string, unknown>) => {
      const res = await fetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) }),
      })
      return (await res.json()) as { result: Record<string, unknown> }
    }

    // 1. tools/list merges desktop_* tools alongside upstream rookie_* tools
    const listRes = await rpc("tools/list")
    const names = (listRes.result.tools as Array<{ name: string }>).map((t) => t.name)
    assert.equal(names.includes("rookie_set_subtitles"), true)
    assert.equal(names.includes("desktop_scan_folder"), true)
    assert.equal(names.includes("desktop_upload_local_file"), true)
    assert.equal(names.includes("desktop_list_leads"), true)

    // 2. desktop_scan_folder reads authorized folder
    const scanRes = await rpc("tools/call", { name: "desktop_scan_folder", arguments: { folder: mediaDir } })
    const scanData = JSON.parse(String((scanRes.result.content as Array<{ text: string }>)[0]?.text)) as { count: number }
    assert.equal(scanData.count, 1)

    // 3. desktop_upload_local_file uploads via TOS PUT and returns source_id
    const uploadRes = await rpc("tools/call", { name: "desktop_upload_local_file", arguments: { path: imgPath, title: "Hero" } })
    assert.equal(uploadRes.result.isError, false)
    assert.equal(putCalled, true)
    const uploadData = JSON.parse(String((uploadRes.result.content as Array<{ text: string }>)[0]?.text)) as { source_id: string }
    assert.equal(uploadData.source_id, "snap_77")

    // 4. desktop_notify fires callback
    await rpc("tools/call", { name: "desktop_notify", arguments: { title: "Done", body: "Cut ready" } })
    assert.equal(notifications.length, 1)

    // 5. Any rookie_* tool (rookie_set_subtitles) triggers hot-reload once per distinct composition_version_id
    await rpc("tools/call", { name: "rookie_set_subtitles", arguments: {} })
    await rpc("tools/call", { name: "rookie_set_subtitles", arguments: {} })
    assert.equal(seenRefs.length, 1)
    assert.equal(seenRefs[0]?.composition_version_id, "cv_text_1")
  } finally {
    await bridge.close()
    ledger.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("LocalMcpBridge routes dynamically to turn-scoped upstream without 401 retry and fires version_ref for bare tool names", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rookie-mcp-turn-"))
  const framesDir = join(dir, "frames")
  const ledger = new Ledger(join(dir, "desktop.db"))
  const folders = new AuthorizedFoldersStore(dir)
  const desktopTools = new DesktopMcpToolProvider({
    folders,
    ledger,
    shellEnv: async () => ({ PATH: process.env.PATH ?? "" }),
  })

  let keyStoreCalls = 0
  const keyStore = new ProjectMcpKeyStore({
    dataDir: dir,
    apiOrigin: "http://127.0.0.1:8018",
    cipher: fakeCipher,
    fetchImpl: (async () => {
      keyStoreCalls += 1
      return new Response(JSON.stringify({ id: "k1", api_key: "rookie_mcp_default_key" }), { status: 201 })
    }) as typeof fetch,
  })
  keyStore.syncAuth("user-jwt")

  const seenRequests: Array<{ url: string; auth: string }> = []
  let return401OnTurn = false
  const seenRefs: WorkbenchVersionRef[] = []

  const bridge = new LocalMcpBridge({
    apiOrigin: "http://127.0.0.1:8018",
    keyStore,
    desktopTools,
    fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
      const targetUrl = String(url)
      const auth = String((init?.headers as Record<string, string>)?.Authorization ?? "")
      seenRequests.push({ url: targetUrl, auth })
      if (return401OnTurn && targetUrl.includes("/turn/")) {
        return new Response(JSON.stringify({ error: "expired turn token" }), { status: 401 })
      }
      const req = JSON.parse(String(init?.body || "{}")) as { id: unknown; method: string }
      if (req.method === "tools/list") {
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { tools: [{ name: "insert_program" }] } }),
          { status: 200 },
        )
      }
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: req.id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  version_ref: { composition_id: "c1", composition_version_id: "cv_bare_1" },
                }),
              },
            ],
            isError: false,
          },
        }),
        { status: 200 },
      )
    }) as typeof fetch,
  })

  try {
    const { url, token, setUpstream } = await bridge.registerSession({
      projectId: "proj-turn",
      framesDir,
      onVersionUpdated: (ref) => seenRefs.push(ref),
    })

    const rpc = async (method: string, params?: Record<string, unknown>) => {
      const res = await fetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) }),
      })
      return { status: res.status, json: (await res.json()) as { result?: Record<string, unknown> } }
    }

    // Set dynamic turn-scoped upstream
    setUpstream("http://127.0.0.1:8018/api/v1/mcp/turn/abc", "turn_secret_token")

    // tools/list merges desktop_* with turn-scoped tools
    const listRes = await rpc("tools/list")
    const names = (listRes.json.result?.tools as Array<{ name: string }>).map((t) => t.name)
    assert.equal(names.includes("insert_program"), true)
    assert.equal(names.includes("desktop_list_authorized_folders"), true)

    // Bare tool name (insert_program) triggers onVersionUpdated
    const callRes = await rpc("tools/call", { name: "insert_program", arguments: {} })
    assert.equal(callRes.status, 200)
    assert.equal(seenRefs.length, 1)
    assert.equal(seenRefs[0]?.composition_version_id, "cv_bare_1")
    assert.equal(keyStoreCalls, 0)
    assert.deepEqual(seenRequests[0], {
      url: "http://127.0.0.1:8018/api/v1/mcp/turn/abc",
      auth: "Bearer turn_secret_token",
    })

    // 401 on turn-scoped token does NOT retry via keyStore
    return401OnTurn = true
    const errRes = await rpc("tools/call", { name: "insert_program", arguments: {} })
    assert.equal(errRes.status, 401)
    assert.equal(keyStoreCalls, 0)

    // Clearing upstream restores default /api/v1/mcp + keyStore path
    return401OnTurn = false
    setUpstream(null, null)
    const defaultRes = await rpc("tools/call", { name: "rookie_set_subtitles", arguments: {} })
    assert.equal(defaultRes.status, 200)
    assert.equal(keyStoreCalls, 1)
    assert.deepEqual(seenRequests[seenRequests.length - 1], {
      url: "http://127.0.0.1:8018/api/v1/mcp",
      auth: "Bearer rookie_mcp_default_key",
    })
  } finally {
    await bridge.close()
    ledger.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
