"""Project editor tool-loop declaration and user context assembly."""


from app.agents.tool_loop import ToolLoopAgent
from app.chat.prompts import chat_system
from app.chat.turn_tools import (
    PLAN_READ_TOOLS,
    PLAN_TOOLS,
)
from app.models.schemas import Brief
from app.models.tables import Message, Persona

def _assemble_plan_turn(
    message: str,
    brief: Brief | None = None,
    persona: Persona | None = None,
    pending_question: Message | None = None,
    recent: list[str] | None = None,
    understanding_lines: list[str] | None = None,
    speaker_form_lines: list[str] | None = None,
    material_pending_line: str | None = None,
    confirmation: tuple[str, str] | None = None,
):
    """Plan-turn inputs (ADR-052 B2 D2-C2 — the brief is the state).

    ``message``: this turn's own words — never an accumulated prompt (the
    brief carries the accumulated state; ``MAX_ACCUM_PROMPT_CHARS``'s
    head/tail bookkeeping retired with the switch).
    ``brief``: the code-merged brief BEFORE this turn's proposal (material
    state freshly stamped) — rendered as the brief block: valued slots with
    their source, the material line always, and the asked roll (the router
    reads it for the root judgment and never re-asks an asked slot).
    ``persona``: the turn's persona row (the caller resolves: explicit pick →
    pending plan's → project mount → user default) — rendered as a few
    audience / identity / domain lines, asking strategy ②'s pantry: the
    one-word option values come from here first (the C2 fix — the rule was
    written but its pantry was never assembled, so options starved).
    ``pending_question``: the conversation's still-open plain question, when
    one awaits (ADR-053 R2 插话支持) — rendered as the pending block so the
    router judges THIS message against it first: a user-stated proposal for
    the pending slot IS the answer (code settles the row), anything else is
    an interjection (the question stays open, the reply gets the reminder
    tail).
    ``recent``: the conversation's latest rounds (pre-formatted lines,
    current message excluded) — the material/content judgment needs to SEE
    what just happened (e.g. the assistant asking for source material), not
    read the text in a vacuum (G-7).
    ``understanding_lines``: optional derived analysis from a READY,
    content-addressed row (ADR-083). The refreshed project evidence
    carries current per-source excerpts and processing status.
    ``speaker_form_lines``: each form-bearing video's deterministic
    speaker-form fact (interview / single-speaker + turn count, off
    ``asset.meta`` — independent of the understanding row's readiness) —
    the framing direction's evidence seat: with it in context a vertical
    ask never silently defaults to a center crop; None when no map exists.
    ``material_pending_line``: the readiness gate's code-stamped fact
    (I-PFA-07, 2026-09-18) — "N file(s) still processing / failed
    processing", rendered verbatim when uploads haven't drained; None when
    every file is readable. The router never infers readiness from absent
    evidence (the missing excerpt/understanding was the only signal, and
    absence invited「I can't read it」improvisation).
    ``confirmation``: the user's two confirmation prefs (ADR-117 D1 —
    (execution, credits) ∈ {auto, ask}) — rendered as one fact line the
    system template's mode-conditional close law reads; None renders
    nothing (the law's default branch then reads as auto, the
    server-enforced default).
    """
    brief_lines: list[str] | None = None
    if brief is not None:
        lines = []
        direction_fields = (
            ("production_direction",) if brief.production_direction.value else ("purpose", "narrative_mode")
        )
        for name in (
            "topic", "audience", "tone", *direction_fields,
            "target_seconds", "narration_language", "subtitle_languages", "aspect",
            "voice_requirements", "must_include", "avoid", "success_criteria",
        ):
            slot = getattr(brief, name)
            if slot.value:
                lines.append(f"- {name}: {slot.value} ({slot.source})")
        if brief.constraints:
            # 顺形律 (ADR-064): constraints = 来源化条目数组；装配面只渲染
            # 条目文本（逐项来源对路由判断无增量，user-stated 约束已由
            # merge 的 precedence 保证存活）。
            lines.append(
                "- constraints: "
                + ", ".join(c.value for c in brief.constraints if c.value)
            )
        if brief.asked:
            lines.append(f"- already_asked: {', '.join(brief.asked)}")
        if lines:
            lines.append(f"- material: {brief.material_state.value or 'none'}")
            brief_lines = lines
    # Persona block (Memory 单向注入 — the consumer pulls): restrained on
    # purpose — enough for strategy ② to pick concrete one-word options
    # (audience / domain terms), NOT the whole identity card.
    persona_lines: list[str] | None = None
    if persona is not None:
        lines = []
        if persona.name:
            lines.append(f"- name: {persona.name}")
        if persona.title:
            lines.append(f"- title: {persona.title}")
        if persona.audience:
            lines.append(f"- audience: {persona.audience}")
        values = [str(v) for v in (persona.core_values or []) if v][:6]
        if values:
            lines.append(f"- core_values: {', '.join(values)}")
        if persona.emotional_tone:
            lines.append(f"- tone: {persona.emotional_tone}")
        persona_lines = lines or None
    pending_lines: list[str] | None = None
    if pending_question is not None:
        payload = pending_question.question or {}
        lines = [f"- question: {payload['question']}"]
        options = payload.get("options") or []
        if options:
            lines.append(
                "- options: "
                + "; ".join(f"{o.get('id')}) {o.get('label')}" for o in options)
            )
        for item in payload.get("items") or []:
            item_options = "; ".join(
                f"{option.get('id')}) {option.get('label')}"
                for option in item.get("options") or []
            )
            lines.append(
                f"- item {item.get('slot')}: {item.get('question')}"
                + (f" [{item_options}]" if item_options else "")
            )
        if payload.get("slot"):
            lines.append(f"- slot: {payload['slot']}")
        if payload.get("default_path"):
            lines.append(f"- default_path_if_skipped: {payload['default_path']}")
        pending_lines = lines
    return (
        {
            "message": message,
            "brief_lines": brief_lines,
            "persona_lines": persona_lines,
            "pending_lines": pending_lines,
            "recent": recent,
            "understanding_lines": understanding_lines,
            "speaker_form_lines": speaker_form_lines,
            "material_pending_line": material_pending_line,
            # The confirmation-settings FACT (ADR-117 D1): the system
            # template carries the mode-conditional close law (one law,
            # one seat); this line is only the world fact it keys on.
            "confirmation_line": (
                f"Confirmation preferences: execution={confirmation[0]}, spending={confirmation[1]}."
                if confirmation is not None
                else None
            ),
        },
        [],
    )


# The registries are static once imported (the tools door opens them), so
# the system prompts are built once at declaration time.
#
# max_iterations=45: generous headroom for multi-scene creation, full-film
# preview refinement, and export while keeping every turn finite.
intent_router = ToolLoopAgent(
    name="intent_router",
    prompt="chat/user.j2",
    system=chat_system(),
    temperature=0.2,
    assemble=_assemble_plan_turn,
    # The current Composition authoring and production tools share one loop.
    tools=[*PLAN_TOOLS, *PLAN_READ_TOOLS],
    max_iterations=45,
    # Generous turn budget for multi-shot generation, visual review, and final export.
    turn_timeout_seconds=2400,
    service_per_call=True,
    per_tool_breaker=True,
)
