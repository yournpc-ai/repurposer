import { createContext } from "react"
import type { WorkbenchContextValue } from "./WorkbenchContext"

// The layout and project route can refresh separately. Keep their shared
// context outside the module that Vite reloads with the provider and hooks.
export const WorkbenchContext = createContext<WorkbenchContextValue | null>(null)
