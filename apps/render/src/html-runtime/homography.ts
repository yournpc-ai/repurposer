/** Exact 2D projective homography mapping a W×H rectangle to 4 canvas-pixel corners as CSS matrix3d. */

export type CornerVec2 = readonly [number, number];

export function computeCornerPinMatrix3d(
  w: number,
  h: number,
  dst: readonly [CornerVec2, CornerVec2, CornerVec2, CornerVec2],
): string | null {
  if (!(w > 0) || !(h > 0)) return null;
  const src: [CornerVec2, CornerVec2, CornerVec2, CornerVec2] = [[0, 0], [w, 0], [w, h], [0, h]];
  const m: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const [sx, sy] = src[i];
    const [dx, dy] = dst[i];
    m.push([sx, sy, 1, 0, 0, 0, -dx * sx, -dx * sy, dx]);
    m.push([0, 0, 0, sx, sy, 1, -dy * sx, -dy * sy, dy]);
  }
  for (let col = 0; col < 8; col++) {
    let pivot = col;
    let best = Math.abs(m[col][col]);
    for (let r = col + 1; r < 8; r++) {
      const v = Math.abs(m[r][col]);
      if (v > best) { best = v; pivot = r; }
    }
    if (best < 1e-10) return null;
    if (pivot !== col) { const tmp = m[col]; m[col] = m[pivot]; m[pivot] = tmp; }
    const div = m[col][col];
    for (let c = col; c <= 8; c++) m[col][c] /= div;
    for (let r = 0; r < 8; r++) {
      if (r === col) continue;
      const f = m[r][col];
      if (f === 0) continue;
      for (let c = col; c <= 8; c++) m[r][c] -= f * m[col][c];
    }
  }
  const [h0, h1, h2, h3, h4, h5, h6, h7] = m.map((row) => row[8]);
  if (![h0, h1, h2, h3, h4, h5, h6, h7].every(Number.isFinite)) return null;
  const f = (n: number) => (Math.abs(n) < 1e-14 ? "0" : String(Number(n.toPrecision(12))));
  return `matrix3d(${f(h0)},${f(h3)},0,${f(h6)},${f(h1)},${f(h4)},0,${f(h7)},0,0,1,0,${f(h2)},${f(h5)},0,1)`;
}
