import { useEffect, useState } from "react"

import type { CrewIconId } from "./copy"

const FRAME_MS = 65
const FRAME_COUNT = 32
export const DISPLAY_CYCLE_MS = FRAME_MS * FRAME_COUNT

// A full turn of the cube is four identical quarter turns. Project only the
// three visible faces so the rear edges never shine through the front face.
function Cube({ phase }: { phase: number }) {
  const angle = ((phase + 0.5) % 1) * Math.PI / 2
  const x = 5 * Math.cos(angle)
  const z = 5 * Math.sin(angle)
  const top = [
    [x - z, -4 - (x + z) / 2],
    [x + z, -4 + (x - z) / 2],
    [z - x, -4 + (x + z) / 2],
    [-x - z, -4 - (x - z) / 2],
  ]
  const [back, right, front, left] = top.map(([u, v]) => [u.toFixed(2), v.toFixed(2)].join(","))
  return (
    <path
      d={`M${back} L${right} ${front} ${left} Z M${left} v8 l${2 * z} ${z} ${2 * x} ${-x} v-8 M${front} v8`}
      strokeWidth="1.25"
    />
  )
}

// Coordinates are in LED pitches, with (0, 0) at the center of the display.
function Glyph({ id, phase }: { id: CrewIconId; phase: number }) {
  const wave = Math.sin(Math.PI * phase) ** 2
  switch (id) {
    case "director": {
      const corner = 7 - Math.round(3 * wave)
      return (
        <>
          {[0, 90, 180, 270].map(angle => (
            <path key={angle} transform={`rotate(${angle})`} d={`M${corner} ${corner - 3} v3 h-3`} />
          ))}
          <path d="M-2 0h4M0 -2v4" stroke={wave > 0.85 ? "#a2ffd4" : "currentColor"} />
        </>
      )
    }
    case "compositor":
      return <Cube phase={phase} />
    case "keyframes": {
      const gap = Math.round(2 * wave)
      return (
        <>
          {[-1, 1].map(side => (
            <g key={side} transform={`scale(${side} 1) translate(${gap} 0)`}>
              <path d="M1 -5h6v10H1z" strokeWidth="1.1" />
              <path d="M2 -3h4M2 3h4" strokeDasharray="0.1 1.9" strokeWidth="1" />
            </g>
          ))}
          <path d="M0 -7v14" stroke="#ffca8c" strokeWidth="1" />
        </>
      )
    }
    case "typography":
      return (
        <g strokeWidth="1.3">
          {["#ff806b", "#75ffb1", "#78baff"].map((color, i) => {
            const bend = (i - 1) * (5 - wave * 3)
            return <path key={color} stroke={color} d={`M-7 6 C${bend} 6 ${bend} -6 7 -6`} />
          })}
        </g>
      )
    case "sound":
      return [3, 8, 5, 12, 7, 10, 4].map((level, i) => {
        const peak = Math.round(level + wave * (2 + 5 * Math.cos(phase * Math.PI * 6 + i * 2)))
        const height = Math.max(2, Math.min(14, peak))
        return (
          <g key={i} transform={`translate(${i * 2 - 6} 6)`} strokeWidth="1.15">
            <path d={`M0 0 v-${height - 2}`} />
            <path d={`M0 ${-height} v0.1`} stroke={height >= 10 ? "#ffcb7f" : "currentColor"} />
          </g>
        )
      })
    case "qa": {
      const scanning = phase > 0 && phase < 0.55
      return (
        <>
          <path d="M-7 -4v-2h14v2M-7 4v2h14v-2" strokeWidth="1" opacity=".65" />
          {scanning ? (
            <path d={`M-7 ${Math.round(phase * 18 - 5)} h14`} />
          ) : (
            <path d="M-4 0l3 3 5-6" strokeWidth="2" />
          )}
        </>
      )
    }
  }
}

export function CrewDisplay({ id, active, prefix }: {
  id: CrewIconId
  active: boolean
  prefix: string
}) {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!active) {
      setTick(0)
      return
    }
    let frame = 0
    const timer = window.setInterval(() => setTick(++frame % FRAME_COUNT), FRAME_MS)
    return () => window.clearInterval(timer)
  }, [active])

  return (
    <g transform="translate(66 62) scale(4)">
      <defs>
        <pattern id={prefix + "dots"} width="1" height="1" x="-.5" y="-.5" patternUnits="userSpaceOnUse">
          <rect width=".78" height=".78" x=".11" y=".11" rx=".18" fill="white" />
        </pattern>
        <mask id={prefix + "mask"} maskUnits="userSpaceOnUse" x="-8.5" y="-8.5" width="17" height="17">
          <rect x="-8.5" y="-8.5" width="17" height="17" fill={`url(#${prefix}dots)`} />
        </mask>
        <filter id={prefix + "bloom"} filterUnits="userSpaceOnUse" x="-10" y="-10" width="20" height="20">
          <feGaussianBlur stdDeviation=".7" />
        </filter>
        <g id={prefix + "icon"} stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <Glyph id={id} phase={active ? tick / FRAME_COUNT : 0} />
        </g>
      </defs>
      <use href={`#${prefix}icon`} opacity=".62" filter={`url(#${prefix}bloom)`} />
      <g mask={`url(#${prefix}mask)`}>
        <rect x="-8.5" y="-8.5" width="17" height="17" fill="#abc3d4" opacity=".105" />
        <use href={`#${prefix}icon`} />
      </g>
    </g>
  )
}
