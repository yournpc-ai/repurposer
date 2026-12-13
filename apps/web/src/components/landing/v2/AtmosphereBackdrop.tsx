import { useEffect, useState } from "react"

export type AtmosphereVariant =
  | "prism"
  | "orb"
  | "hex"
  | "diamond"
  | "arch"
  | "chevron"
  | "triangle"
  | "aperture"
  | "crescent"

// The workbench panes sit over defocused reflections. Each backdrop uses the
// underlying geometry as a shadow, with a different axis for the reflected light.
const REFLECTIONS: Partial<Record<AtmosphereVariant, { light: string; dark: string; angle: number }>> = {
  aperture: { light: "#c3c8c1", dark: "#313936", angle: -.32 },
  hex: { light: "#bfc7bf", dark: "#353c39", angle: .34 },
  orb: { light: "#b0c7d4", dark: "#263947", angle: -.46 },
  prism: { light: "#c1c6bc", dark: "#293736", angle: .68 },
  diamond: { light: "#b8c6d4", dark: "#2d3641", angle: .14 },
  arch: { light: "#d2c6b9", dark: "#403933", angle: -.71 },
} as const

const DATA_URL_CACHE = new Map<string, string>()

function readDocumentDark(): boolean {
  if (typeof document === "undefined") return true
  const el = document.documentElement
  return el.classList.contains("dark") || el.getAttribute("data-theme") === "dark"
}

