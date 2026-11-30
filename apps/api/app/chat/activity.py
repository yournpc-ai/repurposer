"""Agent Activity Projection (ADR-087 §3 — Lifecycle Phase 2).

Internal Agent Events → USER-SAFE activity events. The projector is a pure
per-turn state machine: it eats the loop's typed internal events
(``app/agents/tool_loop.py`` LoopEvent — the kernel says WHAT HAPPENED and
never learns what the user is told, U1 裁定) plus the existing name-known
hook, and emits ordered activity frames for the SSE ``assistant.activity``
channel. Zero DB, zero Domain reads, zero Lifecycle predicates — it is a
visibility mechanism, never an authority (对账规则 7/8/10).

Frozen semantics (用户裁定 2026-09-19, PASS WITH CONDITIONS):

- ``kind`` is a USER-SEMANTIC category (read / draft / run / repair),
  never a tool name — the moment kinds name tools this is a Tool Log with
  better branding.
- ``key`` is the user-safe vocabulary identity: read kinds reuse the
  perception registry's ``activity_key`` (referenced, never duplicated);
  the terminal kinds ride the ``chat.activity.*`` family. Each frame's key
  matches its STATUS (the active frame carries the progressive copy, the
  completed frame the past-tense copy) so the wire schema stays flat.
- Continuity ≠ periodic refresh: an ``active`` activity may legitimately
  span a whole LLM window; what is structural is that every active
  activity reaches an explicit terminal (T16-B) — the envelope sweep
  (``sweep``) is the I-PFA-06 终帧律's activity twin: no activity outlives
  its turn.
- The name→kind mapping's canonical owner is THIS module (U6 裁定); the
  declared tool sets (turn_tools / perception registry) are referenced,
  and the pure suite gates that every declared name lands in exactly one
  bucket (drift = loud, never silent).

Rejected-at-the-moment (拒绝当时): a rejection cancels the call's own
half-started activity (params validation can reject AFTER the name-known
frame started one) and opens ONE aggregated ``repair`` span; further
rejections keep the same span (N→1, 对账规则 3).

The repair span's visibility law (言语提交协议批 — 事故③ 修宪): the span
is work-state bookkeeping first, user-facing only when its TERMINAL is
itself a user-relevant fact. It opens SILENTLY (no active frame — the
retry window is an ordinary LLM window, covered by the think row /
StatusLine; narrating the retry itself is 宪法② machinery speech) and its
terminal follows the judgment tree:

- close by an accepted READ (incl. the exploration observation verbs) →
  SILENT: the read's own row narrates the work in flight, and the retried
  terminal may still come — a redirection claim would be premature;
- close by an accepted TERMINAL whose name is among the span's rejected
  names (同形 retry) → SILENT: the final call's own evidence (the dock,
  the reply) is the whole story — nothing was publicly committed, so
  nothing needs accounting;
- close by an accepted TERMINAL whose name is NOT among the rejected
  names, all of which are known (实质工作变化 — the guardrail redirected
  the turn's form, e.g. ask_user → answer) → ONE born-terminal
  COMPLETED frame saying the work change (``chat.activity.repairDone``),
  never a model self-reflection; unprovable (any rejected name unknown —
  a truncation severed it) → SILENT (无依据则不言);
- ``LoopExhausted``, or a failed turn's sweep → ONE born-terminal FAILED
  frame (``chat.activity.repair``) — the honest failure evidence;
- a completed turn's sweep (the retry ended in a bare reply) → SILENT:
  the reply IS the final form.

Silent spans emit nothing and persist nothing; the two terminal frames
carry the span's real elapsed as ``duration_ms`` (the retry window was
genuine server work). The rejection FORENSICS never depend on visibility:
every rejection lands in the projector's ``_rejections`` ledger (tool
name / kind / iteration / detail / at), persisted beside the settled
frames in the activity_forensics row — the user stream stays clean while the
attempt stays auditable.
"""

from __future__ import annotations

import re
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, cast
from uuid import uuid4

from app.agents.tool_loop import (
    LoopEvent,
    LoopExhausted,
    ReadAccepted,
    ReadExecuting,
    ToolProgress,
    TerminalAccepted,
    ToolRejected,
)
from app.chat.activity_receipts import (
    ActivityReceipt,
    ComponentReceipt,
    MusicSearchReceipt,
    MusicSelectionReceipt,
    SfxImportReceipt,
    SfxSearchReceipt,
    SkillReadReceipt,
    SkillSavedReceipt,
    VideoReviewReceipt,
    VideoRevisionReceipt,
    VoiceSearchReceipt,
    VoiceSelectionReceipt,
)

# The user-semantic kind vocabulary (冻结: user-semantic, never tool names).
KIND_READ = "read"
KIND_DRAFT = "draft"
KIND_RUN = "run"
KIND_REPAIR = "repair"
KIND_FOCUS = "focus"
KIND_STEPS = "steps"

