import { describe, expect, it } from "vitest"

import {
  skillOptionForReference,
  type SkillOption,
} from "./skills"

describe("history Skill reference replay", () => {
  it("matches exact versions and keeps an honest fallback after disappearance", () => {
    const old = optionsForReplay("version-old", 1)
    const current = optionsForReplay("version-current", 2)
    expect(skillOptionForReference(old.reference, [old, current])).toEqual(old)
    const missing = skillOptionForReference(old.reference, [])
    expect(missing.reference).toEqual(old.reference)
    expect(missing.capabilities).toEqual([])
  })
})

function optionsForReplay(versionId: string, version: number): SkillOption {
  return {
    reference: { kind: "external", skill_version_id: versionId },
    skill_id: "shotcraft",
    name: "Shotcraft",
    description: "",
    capabilities: [],
    version_number: version,
  }
}