/** Deterministic Mulberry32 PRNG for balanced 35mm cinema grain */
function createRng(seed: number) {
  let s = seed | 0
  return () => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const VARIANT_SEEDS: Record<AtmosphereVariant, number> = {
  prism: 101,
  orb: 211,
  hex: 307,
  diamond: 409,
  arch: 521,
  chevron: 613,
  triangle: 719,
  aperture: 823,
  crescent: 929,
}

const FALLBACK_BG: Record<AtmosphereVariant, { dark: string; light: string }> = {
  prism: {
    dark: "radial-gradient(85% 85% at 80% 20%, #3a4a44 0%, #090b0b 72%)",
    light: "linear-gradient(145deg, #d7ded9 0%, #e1e3dc 100%)",
  },
  orb: {
    dark: "radial-gradient(85% 85% at 22% 18%, #344a57 0%, #090b0d 72%)",
    light: "linear-gradient(145deg, #d3dfe5 0%, #dde4e6 100%)",
  },
  hex: {
    dark: "radial-gradient(85% 85% at 76% 24%, #454748 0%, #090a0c 72%)",
    light: "linear-gradient(145deg, #dcdfe1 0%, #e5e2dc 100%)",
  },
  diamond: {
    dark: "radial-gradient(85% 85% at 84% 34%, #354756 0%, #090b0d 72%)",
    light: "linear-gradient(145deg, #d3dee6 0%, #dbe3e5 100%)",
  },
  arch: {
    dark: "radial-gradient(85% 85% at 20% 80%, #574538 0%, #0b0a09 72%)",
    light: "linear-gradient(145deg, #e5ddd4 0%, #dcdad5 100%)",
  },
  chevron: {
    dark: "radial-gradient(85% 85% at 80% 25%, #374a57 0%, #090b0d 72%)",
    light: "linear-gradient(145deg, #d4dfe6 0%, #dbe4e2 100%)",
  },
  triangle: {
    dark: "radial-gradient(85% 85% at 72% 76%, #394d4c 0%, #090b0c 72%)",
    light: "linear-gradient(145deg, #d5e2e0 0%, #e2e1d8 100%)",
  },
  aperture: {
    dark: "radial-gradient(85% 85% at 22% 24%, #57483b 0%, #0b0a0a 72%)",
    light: "linear-gradient(145deg, #e5ddd3 0%, #d7dfe4 100%)",
  },
  crescent: {
    dark: "radial-gradient(85% 85% at 78% 22%, #3a4c45 0%, #090b0b 72%)",
    light: "linear-gradient(145deg, #d5e0db 0%, #dce2de 100%)",
  },
}

function drawBlurred(
  ctx: CanvasRenderingContext2D,
  blurPx: number,
  draw: () => void,
) {
  ctx.save()
  if ("filter" in ctx) {
    ctx.filter = `blur(${blurPx}px)`
  }
  draw()
  ctx.restore()
}

function drawRoundedPolygon(
  ctx: CanvasRenderingContext2D,
  points: ReadonlyArray<readonly [number, number]>,
  radius: number,
) {
  const n = points.length
  if (n < 3) return
  ctx.beginPath()
  for (let i = 0; i < n; i++) {
    const prev = points[(i - 1 + n) % n]
    const curr = points[i]
    const next = points[(i + 1) % n]

    const dx1 = prev[0] - curr[0]
    const dy1 = prev[1] - curr[1]
    const len1 = Math.hypot(dx1, dy1) || 1
    const dx2 = next[0] - curr[0]
    const dy2 = next[1] - curr[1]
    const len2 = Math.hypot(dx2, dy2) || 1

    const r = Math.min(radius, len1 * 0.35, len2 * 0.35)
    const p1x = curr[0] + (dx1 / len1) * r
    const p1y = curr[1] + (dy1 / len1) * r
    const p2x = curr[0] + (dx2 / len2) * r
    const p2y = curr[1] + (dy2 / len2) * r

    if (i === 0) {
      ctx.moveTo(p1x, p1y)
    } else {
      ctx.lineTo(p1x, p1y)
    }
    ctx.quadraticCurveTo(curr[0], curr[1], p2x, p2y)
  }
  ctx.closePath()
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  drawRoundedPolygon(
    ctx,
    [
      [x, y],
      [x + w, y],
      [x + w, y + h],
      [x, y + h],
    ],
    r,
  )
}

function makeLinearGrad(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  dir: [number, number, number, number],
  stops: ReadonlyArray<readonly [number, string]>,
) {
  const g = ctx.createLinearGradient(dir[0] * w, dir[1] * h, dir[2] * w, dir[3] * h)
  for (const [offset, color] of stops) {
    g.addColorStop(offset, color)
  }
  return g
}

/**
 * Helper: paint a muted, earthy, grayed-out mineral multi-stop gradient behind a pure black geometric silhouette
 * (Devin-style low-chroma Wabi-Sabi / Leica film tones so backgrounds feel rich & calm without stealing focus).
 */
function paintBlackShapeEclipse(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  opts: {
    bgStops: ReadonlyArray<readonly [number, string]>
    bgDir?: [number, number, number, number]
    coreColor: string
    glows: Array<{ x: number; y: number; r: number; color: string; alpha: number }>
    traceShape: () => void
    rimGradDir: [number, number, number, number]
    rimStops: ReadonlyArray<readonly [number, string]>
    rimHotStops: ReadonlyArray<readonly [number, string]>
    rimOffset: [number, number]
  },
) {
  ctx.fillStyle = makeLinearGrad(ctx, w, h, opts.bgDir ?? [0, 0, 1, 1], opts.bgStops)
  ctx.fillRect(0, 0, w, h)

  // 1. Tight, muted mineral atmospheric blooms hugging the outer silhouette
  for (const g of opts.glows) {
    const rad = ctx.createRadialGradient(g.x * w, g.y * h, 0, g.x * w, g.y * h, g.r * w * 0.68)
    rad.addColorStop(0, g.color)
    rad.addColorStop(0.36, `${g.color}88`)
    rad.addColorStop(0.74, `${g.color}1e`)
    rad.addColorStop(1, `${g.color}00`)
    ctx.save()
    ctx.globalAlpha = g.alpha
    ctx.fillStyle = rad
    ctx.fillRect(0, 0, w, h)
    ctx.restore()
  }

  // 2. Tight muted multi-stop rim aura hugging the black geometric shape
  const wideRim = makeLinearGrad(ctx, w, h, opts.rimGradDir, opts.rimStops)
  drawBlurred(ctx, 15, () => {
    ctx.save()
    ctx.translate(opts.rimOffset[0] * 0.78, opts.rimOffset[1] * 0.78)
    opts.traceShape()
    ctx.strokeStyle = wideRim
    ctx.lineWidth = 24
    ctx.stroke()
    ctx.restore()
  })

  // 3. Soft desaturated warm/frost inner edge corona
  const hotRim = makeLinearGrad(ctx, w, h, opts.rimGradDir, opts.rimHotStops)
  drawBlurred(ctx, 6, () => {
    ctx.save()
    ctx.translate(opts.rimOffset[0] * 0.45, opts.rimOffset[1] * 0.45)
    opts.traceShape()
    ctx.strokeStyle = hotRim
    ctx.lineWidth = 10
    ctx.stroke()
    ctx.restore()
  })

  // 4. Pure velvety charcoal-black geometric eclipse core
  drawBlurred(ctx, 3, () => {
    opts.traceShape()
    ctx.fillStyle = opts.coreColor
    ctx.fill()
  })
}

/** 1. PRISM (Bento 1) — Black Triangle: Dusty Moss-Sage -> Weathered Stone -> Pale Linen */
function paintPrismTriangle(ctx: CanvasRenderingContext2D, w: number, h: number, isDark: boolean) {
  const trace = () =>
    drawRoundedPolygon(
      ctx,
      [
        [w * 0.08, h * 0.08],
        [w * 0.84, h * 0.50],
        [w * 0.14, h * 0.96],
      ],
      24,
    )

  paintBlackShapeEclipse(ctx, w, h, {
    bgStops: isDark
      ? [
          [0, "#101514"],
          [0.52, "#0a0c0c"],
          [1, "#141511"],
        ]
      : [
          [0, "#ced7d4"],
          [0.52, "#d8ddd6"],
          [1, "#e2e0d6"],
        ],
    coreColor: isDark ? "#070909" : "#151a18",
    rimOffset: [16, -6],
    rimGradDir: [0.1, 0, 0.9, 1],
    rimStops: isDark
      ? [
          [0, "rgba(104, 134, 140, 0.82)"],
          [0.45, "rgba(116, 146, 130, 0.84)"],
          [0.82, "rgba(154, 158, 124, 0.76)"],
          [1, "rgba(196, 188, 166, 0.80)"],
        ]
      : [
          [0, "rgba(104, 128, 134, 0.62)"],
          [0.5, "rgba(114, 136, 122, 0.62)"],
          [1, "rgba(156, 152, 124, 0.58)"],
        ],
    rimHotStops: isDark
      ? [
          [0, "rgba(198, 214, 214, 0.78)"],
          [0.5, "rgba(216, 224, 214, 0.84)"],
          [1, "rgba(232, 226, 208, 0.80)"],
        ]
      : [
          [0, "rgba(240, 244, 242, 0.86)"],
          [1, "rgba(248, 246, 238, 0.86)"],
        ],
    glows: [
      { x: 0.86, y: 0.44, r: 0.62, color: isDark ? "#6b8779" : "#9cb2a6", alpha: isDark ? 0.64 : 0.46 },
      { x: 0.44, y: 0.12, r: 0.52, color: isDark ? "#66828e" : "#9ab0ba", alpha: isDark ? 0.52 : 0.38 },
      { x: 0.72, y: 0.92, r: 0.48, color: isDark ? "#949272" : "#bebaa0", alpha: isDark ? 0.44 : 0.34 },
      { x: 0.08, y: 0.88, r: 0.42, color: isDark ? "#5d746d" : "#96a8a2", alpha: isDark ? 0.48 : 0.34 },
    ],
    traceShape: trace,
  })
}

/** 2. ORB (Bento 2) — Black Celestial Sphere: Overcast Nordic Slate -> Dusty Sea-Fog -> Warm Ash */
function paintOrb(ctx: CanvasRenderingContext2D, w: number, h: number, isDark: boolean) {
  const trace = () => {
    ctx.beginPath()
    ctx.arc(w * 0.56, h * 0.62, w * 0.40, 0, Math.PI * 2)
    ctx.closePath()
  }

  paintBlackShapeEclipse(ctx, w, h, {
    bgStops: isDark
      ? [
          [0, "#0f151b"],
          [0.5, "#0a0d10"],
          [1, "#101616"],
        ]
      : [
          [0, "#cdd9e1"],
          [0.55, "#d8e2e4"],
          [1, "#e1e4e0"],
        ],
    coreColor: isDark ? "#07090b" : "#141a1e",
    rimOffset: [-14, -14],
    rimGradDir: [0, 0.8, 1, 0.1],
    rimStops: isDark
      ? [
          [0, "rgba(92, 118, 146, 0.84)"],
          [0.44, "rgba(114, 150, 166, 0.86)"],
          [0.80, "rgba(126, 158, 154, 0.82)"],
          [1, "rgba(196, 206, 204, 0.80)"],
        ]
      : [
          [0, "rgba(96, 118, 142, 0.62)"],
          [0.5, "rgba(108, 140, 154, 0.64)"],
          [1, "rgba(124, 148, 144, 0.60)"],
        ],
    rimHotStops: isDark
      ? [
          [0, "rgba(192, 208, 222, 0.80)"],
          [0.5, "rgba(216, 228, 232, 0.86)"],
          [1, "rgba(222, 230, 226, 0.82)"],
        ]
      : [
          [0, "rgba(242, 246, 250, 0.88)"],
          [1, "rgba(244, 248, 246, 0.88)"],
        ],
    glows: [
      { x: 0.18, y: 0.22, r: 0.62, color: isDark ? "#5d7a94" : "#96adc2", alpha: isDark ? 0.62 : 0.44 },
      { x: 0.56, y: 0.10, r: 0.54, color: isDark ? "#7698a8" : "#a6c0cc", alpha: isDark ? 0.56 : 0.40 },
      { x: 0.90, y: 0.22, r: 0.52, color: isDark ? "#779690" : "#a4bcb6", alpha: isDark ? 0.50 : 0.36 },
      { x: 0.10, y: 0.80, r: 0.44, color: isDark ? "#546e7d" : "#94aab6", alpha: isDark ? 0.48 : 0.34 },
    ],
    traceShape: trace,
  })
}

/** 3. HEX (Bento 3) — Black Camera Aperture Hexagon: Leica Silver-Ash -> Warm Clay-Stone -> Muted Sand */
function paintHex(ctx: CanvasRenderingContext2D, w: number, h: number, isDark: boolean) {
  const cx = w * 0.44
  const cy = h * 0.48
  const r = w * 0.38
  const pts: Array<[number, number]> = []
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 3) * i - 0.22
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r])
  }
  const trace = () => drawRoundedPolygon(ctx, pts, 22)

  paintBlackShapeEclipse(ctx, w, h, {
    bgStops: isDark
      ? [
          [0, "#121518"],
          [0.52, "#0b0c0d"],
          [1, "#171410"],
        ]
      : [
          [0, "#d6dce0"],
          [0.52, "#e3e1dc"],
          [1, "#e6ddd2"],
        ],
    coreColor: isDark ? "#070809" : "#17181a",
    rimOffset: [14, -10],
    rimGradDir: [0, 0, 1, 1],
    rimStops: isDark
      ? [
          [0, "rgba(120, 138, 150, 0.78)"],
          [0.48, "rgba(176, 178, 176, 0.80)"],
          [0.82, "rgba(176, 148, 118, 0.78)"],
          [1, "rgba(154, 122, 92, 0.76)"],
        ]
      : [
          [0, "rgba(116, 130, 140, 0.58)"],
          [0.5, "rgba(162, 162, 158, 0.58)"],
          [1, "rgba(166, 138, 108, 0.62)"],
        ],
    rimHotStops: isDark
      ? [
          [0, "rgba(208, 218, 224, 0.82)"],
          [0.5, "rgba(232, 232, 228, 0.86)"],
          [1, "rgba(232, 218, 200, 0.82)"],
        ]
      : [
          [0, "rgba(244, 247, 249, 0.88)"],
          [1, "rgba(250, 244, 236, 0.88)"],
        ],
    glows: [
      { x: 0.78, y: 0.16, r: 0.58, color: isDark ? "#7d92a0" : "#a8b8c2", alpha: isDark ? 0.52 : 0.40 },
      { x: 0.86, y: 0.76, r: 0.56, color: isDark ? "#a88868" : "#c8ae92", alpha: isDark ? 0.52 : 0.40 },
      { x: 0.16, y: 0.18, r: 0.44, color: isDark ? "#6c767c" : "#a4acb0", alpha: isDark ? 0.44 : 0.34 },
    ],
    traceShape: trace,
  })
}

