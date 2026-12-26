import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import test from "node:test"

import {
  LocalRenderService,
  computeDesktopChromePoolSize,
  computeDesktopPageLimit,
  resolveDefaultWorkspaceRoot,
} from "./localRender"

test("computeDesktopChromePoolSize and computeDesktopPageLimit mirror host scaling rules", () => {
  assert.equal(computeDesktopChromePoolSize(4, 8), 1)
  assert.equal(computeDesktopChromePoolSize(8, 16), 2)
  assert.equal(computeDesktopChromePoolSize(16, 32), 3)

  assert.equal(computeDesktopPageLimit(1, 4, 8), 4)
  assert.equal(computeDesktopPageLimit(2, 8, 16), 6)
  assert.equal(computeDesktopPageLimit(3, 16, 32), 8)
})

test("LocalRenderService probes local hardware and recommends local or cloud route cleanly", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "rookie-desktop-render-test-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const workspaceRoot = resolve(__dirname, "../../../../..")
  const svc = new LocalRenderService({
    dataDir: dir,
    resourcesPath: join(dir, "resources"),
    isPackaged: false,
    workspaceRoot,
    shellEnv: async () => ({ ...process.env } as Record<string, string>),
  })

  const caps = await svc.getCapabilities(true)
  assert.ok(caps.cpuCount >= 1)
  assert.ok(caps.memoryGb > 0)
  assert.equal(caps.recommendedRoute, caps.localRenderReady ? "local" : "cloud")
  if (caps.ffmpegPath) {
    assert.ok(caps.videoEncoder !== null)
    assert.ok(caps.availableEncoders.includes(caps.videoEncoder))
  }

  // Packaged mode with empty resources dir reports honest missing components -> cloud fallback.
  const emptyPkg = new LocalRenderService({
    dataDir: dir,
    resourcesPath: join(dir, "empty-resources"),
    isPackaged: true,
    shellEnv: async () => ({ PATH: "" }),
  })
  const pkgCaps = await emptyPkg.getCapabilities(true)
  assert.equal(pkgCaps.localRenderReady, false)
  assert.equal(pkgCaps.recommendedRoute, "cloud")
  assert.ok(pkgCaps.missingComponents.includes("render-worker"))
  assert.ok(pkgCaps.fallbackReason?.includes("Missing local render components"))
})

test("resolveDefaultWorkspaceRoot resolves repo root from both src/main/render and bundled dist/", async (t) => {
  const repoRoot = resolve(__dirname, "../../../../..")
  const bundledDistDir = join(repoRoot, "apps", "desktop", "dist")
  assert.equal(resolveDefaultWorkspaceRoot(__dirname), repoRoot)
  assert.equal(resolveDefaultWorkspaceRoot(bundledDistDir), repoRoot)

  const dir = mkdtempSync(join(tmpdir(), "rookie-desktop-render-default-root-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const svc = new LocalRenderService({
    dataDir: dir,
    resourcesPath: join(dir, "resources"),
    isPackaged: false,
    shellEnv: async () => ({ PATH: "" }),
  })
  const caps = await svc.getCapabilities(true)
  assert.ok(caps.ffmpegPath?.endsWith("scratch/ffmpeg-static/ffmpeg"), `expected repo ffmpeg, got ${caps.ffmpegPath}`)
  assert.ok(caps.renderWorkerEntry?.endsWith("apps/render/src/server.ts"))
})
