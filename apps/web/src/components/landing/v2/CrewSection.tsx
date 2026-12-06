import { useRef, type PointerEvent } from "react"

import { cn } from "@/lib/utils"
import { useReducedMotion } from "../motion"
import { useLandingCreate } from "../useLandingCreate"
import { useLandingV2Copy, type CrewIconId } from "./copy"
import { RackFocusReveal } from "./scroll-motion"

/**
 * 11×11 luminous LED dot-matrix glyph bitmaps for each Rookie Crew hardware module.
 * Each "#" lights up a crisp glowing micro-LED inside the recessed obsidian OLED screen.
 */
const LED_MATRICES: Record<CrewIconId, readonly string[]> = {
  director: [
    ".##.##.##..",
    "##.##.##.##",
    "...........",
    "###########",
    "#.........#",
    "#...##....#",
    "#...####..#",
    "#...##....#",
    "#.........#",
    "###########",
    "...........",
  ],
  compositor: [
    "###.....###",
    "#.........#",
    "#...###...#",
    "...#####...",
    "...#####...",
    "....###....",
    "..#######..",
    ".#########.",
    "#.##...##.#",
    "#.........#",
    "###.....###",
  ],
  keyframes: [
    "........#..",
    ".......###.",
    "......#####",
    ".....##.#..",
    "....##.....",
    "....#......",
    "...##......",
    "..#.##.....",
    ".#####.....",
    "..###......",
    "...#.......",
  ],
  typography: [
    "...........",
    ".#########.",
    ".#########.",
    "....###....",
    "....###....",
    "....###....",
    "....###....",
    "....###....",
    "....###....",
    "..#######..",
    "...........",
  ],
  sound: [
    ".....#.....",
    ".....#.....",
    "...#.#.#...",
    "...#.#.#...",
    ".#.#.#.#.#.",
    ".#.#.#.#.#.",
    ".#.#.#.#.#.",
    ".#.#.#.#.#.",
    ".#.#.#.#.#.",
    "...#.#.#...",
    ".....#.....",
  ],
  qa: [
    "###.....###",
    "#.........#",
    "#........##",
    "........##.",
    ".......##..",
    ".##...##...",
    "..##.##....",
    "...###.....",
    "#...#.....#",
    "#.........#",
    "###.....###",
  ],
}

const BADGE_PALETTE: Record<
  CrewIconId,
  {
    faceTop: string
    faceBottom: string
    rimLight: string
    extrude: string
    ledGlow: string
    ledCore: string
  }
> = {
  director: {
    faceTop: "#27b1e6",
    faceBottom: "#0f7ab0",
    rimLight: "rgba(255,255,255,0.42)",
    extrude: "#094e73",
    ledGlow: "#7dd3fc",
    ledCore: "#f0fdff",
  },
  compositor: {
    faceTop: "#2f6af0",
    faceBottom: "#1943b3",
    rimLight: "rgba(255,255,255,0.38)",
    extrude: "#0f2b78",
    ledGlow: "#93c5fd",
    ledCore: "#eff8ff",
  },
  keyframes: {
    faceTop: "#14b59e",
    faceBottom: "#0a7c6d",
    rimLight: "rgba(255,255,255,0.40)",
    extrude: "#065248",
    ledGlow: "#5eead4",
    ledCore: "#ecfeff",
  },
  typography: {
    faceTop: "#22bf5d",
    faceBottom: "#11873c",
    rimLight: "rgba(255,255,255,0.38)",
    extrude: "#0a5726",
    ledGlow: "#86efac",
    ledCore: "#f0fdf4",
  },
  sound: {
    faceTop: "#484c56",
    faceBottom: "#282b32",
    rimLight: "rgba(255,255,255,0.30)",
    extrude: "#15171c",
    ledGlow: "#bae6fd",
    ledCore: "#f4fcff",
  },
  qa: {
    faceTop: "#ee5a28",
    faceBottom: "#c43c12",
    rimLight: "rgba(255,255,255,0.42)",
    extrude: "#7d2308",
    ledGlow: "#7dd3fc",
    ledCore: "#eefcff",
  },
}

/**
 * Interactive 3D-rotating tactile hardware cartridge emblem:
 * - Physical silhouette with bottom mounting tab & 3 punch-through screw holes
 * - Recessed obsidian OLED glass with dynamic specular sweep + 11×11 glowing LED dot-matrix
 * - True perspective 3D rotateX/rotateY following pointer, plus gentle ambient 3D sway
 */
