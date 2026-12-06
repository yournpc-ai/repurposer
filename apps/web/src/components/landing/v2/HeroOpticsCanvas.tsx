import { useEffect, useRef } from "react"

import { useReducedMotion } from "../motion"

function readDocumentDark(): boolean {
  if (typeof document === "undefined") return false
  const el = document.documentElement
  return el.classList.contains("dark") || el.getAttribute("data-theme") === "dark"
}

const VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`

/**
 * Geometric SDF Shape Eclipse Shader — Strictly Pure, Zero-Purple Cinema Palettes.
 * Each tab uses a single clean analogous hue + pure optical white + neutral black
 * so additive glows never cross-mix into purple or muddy purple-brown:
 *  - Tab 0 (Default / Product & Demo): Stepped Diamond — Pure Obsidian + Blazing White + Cinema Crimson Red
 *  - Tab 1 (Sojourn in Japan):         Celestial Orb   — Pure Obsidian + Mint White + Glacier Emerald-Teal
 *  - Tab 2 (Visual Craft):             Aperture Square — Pure Obsidian + Ivory White + Solar Amber Gold
 *  - Tab 3 (Moon Phases Explainer):    Lunar Ring      — Pure Slate Black + Lunar White + Crisp Ice Cyan
 */
const FRAGMENT_SHADER = /* glsl */ `
  precision highp float;

  varying vec2 vUv;
  uniform float uTime;
  uniform vec2 uResolution;
  uniform vec2 uPointer;
  uniform float uDark;
  uniform float uVariant;

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  // --- TAB 0 (DEFAULT): ICE-BLUE CRESCENT ECLIPSE (continuous radial halo bloom, zero hard facets) ---
  vec3 shaderDiamondEclipse(vec2 p, float t, vec2 ptr) {
    vec2 center = vec2(0.14 + cos(t * 0.22) * 0.08, -0.02 + sin(t * 0.19) * 0.05) + ptr * 0.14;
    vec2 q = p - center;
    float r = length(q * vec2(0.90, 1.0));
    float ang = atan(q.y, q.x);

    // Smooth asymmetric crescent blooming softly toward upper-left & left-top
    float crescent = 0.42 + 0.72 * smoothstep(-0.68, 0.88, cos(ang - 2.65 + sin(t * 0.22) * 0.14));
    float radius = 0.52;
    float dist = r - radius;

    float tightRim  = exp(-pow(max(dist, 0.0) * 8.5, 1.6)) * smoothstep(-0.06, 0.03, dist);
    float midCorona = exp(-pow((r - (radius + 0.09)) * 3.8, 2.0));
    float wideBloom = exp(-pow((r - (radius + 0.22)) * 1.85, 2.0));

    vec3 deepSlate = vec3(0.012, 0.042, 0.088);
    vec3 abyss     = vec3(0.008, 0.012, 0.018);
    vec3 glacier   = vec3(0.180, 0.680, 0.920);
    vec3 iceWhite  = vec3(0.920, 0.985, 1.000);

    vec3 col = mix(deepSlate, abyss, smoothstep(0.55, 1.48, r) * 0.52);
    col += glacier * wideBloom * (0.45 + 0.60 * crescent) * 0.74;
    col += iceWhite * midCorona * crescent * 0.86;
    col += iceWhite * tightRim * (0.52 + 0.68 * crescent) * 0.80;

    float orbCore = smoothstep(0.04, -0.14, dist);
    col = mix(col, abyss, orbCore * 0.97);

    return col;
  }

  // --- SHAPE 1: CELESTIAL ORB ECLIPSE (Pure Black + Mint White + Glacier Emerald-Teal) ---
  vec3 shaderOrbEclipse(vec2 p, float t, vec2 ptr) {
    vec2 center = vec2(-0.16 + sin(t * 0.24) * 0.08, 0.02 + cos(t * 0.20) * 0.05) + ptr * 0.14;
    vec2 q = p - center;
    float r = length(q * vec2(0.92, 1.0));
    float ang = atan(q.y, q.x);

    float crescent = 0.40 + 0.72 * smoothstep(-0.65, 0.88, cos(ang - 0.22 - sin(t * 0.25) * 0.14));
    float radius = 0.50;
    float dist = r - radius;

    float tightRim  = exp(-pow(max(dist, 0.0) * 9.5, 1.5)) * smoothstep(-0.05, 0.025, dist);
    float midCorona = exp(-pow((r - (radius + 0.09)) * 4.0, 2.0));
    float wideBloom = exp(-pow((r - (radius + 0.22)) * 1.9, 2.0));

    vec3 deepTeal  = vec3(0.012, 0.095, 0.105);
    vec3 abyss     = vec3(0.008, 0.014, 0.016);
    vec3 emerald   = vec3(0.100, 0.740, 0.640);
    vec3 mintWhite = vec3(0.900, 1.000, 0.960);

    vec3 col = mix(deepTeal, abyss, smoothstep(0.55, 1.45, r) * 0.52);
    col += emerald * wideBloom * (0.45 + 0.60 * crescent) * 0.74;
    col += mintWhite * midCorona * crescent * 0.88;
    col += mintWhite * tightRim * (0.55 + 0.65 * crescent) * 0.82;

    float orbCore = smoothstep(0.035, -0.13, dist);
    col = mix(col, abyss, orbCore * 0.97);

    return col;
  }

  // --- TAB 2: SEA-GLASS AQUA ECLIPSE (continuous radial halo bloom, zero hard facets) ---
  vec3 shaderApertureSquare(vec2 p, float t, vec2 ptr) {
    vec2 center = vec2(-0.06 + cos(t * 0.20) * 0.08, 0.04 + sin(t * 0.24) * 0.05) + ptr * 0.14;
    vec2 q = p - center;
    float r = length(q * vec2(0.86, 1.02));
    float ang = atan(q.y, q.x);

    float crescent = 0.44 + 0.70 * smoothstep(-0.65, 0.86, cos(ang + 1.05 - sin(t * 0.22) * 0.14));
    float radius = 0.48;
    float dist = r - radius;

    float tightRim  = exp(-pow(max(dist, 0.0) * 8.0, 1.55)) * smoothstep(-0.06, 0.03, dist);
    float midCorona = exp(-pow((r - (radius + 0.10)) * 3.5, 2.0));
    float wideBloom = exp(-pow((r - (radius + 0.24)) * 1.75, 2.0));

    vec3 deepAqua  = vec3(0.010, 0.065, 0.085);
    vec3 abyss     = vec3(0.008, 0.013, 0.016);
    vec3 seaGlass  = vec3(0.140, 0.760, 0.820);
    vec3 frostMint = vec3(0.900, 0.995, 0.980);

    vec3 col = mix(deepAqua, abyss, smoothstep(0.54, 1.48, r) * 0.50);
    col += seaGlass * wideBloom * (0.45 + 0.58 * crescent) * 0.74;
    col += frostMint * midCorona * crescent * 0.86;
    col += frostMint * tightRim * (0.50 + 0.66 * crescent) * 0.78;

    float orbCore = smoothstep(0.04, -0.14, dist);
    col = mix(col, abyss, orbCore * 0.97);

    return col;
  }

  // --- SHAPE 3: LUNAR CORONA RING (Pure Dark Slate + Lunar White + Crisp Ice Cyan) ---
  vec3 shaderLunarRing(vec2 p, float t, vec2 ptr) {
    vec2 center = vec2(0.04 + sin(t * 0.22) * 0.07, 0.02 + cos(t * 0.18) * 0.05) + ptr * 0.12;
    vec2 q = p - center;
    float r = length(q * vec2(0.88, 1.0));
    float ang = atan(q.y, q.x);

    float crescent = 0.45 + 0.68 * smoothstep(-0.65, 0.85, cos(ang - 0.65 + sin(t * 0.2) * 0.2));
    float ringDist = abs(r - 0.56);

    vec3 col = vec3(0.012, 0.020, 0.032);
    float ringCore = exp(-pow(ringDist * 10.5, 2.0));
    float ringCyan = exp(-pow((r - 0.58) * 5.2, 2.0));
    float outer    = exp(-pow(ringDist * 2.8, 2.0));

    col += vec3(0.10, 0.46, 0.72) * outer * (0.45 + 0.55 * crescent) * 0.68;
    col += vec3(0.36, 0.84, 0.98) * ringCyan * crescent * 0.78;
    col += vec3(0.98, 0.99, 1.00) * ringCore * crescent * 0.96;
    col = mix(col, vec3(0.008, 0.012, 0.018), smoothstep(0.51, 0.30, r) * 0.90);

    return col;
  }

  void main() {
    vec2 uv = vUv;
    float aspect = uResolution.x / max(uResolution.y, 1.0);
    vec2 p = (uv - 0.5) * vec2(aspect, 1.0);
    vec2 ptr = (uPointer - 0.5) * vec2(aspect, 1.0);

    float t = uTime * 0.55;

    float w0 = max(0.0, 1.0 - abs(uVariant - 0.0));
    float w1 = max(0.0, 1.0 - abs(uVariant - 1.0));
    float w2 = max(0.0, 1.0 - abs(uVariant - 2.0));
    float w3 = max(0.0, 1.0 - abs(uVariant - 3.0));
    float wSum = max(w0 + w1 + w2 + w3, 0.001);

    vec3 color = vec3(0.0);
    if (w0 > 0.001) color += shaderDiamondEclipse(p, t, ptr) * (w0 / wSum);
    if (w1 > 0.001) color += shaderOrbEclipse(p, t, ptr) * (w1 / wSum);
    if (w2 > 0.001) color += shaderApertureSquare(p, t, ptr) * (w2 / wSum);
    if (w3 > 0.001) color += shaderLunarRing(p, t, ptr) * (w3 / wSum);

    // Filmic ACES tone compression
    color = (color * (2.51 * color + 0.03)) / (color * (2.43 * color + 0.59) + 0.14);

    // Subtle lift in Light mode so dark areas stay refined graphite-velvet
    vec3 lightLift = mix(
      color,
      pow(clamp(color, 0.0, 1.0), vec3(0.88)) * 1.04 + vec3(0.02, 0.02, 0.022),
      0.20
    );
    color = mix(lightLift, color, uDark);

    // Tactile 24fps fine 35mm cinema film grain
    float frame = floor(uTime * 24.0) * 17.91;
    float gFine = hash12(gl_FragCoord.xy + vec2(frame, frame * 0.67)) - 0.5;
    float gCoarse = hash12(floor(gl_FragCoord.xy * 0.5) + vec2(frame * 0.37, 9.1)) - 0.5;
    float grain = (gFine * 0.72 + gCoarse * 0.28) * 0.095;
    color = clamp(color + grain, 0.0, 1.0);

    // Seamless top & bottom vertical fade into exact page background
    vec3 pageBg = mix(vec3(0.988, 0.988, 0.988), vec3(0.067, 0.067, 0.075), uDark);
    float fadeTop = smoothstep(0.0, 0.16, 1.0 - uv.y);
    float fadeBottom = smoothstep(0.0, 0.18, uv.y);
    color = mix(pageBg, color, fadeTop * fadeBottom);

    gl_FragColor = vec4(color, 1.0);
  }