/** 4. DIAMOND (Bento 4) — Black Rotated Diamond: Weathered Fjord Blue -> Misty Slate -> Sage Fog */
function paintDiamond(ctx: CanvasRenderingContext2D, w: number, h: number, isDark: boolean) {
  const trace = () => {
    ctx.save()
    ctx.translate(w * 0.36, h * 0.52)
    ctx.rotate(Math.PI / 4)
    drawRoundedRectPath(ctx, -w * 0.34, -w * 0.34, w * 0.68, w * 0.68, 22)
    ctx.restore()
  }

  paintBlackShapeEclipse(ctx, w, h, {
    bgStops: isDark
      ? [
          [0, "#0f151d"],
          [0.52, "#0a0c10"],
          [1, "#0f1616"],
        ]
      : [
          [0, "#cfdbe5"],
          [0.5, "#d8e3e8"],
          [1, "#dce4df"],
        ],
    coreColor: isDark ? "#07090b" : "#14191f",
    rimOffset: [16, -6],
    rimGradDir: [0.2, 0, 0.9, 1],
    rimStops: isDark
      ? [
          [0, "rgba(92, 114, 144, 0.84)"],
          [0.42, "rgba(104, 138, 158, 0.86)"],
          [0.78, "rgba(116, 148, 152, 0.84)"],
          [1, "rgba(130, 152, 138, 0.78)"],
        ]
      : [
          [0, "rgba(94, 114, 138, 0.62)"],
          [0.5, "rgba(104, 136, 152, 0.64)"],
          [1, "rgba(118, 142, 132, 0.60)"],
        ],
    rimHotStops: isDark
      ? [
          [0, "rgba(196, 210, 224, 0.82)"],
          [0.5, "rgba(216, 228, 234, 0.86)"],
          [1, "rgba(214, 226, 218, 0.82)"],
        ]
      : [
          [0, "rgba(242, 247, 250, 0.88)"],
          [1, "rgba(242, 248, 244, 0.88)"],
        ],
    glows: [
      { x: 0.76, y: 0.16, r: 0.56, color: isDark ? "#5c7592" : "#96abc0", alpha: isDark ? 0.62 : 0.44 },
      { x: 0.88, y: 0.52, r: 0.58, color: isDark ? "#6b92a0" : "#9ebcc6", alpha: isDark ? 0.60 : 0.42 },
      { x: 0.72, y: 0.90, r: 0.50, color: isDark ? "#769484" : "#a8beb2", alpha: isDark ? 0.48 : 0.36 },
      { x: 0.22, y: 0.08, r: 0.42, color: isDark ? "#597388" : "#98aebf", alpha: isDark ? 0.46 : 0.32 },
    ],
    traceShape: trace,
  })
}

