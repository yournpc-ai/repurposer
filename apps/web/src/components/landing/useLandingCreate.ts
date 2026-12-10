import { useNavigate } from "@tanstack/react-router"
import { useAuth } from "@/lib/auth-context"
import { stageLandingCreate } from "@/lib/landingCreate"
import type { LandingGalleryItem } from "./content"

export type LandingCreateTarget = LandingGalleryItem | { referenceDemoSlug: string }

export function useLandingCreate() {
  const { isAuthenticated, setLoginOpen } = useAuth()
  const navigate = useNavigate()
  return (target?: LandingCreateTarget) => {
    if (target) {
      if ("referenceDemoSlug" in target) {
        stageLandingCreate({ referenceDemoSlug: target.referenceDemoSlug })
      } else {
        stageLandingCreate({
          skill: target.skill,
          promptKey: `landing.gallery.items.${target.id}.prompt`,
        })
      }
    }
    if (isAuthenticated) void navigate({ to: "/home" })
    else setLoginOpen(true)
  }
}
