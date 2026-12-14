// @vitest-environment jsdom
import { expect, it } from "vitest"
import { additionsForComposer } from "./stagedFiles"

it("counts existing uploads, distinct new chips and a reserved reference together", () => {
  const files = Array.from({ length: 11 }, (_, i) => new File(["data"], i + ".mp4"))
  expect(additionsForComposer(files.slice(0, 9), [], 1)).toHaveLength(9)
  expect(additionsForComposer(files.slice(0, 10), [], 1)).toBeNull()
  expect(additionsForComposer(files.slice(7), files.slice(0, 8))).toBeNull()
  expect(additionsForComposer(files.slice(7, 10), files.slice(0, 8))).toEqual(files.slice(8, 10))
  expect(additionsForComposer([...files.slice(0, 10), files[0]], [])).toHaveLength(10)
})
