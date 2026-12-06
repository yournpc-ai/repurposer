import { motion, useScroll, useTransform } from "motion/react"
import { useRef, type PointerEvent, type ReactNode } from "react"

import { cn } from "@/lib/utils"
import { useReducedMotion } from "../motion"
import { AtmosphereBackdrop, type AtmosphereVariant } from "./AtmosphereBackdrop"

export const EDITORIAL_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1]

/**
 * Pointer-tracked 1px ice-cyan optical spotlight border + subtle interior sheen.
 * Updates CSS custom properties directly on the DOM node (zero React re-renders).
 */
export function SpotlightSurface({
  className,
  children,
}: {
  className?: string
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const reduce = useReducedMotion()

  function handleMove(e: PointerEvent<HTMLDivElement>) {
    if (reduce) return
    const el = ref.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    el.style.setProperty("--mx", `${e.clientX - rect.left}px`)
    el.style.setProperty("--my", `${e.clientY - rect.top}px`)
    el.style.setProperty("--spot-alpha", "1")
  }

  function handleLeave() {
    const el = ref.current
    if (!el) return
    el.style.setProperty("--spot-alpha", "0")
  }

  return (
    <div
      ref={ref}
      onPointerMove={handleMove}
      onPointerLeave={handleLeave}
      className={cn("lv2-spotlight", className)}
    >
      {children}
    </div>
  )
}

/**
 * Cinema rack-focus reveal for section headings & editorial blocks.
 * Gently settles opacity + 4px defocus into crisp focus without bouncy jump.
 */
export function RackFocusReveal({
  className,
  delay = 0,
  children,
}: {
  className?: string
  delay?: number
  children: ReactNode
}) {
  const reduce = useReducedMotion()
  if (reduce) {
    return <div className={className}>{children}</div>
  }

  return (
    <motion.div
      className={className}
      initial={{ opacity: 0, y: 12, filter: "blur(4px)" }}
      whileInView={{ opacity: 1, y: 0, filter: "blur(0px)" }}
      viewport={{ once: true, amount: 0.25 }}
      transition={{ duration: 0.68, delay, ease: EDITORIAL_EASE }}
    >
      {children}
    </motion.div>
  )
}

/**
 * Dual-layer scroll-linked depth wrapper for Bento & Workflow visual cards.
 * - Background optical wash shifts softly downward (-12px -> +12px) while overscaled
 * - Foreground floating overlays can pass `render({ floatY })` for counter-depth suspension
 */
export function DepthParallaxStage({
  stageClassName,
  variant = "orb",
  className,
  spotlight = true,
  children,
}: {
  stageClassName?: string
  variant?: AtmosphereVariant
  className?: string
  spotlight?: boolean
  children: (ctx: {
    floatY: ReturnType<typeof useTransform<number, number>>
    progress: ReturnType<typeof useScroll>["scrollYProgress"]
  }) => ReactNode
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const reduce = useReducedMotion()
  const { scrollYProgress } = useScroll({
    target: containerRef,
    offset: ["start end", "end start"],
  })

  const bgY = useTransform(scrollYProgress, [0, 1], reduce ? [0, 0] : [-14, 14])
  const floatY = useTransform(scrollYProgress, [0, 1], reduce ? [0, 0] : [11, -11])

  const inner = (
    <div ref={containerRef} className="relative aspect-[4/3] w-full overflow-hidden">
      {/* Overscaled parallax analog-grain atmospheric backdrop */}
      <motion.div
        aria-hidden="true"
        style={{ y: bgY }}
        className={cn("pointer-events-none absolute -inset-4", stageClassName)}
      >
        <AtmosphereBackdrop variant={variant} className="h-full w-full" />
      </motion.div>
      {/* Crisp interior UI layers */}
      <div className="relative z-10 h-full w-full">
        {children({ floatY, progress: scrollYProgress })}
      </div>
    </div>
  )

  if (!spotlight) {
    return <div className={cn("overflow-hidden rounded-[6px]", className)}>{inner}</div>
  }

  return (
    <SpotlightSurface className={cn("overflow-hidden rounded-[6px]", className)}>
      {inner}
    </SpotlightSurface>
  )
}
