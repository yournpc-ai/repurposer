"use client"

import { Fragment, useEffect, useLayoutEffect, useState } from "react"
import { usePickerNavigation } from "@/components/composer/usePickerNavigation"
import { useLibraryMaterials } from "@/lib/libraryMaterials"
import { Card } from "@/components/ui/card-clean"
import { createPortal } from "react-dom"
import { useTranslation } from "react-i18next"

import {
  MENTION_REGISTRY,
  mentionTypeDef,
  type EntityMention,
  type MentionCandidate,
  type MentionContext,
} from "@/lib/mentions"

/**
 * 提及 picker (MentionPicker) — the @-triggered candidate list, anchored to
 * the caret (fixed positioning, flips below when there's no room above). A
 * hand-rolled popup (not Popover): the editor keeps focus throughout, and a
 * window capture-phase keydown owns Arrow/Enter/Escape while open, so the
 * editor's Enter-to-send never fires on a pick.
 *
 * The popup PORTALS to document.body: a `fixed` element's containing block
 * is corrupted by any transformed / backdrop-filtered ancestor (dialog
 * popups center via -translate-1/2), teleporting the caret-anchored coords
 * — the portal escapes every surface's chrome, so one editor family serves
 * the composer and dialog-hosted chats alike.
 *
 * Registry-driven: candidates come from `MENTION_REGISTRY` sources, rows get
 * their icon from the candidate's override or the type's entry — adding an
 * @ type is a registry entry, never a branch here.
 */
export function MentionPicker({
  query,
  position,
  context,
  onSelect,
  onClose,
}: {
  /** Text typed after the "@" (already cursor-scoped by the caller). */
  query: string
  /** The caret's viewport rect — the popup anchors above (or below) it. */
  position: { left: number; top: number; bottom: number }
  /** Live surface data handed to registry sources (e.g. attached files). */
  context: MentionContext
  onSelect: (mention: EntityMention) => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [candidates, setCandidates] = useState<
    { type: EntityMention["type"]; candidate: MentionCandidate }[]
  >([])

  const library = useLibraryMaterials()

  // Load candidates from every registered type on open (and when the live
  // context changes — e.g. a file attached mid-typing). Per-open fetch keeps
  // the list fresh; sources are cheap reads.
  useEffect(() => {
    let cancelled = false
    Promise.all(
      MENTION_REGISTRY.filter((def) => def.source !== undefined).map(async (def) =>
        (await def.source({ ...context, library: library.items })).map((candidate) => ({
          type: def.type,
          candidate,
        })),
      ),
    ).then((lists) => {
      if (!cancelled) setCandidates(lists.flat())
    })
    return () => {
      cancelled = true
    }
  }, [context, library.items])

  const q = query.trim().toLowerCase()
  const filtered = candidates.filter(
    ({ candidate }) =>
      !q ||
      candidate.label.toLowerCase().includes(q) ||
      candidate.id.toLowerCase().includes(q),
  )

  const { listRef, activeIndex, setActiveIndex, move } = usePickerNavigation(q, filtered.length)

  // Capture-phase keyboard ownership while open: arrows cycle, Enter picks,
  // Escape closes. stopPropagation keeps the composer's own Enter-to-send
  // handler from firing on a pick. IME composition is NEVER intercepted —
  // Enter/arrows belong to the input method while a composition is active
  // (the composer's send path has the same guard).
  useLayoutEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.isComposing) return
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault()
        e.stopPropagation()
        move(e.key === "ArrowDown" ? 1 : -1)
      } else if (e.key === "Enter") {
        e.preventDefault()
        e.stopPropagation()
        const picked = filtered[activeIndex]
        if (picked) {
          onSelect({ type: picked.type, id: picked.candidate.id, label: picked.candidate.chipLabel ?? picked.candidate.label })
        }
      } else if (e.key === "Escape") {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener("keydown", handler, true)
    return () => window.removeEventListener("keydown", handler, true)
  }, [filtered, activeIndex, move, onSelect, onClose])

  const spaceBelow = window.innerHeight - position.bottom
  const openAbove = position.top >= 268 || position.top > spaceBelow

  return createPortal(
    // Anchor to the caret: above it while there's room, below otherwise.
    <Card
      ref={listRef}
      style={{
        position: "fixed",
        width: 256,
        maxWidth: "calc(100vw - 16px)",
        left: Math.max(8, Math.min(position.left, window.innerWidth - 256 - 8)),
        maxHeight: Math.min(256, (openAbove ? position.top : spaceBelow) - 12),
        top: openAbove ? position.top : position.bottom + 4,
        transform: openAbove ? "translateY(calc(-100% - 4px))" : undefined,
      }}
      className="composer-picker z-50"
    >
      {library.state !== "ready" && (
        <span role="status" className="px-2 text-xs text-muted-foreground">
          {t(library.state === "loading" ? "composer.libraryLoading" : "composer.libraryUnavailable")}
        </span>
      )}
      {filtered.length === 0 && library.state === "ready" ? (
        <span className="px-2 py-1.5 text-muted-foreground">
          {t(!query && candidates.length === 0 && context.files ? "mentions.addMaterialFirst" : "mentions.pickerEmpty")}
        </span>
      ) : (
        filtered.map(({ type, candidate }, index) => {
          const Icon = candidate.icon ?? mentionTypeDef(type)?.icon
          return (
            <Fragment key={`${type}:${candidate.id}`}>
              {candidate.group && candidate.group !== filtered[index - 1]?.candidate.group && (
                <span className="px-2 pt-2 text-xs text-muted-foreground">
                  {t(candidate.group === "library" ? "composer.assetLibrary" : "composer.projectMaterials")}
                </span>
              )}
              <button
                data-picker-index={index}
                type="button"
                onMouseDown={(e) => e.preventDefault() /* keep textarea focus */}
                onMouseMove={() => setActiveIndex(index)}
                onClick={() =>
                  onSelect({ type, id: candidate.id, label: candidate.chipLabel ?? candidate.label })
                }
                className={`flex items-center gap-2 rounded-md px-2 py-1.5 text-left ${
                  index === activeIndex ? "bg-accent" : ""
                }`}
              >
                {Icon ? <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /> : null}
                <span className="min-w-0 flex-1 truncate">{candidate.label}</span>
                {candidate.hint ? (
                  <span className="shrink-0 text-[10px] text-muted-foreground">
                    {candidate.hint}
                  </span>
                ) : null}
              </button>
            </Fragment>
          )
        })
      )}
    </Card>,
    document.body,
  )
}
