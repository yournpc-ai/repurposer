import { describe, expect, it } from "vitest"
import type { ChatMention } from "@/lib/mentions"
import type { WorkbenchData } from "@/lib/workbench"
import {
  extractComposerNotesForMentions,
  extractDirectorPins,
  resolvePreviousComparableCut,
} from "./directorPins"

describe("directorPins", () => {
  it("extracts spatial region, timeline range, word, and timestamp pins with trailing composer notes", () => {
    const mentions: ChatMention[] = [
      {
        type: "output",
        id: "out-3",
        label: "旗舰片 · 240×120",
        region: {
          coordinateSpace: "source_pixels",
          mediaTimeMs: 4200,
          normalizedRect: { x: 0.2, y: 0.3, width: 0.25, height: 0.2 },
          viewportRect: { x: 80, y: 120, width: 100, height: 80 },
          sourceRect: { x: 200, y: 300, width: 240, height: 120 },
          sourceSize: { width: 1080, height: 1920 },
        },
      },
      {
        type: "output",
        id: "out-3",
        label: "旗舰片 · 0:12–0:15 「越渴越喝」",
        quote: "[time=0:12–0:15] 越渴越喝 {scenes=sc-2 energy=0.35(mid)}",
      },
      {
        type: "asset",
        id: "asset-other",
        label: "参考图.png",
      },
      {
        type: "output",
        id: "out-unrelated",
        label: "另一支片 · 0:08",
      },
    ]

    const composerText = [
      `@旗舰片 · 240×120 (0:04.2, 240×120) 把这个标题放大一点`,
      `@旗舰片 · 0:12–0:15 「越渴越喝」 "[time=0:12–0:15] 越渴越喝 {scenes=sc-2 energy=0.35(mid)}" 这里鼓点情绪顶起来`,
      `@参考图.png`,
    ].join("\n")

    const notes = extractComposerNotesForMentions(composerText, mentions)
    expect(notes[0]).toBe("把这个标题放大一点")
    expect(notes[1]).toBe("这里鼓点情绪顶起来")

    const pins = extractDirectorPins(mentions, composerText, {
      outputId: "out-3",
      versionId: "ver-3",
      compositionId: "comp-1",
      duration: 30,
    })

    expect(pins).toHaveLength(2)
    expect(pins[0]).toMatchObject({
      index: 1,
      composerIndex: 0,
      kind: "region",
      startSeconds: 4.2,
      endSeconds: 4.2,
      note: "把这个标题放大一点",
    })
    expect(pins[0].region).toEqual({ x: 0.2, y: 0.3, width: 0.25, height: 0.2 })

    expect(pins[1]).toMatchObject({
      index: 2,
      composerIndex: 1,
      kind: "range",
      startSeconds: 12,
      endSeconds: 15,
      snippet: "越渴越喝",
      note: "这里鼓点情绪顶起来",
    })
  })

  it("resolves the nearest strictly older rendered MP4 cut for instant A/B compare and returns null when none exists", () => {
    const baseData: WorkbenchData = {
      project: { id: "p1", title: "Demo", language: "zh", status: "ready", updated_at: null },
      compositions: [
        {
          composition_id: "comp-1",
          name: "Demo Film",
          current_version_id: "ver-3",
          versions: [
            { version_id: "ver-3", version: 3, duration_seconds: 20, is_head: true, content_digest: "3".repeat(64), created_at: null },
            { version_id: "ver-2", version: 2, duration_seconds: 20, is_head: false, content_digest: "2".repeat(64), created_at: null },
            { version_id: "ver-1", version: 1, duration_seconds: 20, is_head: false, content_digest: "1".repeat(64), created_at: null },
          ],
        },
      ],
      outputs: [
        { id: "out-3", type: "video", status: "completed", composition_id: "comp-1", composition_version_id: "ver-3", files: { video: "/v3.mp4" }, created_at: null },
        { id: "out-1", type: "video", status: "completed", composition_id: "comp-1", composition_version_id: "ver-1", files: { video: "/v1.mp4" }, created_at: null },
      ],
      assets: [],
      active_jobs: [],
      skills: [],
    }

    const comp = baseData.compositions[0]
    // Skips unexported v2 cleanly and resolves v1!
    const prev = resolvePreviousComparableCut(baseData, comp, comp.versions[0], baseData.outputs[0])
    expect(prev).toEqual({
      output: baseData.outputs[1],
      videoUrl: "/v1.mp4",
      versionId: "ver-1",
      versionNumber: 1,
    })

    // Single-output project has no previous comparable cut (zero fake chrome).
    const single = resolvePreviousComparableCut(
      { ...baseData, outputs: [baseData.outputs[0]] },
      comp,
      comp.versions[0],
      baseData.outputs[0],
    )
    expect(single).toBeNull()
  })
})
