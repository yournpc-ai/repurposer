import type { VideoColorGrade } from "@rookie/video-spec";
import { canvasOf } from "./media";

export type SurfaceTextureKind = NonNullable<VideoColorGrade["surface_texture"]>;

const TILE = 256;

function mulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashFrame(frame: number, salt: number): number {
  let h = (Math.imul(frame + 1, 0x9e3779b1) ^ Math.imul(salt, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth periodic 2D value noise wrapping cleanly modulo `period` so tiles have zero seams. */
function buildPeriodicGrid(period: number, seed: number): Float32Array {
  const rand = mulberry32(seed);
  const grid = new Float32Array(period * period);
  for (let i = 0; i < grid.length; i++) grid[i] = rand();
  return grid;
}

function samplePeriodic(grid: Float32Array, period: number, x: number, y: number): number {
  const gx = ((x / TILE) * period) % period;
  const gy = ((y / TILE) * period) % period;
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const x1 = (x0 + 1) % period;
  const y1 = (y0 + 1) % period;
  const tx = gx - x0;
  const ty = gy - y0;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);
  const v00 = grid[y0 * period + x0];
  const v10 = grid[y0 * period + x1];
  const v01 = grid[y1 * period + x0];
  const v11 = grid[y1 * period + x1];
  return (v00 * (1 - sx) + v10 * sx) * (1 - sy) + (v01 * (1 - sx) + v11 * sx) * sy;
}

function buildGrainTile(): HTMLCanvasElement {
  const tile = canvasOf(TILE, TILE);
  const ctx = tile.getContext("2d")!;
  const img = ctx.createImageData(TILE, TILE);
  const data = img.data;
  const rand = mulberry32(0x524f4f4b); // "ROOK"
  // Base high-frequency Gaussian-like silver halide noise + gentle 2x2 clumping
  const raw = new Float32Array(TILE * TILE);
  for (let i = 0; i < raw.length; i++) {
    // Sum of 3 uniforms -> clean zero-mean bell distribution in [-1, 1]
    raw[i] = (rand() + rand() + rand() - 1.5) * 0.92;
  }
  for (let y = 0; y < TILE; y++) {
    const yPrev = ((y - 1 + TILE) % TILE) * TILE;
    const yCur = y * TILE;
    for (let x = 0; x < TILE; x++) {
      const xPrev = (x - 1 + TILE) % TILE;
      const clump =
        raw[yCur + x] * 0.64 +
        raw[yCur + xPrev] * 0.14 +
        raw[yPrev + x] * 0.14 +
        raw[yPrev + xPrev] * 0.08;
      // Neutral 128 center for soft-light blend (zero exposure shift on blacks/whites)
      const v = Math.max(0, Math.min(255, Math.round(128 + clump * 96)));
      const idx = (yCur + x) * 4;
      data[idx] = v;
      data[idx + 1] = v;
      data[idx + 2] = v;
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return tile;
}

let cachedGrainTile: HTMLCanvasElement | undefined;
const cachedSurfaceTiles = new Map<Exclude<SurfaceTextureKind, "none">, HTMLCanvasElement>();

function buildSurfaceTile(kind: Exclude<SurfaceTextureKind, "none">): HTMLCanvasElement {
  const cached = cachedSurfaceTiles.get(kind);
  if (cached) return cached;
  const tile = canvasOf(TILE, TILE);
  const ctx = tile.getContext("2d")!;
  const img = ctx.createImageData(TILE, TILE);
  const data = img.data;

  if (kind === "film_matte") {
    // Neutral 128-centered fine matte tactile emulsion for soft-light blend
    const low = buildPeriodicGrid(16, 401);
    const high = buildPeriodicGrid(64, 409);
    const rand = mulberry32(419);
    for (let y = 0; y < TILE; y++) {
      for (let x = 0; x < TILE; x++) {
        const n = samplePeriodic(low, 16, x, y) * 0.35 + samplePeriodic(high, 64, x, y) * 0.45 + rand() * 0.2;
        const v = Math.max(0, Math.min(255, Math.round(128 + (n - 0.5) * 72)));
        const idx = (y * TILE + x) * 4;
        data[idx] = v;
        data[idx + 1] = v;
        data[idx + 2] = v;
        data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    cachedSurfaceTiles.set(kind, tile);
    return tile;
  }

  // Paper substrates designed strictly for `mix-blend-mode: multiply`:
  // Bright near-white paper base (~242..255) so white stays clean and organic fibers press softly into ink & footage.
  const seedBase = kind === "warm_paper" ? 101 : kind === "rice_paper" ? 202 : 303;
  const coarse = buildPeriodicGrid(8, seedBase);
  const mid = buildPeriodicGrid(24, seedBase + 11);
  const fine = buildPeriodicGrid(64, seedBase + 23);
  const rand = mulberry32(seedBase + 37);

  const [baseR, baseG, baseB] =
    kind === "warm_paper"
      ? [248, 242, 230]
      : kind === "rice_paper"
        ? [250, 247, 240]
        : [238, 234, 226]; // newsprint

  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      const c = samplePeriodic(coarse, 8, x, y);
      const m = samplePeriodic(mid, 24, x, y);
      const f = samplePeriodic(fine, 64, x, y);
      let tooth = (c - 0.5) * 16 + (m - 0.5) * 18 + (f - 0.5) * 16 + (rand() - 0.5) * 10;
      if (kind === "newsprint") {
        // Subtle fine print-tooth & horizontal paper wire mark
        const wire = Math.sin((y / TILE) * Math.PI * 64) * 4;
        const halftone = Math.sin((x / TILE) * Math.PI * 64) * Math.sin((y / TILE) * Math.PI * 64) * 5;
        tooth += wire + halftone;
      } else if (kind === "warm_paper") {
        // Subtle woven cotton cross-tooth
        tooth += (Math.sin((x / TILE) * Math.PI * 32) + Math.sin((y / TILE) * Math.PI * 32)) * 2.5;
      }
      const idx = (y * TILE + x) * 4;
      data[idx] = Math.max(185, Math.min(255, Math.round(baseR + tooth)));
      data[idx + 1] = Math.max(180, Math.min(255, Math.round(baseG + tooth * 1.03)));
      data[idx + 2] = Math.max(170, Math.min(255, Math.round(baseB + tooth * 1.08)));
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  // Add subtle toroidal fiber strands & organic pulp flecks wrapping modulo TILE
  const fiberCount = kind === "rice_paper" ? 85 : kind === "warm_paper" ? 42 : 28;
  ctx.lineCap = "round";
  for (let i = 0; i < fiberCount; i++) {
    const x0 = rand() * TILE;
    const y0 = rand() * TILE;
    const angle = kind === "rice_paper"
      ? (rand() - 0.5) * 1.1 + (i % 3 === 0 ? Math.PI / 2 : 0)
      : rand() * Math.PI * 2;
    const len = kind === "rice_paper" ? 14 + rand() * 34 : 5 + rand() * 14;
    const bend = (rand() - 0.5) * (kind === "rice_paper" ? 10 : 4);
    const x1 = x0 + Math.cos(angle) * len;
    const y1 = y0 + Math.sin(angle) * len;
    const cx = (x0 + x1) / 2 - Math.sin(angle) * bend;
    const cy = (y0 + y1) / 2 + Math.cos(angle) * bend;
    const dark = rand() > 0.35;
    ctx.strokeStyle =
      kind === "rice_paper"
        ? dark
          ? `rgba(176,164,142,${(0.08 + rand() * 0.12).toFixed(3)})`
          : `rgba(255,254,250,${(0.16 + rand() * 0.14).toFixed(3)})`
        : kind === "warm_paper"
          ? `rgba(165,146,118,${(0.06 + rand() * 0.09).toFixed(3)})`
          : `rgba(128,122,112,${(0.08 + rand() * 0.09).toFixed(3)})`;
    ctx.lineWidth = kind === "rice_paper" ? 0.6 + rand() * 0.8 : 0.5 + rand() * 0.6;
    for (const dx of [-TILE, 0, TILE]) {
      for (const dy of [-TILE, 0, TILE]) {
        ctx.beginPath();
        ctx.moveTo(x0 + dx, y0 + dy);
        ctx.quadraticCurveTo(cx + dx, cy + dy, x1 + dx, y1 + dy);
        ctx.stroke();
      }
    }
  }
  const fleckCount = kind === "newsprint" ? 45 : kind === "warm_paper" ? 26 : 18;
  for (let i = 0; i < fleckCount; i++) {
    const fx = rand() * TILE;
    const fy = rand() * TILE;
    const r = 0.5 + rand() * 1.1;
    ctx.fillStyle = `rgba(135,118,96,${(0.07 + rand() * 0.1).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(fx, fy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  cachedSurfaceTiles.set(kind, tile);
  return tile;
}

export function createGrainOverlay(parent: HTMLElement, width: number, height: number) {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const canvas = canvasOf(w, h);
  Object.assign(canvas.style, {
    position: "absolute",
    inset: "0",
    width: "100%",
    height: "100%",
    zIndex: "2147483646",
    pointerEvents: "none",
    mixBlendMode: "soft-light",
  });
  canvas.dataset.rookiePostOverlay = "grain";
  parent.append(canvas);
  const ctx = canvas.getContext("2d")!;
  cachedGrainTile ??= buildGrainTile();
  const pattern = ctx.createPattern(cachedGrainTile, "repeat");
  let lastFrame = -1;

  return {
    draw(frame: number, opacity: number) {
      const clamped = Math.max(0, Math.min(1, opacity));
      canvas.style.opacity = clamped.toFixed(4);
      if (clamped <= 0.001 || !pattern) return;
      if (frame === lastFrame) return;
      lastFrame = frame;
      const ox = Math.floor(hashFrame(frame, 17) * TILE);
      const oy = Math.floor(hashFrame(frame, 53) * TILE);
      const flipX = hashFrame(frame, 89) > 0.5 ? -1 : 1;
      const flipY = hashFrame(frame, 131) > 0.5 ? -1 : 1;
      ctx.save();
      ctx.setTransform(flipX, 0, 0, flipY, flipX < 0 ? w - ox : -ox, flipY < 0 ? h - oy : -oy);
      ctx.fillStyle = pattern;
      ctx.fillRect(-TILE, -TILE, w + TILE * 2, h + TILE * 2);
      ctx.restore();
    },
    dispose() {
      canvas.remove();
    },
  };
}

export function createSurfaceOverlay(
  parent: HTMLElement,
  kind: Exclude<SurfaceTextureKind, "none">,
  width: number,
  height: number,
) {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const canvas = canvasOf(w, h);
  const blendMode = kind === "film_matte" ? "soft-light" : "multiply";
  Object.assign(canvas.style, {
    position: "absolute",
    inset: "0",
    width: "100%",
    height: "100%",
    zIndex: "2147483645",
    pointerEvents: "none",
    mixBlendMode: blendMode,
  });
  canvas.dataset.rookiePostOverlay = "surface:" + kind;
  parent.append(canvas);
  const ctx = canvas.getContext("2d")!;
  const tile = buildSurfaceTile(kind);
  const pattern = ctx.createPattern(tile, "repeat");
  if (pattern) {
    // Paint static physical paper/emulsion substrate ONCE at mount (0ms/frame runtime cost)
    ctx.fillStyle = pattern;
    ctx.fillRect(0, 0, w, h);
  }
  return {
    draw(opacity: number) {
      canvas.style.opacity = Math.max(0, Math.min(1, opacity)).toFixed(4);
    },
    dispose() {
      canvas.remove();
    },
  };
}
