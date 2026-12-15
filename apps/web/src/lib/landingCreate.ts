import type { BuiltInSkillReference } from "@/lib/skills"

const HANDOFF_KEY = "repurposer:landing-create"

export type LandingCreateHandoff = {
  skill: BuiltInSkillReference | null
  promptKey: string
} | {
  referenceDemoSlug: string
}

/** The landing only stages a composer draft. Login/navigation never sends it. */
export function stageLandingCreate(handoff: LandingCreateHandoff): void {
  try {
    window.sessionStorage.setItem(HANDOFF_KEY, JSON.stringify(handoff))
  } catch {
    // A blocked store only loses the handoff; it never blocks login itself.
  }
}

/** Keep the handoff intact until the Home editor mounts after OAuth. */
export function hasPendingLandingCreate(): boolean {
  if (typeof window === "undefined") return false
  try {
    return window.sessionStorage.getItem(HANDOFF_KEY) !== null
  } catch {
    return false
  }
}

export function oauthNextPath(pathname: string): string {
  const goHome = !pathname || pathname === "/" || /^\/(terms|privacy)\/?$/.test(pathname)
    || /^\/s\/[^/]+\/?$/.test(pathname) || hasPendingLandingCreate()
  return goHome ? "/home" : pathname
}

export function consumeLandingCreate(): LandingCreateHandoff | null {
  try {
    const raw = window.sessionStorage.getItem(HANDOFF_KEY)
    if (!raw) return null
    window.sessionStorage.removeItem(HANDOFF_KEY)
    const value = JSON.parse(raw) as Partial<LandingCreateHandoff>
    if ("referenceDemoSlug" in value && typeof value.referenceDemoSlug === "string" && value.referenceDemoSlug) {
      return { referenceDemoSlug: value.referenceDemoSlug }
    }
    if (!("promptKey" in value)) return null
    if (
      (value.skill !== null && (value.skill?.kind !== "builtin" ||
        typeof value.skill.skill_id !== "string" || typeof value.skill.version !== "string")) ||
      typeof value.promptKey !== "string" ||
      !value.promptKey.startsWith("landing.gallery.items.")
    ) {
      return null
    }
    return { promptKey: value.promptKey, skill: value.skill ?? null }
  } catch {
    return null
  }
}