/** 5. ARCH (Bento 5) — Black Portal Arch: Terracotta Clay -> Warm Taupe-Ochre -> Dusty Pewter Slate */
function paintArch(ctx: CanvasRenderingContext2D, w: number, h: number, isDark: boolean) {
  const trace = () => {
    const cx = w * 0.60
    const rx = w * 0.32
    ctx.beginPath()
    ctx.arc(cx, h * 0.48, rx, Math.PI, 0, false)
    ctx.lineTo(cx + rx, h * 1.12)
    ctx.lineTo(cx - rx, h * 1.12)
    ctx.closePath()
  }

  paintBlackShapeEclipse(ctx, w, h, {
    bgStops: isDark
      ? [
          [0, "#1a1410"],
          [0.52, "#0d0c0b"],
          [1, "#101518"],
        ]
      : [
          [0, "#e8ddd2"],
          [0.52, "#e6e1d9"],
          [1, "#d5dde0"],
        ],
    coreColor: isDark ? "#080707" : "#1a1715",
    rimOffset: [-15, -12],
    rimGradDir: [0, 1, 1, 0],
    rimStops: isDark
      ? [
          [0, "rgba(166, 112, 82, 0.82)"],
          [0.42, "rgba(182, 146, 108, 0.84)"],
          [0.74, "rgba(206, 198, 184, 0.80)"],
          [1, "rgba(116, 142, 154, 0.76)"],
        ]
      : [
          [0, "rgba(164, 112, 82, 0.62)"],
          [0.48, "rgba(176, 144, 106, 0.62)"],
          [1, "rgba(112, 136, 148, 0.58)"],
        ],
    rimHotStops: isDark
      ? [
          [0, "rgba(226, 198, 176, 0.84)"],
          [0.55, "rgba(238, 232, 220, 0.86)"],
          [1, "rgba(208, 220, 226, 0.80)"],
        ]
      : [
          [0, "rgba(250, 242, 235, 0.88)"],
          [1, "rgba(242, 247, 249, 0.86)"],
        ],
    glows: [
      { x: 0.14, y: 0.78, r: 0.56, color: isDark ? "#a36c4e" : "#c89c82", alpha: isDark ? 0.58 : 0.44 },
      { x: 0.22, y: 0.26, r: 0.58, color: isDark ? "#b08e68" : "#d0b696", alpha: isDark ? 0.58 : 0.44 },
      { x: 0.88, y: 0.14, r: 0.52, color: isDark ? "#6b8898" : "#9eb6c2", alpha: isDark ? 0.50 : 0.36 },
    ],
    traceShape: trace,
  })
}

