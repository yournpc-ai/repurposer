"use client"

import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useId,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type Ref,
} from "react"

import {
  makeRuntimeObjectMention,
  mentionTypeDef,
  resolveMentionVisual,
  type ChatMention,
  type EntityMention,
  type RuntimeObjectTarget,
  type MentionContext,
} from "@/lib/mentions"
import i18n from "@/lib/i18n"
import { formatMediaTimeMs, type MediaRegionSelection } from "@/lib/mediaRegionSelection"
import { cn } from "@/lib/utils"
import { AnimatePresence } from "motion/react"
import { MentionPicker } from "@/components/mentions/MentionPicker"
import { MENTION_CHIP_CLASS_NAME, mentionGlyphSvg } from "@/components/mentions/MentionChip"
import {
  SKILL_CHIP_CLASS_NAME,
  skillChipLabel,
} from "@/components/composer/SkillChip"
import {
  skillDisplayName,
  type SkillOption,
} from "@/lib/skills"

/**
 * 提及编辑器 (MentionEditor) — the full-form mention input (docs/tasks/
 * recipe-mention.md §2.5, pulled forward 2026-08-02): a contentEditable box
 * where a picked mention becomes an INLINE chip (contenteditable=false) at
 * the @ position — the sentence never loses what was @'d.
 *
 * Architecture: the DOM owns the text; React never renders children inside
 * the editable area (it would fight the browser's own mutations). Every edit
 * path — typing, chip pick, chip ×, backspace, paste, imperative insert —
 * funnels into `syncNow`, which derives `{text, mentions}` from the DOM and
 * reports them up. Mentions serialize into the text as `@label` (the LLM
 * reads a natural sentence; the structured pin rides the mentions array).
 * Skill chips stay inline too, but serialize to nothing: their exact
 * reference rides selectedSkill, never a second prompt token.
 */

/** An "@" at line start or after whitespace opens the picker; the capture
 * group is the filter query. The whitespace guard keeps email-style text
 * ("name@host") from false-triggering; Unicode letters match CJK titles. */
const MENTION_TRIGGER = /(?:^|\s)@([\p{L}\p{N}_-]*)$/u

export interface MentionEditorHandle {
  /** Insert a mention chip at the active "@query" (replacing it), else at
   * the end of the text. Registry rules apply: same type+id dedupes, an
   * exclusive type replaces its previous chip. */
  insertMention: (mention: ChatMention) => void
  removeAssetMention: (id: string) => void
  /** Remove the mention chip at a specific DOM order index and resync state. */
  removeMentionAt: (index: number) => void
  /** Insert plain text at the end ("\n" becomes a line break). */
  insertText: (text: string) => void
  /** Replace non-chip plain text while preserving existing @mention and skill chips. */
  replacePlainText: (
    nextText: string,
    options?: { expectedPrevious?: string | null; allowEmpty?: boolean; focus?: boolean },
  ) => boolean
  /** Append a brief ([label] is required, [optional:label] is optional). Return the visible draft. */
  insertBrief: (template: string) => string
  selectFirstRequired: () => boolean
  getSubmitText: () => string
  /** Read the current ordered list of structured @mentions directly from the live DOM. */
  getMentions: () => ChatMention[]
  /** Select an occurrence of plain text (recipe prefill placeholders).
   * Returns whether the text was found. */
  selectText: (text: string, occurrence?: "first" | "last") => boolean
  clear: (options?: { preserveSkill?: boolean }) => void
  focus: () => void
  /** The content's intrinsic height (the editable's scrollHeight) — for
   * hosts whose band grows with the draft (the home composer's
   * content-driven band). */
  getContentHeight: () => number
}

export interface MentionEditorProps {
  placeholder?: string
  disabled?: boolean
  onChange: (text: string, mentions: ChatMention[]) => void
  /** Enter without shift (picker closed, not mid-IME). */
  onSubmit: () => void
  /** Live surface data for registry candidate feeds (keep referentially
   * stable — e.g. useMemo — or the picker reloads every render). */
  mentionContext?: MentionContext
  /** Controlled, optional single Skill binding. The option supplies the exact
   * reference for POST /chat plus the DTO display name for the chip. */
  selectedSkill?: SkillOption | null
  onSkillChange?: (option: SkillOption | null) => void
  className?: string
  "data-tour"?: string
  ref?: Ref<MentionEditorHandle>
}

