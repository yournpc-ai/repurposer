import { useEffect, useId, useRef } from "react"

interface Flake {
  x: number
  y: number
  r: number
  vy: number
  vx: number
  phase: number
  alpha: number
}

interface BurstParticle {
  x: number
  y: number
  vx: number
  vy: number
  r: number
  life: number
  maxLife: number
}

const FALL_BAND_HEIGHT = 156
const BASELINE_OVERLAP = 10
const CANVAS_HEIGHT = FALL_BAND_HEIGHT + BASELINE_OVERLAP
const BIN_PX = 4
const MAX_SNOW_HEIGHT = 8.5
const CORNER_INSET = 18

function readDocumentDark(): boolean {
  if (typeof document === "undefined") return true
  const el = document.documentElement
  return el.classList.contains("dark") || el.getAttribute("data-theme") === "dark"
}

function readReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches
}

/**
 * Lightweight Canvas2D snowfall + 1D snowbank accumulation + typing snow-burst overlay
 * for HomeComposer and ThreadComposer.
 * - Zero backdrop-filter (preserves MentionPicker blur contract)
 * - Zero React re-renders per frame or keystroke
 * - Typing kicks up snow particles above the caret and gradually clears the piled snow
 * - Respects prefers-reduced-motion, visibilitystate, and Light/Dark themes
 */