`

function drawFallbackCanvas(
  canvas: HTMLCanvasElement,
  _isDark: boolean,
  time: number,
  px: number,
  py: number,
) {
  const ctx = canvas.getContext("2d")
  if (!ctx) return
  const w = canvas.width
  const h = canvas.height
  if (w === 0 || h === 0) return

  ctx.clearRect(0, 0, w, h)
  ctx.fillStyle = "#08121b"
  ctx.fillRect(0, 0, w, h)

  const dx = Math.sin(time * 0.4) * w * 0.04 + (px - 0.5) * w * 0.04
  const dy = Math.cos(time * 0.35) * h * 0.04 + (py - 0.5) * h * 0.04

  const gCyan = ctx.createRadialGradient(w * 0.74 - dx, h * 0.38 - dy, w * 0.02, w * 0.74 - dx, h * 0.38 - dy, w * 0.50)
  gCyan.addColorStop(0, "rgba(235, 252, 255, 0.75)")
  gCyan.addColorStop(0.32, "rgba(66, 204, 245, 0.58)")
  gCyan.addColorStop(1, "rgba(8, 18, 27, 0)")
  ctx.fillStyle = gCyan
  ctx.fillRect(0, 0, w, h)
}

export function HeroOpticsCanvas({ variant = 0 }: { variant?: number }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const reduce = useReducedMotion()
  const darkRef = useRef(1)
  const targetDarkRef = useRef(1)
  const variantRef = useRef(variant)
  const targetVariantRef = useRef(variant)

  useEffect(() => {
    targetVariantRef.current = variant
  }, [variant])

  useEffect(() => {
    const host = hostRef.current
    const canvas = canvasRef.current
    if (!host || !canvas) return

    const initialDark = readDocumentDark() ? 1 : 0
    darkRef.current = initialDark
    targetDarkRef.current = initialDark

    let disposed = false
    let rafId = 0
    let visible = true
    let pointerX = 0.5
    let pointerY = 0.5
    let smoothX = 0.5
    let smoothY = 0.5

    let cleanupThree: (() => void) | null = null
    let renderFrame: ((elapsed: number) => void) | null = null
    let resizeHandler: (() => void) | null = null

    const themeObs =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(() => {
            const next = readDocumentDark() ? 1 : 0
            targetDarkRef.current = next
            if (reduce) {
              darkRef.current = next
              renderFrame?.(0)
            }
          })
        : null
    themeObs?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme"],
    })

    const onPointerMove = (e: PointerEvent) => {
      const rect = host.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      pointerX = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
      pointerY = Math.min(1, Math.max(0, 1 - (e.clientY - rect.top) / rect.height))
    }

    const observer =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(
            ([entry]) => {
              visible = entry.isIntersecting
            },
            { threshold: 0.02 },
          )
        : null
    observer?.observe(host)

    const init = async () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5)

      try {
        const THREE = await import("three")
        if (disposed) return

        const renderer = new THREE.WebGLRenderer({
          canvas,
          alpha: false,
          antialias: false,
          powerPreference: "high-performance",
        })
        renderer.setPixelRatio(dpr)

        const scene = new THREE.Scene()
        const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)

        const uniforms = {
          uTime: { value: 3.4 },
          uResolution: { value: new THREE.Vector2(1, 1) },
          uPointer: { value: new THREE.Vector2(0.5, 0.5) },
          uDark: { value: darkRef.current },
          uVariant: { value: variantRef.current },
        }

        const geometry = new THREE.PlaneGeometry(2, 2)
        const material = new THREE.ShaderMaterial({
          vertexShader: VERTEX_SHADER,
          fragmentShader: FRAGMENT_SHADER,
          uniforms,
          depthWrite: false,
          depthTest: false,
        })
        const mesh = new THREE.Mesh(geometry, material)
        scene.add(mesh)

        const resize = () => {
          const w = Math.max(1, host.clientWidth)
          const h = Math.max(1, host.clientHeight)
          renderer.setSize(w, h, false)
          uniforms.uResolution.value.set(w * dpr, h * dpr)
          renderer.render(scene, camera)
        }
        resizeHandler = resize
        resize()

        renderFrame = (elapsed: number) => {
          darkRef.current += (targetDarkRef.current - darkRef.current) * 0.14
          variantRef.current += (targetVariantRef.current - variantRef.current) * 0.08
          smoothX += (pointerX - smoothX) * 0.06
          smoothY += (pointerY - smoothY) * 0.06
          uniforms.uTime.value = reduce ? 3.4 : 3.4 + elapsed
          uniforms.uDark.value = darkRef.current
          uniforms.uVariant.value = variantRef.current
          uniforms.uPointer.value.set(smoothX, smoothY)
          renderer.render(scene, camera)
        }

        cleanupThree = () => {
          geometry.dispose()
          material.dispose()
          renderer.dispose()
        }
      } catch {
        if (disposed) return
        const resize = () => {
          const w = Math.max(1, host.clientWidth)
          const h = Math.max(1, host.clientHeight)
          canvas.width = Math.round(w * dpr)
          canvas.height = Math.round(h * dpr)
          drawFallbackCanvas(canvas, targetDarkRef.current > 0.5, 3.4, 0.5, 0.5)
        }
        resizeHandler = resize
        resize()
        renderFrame = (elapsed: number) => {
          smoothX += (pointerX - smoothX) * 0.06
          smoothY += (pointerY - smoothY) * 0.06
          drawFallbackCanvas(
            canvas,
            targetDarkRef.current > 0.5,
            reduce ? 3.4 : 3.4 + elapsed,
            smoothX,
            smoothY,
          )
        }
      }

      if (disposed) return

      const resizeObs =
        typeof ResizeObserver !== "undefined"
          ? new ResizeObserver(() => resizeHandler?.())
          : null
      resizeObs?.observe(host)

      const start = performance.now()
      const tick = (now: number) => {
        if (disposed) return
        if (visible) {
          renderFrame?.((now - start) / 1000)
        }
        if (!reduce) {
          rafId = requestAnimationFrame(tick)
        }
      }

      if (reduce) {
        renderFrame?.(0)
      } else {
        rafId = requestAnimationFrame(tick)
      }

      const prevCleanup = cleanupThree
      cleanupThree = () => {
        resizeObs?.disconnect()
        prevCleanup?.()
      }
    }

    window.addEventListener("pointermove", onPointerMove, { passive: true })
    void init()

    return () => {
      disposed = true
      cancelAnimationFrame(rafId)
      observer?.disconnect()
      themeObs?.disconnect()
      window.removeEventListener("pointermove", onPointerMove)
      cleanupThree?.()
    }
  }, [reduce])

  return (
    <div
      ref={hostRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden"
    >
      <canvas ref={canvasRef} className="block h-full w-full" />
    </div>
  )
}
