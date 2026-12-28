"use client"

import { Fragment, useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react"
import { usePickerNavigation } from "@/components/composer/usePickerNavigation"
import { ChevronDown, FolderOpen, Search } from "@/components/ui/icons"
import { SegmentedControl } from "@/components/ui/segmented-control-clean"
import { Loading, Skeleton } from "@/components/ui/skeleton-clean"
import { Spinner } from "@/components/ui/spinner-clean"
import { TextField } from "@/components/ui/text-field-clean"
import { existingKey, useLibraryMaterials } from "@/lib/libraryMaterials"
import { usePresence } from "motion/react"
import { createPortal } from "react-dom"
import { useTranslation } from "react-i18next"

import {
  MENTION_REGISTRY,
  mentionTypeDef,
  registerMentionMeta,
  type EntityMention,
  type MentionFileKind,
  type MentionContext,
} from "@/lib/mentions"

type Tab = "all" | "project" | "library" | "output"
const kinds: MentionFileKind[] = ["video", "image", "audio", "document"]
const emptyContext: MentionContext = {}

export function MentionPicker({
  query,
  position,
  context = emptyContext,
  panelRef,
  onSelect,
  onClose,
  listId: suppliedListId,
  onActiveOption,
}: {
  /** Text typed after the "@" (already cursor-scoped by the caller). */
  query: string
  /** The caret's viewport rect — the popup anchors above (or below) it. */
  position: { left: number; top: number; bottom: number }
  /** Live surface data handed to registry sources (e.g. attached files). */
  context?: MentionContext
  panelRef?: RefObject<HTMLDivElement | null>
  onSelect: (mention: EntityMention) => void
  listId?: string
  onActiveOption?: (id: string | undefined) => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const generatedId = useId()
  const listId = suppliedListId ?? generatedId
  const searchRef = useRef<HTMLInputElement>(null)
  const [tab, setTab] = useState<Tab>("all")
  const [kind, setKind] = useState("all")
  const typeOptions = [
    { value: "all", label: t("mentions.picker.allTypes") },
    ...kinds.map(value => ({ value, label: t(`mentions.fileType.${value}`) })),
  ]
  const [search, setSearch] = useState(query)
  const [editorQuery, setEditorQuery] = useState(query)
  if (editorQuery !== query) {
    setEditorQuery(query)
    setSearch(query)
  }
  const library = useLibraryMaterials()
  const [present, safeToRemove] = usePresence()
  const menuRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (present || !safeToRemove) return
    // Let CSS own the timing, including interrupted exits and reduced motion.
    let exiting = true
    const transitions = menuRef.current?.getAnimations?.() ?? []
    void Promise.allSettled(transitions.map(animation => animation.finished)).then(() => {
      if (exiting) safeToRemove()
    })
    return () => { exiting = false }
  }, [present, safeToRemove])
  const candidates = useMemo(() => MENTION_REGISTRY.flatMap(def =>
    def.source?.({ ...context, library: library.items }).map(candidate => ({
      type: def.type, candidate, group: candidate.group ?? "output",
    })) ?? [],
  ), [context, library.items])
  const q = search.trim().toLowerCase()
  const matches = candidates.filter(({ candidate }) =>
    (kind === "all" || candidate.kind === kind) &&
    (candidate.label.toLowerCase().includes(q) || candidate.id.toLowerCase().includes(q)
      || candidate.projectTitle?.toLowerCase().includes(q)),
  )
  // Show an attached item once in All. Library still supports citing it again.
  const attached = new Set(matches.filter(row => row.group === "project").map(row => row.candidate.id))
  const all = matches.filter(({ candidate }) => !candidate.attachment || !attached.has(existingKey(candidate.attachment)))
  const filtered = tab === "all" ? all : matches.filter(row => tab === row.group)
  const [attachingId, setAttachingId] = useState<string | null>(null)
  const pick = useCallback(async ({ type, candidate }: typeof candidates[number]) => {
    if (attachingId) return
    let id = candidate.id
    if (candidate.attachment && context.onPickLibrary) {
      const result = context.onPickLibrary(candidate.attachment)
      if (!result) return
      if (typeof result === "string") {
        id = result
      } else {
        setAttachingId(id)
        try {
          id = await result
          // A closed picker no longer owns a caret in the editor.
          if (!menuRef.current || menuRef.current.dataset.exiting) return
        } catch {
          return // apiFetch reports the failure. Leave the query in place for retry.
        } finally {
          setAttachingId(null)
        }
      }
    }
    const selected: EntityMention = { type, id, label: candidate.chipLabel ?? candidate.label }
    registerMentionMeta(selected, {
      kind: type === "output" ? "output" : candidate.kind,
      thumbUrl: candidate.thumbnailUrl ?? null,
      badge: candidate.badge ?? candidate.hint ?? null,
      detailMeta: [candidate.projectTitle, candidate.hint].filter(Boolean).join(" · ") || null,
    })
    onSelect(selected)
  }, [attachingId, context, onSelect])
  const tabs: Tab[] = ["all", "project", "library"]
  if (context.outputs) tabs.push("output")
  const options = tabs.map(value => ({
    value,
    label: t(`mentions.picker.${value === "project" && context.files ? "attached" : value}`),
    count: (value === "all" || value === "library") && library.state !== "ready"
      ? "–" : value === "all" ? all.length : matches.filter(row => row.group === value).length,
    controls: `${listId}-panel`,
  }))
  const includesLibrary = tab === "all" || tab === "library"
  const loading = includesLibrary && library.state === "loading"
  const unavailable = includesLibrary && library.state === "error"
  const { listRef, activeIndex, setActiveIndex, move } = usePickerNavigation(
    `${tab}:${kind}:${q}`, filtered.length,
  )
  const [highlight, setHighlight] = useState<{ top: number; height: number } | null>(null)
  const active = filtered[activeIndex]
  useLayoutEffect(() => {
    const row = listRef.current?.querySelector<HTMLElement>(`[data-picker-index="${activeIndex}"]`)
    setHighlight(row ? { top: row.offsetTop, height: row.offsetHeight } : null)
    onActiveOption?.(row ? `${listId}-${activeIndex}` : undefined)
  }, [listRef, activeIndex, candidates, q, kind, tab, library.state, listId, onActiveOption])

  // Capture-phase keyboard ownership while open: arrows cycle, Enter picks,
  // Escape closes. stopPropagation keeps the composer's own Enter-to-send
  // handler from firing on a pick. IME composition is NEVER intercepted —
  // Enter/arrows belong to the input method while a composition is active
  // (the composer's send path has the same guard).
  useLayoutEffect(() => {
    if (!present) return
    const handler = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return
      const target = e.target instanceof HTMLElement ? e.target : null
      if (e.key === "Tab" && !e.shiftKey && target?.closest("[contenteditable]")) {
        e.preventDefault()
        searchRef.current?.focus()
        return
      }
      if (e.key !== "Escape" && target?.closest("select, button")) return
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault()
        e.stopPropagation()
        move(e.key === "ArrowDown" ? 1 : -1)
      } else if (e.key === "Enter") {
        e.preventDefault()
        e.stopPropagation()
        const picked = filtered[activeIndex]
        if (picked) void pick(picked)
      } else if (e.key === "Escape") {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener("keydown", handler, true)
    return () => window.removeEventListener("keydown", handler, true)
  }, [filtered, activeIndex, move, pick, onClose, present])

  const viewport = window.visualViewport
  const viewportTop = viewport?.offsetTop ?? 0
  const viewportLeft = viewport?.offsetLeft ?? 0
  const docWidth = document.documentElement.clientWidth || window.innerWidth
  const viewportWidth = Math.min(docWidth, viewport?.width ?? docWidth)
  const viewportHeight = viewport?.height ?? window.innerHeight
  const viewportBottom = viewportTop + viewportHeight
  const anchorTop = Math.min(viewportBottom - 8, Math.max(viewportTop + 8, position.top))
  const anchorBottom = Math.max(viewportTop + 8, Math.min(viewportBottom - 8, position.bottom))
  const spaceAbove = anchorTop - viewportTop
  const spaceBelow = viewportBottom - anchorBottom
  const openAbove = spaceAbove >= 314 || spaceAbove > spaceBelow
  const isCompactViewport = viewportWidth < 640
  const margin = isCompactViewport ? 12 : 8
  const width = Math.max(220, Math.min(384, viewportWidth - margin * 2))
  const height = Math.min(
    isCompactViewport ? 280 : 300,
    Math.max(140, (openAbove ? spaceAbove : spaceBelow) - 14),
  )
  const left = isCompactViewport
    ? viewportLeft + Math.max(margin, Math.round((viewportWidth - width) / 2))
    : Math.max(viewportLeft + margin, Math.min(position.left, viewportLeft + viewportWidth - width - margin))
  return createPortal(
    <div ref={panelRef} className="fixed z-50" inert={!present} aria-hidden={!present || undefined}
      style={{ width, left, top: openAbove ? anchorTop - 5 : anchorBottom + 5,
        transform: openAbove ? "translateY(-100%)" : undefined }}>
      <div ref={menuRef} className="mention-menu" data-exiting={!present || undefined}
        style={{ height,
          transformOrigin: `${Math.max(8, position.left - left)}px ${openAbove ? "bottom" : "top"}` }}
      >
        <div className="mention-menu__header">
          <SegmentedControl options={options} value={tab} onChange={setTab} variant="underline"
            kind="tabs" size="sm" aria-label={t("mentions.pickReference")} />
          <div className="mention-menu__filters">
            <TextField ref={searchRef} type="search" value={search}
              onChange={event => setSearch(event.target.value)}
              placeholder={t("mentions.picker.search")} aria-label={t("mentions.picker.search")}
              aria-controls={listId} aria-activedescendant={active ? `${listId}-${activeIndex}` : undefined}
              prefix={<Search className="size-4" aria-hidden="true" />} />
            <label className="mention-menu__type">
              <select value={kind} onChange={event => setKind(event.target.value)} aria-label={t("mentions.picker.allTypes")}>
                {typeOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
              <span className="mention-menu__type-face" aria-hidden="true">
                {typeOptions.find(option => option.value === kind)?.label}
                <ChevronDown className="size-3.5" />
              </span>
            </label>
          </div>
        </div>
        <div className="mention-menu__panel" id={`${listId}-panel`} role="tabpanel"
          aria-label={options.find(option => option.value === tab)?.label}>
          <div ref={listRef} id={listId} className="composer-picker mention-list" role="listbox"
            aria-label={t("mentions.pickReference")} aria-busy={loading || !!attachingId}>
            {highlight && active && (
              <span className="mention-list__highlight" aria-hidden="true"
                style={{ transform: `translateY(${highlight.top}px)`, height: highlight.height }} />
            )}
            {filtered.map(({ type, candidate }, index) => {
              const Icon = candidate.icon ?? mentionTypeDef(type)?.icon
              const group = candidate.group
              const showHeading = index === 0 || group !== filtered[index - 1].candidate.group
              const match = q ? candidate.label.toLowerCase().indexOf(q) : -1
              return (
                <Fragment key={`${candidate.attachment?.sourceKind ?? type}:${group}:${candidate.id}`}>
                  {tab === "all" && showHeading && (
                    <div className="mention-list__heading">
                      {t(group === "library" ? "mentions.library" : type === "output" ? "mentions.outputs"
                        : context.files ? "mentions.attachments" : "composer.projectMaterials")}
                    </div>
                  )}
                  <button type="button" role="option" tabIndex={-1} id={`${listId}-${index}`}
                    aria-label={[candidate.label, candidate.projectTitle, candidate.hint].filter(Boolean).join(" · ")}
                    aria-disabled={!!attachingId}
                    aria-selected={index === activeIndex} data-picker-index={index} className="mention-list__option"
                    onMouseDown={event => event.preventDefault()}
                    onPointerMove={event => { if (event.pointerType === "mouse") setActiveIndex(index) }}
                    onClick={() => void pick(filtered[index])}>
                    {candidate.id === attachingId ? <Spinner size={20} /> : candidate.thumbnailUrl ? (
                      <img src={candidate.thumbnailUrl} alt="" loading="lazy" className="size-5 shrink-0 rounded object-cover" />
                    ) : Icon && <span className="mention-list__glyph"><Icon aria-hidden="true" className="size-3.5" /></span>}
                    <span className="min-w-0 flex-1 truncate">{match < 0 ? candidate.label : <>
                      {candidate.label.slice(0, match)}<strong className="font-semibold">{candidate.label.slice(match, match + q.length)}</strong>{candidate.label.slice(match + q.length)}
                    </>}</span>
                    {candidate.projectTitle && (
                      <span title={candidate.projectTitle} className="max-w-[30%] truncate text-xs text-muted-foreground">
                        {candidate.projectTitle}
                      </span>
                    )}
                    {candidate.badge ? (
                      <span className="wb-mention-chip__badge">{candidate.badge}</span>
                    ) : candidate.hint ? (
                      <span className="text-xs text-muted-foreground">{candidate.hint}</span>
                    ) : null}
                    <kbd aria-hidden="true" className="mention-list__return">↵</kbd>
                  </button>
                </Fragment>
              )
            })}
            {loading && (
              <Loading label={t("composer.libraryLoading")}>
                {[56, 74, 46, 63].map(width => (
                  <div key={width} className="mention-menu__skeleton">
                    <Skeleton width={23} height={23} />
                    <Skeleton width={`${width}%`} height={9} />
                  </div>
                ))}
              </Loading>
            )}
            {unavailable && filtered.length > 0 && <div role="status" className="mention-list__heading">{t("composer.libraryUnavailable")}</div>}
          </div>
          {!filtered.length && !loading && (
            <div role="status" className="mention-menu__empty">
              {q ? <Search aria-hidden="true" /> : <FolderOpen aria-hidden="true" />}
              {t(unavailable ? "composer.libraryUnavailable" :
                !q && kind === "all" && context.files && (tab === "project" || tab === "all")
                  ? "mentions.addMaterialFirst" : "mentions.pickerEmpty")}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}