/** 6. CHEVRON (Workflow 01) — Black Forward Arrowhead: Slate Blue -> Dusty Mineral Teal -> Ash White */
function paintChevron(ctx: CanvasRenderingContext2D, w: number, h: number, isDark: boolean) {
  const trace = () =>
    drawRoundedPolygon(
      ctx,
      [
        [w * 0.06, h * 0.08],
        [w * 0.52, h * 0.08],
        [w * 0.86, h * 0.50],
        [w * 0.52, h * 0.92],
        [w * 0.06, h * 0.92],
        [w * 0.38, h * 0.50],
      ],
      18,
    )

  paintBlackShapeEclipse(ctx, w, h, {
    bgStops: isDark
      ? [
          [0, "#0f151c"],
          [0.5, "#0a0c0f"],
          [1, "#0f1616"],
        ]
      : [
          [0, "#d1dce4"],
          [0.5, "#d8e3e5"],
          [1, "#dbe4df"],
        ],
    coreColor: isDark ? "#07090b" : "#14191e",
    rimOffset: [16, -4],
    rimGradDir: [0, 0, 1, 1],
    rimStops: isDark
      ? [
          [0, "rgba(96, 120, 146, 0.84)"],
          [0.45, "rgba(112, 146, 162, 0.86)"],
          [0.82, "rgba(122, 152, 146, 0.82)"],
          [1, "rgba(196, 204, 198, 0.80)"],
        ]
      : [
          [0, "rgba(98, 120, 142, 0.60)"],
          [0.5, "rgba(110, 140, 154, 0.64)"],
          [1, "rgba(122, 146, 140, 0.60)"],
        ],
    rimHotStops: isDark
      ? [
          [0, "rgba(198, 212, 224, 0.82)"],
          [0.5, "rgba(218, 228, 232, 0.86)"],
          [1, "rgba(216, 226, 222, 0.82)"],
        ]
      : [
          [0, "rgba(244, 248, 250, 0.88)"],
          [1, "rgba(242, 248, 246, 0.88)"],
        ],
    glows: [
      { x: 0.86, y: 0.48, r: 0.58, color: isDark ? "#6d90a2" : "#9ebac8", alpha: isDark ? 0.60 : 0.44 },
      { x: 0.56, y: 0.08, r: 0.50, color: isDark ? "#5d7690" : "#96adc0", alpha: isDark ? 0.50 : 0.36 },
      { x: 0.62, y: 0.92, r: 0.50, color: isDark ? "#73928a" : "#a4beb6", alpha: isDark ? 0.48 : 0.36 },
    ],
    traceShape: trace,
  })
}

