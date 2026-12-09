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
const MAX_SNOW_HEIGHT = 4.8
const CORNER_INSET = 18
/** Maximum height delta between adjacent 4px bins before snow gently avalanches (preserves bumpy micro-relief!) */
const ANGLE_OF_REPOSE = 1.45

function readDocumentDark(): boolean {
  if (typeof document === "undefined") return true
  const el = document.documentElement
  return el.classList.contains("dark") || el.getAttribute("data-theme") === "dark"
}

function readReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches
}

/** Deterministic bin hash (0..1) so thin snow retains organic crystalline unevenness */
function hashBin(i: number): number {
  const x = Math.sin(i * 127.1 + 311.7) * 43758.5453123
  return x - Math.floor(x)
}

// Fixed grains taper into the glass from each corner. One SVG path keeps the texture still.
const frostGrains = Array.from({ length: 280 }, (_, i) => {
  const angle = hashBin(i * 4) * Math.PI / 2
  const distance = hashBin(i * 4 + 1)
  const x = Math.cos(angle) * distance * 118
  const y = Math.sin(angle) * distance * 62
  const size = 0.45 + hashBin(i * 4 + 2) * (1.1 - distance * 0.8)
  return `M${x.toFixed(1)} ${y.toFixed(1)}l${size.toFixed(2)} -0.3v${size.toFixed(2)}z`
}).join(" ")

// Cache the soft edges at high resolution so each frame only scales and rotates a sprite.
function daylightSprite(crystal: boolean) {
  const sprite = document.createElement("canvas")
  sprite.width = sprite.height = 64
  const brush = sprite.getContext("2d")
  if (!brush) return sprite
  brush.translate(32, 32)
  if (!crystal) {
    const powder = brush.createRadialGradient(-3, -6, 0, 0, 0, 28)
    powder.addColorStop(0, "#bfd5e8")
    powder.addColorStop(0.48, "#b3cde2")
    powder.addColorStop(0.68, "rgba(174, 201, 222, 0.65)")
    powder.addColorStop(1, "rgba(151, 184, 211, 0)")
    brush.fillStyle = powder
    brush.fillRect(-32, -32, 64, 64)
    return sprite
  }

  brush.lineCap = "round"
  for (let arm = 0; arm < 6; arm++) {
    brush.moveTo(0, 0)
    brush.lineTo(0, -20)
    brush.moveTo(-5, -15)
    brush.lineTo(0, -10)
    brush.lineTo(5, -15)
    brush.rotate(Math.PI / 3)
  }
  brush.shadowColor = "rgba(61, 111, 160, 0.3)"
  brush.shadowBlur = 7
  brush.shadowOffsetY = 3
  brush.strokeStyle = "#94b4d0"
  brush.lineWidth = 6
  brush.stroke()
  brush.shadowColor = "transparent"
  brush.strokeStyle = "#fff"
  brush.lineWidth = 2.5
  brush.stroke()
  return sprite
}

