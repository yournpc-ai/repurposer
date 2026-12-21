import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

import { Ledger } from "../ledger/store"
import type { SecretCipher } from "../models/store"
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