/** 7. TRIANGLE (Workflow 02) — Inverted Black Delta: Muted Sea-Slate -> Olive Mist -> Dry Sand */
function paintInvertedTriangle(ctx: CanvasRenderingContext2D, w: number, h: number, isDark: boolean) {
  const trace = () =>
    drawRoundedPolygon(
      ctx,
      [
        [w * 0.04, h * 0.06],
        [w * 0.92, h * 0.14],
        [w * 0.42, h * 0.94],
      ],
      24,
    )

  paintBlackShapeEclipse(ctx, w, h, {
    bgStops: isDark
      ? [
          [0, "#0e1516"],
          [0.5, "#0a0c0d"],
          [1, "#161510"],
        ]
      : [
          [0, "#d1dfe0"],
          [0.5, "#dce3dc"],
          [1, "#e6e1d3"],
        ],
    coreColor: isDark ? "#07090a" : "#141a1a",
    rimOffset: [12, 14],
    rimGradDir: [0, 0, 1, 1],
    rimStops: isDark
      ? [
          [0, "rgba(102, 142, 148, 0.84)"],
          [0.48, "rgba(116, 144, 134, 0.84)"],
          [0.82, "rgba(154, 154, 118, 0.78)"],
          [1, "rgba(190, 174, 134, 0.78)"],
        ]
      : [
          [0, "rgba(102, 136, 142, 0.62)"],
          [0.5, "rgba(116, 138, 128, 0.62)"],
          [1, "rgba(164, 152, 116, 0.58)"],
        ],
    rimHotStops: isDark
      ? [
          [0, "rgba(206, 222, 224, 0.82)"],
          [0.55, "rgba(218, 226, 218, 0.86)"],
          [1, "rgba(234, 228, 206, 0.82)"],
        ]
      : [
          [0, "rgba(242, 248, 248, 0.88)"],
          [1, "rgba(250, 248, 238, 0.88)"],
        ],
    glows: [
      { x: 0.72, y: 0.74, r: 0.58, color: isDark ? "#708e84" : "#a2bcb2", alpha: isDark ? 0.60 : 0.44 },
      { x: 0.18, y: 0.82, r: 0.50, color: isDark ? "#668b92" : "#9ab8be", alpha: isDark ? 0.50 : 0.36 },
      { x: 0.90, y: 0.22, r: 0.48, color: isDark ? "#9e906a" : "#c8be9c", alpha: isDark ? 0.44 : 0.32 },
    ],
    traceShape: trace,
  })
}

