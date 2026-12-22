// components/ui/model-picker-clean.tsx
"use client";

import { useTranslation } from "react-i18next";
import { createPortal } from "react-dom";
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";

/* affectUI Model Picker (Clean), with Rookie's depth levels, type tabs, and scroll-spy sections. */

export type PickerModel = {
  id: string;
  name: string;
  /** One short line under the name, e.g. "Hardest problems" */
  description?: string;
  /** Custom footer caption shown in the bottom Swap bar instead of rolling token pricing */
  caption?: string;
  /** Glyph in front of the name – any node, sized to 18px. Defaults to the first letter on a soft tile */
  icon?: ReactNode;
  /** Strengths from 1 to 5. Cost 5 is the most expensive. Leave all three out for a router like "Auto" */
  speed?: number;
  quality?: number;
  cost?: number;
  /** Price per million output tokens, in dollars */
  pricePerM?: number;
  /** Price per million output tokens, in platform credits */
  creditsPerM?: number;
  /** Optional visual group header inside the listbox (e.g. "Rookie Cloud" / "Local") */
  group?: string;
  /** Optional subtle badge next to model name */
  badge?: string;
  /** Optional explicit caption override in the footer bar */
  captionText?: string;
  /** Optional trailing accessory rendered in place of the Speed/Quality/Cost bars (e.g. CLI quota ring) */
  rightAccessory?: ReactNode;
};

export type PickerGroup = {
  id: string;
  /** Optional sub-heading inside a section (e.g. "音乐" / "旁白" inside "音频") */
  label?: string;
  /** Render above the speed/quality/cost table header (for groups without bar ratings, e.g. local subscriptions) */
  aboveTable?: boolean;
  selectedId?: string;
  onSelect: (id: string) => void;
  /** Defaults to true (chat picks close the menu); false for media so user can configure multiple modalities in one open */
  closeOnPick?: boolean;
  models: PickerModel[];
};

export type PickerSection = {
  id: string;
  label: string;
  /** Optional subtle count badge shown next to the tab label */
  count?: number;
  groups: PickerGroup[];
};

export type ModelEffort = "medium" | "high" | "xhigh" | "max";

export type ModelPickerProps = {
  models: PickerModel[];
  /** Optional sectioned list with sliding-thumb type tab bar and scroll-spy anchors */
  sections?: PickerSection[];
  /** Id of the chosen model (controlled) */
  value?: string;
  defaultValue?: string;
  onChange?: (id: string) => void;
  /** Extended thinking switch */
  thinking?: boolean;
  defaultThinking?: boolean;
  onThinkingChange?: (on: boolean) => void;
  /** @deprecated Replaced by `sections`; kept optional for backwards compatibility */
  mediaDetails?: ReactNode;
  disabled?: boolean;
  "data-tour"?: string;
  /** How hard the model thinks – only shown while extended thinking is on */
  effort?: ModelEffort;
  defaultEffort?: ModelEffort;
  onEffortChange?: (effort: ModelEffort) => void;
  /** Optional concise thinking-depth label displayed beside the model name on the trigger button */
  effortLabel?: string;
  /** Controlled open state of the menu */
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Which edge of the trigger the menu lines up with */
  align?: "start" | "end";
  /** Whether the menu opens below or above the trigger – above suits a composer at the bottom of the screen */
  side?: "bottom" | "top";
  /** Optional quick action row shown above the footer bar (e.g. configure local models in Desktop) */
  footerAction?: { label: string; onClick: () => void };
  /** Optional floating detail card rendered beside the popover when hovering a model row */
  renderHoverCard?: (model: PickerModel, controls: { closeMenu: () => void }) => ReactNode;
  className?: string;
};

/* ---------- Helpers ---------- */

const STRENGTHS = [
  { key: "speed", label: "Speed" },
  { key: "quality", label: "Quality" },
  { key: "cost", label: "Cost" },
] as const;

const ease = (t: number) => 1 - Math.pow(1 - t, 4);
const reduced = () =>
  typeof window !== "undefined" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const clamp = (n: number) => (Number.isFinite(n) ? Math.max(0, Math.min(5, Math.round(n * 2) / 2)) : 0);
/** $25, $3.75, $12,345.50 – and <$0.01 for a price that would round to nothing */
const dollars = (n: number, target: number) => {
  if (target > 0 && target < 0.01) return "<$0.01";
  const digits = Number.isInteger(target) ? 0 : 2;
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n);
};
/** A number the API sent broken (NaN, Infinity) counts as not given */
const finite = (n: number | undefined) => (n !== undefined && Number.isFinite(n) ? n : undefined);
/** The first whole letter or digit – never half an emoji */
const initial = (name: string) => (name.match(/[\p{L}\p{N}]/u)?.[0] ?? "").toUpperCase();