/**
 * Lightweight Canvas2D snowfall + 1D snowbank accumulation + typing snow-burst overlay
 * for HomeComposer and ThreadComposer.
 * - Zero backdrop-filter (preserves MentionPicker blur contract)
 * - Zero React re-renders per frame or keystroke
 * - Typing randomly shakes and clears snow across the ENTIRE composer rim (not just the left edge)
 * - Angle-of-repose physics & per-bin micro-relief keep even thin snow organically uneven and patchy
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
    let microRelief = new Float32Array(bins)

    const flakes: Flake[] = []
    const bursts: BurstParticle[] = []

    function cornerEnvelope(x: number, totalW: number): number {
      const leftDist = x - CORNER_INSET
      const rightDist = totalW - CORNER_INSET - x
      const d = Math.min(leftDist, rightDist)
      if (d <= 0) return 0
      if (d >= 26) return 1
      const t = d / 26
      return t * t * (3 - 2 * t)
    }

    /** Build irregular multi-frequency per-bin micro-relief so thin snow never looks flat */
    function buildMicroRelief(count: number) {
      const arr = new Float32Array(count)
      for (let i = 0; i < count; i++) {
        const wave =
          0.5 +
          0.22 * Math.sin(i * 0.37 + 0.6) +
          0.16 * Math.cos(i * 0.93 + 2.1) +
          0.12 * Math.sin(i * 1.87 + 4.0)
        const grit = (hashBin(i) - 0.5) * 0.42
        arr[i] = Math.max(0.32, Math.min(1.55, wave + 0.48 + grit))
      }
      return arr
    }

    function initDrift(count: number, relief: Float32Array<ArrayBuffer>, preserve?: Float32Array<ArrayBuffer>) {
      const next = new Float32Array(count)
      if (preserve && preserve.length > 0) {
        for (let i = 0; i < count; i++) {
          const srcIdx = Math.min(preserve.length - 1, Math.floor((i / count) * preserve.length))
          next[i] = preserve[srcIdx]
        }
        return next
      }
      // Pre-seed an uneven, organically undulating thin winter snow crust along the top rim
      for (let i = 0; i < count; i++) {
        const x = i * BIN_PX
        const edgeMask = cornerEnvelope(x, width)
        const macroMound =
          1.65 +
          Math.sin(i * 0.14 + 0.5) * 0.65 +
          Math.cos(i * 0.41 + 1.9) * 0.52 +
          Math.sin(i * 0.89 + 0.2) * 0.52
        const textured = macroMound * (0.68 + 0.38 * relief[i])
        next[i] = Math.max(0, textured * edgeMask)
      }
      return next
    }

    function spawnFlake(randomY: boolean): Flake {
      // Near flakes catch more light and settle a little faster (CSS pixels per second).
      const depth = Math.random()
      return {
        x: Math.random() * width,
        y: randomY ? Math.random() * FALL_BAND_HEIGHT : -4 - Math.random() * 28,
        r: 0.55 + depth * 1.05,
        vy: 6 + depth * 12,
        vx: (Math.random() - 0.5) * 4,
        phase: Math.random() * Math.PI * 2,
        alpha: 0.52 + depth * 0.36 + Math.random() * 0.12,
      }
    }

    function syncFlakeCount() {
      const target = Math.max(18, Math.min(55, Math.round(width / 15)))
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
        microRelief = buildMicroRelief(nextBins)
        drift = initDrift(nextBins, microRelief, drift)
        bins = nextBins
      }
      syncFlakeCount()
    }

    microRelief = buildMicroRelief(bins)
    drift = initDrift(bins, microRelief)
    resize()

    /** Pick a random X along the full rim, weighted toward positions that currently hold snow */
    function pickRandomSnowBin(): number {
      const minBin = Math.max(0, Math.ceil(CORNER_INSET / BIN_PX))
      const maxBin = Math.min(bins - 1, Math.floor((width - CORNER_INSET) / BIN_PX))
      if (maxBin <= minBin) return minBin

      let totalWeight = 0
      for (let i = minBin; i <= maxBin; i++) {
        // Non-zero base weight keeps light snow puffs alive even when nearly cleared
        totalWeight += drift[i] * 1.6 + 0.08
      }
      let r = Math.random() * totalWeight
      for (let i = minBin; i <= maxBin; i++) {
        r -= drift[i] * 1.6 + 0.08
        if (r <= 0) return i
      }
      return minBin + Math.floor(Math.random() * (maxBin - minBin + 1))
    }

    /**
     * Shake and randomly clear snow across the ENTIRE composer rim on each keystroke,
     * leaving irregular bumpy micro-peaks instead of flattening or clearing only the left edge.
     */
    function shakeWholeRim(pockets: number, pocketClear: number, globalJitter: number, totalParticles: number) {
      if (reduced) return

      // 1. Non-uniform micro-erosion across the whole rim (varies bin-by-bin so thin snow stays ragged)
      for (let i = 0; i < bins; i++) {
        if (drift[i] <= 0.01) continue
        const unevenLoss = globalJitter * (0.35 + Math.random() * 1.35)
        drift[i] = Math.max(0, drift[i] - drift[i] * unevenLoss)
      }

      // 2. Carve randomized pockets scattered across the entire width + launch jumping particles
      const particlesPerPocket = Math.max(2, Math.ceil(totalParticles / Math.max(1, pockets)))
      for (let p = 0; p < pockets; p++) {
        const centerBin = pickRandomSnowBin()
        const centerX = centerBin * BIN_PX
        const radiusPx = 22 + Math.random() * 34
        const radiusBins = Math.max(3, Math.ceil(radiusPx / BIN_PX))

        let removedSum = 0
        for (let i = Math.max(0, centerBin - radiusBins); i <= Math.min(bins - 1, centerBin + radiusBins); i++) {
          const dist = Math.abs(i - centerBin) / radiusBins
          const falloff = Math.exp(-dist * dist * 2.2)
          // Random per-bin grain factor keeps carved edge organically jagged
          const localFactor = pocketClear * falloff * (0.6 + Math.random() * 0.8)
          const removed = drift[i] * localFactor
          drift[i] = Math.max(0, drift[i] - removed)
          removedSum += removed
        }

        const spawnCount =
          removedSum > 0.12 ? particlesPerPocket : Math.max(1, Math.floor(particlesPerPocket * 0.45))
        for (let k = 0; k < spawnCount; k++) {
          const offsetX = (Math.random() - 0.5) * radiusPx * 1.3
          const px = Math.max(CORNER_INSET, Math.min(width - CORNER_INSET, centerX + offsetX))
          const bIdx = Math.min(bins - 1, Math.max(0, Math.floor(px / BIN_PX)))
          const surfaceY = FALL_BAND_HEIGHT - Math.max(0.8, drift[bIdx])
          bursts.push({
            x: px,
            y: surfaceY,
            vx: (Math.random() - 0.5) * 3.0 + (offsetX / Math.max(1, radiusPx)) * 1.0,
            vy: -(1.25 + Math.random() * 2.55),
            r: 0.85 + Math.random() * 1.45,
            life: 0,
            maxLife: 22 + Math.random() * 24,
          })
        }
      }

      if (bursts.length > 150) {
        bursts.splice(0, bursts.length - 150)
      }
    }

    const onInput = () => {
      // 3 random pockets across the whole rim per character typed -> even, organic full-width clearing
      shakeWholeRim(3, 0.22, 0.032, 9)
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === "Enter" && !e.shiftKey) {
        // Gentle celebratory snow puff across the whole rim on send
        shakeWholeRim(6, 0.44, 0.16, 26)
        return
      }
      if (e.key === "Backspace" || e.key === "Delete") {
        shakeWholeRim(2, 0.16, 0.022, 6)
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
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => {
            resize()
            if (reduced) drawFrame(0)
          }) : null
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

    /**
     * Angle-of-repose relaxation: only transfers snow when a steep spike exceeds ANGLE_OF_REPOSE,
     * preserving natural irregular bumps and fine unevenness even when snow is very thin!
     */
    function relaxSteepSpikes() {
      for (let i = 1; i < bins - 1; i++) {
        const diffL = drift[i] - drift[i - 1]
        if (diffL > ANGLE_OF_REPOSE) {
          const shift = (diffL - ANGLE_OF_REPOSE) * 0.22
          drift[i] -= shift
          drift[i - 1] += shift
        }
        const diffR = drift[i] - drift[i + 1]
        if (diffR > ANGLE_OF_REPOSE) {
          const shift = (diffR - ANGLE_OF_REPOSE) * 0.22
          drift[i] -= shift
          drift[i + 1] += shift
        }
      }
    }

    let powder: HTMLCanvasElement | undefined
    let crystal: HTMLCanvasElement | undefined

    function paintFlake(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, alpha: number, darkColor = "#fff", rotation?: number) {
      ctx.globalAlpha = alpha
      if (isDark) {
        ctx.beginPath()
        ctx.arc(x, y, r, 0, Math.PI * 2)
        ctx.fillStyle = darkColor
        ctx.fill()
      } else if (rotation !== undefined && r > 1.4) {
        const size = r * 9
        ctx.save()
        ctx.translate(x, y)
        ctx.rotate(rotation)
        crystal ??= daylightSprite(true)
        ctx.drawImage(crystal, -size / 2, -size / 2, size, size)
        ctx.restore()
      } else {
        const size = r * 4.6
        powder ??= daylightSprite(false)
        ctx.drawImage(powder, x - size / 2, y - size / 2, size, size)
      }
      ctx.globalAlpha = 1
    }

    function drawFrame(timeSec: number, elapsed = 0) {
      const ctx = canvas!.getContext("2d")
      if (!ctx) return

      ctx.save()
      ctx.scale(dpr, dpr)
      ctx.clearRect(0, 0, width, CANVAS_HEIGHT)

      // 1. Update & draw falling snowflakes
      for (let i = 0; i < flakes.length; i++) {
        const f = flakes[i]
        if (!reduced) {
          f.y += f.vy * elapsed
          f.x += (f.vx + Math.sin(timeSec * 0.55 + f.phase) * 4) * elapsed
          if (f.x < -4) f.x = width + 4
          if (f.x > width + 4) f.x = -4
        }

        const binIdx = Math.min(bins - 1, Math.max(0, Math.floor(f.x / BIN_PX)))
        const snowSurfaceY = FALL_BAND_HEIGHT - drift[binIdx]

        if (!reduced && f.y >= snowSurfaceY) {
          const env = cornerEnvelope(f.x, width)
          if (env > 0.05) {
            // Multiply by per-bin microRelief so even fresh thin accumulation builds uneven tufts
            const deposit = (0.32 + f.r * 0.19) * env * (0.62 + 0.48 * microRelief[binIdx])
            const cap = MAX_SNOW_HEIGHT * env * (0.76 + 0.24 * microRelief[binIdx])
            drift[binIdx] = Math.min(cap, drift[binIdx] + deposit)
            if (binIdx > 0) {
              const envL = cornerEnvelope((binIdx - 1) * BIN_PX, width)
              drift[binIdx - 1] = Math.min(
                MAX_SNOW_HEIGHT * envL,
                drift[binIdx - 1] + deposit * 0.34,
              )
            }
            if (binIdx < bins - 1) {
              const envR = cornerEnvelope((binIdx + 1) * BIN_PX, width)
              drift[binIdx + 1] = Math.min(
                MAX_SNOW_HEIGHT * envR,
                drift[binIdx + 1] + deposit * 0.34,
              )
            }
          }
          flakes[i] = spawnFlake(false)
          continue
        }

        const topFade = Math.min(1, Math.max(0, f.y / 24))
        const edgeFade = isDark ? 1 : Math.min(1, Math.max(0, Math.min(f.x, width - f.x) / 12))
        const alpha = f.alpha * topFade * edgeFade
        if (alpha <= 0.01) continue

        paintFlake(ctx, f.x, f.y, f.r, alpha, "#fff", f.phase + timeSec * 0.22)
      }

      if (!reduced) {
        relaxSteepSpikes()
      }

      // 2. Draw organic uneven snowbank patches (breaks into natural tufts when thin!)
      let sumSnow = 0
      for (let i = 0; i < bins; i++) sumSnow += drift[i]
      const avgSnow = sumSnow / bins

      if (avgSnow > 0.04) {
        const grad = ctx.createLinearGradient(0, FALL_BAND_HEIGHT - MAX_SNOW_HEIGHT, 0, FALL_BAND_HEIGHT + 2)
        ctx.save()
        if (isDark) {
          grad.addColorStop(0, "rgb(255, 255, 255)")
          grad.addColorStop(0.72, "rgb(244, 248, 252)")
          grad.addColorStop(1, "rgba(184, 204, 222, 0.82)")
        } else {
          grad.addColorStop(0, "#fff")
          grad.addColorStop(0.62, "#f9fcff")
          grad.addColorStop(1, "#ccdeed")
          ctx.shadowColor = "rgba(70, 119, 166, 0.35)"
          ctx.shadowBlur = 2 * dpr
          ctx.shadowOffsetY = 0.4 * dpr
        }
        ctx.fillStyle = grad
        ctx.strokeStyle = "rgba(255, 255, 255, 0.44)"
        ctx.lineWidth = 0.85

        const minBin = Math.max(0, Math.ceil(CORNER_INSET / BIN_PX))
        const maxBin = Math.min(bins - 1, Math.floor((width - CORNER_INSET) / BIN_PX))

        // Render contiguous non-empty snow runs so thin patches separate organically
        let i = minBin
        while (i <= maxBin) {
          while (i <= maxBin && drift[i] < 0.16) i++
          if (i > maxBin) break
          const runStart = i
          while (i <= maxBin && drift[i] >= 0.16) i++
          const runEnd = i - 1

          const startX = Math.max(CORNER_INSET, (runStart - 0.5) * BIN_PX)
          const endX = Math.min(width - CORNER_INSET, (runEnd + 0.5) * BIN_PX)

          ctx.beginPath()
          ctx.moveTo(startX, FALL_BAND_HEIGHT + 1)
          for (let j = runStart; j <= runEnd; j++) {
            const x = j * BIN_PX
            // Subtle micro-crest modulation keeps even low 0.4–2px drifts delicately ragged
            const crestH = drift[j] * (0.84 + 0.28 * microRelief[j])
            const y = FALL_BAND_HEIGHT - crestH
            if (j === runStart) {
              ctx.quadraticCurveTo(startX, FALL_BAND_HEIGHT - crestH * 0.45, x, y)
            } else {
              const prevX = (j - 1) * BIN_PX
              const prevH = drift[j - 1] * (0.84 + 0.28 * microRelief[j - 1])
              const prevY = FALL_BAND_HEIGHT - prevH
              ctx.quadraticCurveTo(prevX, prevY, (prevX + x) * 0.5, (prevY + y) * 0.5)
            }
          }
          const lastX = runEnd * BIN_PX
          const lastH = drift[runEnd] * (0.84 + 0.28 * microRelief[runEnd])
          ctx.quadraticCurveTo(lastX, FALL_BAND_HEIGHT - lastH, endX, FALL_BAND_HEIGHT + 1)
          ctx.closePath()
          ctx.fill()
          if (isDark) ctx.stroke()
        }
        ctx.restore()
      }

      // 3. Update & draw jumping snow particles kicked up across the rim by typing
      for (let i = bursts.length - 1; i >= 0; i--) {
        const b = bursts[i]
        b.life += 1
        if (b.life >= b.maxLife) {
          bursts.splice(i, 1)
          continue
        }
        b.x += b.vx
        b.y += b.vy
        b.vy += 0.115
        b.vx *= 0.985

        const t = 1 - b.life / b.maxLife
        const alpha = Math.pow(t, 0.75)
        paintFlake(ctx, b.x, b.y, b.r * (0.65 + 0.35 * t), alpha * 0.95, "#f8fcff")
      }

      // 4. Modulate subtle corner frost opacity gently with snowbank level
      if (frostRef.current) {
        const frostNorm = Math.min(1, avgSnow / 2.5)
        const baseFrost = isDark ? 0.55 : 0.47
        frostRef.current.style.opacity = (frostNorm * baseFrost).toFixed(3)
      }

      ctx.restore()
    }

    const start = performance.now()
    let previousFrame = start
    const tick = (now: number) => {
      if (disposed) return
      const elapsed = Math.max(0, Math.min((now - previousFrame) / 1000, 0.05))
      previousFrame = now
      if (visible && (typeof document === "undefined" || !document.hidden)) {
        drawFrame((now - start) / 1000, elapsed)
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
    <div ref={anchorRef} aria-hidden="true" className="pointer-events-none absolute inset-0 mix-blend-multiply dark:mix-blend-normal">
      <div
        className="absolute inset-x-0 bottom-full h-16 dark:hidden"
        style={{ background: "radial-gradient(ellipse at 50% 100%, rgb(159 201 236 / 24%), transparent 72%)" }}
      />
      {/* Snowfall + live 1D heightmap snowbank + typing snow bursts floating above composer top rim */}
      <canvas
        ref={canvasRef}
        className="pointer-events-none absolute right-0 left-0 z-10 block w-full"
        style={{
          top: `-${FALL_BAND_HEIGHT}px`,
          height: `${CANVAS_HEIGHT}px`,
        }}
      />

      {/* Delicate crystalline frost veins clinging inside the composer corners */}
      <div
        ref={frostRef}
        className="pointer-events-none absolute inset-0 overflow-hidden rounded-[22px] transition-opacity duration-500"
        style={{ opacity: 0.16 }}
      >
        <svg
          viewBox="0 0 600 120"
          preserveAspectRatio="none"
          className="h-full w-full text-[#87afd2] dark:text-slate-100"
        >
          <defs>
            <g id={`${uid}-crystals`} fill="currentColor">
              <path d={frostGrains} />
              <path fill="none" stroke="currentColor" strokeWidth=".55" strokeOpacity=".72"
                d="M3 2l28 21m-13-10 5 11m-9-14 12 2m-2 6 12-1M0 19l16 8m-7-4 2 7M19 0l14 14m-7-8 9 2m-4 3 1 6" />
            </g>
            <radialGradient id={`${uid}-tr`} cx="98%" cy="5%" r="22%">
              <stop offset="0%" stopColor="currentColor" stopOpacity="0.38" />
              <stop offset="55%" stopColor="currentColor" stopOpacity="0.16" />
              <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
            </radialGradient>
            <radialGradient id={`${uid}-br`} cx="98%" cy="94%" r="28%">
              <stop offset="0%" stopColor="currentColor" stopOpacity="0.19" />
              <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
            </radialGradient>
            <radialGradient id={`${uid}-tl`} cx="2%" cy="98%" r="22%">
              <stop offset="0%" stopColor="currentColor" stopOpacity="0.34" />
              <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
            </radialGradient>
          </defs>
          <rect width="600" height="120" fill={`url(#${uid}-tr)`} />
          <rect width="600" height="120" fill={`url(#${uid}-br)`} />
          <rect width="600" height="120" fill={`url(#${uid}-tl)`} />
          <use href={`#${uid}-crystals`} transform="translate(600 0) scale(-1 1)" />
          <use href={`#${uid}-crystals`} transform="translate(0 120) scale(.7 -.7)" opacity=".85" />
        </svg>
      </div>
    </div>
  )
}