/** 8. APERTURE (Workflow 03) — Tilted Cinema Frame: Dry Terracotta -> Warm Putty -> Cool Pewter Blue */
function paintApertureSquare(ctx: CanvasRenderingContext2D, w: number, h: number, isDark: boolean) {
  const trace = () => {
    ctx.save()
    ctx.translate(w * 0.56, h * 0.54)
    ctx.rotate(0.24)
    drawRoundedRectPath(ctx, -w * 0.34, -h * 0.40, w * 0.68, h * 0.80, 26)
    ctx.restore()
  }

  paintBlackShapeEclipse(ctx, w, h, {
    bgStops: isDark
      ? [
          [0, "#191410"],
          [0.52, "#0c0b0c"],
          [1, "#0f1519"],
        ]
      : [
          [0, "#e8ddd2"],
          [0.52, "#e6e2dc"],
          [1, "#d3dde4"],
        ],
    coreColor: isDark ? "#080707" : "#191715",
    rimOffset: [-16, -12],
    rimGradDir: [0, 0, 1, 1],
    rimStops: isDark
      ? [
          [0, "rgba(172, 118, 86, 0.82)"],
          [0.42, "rgba(186, 156, 118, 0.82)"],
          [0.72, "rgba(202, 206, 208, 0.80)"],
          [1, "rgba(108, 138, 156, 0.80)"],
        ]
      : [
          [0, "rgba(168, 116, 86, 0.62)"],
          [0.45, "rgba(178, 150, 112, 0.62)"],
          [1, "rgba(106, 134, 150, 0.60)"],
        ],
    rimHotStops: isDark
      ? [
          [0, "rgba(228, 204, 184, 0.84)"],
          [0.55, "rgba(238, 234, 224, 0.86)"],
          [1, "rgba(208, 222, 230, 0.82)"],
        ]
      : [
          [0, "rgba(250, 244, 236, 0.88)"],
          [1, "rgba(242, 248, 250, 0.88)"],
        ],
    glows: [
      { x: 0.16, y: 0.22, r: 0.58, color: isDark ? "#a87454" : "#cca084", alpha: isDark ? 0.58 : 0.44 },
      { x: 0.46, y: 0.12, r: 0.48, color: isDark ? "#b49872" : "#d4be9e", alpha: isDark ? 0.48 : 0.36 },
      { x: 0.86, y: 0.84, r: 0.56, color: isDark ? "#66869a" : "#9ab6c6", alpha: isDark ? 0.54 : 0.38 },
    ],
    traceShape: trace,
  })
}

/** 9. CRESCENT (Workflow 04) — Sculptural Black Crescent: Mineral Sage -> Dusty Teal -> Warm Parchment */
function paintCrescent(ctx: CanvasRenderingContext2D, w: number, h: number, isDark: boolean) {
  const trace = () => {
    ctx.beginPath()
    ctx.arc(w * 0.42, h * 0.50, w * 0.39, -Math.PI * 0.42, Math.PI * 1.08, false)
    ctx.bezierCurveTo(w * 0.16, h * 0.66, w * 0.18, h * 0.24, w * 0.52, h * 0.12)
    ctx.closePath()
  }

  paintBlackShapeEclipse(ctx, w, h, {
    bgStops: isDark
      ? [
          [0, "#0e1513"],
          [0.5, "#0a0c0c"],
          [1, "#0f1519"],
        ]
      : [
          [0, "#d3e0da"],
          [0.5, "#dae3e0"],
          [1, "#d5dfe6"],
        ],
    coreColor: isDark ? "#070908" : "#141a17",
    rimOffset: [16, -10],
    rimGradDir: [0.1, 0, 0.9, 1],
    rimStops: isDark
      ? [
          [0, "rgba(104, 140, 126, 0.84)"],
          [0.45, "rgba(114, 148, 144, 0.86)"],
          [0.8, "rgba(116, 144, 160, 0.82)"],
          [1, "rgba(196, 192, 168, 0.78)"],
        ]
      : [
          [0, "rgba(104, 134, 122, 0.62)"],
          [0.5, "rgba(112, 140, 138, 0.64)"],
          [1, "rgba(114, 138, 152, 0.60)"],
        ],
    rimHotStops: isDark
      ? [
          [0, "rgba(210, 224, 218, 0.84)"],
          [0.5, "rgba(218, 228, 232, 0.86)"],
          [1, "rgba(232, 230, 216, 0.82)"],
        ]
      : [
          [0, "rgba(242, 248, 245, 0.88)"],
          [1, "rgba(244, 248, 250, 0.88)"],
        ],
    glows: [
      { x: 0.78, y: 0.22, r: 0.58, color: isDark ? "#6b8e7e" : "#9ebcb0", alpha: isDark ? 0.60 : 0.44 },
      { x: 0.84, y: 0.66, r: 0.56, color: isDark ? "#6c8ca0" : "#9ebac8", alpha: isDark ? 0.54 : 0.40 },
      { x: 0.56, y: 0.90, r: 0.46, color: isDark ? "#969478" : "#c0bea4", alpha: isDark ? 0.40 : 0.30 },
    ],
    traceShape: trace,
  })
}

