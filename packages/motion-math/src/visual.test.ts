// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { flattenSvgPath } from './svg-path.ts';
import { typographyAt, type TypographySpec } from './typography.ts';
import {
  bentoLayoutAt, cameraTraverseAt, maskAt, matchCutAt, mirrorTile, motionBlurKernel, type MaskSpec,
} from './visual.ts';

test('mirror_tile transformed tiles cover every output pixel and reflect their seams', () => {
  const canvas = [47, 31] as const;
  let covered = 0;
  for (const rotation_deg of [-127, -33, 0, 31, 90, 178]) {
    const { tile_bounds, tileMatrix, uv_matrix, source_crop_px } = mirrorTile({
      canvas, rotation_deg, translation_px: [-103.25, 72.5], scale: [0.35, 1.37], expansion: 1.2,
    });
    const [minX, minY, maxX, maxY] = tile_bounds;
    const tiles: { row: number; col: number; matrix: ReturnType<typeof tileMatrix> }[] = [];
    for (let row = minY; row <= maxY; row++) {
      for (let col = minX; col <= maxX; col++) tiles.push({ row, col, matrix: tileMatrix(col, row) });
    }
    for (let y = 0.5; y < canvas[1]; y++) {
      for (let x = 0.5; x < canvas[0]; x++) {
        const [ua,vb,uc,vd,ue,vf] = uv_matrix;
        const u = ua*x + uc*y + ue, v = vb*x + vd*y + vf;
        assert.ok(source_crop_px[0] <= u*canvas[0] && u*canvas[0] <= source_crop_px[2]);
        assert.ok(source_crop_px[1] <= v*canvas[1] && v*canvas[1] <= source_crop_px[3]);
        // Invert each emitted tile matrix independently; its source rectangle is opaque.
        const hits = tiles.filter(({matrix: [a,b,c,d,e,f], col, row}) => {
          const det = a*d-b*c;
          const px = ((x-e)*d-(y-f)*c)/det, py = ((y-f)*a-(x-e)*b)/det;
          if (px < 0 || px >= canvas[0] || py < 0 || py >= canvas[1]) return false;
          const fu = u-col, fv = v-row;
          assert.ok(Math.abs(px/canvas[0] - (col%2 ? 1-fu : fu)) < 1e-12);
          assert.ok(Math.abs(py/canvas[1] - (row%2 ? 1-fv : fv)) < 1e-12);
          return true;
        });
        assert.equal(hits.length, 1);
        covered++;
      }
    }
  }
  console.log(`mirror_tile rotations=6 covered pixel centers=${covered}/${6*47*31} uncovered=0`);
});

test('directional and radial kernels expose normalized, shutter-centered offsets in pixels', () => {
  const directional = { kind: 'directional', samples: 3, shutter_angle_deg: 180 } as const;
  const xy = motionBlurKernel({...directional, velocity_px: [8, -4]});
  assert.deepEqual(xy.offsets_px[0], [-2, 1]);
  assert.deepEqual(xy.step_px, [2, -1]);
  assert.deepEqual(xy.offsets_px[2], [2, -1]);
  assert.equal(xy.weights.reduce((a,b) => a+b), 1);
  const polar = motionBlurKernel({...directional, angle_deg: 90, speed_px: 12});
  assert.ok(Math.abs(polar.step_px[0]) < 1e-15);
  assert.equal(polar.step_px[1], 3);
  const radial = {kind: 'radial', samples: 5, center_px: [10, 5], strength: 0.5} as const;
  const r = motionBlurKernel(radial, [26, 13]);
  assert.deepEqual(r.offsets_px, [[-4,-2], [-2,-1], [0,0], [2,1], [4,2]]);
  assert.deepEqual(r.step_px, [2,1]);
  assert.deepEqual(motionBlurKernel({...radial, samples: 1}, [26,13]).offsets_px, [[0,0]]);
  assert.throws(() => motionBlurKernel({...directional, samples: 0, velocity_px: [1,0]}));
  assert.throws(() => motionBlurKernel({...directional, angle_deg: 0, speed_px: 3, velocity_px: [8,0]}));
});

function filledArea(d: string): number {
  if (!d) return 0;
  return flattenSvgPath(d).reduce((total, {points}) => {
    const area = points.reduce((sum, [x,y], i) => {
      const [nx,ny] = points[(i+1)%points.length];
      return sum + x*ny-y*nx;
    }, 0);
    return total + Math.abs(area/2);
  }, 0);
}