/** Rolls a set of named numbers from where they are to their targets, in one animation frame loop */
function useRolling(target: Record<string, number>, duration: number) {
  const [shown, setShown] = useState(target);
  const current = useRef(target);
  const signature = JSON.stringify(target);
  useEffect(() => {
    const to = JSON.parse(signature) as Record<string, number>;
    const from = { ...current.current };
    if (reduced() || Object.keys(to).every((k) => from[k] === to[k])) {
      current.current = to;
      setShown(to);
      return;
    }
    const start = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const e = ease(t);
      const next: Record<string, number> = {};
      for (const k in to)
        next[k] = (from[k] ?? to[k]) + (to[k] - (from[k] ?? to[k])) * e;
      current.current = next;
      setShown(next);
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [signature, duration]);
  return shown;
}

/**
 * Text that changes without a jump: the old line stays for a moment and fades out underneath while the new one fades in.
 * Quick changes just retarget – nothing piles up.
 */
function Swap({ id, children }: { id: string; children: ReactNode }) {
  type Line = { id: string; node: ReactNode };
  const last = useRef<Line>({ id, node: children });
  const [shownId, setShownId] = useState(id);
  const [out, setOut] = useState<Line | null>(null);
  if (shownId !== id) {
    setShownId(id);
    setOut(last.current);
  }
  last.current = { id, node: children };
  useEffect(() => {
    if (!out) return;
    const timer = window.setTimeout(() => setOut(null), 260);
    return () => window.clearTimeout(timer);
  }, [out]);
  return (
    <span className="ui-mdpc__swap">
      {out && (
        <span key={`out-${out.id}`} className="ui-mdpc__swap-item" data-out="" aria-hidden="true">
          {out.node}
        </span>
      )}
      <span key={id} className="ui-mdpc__swap-item" dir="auto">
        {children}
      </span>
    </span>
  );
}

/* ---------- Icons ---------- */

const line = {
  stroke: "currentColor",
  strokeWidth: 1.2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;
const ChevronIcon = () => (
  <svg className="ui-mdpc__chevron" width="14" height="14" viewBox="0 0 12 12" fill="none" aria-hidden="true">
    <path d="m3 4.5 3 3 3-3" {...line} />
  </svg>
);
const CheckIcon = () => (
  <svg className="ui-mdpc__check" width="16" height="16" viewBox="0 0 14 14" fill="none" aria-hidden="true">
    <path d="m3.4 7.3 2.4 2.4 4.8-5.2" {...line} strokeWidth={1.3} />
  </svg>
);
function Glyph({ model }: { model: PickerModel }) {
  return (
    <span className="ui-mdpc__glyph" aria-hidden="true">
      {model.icon ?? initial(model.name)}
    </span>
  );
}

type OptionProps = {
  model: PickerModel;
  index: number;
  optionId: string;
  selected: boolean;
  active: boolean;
  lit: boolean;
  onPoint: (index: number) => void;
  onPick: (index: number) => void;
};

/** One model row – memoized, so pointing at a row in a long list stays quick */
const Option = memo(function Option({ model: m, index: i, optionId, selected, active, lit, onPoint, onPick }: OptionProps) {
  const { t } = useTranslation();
  const rated = m.speed !== undefined || m.quality !== undefined || m.cost !== undefined;
  return (
    <div
      id={optionId}
      role="option"
      aria-selected={selected}
      aria-label={`${m.name}, ${m.description ?? ""}`}
      className="ui-mdpc__option"
      data-active={active ? "" : undefined}
      data-lit={lit ? "" : undefined}
      onPointerEnter={(e) => {
        if (e.pointerType !== "mouse") return;
        onPoint(i);
      }}
      onClick={() => onPick(i)}
    >
      <Glyph model={m} />
      <span className="ui-mdpc__text">
        <span className="ui-mdpc__title">
          <span className="ui-mdpc__title-name" dir="auto" title={m.name}>
            {m.name}
          </span>
          {m.badge && <span className="ui-mdpc__badge">{m.badge}</span>}
          {selected && <CheckIcon />}
        </span>
        {m.description && (
          <span className="ui-mdpc__desc" dir="auto" title={m.description}>
            {m.description}
          </span>
        )}
      </span>
      {m.rightAccessory !== undefined && m.rightAccessory !== null ? (
        <span className="ui-mdpc__accessory">{m.rightAccessory}</span>
      ) : rated ? (
        <span className="ui-mdpc__bars" aria-hidden="true">
          {STRENGTHS.map((s, c) => {
            const level = clamp(m[s.key] ?? 0);
            return (
              <span key={s.key} className="ui-mdpc__meter" style={{ ["--c" as string]: c }}>
                {[0, 1, 2, 3, 4].map((k) => {
                  const full = k + 1 <= level;
                  const half = !full && k < level;
                  return (
                    <span
                      key={k}
                      className="ui-mdpc__seg"
                      data-on={full ? "" : undefined}
                      data-half={half ? "" : undefined}
                      style={{ ["--s" as string]: k }}
                    />
                  );
                })}
              </span>
            );
          })}
        </span>
      ) : (
        <span className="ui-mdpc__varies" aria-hidden="true">
          {t("composer.modelPicker.varies")}
        </span>
      )}
    </div>
  );
});

type FlatRow = {
  key: string;
  sectionId: string;
  groupId: string;
  model: PickerModel;
  selected: boolean;
  closeOnPick: boolean;
  onSelect: (id: string) => void;
  index: number;
};

export function ModelPicker({
  models,
  sections,
  value,
  defaultValue,
  onChange,
  thinking,
  defaultThinking = false,
  disabled,
  "data-tour": tour,
  effort,
  defaultEffort = "medium",
  effortLabel,
  open,
  defaultOpen = false,
  onOpenChange,
  align = "start",
  side = "bottom",
  footerAction,
  renderHoverCard,
  className,
}: ModelPickerProps) {
  const { t, i18n } = useTranslation();
  const uid = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const flyoutRef = useRef<HTMLDivElement>(null);
  const sectionRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const scrollLockUntilRef = useRef(0);
  const hoverCloseTimerRef = useRef<number | null>(null);

  // Every value works on its own; pass the value and its callback to keep the truth outside
  const [innerValue, setInnerValue] = useState(defaultValue ?? models[0]?.id);
  const [innerOpen, setInnerOpen] = useState(defaultOpen);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [flyoutPos, setFlyoutPos] = useState<{ top: number; left: number; side: "right" | "left" } | null>(null);
  const chosenId = value ?? innerValue;
  const isThinking = thinking ?? defaultThinking;
  const effortNow = effort ?? defaultEffort;
  const isOpen = !disabled && (open ?? innerOpen);
  useEffect(() => { if (disabled) setInnerOpen(false); }, [disabled]);

  const clearHoverTimer = useCallback(() => {
    if (hoverCloseTimerRef.current !== null) {
      window.clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = null;
    }
  }, []);

  const scheduleCloseHover = useCallback(() => {
    clearHoverTimer();
    hoverCloseTimerRef.current = window.setTimeout(() => {
      setHoveredKey(null);
    }, 160);
  }, [clearHoverTimer]);

  useEffect(() => () => clearHoverTimer(), [clearHoverTimer]);

  const chosenIndex = Math.max(0, models.findIndex((m) => m.id === chosenId));
  const chosen = models[chosenIndex];

  const effectiveSections = useMemo<PickerSection[]>(() => {
    if (sections && sections.length > 0) return sections;
    return [
      {
        id: "chat",
        label: t("composer.modelPicker.model"),
        groups: [
          {
            id: "chat",
            selectedId: chosenId,
            onSelect: (id) => {
              if (id !== chosenId) onChange?.(id);
            },
            closeOnPick: true,
            models,
          },
        ],
      },
    ];
  }, [sections, models, chosenId, onChange, t]);

  const hasTabs = Boolean(sections && sections.length > 1);

  const { aboveTableGroups, tableSections } = useMemo(() => {
    const first = effectiveSections[0];
    if (!first) {
      return { aboveTableGroups: [] as PickerGroup[], tableSections: effectiveSections };
    }
    const leading: PickerGroup[] = [];
    const rest: PickerGroup[] = [];
    let collectingLeading = true;
    for (const group of first.groups) {
      if (collectingLeading && group.aboveTable) {
        leading.push(group);
      } else {
        collectingLeading = false;
        rest.push(group);
      }
    }
    if (leading.length === 0) {
      return { aboveTableGroups: leading, tableSections: effectiveSections };
    }
    const nextSections: PickerSection[] = [
      ...(rest.length > 0 ? [{ ...first, groups: rest }] : []),
      ...effectiveSections.slice(1),
    ];
    return { aboveTableGroups: leading, tableSections: nextSections };
  }, [effectiveSections]);

  const hasAboveTable = aboveTableGroups.length > 0;
  const firstSectionId = effectiveSections[0]?.id ?? "chat";

  const flatRows = useMemo<FlatRow[]>(() => {
    const rows: FlatRow[] = [];
    for (const group of aboveTableGroups) {
      for (const model of group.models) {
        rows.push({
          key: `${firstSectionId}:${group.id}:${model.id}`,
          sectionId: firstSectionId,
          groupId: group.id,
          model,
          selected: model.id === group.selectedId,
          closeOnPick: group.closeOnPick !== false,
          onSelect: group.onSelect,
          index: rows.length,
        });
      }
    }
    for (const section of tableSections) {
      for (const group of section.groups) {
        for (const model of group.models) {
          rows.push({
            key: `${section.id}:${group.id}:${model.id}`,
            sectionId: section.id,
            groupId: group.id,
            model,
            selected: model.id === group.selectedId,
            closeOnPick: group.closeOnPick !== false,
            onSelect: group.onSelect,
            index: rows.length,
          });
        }
      }
    }
    return rows;
  }, [aboveTableGroups, tableSections, firstSectionId]);

  const chosenRowIndex = useMemo(() => {
    const primary = flatRows.findIndex((r) => r.closeOnPick && r.selected);
    if (primary >= 0) return primary;
    const byId = flatRows.findIndex((r) => r.model.id === chosenId);
    return Math.max(0, byId);
  }, [flatRows, chosenId]);

  const [activeSectionId, setActiveSectionId] = useState<string>(effectiveSections[0]?.id ?? "");
  const currentSectionId = effectiveSections.some((s) => s.id === activeSectionId)
    ? activeSectionId
    : (effectiveSections[0]?.id ?? "");

  /** The row the arrows (or the pointer) are on, and whether someone is actually pointing at a row */
  const [active, setActive] = useState(chosenRowIndex);
  const [pointing, setPointing] = useState(false);
  const safeActive = flatRows[active] ? active : chosenRowIndex;
  const litRow = flatRows[pointing ? safeActive : chosenRowIndex] ?? flatRows[0];
  const lit = litRow?.model;

  /* ---------- Opening and closing ---------- */

  const resetOpenState = () => {
    clearHoverTimer();
    setHoveredKey(null);
    setFlyoutPos(null);
    setActive(chosenRowIndex);
    setPointing(false);
    setActiveSectionId(flatRows[chosenRowIndex]?.sectionId ?? effectiveSections[0]?.id ?? "");
  };

  const setOpen = (next: boolean, focus?: "list" | "trigger") => {
    if (next !== isOpen) {
      if (next) resetOpenState();
      else {
        clearHoverTimer();
        setHoveredKey(null);
        setFlyoutPos(null);
      }
      setInnerOpen(next);
      onOpenChange?.(next);
    }
    // Focus only moves for people – a parent opening the menu through `open` leaves the focus where it is
    if (focus === "list") requestAnimationFrame(() => listRef.current?.focus({ preventScroll: true }));
    if (focus === "trigger") triggerRef.current?.focus({ preventScroll: true });
  };
  // The parent may open the menu itself – start on the chosen row
  const wasOpen = useRef(isOpen);
  useEffect(() => {
    if (isOpen && !wasOpen.current) resetOpenState();
    wasOpen.current = isOpen;
  }, [isOpen, chosenRowIndex]); // eslint-disable-line react-hooks/exhaustive-deps

  // Near the edge of the screen the menu slides in just enough to stay whole
  const popRef = useRef<HTMLDivElement>(null);
  const [shift, setShift] = useState(0);
  useLayoutEffect(() => {
    if (!isOpen) return;
    const measure = () => {
      const trigger = triggerRef.current?.getBoundingClientRect();
      const width = popRef.current?.offsetWidth ?? 0;
      if (!trigger || !width) return;
      const room = document.documentElement.clientWidth;
      const left = align === "end" ? trigger.right - width : trigger.left;
      const margin = 12;
      setShift(
        left < margin
          ? margin - left
          : left + width > room - margin
            ? Math.min(0, room - margin - (left + width))
            : 0,
      );
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [isOpen, align]);

  // While open, a press outside closes it
  useEffect(() => {
    if (!isOpen) return;
    const down = (e: globalThis.PointerEvent) => {
      const target = e.target as Node;
      if (rootRef.current?.contains(target) || flyoutRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", down);
    return () => document.removeEventListener("pointerdown", down);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  const focusInside = () =>
    Boolean(
      rootRef.current?.contains(document.activeElement) ||
        flyoutRef.current?.contains(document.activeElement),
    );

  const closeMenu = () => setOpen(false, focusInside() ? "trigger" : undefined);

  /* ---------- Changing things ---------- */

  const pick = (index: number) => {
    const row = flatRows[index];
    if (!row) return;
    row.onSelect(row.model.id);
    if (row.closeOnPick) {
      setInnerValue(row.model.id);
      setOpen(false, focusInside() ? "trigger" : undefined);
    }
  };

  // The rows get stable handlers, so pointing at one row re-renders only the rows that change
  const latest = useRef({ point: (_i: number) => {}, pick: (_i: number) => {} });
  latest.current.point = (i: number) => {
    setActive(i);
    setPointing(true);
    clearHoverTimer();
    const row = flatRows[i];
    setHoveredKey(row ? row.key : null);
  };
  latest.current.pick = (i: number) => pick(i);
  const onPoint = useCallback((i: number) => latest.current.point(i), []);
  const onPick = useCallback((i: number) => latest.current.pick(i), []);

  const hoveredRow = hoveredKey ? flatRows.find((r) => r.key === hoveredKey) : undefined;
  const hoverCardContent =
    isOpen && hoveredRow && renderHoverCard
      ? renderHoverCard(hoveredRow.model, { closeMenu })
      : null;
  const showFlyout = Boolean(hoverCardContent);

  // Position the hover flyout card beside the popover, flipping left if clipped on the right edge
  useLayoutEffect(() => {
    if (!showFlyout || !popRef.current) return;
    const update = () => {
      if (!popRef.current) return;
      const pr = popRef.current.getBoundingClientRect();
      const fr = flyoutRef.current?.getBoundingClientRect();
      const fw = fr && fr.width > 0 ? fr.width : 276;
      const fh = fr && fr.height > 0 ? fr.height : 220;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const margin = 12;

      const spaceRight = vw - pr.right - margin;
      const spaceLeft = pr.left - margin;
      const nextSide: "right" | "left" = spaceRight >= fw + 8 || spaceRight >= spaceLeft ? "right" : "left";
      const left = nextSide === "right" ? pr.right : pr.left - fw;
      const top = Math.max(margin, Math.min(vh - fh - margin, pr.top));
      setFlyoutPos({ top, left, side: nextSide });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [showFlyout, hoveredRow?.key, shift, side, align]);

  /* ---------- Type Tabs & Scroll-Spy ---------- */

  const jumpToSection = (sectionId: string) => {
    setActiveSectionId(sectionId);
    scrollLockUntilRef.current = Date.now() + 360;
    const listEl = listRef.current;
    const sectionEl = sectionRefs.current[sectionId];
    if (!listEl || !sectionEl) return;
    const stickyOffset = hasAboveTable && sectionId !== firstSectionId ? 30 : 4;
    const top = Math.max(0, sectionEl.offsetTop - stickyOffset);
    if (typeof listEl.scrollTo === "function") {
      listEl.scrollTo({ top, behavior: reduced() ? "auto" : "smooth" });
    } else {
      listEl.scrollTop = top;
    }
  };

  const onListScroll = () => {
    if (!hasTabs) return;
    if (Date.now() < scrollLockUntilRef.current) return;
    const listEl = listRef.current;
    if (!listEl) return;
    if (listEl.scrollHeight > listEl.clientHeight && listEl.scrollTop + listEl.clientHeight >= listEl.scrollHeight - 8) {
      const last = effectiveSections[effectiveSections.length - 1];
      if (last) setActiveSectionId(last.id);
      return;
    }
    const threshold = listEl.scrollTop + (hasAboveTable ? 46 : 20);
    let nextId = effectiveSections[0]?.id ?? "";
    for (const section of effectiveSections) {
      const el = sectionRefs.current[section.id];
      if (el && el.offsetTop <= threshold) {
        nextId = section.id;
      }
    }
    if (nextId) setActiveSectionId(nextId);
  };

  const [tabThumb, setTabThumb] = useState<{ x: number; w: number } | null>(null);
  useLayoutEffect(() => {
    if (!isOpen || !hasTabs) return;
    const btn = tabsRef.current?.querySelector<HTMLElement>(`[data-section-tab="${currentSectionId}"]`);
    if (btn) setTabThumb({ x: btn.offsetLeft, w: btn.offsetWidth });
  }, [currentSectionId, isOpen, hasTabs, effectiveSections]);

  const onTabKey = (e: KeyboardEvent) => {
    const idx = effectiveSections.findIndex((s) => s.id === currentSectionId);
    if (idx < 0) return;
    let nextIdx = idx;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % effectiveSections.length;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + effectiveSections.length) % effectiveSections.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = effectiveSections.length - 1;
    else return;
    e.preventDefault();
    const next = effectiveSections[nextIdx];
    jumpToSection(next.id);
    tabsRef.current?.querySelector<HTMLElement>(`[data-section-tab="${next.id}"]`)?.focus();
  };

  /* ---------- Keyboard ---------- */

  const onTriggerKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setOpen(true, "list");
    }
  };
  const onListKey = (e: KeyboardEvent) => {
    const n = flatRows.length;
    if (!n) return;
    const move = (to: number) => {
      e.preventDefault();
      const next = ((to % n) + n) % n;
      setActive(next);
      setPointing(true);
      const nextRow = flatRows[next];
      if (nextRow) {
        const rowEl = listRef.current?.querySelector<HTMLElement>(`[id="${uid}-opt-${next}"]`);
        rowEl?.scrollIntoView?.({ block: "nearest" });
        if (hasTabs) {
          scrollLockUntilRef.current = Date.now() + 260;
          setActiveSectionId(nextRow.sectionId);
        }
      }
    };
    if (e.key === "ArrowDown") move(safeActive + 1);
    else if (e.key === "ArrowUp") move(safeActive - 1);
    else if (e.key === "Home") move(0);
    else if (e.key === "End") move(n - 1);
    else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      pick(safeActive);
    }
  };
  const onRootKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !isOpen) return;
    e.stopPropagation();
    setOpen(false, "trigger");
  };

  /* ---------- What the last row says ---------- */

  const customCaption = lit?.captionText ?? lit?.caption;
  const credits = customCaption === undefined ? finite(lit?.creditsPerM) : undefined;
  const price = customCaption === undefined ? finite(lit?.pricePerM) : undefined;
  const rolled = useRolling({ credits: credits ?? 0, price: price ?? 0 }, 560);
  const fmtCredits = (value: number) => new Intl.NumberFormat(i18n.resolvedLanguage ?? i18n.language).format(Math.round(value));
  const caption = customCaption !== undefined
    ? customCaption
    : credits !== undefined
      ? t("composer.modelPicker.creditRate", { credits: fmtCredits(rolled.credits ?? credits) })
      : price === undefined
        ? lit?.description
        : t("composer.modelPicker.rate", { price: dollars(rolled.price ?? price, price) });
  const spoken = customCaption !== undefined
    ? customCaption
    : credits !== undefined
      ? t("composer.modelPicker.creditRate", { credits: fmtCredits(credits) })
      : price === undefined
        ? lit?.description
        : t("composer.modelPicker.rate", { price: dollars(price, price) });

  // Ids by position – a model id may hold spaces or slashes, which an element id can't
  const activeId = flatRows[safeActive] ? `${uid}-opt-${safeActive}` : undefined;

  let rowCursor = 0;

  return (
    <div
      ref={rootRef}
      className={["ui-mdpc", className].filter(Boolean).join(" ")}
      onClick={(event) => event.stopPropagation()}
      data-open={isOpen ? "" : undefined}
      data-align={align}
      data-side={side}
      onKeyDown={onRootKey}
      onBlur={(e) => {
        const next = e.relatedTarget as Node | null;
        if (
          isOpen &&
          next &&
          !rootRef.current?.contains(next) &&
          !flyoutRef.current?.contains(next)
        ) {
          setOpen(false);
        }
      }}
    >
      <style href="ui-model-picker-clean" precedence="default">
        {css}
      </style>

      <button
        ref={triggerRef}
        disabled={disabled}
        data-tour={tour}
        type="button"
        className="ui-mdpc__trigger"
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-controls={`${uid}-menu`}
        aria-label={`${t("composer.modelPicker.title")} · ${chosen?.name} · ${t(`composer.reasoningEffort.options.${isThinking ? effortNow : "low"}.label`)}`}
        onClick={() => setOpen(!isOpen, isOpen ? undefined : "list")}
        onKeyDown={onTriggerKey}
      >
        {chosen?.icon ? (
          <span className="inline-flex shrink-0 items-center justify-center" aria-hidden="true">
            {chosen.icon}
          </span>
        ) : null}
        <span className="ui-mdpc__name" title={chosen?.name}>
          <Swap id={chosen?.id ?? "none"}>{chosen?.name ?? t("composer.modelPicker.title")}</Swap>
        </span>
        {effortLabel ? (
          <span className="ui-mdpc__trigger-effort">{effortLabel}</span>
        ) : null}
        <ChevronIcon />
      </button>

      <div
        id={`${uid}-menu`}
        ref={popRef}
        className="ui-mdpc__pop"
        style={shift ? { translate: `${shift}px 0` } : undefined}
        role="dialog"
        aria-label={t("composer.modelPicker.title")}
        inert={!isOpen}
        onPointerEnter={clearHoverTimer}
        onPointerLeave={() => {
          setPointing(false);
          scheduleCloseHover();
        }}
      >
        <div className="ui-mdpc__card">
          {hasTabs && (
            <div
              ref={tabsRef}
              className="ui-mdpc__tabs"
              role="tablist"
              aria-label={t("composer.modelPicker.title")}
              style={tabThumb ? { ["--tx" as string]: `${tabThumb.x}px`, ["--tw" as string]: `${tabThumb.w}px` } : undefined}
              onKeyDown={onTabKey}
              onPointerEnter={scheduleCloseHover}
            >
              <span className="ui-mdpc__tab-thumb" aria-hidden="true" />
              {effectiveSections.map((section) => {
                const isSelected = currentSectionId === section.id;
                return (
                  <button
                    key={section.id}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    tabIndex={isSelected ? 0 : -1}
                    data-section-tab={section.id}
                    className="ui-mdpc__tab"
                    onClick={() => jumpToSection(section.id)}
                  >
                    <span className="ui-mdpc__tab-label">{section.label}</span>
                    {section.count !== undefined && (
                      <span className="ui-mdpc__tab-count">{section.count}</span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {!hasAboveTable && (
            <div className="ui-mdpc__head" aria-hidden="true">
              <span>{t("composer.modelPicker.model")}</span>
              <span className="ui-mdpc__cols" title={t("composer.modelPicker.relative")}>
                {STRENGTHS.map((s) => (
                  <span key={s.key}>{t(`composer.modelPicker.${s.key}`)}</span>
                ))}
              </span>
            </div>
          )}

          {flatRows.length === 0 && <div className="ui-mdpc__empty">{t("composer.modelPicker.empty")}</div>}
          <div
            ref={listRef}
            className="ui-mdpc__list"
            role="listbox"
            aria-label={t("composer.modelPicker.title")}
            tabIndex={0}
            aria-activedescendant={isOpen ? activeId : undefined}
            data-pointing={pointing ? "" : undefined}
            onKeyDown={onListKey}
            onScroll={onListScroll}
            onPointerLeave={() => {
              setPointing(false);
              scheduleCloseHover();
            }}
          >
            {hasAboveTable && (
              <div
                className="ui-mdpc__above-table"
                data-section-id={hasTabs ? firstSectionId : undefined}
                ref={
                  hasTabs
                    ? (el) => {
                        sectionRefs.current[firstSectionId] = el;
                      }
                    : undefined
                }
              >
                {aboveTableGroups.map((group) => (
                  <div key={group.id} className="ui-mdpc__group-wrap" data-group-id={group.id}>
                    {group.label && (
                      <div className="ui-mdpc__above-head" aria-hidden="true">
                        {group.label}
                      </div>
                    )}
                    {group.models.map((m) => {
                      const row = flatRows[rowCursor++];
                      if (!row) return null;
                      return (
                        <Option
                          key={row.key}
                          model={m}
                          index={row.index}
                          optionId={`${uid}-opt-${row.index}`}
                          selected={row.selected}
                          active={row.index === safeActive}
                          lit={row.index === litRow?.index}
                          onPoint={onPoint}
                          onPick={onPick}
                        />
                      );
                    })}
                  </div>
                ))}
              </div>
            )}

            {hasAboveTable && tableSections.length > 0 && (
              <div className="ui-mdpc__head ui-mdpc__head--sticky" aria-hidden="true">
                <span>{t("composer.modelPicker.model")}</span>
                <span className="ui-mdpc__cols" title={t("composer.modelPicker.relative")}>
                  {STRENGTHS.map((s) => (
                    <span key={s.key}>{t(`composer.modelPicker.${s.key}`)}</span>
                  ))}
                </span>
              </div>
            )}

            {hasTabs
              ? tableSections.map((section, sectionIndex) => {
                  const isFirstTableSection = sectionIndex === 0;
                  const isContinuationOfFirst = hasAboveTable && section.id === firstSectionId;
                  const hideSecHead =
                    isContinuationOfFirst || (isFirstTableSection && Boolean(section.groups[0]?.label));
                  return (
                    <div
                      key={section.id}
                      className="ui-mdpc__section"
                      data-section-id={isContinuationOfFirst ? undefined : section.id}
                      data-section-continuation={isContinuationOfFirst ? section.id : undefined}
                      ref={
                        isContinuationOfFirst
                          ? undefined
                          : (el) => {
                              sectionRefs.current[section.id] = el;
                            }
                      }
                    >
                      {!hideSecHead && (
                        <div className="ui-mdpc__sec-head" aria-hidden="true">
                          {section.label}
                        </div>
                      )}
                      {section.groups.map((group) => (
                        <div key={group.id} className="ui-mdpc__group-wrap" data-group-id={group.id}>
                          {group.label && (
                            <div className="ui-mdpc__sub-head" aria-hidden="true">
                              {group.label}
                            </div>
                          )}
                          {group.models.map((m) => {
                            const row = flatRows[rowCursor++];
                            if (!row) return null;
                            return (
                              <Option
                                key={row.key}
                                model={m}
                                index={row.index}
                                optionId={`${uid}-opt-${row.index}`}
                                selected={row.selected}
                                active={row.index === safeActive}
                                lit={row.index === litRow?.index}
                                onPoint={onPoint}
                                onPick={onPick}
                              />
                            );
                          })}
                        </div>
                      ))}
                    </div>
                  );
                })
              : flatRows.slice(rowCursor).map((row) => (
                  <Option
                    key={row.key}
                    model={row.model}
                    index={row.index}
                    optionId={`${uid}-opt-${row.index}`}
                    selected={row.selected}
                    active={row.index === safeActive}
                    lit={row.index === litRow?.index}
                    onPoint={onPoint}
                    onPick={onPick}
                  />
                ))}
          </div>

          {footerAction ? (
            <div className="ui-mdpc__action-wrap" onPointerEnter={scheduleCloseHover}>
              <button
                type="button"
                className="ui-mdpc__action"
                onClick={() => {
                  setOpen(false);
                  footerAction.onClick();
                }}
              >
                <span>{footerAction.label}</span>
              </button>
            </div>
          ) : null}
        </div>

        {/* The last row: what the model you point at costs you */}
        <div className="ui-mdpc__foot" onPointerEnter={scheduleCloseHover}>
          <span className="ui-mdpc__caption" aria-hidden="true">
            <Swap id={litRow?.key ?? "rate"}>{caption}</Swap>
          </span>
          <span className="ui-mdpc__keys" aria-hidden="true">
            <kbd>↑↓</kbd>
            <kbd>↵</kbd>
          </span>
          <span className="ui-mdpc__sr" aria-live="polite">
            {isOpen ? spoken : ""}
          </span>
        </div>
      </div>

      {showFlyout && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={flyoutRef}
              data-ui-mdpc-flyout=""
              onPointerEnter={clearHoverTimer}
              onPointerLeave={scheduleCloseHover}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  setOpen(false, "trigger");
                }
              }}
              style={
                flyoutPos
                  ? {
                      position: "fixed",
                      top: flyoutPos.top,
                      left: flyoutPos.left,
                      zIndex: 80,
                      paddingLeft: flyoutPos.side === "right" ? 8 : 0,
                      paddingRight: flyoutPos.side === "left" ? 8 : 0,
                    }
                  : { position: "fixed", top: -9999, left: -9999, zIndex: 80 }
              }
            >
              {hoverCardContent}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

const css = /* css */ `
/* Colors and motion as variables – override them on .ui-mdpc */
.ui-mdpc {
  --ui-mdpc-card: #ffffff;
  --ui-mdpc-strong: var(--aui-ink, #000000);
  --ui-mdpc-ink: var(--aui-ink, rgba(0, 0, 0, 0.88));
  --ui-mdpc-text: var(--aui-muted, rgba(0, 0, 0, 0.61));
  --ui-mdpc-muted: var(--aui-muted, rgba(0, 0, 0, 0.45));
  --ui-mdpc-faint: var(--aui-placeholder, rgba(0, 0, 0, 0.27));
  --ui-mdpc-icon: var(--aui-muted, rgba(0, 0, 0, 0.447));
  --ui-mdpc-line: var(--aui-border, rgba(0, 0, 0, 0.06));
  --ui-mdpc-line-strong: rgba(0, 0, 0, 0.1);
  --ui-mdpc-fill: rgba(0, 0, 0, 0.06);
  --ui-mdpc-wash: var(--aui-subtle, rgba(0, 0, 0, 0.03));
  --ui-mdpc-bar: rgba(0, 0, 0, 0.2);
  --ui-mdpc-bar-off: rgba(0, 0, 0, 0.06);
  --ui-mdpc-switch: rgba(0, 0, 0, 0.1);
  --ui-mdpc-knob: #ffffff;
  --ui-mdpc-knob-on: #ffffff;
  --ui-mdpc-accent: var(--aui-primary, rgba(0, 0, 0, 0.88));
  --ui-mdpc-focus: var(--aui-focus, rgba(0, 0, 0, 0.72));
  /* Strokes are shadows: a 0.5px hairline plus a soft lift */
  --ui-mdpc-shadow-tile: 0 0 0 0.5px rgba(0, 0, 0, 0.1), 0 1px 1px -1px rgba(0, 0, 0, 0.1);
  --ui-mdpc-shadow-pop: var(--aui-shadow-popover, 0 0 0 0.5px rgba(0, 0, 0, 0.08), 0 12px 28px -10px rgba(0, 0, 0, 0.16), 0 1px 2px 0 rgba(0, 0, 0, 0.05));
  --ui-mdpc-ease: cubic-bezier(0.32, 0.72, 0.24, 1);
  position: relative;
  display: inline-block;
  max-width: 100%;
  min-width: 0;
  font-family: var(--aui-font, "Inter", "InterVariable", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif);
  font-size: 13px;
  line-height: 20px;
  font-weight: 400;
  color: var(--ui-mdpc-ink);
  text-align: left;
  -webkit-font-smoothing: antialiased;
}
.ui-mdpc *, .ui-mdpc *::before, .ui-mdpc *::after { box-sizing: border-box; }
:where(.ui-mdpc) button { appearance: none; margin: 0; padding: 0; border: 0; background: none; font: inherit; color: inherit; text-align: inherit; cursor: pointer; -webkit-tap-highlight-color: transparent; }
.ui-mdpc button:focus-visible { outline: 2px solid var(--ui-mdpc-focus); outline-offset: 2px; }
.ui-mdpc svg { display: block; flex: none; }
.ui-mdpc b { font-weight: 500; color: var(--ui-mdpc-ink); }
.ui-mdpc__sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }

/* ----- Trigger: a quiet button – name and a small chevron ----- */
.ui-mdpc__trigger { display: inline-flex; align-items: center; gap: 6px; max-width: 100%; height: 28px; padding: 0 6px 0 6px; border-radius: calc(var(--aui-radius, 7px) - 1px); font-weight: 500; color: var(--ui-mdpc-text); white-space: nowrap; transition: background-color 160ms ease, color 160ms ease; }
.ui-mdpc__trigger:hover, .ui-mdpc[data-open] .ui-mdpc__trigger { background: var(--ui-mdpc-wash); color: var(--ui-mdpc-ink); }
.ui-mdpc__name { display: grid; min-width: 0; }
.ui-mdpc__trigger-effort { flex: none; font-weight: 400; color: var(--ui-mdpc-muted); white-space: nowrap; }
.ui-mdpc__chevron { margin-left: -2px; color: var(--ui-mdpc-icon); transition: transform 300ms var(--ui-mdpc-ease); }
.ui-mdpc[data-open] .ui-mdpc__trigger .ui-mdpc__chevron { transform: rotate(180deg); }

/* Glyph: a small white tile with a hairline */
.ui-mdpc__glyph { display: grid; flex: none; place-items: center; width: 20px; height: 20px; overflow: hidden; border-radius: 5px; background: var(--ui-mdpc-card); box-shadow: var(--ui-mdpc-shadow-tile); font-size: 10px; font-weight: 500; line-height: 1; color: var(--ui-mdpc-strong); }
.ui-mdpc__glyph > svg, .ui-mdpc__glyph > img { width: 12px; height: 12px; }

/* ----- Menu: one white popover, unfolds softly from the trigger ----- */
.ui-mdpc__pop {
  position: absolute;
  z-index: 30;
  top: calc(100% + 6px);
  left: 0;
  width: min(364px, calc(100vw - 32px));
  max-height: calc(100dvh - 24px);
  overflow-y: auto;
  overscroll-behavior: contain;
  container-type: inline-size;
  border-radius: var(--aui-radius-lg, 10px);
  background: var(--aui-overlay, var(--ui-mdpc-card));
  box-shadow: var(--ui-mdpc-shadow-pop);
  transform-origin: top left;
  opacity: 0;
  visibility: hidden;
  transform: translateY(-4px) scale(0.96);
  transition: opacity 160ms ease, transform 220ms var(--ui-mdpc-ease), visibility 0s linear 220ms;
}
.ui-mdpc[data-align="end"] .ui-mdpc__pop { left: auto; right: 0; transform-origin: top right; }
.ui-mdpc[data-side="top"] .ui-mdpc__pop { top: auto; bottom: calc(100% + 6px); transform-origin: bottom left; transform: translateY(4px) scale(0.96); }
.ui-mdpc[data-side="top"][data-align="end"] .ui-mdpc__pop { transform-origin: bottom right; }
.ui-mdpc[data-open] .ui-mdpc__pop { opacity: 1; visibility: visible; transform: none; transition: opacity 200ms ease, transform 320ms var(--ui-mdpc-ease), visibility 0s; }

.ui-mdpc__card { padding: 4px; }
/* ----- Top type tabs: sliding thumb mirroring the effort segmented control ----- */
.ui-mdpc__tabs { position: relative; display: flex; align-items: center; gap: 2px; padding: 2px; margin: 2px 2px 4px; border-radius: calc(var(--aui-radius, 7px) - 1px); background: var(--ui-mdpc-wash); box-shadow: inset 0 0 0 0.5px var(--ui-mdpc-line); }
.ui-mdpc__tab-thumb { position: absolute; top: 2px; bottom: 2px; left: 0; width: var(--tw, 0); border-radius: calc(var(--aui-radius-sm, 5px) - 0.5px); background: var(--ui-mdpc-tab-thumb, var(--ui-mdpc-card)); box-shadow: 0 0 0 0.5px var(--ui-mdpc-line-strong), 0 1px 2px rgba(0, 0, 0, 0.06); transform: translateX(var(--tx, 0)); transition: transform 240ms var(--ui-mdpc-ease), width 240ms var(--ui-mdpc-ease); pointer-events: none; }
.ui-mdpc__tab { position: relative; flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: 4px; height: 24px; padding: 0 6px; border-radius: calc(var(--aui-radius-sm, 5px) - 0.5px); font-size: 12px; font-weight: 500; line-height: 16px; color: var(--ui-mdpc-muted); white-space: nowrap; text-align: center !important; transition: color 160ms ease; }
.ui-mdpc__tab[aria-selected="true"] { color: var(--ui-mdpc-strong); }
.ui-mdpc__tab[aria-selected="false"]:hover { color: var(--ui-mdpc-ink); }
.ui-mdpc__tab-count { font-size: 10px; font-weight: 500; line-height: 12px; color: var(--ui-mdpc-faint); font-variant-numeric: tabular-nums; }
.ui-mdpc__tab[aria-selected="true"] .ui-mdpc__tab-count { color: var(--ui-mdpc-muted); }

.ui-mdpc__head { display: flex; align-items: center; justify-content: space-between; gap: 12px; height: 26px; padding: 2px 8px 0; font-size: 10px; font-weight: 500; line-height: 16px; letter-spacing: 0.5px; text-transform: uppercase; color: var(--ui-mdpc-muted); }
.ui-mdpc__head--sticky { position: sticky; top: 0; z-index: 2; background: var(--aui-overlay, var(--ui-mdpc-card)); }
.ui-mdpc__above-table { padding-bottom: 4px; margin-bottom: 2px; border-bottom: 0.5px solid var(--ui-mdpc-line); }
.ui-mdpc__above-head { display: flex; align-items: center; height: 24px; padding: 2px 8px 0; font-size: 10px; font-weight: 500; line-height: 16px; letter-spacing: 0.5px; text-transform: uppercase; color: var(--ui-mdpc-muted); }
.ui-mdpc__cols { display: grid; grid-template-columns: repeat(3, 40px); gap: 8px; }
.ui-mdpc__cols > span { display: flex; justify-content: center; white-space: nowrap; }

/* ----- Rows ----- */
.ui-mdpc__list { display: grid; gap: 0; border-radius: calc(var(--aui-radius-sm, 5px) + 1px); outline: none; position: relative; max-height: min(360px, 50vh); overflow-y: auto; scroll-behavior: smooth; overscroll-behavior: contain; }
.ui-mdpc__section + .ui-mdpc__section { margin-top: 4px; padding-top: 4px; border-top: 0.5px solid var(--ui-mdpc-line); }
.ui-mdpc__sec-head { padding: 4px 8px 2px; font-size: 10px; font-weight: 500; line-height: 14px; letter-spacing: 0.4px; text-transform: uppercase; color: var(--ui-mdpc-muted); }
.ui-mdpc__sub-head { padding: 4px 8px 1px; font-size: 10px; font-weight: 500; line-height: 14px; color: var(--ui-mdpc-faint); }
/* No models: one quiet line instead of an empty menu */
.ui-mdpc__empty { padding: 14px 8px; font-size: 12px; line-height: 16px; color: var(--ui-mdpc-muted); text-align: center; }
.ui-mdpc__option { display: flex; align-items: center; gap: 10px; min-height: 44px; padding: 6px 8px; border-radius: calc(var(--aui-radius-sm, 5px) + 1px); cursor: pointer; transition: background-color 90ms ease-out, opacity 200ms ease; }
/* The fill appears crisply on the row under the pointer and fades out when the pointer leaves the list */
.ui-mdpc__list[data-pointing] .ui-mdpc__option[data-active] { background: var(--ui-mdpc-fill); }
.ui-mdpc__list:focus-visible { outline: none; }
.ui-mdpc__list:focus-visible .ui-mdpc__option[data-active] { background: var(--ui-mdpc-fill); outline: 2px solid var(--ui-mdpc-focus); outline-offset: -2px; }
.ui-mdpc__list[data-pointing] .ui-mdpc__option:not([data-active]) { opacity: 0.55; }
.ui-mdpc__text { display: grid; flex: 1; min-width: 0; }
.ui-mdpc__title { display: flex; align-items: center; gap: 4px; min-width: 0; font-weight: 500; color: var(--ui-mdpc-strong); }
.ui-mdpc__title-name { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.ui-mdpc__badge { flex: none; padding: 1px 5px; border-radius: 4px; background: var(--ui-mdpc-fill); font-size: 10px; line-height: 14px; font-weight: 500; color: var(--ui-mdpc-text); }
.ui-mdpc__group { padding: 8px 8px 4px; font-size: 10px; line-height: 14px; font-weight: 500; letter-spacing: 0.05em; text-transform: uppercase; color: var(--ui-mdpc-muted); }
.ui-mdpc__list > :first-child .ui-mdpc__group { padding-top: 2px; }
.ui-mdpc__group-wrap + .ui-mdpc__group-wrap { margin-top: 4px; padding-top: 4px; border-top: 0.5px solid var(--ui-mdpc-line); }
.ui-mdpc__action-wrap { margin: 4px -4px 0; padding: 4px 4px 0; border-top: 0.5px solid var(--ui-mdpc-line); }
.ui-mdpc__action { display: flex; align-items: center; width: 100%; height: 30px; padding: 0 8px; border-radius: calc(var(--aui-radius-sm, 5px) + 1px); font-size: 12px; color: var(--ui-mdpc-text); transition: background-color 90ms ease-out, color 120ms ease; }
.ui-mdpc__action:hover { background: var(--ui-mdpc-fill); color: var(--ui-mdpc-ink); }
.ui-mdpc__accessory { display: flex; flex: none; align-items: center; justify-content: flex-end; gap: 6px; min-width: 72px; }
.ui-mdpc__check { color: var(--ui-mdpc-accent); animation: ui-mdpc-pop 320ms var(--ui-mdpc-ease) both; }
.ui-mdpc__desc { overflow: hidden; font-size: 11px; line-height: 15px; color: var(--ui-mdpc-text); white-space: nowrap; text-overflow: ellipsis; }

/* Strength bars: five small segments each. The lit row fills them one after another, in the accent */
.ui-mdpc__bars { display: grid; flex: none; grid-template-columns: repeat(3, 40px); gap: 8px; }
.ui-mdpc__meter { display: grid; grid-template-columns: repeat(5, 1fr); gap: 2px; height: 4px; }
.ui-mdpc__seg { border-radius: 1px; background: var(--ui-mdpc-bar-off); transition: background-color 180ms ease, transform 260ms var(--ui-mdpc-ease); }
.ui-mdpc__seg[data-on] { background: var(--ui-mdpc-bar); }
.ui-mdpc__seg[data-half] { background: linear-gradient(90deg, var(--ui-mdpc-bar) 0 50%, var(--ui-mdpc-bar-off) 50% 100%); }
.ui-mdpc__option[data-lit] .ui-mdpc__seg[data-on] { background: var(--ui-mdpc-accent); transition-delay: calc(var(--c) * 70ms + var(--s) * 45ms); animation: ui-mdpc-fill 360ms var(--ui-mdpc-ease) both; animation-delay: calc(var(--c) * 70ms + var(--s) * 45ms); }
.ui-mdpc__option[data-lit] .ui-mdpc__seg[data-half] { background: linear-gradient(90deg, var(--ui-mdpc-accent) 0 50%, var(--ui-mdpc-bar-off) 50% 100%); transition-delay: calc(var(--c) * 70ms + var(--s) * 45ms); animation: ui-mdpc-fill 360ms var(--ui-mdpc-ease) both; animation-delay: calc(var(--c) * 70ms + var(--s) * 45ms); }
.ui-mdpc__varies { flex: none; width: 136px; font-size: 12px; line-height: 16px; color: var(--ui-mdpc-muted); text-align: center; }

/* ----- Switches and effort ----- */
.ui-mdpc__settings { margin: 4px -4px 0; padding: 4px 4px 0; border-top: 0.5px solid var(--ui-mdpc-line); }
.ui-mdpc__toggle { display: flex; align-items: center; gap: 10px; width: 100%; height: 32px; padding: 0 8px; border-radius: calc(var(--aui-radius-sm, 5px) + 1px); color: var(--ui-mdpc-ink); transition: background-color 90ms ease-out; }
.ui-mdpc__toggle:hover { background: var(--ui-mdpc-fill); }
.ui-mdpc__toggle-icon { display: grid; flex: none; place-items: center; width: 20px; color: var(--ui-mdpc-icon); transition: color 200ms ease; }
.ui-mdpc__toggle[aria-checked="true"] .ui-mdpc__toggle-icon { color: var(--ui-mdpc-ink); }
.ui-mdpc__toggle-label { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
/* Switch: a soft square track – no full pill – monochrome fill when on */
.ui-mdpc__switch { position: relative; flex: none; width: 26px; height: 16px; border-radius: 5px; background: var(--ui-mdpc-switch); transition: background-color 220ms ease; }
.ui-mdpc__switch::after { content: ""; position: absolute; top: 2px; left: 2px; width: 12px; height: 12px; border-radius: 3.5px; background: var(--ui-mdpc-knob); box-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.06), 0 1px 2px rgba(0, 0, 0, 0.16); transition: transform 280ms var(--ui-mdpc-ease), background-color 220ms ease; }
.ui-mdpc__toggle[aria-checked="true"] .ui-mdpc__switch { background: var(--ui-mdpc-accent); }
.ui-mdpc__toggle[aria-checked="true"] .ui-mdpc__switch::after { transform: translateX(10px); background: var(--ui-mdpc-knob-on); }
.ui-mdpc__disclosure { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 26px; height: 16px; color: var(--ui-mdpc-icon); transition: transform 180ms var(--ui-mdpc-ease), color 160ms ease; }
.ui-mdpc__disclosure[data-open] { transform: rotate(180deg); color: var(--ui-mdpc-ink); }

.ui-mdpc__fold { display: grid; grid-template-rows: 0fr; opacity: 0; transition: grid-template-rows 420ms var(--ui-mdpc-ease), opacity 220ms ease; }
.ui-mdpc__fold[data-open] { grid-template-rows: 1fr; opacity: 1; transition: grid-template-rows 420ms var(--ui-mdpc-ease), opacity 320ms ease 100ms; }
.ui-mdpc__clip { min-height: 0; overflow: hidden; }
/* Effort: the label lines up with the switch labels, the levels are tab buttons with a fill that slides */
.ui-mdpc__effort { display: flex; align-items: center; gap: 10px; padding: 2px 8px 6px 12px; }
.ui-mdpc__effort-label { flex: 1; min-width: 0; white-space: nowrap; color: var(--ui-mdpc-text); }
/* Each level is as wide as its word; the fill is measured and glides from one to the next */
.ui-mdpc__segmented { position: relative; display: flex; flex: none; gap: 4px; }
.ui-mdpc__thumb { position: absolute; top: 0; bottom: 0; left: 0; width: var(--w, 0); border-radius: var(--aui-radius-sm, 5px); background: var(--ui-mdpc-fill); transform: translateX(var(--x, 0)); transition: transform 220ms var(--ui-mdpc-ease), width 220ms var(--ui-mdpc-ease); }
.ui-mdpc__seg-btn { position: relative; height: 22px; padding: 0 7px; border-radius: var(--aui-radius-sm, 5px); box-shadow: inset 0 0 0 0.5px var(--ui-mdpc-line); font-size: 12px; font-weight: 500; line-height: 16px; color: var(--ui-mdpc-text); text-align: center !important; transition: color 160ms ease, background-color 160ms ease; }
.ui-mdpc__seg-btn[aria-checked="true"] { color: var(--ui-mdpc-ink); }
.ui-mdpc__seg-btn[aria-checked="false"]:hover { background: var(--ui-mdpc-wash); color: var(--ui-mdpc-ink); }

/* ----- Last row: what the model you point at costs you ----- */
.ui-mdpc__foot { display: flex; align-items: center; gap: 8px; min-height: 36px; padding: 6px 8px 6px 12px; border-top: 0.5px solid var(--ui-mdpc-line); }
.ui-mdpc__caption { flex: 1; min-width: 0; overflow: hidden; font-size: 12px; line-height: 16px; color: var(--ui-mdpc-muted); white-space: nowrap; font-variant-numeric: tabular-nums; }
.ui-mdpc__dot { color: var(--ui-mdpc-faint); }
.ui-mdpc__swap { display: grid; min-width: 0; }
.ui-mdpc__swap-item { grid-area: 1 / 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ui-mdpc__swap-item[data-out] + .ui-mdpc__swap-item { animation: ui-mdpc-swap-in 260ms ease backwards; }
.ui-mdpc__swap-item[data-out] { animation: ui-mdpc-swap-out 220ms ease both; }
/* The caption may take two lines – a price or a long description is never cut off on one */
.ui-mdpc__caption .ui-mdpc__swap-item { display: -webkit-box; white-space: normal; text-overflow: clip; overflow-wrap: anywhere; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.ui-mdpc__keys { display: flex; flex: none; gap: 2px; }
.ui-mdpc__keys kbd { display: grid; place-items: center; min-width: 20px; height: 20px; padding: 0 5px; border-radius: var(--aui-radius-sm, 5px); box-shadow: inset 0 0 0 0.5px var(--ui-mdpc-line-strong); font-family: inherit; font-size: 11px; font-weight: 500; line-height: 16px; color: var(--ui-mdpc-muted); }

@keyframes ui-mdpc-swap-in { from { opacity: 0; filter: blur(2px); } }
@keyframes ui-mdpc-swap-out { from { opacity: 1; } to { opacity: 0; filter: blur(2px); } }
@keyframes ui-mdpc-pop { from { opacity: 0; transform: scale(0.6); } }
@keyframes ui-mdpc-fill { 0% { transform: scaleY(1); } 45% { transform: scaleY(1.6); } 100% { transform: scaleY(1); } }

/* Narrow menus: the glyphs in the rows and the key hints give way, effort moves left */
@container (max-width: 300px) {
  .ui-mdpc__option .ui-mdpc__glyph { display: none; }
  .ui-mdpc__keys { display: none; }
  .ui-mdpc__effort { padding-left: 8px; }
}

@media (pointer: coarse) {
  .ui-mdpc__trigger { height: 34px; }
  .ui-mdpc__tab { height: 30px; }
  .ui-mdpc__option { min-height: 52px; }
  .ui-mdpc__toggle { height: 40px; }
  .ui-mdpc__seg-btn { height: 30px; padding: 0 10px; }
  .ui-mdpc__keys { display: none; }
}

@media (prefers-reduced-motion: reduce) {
  .ui-mdpc *, .ui-mdpc *::before, .ui-mdpc *::after { animation: none !important; transition: none !important; }
}

/* Dark mode: follows a .dark class or data-theme="dark" on any ancestor, e.g. <html> */
:where(.dark, [data-theme="dark"]) .ui-mdpc {
  --ui-mdpc-card: #1c1c1e;
  --ui-mdpc-tab-thumb: rgba(255, 255, 255, 0.12);
  --ui-mdpc-strong: var(--aui-ink, #ffffff);
  --ui-mdpc-ink: var(--aui-ink, rgba(255, 255, 255, 0.9));
  --ui-mdpc-text: var(--aui-muted, rgba(255, 255, 255, 0.62));
  --ui-mdpc-muted: var(--aui-muted, rgba(255, 255, 255, 0.46));
  --ui-mdpc-faint: var(--aui-placeholder, rgba(255, 255, 255, 0.3));
  --ui-mdpc-icon: var(--aui-muted, rgba(255, 255, 255, 0.5));
  --ui-mdpc-line: var(--aui-border, rgba(255, 255, 255, 0.08));
  --ui-mdpc-line-strong: rgba(255, 255, 255, 0.12);
  --ui-mdpc-fill: rgba(255, 255, 255, 0.08);
  --ui-mdpc-wash: var(--aui-subtle, rgba(255, 255, 255, 0.04));
  --ui-mdpc-bar: rgba(255, 255, 255, 0.24);
  --ui-mdpc-bar-off: rgba(255, 255, 255, 0.08);
  --ui-mdpc-switch: rgba(255, 255, 255, 0.14);
  --ui-mdpc-knob: #ffffff;
  --ui-mdpc-knob-on: var(--aui-on-primary, #161618);
  --ui-mdpc-accent: var(--aui-primary, rgba(255, 255, 255, 0.9));
  --ui-mdpc-focus: var(--aui-focus, rgba(255, 255, 255, 0.75));
  --ui-mdpc-shadow-tile: 0 0 0 0.5px rgba(255, 255, 255, 0.12), 0 1px 2px rgba(0, 0, 0, 0.4);
  --ui-mdpc-shadow-pop: var(--aui-shadow-popover, 0 0 0 0.5px rgba(255, 255, 255, 0.12), 0 12px 28px -10px rgba(0, 0, 0, 0.6), 0 1px 2px 0 rgba(0, 0, 0, 0.4));
}
:where(.dark, [data-theme="dark"]) .ui-mdpc__glyph { background: #2a2a2d; }
`;