// A stable, empty initial value makes the editable an opaque DOM subtree during hydration.
// After mount the browser and the existing chip editor own every child.
const INITIAL_EDITOR_HTML = { __html: "" }

const MENTION_ATTR = "data-mention-type"
const SKILL_ATTR = "data-skill-chip"

function skillKey(option: SkillOption): string {
  const reference = option.reference
  return reference.kind === "builtin"
    ? `builtin:${reference.skill_id}:${reference.version}`
    : `external:${reference.skill_version_id}`
}

/** An "empty" editable usually isn't: focusing inserts a browser placeholder
 * <br>, and anything appended lands AFTER it (the ghost first line). Treat
 * placeholder-only content as truly empty before programmatic inserts. */
function normalizeEmpty(el: HTMLElement) {
  if (!el.textContent?.trim() && !el.querySelector(`[${MENTION_ATTR}],[${SKILL_ATTR}]`)) {
    el.innerHTML = ""
  }
}

function readChipData<T>(raw: string | undefined): T | undefined {
  if (!raw) return undefined
  try {
    return JSON.parse(raw) as T
  } catch {
    return undefined
  }
}

/** Serialize the editable DOM into prompt text: text nodes verbatim, chips
 * as `@label` (a quoted chip — 选区引用 — carries its pinned passage inline
 * as `@label "passage"`, so the sentence and the history both keep what the
 * user pointed at), block boundaries as newlines. */
function serializeNode(node: Node, forSubmit: boolean): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? ""
  if (!(node instanceof HTMLElement)) return ""
  if (node.hasAttribute(SKILL_ATTR) || (forSubmit && node.hasAttribute("data-brief-slot"))) return ""
  if (node.dataset.mentionType) {
    const base = `@${node.dataset.mentionLabel ?? ""}`
    const quote = node.dataset.mentionQuote
    const region = readChipData<MediaRegionSelection>(node.dataset.mentionRegion)
    const regionText = region ? ` ${i18n.t("mentions.regionText", {
      x: region.sourceRect.x,
      y: region.sourceRect.y,
      width: region.sourceRect.width,
      height: region.sourceRect.height,
      sourceWidth: region.sourceSize.width,
      sourceHeight: region.sourceSize.height,
      time: formatMediaTimeMs(region.mediaTimeMs),
    })}` : ""
    return `${base}${quote ? ` "${quote}"` : ""}${regionText}`
  }
  if (node.tagName === "BR") return "\n"
  const inner = Array.from(node.childNodes).map((child) => serializeNode(child, forSubmit)).join("")
  // Block elements (Enter/shift-Enter lines) are newline-separated.
  return node.tagName === "DIV" ? `\n${inner}` : inner
}

function readEditorText(el: HTMLElement | null, forSubmit = false): string {
  return Array.from(el?.childNodes ?? [], (node) => serializeNode(node, forSubmit)).join("").replace(/^\n/, "")
}

function readEditorMentions(el: HTMLElement | null): ChatMention[] {
  if (!el) return []
  return Array.from(
    el.querySelectorAll<HTMLElement>(`[${MENTION_ATTR}]`),
  ).flatMap<ChatMention>((node) => {
    if (node.dataset.mentionType === "runtime_object") {
      const target = readChipData<RuntimeObjectTarget>(node.dataset.mentionTarget)
      const extra = readChipData<RuntimeObjectTarget[]>(node.dataset.additionalTargets)
      return target && node.dataset.mentionLabel
        ? [makeRuntimeObjectMention(target, node.dataset.mentionLabel, Array.isArray(extra) ? extra : [])]
        : []
    }
    const region = readChipData<MediaRegionSelection>(node.dataset.mentionRegion)
    return [{
      type: node.dataset.mentionType as EntityMention["type"],
      id: node.dataset.mentionId ?? "",
      label: node.dataset.mentionLabel ?? "",
      // Quote and region live only on their chip: deleting the chip removes
      // the serialized text and every structured field in the same sync.
      ...(node.dataset.mentionQuote ? { quote: node.dataset.mentionQuote } : {}),
      ...(region ? { region } : {}),
    }]
  })
}

function readPlainTextNode(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? ""
  if (!(node instanceof HTMLElement)) return ""
  if (node.hasAttribute(SKILL_ATTR) || node.hasAttribute(MENTION_ATTR)) return ""
  if (node.tagName === "BR") return "\n"
  const inner = Array.from(node.childNodes).map(readPlainTextNode).join("")
  return node.tagName === "DIV" ? `\n${inner}` : inner
}

