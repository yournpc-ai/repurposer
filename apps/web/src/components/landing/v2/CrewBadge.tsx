import { useInView } from "motion/react"
import { useEffect, useId, useRef, useState, type PointerEvent } from "react"

import { useReducedMotion } from "../motion"
import { CrewDisplay, DISPLAY_CYCLE_MS } from "./CrewDisplay"
import type { CrewIconId } from "./copy"

const finishes = {
  director:   { light: "#ffad82", face: "#e66940", edge: "#82371d", led: "#ffead6" },
  compositor: { light: "#a8d4fb", face: "#588dc7", edge: "#294d79", led: "#bfe4ff" },
  keyframes:  { light: "#bad6a5", face: "#76a073", edge: "#405a3a", led: "#bdfad9" },
  typography: { light: "#ffdc87", face: "#e8a942", edge: "#865215", led: "#fff1c3" },
  sound:      { light: "#6b9aac", face: "#315d75", edge: "#172f45", led: "#95effc" },
  qa:         { light: "#edeff1", face: "#afb6bb", edge: "#5e666e", led: "#deefff" },
} satisfies Record<CrewIconId, Record<"light" | "face" | "edge" | "led", string>>

const outline = "M21 8H111Q122 8 122 19V106Q122 116 112 116H99V122Q99 128 92 128H40Q33 128 33 122V116H20Q10 116 10 106V19Q10 8 21 8Z"

function Hardware({ id }: { id: CrewIconId }) {
  switch (id) {
    case "director":
      return (
        <>
          <rect x="116" y="40" width="10" height="33" rx="3" fill="#282624" />
          <path d="M121 42v29" stroke="#99928e" strokeWidth="8" strokeDasharray="1 2" />
          <circle cx="66" cy="15" r="3" fill="#6f2817" />
          <circle cx="66" cy="15" r="1.9" fill="#fff1ce" />
        </>
      )
    case "compositor":
      return (
        <g fill="none" stroke="#17355c" strokeWidth="1.8" strokeLinecap="round">
          <path d="M55 15h22M59 11h14M59 19h14" opacity=".7" />
          <path d="M14 49v26M118 49v26" strokeDasharray="1 4" />
        </g>
      )
    case "keyframes":
      return (
        <path d="M15.5 32v63M116.5 32v63" stroke="#243d2e" strokeWidth="5" strokeDasharray="5 5" />
      )
    case "typography":
      return (
        <>
          <rect x="49" y="11" width="34" height="8" rx="4" fill="#34271a" />
          {["#ff7963", "#8ff6a3", "#74baff"].map((color, i) => (
            <circle key={color} cx={56 + i * 10} cy="15" r="2.35" fill={color} />
          ))}
          <circle cx="111" cy="105" r="8" fill="#282828" stroke="#f9d79e" />
          <circle cx="111" cy="105" r="5.5" stroke="#686868" />
          <path d="M111 102v-4" stroke="white" strokeWidth="1.5" />
        </>
      )
    case "sound":
      return (
        <>
          {[40, 76].map(x => (
            <g key={x}>
              <rect x={x} y="3" width="16" height="10" rx="2" fill="#252b2e" />
              <path d={`M${x + 1} 7h14`} stroke="#767c7e" strokeDasharray="1 2" strokeWidth="7" />
            </g>
          ))}
          <path d="M15 41v41M117 41v41" stroke="#d3e1e4" strokeWidth="4" strokeDasharray="1 4" />
        </>
      )
    case "qa":
      return (
        <>
          <rect x="49" y="12" width="34" height="6" rx="3" fill="#343b40" />
          <path d="M54 15h12" stroke="#b2f5cb" strokeWidth="2" strokeLinecap="round" />
          <path d="M49 109h34" stroke="#464c50" strokeWidth="4" strokeDasharray="2 3" />
        </>
      )
  }
}

