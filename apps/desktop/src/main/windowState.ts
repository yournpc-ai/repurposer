import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export interface WindowBounds {
  x?: number
  y?: number
  width: number
  height: number
  maximized?: boolean
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export const DEFAULT_WINDOW_BOUNDS: WindowBounds = {
  width: 1440,
  height: 900,
}

const MIN_WIDTH = 960
const MIN_HEIGHT = 640

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v)
}

/** Ensures saved coordinates overlap at least one active display work area. */
export function sanitizeBounds(raw: unknown, displays: readonly Rect[]): WindowBounds {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_WINDOW_BOUNDS }
  const obj = raw as Record<string, unknown>
  const width = isFiniteNumber(obj.width) ? Math.max(MIN_WIDTH, Math.round(obj.width)) : DEFAULT_WINDOW_BOUNDS.width
  const height = isFiniteNumber(obj.height) ? Math.max(MIN_HEIGHT, Math.round(obj.height)) : DEFAULT_WINDOW_BOUNDS.height
  const maximized = obj.maximized === true
  const x = isFiniteNumber(obj.x) ? Math.round(obj.x) : undefined
  const y = isFiniteNumber(obj.y) ? Math.round(obj.y) : undefined

  if (x === undefined || y === undefined) return { width, height, maximized }
  if (displays.length === 0) return { x, y, width, height, maximized }

  const visible = displays.some((d) => {
    const overlapX = Math.min(x + width, d.x + d.width) - Math.max(x, d.x)
    const overlapY = Math.min(y + height, d.y + d.height) - Math.max(y, d.y)
    return overlapX >= 120 && overlapY >= 80
  })
  return visible ? { x, y, width, height, maximized } : { width, height, maximized }
}

export function loadWindowState(userDataDir: string, displays: readonly Rect[]): WindowBounds {
  const file = join(userDataDir, "window-state.json")
  if (!existsSync(file)) return { ...DEFAULT_WINDOW_BOUNDS }
  try {
    return sanitizeBounds(JSON.parse(readFileSync(file, "utf8")), displays)
  } catch {
    return { ...DEFAULT_WINDOW_BOUNDS }
  }
}

export function saveWindowState(userDataDir: string, bounds: WindowBounds): void {
  const file = join(userDataDir, "window-state.json")
  try {
    writeFileSync(file, JSON.stringify(bounds), { mode: 0o600 })
  } catch {
    // Persisting window geometry is best-effort and must never crash the shell.
  }
}