test('all five masks produce usable SVG clip paths and preserve local endpoints', () => {
  const canvas = [120, 80] as const;
  const clips: MaskSpec[] = [
    {kind: 'iris_circle', canvas, center: [0.25,0.75]},
    {kind: 'diagonal_wipe', canvas, angle_deg: 41},
    {kind: 'stepped_blinds', canvas, bands: 6, stagger: 0.6},
    {kind: 'inset_pill', canvas, radius_px: 20},
  ];
  for (const clip of clips) {
    assert.equal(maskAt(0, clip), '');
    assert.ok(filledArea(maskAt(0.2, clip)) > 0);
    assert.ok(filledArea(maskAt(0.2, clip)) < filledArea(maskAt(0.8, clip)));
    assert.ok(filledArea(maskAt(1, clip)) >= 120*80-1e-8);
  }
  assert.ok(Math.abs(filledArea(maskAt(0.5, clips[1])) - 120*80/2) < 1e-8);
  assert.ok(Math.abs(filledArea(maskAt(0.5, clips[2])) - 120*80/2) < 1e-8);
  assert.equal(filledArea(maskAt(0.25, {kind: 'stepped_blinds', canvas, bands: 1, stagger: 0.8})), 120*80/4);
  const a = 'M0 0L20 0L20 20L0 20Z', b = 'M10 0q18 10 0 20Q-8 10 10 0Z';
  const svg = {kind: 'svg_path_mask', from_path: a, to_path: b} as const;
  assert.equal(maskAt(0,svg), a);
  assert.equal(maskAt(1,svg), b);
  assert.ok(filledArea(maskAt(0.5,svg)) > 0);
});

test('Match-Cut lands both origins on one pixel, camera matrix sends its world position to the origin', () => {
  const spec = {from_origin: [10,-4],to_origin: [70,20]} as const;
  const {origin, from_offset_px, to_offset_px} = matchCutAt(0.25,spec);
  assert.deepEqual(origin, [25,2]);
  for (const i of [0,1]) {
    assert.equal(spec.from_origin[i]+from_offset_px[i], origin[i]);
    assert.equal(spec.to_origin[i]+to_offset_px[i], origin[i]);
  }
  const matrix = cameraTraverseAt(0.25,{axis: [0,3,4],from_distance: 10,to_distance: -10});
  assert.equal(matrix[13]+3, 0);
  assert.equal(matrix[14]+4, 0);
  assert.throws(() => cameraTraverseAt(0.5,{axis:[0,0,0],from_distance:0,to_distance:1}));
});

const typeSpec: TypographySpec = {
  position_px: [[-0.5, 1],[100,105]], wght: [200,835], letter_spacing_px: [0,2.75],
  line_height: [1.1,1.4], reveal: [0,1], stroke_length_px: 47,
  word_windows: [{start_s: 0, end_s: 1}, {start_s: 1, end_s: 2}],
};

test('1,800 shuffled absolute frames reproduce integer Bento edges and editable typography', () => {
  const spec = {from_rects: [[-17,1,37,199],[20,1,130,199]],
    to_rects: [[-19,7,125,93],[106,7,33,93]]} as const;
  const evaluate = (frame: number) => {
    const p = frame/1799;
    const layout = bentoLayoutAt(p, spec);
    assert.ok(layout.flat().every(Number.isInteger));
    assert.equal(layout[0][0]+layout[0][2],layout[1][0]);
    const type = typographyAt(frame/30,p,typeSpec);
    assert.ok(Number.isInteger(type.left_px) && Number.isInteger(type.top_px));
    assert.match(type.clip_path,/^inset\(/);
    assert.doesNotMatch(JSON.stringify(type),/will[-_]?change|scale\(/i);
    return {layout, type};
  };
  const reference = Array.from({length: 1800}, (_,i) => evaluate(i));
  for (let i=0; i<1800; i++) {
    const frame = (i*853)%1800;
    assert.deepEqual(evaluate(frame), reference[frame]);
  }
  assert.deepEqual(reference[29].type.active_words, [0]);
  assert.deepEqual(reference[30].type.active_words, [1]);
  assert.deepEqual(reference[60].type.active_words, []);
  assert.equal(reference[0].type.stroke_dashoffset,47);
  assert.equal(reference[1799].type.stroke_dashoffset,0);
  assert.throws(() => typographyAt(1,0.5,{...typeSpec,word_windows:[{start_s:1,end_s:1}]}));
  assert.throws(() => bentoLayoutAt(0.5,{from_rects: [[Number.MAX_SAFE_INTEGER,0,1,1]],to_rects: [[0,0,1,1]]}));
  console.log('Bento + typography shuffle: 1800/1800 identical frames, integer edges, no will-change/scale');
});
