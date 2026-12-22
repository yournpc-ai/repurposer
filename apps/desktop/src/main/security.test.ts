import assert from "node:assert/strict"
import { test } from "node:test"

import { DEV_API_ORIGIN, DEV_ORIGIN, PRODUCTION_ORIGIN, isExternalWebUrl, isTrustedUrl, resolveShellConfig } from "./security"

test("API origin follows the site, dev web uses the local API", () => {
  assert.equal(resolveShellConfig({}, true).apiOrigin, PRODUCTION_ORIGIN)
  assert.equal(resolveShellConfig({}, false).apiOrigin, DEV_API_ORIGIN)
  assert.equal(resolveShellConfig({ ROOKIE_DESKTOP_URL: `${PRODUCTION_ORIGIN}/home` }, false).apiOrigin, PRODUCTION_ORIGIN)
  assert.equal(resolveShellConfig({ ROOKIE_DESKTOP_API_URL: "http://127.0.0.1:9000" }, false).apiOrigin, "http://127.0.0.1:9000")
  assert.equal(resolveShellConfig({ ROOKIE_DESKTOP_API_URL: "http://evil.example" }, true).apiOrigin, PRODUCTION_ORIGIN)
})

test("packaged app defaults to the production origin only", () => {
  const config = resolveShellConfig({}, true)
  assert.equal(config.startUrl, `${PRODUCTION_ORIGIN}/home`)
  assert.deepEqual(config.trustedOrigins, [PRODUCTION_ORIGIN])
})

test("development defaults to the local web dev server", () => {
  const config = resolveShellConfig({}, false)
  assert.equal(config.startUrl, `${DEV_ORIGIN}/home`)
  assert.deepEqual(config.trustedOrigins, [DEV_ORIGIN])
})

test("override accepts https and loopback http", () => {
  assert.equal(resolveShellConfig({ ROOKIE_DESKTOP_URL: "https://staging.example.com/home" }, true).startUrl,
    "https://staging.example.com/home")
  assert.equal(resolveShellConfig({ ROOKIE_DESKTOP_URL: "http://127.0.0.1:3000/" }, false).startUrl,
    "http://127.0.0.1:3000/")
})

test("override rejects plain http on public hosts and odd schemes", () => {
  for (const value of ["http://evil.example.com", "javascript:alert(1)", "file:///etc/passwd", "https://u:p@x.com"]) {
    assert.equal(resolveShellConfig({ ROOKIE_DESKTOP_URL: value }, true).startUrl, `${PRODUCTION_ORIGIN}/home`, value)
  }
})

test("trust is decided by exact origin", () => {
  const config = resolveShellConfig({}, true)
  assert.ok(isTrustedUrl(`${PRODUCTION_ORIGIN}/projects/1`, config))
  assert.ok(!isTrustedUrl("https://rookie.neuronworks.co.uk.evil.com/", config))
  assert.ok(!isTrustedUrl("http://rookie.neuronworks.co.uk/", config))
  assert.ok(!isTrustedUrl("https://checkout.stripe.com/pay", config))
  assert.ok(!isTrustedUrl("about:blank", config))
  assert.ok(!isTrustedUrl(undefined, config))
})

test("only https links leave for the system browser", () => {
  assert.ok(isExternalWebUrl("https://checkout.stripe.com/pay"))
  assert.ok(!isExternalWebUrl("http://example.com"))
  assert.ok(!isExternalWebUrl("file:///Applications"))
  assert.ok(!isExternalWebUrl("smb://share"))
})
