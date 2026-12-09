import assert from "node:assert/strict";
import test from "node:test";
import { computeCornerPinMatrix3d } from "./homography";

function applyCssMatrix3d(matrixStr: string, x: number, y: number): [number, number] {
  const nums = matrixStr
    .replace(/^matrix3d\(/, "")
    .replace(/\)$/, "")
    .split(",")
    .map(Number);
  assert.equal(nums.length, 16);
  // Column-major 4x4: col 0 = nums[0..3], col 1 = nums[4..7], col 3 = nums[12..15]
  const px = nums[0] * x + nums[4] * y + nums[12];
  const py = nums[1] * x + nums[5] * y + nums[13];
  const pw = nums[3] * x + nums[7] * y + nums[15];
  return [px / pw, py / pw];
}

test("computeCornerPinMatrix3d maps all four element corners exactly to arbitrary perspective quad", () => {
  const w = 1280;
  const h = 720;
  const dst: [[number, number], [number, number], [number, number], [number, number]] = [
    [320, 140],
    [1520, 210],
    [1460, 910],
    [240, 860],
  ];
  const mat = computeCornerPinMatrix3d(w, h, dst);
  assert.ok(mat && mat.startsWith("matrix3d("));

  const src: [number, number][] = [[0, 0], [w, 0], [w, h], [0, h]];
  for (let i = 0; i < 4; i++) {
    const [ox, oy] = applyCssMatrix3d(mat, src[i][0], src[i][1]);
    assert.ok(Math.abs(ox - dst[i][0]) < 1e-3, `corner ${i} X mismatch: ${ox} vs ${dst[i][0]}`);
    assert.ok(Math.abs(oy - dst[i][1]) < 1e-3, `corner ${i} Y mismatch: ${oy} vs ${dst[i][1]}`);
  }
});

test("computeCornerPinMatrix3d rejects degenerate zero-area quads cleanly", () => {
  const mat = computeCornerPinMatrix3d(100, 100, [[0, 0], [0, 0], [0, 0], [0, 0]]);
  assert.equal(mat, null);
});
