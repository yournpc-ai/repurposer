import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

import { extractJsonObject } from "./ai"
import {
  classifyAspectRatio,
  CloudOutputStager,
  recommendPlatformsForAspect,
} from "./cloudStaging"

test("classifyAspectRatio and recommendPlatformsForAspect map portrait and landscape cuts accurately", () => {
  assert.equal(classifyAspectRatio(1080, 1920), "9:16")
  assert.equal(classifyAspectRatio(1080, 1440), "3:4")
  assert.equal(classifyAspectRatio(1080, 1080), "1:1")
  assert.equal(classifyAspectRatio(1920, 1080), "16:9")

  const portraitPlats = recommendPlatformsForAspect("9:16")
  assert.ok(portraitPlats.includes("xiaohongshu"))
  assert.ok(portraitPlats.includes("douyin"))
  assert.ok(portraitPlats.includes("tiktok"))

  const landscapePlats = recommendPlatformsForAspect("16:9")
  assert.ok(landscapePlats.includes("youtube"))
  assert.ok(landscapePlats.includes("bilibili"))
})

test("extractJsonObject parses fenced and unfenced LLM JSON outputs", () => {
  const fenced = "Here is the copy:\n```json\n{\"copies\":[{\"platform\":\"x\",\"title\":\"Hi\",\"body\":\"Hello\"}]}\n```"
  const parsed = extractJsonObject<{ copies: Array<{ platform: string }> }>(fenced)
  assert.equal(parsed?.copies[0]?.platform, "x")

  const noisy = "Sure! {\"summaryText\":\"Great week\",\"suggestions\":[]} Hope that helps."
  const parsed2 = extractJsonObject<{ summaryText: string }>(noisy)
  assert.equal(parsed2?.summaryText, "Great week")
})

test("CloudOutputStager caches MP4 and Poster PNG locally and extracts real transcript", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rookie-stager-"))
  let videoDownloads = 0
  let posterDownloads = 0

  const stager = new CloudOutputStager({
    apiOrigin: "http://127.0.0.1:8000",
    cacheRoot: dir,
    fetchImpl: (async (url: string | URL | Request) => {
      const u = String(url)
      if (u.includes("/api/v1/projects/proj-1/workbench")) {
        return Response.json({
          project: { id: "proj-1", title: "Template Cut Promo" },
          compositions: [
            {
              composition_id: "comp-1",
              name: "9:16 Split Cut",
              versions: [{ version_id: "ver-2", version: 2, width: 1080, height: 1920, duration_seconds: 28 }],
            },
          ],
          outputs: [
            {
              id: "out-100",
              status: "ready",
              composition_id: "comp-1",
              composition_version_id: "ver-2",
              files: {
                video: "https://cdn.example/out-100.mp4",
                poster: "https://cdn.example/out-100.png",
              },
              created_at: "2026-12-26T12:00:00Z",
            },
          ],
          documents: [{ summary: "Fast 3-act before/after template showcase" }],
        })
      }
      if (u.includes("/storyboard")) {
        return Response.json({
          subtitle_cues: [
            { text: "Stop editing **frame by frame**." },
            { text: "Use templates to ship in 30 seconds." },
          ],
          scenes: [{ label: "Hook", intent: "Before vs After split" }],
        })
      }
      if (u.includes("/outputs/out-100/playback")) {
        return Response.json({ url: "https://cdn.example/signed-out-100.mp4" })
      }
      if (u.includes("/outputs/out-100/poster/download")) {
        return Response.json({ url: "https://cdn.example/signed-out-100.png" })
      }
      if (u === "https://cdn.example/signed-out-100.mp4") {
        videoDownloads += 1
        return new Response(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]))
      }
      if (u === "https://cdn.example/signed-out-100.png") {
        posterDownloads += 1
        return new Response(new Uint8Array([137, 80, 78, 71]))
      }
      return new Response("not found", { status: 404 })
    }) as typeof fetch,
  })

  try {
    stager.syncAuth("jwt-123")
    const outputs = await stager.listProjectOutputs("proj-1")
    assert.equal(outputs.length, 1)
    assert.equal(outputs[0]?.aspectRatio, "9:16")
    assert.equal(outputs[0]?.hasPoster, true)

    const staged = await stager.stageCloudOutput({ projectId: "proj-1", outputId: "out-100" })
    assert.equal(staged.outputId, "out-100")
    assert.equal(staged.aspectRatio, "9:16")
    assert.ok(staged.transcript.includes("Stop editing frame by frame."))
    assert.ok(staged.summary.includes("Before vs After split"))
    assert.ok(staged.localVideoPath?.endsWith("video.mp4"))
    assert.ok(staged.coverPath?.endsWith("poster.png"))
    assert.equal(videoDownloads, 1)
    assert.equal(posterDownloads, 1)

    // Second call hits disk cache without re-downloading media bytes
    const cached = await stager.stageCloudOutput({ projectId: "proj-1", outputId: "out-100" })
    assert.equal(cached.localVideoPath, staged.localVideoPath)
    assert.equal(videoDownloads, 1)
    assert.equal(posterDownloads, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