_UUID_RE = re.compile(r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b", re.I)
_INTERNAL_ID_RE = re.compile(
    r"\b(?:clip_id|track_id|object_id|snapshot_id|version_id|composition_id|output_id|asset_id|base_clip_id|from_clip_id|to_clip_id)\b(?:\s*[:=]\s*[\w-]+)?"
    r"|\b(?:clp|trk|obj|scn|snap|comp|ver)_[a-zA-Z0-9_-]{2,}\b",
    re.I,
)
_FILE_PATH_RE = re.compile(r"(?:(?:/[\w.-]+){2,}|(?:apps|packages|src)/[\w./-]+)")
_SNAKE_TOOL_RE = re.compile(
    r"\b(?:update_focus|update_steps|set_step_status|set_composition_style|insert_motion_block|update_motion_block|"
    r"insert_visual_component|update_visual_component|insert_visual|update_visual|set_layer_order|animate_object|"
    r"set_mask|set_clip_speed|set_color_grade|inspect_source_frames|search_color_grades|get_color_grades|"
    r"insert_text|edit_text|generate_sfx|edit_audio_clip|set_transition|create_video|"
    r"preview_range|inspect_timeline|inspect_clip)\b"
)

_MOTION_ASPECT_MAP: tuple[tuple[frozenset[str], str], ...] = (
    (frozenset({"camera_preset", "scroll_from_y", "scroll_to_y"}), "camera"),
    (frozenset({"callout_steps", "callout", "cursor"}), "callout"),
    (frozenset({"backdrop_style", "theme", "accent_color", "surface_style", "text_color"}), "style"),
    (frozenset({"items", "bars", "points", "left_items", "right_items", "messages", "steps", "work_steps"}), "content"),
    (frozenset({"headline", "title", "quote", "subheadline", "eyebrow", "brand_name", "tagline", "cta_label", "url_bar"}), "copy"),
    (frozenset({"entrance_duration_s", "highlight_at_s", "reveal_at_s", "highlight_index"}), "timing"),
)


def _clean_user_safe_text(raw: str | None) -> str:
    if not isinstance(raw, str):
        return ""
    cleaned = _UUID_RE.sub("", raw)
    cleaned = _FILE_PATH_RE.sub("", cleaned)
    cleaned = _INTERNAL_ID_RE.sub("", cleaned)
    cleaned = _SNAKE_TOOL_RE.sub("", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" \t\r\n·,:;-–—")
    return cleaned


def sanitize_focus_text(raw: str | None, *, max_len: int = 60) -> str | None:
    """Sanitize a live focus label: user-safe, single-line, length-bounded."""
    cleaned = _clean_user_safe_text(raw)
    if len(cleaned) < 2:
        return None
    if len(cleaned) > max_len:
        cleaned = cleaned[: max_len - 1].rstrip() + "…"
    return cleaned


_VALID_STEP_STATUSES = frozenset({"pending", "in_progress", "done", "skipped", "failed", "stopped"})


def sanitize_steps(raw_steps: Any) -> list[dict[str, str]] | None:
    """Sanitize a progress step list: user-safe titles, validated statuses."""
    if not isinstance(raw_steps, (list, tuple)):
        return None
    out: list[dict[str, str]] = []
    for item in raw_steps:
        if isinstance(item, dict):
            title_raw = item.get("title")
            status_raw = item.get("status")
        else:
            title_raw = getattr(item, "title", None)
            status_raw = getattr(item, "status", None)
        title = sanitize_focus_text(title_raw, max_len=60)
        if not title or status_raw not in _VALID_STEP_STATUSES:
            continue
        out.append({"title": title, "status": str(status_raw)})
    return out or None


def finalize_steps(
    steps: list[dict[str, str]] | None,
    *,
    completed: bool = True,
    all_done: bool = False,
    stopped: bool = False,
) -> list[dict[str, str]] | None:
    """Finalize steps on turn settlement; promotes leftover in_progress items on normal completion."""
    sanitized = sanitize_steps(steps)
    if not sanitized:
        return None
    if not completed:
        if not stopped:
            return sanitized
        return [
            {
                "title": item["title"],
                "status": "stopped" if item["status"] == "in_progress" else item["status"],
            }
            for item in sanitized
        ]
    return [
        {
            "title": item["title"],
            "status": (
                "done"
                if item["status"] == "in_progress"
                or (all_done and item["status"] == "pending")
                else item["status"]
            ),
        }
        for item in sanitized
    ]


def sanitize_snippet(raw: str | None, *, max_len: int = 18) -> str | None:
    """Extract a short user-safe single-line preview snippet."""
    if not isinstance(raw, str):
        return None
    first_line = next((line.strip() for line in raw.splitlines() if line.strip()), "")
    cleaned = _clean_user_safe_text(first_line)
    if not cleaned:
        return None
    if len(cleaned) > max_len:
        cleaned = cleaned[: max_len - 1].rstrip() + "…"
    return cleaned


def _fmt_sec(value: float) -> str:
    rounded = round(float(value), 1)
    if rounded == int(rounded):
        return str(int(rounded))
    return f"{rounded:.1f}"


def _format_window(start: float | None, end: float | None) -> str | None:
    if start is None or end is None:
        return None
    if end <= start:
        return None
    return f"{_fmt_sec(start)}–{_fmt_sec(end)}s"


def project_tool_detail(tool_name: str, params: object | None) -> dict[str, Any] | None:
    """Deterministically project validated editor tool params into a closed,
    user-safe, bilingual-renderable semantic detail payload (never leaks UUIDs,
    clip_ids, track_ids, or raw code)."""
    if params is None:
        return None

    if tool_name == "set_composition_style":
        preset = getattr(params, "preset_id", None)
        if isinstance(preset, str) and preset:
            return {"kind": "style", "preset": preset}
        return None

    if tool_name == "set_color_grade":
        if getattr(params, "clear", False):
            return {"kind": "color_grade", "action": "clear"}
        preset = getattr(params, "preset_id", None)
        scope = getattr(params, "scope", "composition")
        return {
            "kind": "color_grade",
            "scope": scope,
            **({"preset": preset} if isinstance(preset, str) and preset else {}),
        }

    if tool_name == "set_mask":
        shape = getattr(params, "shape", None)
        if isinstance(shape, str) and shape:
            return {"kind": "mask", "shape": shape}
        return None

    if tool_name == "animate_object":
        prop = getattr(params, "property", None)
        mode = getattr(params, "mode", None)
        if isinstance(prop, str) and prop:
            return {"kind": "animate", "property": prop, **({"mode": mode} if isinstance(mode, str) else {})}
        return None

    if tool_name == "set_clip_speed":
        rate = getattr(params, "playback_rate", None)
        if isinstance(rate, (int, float)):
            return {"kind": "speed", "rate": f"{rate:g}x"}
        return None

    if tool_name == "set_layer_order":
        pos = getattr(params, "position", None)
        if isinstance(pos, str) and pos:
            return {"kind": "layer_order", "position": pos}
        return None

    if tool_name == "update_visual":
        return {"kind": "visual_update"}

    if tool_name == "inspect_source_frames":
        return {"kind": "source_frames"}

    if tool_name == "insert_motion_block":
        block = getattr(params, "block_id", None)
        if isinstance(block, str) and block:
            detail: dict[str, Any] = {"kind": "motion_block_insert", "block": block}
            window = _format_window(
                getattr(params, "start_seconds", None),
                getattr(params, "end_seconds", None),
            )
            if window:
                detail["window"] = window
            return detail
        return None

    if tool_name == "update_motion_block":
        patch = getattr(params, "props_patch", None)
        aspects: list[str] = []
        if isinstance(patch, dict):
            keys = set(patch.keys())
            for candidate_keys, aspect in _MOTION_ASPECT_MAP:
                if keys & candidate_keys:
                    aspects.append(aspect)
                if len(aspects) >= 2:
                    break
        detail = {"kind": "motion_block_update"}
        if aspects:
            detail["aspects"] = aspects
        return detail

    if tool_name == "insert_text":
        from_audio = getattr(params, "from_audio_clip_id", None)
        preset = getattr(params, "preset_id", None)
        if from_audio:
            detail = {"kind": "text_caption_from_audio"}
            if isinstance(preset, str) and preset:
                detail["preset"] = preset
            return detail
        raw_text = getattr(params, "text", None)
        if isinstance(raw_text, str) and raw_text.strip():
            detail = {"kind": "text_insert"}
            if isinstance(preset, str) and preset:
                detail["preset"] = preset
            position = getattr(params, "position", None)
            if isinstance(position, str) and position:
                detail["position"] = position
            role = getattr(params, "role", None)
            if isinstance(role, str) and role:
                detail["role"] = role
            if "\n" in raw_text.strip():
                detail["bilingual"] = True
            window = _format_window(
                getattr(params, "start_seconds", None),
                getattr(params, "end_seconds", None),
            )
            if window:
                detail["window"] = window
            snippet = sanitize_snippet(raw_text)
            if snippet:
                detail["snippet"] = snippet
            return detail
        return None

    if tool_name == "edit_text":
        detail = {"kind": "text_edit"}
        scope = getattr(params, "scope", None)
        if isinstance(scope, str) and scope:
            detail["scope"] = scope
        preset = getattr(params, "preset_id", None)
        if isinstance(preset, str) and preset:
            detail["preset"] = preset
        position = getattr(params, "position", None)
        if isinstance(position, str) and position:
            detail["position"] = position
        snippet = sanitize_snippet(getattr(params, "text", None))
        if snippet:
            detail["snippet"] = snippet
        aspects: list[str] = []
        if getattr(params, "color", None) or getattr(params, "highlight_color", None) or getattr(params, "background", None) or getattr(params, "clear_background", False):
            aspects.append("style")
        if getattr(params, "font_size", None) is not None or getattr(params, "align", None):
            aspects.append("layout")
        if aspects:
            detail["aspects"] = aspects
        return detail

    if tool_name == "generate_sfx":
        recipe = getattr(params, "recipe_id", None)
        if isinstance(recipe, str) and recipe:
            return {"kind": "sfx", "recipe": recipe}
        return None

    if tool_name == "edit_audio_clip":
        aspects = []
        if getattr(params, "gain_db", None) is not None:
            aspects.append("gain")
        if getattr(params, "fade_in_seconds", None) is not None or getattr(params, "fade_out_seconds", None) is not None:
            aspects.append("fade")
        if getattr(params, "duck_windows", None) is not None:
            aspects.append("duck")
        if getattr(params, "source_id", None) is not None:
            aspects.append("source")
        detail = {"kind": "audio_edit"}
        if aspects:
            detail["aspects"] = aspects[:2]
        return detail

    if tool_name == "set_transition":
        kind = getattr(params, "kind", None)
        if isinstance(kind, str) and kind:
            return {"kind": "transition", "preset": kind}
        return None

    return None

# Frame statuses (对账规则 6 — the explicit lifecycle).
STATUS_ACTIVE = "active"
STATUS_COMPLETED = "completed"
STATUS_FAILED = "failed"
STATUS_CANCELLED = "cancelled"  # schema-complete; see the module docstring
# Copy keys for the terminal kinds (U7: active/completed status-forms; a
# FAILED frame reuses the ACTIVE key — the ✗ says the work did not land,
# the label keeps saying what the work WAS). The draft kind speaks TWO key
# pairs (2026-09-25 文案批): proposing a plan reads as 整理方案, revising
# existing work reads as 修改 — one kind, picked by tool at open time.
# The draft/run DONE keys ride the live wire only: their settles never
# persist and never render (落定即退役 2026-09-28 draft, 2026-09-29 run —
# the docked plan card / the start speech + RunTaskList receipt is the
# settled evidence; the ONE exception is the storyboard span — its settle
# persists with its honest duration, 分镜不是开工 2026-10-17).
_ACTIVITY_KEYS = {
    KIND_DRAFT: ("chat.activity.draft", "chat.activity.draftDone"),
    KIND_RUN: ("chat.activity.run", "chat.activity.runDone"),
    KIND_REPAIR: ("chat.activity.repair", "chat.activity.repairDone"),
}

# The patch variant's pair (same span anatomy, its own vocabulary): a call
# carrying edits reads as 调整, never as a fresh 设计.
# The video family's own pairs (ADR-145 phase B): same span anatomy —
# silent name_known, open at execute entry, settle persists. Compose and
# targeted revision speak their own vocabularies from the tool itself (the
# two calls are already distinct verbs, no params probe needed).
_VIDEO_DESIGN_KEYS = ("chat.activity.videoDesign", "chat.activity.videoDesignDone")
_VIDEO_REVISE_KEYS = ("chat.activity.videoRevise", "chat.activity.videoReviseDone")
_VIDEO_REVIEW_KEYS = ("chat.activity.videoReview", "chat.activity.videoReviewDone")
_VIDEO_SAVE_KEYS = ("chat.activity.videoSave", "chat.activity.videoSaveDone")
_RECEIPT_TYPES = {
    "video_review": VideoReviewReceipt,
    "component": ComponentReceipt,
    "video_revision": VideoRevisionReceipt,
    "sfx_search": SfxSearchReceipt,
    "sfx_import": SfxImportReceipt,
    "music_search": MusicSearchReceipt,
    "music_selection": MusicSelectionReceipt,
    "voice_search": VoiceSearchReceipt,
    "voice_selection": VoiceSelectionReceipt,
    "skill_read": SkillReadReceipt,
    "skill_saved": SkillSavedReceipt,
}


def _tool_receipt(presentation, receipt: object) -> ActivityReceipt | None:
    expected = _RECEIPT_TYPES.get(presentation.receipt_kind)
    if expected is None or not isinstance(receipt, expected):
        return None
    return cast(ActivityReceipt, receipt)


def _is_storyboard_key(key: str | None) -> bool:
    return key in (
        _VIDEO_DESIGN_KEYS
        + _VIDEO_REVISE_KEYS
        + _VIDEO_REVIEW_KEYS
        + _VIDEO_SAVE_KEYS
    )


# A read's done-form key derives from its registry activity_key by family
# swap (chat.inspecting.* → chat.inspectingDone.*) — the registry stays the
# single vocabulary source, the done family mirrors it in i18n.
_INSPECTING_PREFIX = "chat.inspecting."
_INSPECTING_DONE_PREFIX = "chat.inspectingDone."
# The failed-form family (ADR-102 §5): an unreadable read settles FAILED with
# this mirror — the done family's honest counterweight, never a silent lie.
_INSPECTING_FAILED_PREFIX = "chat.inspectingFailed."

# The work-session family (iter-2 ⑥, N-57): ``chat.explore.searching`` is
# search_transcript's re-homed activity_key (done mirror = key + "Done",
# same inspecting→inspectingDone 同律 at this family's shape); the three
# milestone keys fire ONE born-completed frame at each door success, with
# the artifact count as the only payload (Activity 十规则 — user-safe pure
# count, never params / excerpts / reasoning).
_EXPLORE_PREFIX = "chat.explore."
_EXPLORE_MILESTONE_KEYS: frozenset[str] = frozenset(
    {
        "chat.explore.candidatesReady",
        "chat.explore.selectsReady",
        "chat.explore.plansReady",
    }
)


def frame_persistence(frame: ActivityFrame) -> str | None:
    """ADR-108 §2 — 每帧一行的持久化映射（唯一判定座，纯函数）:

    - ``"append"`` — born-terminal frames land as their OWN array row at
      emission: explore milestones (born-completed count facts) and repair
      terminals (the visibility law's one user-relevant frame);
    - ``"settle"`` — a READ span's terminal frame (completed / failed /
      cancelled): the row was appended at execute entry (ReadExecuting),
      the terminal UPDATEs it in place;
    - ``None`` — live-only: draft/run spans (落定即退役 — the docked plan
      card / the run receipt is their settled evidence) and the read's
      ACTIVE frame (the row appends at ReadExecuting, never at name_known —
      appending there would seat the row before the waiter interim_prose's).
    """
    if frame.kind in (KIND_FOCUS, KIND_STEPS):
        return None
    if frame.kind == KIND_READ:
        return None if frame.status == STATUS_ACTIVE else "settle"
    if frame.kind == KIND_REPAIR and frame.status in (STATUS_COMPLETED, STATUS_FAILED):
        return "append"
    if frame.kind == KIND_DRAFT and frame.key in _EXPLORE_MILESTONE_KEYS:
        return "append"
    # 分镜跨度落定留存 (2026-10-17 用户拍板): the storyboard span's terminal
    # frame lands as its OWN persisted row — the draft family's 落定即退役
    # law's one exception (no docked card absorbs the beat; the "Worked for
    # Xs" row is the deliverable's receipt).
    if frame.kind == KIND_DRAFT and _is_storyboard_key(frame.key):
        return "append" if frame.status != STATUS_ACTIVE else None
    return None


@dataclass(frozen=True)
class ActivityFrame:
    """One user-safe activity frame (the SSE ``assistant.activity`` payload).
    Field whitelist is the contract: id / seq / kind / status / key — never
    params, raw results, or reasoning text (简报 Prohibited #2, T11). Iter-2 ⑥
    (N-57) extends the whitelist by ONE key: ``count`` — the work-session
    milestone's pure artifact count, present only on milestone frames.
    Iter-3 S7 (E7) extends it by TWO more: ``at`` — the frame's birth stamp
    (ISO UTC, EVERY frame — the web timeline interleaves activity rows with
    messages by real moments) and ``duration_ms`` — the real elapsed of a
    span that was genuinely ACTIVE, present only on its settling frame (a
    born-completed milestone is an instant fact — it carries no fake zero).
    An accepted, settled tool may additionally carry its typed evidence
    receipt; active, rejected, cancelled and failed frames remain result-free."""

    activity_id: str
    seq: int
    kind: str
    status: str
    key: str | None
    count: int | None = None
    at: str = ""
    duration_ms: int | None = None
    # Typed evidence is an accepted settle's only result-bearing exception to
    # the no-params/no-results whitelist. Each tool admits only its own model.
    receipt: ActivityReceipt | None = None
    # Lightweight live phase focus text (live-only, never persisted as a row).
    focus: str | None = None
    # Live checklist steps (emitted live; finalized snapshot stamped on settled assistant message).
    steps: list[dict[str, str]] | None = None
    # Deterministic user-safe semantic detail projected from validated tool args.
    detail: dict[str, Any] | None = None

    def to_dict(self) -> dict:
        d = {
            "activity_id": self.activity_id,
            "seq": self.seq,
            "kind": self.kind,
            "status": self.status,
            "key": self.key,
            "at": self.at,
        }
        if self.count is not None:
            d["count"] = self.count
        if self.duration_ms is not None:
            d["duration_ms"] = self.duration_ms
        if self.receipt is not None:
            d["receipt"] = self.receipt.model_dump(mode="json")
        if self.focus is not None:
            d["focus"] = self.focus
        if self.steps is not None:
            d["steps"] = self.steps
        if self.detail is not None:
            d["detail"] = self.detail
        return d


class ActivityProjector:
    """The per-turn projection state machine. Pure: feeds in events, returns
    the frames to emit (deterministic — the same event sequence always
    yields the byte-same frame sequence, T12). One instance per SSE turn;
    the one-shot JSON path never constructs one (no stream, no frames).

    Call-slot bookkeeping: the loop executes strictly one call at a time,
    so a name-known opens the slot and its rejection/acceptance closes it;
    extra name-knowns while a slot is open are the loop's dropped parallel
    calls (tool_loop logs and ignores them — the projector mirrors that).
    """

    def __init__(self, tools=()) -> None:
        self._presentations = {
            tool.name: tool.presentation for tool in tools if tool.presentation is not None
        }
        self._executing_id = None
        self._completion_keys: dict[str, str] = {}
        self._details: dict[str, dict[str, Any]] = {}
        self._seq = 0
        # open call slot: (tool_name, activity_id | None)
        self._open_call: tuple[str, str | None] | None = None
        # the aggregated repair span's activity id (None = no repair open)
        self._repair_id: str | None = None
        # the repair span's rejected tool names in span order (None = a
        # truncation severed the name) — the terminal's 同形/变化 judgment
        # reads this (see the module docstring's visibility law)
        self._repair_rejected: list[str | None] = []
        # Rejection facts are audit-only and never become user-visible prose.
        self._rejections: list[dict] = []
        # Active activities retain their monotonic start for honest durations.
        self._active: dict[str, tuple[str, str | None, float]] = {}
        # Settled frames retain emission order for row persistence and replay.
        self._settled: list[ActivityFrame] = []
        # Latest sanitized checklist from update_steps (if any).
        self._latest_steps: list[dict[str, str]] | None = None

    # -- frame factory -------------------------------------------------

    def _frame(
        self,
        activity_id: str,
        kind: str,
        status: str,
        key: str | None,
        *,
        count: int | None = None,
        duration_ms: int | None = None,
        receipt: ActivityReceipt | None = None,
        focus: str | None = None,
        steps: list[dict[str, str]] | None = None,
        detail: dict[str, Any] | None = None,
    ) -> ActivityFrame:
        self._seq += 1
        return ActivityFrame(
            activity_id=activity_id, seq=self._seq, kind=kind, status=status, key=key,
            count=count, at=datetime.now(UTC).isoformat(), duration_ms=duration_ms,
            receipt=receipt, focus=focus, steps=steps, detail=detail,
        )

    def _start(
        self,
        kind: str,
        key: str | None,
        *,
        count: int | None = None,
        activity_id: str | None = None,
        detail: dict[str, Any] | None = None,
    ) -> tuple[str, ActivityFrame]:
        activity_id = activity_id or uuid4().hex
        self._active[activity_id] = (kind, key, time.monotonic())
        if detail is not None:
            self._details[activity_id] = detail
        return activity_id, self._frame(activity_id, kind, STATUS_ACTIVE, key, count=count, detail=detail)

    def _settle(
        self,
        activity_id: str,
        status: str,
        key: str | None,
        *,
        receipt: ActivityReceipt | None = None,
    ) -> ActivityFrame:
        self._completion_keys.pop(activity_id, None)
        detail = self._details.pop(activity_id, None)
        kind, active_key, started = self._active.pop(activity_id)
        duration_ms = (
            max(0, int((time.monotonic() - started) * 1000))
            if kind in (KIND_READ, KIND_REPAIR) or _is_storyboard_key(active_key)
            else None
        )
        receipt = receipt if status == STATUS_COMPLETED else None
        frame = self._frame(
            activity_id, kind, status, key,
            duration_ms=duration_ms, receipt=receipt, detail=detail,
        )
        # 落定即退役 (2026-09-28 用户拍板; 2026-09-29 扩到 run 跨度): a
        # draft/run span's settle rides the live wire (the row leaves the
        # now-line at the right beat) but NEVER persists — the docked plan
        # card / the start speech + run receipt IS the settled evidence, and
        # the hollow receipt rows (方案整理好了 / 改好了 / 已开工) retired
        # from the flow (the web timeline filters legacy rows). Explore
        # milestones append through their own seat (``explore_milestone``) —
        # they are born-completed count facts, untouched by this law. The
        # storyboard span's settle is the ONE draft-family exception
        # (2026-10-17 用户拍板 — 分镜不是开工): no dock card absorbs the
        # review beat — the markdown message is the deliverable and this
        # "Worked for Xs" row is its receipt.
        if kind not in (KIND_DRAFT, KIND_RUN) or _is_storyboard_key(active_key):
            self._settled.append(frame)
        return frame

    def _done_key(self, kind: str, active_key: str | None) -> str | None:
        for presentation in self._presentations.values():
            if presentation.kind != kind:
                continue
            for variant in presentation.variants:
                if variant.active_key == active_key:
                    return variant.done_key
            if presentation.active_key == active_key and presentation.done_key:
                return presentation.done_key
        if kind == KIND_READ and active_key is not None:
            if active_key.startswith(_INSPECTING_PREFIX):
                return _INSPECTING_DONE_PREFIX + active_key[len(_INSPECTING_PREFIX):]
            # chat.explore.* (iter-2 ⑥): the done mirror is the same key +
            # "Done" (searching → searchingDone) — the family's own law.
            assert active_key.startswith(_EXPLORE_PREFIX)
            return active_key + "Done"
        if active_key == _VIDEO_DESIGN_KEYS[0]:
            return _VIDEO_DESIGN_KEYS[1]
        if active_key == _VIDEO_REVISE_KEYS[0]:
            return _VIDEO_REVISE_KEYS[1]
        if active_key == _VIDEO_REVIEW_KEYS[0]:
            return _VIDEO_REVIEW_KEYS[1]
        if active_key == _VIDEO_SAVE_KEYS[0]:
            return _VIDEO_SAVE_KEYS[1]
        pair = _ACTIVITY_KEYS.get(kind)
        return pair[1] if pair else None

    def explore_milestone(self, key: str, *, count: int) -> ActivityFrame:
        """One work-session milestone frame (iter-2 ⑥, N-57): fired at the
        exploration door's successes — BORN-COMPLETED (a milestone is a
        fact, never an in-progress span, so it never joins ``_active`` and
        the terminal sweep has nothing to settle). ``count`` is the only
        payload (Activity 十规则 — the whitelist's one extension)."""
        assert key in _EXPLORE_MILESTONE_KEYS, f"unknown explore milestone {key!r}"
        frame = self._frame(
            uuid4().hex, KIND_DRAFT, STATUS_COMPLETED, key, count=count
        )
        self._settled.append(frame)
        return frame

    # -- event feeds ----------------------------------------------------

    def name_known(self, tool_name: str) -> list[ActivityFrame]:
        """Open the call slot without exposing read work mid-generation.

        Reads and explicitly deferred spans open at execute entry, after the
        interim prose seat. Other declared activities may start immediately.
        """
        if self._open_call is not None:
            # The loop's dropped parallel extras (it executes call[0] only).
            return []
        presentation = self._presentations.get(tool_name)
        if presentation is None or presentation.kind in ("native", KIND_FOCUS, KIND_STEPS) or (presentation.defer_start or presentation.kind == KIND_READ):
            self._open_call = (tool_name, None)
            return []
        activity_id, frame = self._start(presentation.kind, presentation.active_key)
        self._open_call = (tool_name, activity_id)
        return [frame]

    def feed_event(self, event: LoopEvent) -> list[ActivityFrame]:
        """The typed loop-event seam (U1)."""
        if isinstance(event, ToolRejected):
            return self._on_rejection(event)
        if isinstance(event, ToolProgress):
            if not self._open_call or event.call_id != self._executing_id:
                return []
            name, activity_id = self._open_call
            if activity_id not in self._active:
                return []
            key = dict(self._presentations[name].steps).get(event.step)
            kind, previous, started = self._active[activity_id]
            if key is None or key == previous:
                return []
            self._active[activity_id] = (kind, key, started)
            return [self._frame(activity_id, kind, STATUS_ACTIVE, key)]
        if isinstance(event, ReadExecuting):
            self._executing_id = event.call_id
            return self._on_executing(event)
        if isinstance(event, (ReadAccepted, TerminalAccepted)):
            return self._on_accepted(event)
        if isinstance(event, LoopExhausted):
            return self._on_exhausted()
        raise AssertionError(f"unknown loop event: {event!r}")  # exhaustive union

    def _open_repair_span(self) -> None:
        """Open (or keep) the ONE aggregated repair span — SILENTLY (the
        visibility law): the span is tracked like any activity (T16's
        internal state holds — the retry window is work in flight) but its
        active frame never streams; the terminal decides what, if anything,
        the user ever sees of it."""
        if self._repair_id is None:
            self._repair_id = uuid4().hex
            self._active[self._repair_id] = (
                KIND_REPAIR,
                _ACTIVITY_KEYS[KIND_REPAIR][0],
                time.monotonic(),
            )

    def _close_repair_silently(self) -> None:
        """Settle the repair span with zero trace (the judgment tree's
        silent branches): no frame, no durable history — nothing was
        publicly committed, so nothing needs accounting."""
        if self._repair_id is not None:
            self._active.pop(self._repair_id, None)
            self._repair_id = None
        self._repair_rejected = []

    def _on_rejection(self, event: ToolRejected) -> list[ActivityFrame]:
        """拒绝当时: cancel the call's half-started activity (if the
        name-known beat started one), open/keep the ONE repair span
        SILENTLY, and record the forensic fact."""
        frames: list[ActivityFrame] = []
        if self._open_call is not None:
            _name, activity_id = self._open_call
            if activity_id is not None:
                kind, key, _started = self._active[activity_id]
                frames.append(self._settle(activity_id, STATUS_CANCELLED, key))
            self._open_call = None
        self._open_repair_span()
        self._repair_rejected.append(event.tool_name)
        self._rejections.append(
            {
                "tool_name": event.tool_name,
                "kind": event.kind,
                "iteration": event.iteration,
                "detail": event.detail,
                "duration_ms": event.duration_ms,
                "at": datetime.now(UTC).isoformat(),
            }
        )
        return frames

    def _on_accepted(self, event: ReadAccepted | TerminalAccepted) -> list[ActivityFrame]:
        """An accepted call closes the open repair span FIRST (the rework
        resolved), then completes the call's own activity. The repair
        span's close follows the visibility law's judgment tree: a READ
        close and a 同形 terminal close stay silent; a provable redirection
        (实质工作变化) earns ONE born-terminal completed frame saying the
        work change."""
        frames: list[ActivityFrame] = []
        if self._repair_id is not None:
            redirected = (
                isinstance(event, TerminalAccepted)
                and self._repair_rejected  # a span always has ≥1, defensive
                and all(name is not None for name in self._repair_rejected)
                and event.tool_name not in self._repair_rejected
            )
            if redirected:
                frames.append(
                    self._settle(
                        self._repair_id,
                        STATUS_COMPLETED,
                        _ACTIVITY_KEYS[KIND_REPAIR][1],
                    )
                )
                self._repair_id = None
                self._repair_rejected = []
            else:
                self._close_repair_silently()
        if self._open_call is not None:
            _name, activity_id = self._open_call
            if activity_id is not None:
                kind, key, _started = self._active[activity_id]
                presentation = self._presentations.get(_name)
                if (
                    isinstance(event, ReadAccepted)
                    and presentation is not None
                    and presentation.policy == "design"
                    and not event.ok
                ):
                    frames.append(self._settle(activity_id, STATUS_FAILED, key))
                elif (
                    isinstance(event, ReadAccepted)
                    and presentation is not None
                    and presentation.policy == "review"
                    and (
                        not event.ok
                        or not isinstance(
                            event.receipt,
                            VideoReviewReceipt,
                        )
                    )
                ):
                    # A review without its validated report receipt is not a
                    # completed review. Keep the existing quiet failure shape.
                    frames.append(self._settle(activity_id, STATUS_FAILED, key))
                elif (
                    isinstance(event, ReadAccepted)
                    and not event.ok
                    and kind == KIND_READ
                    and key is not None
                    and key.startswith(_INSPECTING_PREFIX)
                ):
                    # 失败帧 (ADR-102 §5): the read's target is unreadable —
                    # settle FAILED with the failed-form mirror, never the
                    # done family's lie.
                    frames.append(
                        self._settle(
                            activity_id,
                            STATUS_FAILED,
                            _INSPECTING_FAILED_PREFIX + key[len(_INSPECTING_PREFIX):],
                        )
                    )
                elif isinstance(event, ReadAccepted) and event.awaiting_authorization:
                    frames.append(self._settle(activity_id, STATUS_COMPLETED, "chat.activity.mediaPermission"))
                elif isinstance(event, ReadAccepted) and not event.ok and kind == KIND_READ:
                    frames.append(self._settle(activity_id, STATUS_FAILED, key))
                else:
                    receipt = (
                        _tool_receipt(presentation, event.receipt)
                        if isinstance(event, ReadAccepted) and presentation is not None
                        else None
                    )
                    frames.append(
                        self._settle(
                            activity_id,
                            STATUS_COMPLETED,
                            self._completion_keys.get(activity_id) or self._done_key(kind, key),
                            receipt=receipt,
                        )
                    )
            self._open_call = None
        return frames

    def _on_executing(self, event: ReadExecuting) -> list[ActivityFrame]:
        """开工戳 (execute entry — ADR-108 数组位置律): the ONE seat where a
        non-terminal call's work visibly starts. Emitted after the
        interim_prose seat, before execute — sequential same-process stamps.

        - READ and deferred spans OPEN here: interim prose has already
          landed, and the duration measures real work rather than LLM
          generation. The route creates this state before appending the row.
        - The compose/patch variant is selected from validated params, never
          guessed at name_known."""
        if self._open_call is None:
            return []
        name, activity_id = self._open_call
        if activity_id is None:
            presentation = self._presentations.get(name)
            if presentation is None:
                return []
            if presentation.kind == KIND_FOCUS:
                focus = sanitize_focus_text(getattr(event.params, "focus", None))
                if not focus:
                    return []
                return [self._frame("__focus__", KIND_FOCUS, STATUS_ACTIVE, None, focus=focus)]
            if presentation.kind == KIND_STEPS:
                steps = sanitize_steps(getattr(event.params, "steps", None))
                if not steps:
                    return []
                self._latest_steps = steps
                return [self._frame("__steps__", KIND_STEPS, STATUS_ACTIVE, None, steps=steps)]
            if not (presentation.defer_start or presentation.kind == KIND_READ):
                return []
            count = None
            if presentation.policy == "design":
                keys = _VIDEO_SAVE_KEYS if getattr(event.params, "save", False) else _VIDEO_DESIGN_KEYS
            else:
                display = next(
                    (variant for variant in presentation.variants if variant.matches(event.params)),
                    presentation,
                )
                keys = (display.active_key, display.done_key)
            detail = project_tool_detail(name, event.params)
            activity_id, frame = self._start(
                presentation.kind,
                keys[0],
                count=count,
                activity_id=event.call_id if event.group_id else None,
                detail=detail,
            )
            if presentation.steps and keys[1]:
                self._completion_keys[activity_id] = keys[1]
            self._open_call = (name, activity_id)
            return [frame]
        if activity_id not in self._active:
            return []
        kind, key, _started = self._active[activity_id]
        self._active[activity_id] = (kind, key, time.monotonic())
        return []

    def _fail_repair(self) -> ActivityFrame | None:
        """The repair span's honest failure terminal (LoopExhausted / a
        failed turn's sweep): ONE born-terminal FAILED frame — the rework
        did not land, the ✗ and the real elapsed say so."""
        if self._repair_id is None:
            return None
        frame = self._settle(
            self._repair_id, STATUS_FAILED, _ACTIVITY_KEYS[KIND_REPAIR][0]
        )
        self._repair_id = None
        self._repair_rejected = []
        return frame

    def _on_exhausted(self) -> list[ActivityFrame]:
        """The honest-degradation fact: the repair span FAILED (never swept
        to completed by the cannot-do envelope — T5/T15)."""
        frames: list[ActivityFrame] = []
        if self._open_call is not None:
            _name, activity_id = self._open_call
            if activity_id is not None:
                kind, key, _started = self._active[activity_id]
                frames.append(self._settle(activity_id, STATUS_CANCELLED, key))
            self._open_call = None
        failed = self._fail_repair()
        if failed is not None:
            frames.append(failed)
        return frames

    def sweep(self, outcome: str) -> list[ActivityFrame]:
        """The envelope's closing sweep (终帧律的活动同形 — T16-B): anything
        still active when the turn ends is settled NOW. A still-open repair
        span follows the visibility law: a COMPLETED turn (the retry ended
        in a bare reply — the reply IS the final form) closes it SILENTLY;
        a FAILED turn fails it explicitly (the honest failure evidence).
        Other still-active spans settle as before — ``completed`` on a
        completed turn, ``failed`` on a failed turn. After the sweep, zero
        activities are active, structurally."""
        status = STATUS_COMPLETED if outcome == "completed" else STATUS_FAILED
        frames: list[ActivityFrame] = []
        if self._repair_id is not None:
            if status == STATUS_COMPLETED:
                self._close_repair_silently()
            else:
                failed = self._fail_repair()
                if failed is not None:
                    frames.append(failed)
        for activity_id, (kind, key, _started) in list(self._active.items()):
            frames.append(
                self._settle(
                    activity_id,
                    status,
                    self._completion_keys.get(activity_id) or self._done_key(kind, key)
                    if status == STATUS_COMPLETED
                    else key,
                )
            )
        self._open_call = None
        return frames

    def open_activity(self) -> tuple[str, str, str | None] | None:
        """The open call's in-flight activity as (activity_id, kind, key) —
        the row-append seat's descriptor (ADR-108 §2): the SSE route appends
        the read span's array row at EXECUTE ENTRY (ReadExecuting), never at
        name_known — appending at name_known would seat the row BEFORE the
        waiter interim_prose's row and invert 服务员话 → 读活动 的数组序."""
        if self._open_call is None:
            return None
        _name, activity_id = self._open_call
        if activity_id is None or activity_id not in self._active:
            return None
        kind, key, _started = self._active[activity_id]
        return (activity_id, kind, key)

    def open_activity_detail(self, activity_id: str) -> dict[str, Any] | None:
        return self._details.get(activity_id)

    def has_active(self) -> bool:
        return bool(self._active)

    def latest_steps(self) -> list[dict[str, str]] | None:
        """Return the latest sanitized checklist steps emitted in this turn, if any."""
        if not self._latest_steps:
            return None
        return [dict(item) for item in self._latest_steps]

    def settled_frames(self) -> list[ActivityFrame]:
        """The turn's durable activity history (2026-09-25 activity 持久化):
        every frame that reached a terminal state, in emission (seq) order.
        Read it AFTER the envelope sweep — the 终帧律 guarantees zero active
        at that point, so the list is the complete settled story. Active
        frames never join (the live wire owns the in-flight face; only the
        settled form is durable)."""
        return list(self._settled)

    def rejected_calls(self) -> list[dict]:
        """The turn's rejection forensic ledger (rejection 取证批): every
        rejected call as {tool_name, kind, iteration, detail, duration_ms,
        at} — plain loop facts for after-the-fact audit, persisted beside
        the settled frames. Independent of the visibility law: a
        silently-closed repair span still leaves its rejections on the
        record."""
        return list(self._rejections)


__all__ = [
    "ActivityFrame",
    "ActivityProjector",
    "KIND_DRAFT",
    "KIND_FOCUS",
    "KIND_READ",
    "KIND_REPAIR",
    "KIND_RUN",
    "KIND_STEPS",
    "STATUS_ACTIVE",
    "STATUS_CANCELLED",
    "STATUS_COMPLETED",
    "STATUS_FAILED",
    "finalize_steps",
    "frame_persistence",
    "project_tool_detail",
    "sanitize_focus_text",
    "sanitize_steps",
]
