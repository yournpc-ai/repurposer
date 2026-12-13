import { motion, useScroll, useSpring, useTransform } from "motion/react"
import { useRef, type ReactNode, type RefObject } from "react"
import { useReducedMotion } from "../motion"

// A short, critically damped settle keeps rapid trackpad swipes legible.
const spring = { stiffness: 205, damping: 29, restDelta: .001 }

export function useEdgeReveal(slot: RefObject<HTMLElement | null>, distance: number, column: number, artwork = false) {
  const reduce = useReducedMotion()
  // Measure the stationary slot. Short rows should be fully readable before
  // they clear the viewport edge, even on a tall screen or after expanding.
  const { scrollYProgress } = useScroll({
    target: slot,
    offset: artwork ? ["start end", "end 52px"] : ["start end", "0.65 end", "0.35 52px", "end 52px"],
  })
  const stagger = column * .026
  const stops = artwork
    ? [stagger, .2 + stagger, .78 - stagger, .98 - stagger]
    : [stagger, 1 / 3 + stagger, 2 / 3 - stagger, 1 - stagger]
  const fade = useTransform(scrollYProgress, stops, [0, 1, 1, 0])
  const slide = useTransform(scrollYProgress, stops, [distance, 0, 0, -distance])
  const opacity = useSpring(fade, spring)
  const y = useSpring(slide, spring)
  return reduce ? undefined : { opacity, y }
}

export function ScrollReveal({ children, className, distance = 22, column = 0 }: {
  children: ReactNode
  className?: string
  distance?: number
  column?: number
}) {
  const slot = useRef<HTMLDivElement>(null)
  const style = useEdgeReveal(slot, distance, column)
  return (
    <div ref={slot} className={className}>
      <motion.div className="lv2-reveal" style={style}>{children}</motion.div>
    </div>
  )
}