export function CrewBadge({ id }: { id: CrewIconId }) {
  const stage = useRef<HTMLDivElement>(null)
  const visible = useInView(stage)
  const reduce = useReducedMotion()
  const [hovered, setHovered] = useState(false)
  const [tapped, setTapped] = useState(false)
  const active = visible && !reduce && (hovered || tapped)
  const prefix = useId()
  const finish = finishes[id]

  // Touch has no hover. A tap runs one cycle without intercepting scroll.
  useEffect(() => {
    if (!tapped) return
    const timer = window.setTimeout(() => setTapped(false), DISPLAY_CYCLE_MS)
    return () => window.clearTimeout(timer)
  }, [tapped])

  function tilt(event: PointerEvent<HTMLDivElement>) {
    if (reduce || event.pointerType === "touch") return
    const tile = event.currentTarget
    const rect = tile.getBoundingClientRect()
    const x = 2 * (event.clientX - rect.left) / rect.width - 1
    const y = 2 * (event.clientY - rect.top) / rect.height - 1
    const scale = 10 / Math.max(1, Math.hypot(x, y))
    tile.style.setProperty("--rx", `${-y * scale}deg`)
    tile.style.setProperty("--ry", `${x * scale}deg`)
    tile.style.setProperty("--gx", `${50 + x * 42}%`)
    tile.style.setProperty("--gy", `${50 + y * 42}%`)
  }

  return (
    <div
      ref={stage}
      aria-hidden="true"
      data-role={id}
      data-active={active}
      className="lv2-badge-stage"
      onPointerEnter={event => setHovered(event.pointerType !== "touch")}
      onPointerMove={tilt}
      onPointerLeave={() => setHovered(false)}
      onPointerCancel={() => setHovered(false)}
      onPointerUp={event => {
        if (!reduce && event.pointerType === "touch") setTapped(true)
      }}
    >
      <div className="lv2-badge-3d">
        <svg viewBox="0 0 132 136" fill="none" color={finish.led}>
          <defs>
            <linearGradient id={prefix + "body"} x2=".22" y2="1">
              <stop stopColor={finish.light} />
              <stop offset=".4" stopColor={finish.face} />
              <stop offset="1" stopColor={finish.face} />
            </linearGradient>
            <linearGradient id={prefix + "rim"} x2=".1" y2="1">
              <stop stopColor="#fff" stopOpacity=".72" />
              <stop offset=".48" stopColor="#fff" stopOpacity=".08" />
              <stop offset="1" stopColor="#000" stopOpacity=".22" />
            </linearGradient>
            <linearGradient id={prefix + "glass"} x2=".28" y2="1">
              <stop stopColor="#fff" stopOpacity=".32" />
              <stop offset=".22" stopColor="#fff" stopOpacity=".05" />
              <stop offset=".6" stopColor="#fff" stopOpacity="0" />
            </linearGradient>
            <g id={prefix + "holes"}>
              <circle cx="20" cy="18" r="3.3" />
              <circle cx="112" cy="18" r="3.3" />
              <circle cx="66" cy="119" r="3.3" />
            </g>
            <mask id={prefix + "plate"}>
              <rect width="132" height="136" fill="white" />
              <use href={`#${prefix}holes`} fill="black" />
            </mask>
          </defs>
          <g mask={`url(#${prefix}plate)`}>
            <path d={outline} transform="translate(0 3)" fill={finish.edge} />
            <path d={outline} fill={`url(#${prefix}body)`} stroke={`url(#${prefix}rim)`} strokeWidth="2" />
            <use href={`#${prefix}holes`} stroke={finish.edge} strokeWidth="2.5" />
            <path d="M40 119h15m22 0h15" stroke={finish.edge} strokeWidth="3" strokeDasharray="1 2" />
          </g>
          <Hardware id={id} />
          <rect x="21" y="19" width="90" height="89" rx="15" fill="white" opacity=".34" />
          <rect x="21" y="18" width="90" height="88" rx="15" fill={finish.edge} />
          <rect x="23" y="21" width="86" height="84" rx="13" fill="#0e1114" stroke="#060709" strokeWidth="2" />
          <CrewDisplay id={id} active={active} prefix={prefix} />
          <rect x="25" y="23" width="82" height="80" rx="11" fill={`url(#${prefix}glass)`} />
          <path d="M28 35Q28 25 38 25H93" stroke="#fff" strokeOpacity=".25" strokeWidth="1.4" />
        </svg>
        <div className="lv2-badge-glare" />
      </div>
    </div>
  )
}