function readPlainText(el: HTMLElement | null): string {
  return Array.from(el?.childNodes ?? [], readPlainTextNode).join("").replace(/^\n/, "")
}

function selectSlot(editor: HTMLElement, slot: Element) {
  editor.focus()
  const range = document.createRange()
  // Native composition needs an editable selection inside the capsule.
  range.selectNodeContents(slot)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
}

export function MentionEditor({
  placeholder,
  disabled,
  onChange,
  onSubmit,
  mentionContext,
  selectedSkill,
  onSkillChange,
  className,
  "data-tour": dataTour,
  ref,
}: MentionEditorProps) {
  const editorRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const listId = useId()
  const [activeOption, setActiveOption] = useState<string>()
  const [picker, setPicker] = useState<{
    query: string
    rect: DOMRect
    trigger: Range
    range: Range
  } | null>(null)

  /** DOM → state: the single sync funnel every edit path calls. */
  const syncNow = useCallback(() => {
    const el = editorRef.current
    if (!el) return
    // Leave the browser's text nodes and caret in place when a slot becomes prose.
    for (const slot of el.querySelectorAll<HTMLElement>("[data-brief-slot]")) {
      if (slot.textContent === slot.dataset.placeholderText) continue
      slot.removeAttribute("data-brief-slot")
      slot.removeAttribute("data-placeholder-text")
      slot.removeAttribute("class")
    }
    // A deleted-to-empty editable keeps a ghost residue (a lone <br> or an
    // empty text node — the browser's editing-line scaffolding): invisible,
    // but it defeats the CSS :empty placeholder for the rest of the
    // session (2026-09-13: @ → cancel → delete left the dock input
    // placeholderless even with an empty value). Reset to a truly empty
    // DOM at the funnel so the placeholder comes back; the guard mirrors
    // normalizeEmpty but never eats intentional whitespace (no trim).
    if (!el.textContent && !el.querySelector(`[${MENTION_ATTR}],[${SKILL_ATTR}]`)) {
      el.innerHTML = ""
    }
    const text = readEditorText(el)
    const mentions = readEditorMentions(el)
    onChange(text, mentions)
    if (selectedSkill && !el.querySelector(`[${SKILL_ATTR}]`)) {
      onSkillChange?.(null)
    }
    return text
  }, [onChange, onSkillChange, selectedSkill])

  const [adoptedInitialDraft, setAdoptedInitialDraft] = useState(false)
  useEffect(() => {
    if (adoptedInitialDraft) return
    setAdoptedInitialDraft(true)
    if (editorRef.current?.textContent) syncNow()
  }, [adoptedInitialDraft, syncNow])

  /** Unified 24px single-line Mention v2 inline token:
   * micro thumbnail or type-specific SVG glyph + crisp human label + optional badge + × remove button. */
  const buildChip = useCallback(
    (mention: ChatMention): HTMLSpanElement => {
      const visual = resolveMentionVisual(mention, mentionContext)
      const isWarm = visual.kind === "region" || visual.kind === "script"
      const chip = document.createElement("span")
      chip.contentEditable = "false"
      chip.dataset.mentionType = mention.type
      chip.dataset.mentionId = mention.id
      chip.dataset.mentionLabel = mention.label
      chip.dataset.mentionKind = visual.kind
      if (mention.type === "runtime_object") {
        chip.dataset.mentionTarget = JSON.stringify(mention.target)
        if (mention.additionalTargets) chip.dataset.additionalTargets = JSON.stringify(mention.additionalTargets)
      }
      if (mention.quote) chip.dataset.mentionQuote = mention.quote
      if (mention.region) chip.dataset.mentionRegion = JSON.stringify(mention.region)
      chip.className = MENTION_CHIP_CLASS_NAME
      chip.title = visual.tooltip

      const media = document.createElement("span")
      media.className = "wb-mention-chip__media"
      if (isWarm) media.dataset.accent = "warm"
      if (visual.thumbUrl) {
        const img = document.createElement("img")
        img.src = visual.thumbUrl
        img.alt = ""
        img.className = "h-full w-full object-cover"
        media.appendChild(img)
      } else {
        media.innerHTML = mentionGlyphSvg(visual.kind)
      }
      chip.appendChild(media)

      const label = document.createElement("span")
      label.textContent = visual.shortLabel
      label.className = "wb-mention-chip__label"
      chip.appendChild(label)

      if (visual.badge) {
        const badge = document.createElement("span")
        badge.textContent = visual.badge
        badge.className = "wb-mention-chip__badge"
        chip.appendChild(badge)
      }

      const closeBtn = document.createElement("button")
      closeBtn.type = "button"
      closeBtn.tabIndex = -1
      closeBtn.dataset.mentionRemove = "true"
      closeBtn.setAttribute("aria-label", `${i18n.t("common.remove")} ${visual.shortLabel}`)
      closeBtn.className = "wb-mention-chip__close"
      closeBtn.textContent = "×"
      closeBtn.addEventListener("mousedown", (e) => {
        e.preventDefault()
        e.stopPropagation()
      })
      closeBtn.addEventListener("click", (e) => {
        e.preventDefault()
        e.stopPropagation()
        const parent = chip.parentElement
        const nextSibling = chip.nextSibling
        if (nextSibling?.nodeType === Node.TEXT_NODE && (nextSibling.textContent === "\u00A0" || nextSibling.textContent === " ")) {
          nextSibling.remove()
        }
        chip.remove()
        if (parent) {
          // Clean up any orphaned leading <br> or empty block left behind when removing the first chip.
          while (
            parent.firstChild &&
            ((parent.firstChild instanceof HTMLBRElement) ||
              (parent.firstChild.nodeType === Node.TEXT_NODE && !(parent.firstChild.textContent ?? "").trim()))
          ) {
            parent.firstChild.remove()
          }
          normalizeEmpty(parent)
        }
        syncNow()
      })
      chip.appendChild(closeBtn)

      return chip
    },
    [mentionContext, syncNow],
  )

  const updatePicker = useCallback(() => {
    const el = editorRef.current
    const sel = window.getSelection()
    if (
      !el ||
      !sel ||
      sel.rangeCount === 0 ||
      !el.contains(sel.anchorNode) ||
      !sel.anchorNode ||
      sel.anchorNode.nodeType !== Node.TEXT_NODE
    ) {
      setPicker(null)
      return
    }
    const beforeCaret = (sel.anchorNode.textContent ?? "").slice(
      0,
      sel.anchorOffset,
    )
    const mentionMatch = beforeCaret.match(MENTION_TRIGGER)
    if (!mentionMatch) {
      setPicker(null)
      return
    }
    const trigger = sel.getRangeAt(0).cloneRange()
    trigger.setStart(sel.anchorNode, sel.anchorOffset - mentionMatch[1].length - 1)
    trigger.collapse(true)
    const rect = trigger.getBoundingClientRect()
    setPicker({ query: mentionMatch[1], rect, trigger, range: sel.getRangeAt(0).cloneRange() })
  }, [])

  /** Card bindings display their name and serialize through the structured reference. */
  const buildSkillChip = useCallback(
    (option: SkillOption): HTMLSpanElement => {
      const chip = document.createElement("span")
      chip.contentEditable = "false"
      chip.dataset.skillChip = skillKey(option)
      chip.className = SKILL_CHIP_CLASS_NAME

      const label = document.createElement("span")
      label.textContent = skillChipLabel(
        option,
        i18n.t("skills.external"),
        skillDisplayName(option, i18n.t),
      )
      label.className = "max-w-56 truncate"
      chip.appendChild(label)
      return chip
    },
    [],
  )

  /** Insert a chip node at `range` (replacing its contents) and park the
   * caret after a trailing space so typing continues separated from the chip. */
  const insertChipAt = useCallback(
    (range: Range, mention: ChatMention) => {
      const def = mentionTypeDef(mention.type)
      const el = editorRef.current
      if (el) {
        // Registry rules, DOM edition: dedupe same type+id; an exclusive
        // type replaces its previous chip (v1: one recipe per message).
        el.querySelectorAll<HTMLElement>(`[${MENTION_ATTR}]`).forEach((node) => {
          if (node.dataset.mentionType !== mention.type) return
          if (!def?.exclusive && node.dataset.mentionId !== mention.id) return
          // A second quoted passage or spatial region on the same target can refer to a different moment/area.
          if (mention.quote && node.dataset.mentionQuote &&
              (node.dataset.mentionQuote !== mention.quote || node.dataset.mentionLabel !== mention.label)) return
          if ((mention.region || node.dataset.mentionRegion) &&
              (node.dataset.mentionRegion !== (mention.region ? JSON.stringify(mention.region) : undefined) || node.dataset.mentionLabel !== mention.label)) return
          node.remove()
        })
      }
      range.deleteContents()
      const chip = buildChip(mention)
      chip.classList.add("mention-chip-in")
      range.insertNode(chip)
      const spacer = document.createTextNode(" ")
      chip.after(spacer)
      const sel = window.getSelection()
      if (sel) {
        const after = document.createRange()
        after.setStartAfter(spacer)
        after.collapse(true)
        sel.removeAllRanges()
        sel.addRange(after)
      }
      syncNow()
    },
    [buildChip, syncNow],
  )

  const insertMention = useCallback(
    (mention: ChatMention) => {
      const el = editorRef.current
      if (!el) return
      el.focus()
      normalizeEmpty(el)
      const sel = window.getSelection()
      // Active "@query" at the caret → replace exactly that text.
      if (
        sel &&
        sel.rangeCount > 0 &&
        el.contains(sel.anchorNode) &&
        sel.anchorNode?.nodeType === Node.TEXT_NODE
      ) {
        const node = sel.anchorNode as Text
        const match = (node.textContent ?? "")
          .slice(0, sel.anchorOffset)
          .match(MENTION_TRIGGER)
        if (match) {
          const range = document.createRange()
          range.setStart(node, sel.anchorOffset - match[1].length - 1)
          range.setEnd(node, sel.anchorOffset)
          insertChipAt(range, mention)
          return
        }
      }
      // Otherwise append at the end.
      const range = document.createRange()
      range.selectNodeContents(el)
      range.collapse(false)
      insertChipAt(range, mention)
    },
    [insertChipAt],
  )

  const insertText = useCallback(
    (text: string) => {
      const el = editorRef.current
      if (!el) return
      el.focus()
      normalizeEmpty(el)
      const sel = window.getSelection()
      const range = document.createRange()
      range.selectNodeContents(el)
      range.collapse(false)
      sel?.removeAllRanges()
      sel?.addRange(range)
      // execCommand("insertText") fires a native input event (sync via
      // onInput) and renders \n as line breaks for free. Deprecated but
      // universally supported; fall back to DOM insertion in test envs (jsdom).
      if (typeof document.execCommand === "function") {
        document.execCommand("insertText", false, text)
      } else {
        const lines = text.split("\n")
        const fragment = document.createDocumentFragment()
        lines.forEach((line, index) => {
          if (index > 0) fragment.append(document.createElement("br"))
          if (line) fragment.append(document.createTextNode(line))
        })
        el.append(fragment)
      }
      syncNow()
    },
    [syncNow],
  )

  const insertBrief = useCallback((template: string) => {
    const el = editorRef.current
    if (!el) return ""
    normalizeEmpty(el)
    const fragment = document.createDocumentFragment()
    let firstRequired: HTMLElement | undefined
    let offset = 0
    for (const match of template.matchAll(/\[(optional:)?([^\[\]\n]+)\]/g)) {
      fragment.append(template.slice(offset, match.index))
      const slot = document.createElement("span")
      slot.dataset.briefSlot = match[1] ? "optional" : "required"
      slot.className = "rounded bg-muted px-1.5 py-0.5 text-muted-foreground selection:bg-foreground selection:text-background"
      slot.textContent = `[${match[2]}]`
      slot.dataset.placeholderText = slot.textContent
      fragment.append(slot)
      if (!match[1]) firstRequired ??= slot
      offset = match.index + match[0].length
    }
    fragment.append(template.slice(offset))
    el.append(fragment)
    setPicker(null)
    if (firstRequired) selectSlot(el, firstRequired)
    else el.focus()
    return syncNow() ?? ""
  }, [syncNow])

  const selectFirstRequired = useCallback(() => {
    const el = editorRef.current
    const slot = el?.querySelector('[data-brief-slot="required"]')
    if (!el || !slot) return false
    selectSlot(el, slot)
    return true
  }, [])

  const clear = useCallback((options?: { preserveSkill?: boolean }) => {
    const el = editorRef.current
    const preserved = options?.preserveSkill
      ? el?.querySelector<HTMLElement>(`[${SKILL_ATTR}]`)
      : null
    preserved?.remove()
    if (el) el.innerHTML = ""
    if (el && preserved) el.append(preserved, document.createTextNode(" "))
    setPicker(null)
    if (!options?.preserveSkill) onSkillChange?.(null)
    syncNow()
  }, [onSkillChange, syncNow])

  /** Select a literal text run inside the editable (the recipe prefill's
   * visible blank). The DOM walker keeps this honest for the plain-text
   * prefill while never reaching into mention chips. */
  const selectText = useCallback((needle: string, occurrence: "first" | "last" = "first") => {
    const el = editorRef.current
    if (!el || !needle) return false
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let match: Range | undefined
    let node = walker.nextNode()
    while (node) {
      const text = node.textContent ?? ""
      const start = occurrence === "last" ? text.lastIndexOf(needle) : text.indexOf(needle)
      if (start >= 0 && !node.parentElement?.closest(`[${SKILL_ATTR}],[${MENTION_ATTR}]`)) {
        match = document.createRange()
        match.setStart(node, start)
        match.setEnd(node, start + needle.length)
        if (occurrence === "first") break
      }
      node = walker.nextNode()
    }
    if (!match) return false
    el.focus()
    const sel = window.getSelection()
    sel?.removeAllRanges()
    sel?.addRange(match)
    return true
  }, [])

  const focus = useCallback(() => {
    const el = editorRef.current
    if (!el) return
    el.focus()
    // Caret to the end (focus alone parks it at the start in some browsers).
    const sel = window.getSelection()
    const range = document.createRange()
    range.selectNodeContents(el)
    range.collapse(false)
    sel?.removeAllRanges()
    sel?.addRange(range)
  }, [])

  const replacePlainText = useCallback(
    (
      nextText: string,
      options?: { expectedPrevious?: string | null; allowEmpty?: boolean; focus?: boolean },
    ) => {
      const el = editorRef.current
      if (!el) return false
      const currentPlain = readPlainText(el).trim()
      const expected = options?.expectedPrevious?.trim() ?? null
      const matchesEmpty = Boolean(options?.allowEmpty) && currentPlain === ""
      const matchesExpected = expected !== null && currentPlain === expected
      if (options && !matchesEmpty && !matchesExpected) return false

      const chips = Array.from(el.querySelectorAll<HTMLElement>(`[${SKILL_ATTR}], [${MENTION_ATTR}]`))
      for (const chip of chips) chip.remove()
      el.innerHTML = ""
      for (const chip of chips) {
        el.append(chip, document.createTextNode(" "))
      }
      if (nextText) {
        el.append(document.createTextNode(nextText))
      }
      setPicker(null)
      if (options?.focus !== false) {
        el.focus()
        const sel = window.getSelection()
        const range = document.createRange()
        range.selectNodeContents(el)
        range.collapse(false)
        sel?.removeAllRanges()
        sel?.addRange(range)
      }
      syncNow()
      return true
    },
    [syncNow],
  )

  useImperativeHandle(
    ref,
    () => ({
      insertMention,
      removeAssetMention(id) {
        editorRef.current?.querySelectorAll<HTMLElement>('[data-mention-type="asset"]').forEach(node => {
          if (node.dataset.mentionId === id) node.remove()
        })
        syncNow()
      },
      removeMentionAt(index) {
        const el = editorRef.current
        if (!el || index < 0) return
        const target = el.querySelectorAll<HTMLElement>(`[${MENTION_ATTR}]`)[index]
        if (!target) return
        const next = target.nextSibling
        if (next && next.nodeType === Node.TEXT_NODE && next.textContent === "\u00A0") {
          next.remove()
        }
        target.remove()
        syncNow()
      },
      insertText,
      replacePlainText,
      insertBrief,
      selectFirstRequired,
      getSubmitText: () => readEditorText(editorRef.current, true),
      getMentions: () => readEditorMentions(editorRef.current),
      selectText,
      clear,
      focus,
      getContentHeight: () => editorRef.current?.scrollHeight ?? 0,
    }),
    [insertMention, insertText, replacePlainText, insertBrief, selectFirstRequired, selectText, clear, focus, syncNow],
  )

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (picker || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
    if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const el = e.currentTarget
      const selection = window.getSelection()
      if (!selection?.rangeCount) return
      const caret = selection.getRangeAt(0).cloneRange()
      caret.collapse(false)
      for (const slot of el.querySelectorAll("[data-brief-slot]")) {
        const next = document.createRange()
        next.selectNode(slot)
        if (next.compareBoundaryPoints(Range.START_TO_START, caret) >= 0) {
          e.preventDefault()
          selectSlot(el, slot)
          break
        }
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault()
      onSubmit()
    }
  }

  const handlePaste = (e: ClipboardEvent<HTMLDivElement>) => {
    // Plain text only — foreign contenteditable HTML never enters the box.
    e.preventDefault()
    const text = e.clipboardData.getData("text/plain")
    if (text) document.execCommand("insertText", false, text)
  }

  // Reconcile external bindings (Home card / rollback) without remounting or
  // moving the caret.
  useEffect(() => {
    const el = editorRef.current
    if (!el) return
    const existing = el.querySelector<HTMLElement>(`[${SKILL_ATTR}]`)
    if (!selectedSkill) {
      if (existing) {
        existing.remove()
        syncNow()
      }
      return
    }
    if (existing?.dataset.skillChip === skillKey(selectedSkill)) return
    const chip = buildSkillChip(selectedSkill)
    if (existing) {
      existing.replaceWith(chip)
    } else {
      // The card binding leads the prefill. Do not move
      // the selection — recipe placeholder selection belongs to the caller.
      el.prepend(chip, document.createTextNode(" "))
    }
    syncNow()
  }, [buildSkillChip, selectedSkill, syncNow])

  const pickerOpen = picker !== null
  useEffect(() => {
    if (!pickerOpen) return
    const outside = (event: Event) => {
      const target = event.target
      if (target instanceof Node && !editorRef.current?.contains(target) && !panelRef.current?.contains(target)) {
        setPicker(null)
      }
    }
    const reposition = (event: Event) => {
      if (event.target instanceof Node && panelRef.current?.contains(event.target)) return
      setPicker(current => current && { ...current, rect: current.trigger.getBoundingClientRect() })
    }
    const viewport = window.visualViewport
    window.addEventListener("resize", reposition)
    window.addEventListener("scroll", reposition, true)
    viewport?.addEventListener("resize", reposition)
    viewport?.addEventListener("scroll", reposition)
    document.addEventListener("pointerdown", outside, true)
    document.addEventListener("focusin", outside, true)
    return () => {
      window.removeEventListener("resize", reposition)
      window.removeEventListener("scroll", reposition, true)
      viewport?.removeEventListener("resize", reposition)
      viewport?.removeEventListener("scroll", reposition)
      document.removeEventListener("pointerdown", outside, true)
      document.removeEventListener("focusin", outside, true)
    }
  }, [pickerOpen])

  function restorePickerCaret() {
    const editor = editorRef.current
    if (!picker || !editor?.contains(picker.range.startContainer)) return
    editor.focus({ preventScroll: true })
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(picker.range)
  }

  return (
    <>
      <AnimatePresence>
        {picker && (
          <MentionPicker key="mentions" listId={listId} onActiveOption={setActiveOption}
            panelRef={panelRef}
            query={picker.query}
            position={picker.rect}
            context={mentionContext}
            onSelect={(mention) => {
              restorePickerCaret()
              insertMention(mention)
              setPicker(null)
            }}
            onClose={() => { restorePickerCaret(); setPicker(null) }}
          />
        )}
      </AnimatePresence>
      {/* React renders NO children here — the DOM owns text and inline chips. */}
      <div
        ref={editorRef}
        contentEditable={disabled ? false : adoptedInitialDraft ? true : "plaintext-only"}
        dangerouslySetInnerHTML={INITIAL_EDITOR_HTML}
        suppressHydrationWarning
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-autocomplete="list"
        aria-controls={picker ? listId : undefined}
        aria-activedescendant={picker ? activeOption : undefined}
        data-slot="input-group-control"
        data-placeholder={placeholder}
        data-tour={dataTour}
        onCompositionEnd={() => {
          syncNow()
          updatePicker()
        }}
        onInput={(event) => {
          if ((event.nativeEvent as InputEvent).isComposing) return
          syncNow()
          updatePicker()
        }}
        onKeyDown={handleKeyDown}
        onKeyUp={(event) => {
          if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) updatePicker()
        }}
        onClick={(event) => {
          const slot = (event.target as HTMLElement).closest("[data-brief-slot]")
          if (slot) selectSlot(event.currentTarget, slot)
        }}
        onMouseUp={updatePicker}
        onPaste={handlePaste}
        className={cn(
          "min-h-0 min-w-0 flex-1 overflow-y-auto bg-transparent p-2 text-base break-words whitespace-pre-wrap outline-none thin-scroll",
          disabled && "pointer-events-none opacity-60",
          className,
        )}
      />
    </>
  )
}
