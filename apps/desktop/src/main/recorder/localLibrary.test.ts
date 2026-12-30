import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

import { getDesktopStrings, normalizeDesktopLocale } from "../i18n"
import { LocalRecordingsLibrary, isSafeRecordingFilename } from "./localLibrary"

test("desktop i18n normalizes locale and keeps tray/menu strings strictly language-consistent", () => {
  assert.equal(normalizeDesktopLocale("zh-CN"), "zh")
  assert.equal(normalizeDesktopLocale("en-US"), "en")
  assert.equal(normalizeDesktopLocale("fr"), null)

  const zh = getDesktopStrings("zh")
  const en = getDesktopStrings("en")
  assert.ok(zh.tray.openRookie.includes("打开"))
  assert.ok(zh.tray.startRecording.includes("录制"))
  assert.ok(!/[A-Za-z]{4,}/.test(zh.tray.openAutomationsAndLeads))
  assert.equal(en.tray.openAutomationsAndLeads, "Open Automations && Leads")
  assert.ok(!/[\u4e00-\u9fff]/.test(en.tray.startRecording))
  assert.ok(!/[\u4e00-\u9fff]/.test(en.menu.startRecording))
})

test("isSafeRecordingFilename blocks traversal and non-media files while allowing screenshots", () => {
  assert.equal(isSafeRecordingFilename("Rookie-20261226-010203.mp4"), true)
  assert.equal(isSafeRecordingFilename("Rookie-Shot-2026-12-30-010203.png"), true)
  assert.equal(isSafeRecordingFilename("clip.mov"), true)
  assert.equal(isSafeRecordingFilename(".tmp-hidden.mov"), false)
  assert.equal(isSafeRecordingFilename("../secret.mp4"), false)
  assert.equal(isSafeRecordingFilename("sub/clip.mp4"), false)
  assert.equal(isSafeRecordingFilename("notes.txt"), false)
})

test("LocalRecordingsLibrary lists, serves Range streams with token auth, and deletes recordings", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "rookie-local-rec-test-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const payload = Buffer.from("0123456789abcdef0123456789abcdef")
  const clipPath = join(dir, "Rookie-20261226-053000.mp4")
  writeFileSync(clipPath, payload)
  writeFileSync(join(dir, ".tmp-ignore.mov"), Buffer.from("ignored"))

  const lib = new LocalRecordingsLibrary({
    outputDir: dir,
    allowedOrigin: "http://localhost:3000",
    resolveMediaTools: async () => ({ ffmpegPath: null, ffprobePath: null }),
  })
  t.after(() => lib.dispose())

  const items = await lib.list()
  assert.equal(items.length, 1)
  const first = items[0]
  assert.ok(first)
  assert.equal(first.filename, "Rookie-20261226-053000.mp4")
  assert.equal(first.title, "Rookie-20261226-053000")
  assert.equal(first.sizeBytes, payload.length)

  // Full 200 GET
  const resFull = await fetch(first.streamUrl, {
    headers: { Origin: "http://localhost:3000" },
  })
  assert.equal(resFull.status, 200)
  assert.equal(resFull.headers.get("access-control-allow-origin"), "http://localhost:3000")
  assert.deepEqual(Buffer.from(await resFull.arrayBuffer()), payload)

  // Range 206 GET for smooth video scrubbing
  const resRange = await fetch(first.streamUrl, {
    headers: { Range: "bytes=4-11" },
  })
  assert.equal(resRange.status, 206)
  assert.equal(resRange.headers.get("content-range"), `bytes 4-11/${payload.length}`)
  assert.equal(await resRange.text(), "456789ab")

  // Wrong token rejected with 403
  const badUrl = first.streamUrl.replace(/\/r\/[^/]+\//, "/r/wrongtoken/")
  const resBad = await fetch(badUrl)
  assert.equal(resBad.status, 403)

  // Delete removes file and clears list
  assert.equal(lib.delete("Rookie-20261226-053000.mp4"), true)
  assert.deepEqual(await lib.list(), [])
})
