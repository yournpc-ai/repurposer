import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

import { isAllowedProviderUrl } from "./catalog"
import { LocalProviderStore, type SecretCipher } from "./store"

const fakeCipher: SecretCipher = {
  isAvailable: () => true,
  encrypt: (s) => `enc:${Buffer.from(s, "utf8").toString("base64")}`,
  decrypt: (s) => Buffer.from(s.replace(/^enc:/, ""), "base64").toString("utf8"),
}

test("provider host allowlist permits only official HTTPS endpoints", () => {
  assert.equal(isAllowedProviderUrl("deepseek", "https://api.deepseek.com/v1/chat/completions"), true)
  assert.equal(isAllowedProviderUrl("minimax", "https://api.minimax.io/v1/chat/completions"), true)
  assert.equal(isAllowedProviderUrl("gemini", "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"), true)
  assert.equal(isAllowedProviderUrl("openai", "https://api.openai.com/v1/chat/completions"), true)
  assert.equal(isAllowedProviderUrl("anthropic", "https://api.anthropic.com/v1/messages"), true)

  assert.equal(isAllowedProviderUrl("anthropic", "https://api.openai.com/v1/messages"), false)

  assert.equal(isAllowedProviderUrl("deepseek", "http://api.deepseek.com/v1/chat/completions"), false)
  assert.equal(isAllowedProviderUrl("deepseek", "https://evil.example/v1/chat/completions"), false)
  assert.equal(isAllowedProviderUrl("openai", "https://api.deepseek.com/v1/chat/completions"), false)
  assert.equal(isAllowedProviderUrl("openai", "https://user:pass@api.openai.com/v1/models"), false)
})

test("LocalProviderStore encrypts keys at rest and never exposes plaintext to renderer views", () => {
  const dir = mkdtempSync(join(tmpdir(), "rookie-models-test-"))
  try {
    const store = new LocalProviderStore({ dataDir: dir, cipher: fakeCipher })
    const saved = store.saveProvider({ provider: "deepseek", apiKey: "sk-secret-1234567890abcd" })
    assert.equal(saved.hasKey, true)
    assert.equal(saved.keyHint, "sk-s••••abcd")
    assert.deepEqual(saved.enabledModels, ["deepseek-chat"])

    // Disk file must never contain plaintext secret.
    const rawSecrets = readFileSync(join(dir, "local-provider-keys.json"), "utf8")
    assert.equal(rawSecrets.includes("sk-secret-1234567890abcd"), false)

    // Main process can decrypt it; renderer listEnabledModels sees only metadata.
    assert.equal(store.getSecretKey("deepseek"), "sk-secret-1234567890abcd")
    const enabled = store.listEnabledModels()
    assert.equal(enabled.length, 1)
    assert.equal(enabled[0]?.id, "local:deepseek:deepseek-chat")
    assert.equal(JSON.stringify(enabled).includes("sk-secret"), false)

    // Removing the key clears enabled model exposure.
    store.saveProvider({ provider: "deepseek", apiKey: null })
    assert.equal(store.getSecretKey("deepseek"), null)
    assert.equal(store.listEnabledModels().length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("testProvider verifies connectivity and records status", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rookie-models-probe-"))
  try {
    let capturedAuth = ""
    let capturedUrl = ""
    const store = new LocalProviderStore({
      dataDir: dir,
      cipher: fakeCipher,
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        capturedUrl = String(url)
        capturedAuth = String((init?.headers as Record<string, string>)?.Authorization ?? "")
        return new Response(JSON.stringify({ data: [] }), { status: 200 })
      }) as typeof fetch,
    })
    store.saveProvider({ provider: "openai", apiKey: "sk-proj-testkey1234" })
    const result = await store.testProvider("openai")
    assert.equal(result.ok, true)
    assert.equal(capturedUrl, "https://api.openai.com/v1/models")
    assert.equal(capturedAuth, "Bearer sk-proj-testkey1234")
    const view = store.listProviders().find((p) => p.id === "openai")
    assert.equal(view?.lastTest?.ok, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("testProvider uses x-api-key and anthropic-version headers for Anthropic", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rookie-models-anthropic-"))
  try {
    let capturedHeaders: Record<string, string> = {}
    let capturedUrl = ""
    const store = new LocalProviderStore({
      dataDir: dir,
      cipher: fakeCipher,
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        capturedUrl = String(url)
        capturedHeaders = (init?.headers as Record<string, string>) ?? {}
        return new Response(JSON.stringify({ data: [] }), { status: 200 })
      }) as typeof fetch,
    })
    store.saveProvider({ provider: "anthropic", apiKey: "sk-ant-testkey1234" })
    const result = await store.testProvider("anthropic")
    assert.equal(result.ok, true)
    assert.equal(capturedUrl, "https://api.anthropic.com/v1/models")
    assert.equal(capturedHeaders["x-api-key"], "sk-ant-testkey1234")
    assert.equal(capturedHeaders["anthropic-version"], "2023-06-01")
    assert.equal(capturedHeaders.Authorization, undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
