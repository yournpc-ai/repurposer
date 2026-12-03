// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"

import { fetchChatSkills, type SkillOption } from "@/lib/skills"
import { SkillPicker } from "./SkillPicker"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => {
      return (
        {
          "skills.builtin.promo-video.name": "Promotional video",
          "skills.builtin.promo-video.description": "Create a promotional video",
          "skills.builtin.kinetic-typography.name": "Kinetic Text",
          "skills.builtin.kinetic-typography.description": "Beat-led kinetic typography",
          "skills.picker.creationModes": "Creation Modes",
          "skills.picker.templates": "Templates",
          "skills.picker.styles.vox_editorial": "Vox",
          "skills.slotPreview.openAction": "Preview template slots",
        }[key] ?? key
      )
    },
  }),
}))

vi.mock("@/lib/skills", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/skills")>()
  return { ...actual, fetchChatSkills: vi.fn() }
})

const builtinOption: SkillOption = {
  reference: { kind: "builtin", skill_id: "promo-video", version: "1.0.0" },
  skill_id: "promo-video",
  name: "promo-video",
  description: "Create a promotional video",
  capabilities: [],
}

const textBuiltinOption: SkillOption = {
  reference: { kind: "builtin", skill_id: "kinetic-typography", version: "1.0.0" },
  skill_id: "kinetic-typography",
  name: "kinetic-typography",
  description: "Beat-led kinetic typography",
  capabilities: ["native_motion_graphics", "beat_led_typography", "text_style_presets"],
}

const templateOption: SkillOption = {
  reference: {
    kind: "external",
    skill_version_id: "11111111-2222-3333-4444-555555555555",
  },
  skill_id: "saas-launch-template",
  name: "SaaS Launch Template",
  description: "Reusable product launch template",
  capabilities: ["composition_template_v1"],
  version_number: 2,
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

async function renderPicker(
  position: { left: number; top: number; bottom: number },
  items: SkillOption[] = [builtinOption],
  opts: {
    onSelect?: (option: SkillOption) => void
    onPreviewSlotPromo?: (option: SkillOption) => void
  } = {},
) {
  vi.mocked(fetchChatSkills).mockResolvedValue({ items })
  const onSelect = opts.onSelect ?? vi.fn()
  render(
    <SkillPicker
      query=""
      position={position}
      onSelect={onSelect}
      onClose={vi.fn()}
      onPreviewSlotPromo={opts.onPreviewSlotPromo}
    />,
  )
  const name = await screen.findByText("Promotional video")
  const button = name.closest("button") as HTMLButtonElement
  return { button, popup: button.closest(".ui-crdc") as HTMLElement, onSelect }
}

it("opens below the caret when space allows and omits the slash from catalog names", async () => {
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 1000 })
  const { button, popup } = await renderPicker({ left: 120, top: 400, bottom: 424 })

  expect(button.textContent?.startsWith("Promotional video")).toBe(true)
  expect(button.textContent?.startsWith("/")).toBe(false)
  expect(popup.style.left).toBe("120px")
  expect(popup.style.top).toBe("428px")
  expect(popup.style.transform).toBe("")
  expect(screen.getByText("Creation Modes")).toBeTruthy()
  expect(screen.queryByText("Templates")).toBeNull()
})

it("opens upward only when the space below cannot fit the picker", async () => {
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 })
  const { popup } = await renderPicker({ left: 120, top: 700, bottom: 724 })

  expect(popup.style.top).toBe("700px")
  expect(popup.style.transform).toBe("translateY(calc(-100% - 4px))")
})

it("renders two sections with versioned templates, flat keyboard navigation, and non-bubbling slot preview trigger", async () => {
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 1000 })
  const onSelect = vi.fn()
  const onPreviewSlotPromo = vi.fn()
  await renderPicker(
    { left: 120, top: 300, bottom: 324 },
    [builtinOption, textBuiltinOption, templateOption],
    { onSelect, onPreviewSlotPromo },
  )

  expect(screen.getByText("Creation Modes")).toBeTruthy()
  expect(screen.getByText("Templates")).toBeTruthy()
  expect(screen.getByText(`${templateOption.name} v2`)).toBeTruthy()
  expect(screen.getByText(templateOption.description)).toBeTruthy()

  // Clicking the Film button triggers slot preview without selecting the skill
  const previewBtn = screen.getByRole("button", { name: "Preview template slots" })
  fireEvent.click(previewBtn)
  expect(onPreviewSlotPromo).toHaveBeenCalledTimes(1)
  expect(onPreviewSlotPromo).toHaveBeenCalledWith(templateOption)
  expect(onSelect).not.toHaveBeenCalled()

  // ArrowDown twice crosses from Creation Modes (index 0 -> 1) into Templates (index 2)
  fireEvent.keyDown(window, { key: "ArrowDown" })
  fireEvent.keyDown(window, { key: "ArrowDown" })
  fireEvent.keyDown(window, { key: "Enter" })
  expect(onSelect).toHaveBeenCalledTimes(1)
  expect(onSelect).toHaveBeenCalledWith(templateOption)
})
