import { cn } from "@/lib/utils"
import { useLandingCreate } from "../useLandingCreate"
import { useLandingV2Copy, type CrewIconId } from "./copy"

/**
 * Hardware-module style emblem inspired by Devin Bots' tactile badges,
 * tailored to Rookie's 6 professional video-editing disciplines.
 */
function CrewBadge({ id }: { id: CrewIconId }) {
  const palette: Record<
    CrewIconId,
    { bezel: string; edge: string; glow: string }
  > = {
    director: {
      bezel: "from-[#35b6eb] to-[#1a8bc2]",
      edge: "ring-[#1272a3]/45",
      glow: "#7dd3fc",
    },
    compositor: {
      bezel: "from-[#7364e6] to-[#5243c2]",
      edge: "ring-[#3e319e]/45",
      glow: "#c4b5fd",
    },
    keyframes: {
      bezel: "from-[#2f5ef2] to-[#1d42bd]",
      edge: "ring-[#143091]/45",
      glow: "#93c5fd",
    },
    typography: {
      bezel: "from-[#23c25e] to-[#159344]",
      edge: "ring-[#0f7333]/45",
      glow: "#86efac",
    },
    sound: {
      bezel: "from-[#4b4d54] to-[#2e3036]",
      edge: "ring-black/45",
      glow: "#e4e4e7",
    },
    qa: {
      bezel: "from-[#e3602b] to-[#b84418]",
      edge: "ring-[#8f320f]/45",
      glow: "#fdba74",
    },
  }

  const p = palette[id]

  return (
    <div className="flex aspect-square w-full items-center justify-center rounded-[4px] bg-[var(--lv2-well)] p-[14%]">
      <div
        className={cn(
          "relative flex aspect-square w-full items-center justify-center rounded-[20%] bg-gradient-to-b p-[13%] shadow-[0_8px_18px_-8px_rgba(0,0,0,0.35),inset_0_1px_0_rgba(255,255,255,0.4)] ring-1",
          p.bezel,
          p.edge,
        )}
      >
        {/* 4 corner micro-rivets */}
        <span
          aria-hidden="true"
          className="absolute top-[9%] left-[9%] size-[5.5%] rounded-full bg-black/35 shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]"
        />
        <span
          aria-hidden="true"
          className="absolute top-[9%] right-[9%] size-[5.5%] rounded-full bg-black/35 shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]"
        />
        <span
          aria-hidden="true"
          className="absolute bottom-[9%] left-[9%] size-[5.5%] rounded-full bg-black/35 shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]"
        />
        <span
          aria-hidden="true"
          className="absolute right-[9%] bottom-[9%] size-[5.5%] rounded-full bg-black/35 shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]"
        />

        {/* Dark glass inner screen with crisp luminescent vector glyph */}
        <div className="flex h-full w-full items-center justify-center rounded-[15%] bg-[#090a0d] shadow-[inset_0_2px_6px_rgba(0,0,0,0.85),0_1px_0_rgba(255,255,255,0.22)]">
          <svg
            viewBox="0 0 48 48"
            fill="none"
            className="h-[62%] w-[62%]"
            aria-hidden="true"
            style={{ filter: `drop-shadow(0 0 4px ${p.glow})` }}
          >
            {id === "director" && (
              <>
                <rect x="8" y="16" width="32" height="22" rx="3" stroke="#fff" strokeWidth="2.8" />
                <path d="M8 16L14 9H38L34 16" stroke="#fff" strokeWidth="2.8" strokeLinejoin="round" />
                <path d="M18 9L14 16M28 9L24 16" stroke="#fff" strokeWidth="2.4" />
                <path d="M21 24L29 27.5L21 31V24Z" fill="#fff" />
              </>
            )}
            {id === "compositor" && (
              <>
                <rect x="9" y="10" width="20" height="20" rx="3" stroke="#fff" strokeWidth="2.6" strokeDasharray="4 3" />
                <rect x="19" y="18" width="20" height="20" rx="3" fill="#090a0d" stroke="#fff" strokeWidth="2.8" />
                <circle cx="29" cy="25" r="3" stroke="#fff" strokeWidth="2.2" />
                <path d="M24 34C24.8 31.2 26.8 30 29 30C31.2 30 33.2 31.2 34 34" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" />
              </>
            )}
            {id === "keyframes" && (
              <>
                <path d="M10 34C18 34 20 14 38 14" stroke="#fff" strokeWidth="2.8" strokeLinecap="round" />
                <path d="M10 34H22M26 14H38" stroke="#fff" strokeWidth="1.8" strokeOpacity="0.55" />
                <rect x="7" y="31" width="6" height="6" transform="rotate(45 10 34)" fill="#fff" />
                <rect x="35" y="11" width="6" height="6" transform="rotate(45 38 14)" fill="#fff" />
                <circle cx="24" cy="24" r="3" fill="#fff" />
              </>
            )}
            {id === "typography" && (
              <>
                <path d="M11 35L19 13H22L30 35" stroke="#fff" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
                <path d="M14 27.5H27" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" />
                <path d="M32 23.5C35.5 23.5 38 25.4 38 29V35M38 29.5H34C32.2 29.5 31 30.6 31 32.2C31 33.9 32.2 35 34 35C35.8 35 37.3 34 38 32.6" stroke="#fff" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
              </>
            )}
            {id === "sound" && (
              <>
                <path d="M12 20V28M18 14V34M24 10V38M30 16V32M36 21V27" stroke="#fff" strokeWidth="3" strokeLinecap="round" />
              </>
            )}
            {id === "qa" && (
              <>
                <path d="M11 17V12C11 11.4 11.4 11 12 11H17M31 11H36C36.6 11 37 11.4 37 12V17M37 31V36C37 36.6 36.6 37 36 37H31M17 37H12C11.4 37 11 36.6 11 36V31" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" />
                <path d="M17.5 24.5L22 29L31 19.5" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
              </>
            )}
          </svg>
        </div>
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
          <div className="flex flex-col justify-between gap-6 lg:flex-row lg:items-center">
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
          </div>

          {/* 2×3 Staggered Grid (matches Devin's 6-column alternating column offsets) */}
          <div className="mt-12 grid grid-cols-1 gap-y-8 md:grid-cols-2 md:gap-x-8 lg:mt-14 lg:grid-cols-6 lg:gap-x-6 lg:gap-y-6">
            {copy.crew.roles.map((role, index) => (
              <div
                key={role.id}
                className={cn(
                  "grid grid-cols-[108px_minmax(0,1fr)] items-start gap-5 sm:grid-cols-[136px_minmax(0,1fr)] lg:grid-cols-2 lg:gap-6",
                  STAGGER_COLS[index],
                )}
              >
                <CrewBadge id={role.id} />
                <div className="min-w-0 pt-0.5">
                  <h3 className="text-[15px] leading-[1.35] font-medium tracking-[-0.01em] text-foreground">
                    {role.title}
                  </h3>
                  <p className="mt-1.5 text-[14px] leading-[1.48] text-[var(--lv2-muted)]">
                    {role.description}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}