function renderAtmosphereDataUrl(variant: AtmosphereVariant, isDark: boolean): string | null {
  if (typeof document === "undefined") return null
  const cacheKey = `${variant}:${isDark ? "dark" : "light"}:eclipse-earthy-v8`
  const cached = DATA_URL_CACHE.get(cacheKey)
  if (cached) return cached

  const w = 480
  const h = 360
  const canvas = document.createElement("canvas")
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext("2d")
  if (!ctx) return null

  switch (variant) {
    case "prism":
      paintPrismTriangle(ctx, w, h, isDark)
      break
    case "orb":
      paintOrb(ctx, w, h, isDark)
      break
    case "hex":
      paintHex(ctx, w, h, isDark)
      break
    case "diamond":
      paintDiamond(ctx, w, h, isDark)
      break
    case "arch":
      paintArch(ctx, w, h, isDark)
      break
    case "chevron":
      paintChevron(ctx, w, h, isDark)
      break
    case "triangle":
      paintInvertedTriangle(ctx, w, h, isDark)
      break
    case "aperture":
      paintApertureSquare(ctx, w, h, isDark)
      break
    case "crescent":
      paintCrescent(ctx, w, h, isDark)
      break
  }

  const reflection = REFLECTIONS[variant]
  if (reflection) {
    ctx.save()
    drawBlurred(ctx, 21, () => ctx.drawImage(canvas, -60, -45, w + 120, h + 90))
    ctx.globalAlpha = isDark ? .56 : .83
    ctx.fillStyle = isDark ? reflection.dark : reflection.light
    ctx.fillRect(0, 0, w, h)
    ctx.translate(w / 2, h / 2)
    ctx.rotate(reflection.angle)
    const light = ctx.createLinearGradient(-w * .65, 0, w * .65, 0)
    light.addColorStop(0, "#152f4422")
    light.addColorStop(.23, "#d2e8ff38")
    light.addColorStop(.29, "#ffffff48")
    light.addColorStop(.37, "#c1d4df33")
    light.addColorStop(.6, "#46504a38")
    light.addColorStop(.74, "#edd4c146")
    light.addColorStop(.88, "#fffbe228")
    light.addColorStop(1, "#c1ced822")
    ctx.globalAlpha = isDark ? .52 : 1
    ctx.fillStyle = light
    ctx.fillRect(-w, -h, 2 * w, 2 * h)
    ctx.restore()
  }

  // Balanced 35mm monochrome film grain (fine 1px grain + subtle 2px micro-texture)
  const img = ctx.getImageData(0, 0, w, h)
  const data = img.data
  const rng = createRng(VARIANT_SEEDS[variant] + (isDark ? 41 : 13))
  const amp = reflection ? 19 : isDark ? 13.5 : 11

  const coarseW = Math.ceil(w / 2)
  const coarseH = Math.ceil(h / 2)
  const coarse = new Float32Array(coarseW * coarseH)
  for (let i = 0; i < coarse.length; i++) {
    coarse[i] = (rng() + rng() - 1) * (amp * 0.28)
  }

  for (let y = 0; y < h; y++) {
    const cy = (y >> 1) * coarseW
    const rowOff = y * w
    for (let x = 0; x < w; x++) {
      const idx = (rowOff + x) * 4
      const fine = (rng() + rng() - 1) * (amp * 0.80)
      const g = fine + coarse[cy + (x >> 1)]
      data[idx] = Math.max(0, Math.min(255, data[idx] + g))
      data[idx + 1] = Math.max(0, Math.min(255, data[idx + 1] + g))
      data[idx + 2] = Math.max(0, Math.min(255, data[idx + 2] + g))
    }
  }
  ctx.putImageData(img, 0, 0)

  try {
    const url = canvas.toDataURL("image/png")
    DATA_URL_CACHE.set(cacheKey, url)
    return url
  } catch {
    return null
  }
}

export function AtmosphereBackdrop({
  variant,
  className,
}: {
  variant: AtmosphereVariant
  className?: string
}) {
  const [isDark, setIsDark] = useState(true)
  const [src, setSrc] = useState<string | null>(null)

  useEffect(() => {
    const sync = () => setIsDark(readDocumentDark())
    sync()
    const obs =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(sync)
        : null
    obs?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme"],
    })
    return () => obs?.disconnect()
  }, [])

  useEffect(() => {
    const url = renderAtmosphereDataUrl(variant, isDark)
    setSrc(url)
  }, [variant, isDark])

  const fallback = FALLBACK_BG[variant][isDark ? "dark" : "light"]

  return (
    <div
      aria-hidden="true"
      className={className}
      style={{
        backgroundImage: src ? `url(${src})` : fallback,
        backgroundSize: "cover",
        backgroundPosition: "center",
      }}
    />
  )
}