function CrewBadge({ id, index }: { id: CrewIconId; index: number }) {
  const stageRef = useRef<HTMLDivElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const reduce = useReducedMotion()
  const p = BADGE_PALETTE[id]
  const matrix = LED_MATRICES[id]

  function handlePointerMove(e: PointerEvent<HTMLDivElement>) {
    if (reduce) return
    const stage = stageRef.current
    const card = cardRef.current
    if (!stage || !card) return
    const rect = stage.getBoundingClientRect()
    const nx = ((e.clientX - rect.left) / rect.width - 0.5) * 2 // -1..1
    const ny = ((e.clientY - rect.top) / rect.height - 0.5) * 2 // -1..1
    const rotY = nx * 20
    const rotX = -ny * 20
    card.dataset.hovered = "true"
    card.style.setProperty("--rx", `${rotX.toFixed(2)}deg`)
    card.style.setProperty("--ry", `${rotY.toFixed(2)}deg`)
    card.style.setProperty("--gx", `${((nx + 1) * 50).toFixed(1)}%`)
    card.style.setProperty("--gy", `${((ny + 1) * 50).toFixed(1)}%`)
  }

  function handlePointerLeave() {
    const card = cardRef.current
    if (!card) return
    delete card.dataset.hovered
    card.style.setProperty("--rx", "0deg")
    card.style.setProperty("--ry", "0deg")
    card.style.setProperty("--gx", "50%")
    card.style.setProperty("--gy", "18%")
  }

  return (
    <div
      ref={stageRef}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      className="lv2-badge-stage relative flex aspect-square w-full items-center justify-center rounded-[8px] bg-[var(--lv2-well)] p-[10%] ring-1 ring-[var(--lv2-card-border)]"
    >
      <div
        ref={cardRef}
        className={cn(
          "lv2-badge-3d relative h-full w-full select-none",
          !reduce && "lv2-badge-3d--idle",
        )}
        style={{
          animationDelay: `${index * -0.9}s`,
        }}
      >
        {/* SVG Physical Cartridge Chassis with Bottom Tab & 3 True Punch-Through Mounting Holes */}
        <svg
          viewBox="0 0 120 126"
          fill="none"
          aria-hidden="true"
          className="h-full w-full overflow-visible drop-shadow-[0_14px_20px_rgba(0,0,0,0.34)]"
        >
          <defs>
            <linearGradient id={`lv2-chassis-${id}`} x1="60" y1="4" x2="60" y2="120" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor={p.faceTop} />
              <stop offset="100%" stopColor={p.faceBottom} />
            </linearGradient>

            {/* True punch-through holes mask so the tile surface peeks cleanly through */}
            <mask id={`lv2-holes-${id}`}>
              <rect x="0" y="0" width="120" height="126" fill="white" />
              <circle cx="19" cy="18" r="3.4" fill="black" />
              <circle cx="101" cy="18" r="3.4" fill="black" />
              <circle cx="60" cy="111.5" r="3.4" fill="black" />
            </mask>

            {/* Top curved glass reflection bar inside OLED screen */}
            <linearGradient id={`lv2-oled-sheen-${id}`} x1="60" y1="21" x2="60" y2="42" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#ffffff" stopOpacity="0.34" />
              <stop offset="55%" stopColor="#ffffff" stopOpacity="0.09" />
              <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
            </linearGradient>

            {/* Luminous LED bloom filter */}
            <filter id={`lv2-led-glow-${id}`} x="-35%" y="-35%" width="170%" height="170%">
              <feGaussianBlur stdDeviation="2.4" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          {/* 3D Extruded Back Lip (gives real physical thickness during 3D rotation) */}
          <path
            d="M19 9 H101 A11 11 0 0 1 112 20 V95 A11 11 0 0 1 101 106 H92 V114 A10 10 0 0 1 82 124 H38 A10 10 0 0 1 28 114 V106 H19 A11 11 0 0 1 8 95 V20 A11 11 0 0 1 19 9 Z"
            fill={p.extrude}
            mask={`url(#lv2-holes-${id})`}
          />

          {/* Main Matte Polycarbonate Hardware Face */}
          <path
            d="M19 5 H101 A11 11 0 0 1 112 16 V91 A11 11 0 0 1 101 102 H92 V110 A10 10 0 0 1 82 120 H38 A10 10 0 0 1 28 110 V102 H19 A11 11 0 0 1 8 91 V16 A11 11 0 0 1 19 5 Z"
            fill={`url(#lv2-chassis-${id})`}
            stroke={p.rimLight}
            strokeWidth="1"
            mask={`url(#lv2-holes-${id})`}
          />

          {/* Subtle bevel rims around the 3 mounting holes */}
          <circle cx="19" cy="18" r="3.9" stroke="rgba(0,0,0,0.34)" strokeWidth="1" />
          <circle cx="101" cy="18" r="3.9" stroke="rgba(0,0,0,0.34)" strokeWidth="1" />
          <circle cx="60" cy="111.5" r="3.9" stroke="rgba(0,0,0,0.34)" strokeWidth="1" />

          {/* Recessed Obsidian OLED Screen Well */}
          <rect
            x="23"
            y="19"
            width="74"
            height="74"
            rx="12"
            fill="#06080c"
            stroke="rgba(0,0,0,0.75)"
            strokeWidth="2"
          />

          {/* Subtle OLED Dot-Matrix Micro-Grid */}
          <g opacity="0.11">
            {Array.from({ length: 11 }).map((_, row) =>
              Array.from({ length: 11 }).map((__, col) => (
                <rect
                  key={`bg-${row}-${col}`}
                  x={31.2 + col * 5.3}
                  y={27.2 + row * 5.3}
                  width="3.6"
                  height="3.6"
                  rx="0.9"
                  fill="#94a3b8"
                />
              )),
            )}
          </g>

          {/* Curved Top Glass Specular Bar (matches hardware OLED lens glare) */}
          <rect
            x="26.5"
            y="21.5"
            width="67"
            height="14"
            rx="6"
            fill={`url(#lv2-oled-sheen-${id})`}
          />

          {/* Glowing 11×11 LED Dot-Matrix Icon */}
          <g filter={`url(#lv2-led-glow-${id})`}>
            {matrix.map((line, row) =>
              line.split("").map((ch, col) =>
                ch === "#" ? (
                  <g key={`led-${row}-${col}`}>
                    <rect
                      x={30.8 + col * 5.3}
                      y={26.8 + row * 5.3}
                      width="4.4"
                      height="4.4"
                      rx="1.2"
                      fill={p.ledGlow}
                      opacity="0.88"
                    />
                    <rect
                      x={31.7 + col * 5.3}
                      y={27.7 + row * 5.3}
                      width="2.6"
                      height="2.6"
                      rx="0.7"
                      fill={p.ledCore}
                    />
                  </g>
                ) : null,
              ),
            )}
          </g>
        </svg>

        {/* Dynamic pointer-driven specular glare layer across the 3D surface */}
        <div
          aria-hidden="true"
          className="lv2-badge-glare pointer-events-none absolute inset-[14%] rounded-[14%]"
        />
      </div>
    </div>
  )
}