export function ComposerSnowOverlay() {
  const uid = useId()
  const anchorRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const frostRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const anchor = anchorRef.current
    const canvas = canvasRef.current
    if (!anchor || !canvas) return

    const host = anchor.parentElement
    if (!host) return

    const reduced = readReducedMotion()
    let isDark = readDocumentDark()
    let disposed = false
    let visible = true
    let rafId = 0

    let width = Math.max(120, host.clientWidth)
    let dpr = Math.min(window.devicePixelRatio || 1, 2)
    let bins = Math.max(24, Math.ceil(width / BIN_PX))
    let drift = new Float32Array(bins)

    const flakes: Flake[] = []
    const bursts: BurstParticle[] = []

    function initDrift(count: number, preserve?: Float32Array) {
      const next = new Float32Array(count)
      if (preserve && preserve.length > 0) {
        for (let i = 0; i < count; i++) {
          const srcIdx = Math.min(preserve.length - 1, Math.floor((i / count) * preserve.length))
          next[i] = preserve[srcIdx]
        }
        return next
      }
      // Pre-seed a soft organic winter snow crust along the top rim so it looks alive immediately
      for (let i = 0; i < count; i++) {
        const x = i * BIN_PX
        const edgeMask = cornerEnvelope(x, width)
        const wave =
          2.6 +
          Math.sin(i * 0.24) * 0.9 +
          Math.cos(i * 0.61 + 1.3) * 0.65 +
          Math.sin(i * 1.15) * 0.35
        next[i] = Math.max(0, wave * edgeMask)
      }
      return next
    }

    function cornerEnvelope(x: number, totalW: number): number {
      const leftDist = x - CORNER_INSET
      const rightDist = totalW - CORNER_INSET - x
      const d = Math.min(leftDist, rightDist)
      if (d <= 0) return 0
      if (d >= 26) return 1
      const t = d / 26
      return t * t * (3 - 2 * t)
    }

    function spawnFlake(randomY: boolean): Flake {
      return {
        x: Math.random() * width,
        y: randomY ? Math.random() * FALL_BAND_HEIGHT : -4 - Math.random() * 28,
        r: 0.85 + Math.random() * 1.45,
        vy: 0.26 + Math.random() * 0.52,
        vx: (Math.random() - 0.5) * 0.22,
        phase: Math.random() * Math.PI * 2,
        alpha: 0.35 + Math.random() * 0.55,
      }
    }

    function syncFlakeCount() {
      const target = Math.max(28, Math.min(68, Math.round(width / 12)))
      while (flakes.length < target) flakes.push(spawnFlake(true))
      if (flakes.length > target) flakes.length = target
    }

    function resize() {
      width = Math.max(120, host?.clientWidth ?? 320)
      dpr = Math.min(window.devicePixelRatio || 1, 2)
      canvas!.width = Math.round(width * dpr)
      canvas!.height = Math.round(CANVAS_HEIGHT * dpr)
      const nextBins = Math.max(24, Math.ceil(width / BIN_PX))
      if (nextBins !== bins) {
        drift = initDrift(nextBins, drift)
        bins = nextBins
      }
      syncFlakeCount()
    }

    drift = initDrift(bins)
    resize()

    function resolveCaretLocalX(): number {
      const rect = host!.getBoundingClientRect()
      try {
        const sel = window.getSelection()
        if (sel && sel.rangeCount > 0) {
          const range = sel.getRangeAt(0).cloneRange()
          range.collapse(true)
          const cRect = range.getBoundingClientRect()
          if (cRect && (cRect.left > 0 || cRect.top > 0)) {
            const localX = cRect.left - rect.left
            if (localX >= CORNER_INSET && localX <= rect.width - CORNER_INSET) {
              return localX
            }
          }
        }
      } catch {
        // Ignore selection edge cases in non-DOM / jsdom environments
      }
      return CORNER_INSET + 24 + Math.random() * Math.max(20, width - CORNER_INSET * 2 - 48)
    }

    function disturbSnow(centerX: number, radiusPx: number, clearRatio: number, particleCount: number) {
      if (reduced) return
      const centerBin = Math.floor(centerX / BIN_PX)
      const radiusBins = Math.max(3, Math.ceil(radiusPx / BIN_PX))

      let totalRemoved = 0
      for (let i = Math.max(0, centerBin - radiusBins); i <= Math.min(bins - 1, centerBin + radiusBins); i++) {
        const dist = Math.abs(i - centerBin) / radiusBins
        const falloff = Math.exp(-dist * dist * 2.4)
        const removed = drift[i] * clearRatio * falloff
        drift[i] = Math.max(0, drift[i] - removed)
        totalRemoved += removed
      }

      // Subtle whole-rim settle so sustained typing smoothly clears the entire composer
      for (let i = 0; i < bins; i++) {
        drift[i] = Math.max(0, drift[i] * (1 - clearRatio * 0.14))
      }

      // Spawn crisp jumping snow-spray particles right off the disturbed crest
      const spawnCount = totalRemoved > 0.15 ? particleCount : Math.max(3, Math.floor(particleCount * 0.45))
      for (let k = 0; k < spawnCount; k++) {
        const offsetX = (Math.random() - 0.5) * radiusPx * 1.15
        const px = Math.max(CORNER_INSET, Math.min(width - CORNER_INSET, centerX + offsetX))
        const bIdx = Math.min(bins - 1, Math.max(0, Math.floor(px / BIN_PX)))
        const surfaceY = FALL_BAND_HEIGHT - Math.max(1, drift[bIdx])
        bursts.push({
          x: px,
          y: surfaceY,
          vx: (Math.random() - 0.5) * 3.1 + (offsetX / Math.max(1, radiusPx)) * 1.2,
          vy: -(1.3 + Math.random() * 2.6),
          r: 0.9 + Math.random() * 1.5,
          life: 0,
          maxLife: 24 + Math.random() * 24,
        })
      }

      // Cap burst buffer for guaranteed constant-time rendering
      if (bursts.length > 140) {
        bursts.splice(0, bursts.length - 140)
      }
    }

    const onInput = () => {
      const cx = resolveCaretLocalX()
      disturbSnow(cx, 44, 0.24, 9)
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === "Enter" && !e.shiftKey) {
        // Gentle celebratory snow puff across the whole rim on send
        const spots = 4
        for (let s = 0; s < spots; s++) {
          const sx = CORNER_INSET + ((width - CORNER_INSET * 2) * (s + 0.5)) / spots
          disturbSnow(sx, 78, 0.48, 7)
        }
        return
      }
      if (e.key === "Backspace" || e.key === "Delete") {
        const cx = resolveCaretLocalX()
        disturbSnow(cx, 38, 0.18, 6)
      }
    }

    host.addEventListener("input", onInput, { passive: true })
    host.addEventListener("keydown", onKeyDown, { passive: true })

    const themeObs =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(() => {
            isDark = readDocumentDark()
            if (reduced) drawFrame(0)
          })
        : null
    themeObs?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme"],
    })

    const resizeObs =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => resize()) : null
    resizeObs?.observe(host)

    const visObs =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(
            ([entry]) => {
              visible = entry.isIntersecting
            },
            { threshold: 0.01 },
          )
        : null
    visObs?.observe(host)

    function relaxDrift() {
      // Gentle avalanche smoothing so piled snow stays organically rounded
      for (let i = 1; i < bins - 1; i++) {
        const avg = (drift[i - 1] + drift[i] * 2 + drift[i + 1]) * 0.25
        drift[i] += (avg - drift[i]) * 0.06
      }
    }

    function drawFrame(timeSec: number) {
      const ctx = canvas!.getContext("2d")
      if (!ctx) return

      ctx.save()
      ctx.scale(dpr, dpr)
      ctx.clearRect(0, 0, width, CANVAS_HEIGHT)

      // 1. Update & draw falling snowflakes (fade softly near top so no hard ceiling cut)
      for (let i = 0; i < flakes.length; i++) {
        const f = flakes[i]
        if (!reduced) {
          f.y += f.vy
          f.x += f.vx + Math.sin(timeSec * 0.9 + f.phase) * 0.18
          if (f.x < -4) f.x = width + 4
          if (f.x > width + 4) f.x = -4
        }

        const binIdx = Math.min(bins - 1, Math.max(0, Math.floor(f.x / BIN_PX)))
        const snowSurfaceY = FALL_BAND_HEIGHT - drift[binIdx]

        if (!reduced && f.y >= snowSurfaceY) {
          // Deposit onto snowbank if inside the rounded top rim
          const env = cornerEnvelope(f.x, width)
          if (env > 0.05) {
            const deposit = (0.34 + f.r * 0.18) * env
            drift[binIdx] = Math.min(MAX_SNOW_HEIGHT * env, drift[binIdx] + deposit)
            if (binIdx > 0) {
              drift[binIdx - 1] = Math.min(
                MAX_SNOW_HEIGHT * cornerEnvelope((binIdx - 1) * BIN_PX, width),
                drift[binIdx - 1] + deposit * 0.45,
              )
            }
            if (binIdx < bins - 1) {
              drift[binIdx + 1] = Math.min(
                MAX_SNOW_HEIGHT * cornerEnvelope((binIdx + 1) * BIN_PX, width),
                drift[binIdx + 1] + deposit * 0.45,
              )
            }
          }
          // Recycle flake back to top
          flakes[i] = spawnFlake(false)
          continue
        }

        const topFade = Math.min(1, Math.max(0, f.y / 38))
        const alpha = f.alpha * topFade
        if (alpha <= 0.01) continue

        ctx.beginPath()
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2)
        ctx.fillStyle = isDark
          ? `rgba(236, 244, 250, ${(alpha * 0.85).toFixed(3)})`
          : `rgba(126, 148, 166, ${(alpha * 0.55).toFixed(3)})`
        ctx.fill()
      }

      if (!reduced) {
        relaxDrift()
      }

      // 2. Draw organic accumulated snowbank along the composer's top edge
      let sumSnow = 0
      for (let i = 0; i < bins; i++) sumSnow += drift[i]
      const avgSnow = sumSnow / bins

      if (avgSnow > 0.08) {
        ctx.beginPath()
        ctx.moveTo(CORNER_INSET, FALL_BAND_HEIGHT + 1)
        for (let i = 0; i < bins; i++) {
          const x = i * BIN_PX
          if (x < CORNER_INSET || x > width - CORNER_INSET) continue
          const y = FALL_BAND_HEIGHT - drift[i]
          const nextIdx = Math.min(bins - 1, i + 1)
          const nx = Math.min(width - CORNER_INSET, nextIdx * BIN_PX)
          const ny = FALL_BAND_HEIGHT - drift[nextIdx]
          ctx.quadraticCurveTo(x, y, (x + nx) * 0.5, (y + ny) * 0.5)
        }
        ctx.lineTo(width - CORNER_INSET, FALL_BAND_HEIGHT + 1)
        ctx.closePath()

        const grad = ctx.createLinearGradient(0, FALL_BAND_HEIGHT - MAX_SNOW_HEIGHT, 0, FALL_BAND_HEIGHT + 2)
        if (isDark) {
          grad.addColorStop(0, "rgba(244, 249, 253, 0.94)")
          grad.addColorStop(0.65, "rgba(214, 226, 236, 0.84)")
          grad.addColorStop(1, "rgba(182, 198, 210, 0.35)")
        } else {
          grad.addColorStop(0, "rgba(255, 255, 255, 0.96)")
          grad.addColorStop(0.7, "rgba(218, 229, 238, 0.92)")
          grad.addColorStop(1, "rgba(154, 174, 190, 0.36)")
        }
        ctx.fillStyle = grad
        ctx.fill()

        // Delicate rim highlight along the snow crest
        ctx.strokeStyle = isDark
          ? "rgba(255, 255, 255, 0.45)"
          : "rgba(136, 158, 176, 0.42)"
        ctx.lineWidth = 0.85
        ctx.stroke()
      }

      // 3. Update & draw jumping snow particles kicked up by typing
      for (let i = bursts.length - 1; i >= 0; i--) {
        const b = bursts[i]
        b.life += 1
        if (b.life >= b.maxLife) {
          bursts.splice(i, 1)
          continue
        }
        b.x += b.vx
        b.y += b.vy
        b.vy += 0.115 // crisp light snow gravity
        b.vx *= 0.985

        const t = 1 - b.life / b.maxLife
        const alpha = Math.pow(t, 0.75)
        ctx.beginPath()
        ctx.arc(b.x, b.y, b.r * (0.65 + 0.35 * t), 0, Math.PI * 2)
        ctx.fillStyle = isDark
          ? `rgba(248, 252, 255, ${(alpha * 0.95).toFixed(3)})`
          : `rgba(116, 142, 162, ${(alpha * 0.78).toFixed(3)})`
        ctx.fill()
      }

      // 4. Modulate subtle corner frost opacity gently with snowbank level (thaws as you type!)
      if (frostRef.current) {
        const frostNorm = Math.min(1, avgSnow / 3.8)
        const baseFrost = isDark ? 0.22 : 0.16
        frostRef.current.style.opacity = (frostNorm * baseFrost).toFixed(3)
      }

      ctx.restore()
    }

    const start = performance.now()
    const tick = (now: number) => {
      if (disposed) return
      if (visible && (typeof document === "undefined" || !document.hidden)) {
        drawFrame((now - start) / 1000)
      }
      if (!reduced) {
        rafId = requestAnimationFrame(tick)
      }
    }

    if (reduced) {
      drawFrame(0)
    } else {
      rafId = requestAnimationFrame(tick)
    }

    return () => {
      disposed = true
      cancelAnimationFrame(rafId)
      host.removeEventListener("input", onInput)
      host.removeEventListener("keydown", onKeyDown)
      themeObs?.disconnect()
      resizeObs?.disconnect()
      visObs?.disconnect()
    }
  }, [])

  return (
    <div ref={anchorRef} aria-hidden="true" className="pointer-events-none absolute inset-0">
      {/* Snowfall + live 1D heightmap snowbank + typing snow bursts floating above composer top rim */}
      <canvas
        ref={canvasRef}
        className="pointer-events-none absolute right-0 left-0 z-10 block w-full"
        style={{
          top: `-${FALL_BAND_HEIGHT}px`,
          height: `${CANVAS_HEIGHT}px`,
        }}
      />

      {/* Delicate crystalline frost veins clinging inside top-right & bottom-right corners */}
      <div
        ref={frostRef}
        className="pointer-events-none absolute inset-0 overflow-hidden rounded-[22px] transition-opacity duration-500"
        style={{ opacity: 0.16 }}
      >
        <svg
          viewBox="0 0 600 120"
          preserveAspectRatio="none"
          className="h-full w-full text-slate-400 dark:text-slate-100"
        >
          <defs>
            <radialGradient id={`${uid}-tr`} cx="98%" cy="10%" r="34%">
              <stop offset="0%" stopColor="currentColor" stopOpacity="0.65" />
              <stop offset="55%" stopColor="currentColor" stopOpacity="0.16" />
              <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
            </radialGradient>
            <radialGradient id={`${uid}-br`} cx="98%" cy="94%" r="28%">
              <stop offset="0%" stopColor="currentColor" stopOpacity="0.45" />
              <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
            </radialGradient>
            <radialGradient id={`${uid}-tl`} cx="2%" cy="10%" r="22%">
              <stop offset="0%" stopColor="currentColor" stopOpacity="0.34" />
              <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
            </radialGradient>
          </defs>
          <rect width="600" height="120" fill={`url(#${uid}-tr)`} />
          <rect width="600" height="120" fill={`url(#${uid}-br)`} />
          <rect width="600" height="120" fill={`url(#${uid}-tl)`} />
          {/* Fine crystalline frost filaments on right rim */}
          <g stroke="currentColor" strokeOpacity="0.32" strokeWidth="0.6" fill="none">
            <path d="M598 8 L576 24 M584 18 L580 34 M588 15 L566 16" />
            <path d="M596 32 L572 48 M582 41 L570 40 M586 38 L584 56" />
            <path d="M598 102 L578 88 M586 94 L574 98 M588 92 L586 78" />
            <path d="M2 10 L20 22 M12 16 L16 30" />
          </g>
        </svg>
      </div>
    </div>
  )
}