/** Exact Devin Figure 2 staggered column placement on 6-col desktop grid */
const STAGGER_COLS = [
  "lg:col-start-1 lg:col-span-2",
  "lg:col-start-4 lg:col-span-2",
  "lg:col-start-2 lg:col-span-2",
  "lg:col-start-5 lg:col-span-2",
  "lg:col-start-1 lg:col-span-2",
  "lg:col-start-4 lg:col-span-2",
] as const

export function CrewSection() {
  const { copy } = useLandingV2Copy()
  const create = useLandingCreate()

  return (
    <section
      id="crew"
      aria-labelledby="lv2-crew-title"
      className="scroll-mt-20 py-14 lg:py-[72px]"
    >
      <div className="lv2-container">
        <div className="lv2-inner">
          {/* Header row: Two-tone H2 on left, dual pill CTAs on right */}
          <RackFocusReveal className="flex flex-col justify-between gap-6 lg:flex-row lg:items-center">
            <h2
              id="lv2-crew-title"
              className="max-w-[780px] font-display text-[30px] leading-[1.2] font-normal tracking-[-0.03em] md:text-[36px]"
            >
              <span className="block text-foreground">{copy.crew.titleLead}</span>
              <span className="block text-[var(--lv2-muted)]">{copy.crew.titleMuted}</span>
            </h2>

            <div className="flex shrink-0 flex-wrap items-center gap-[10px]">
              <button
                type="button"
                onClick={() => create()}
                className="inline-flex h-[42px] items-center justify-center rounded-full bg-foreground px-5 text-[16px] font-normal tracking-[-0.01em] text-background transition-opacity hover:opacity-88"
              >
                {copy.crew.primaryCta}
              </button>
              <a
                href="#films"
                className="inline-flex h-[42px] items-center justify-center rounded-full border border-[var(--lv2-card-border)] bg-[var(--lv2-card-bg)] px-5 text-[16px] font-normal tracking-[-0.01em] text-foreground transition-colors hover:bg-accent"
              >
                {copy.crew.secondaryCta}
              </a>
            </div>
          </RackFocusReveal>

          {/* 2×3 Staggered Grid (matches Devin's 6-column alternating column offsets) */}
          <div className="mt-12 grid grid-cols-1 gap-y-8 md:grid-cols-2 md:gap-x-8 lg:mt-14 lg:grid-cols-6 lg:gap-x-6 lg:gap-y-6">
            {copy.crew.roles.map((role, index) => (
              <RackFocusReveal
                key={role.id}
                delay={(index % 2) * 0.08}
                className={cn(
                  "group grid grid-cols-[108px_minmax(0,1fr)] items-start gap-5 sm:grid-cols-[136px_minmax(0,1fr)] lg:grid-cols-2 lg:gap-6",
                  STAGGER_COLS[index],
                )}
              >
                <CrewBadge id={role.id} index={index} />
                <div className="min-w-0 pt-0.5">
                  <h3 className="text-[15px] leading-[1.35] font-medium tracking-[-0.01em] text-foreground">
                    {role.title}
                  </h3>
                  <p className="mt-1.5 text-[14px] leading-[1.48] text-[var(--lv2-muted)]">
                    {role.description}
                  </p>
                </div>
              </RackFocusReveal>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}
