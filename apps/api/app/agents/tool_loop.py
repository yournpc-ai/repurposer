"""Bounded native tool calling with streamed prose, typed arguments and tool observations.

The Agent reads or edits the project, receives each call's result and chooses its
next action. A rejected call returns feedback within the same bounded loop.

Guardrails (三条军规):

- ``max_iterations`` 封顶 — declared per agent (the two Chat entrances use 20).
  The loop's worst case is a fold: cap × one call's cost, never open-ended
  (报价 = fold 的会话层形态 — chat turns aren't pre-quoted, the bound is
  what makes that safe).
- 终态工具一调即停 — a terminal tool's accepted call ends the turn. The
  perception family's tools are declared ``terminal=False``: an accepted
  read feeds its observation back on the wire (assistant tool_call +
  role:tool result — the standard continuation) and the loop iterates.
- 零副作用往返 — the loop itself writes nothing and never commits; native tools own their execution and persistence; read tools hold no writes in the TURN'S
  transaction (只读纪律). Carve-out (ADR-124): a read tool's world-fact
  snapshot write-through (the page readings seat) rides an INDEPENDENT
  short session — the turn's transaction stays read-only.

打字机律 on the tool wire (the three teeth restated for the loop form,
T2b): prose = the content channel, streamed on iteration 0. A REJECTED
call's speech is replaced speech — it never enters the envelope, later
iterations run quiet, and the frontend paces the settled prose at the
envelope (paceSettledProse — the zero-delta path unchanged). An ACCEPTED
read iteration's speech is KEPT speech: it composes into the envelope as
the prefix (the executions dock/write the composed whole), and the
unstreamed tail paces out through the same typewriter under the same key
(never a blob, never an erase). Structure frames (``on_tool_call``
name-known / ``on_tool_ready`` args-complete) fire on every iteration —
they are phase information, not prose; a read call's name-known frame is
the inspecting family's seat (「正在查曲库…」— the copy key rides the
registry entry, the tool name never reaches the user face).

Tier law (ADR-077 判词④): this driver speaks Tier 1 (native tool_calls). A
client without ``supports_native_tools`` fails LOUD here — the Tier-0
action-JSON floor for the chat loop lands with the second provider (the
research node's loop is the proven form); a silent downgrade nobody tests
would be a lie.
"""

import hashlib
import json
import re
import asyncio
import time
from collections.abc import Awaitable, Callable
from copy import deepcopy
from dataclasses import dataclass, field, replace
from typing import Any

import structlog
from pydantic import BaseModel, ValidationError

from app.agents.arguments import normalize_numeric_arguments, numeric_string_changes
from app.agents.base import AGENTS, jinja_env
from app.agents.tool_progress import ToolProgress, bind_progress
from app.metering import bind_model_prompt
from app.providers.llm import get_llm_client, turn_trace
from app.providers.llm.base import LLMClient, LLMError, LLMSchemaError
from app.providers.llm.trace import trace_argument_normalization


def tool_progress_digest(tool_name: str, arguments: dict[str, Any], *, base_keys=()) -> str:
    """Content-only retry identity for rejected tool calls."""
    encoded = json.dumps(
        {"target_tool": tool_name, "arguments": arguments, "base_keys": sorted(base_keys)},
        ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str,
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()

logger = structlog.get_logger()

# A hook that may be sync or async (the funnel's DeltaCallback convention).
_Hook = Callable[..., Awaitable[None] | None]


async def _emit(hook: _Hook | None, *args: Any) -> None:
    if hook is None:
        return
    result = hook(*args)
    if result is not None:
        await result


@dataclass(frozen=True)
class ToolPresentationVariant:
    matches: Callable[[BaseModel | None], bool]
    active_key: str
    done_key: str


@dataclass(frozen=True)
class ToolPresentation:
    kind: str
    active_key: str
    done_key: str | None = None
    defer_start: bool = False
    policy: str | None = None
    receipt_kind: str | None = None
    variants: tuple[ToolPresentationVariant, ...] = ()
    steps: tuple[tuple[str, str], ...] = ()


NATIVE_PRESENTATION = ToolPresentation(kind="native", active_key="")


@dataclass(frozen=True)
class ChatTool:
    """One tool the chat loop may call (注册表纪律同 TOOL_REGISTRY: name +
    params schema + execute — the execute lives with the turn runners, keyed
    by name; the declaration here is the model-facing contract).

    ``description`` is model-facing and stays terse (注册表条目扰动 =
    prompt 扰动). ``params_model`` compiles to the tool's JSON schema — its
    Field descriptions ARE the parameter documentation. None = a zero-arg
    call. ``terminal``: a terminal tool's accepted call ends
    the turn (终态工具一调即停); a non-terminal tool (the perception family's
    reads) returns a ``ToolObservation`` and the loop iterates.
    """

    name: str
    description: str
    params_model: type[BaseModel] | None
    terminal: bool = True
    # Explicit opt-in for sequential multi-call batches; content writes and
    # terminal actions remain standalone even when non-terminal on the wire.
    batchable: bool = False
    presentation: ToolPresentation | None = None
    independent_media: bool = False
    snapshot_read: bool = False
    finish_batch: Callable[[list[tuple[BaseModel, "ToolObservation"]]], Awaitable["ToolObservation | None"]] | None = None


def compact_json_schema(schema: Any, *, _root: bool = True) -> Any:
    """Strip Pydantic JSON Schema noise (titles, root class docstrings, nullable anyOf wrappers,
    redundant empty/false/null defaults) while keeping types, enums, bounds, required fields and
    field descriptions intact."""
    if isinstance(schema, list):
        return [compact_json_schema(item, _root=False) for item in schema]
    if not isinstance(schema, dict):
        return schema

    # Collapse `anyOf: [T, {"type": "null"}]` (or reversed) into T directly.
    if "anyOf" in schema and isinstance(schema["anyOf"], list):
        non_null = [
            branch for branch in schema["anyOf"]
            if not (isinstance(branch, dict) and branch == {"type": "null"})
        ]
        if len(non_null) == 1 and len(non_null) < len(schema["anyOf"]):
            merged = {k: v for k, v in schema.items() if k != "anyOf"}
            inner = compact_json_schema(non_null[0], _root=False)
            if isinstance(inner, dict):
                # Inner schema keys take precedence for structural fields; keep outer description if inner lacks one.
                combined = {**merged, **inner}
                if "description" in merged and "description" not in inner:
                    combined["description"] = merged["description"]
                return compact_json_schema(combined, _root=_root)

    out: dict[str, Any] = {}
    for key, value in schema.items():
        if key == "title":
            continue
        if _root and key == "description" and "properties" in schema:
            continue
        if key == "default" and (value is None or value is False or value == "" or value == []):
            continue
        if key == "additionalProperties" and value is False:
            continue
        if key == "minLength" and value == 1:
            continue
        if key == "format" and value == "uuid":
            continue
        if key == "properties" and isinstance(value, dict):
            out[key] = {prop_name: compact_json_schema(prop_val, _root=False) for prop_name, prop_val in value.items()}
        elif key == "$defs" and isinstance(value, dict):
            out[key] = {def_name: compact_json_schema(def_val, _root=False) for def_name, def_val in value.items()}
        else:
            out[key] = compact_json_schema(value, _root=False)
    return out


def tool_spec(tool: ChatTool) -> dict:
    """The tool's OpenAI-compatible wire spec (compacted for low prompt-token overhead)."""
    parameters = (
        compact_json_schema(tool.params_model.model_json_schema())
        if tool.params_model is not None
        else {"type": "object", "properties": {}}
    )
    return {
        "type": "function",
        "function": {
            "name": tool.name,
            "description": tool.description,
            "parameters": parameters,
        },
    }


# 言语账本 (T2b) 见 ``call_loop``; ADR-085 的 interim_prose 通道与其分家——
# interim_prose 散文永不入账本。


@dataclass
class LoopResult:
    """One turn's loop outcome.

    ``tool_name=None`` + ``exhausted=False`` + no ``ended_by`` /
    ``no_progress_tool`` = the bare final reply (the model spoke without
    calling a tool).
    ``exhausted=True`` = the iteration cap was hit
    before a terminal answer; successful observations and rejection facts
    remain available to the caller for a truthful incomplete-work response.
    ``version_saved`` means a real CompositionVersion write succeeded;
    successful ``save=false`` working-draft updates never set it.
    ``calls`` = the tool sequence trace (the scenario suite's T4 assertion
    target).
    """

    prose: str
    tool_name: str | None
    params: BaseModel | None
    iterations: int
    calls: list[str] = field(default_factory=list)
    exhausted: bool = False
    version_saved: bool = False
    # Set when the loop ended on an execute's TerminalRefusal (below): the
    # refusing tool's name. The caller maps it to its honest close — the
    # loop itself never words user-facing meaning.
    ended_by: str | None = None
    # Structured world facts supplied by that refusal (for example the
    # standing video version and duration). Never model-facing prose.
    refusal_facts: dict[str, Any] | None = None
    # A caller-supplied rejection policy stopped a repeated, non-recovering
    # tool call before max_iterations. This is distinct from both an execute
    # TerminalRefusal and budget exhaustion so the chat layer can close with
    # the truthful preservation/failure semantics.
    no_progress_tool: str | None = None
    context_usage: "ContextUsage | None" = None
    observations: list[tuple[str, bool]] = field(default_factory=list)
    rejections: list["ToolRejected"] = field(default_factory=list)


@dataclass
class TerminalRefusal:
    """An execute's deterministic TURN-ENDING refusal: the call is a
    REJECTION (the loop emits the ToolRejected fact with the real
    iteration + duration — speech retracts, the half-started activity
    cancels) AND the loop ends here, with no further model iteration.

    Seat law: only an entry that is STRUCTURALLY unrecoverable this turn
    (a latched design begin or a declared media-capability boundary) may end
    the loop this way; the rejection echo's "one more iteration" would be a
    lie for it. A refused call whose repair is possible keeps riding the plain
    feedback string. Optional ``facts`` carry world state for the caller's
    honest close, never a drafted reply."""

    reason: str
    facts: dict[str, Any] | None = None


def _loop_echo(feedback: str) -> str:
    """One-round repair notice when there is no tool call to answer."""
    return (
        "<system-reminder>Internal validation notice (not a user message; do not acknowledge "
        "or reply to this notice; silently correct the response): "
        f"{feedback}</system-reminder>"
    )


def _compose_speech(parts: list[str]) -> str:
    """The turn's ONE speech from its kept parts (言语账本): an accepted read
    iteration's prose + the terminal iteration's prose join on a blank line;
    a rejected call's prose never reaches here (replaced speech). Single-part
    turns (the T2a-pure form) come out as the part itself, stripped."""
    return "\n\n".join(part.strip() for part in parts if part and part.strip())


def _unwrap_item_dialect(value: Any, schema: dict | None = None) -> Any:
    """The provider's array-wrap dialect: MiniMax's tool-args serialization
    intermittently wraps multi-item lists as ``{"item": [...]}``, single-item
    lists as ``{"item": x}``, and single nested objects as ``{"item": {...}}``.
    Delegate to the schema-aware unwrapper so single-item arrays restore ``[x]``
    when the target JSON schema expects an array.
    """
    from app.agents.arguments import unwrap_item_dialect

    return unwrap_item_dialect(value, schema)


@dataclass(frozen=True)
class ContextSnapshot:
    """Fresh caller-owned facts; keys identify fully included resources."""

    text: str
    keys: frozenset[str] = frozenset()
    images: tuple[Any, ...] = ()
    resources: tuple[tuple[str, dict[str, Any]], ...] = ()


class RoundSpeech:
    """Release safe prose as soon as its seat is known within a provider round."""

    _atom = re.compile(r"[A-Za-z0-9_#:/`-]+$")
    _list = re.compile(r"(?:^|\n)\s*(?:[-*+] |\d+\. )")
    _link_target = re.compile(r"\]\(#workbench:[^\s)]*$")

    def __init__(self, *, working, project, emit, on_tool, on_tool_stream=None, note=None, tools=(), sensitive=(), guarded=False, project_final=None, require_step_update: bool = False):
        self.working = working
        # Only an unguarded tool-free round is unambiguously final on its
        # first fragment. Documents, questions and working notes need a seat.
        self.final = (not tools and not guarded) or project_final is not None
        self.project_final = project_final
        self.project = project
        self.emit = emit
        self.on_tool = on_tool
        self.on_tool_stream = on_tool_stream
        self.note = note
        self.require_step_update = require_step_update
        self.status_tools = {
            t.name for t in tools
            if not t.terminal and getattr(getattr(t, "presentation", None), "kind", None) in ("focus", "steps")
        }
        self.reads = {
            t.name for t in tools
            if not t.terminal and t.name not in self.status_tools
        }
        self.sensitive = sensitive
        self.text = ""
        self.emitted = ""
        self.has_tool = False
        self.seated = False

    def _safe_prefix(self, end):
        if end or not self.project:
            return self.text
        # Scan a 24-character tail for a split token. If the tail starts inside
        # an identifier, keep the whole unfinished atom until its delimiter.
        tail = self.text[-24:]
        if not self._atom.search(tail) or self._link_target.search(self.text):
            return self.text
        match = self._atom.search(self.text)
        token = match[0].strip("`")
        stems = ("clp_", "obj_", "scn_", "trk_", "snap_", "comp_", "ver_", "asset_", "out_", "job_")
        ambiguous = (any(k.startswith(token) for k in self.sensitive)
                     or any(stem.startswith(token) or token.startswith(stem) for stem in stems)
                     or re.fullmatch(r"[a-fA-F0-9-]+", token))
        return self.text[:match.start()] if ambiguous else self.text

    async def _release(self, end=False):
        prefix = self._safe_prefix(end)
        safe = self.project(prefix) if self.project else prefix
        if self.project_final:
            safe = self.project_final(safe, end)
        if safe.startswith(self.emitted) and len(safe) > len(self.emitted):
            await _emit(self.emit, safe[len(self.emitted):])
            self.emitted = safe

    async def delta(self, fragment):
        self.text += fragment
        if self.has_tool:
            return
        if self.final:
            await self._release()

    async def tool(self, name):
        self.has_tool = True
        should_emit_note = (
            name == "update_steps"
            if self.require_step_update
            else (name in self.reads and name != "submit_proposal")
        )
        if should_emit_note and self.text.strip() and self.note and not self.seated:
            self.seated = True
            await _emit(self.note, (self.project(self.text) if self.project else self.text).strip())
        await _emit(self.on_tool, name)
        await _emit(self.on_tool_stream, name)

    async def finish(self, calls):
        if not calls or all(
            call.name not in self.reads and call.name not in self.status_tools and call.name != "ask_user"
            for call in calls
        ):
            await self._release(end=True)


@dataclass(frozen=True)
class RoundAssembly:
    """One caller-owned projection of the next provider request."""

    tools: list[ChatTool]
    system: str
    context: str | None = None
    media: tuple[Any, ...] = ()
    include_project_context: bool = True
    missing_tool_feedback: str | None = None
    opening_text: str | None = None
    caller_state: dict | None = None
    # Keep this form's opening invitation across consecutive argument repairs.
    invitation_tool: str | None = None
    enforce_offered_tools: bool = False
    sensitive_tokens: tuple[str, ...] = ()
    project_reply: Callable[[str], str] | None = None
    project_final: Callable[[str, bool], str] | None = None
    # When true, non-empty prose with no tool calls settles cleanly as a direct reply.
    allow_bare_reply: bool = False
    trace: dict = field(default_factory=dict)
    # A final that references an artifact must wait for the caller's commit, even at wrap-up.
    validate_bare_reply: Callable[[str], str | None] | None = None
    defer_prose: Callable[[str, list], bool] | None = None


@dataclass(frozen=True)
class ConversationHistory:
    """Caller-owned historical protocol pairs and their assembly evidence."""

    messages: tuple[dict, ...] = ()
    audit: dict = field(default_factory=dict)


@dataclass(frozen=True)
class ToolObservation:
    """A NON-terminal tool's accepted result (T2b 感知族 — the read tools'
    return channel). The text is model-facing (compact lines, capped by the
    execute); the loop appends it to the wire as the role:tool message and
    iterates. A terminal tool's execute never returns this (skew = loud).

    ``ok`` (ADR-102 §5): False = the read's target is unreadable (the
    material failed processing) — the read's activity frame settles FAILED
    with the honest failed-form key, never the done mirror's lie.

    ``images`` (film 读取座, R3): compressed material screenshots the read
    attaches for the model's creative judgment — MediaInput-shaped
    (``type``/``data_url``/``caption``; typed loosely here because the
    kernel never imports the domain layer), each caption
    binding the image to its asset/scene references. They ride the SAME
    tool message as content parts (the loop's observation seat projects
    them); budget enforcement (count/size/over-budget honesty) is the
    EXECUTE's job — by the time an observation exists, its image set is
    already within budget (a breach would have been an explicit text error
    instead)."""

    text: str
    ok: bool = True
    images: tuple[Any, ...] = ()
    # Opaque internal evidence for the accepted-event consumer. The loop never
    # interprets it and never adds it to the model-facing observation wire.
    receipt: BaseModel | None = None
    # Retention policy for durable conversation history across openings.
    context_lifetime: str = "turn"
    context_keys: tuple[str, ...] = ()
    project_text: str | None = None
    persist: bool = True
    # Accepted domain evidence may supply one user-facing finding after acceptance.
    accepted_interim_prose: str | None = None
    # A caller-owned handoff settled the observation and can finish this turn.
    user_error: str | None = None
    provider_outcome_unknown: bool = False
    stop_after_observation: bool = False
    awaiting_authorization: bool = False
    # Identify a version-scoped result that a sibling write can supersede before first display.
    valid_for_key: str | None = None
    version_saved: bool = False
    # Immutable source only. One captioned sample can survive the full-resolution observation.
    retain_image_for: str | None = None


@dataclass(frozen=True)
class ToolExchange:
    """An actual completed call/result; persistence belongs to the caller."""

    call_id: str
    tool_name: str
    arguments: dict
    observation: ToolObservation
    base_keys: frozenset[str] = frozenset()
    executed_arguments: dict | None = None
    iteration: int = 0
    call_index: int = 0
    group_id: str | None = None
    # Actual correction calls retain their own wire identity; these fields
    # attribute validation, supersession and execution to the original tool.
    target_tool: str | None = None
    candidate: dict | None = None


def observation_wire_content(observation: ToolObservation) -> str | list[dict]:
    """The role:tool message's content (ONE wire seat — both chat paths ride
    this same loop). Plain text when the read carries no images (the
    historical shape, byte-identical); with images, the standard content
    parts: the observation text first, then per image its ``image_url``
    part followed by its caption text part (the agents/base.py media
    pairing law), so the model can bind each screenshot to its asset/scene
    references. The MiniMax client passes messages verbatim — the parts
    survive to the wire; the provider's acceptance of tool-role image
    parts is the R3 spike's question (the synthetic-user fallback is the
    designed answer if it refuses)."""
    if not observation.images:
        return observation.text
    parts: list[dict] = [{"type": "text", "text": observation.text}]
    for image in observation.images:
        part_key = f"{image.type}_url"
        parts.append({"type": part_key, part_key: {"url": image.data_url}})
        if image.caption:
            parts.append({"type": "text", "text": image.caption})
    return parts


# --- Internal loop events (ADR-087 §3 Phase 2, U1 裁定 2026-09-19) ---
#
# The loop's instrumentation channel: typed facts about WHAT HAPPENED in the
# kernel, nothing else. The frozen boundary (用户拍板): the loop never
# references Activity vocabulary, never constructs a user-facing activity,
# never touches Presentation — translating "what happened" into "what the
# user is told" is entirely the Activity Projection's job
# (``app/chat/activity.py`` is the channel's only consumer). Typed union,
# never a grab-bag dict: a new event kind is a new dataclass here.


@dataclass(frozen=True)
class ToolRejected:
    """A call was REJECTED at the moment it happened (拒绝当时) — schema
    truncation / unknown tool / params validation / execute guardrail.
    ``tool_name`` is None when the name never became reliably known (a
    truncation can sever the stream before/within the arguments).

    The forensic fields (rejection 取证批): ``iteration`` is the loop's
    0-based iteration index of the rejected attempt; ``detail`` is the
    rejection reason verbatim (truncated — the validation error / the
    guardrail feedback), None when the kind already carries the whole fact
    (unknown_tool's reason IS the name); ``duration_ms`` is the rejected
    attempt's own wall time (iteration start → the rejection, monotonic).
    All plain loop facts, not Activity vocabulary — the frozen boundary
    holds."""

    kind: str  # schema_truncation | unknown_tool | params_validation | execute_guardrail
    tool_name: str | None
    iteration: int
    detail: str | None
    duration_ms: int
    # Content-only fingerprint (target + arguments + base keys), excluding the
    # random candidate id so a fresh call cannot fake progress merely by renaming itself.
    candidate_digest: str | None = None


def rejection_arguments_digest(tool_name, arguments, params=None):
    normalized = params.model_dump(mode="json") if params is not None else arguments
    return tool_progress_digest(tool_name, normalized)


@dataclass(frozen=True)
class TerminalAccepted:
    """A TERMINAL call's execute returned accept (the stop) — the work the
    call commits to (dock / run birth / edit application) has completed."""

    tool_name: str


@dataclass(frozen=True)
class ReadAccepted:
    """A NON-terminal read's execute returned its observation — the read is
    done; the loop now enters the quiet decision iteration. Pairs with the
    call's name-known moment. ``ok`` mirrors the observation's landed flag
    (False → the frame settles FAILED, never the done mirror)."""

    tool_name: str
    ok: bool = True
    awaiting_authorization: bool = False
    # Opaque sideband from ToolObservation; not part of the model wire.
    receipt: BaseModel | None = None


@dataclass(frozen=True)
class ReadExecuting:
    """An accepted NON-terminal read's execute is ABOUT TO run — the work's
    START stamp (ADR-108 数组位置律). The Activity projector re-anchors the
    read span's honest duration here (execute entry): name_known is a
    mid-generation liveness beat, and a duration anchored there would make
    the persisted row's ``at``/``duration_ms`` measure LLM generation time
    instead of the real read work. Emitted after the interim_prose seat and
    before ``execute`` — sequential same-process stamps, never a clock
    race.

    ``params`` carries the call's VALIDATED params (None for a params-less
    tool) — the one fact the projection needs to tell a tool's VARIANTS
    apart at execute entry. name_known can never carry this bit: the name
    surfaces mid-stream while the arguments are still arriving, so a
    variant claimed there would be a guess. The kernel still reports WHAT
    HAPPENED only — the params→user-vocabulary translation is entirely the
    projector's, and activity frames never carry params (the wire
    whitelist is unchanged)."""

    tool_name: str
    params: BaseModel | None = None
    call_id: str = ""
    group_id: str | None = None
    retry_key: str | None = None


@dataclass(frozen=True)
class BatchMember:
    group_id: str
    call_id: str
    tool_name: str
    call_index: int
    call_count: int
    key: str | None
    state: str = "queued"
    duration_ms: int | None = None
    user_error: str | None = None
    params: BaseModel | None = None


@dataclass(frozen=True)
class BatchDeclared:
    members: tuple[BatchMember, ...]


def _context_capacity(model_name: str | None) -> int:
    name = (model_name or "").lower()
    if "claude" in name or "opus" in name or "sonnet" in name or "haiku" in name:
        return 200_000
    if "gpt-5" in name:
        return 400_000
    if "deepseek-flash" in name or "deepseek-v4" in name:
        return 1_000_000
    if "deepseek" in name or "gpt-4o" in name or "o3" in name or "o4" in name:
        return 128_000
    return 1_000_000


@dataclass(frozen=True)
class ContextUsage:
    input_tokens: int
    estimated: bool
    observed_at: float = field(default_factory=time.time)
    capacity: int = 1_000_000

    def payload(self, conversation_id) -> dict:
        return {"conversation_id": str(conversation_id), "capacity": self.capacity,
                "input_tokens": self.input_tokens, "estimated": self.estimated,
                "observed_at": self.observed_at}


@dataclass(frozen=True)
class LoopExhausted:
    """The iteration cap was hit with every call rejected — the caller
    degrades honestly. The projector's explicit-failure fact (an open repair
    span must not be swept to 'completed' by a cannot-do envelope)."""

    iterations: int


LoopEvent = ContextUsage | ToolRejected | TerminalAccepted | ReadAccepted | ReadExecuting | ToolProgress | BatchDeclared | BatchMember | LoopExhausted

# A synchronous, caller-owned stop decision. The kernel supplies the real
# rejection and the preceding history; it never imports chat/Film policy.
RejectionStop = Callable[[ToolRejected, tuple[ToolRejected, ...]], bool]


# Execute signature: (tool name, validated params, the turn's composed speech
# so far) → None when a TERMINAL call is ACCEPTED (the stop), the structured
# feedback string when a call is REJECTED (the loop echoes it and iterates),
# or a ToolObservation when a NON-terminal read call is accepted (fed back,
# loop continues). The speech seat exists because the executions need it —
# the docked question row's content, the plan echo, the answer message all
# carry the turn's speech (ask 三分解剖 ① / 计划回声) — and that speech is
# the ACCUMULATED one: words spoken before a kept read are part of the reply.
# All side effects belong to the executor; the loop writes nothing.
LoopExecute = Callable[
    [str, BaseModel | None, str],
    Awaitable[str | None | ToolObservation | TerminalRefusal],
]


def _parse_observation_json(text: str | None) -> dict[str, Any]:
    """Best-effort JSON dict extractor for ToolObservation.text (handles header-prefixed JSON reports)."""
    if not isinstance(text, str):
        return {}
    stripped = text.lstrip()
    if not stripped:
        return {}
    candidate = stripped if stripped.startswith("{") else ""
    if not candidate:
        idx = stripped.find("\n{")
        if idx != -1:
            candidate = stripped[idx + 1 :].lstrip()
    if not candidate.startswith("{"):
        return {}
    try:
        parsed = json.loads(candidate)
    except (ValueError, RecursionError):
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _tool_span_debug(name: str, params: Any, fields: dict[str, Any]) -> dict[str, Any] | None:
    """Extract compact, high-signal debugging facts for turn traces without storing raw media/source."""
    if name == "freeze_director_ledger" and params is not None:
        scenes = []
        for item in getattr(params, "scene_material_plan", None) or ():
            scene_row = {
                k: v
                for k, v in (
                    ("scene", getattr(item, "scene", None)),
                    ("time_window", getattr(item, "time_window", None)),
                    ("staging_mode", getattr(item, "staging_mode", None)),
                    ("materials", getattr(item, "materials", None)),
                    ("transition", getattr(item, "transition", None)),
                )
                if v is not None
            }
            if scene_row:
                scenes.append(scene_row)
        ref_summary = getattr(params, "reference_probe_summary", None)
        return {
            "rhythm_axis": getattr(params, "rhythm_axis", None),
            "style_anchor": getattr(params, "style_anchor", None),
            "scene_count": len(scenes),
            "scenes": scenes,
            **({"reference_probe_summary": ref_summary} if ref_summary else {}),
        }
    if name == "submit_proposal" and params is not None:
        doc = getattr(params, "document", None)
        content = str(getattr(doc, "content", "") or "").strip() if doc is not None else ""
        headings = [
            line.strip()
            for line in content.splitlines()
            if re.match(r"^#{1,4}\s+\S", line.strip())
        ][:24]
        subtitle = (getattr(doc, "subtitle", None) or "").strip() if doc is not None else ""
        return {
            **({"document_id": fields["document_id"]} if fields.get("document_id") else {}),
            "title": getattr(doc, "title", None) if doc is not None else None,
            **({"subtitle": subtitle} if subtitle else {}),
            "review_scope": getattr(params, "review_scope", None),
            "awaiting_approval": getattr(params, "awaiting_approval", None),
            **({"frame_count": fields["frame_count"]} if fields.get("frame_count") is not None else {}),
            "content_chars": len(content),
            **({"headings": headings} if headings else {}),
            **(
                {"content_excerpt": content[:1600] + ("…" if len(content) > 1600 else "")}
                if content
                else {}
            ),
        }
    if name == "review_video":
        verdict = fields.get("verdict")
        if verdict is None and not fields:
            return None
        def _compact_findings(rows: Any) -> list[dict[str, Any]]:
            out: list[dict[str, Any]] = []
            for row in (rows or [])[:6]:
                if not isinstance(row, dict):
                    continue
                item = {
                    k: row[k]
                    for k in ("time_seconds", "clip_id", "category", "observed")
                    if row.get(k) is not None
                }
                if item:
                    out.append(item)
            return out

        ev_scope = fields.get("evidence_scope") if isinstance(fields.get("evidence_scope"), dict) else {}
        hard = _compact_findings(fields.get("hard_defects"))
        upgrades = _compact_findings(fields.get("director_upgrades"))
        return {
            **({"scope": fields["scope"]} if fields.get("scope") else {}),
            "verdict": verdict,
            **({"summary": fields["summary"]} if fields.get("summary") else {}),
            "hard_defect_count": len(fields.get("hard_defects") or ()),
            "director_upgrade_count": len(fields.get("director_upgrades") or ()),
            **({"hard_defects": hard} if hard else {}),
            **({"director_upgrades": upgrades} if upgrades else {}),
            **(
                {"reviewer_provider": ev_scope["reviewer_provider"]}
                if ev_scope.get("reviewer_provider")
                else {}
            ),
            **(
                {"reviewer_model": ev_scope["reviewer_model"]}
                if ev_scope.get("reviewer_model")
                else {}
            ),
            **(
                {"visual_evidence_mode": ev_scope["visual_evidence_mode"]}
                if ev_scope.get("visual_evidence_mode")
                else {}
            ),
            **(
                {"audio_available_to_model": ev_scope["audio_available_to_model"]}
                if ev_scope.get("audio_available_to_model") is not None
                else {}
            ),
            **(
                {"audio_critic_status": ev_scope["audio_critic_status"]}
                if ev_scope.get("audio_critic_status") is not None
                else {}
            ),
            **(
                {"audio_critic_ran": bool(ev_scope["audio_critic_ran"])}
                if "audio_critic_ran" in ev_scope
                else {}
            ),
            **(
                {"audio_critic_findings_count": int(ev_scope["audio_critic_findings_count"])}
                if ev_scope.get("audio_critic_findings_count") is not None
                else {}
            ),
        }
    if name == "insert_visual" and params is not None:
        items = list(getattr(params, "items", None) or [params])
        layouts = sorted({str(v) for it in items if (v := getattr(it, "layout_preset", None))})
        motions = sorted({str(v) for it in items if (v := getattr(it, "motion_preset", None))})
        transitions = sorted({
            str(getattr(tr, "kind", tr))
            for it in items
            if (tr := getattr(it, "transition", None)) is not None
        })
        match_count = sum(1 for it in items if getattr(it, "match_clip_id", None))
        warnings: list[str] = []
        for k in ("still_warning", "crop_warning"):
            if isinstance(fields.get(k), str) and fields[k]:
                warnings.append(f"{k}: {fields[k]}")
        if isinstance(fields.get("warnings"), list):
            warnings.extend(str(w) for w in fields["warnings"] if w)
        return {
            "item_count": len(items),
            **({"match_clip_count": match_count} if match_count else {}),
            **({"layout_presets": layouts} if layouts else {}),
            **({"motion_presets": motions} if motions else {}),
            **({"transitions": transitions} if transitions else {}),
            **({"warnings": warnings} if warnings else {}),
        }
    if name == "set_subtitles" and params is not None:
        lines = getattr(params, "lines", None)
        cues = getattr(params, "cues", None)
        info_sub: dict[str, Any] = {}
        if getattr(params, "clear", False):
            info_sub["clear"] = True
        if getattr(params, "preset_id", None):
            info_sub["preset_id"] = str(params.preset_id)
        if getattr(params, "render_mode", None):
            info_sub["render_mode"] = str(params.render_mode)
        if isinstance(lines, list):
            info_sub["line_count"] = len(lines)
        if isinstance(cues, list):
            info_sub["cue_count"] = len(cues)
        return info_sub or None
    if name == "insert_audio" and params is not None:
        items = list(getattr(params, "items", None) or [params])
        roles = sorted({str(v) for it in items if (v := getattr(it, "role", None))})
        gains = [float(g) for it in items if (g := getattr(it, "gain_db", None)) not in (None, 0, 0.0)]
        aligned_count = sum(1 for it in items if getattr(it, "narration_alignment_id", None))
        music_count = sum(1 for it in items if getattr(it, "music_id", None))
        sections = [str(v) for it in items if (v := getattr(it, "start_section", None))]
        duck_modes = sorted({str(v) for it in items if (v := getattr(it, "duck_mode", None))})
        vac_count = sum(len(getattr(it, "vacuum_windows", None) or ()) for it in items)
        return {
            "item_count": len(items),
            **({"roles": roles} if roles else {}),
            **({"aligned_count": aligned_count} if aligned_count else {}),
            **({"music_count": music_count} if music_count else {}),
            **({"start_sections": sections} if sections else {}),
            **({"duck_modes": duck_modes} if duck_modes else {}),
            **({"vacuum_windows_count": vac_count} if vac_count else {}),
            **({"nonzero_gain_dbs": gains} if gains else {}),
        }
    if name == "edit_audio_clip" and params is not None:
        items = list(getattr(params, "items", None) or [params])
        clip_ids = [str(getattr(it, "clip_id", "")) for it in items if getattr(it, "clip_id", None)]
        gains = [float(g) for it in items if (g := getattr(it, "gain_db", None)) is not None]
        vac_count = sum(len(getattr(it, "vacuum_windows", None) or ()) for it in items)
        fades = {
            k: [float(v) for it in items if (v := getattr(it, k, None)) is not None]
            for k in ("fade_in_seconds", "fade_out_seconds")
        }
        return {
            "item_count": len(items),
            **({"clip_ids": clip_ids[:8]} if clip_ids else {}),
            **({"gain_dbs": gains} if gains else {}),
            **({"duck_modes": sorted({str(v) for it in items if (v := getattr(it, "duck_mode", None))})} if any(getattr(it, "duck_mode", None) for it in items) else {}),
            **({"vacuum_windows_count": vac_count} if vac_count else {}),
            **({"fade_in_seconds": fades["fade_in_seconds"]} if fades["fade_in_seconds"] else {}),
            **({"fade_out_seconds": fades["fade_out_seconds"]} if fades["fade_out_seconds"] else {}),
        }
    if name == "generate_music" and params is not None:
        score_info = fields.get("score") if isinstance(fields.get("score"), dict) else {}
        return {
            "mode": getattr(params, "mode", None),
            "bpm": score_info.get("bpm") or getattr(params, "bpm", None),
            **({"keyscale": score_info.get("keyscale") or getattr(params, "keyscale", None)} if (score_info.get("keyscale") or getattr(params, "keyscale", None)) else {}),
            "duration_seconds": fields.get("duration_seconds") or getattr(params, "duration_seconds", None),
            **({"model": score_info.get("model")} if score_info.get("model") else {}),
            **({"lufs": score_info.get("lufs")} if score_info.get("lufs") is not None else {}),
            "acts_count": len(getattr(params, "acts", None) or ()),
            **({"stems_available": bool(fields.get("stems_available"))} if "stems_available" in fields else {}),
        }
    if name == "arrange_music" and params is not None:
        return {
            **({"music_id": fields.get("music_id") or getattr(params, "music_id", None)} if (fields.get("music_id") or getattr(params, "music_id", None)) else {}),
            **({"clip_id": fields.get("replaced_clip_id") or getattr(params, "clip_id", None)} if (fields.get("replaced_clip_id") or getattr(params, "clip_id", None)) else {}),
            "acts_count": len(getattr(params, "acts", None) or ()),
            **({"separated_now": bool(fields.get("separated_now"))} if "separated_now" in fields else {}),
            **({"lufs": fields.get("lufs")} if fields.get("lufs") is not None else {}),
        }
    if name in {"preview", "preview_range"}:
        diag = fields.get("diagnostics") if isinstance(fields.get("diagnostics"), dict) else {}
        av = diag.get("av_sync_deltas") if isinstance(diag.get("av_sync_deltas"), list) else []
        checks = fields.get("layout_checks") if isinstance(fields.get("layout_checks"), list) else []
        info: dict[str, Any] = {
            "visual_evidence_mode": fields.get("visual_evidence_mode"),
            "model_media": fields.get("model_media"),
            "audio_available_to_model": fields.get("audio_available_to_model"),
            "sample_seconds": fields.get("sample_seconds"),
            "layout_checks_count": len(checks),
            "av_sync_cuts": len(av),
            "off_beat_cuts": sum(1 for row in av if isinstance(row, dict) and row.get("off_beat")),
            "has_color_grade_or_optics": diag.get("has_color_grade_or_optics"),
            "has_post_process": diag.get("has_post_process"),
            "optics_active": diag.get("optics_active"),
            "has_adjustment_layer": diag.get("has_adjustment_layer"),
        }
        if checks:
            info["layout_check_kinds"] = sorted({
                str(c.get("kind")) for c in checks if isinstance(c, dict) and c.get("kind")
            })
        if isinstance(diag.get("clip_counts"), dict):
            info["clip_counts"] = diag["clip_counts"]
        if diag.get("transition_count") is not None:
            info["transition_count"] = diag["transition_count"]
        if diag.get("sfx_count") is not None:
            info["sfx_count"] = diag["sfx_count"]
        if getattr(params, "inspect_seconds", None):
            info["inspect_seconds"] = list(params.inspect_seconds)
        if getattr(params, "ranges", None):
            info["ranges_count"] = len(params.ranges)
        if isinstance(diag.get("rhythm_summary"), dict):
            info["rhythm"] = diag["rhythm_summary"]
        audio_health = diag.get("audio_health") if isinstance(diag.get("audio_health"), dict) else None
        windows = fields.get("windows") if isinstance(fields.get("windows"), list) else []
        first_audio = (
            windows[0].get("audio")
            if windows and isinstance(windows[0], dict) and isinstance(windows[0].get("audio"), dict)
            else None
        )
        if audio_health or first_audio:
            audio_dbg: dict[str, Any] = {}
            if audio_health:
                for k in ("dialogue_count", "music_count", "sfx_count", "sfx_per_10s", "vacuum_windows_count", "warnings"):
                    if audio_health.get(k) not in (None, [], 0):
                        audio_dbg[k] = audio_health[k]
                if audio_health.get("music_clips"):
                    audio_dbg["music_clips"] = audio_health["music_clips"]
            if first_audio:
                buses = first_audio.get("buses") if isinstance(first_audio.get("buses"), dict) else {}
                bus_lufs = {
                    b: round(float(v["integrated_lufs"]), 1)
                    for b, v in buses.items()
                    if isinstance(v, dict) and isinstance(v.get("integrated_lufs"), (int, float))
                }
                if bus_lufs:
                    audio_dbg["bus_lufs"] = bus_lufs
                masking = first_audio.get("masking") if isinstance(first_audio.get("masking"), list) else []
                if masking:
                    audio_dbg["masking_codes"] = [str(m.get("code")) for m in masking if isinstance(m, dict) and m.get("code")]
                health = first_audio.get("health") if isinstance(first_audio.get("health"), dict) else {}
                if health.get("bus_snr"):
                    audio_dbg["bus_snr"] = health["bus_snr"]
                if health.get("midband_clash_lu") is not None:
                    audio_dbg["midband_clash_lu"] = health["midband_clash_lu"]
                if health.get("abrupt_ending") is not None:
                    audio_dbg["abrupt_ending"] = bool(health["abrupt_ending"])
                if health.get("max_silence_gap_s") is not None:
                    audio_dbg["max_silence_gap_s"] = health["max_silence_gap_s"]
                arc = health.get("loudness_arc_10")
                if isinstance(arc, list) and arc:
                    audio_dbg["loudness_arc_10"] = arc
                    active_bins = [float(v) for v in arc if isinstance(v, (int, float)) and v > -69.0]
                    if len(active_bins) >= 2:
                        audio_dbg["loudness_dynamic_range_lu"] = round(max(active_bins) - min(active_bins), 2)
                if health.get("vacuum_windows_measured"):
                    audio_dbg["vacuum_windows_measured"] = health["vacuum_windows_measured"]
            if audio_dbg:
                info["audio_diagnostics"] = audio_dbg
        return info
    if name == "insert_program" and params is not None:
        items = list(getattr(params, "items", None) or [params])
        sources = [str(getattr(it, "source", "") or "") for it in items]
        combined_src = "\n".join(sources)
        features = [
            feat for feat, token in (
                ("state", ".state"), ("onDispose", "onDispose"), ("localTime", "localTime"),
                ("localDuration", "localDuration"), ("localFrame", "localFrame"),
                ("localProgress", "localProgress"), ("theme", ".theme"), ("safeArea", "safeArea"),
                ("audio", ".audio"), ("measureText", "measureText"), ("rand", ".rand("),
                ("noise2D", "noise2D("), ("assetMeta", "assetMeta"), ("canvas", ".canvas"),
                ("ctx2d", ".ctx2d"), ("d3", "d3"), ("rough", "rough"),
                ("THREE", "THREE"),
            ) if token in combined_src
        ]
        if re.search(r"""(?:\bfrom\s*['"]motion['"]|\blibs\s*\.\s*motion\b)""", combined_src):
            features.append("motion")
        legacy_patterns = [
            pat for pat, token in (
                ("Math.random", "Math.random"),
                ("Date", "Date.now"),
                ("requestAnimationFrame", "requestAnimationFrame"),
                ("css_keyframes", "@keyframes"),
            ) if token in combined_src
        ]
        bypass_count = sum(1 for it in items if getattr(it, "post_process_bypass", None) is True)
        kinds = [getattr(it, "kind", None) for it in items if getattr(it, "kind", None)]
        return {
            "item_count": len(items),
            "kind": kinds[0] if len(kinds) == 1 else None,
            **({"kinds": sorted(set(kinds))} if len(set(kinds)) > 1 else {}),
            **({"post_process_bypass_count": bypass_count} if bypass_count else {}),
            "ctx_v2_features": features,
            **({"legacy_patterns": legacy_patterns} if legacy_patterns else {}),
        }
    if name == "set_post_process" and params is not None:
        info = {
            k: getattr(params, k)
            for k in (
                "clear", "intensity", "bloom", "bloom_threshold",
                "anamorphic_streak", "anamorphic_tint", "halation",
                "chromatic_aberration", "vignette", "grain",
                "surface_texture", "surface_opacity", "caption_scope",
            )
            if getattr(params, k, None) not in (None, False)
        }
        return info or {"action": "noop"}
    if name == "set_color_grade" and params is not None:
        items = list(getattr(params, "items", None) or [params])
        legacy_keys = (
            "halation", "chromatic_aberration", "vignette", "grain",
            "bloom", "bloom_threshold", "anamorphic_streak", "anamorphic_tint",
            "surface_texture", "surface_opacity", "caption_scope",
        )
        legacy_used = sorted({
            k for it in items for k in legacy_keys
            if getattr(it, k, None) is not None
        })
        presets = [getattr(it, "preset_id", None) for it in items if getattr(it, "preset_id", None)]
        return {
            "item_count": len(items),
            **({"preset_ids": presets} if presets else {}),
            "clear_count": sum(1 for it in items if getattr(it, "clear", False)),
            **({"legacy_optics_fields": legacy_used} if legacy_used else {}),
        }
    if name == "insert_adjustment" and params is not None:
        items = list(getattr(params, "items", None) or [params])
        return {
            "item_count": len(items),
            "has_bloom": any(bool(getattr(it, "bloom", 0.0)) for it in items),
            "has_anamorphic_streak": any(bool(getattr(it, "anamorphic_streak", 0.0)) for it in items),
            "has_surface_texture": any(getattr(it, "surface_texture", None) not in (None, "none") for it in items),
            "has_mask": any(getattr(it, "mask", None) is not None for it in items),
        }
    if name == "load_skill" and params is not None:
        raw_ids = getattr(params, "skill_ids", None)
        single = getattr(params, "skill_id", None) or getattr(params, "slug", None) or getattr(params, "name", None)
        if raw_ids:
            merged = list(
                dict.fromkeys([*([str(single)] if single else []), *(str(s) for s in raw_ids if s)])
            )
            if len(merged) > 1:
                return {"skills": merged}
            return {"skill": merged[0]} if merged else None
        return {"skill": str(single)} if single else None
    if name == "insert_sfx" and params is not None:
        items = list(getattr(params, "items", None) or [params])
        custom_items = [i for i in items if getattr(i, "graph", None) is not None]
        layer_kinds = sorted({
            str(layer.get("kind"))
            for item in custom_items
            for layer in ((getattr(item, "graph", None) or {}).get("layers") or [])
            if isinstance(layer, dict) and layer.get("kind")
        })
        return {
            "item_count": len(items),
            "custom_graph_count": len(custom_items),
            "preset_count": len(items) - len(custom_items),
            **({"custom_layer_kinds": layer_kinds} if layer_kinds else {}),
        }
    return None


async def _execute_call(execute, *, iteration, call_id, name, params, speech, group_id, on_loop_event):
    if turn_trace.collector() is None:
        with bind_progress(call_id, on_loop_event, group_id):
            return await execute(name, params, speech)

    steps = []

    async def progress(event):
        steps.append(event.step)
        await _emit(on_loop_event, event)

    started = time.monotonic()
    error = None
    outcome = None
    try:
        with bind_progress(call_id, progress, group_id):
            outcome = await execute(name, params, speech)
        return outcome
    except BaseException as exc:
        error = {"type": type(exc).__name__, "message": str(exc)}
        raise
    finally:
        observation = isinstance(outcome, ToolObservation)
        ok = error is None and (outcome is None or observation and outcome.ok)
        fields = _parse_observation_json(outcome.text) if observation else {}
        if not ok and error is None:
            message = (outcome.user_error or outcome.text) if observation else getattr(outcome, "reason", outcome)
            error = {"type": type(outcome).__name__, "message": message}
        version = {k: fields[k] for k in ("version", "version_id", "composition_version_id") if k in fields}
        turn_trace.record_tool_span(
            iteration=iteration, tool_call_id=call_id, tool_name=name,
            args_summary=sorted(params.model_fields_set) if params is not None else [],
            duration_ms=int((time.monotonic() - started) * 1000), ok=ok,
            produced_version=version or None, produced_output_id=fields.get("output_id"),
            sub_steps=steps, debug=_tool_span_debug(name, params, fields), error=error,
        )


# A stage can start with a silent tool call. Announce the work once, before
# its activity row; only actual tool results can substantiate completion.
class ToolLoopAgent:
    """One chat-surface agent in the tool-loop form — a declared instance,
    not a subclass per agent (N-30 sibling to ``Agent``). Same declaration
    data (name / prompt / system / assemble / temperature / packs / client),
    minus the single-call contract (schema / postprocess / fallback), plus
    the tool set and the iteration cap. Registers into the shared ``AGENTS``
    roster so the startup self-check's pack resolution covers it."""

    def __init__(
        self,
        *,
        name: str,
        prompt: str,
        system: str,
        assemble: Callable[..., tuple[dict[str, Any], list]],
        tools: list[ChatTool],
        temperature: float = 0.3,
        max_iterations: int = 4,
        turn_timeout_seconds: float | None = None,
        client: LLMClient | None = None,
        packs: list[str] | None = None,
        service_per_call: bool = False,
        per_tool_breaker: bool = False,
    ) -> None:
        if not tools:
            raise ValueError("a tool-loop agent declares its tool set")
        names = [t.name for t in tools]
        if len(set(names)) != len(names):
            raise ValueError(f"duplicate tool names in {name}: {names}")
        self.name = name
        self.prompt = prompt
        self.system = system
        self.assemble = assemble
        self.temperature = temperature
        self.tools = tools
        self.turn_timeout_seconds = turn_timeout_seconds
        self.max_iterations = max_iterations
        self._explicit_client = client
        self.packs = packs or []
        self.service_per_call = service_per_call
        self.per_tool_breaker = per_tool_breaker
        if name in AGENTS:
            raise RuntimeError(f"Duplicate agent declaration: {name}")
        AGENTS[name] = self

    @property
    def client(self):
        return self._explicit_client if self._explicit_client is not None else get_llm_client()

    @client.setter
    def client(self, value) -> None:
        self._explicit_client = value

    @turn_trace.trace_loop()
    async def call_loop(
        self,
        execute: LoopExecute,
        *,
        on_delta: _Hook | None = None,
        on_reasoning: _Hook | None = None,
        on_tool_call: _Hook | None = None,
        on_tool_stream: _Hook | None = None,
        on_tool_ready: _Hook | None = None,
        on_repair: _Hook | None = None,
        on_interim_prose: _Hook | None = None,
        on_loop_event: _Hook | None = None,
        should_stop_rejection: RejectionStop | None = None,
        reuse_observation: Callable[[str, Any], ToolObservation | None] | None = None,
        refresh_context: Callable[[], Awaitable[ContextSnapshot]] | None = None,
        restore_context: Callable[..., Awaitable[ConversationHistory]] | None = None,
        on_context_event: _Hook | None = None,
        tools: list[ChatTool] | None = None,
        round_assembler: Callable[..., RoundAssembly] | None = None,
        dialogue: list[dict] | None = None,
        speech_language_hint: str | None = None,
        system_prompt: str | None = None,
        **ctx: Any,
    ) -> LoopResult:
        """Run the bounded loop: assemble → render → [generate_with_tools →
        execute → feedback/observation] × at most ``max_iterations``.

        ``execute`` returns None to accept a TERMINAL call (the stop), a
        feedback string to reject (echoed, one more iteration), a
        ToolObservation to accept a NON-terminal read (the loop continues
        with the observation on the wire), or a TerminalRefusal to reject
        AND end the loop on the spot (an entry unrecoverable this turn —
        ``LoopResult.ended_by`` names the refusing tool). The hooks:

        - ``on_delta``: prose fragments — iteration 0 only (a rejected
          iteration's speech is replaced speech; later iterations run quiet
          and the envelope paces out — the repair-never-streams law).
        - ``on_reasoning``: reasoning fragments, a liveness signal only.
        - ``on_tool_call``: a call's name became known (the Activity
          projector's ``name_known`` seat + the explicit System Status
          clear, Phase 3 Batch B ③). Streaming path: the client fires it as
          the name arrives; quiet iterations: fired when the response lands.
        - ``on_tool_ready``: a call's arguments completed and validated,
          pre-execution (the question.preview seam — structure, not prose;
          fires on every iteration).
        - ``on_repair``: a rejection iteration begins (the funnel's reserved
          kwarg's loop seat — the repair ACTIVITY opens here via the
          projector's ToolRejected twin; the retired "repairing" System
          Status label rode this hook until Phase 3 Batch B ③).
          Fires ONLY when the previous iteration was a genuine rejection
          (schema truncation / unknown tool / params validation / execute
          guardrail) — an ACCEPTED read's continuation is not a repair and
          never wears the label (2026-09-17 交互完整性批 ②: the read-before-
          write journey used to light "reworking it…" right after a
          successful read — a lie about the world).
        - ``on_interim_prose``: a INTERIM_PROSE was delivered (ADR-109 言语座位
          通用化) — the prose riding ANY non-terminal call (before/after
          are the same seat: an after-report is the next iteration's prose
          meeting the same before-seat). Emitted BEFORE the call executes
          (发射座前移, ADR-104 发射时点修订): the call was accepted at
          params validation, and a waiting read (ADR-102) would otherwise
          hold the speech hostage for the whole wait. Quiet iterations
          never stream — the frontend paces the full text out under the
          typewriter law. InterimProse speech rides its own channel: it
          never enters ``speech_parts``, so the settled reply must stand
          alone. Chat delivers every call. For other agents the cap applies;
          beyond the cap the prose is dropped with a log (节奏护栏 — a
          breaching model loses the channel, it does not overflow it).
          None (the one-shot JSON path) keeps the ledger behavior — the
          prose composes into the envelope as before.
        - ``on_loop_event``: the typed internal-event channel (ADR-087 §3
          Phase 2, U1 裁定) — ``ToolRejected`` at the moment of every
          rejection, ``TerminalAccepted`` / ``ReadAccepted`` at the two
          accept points, ``LoopExhausted`` before the exhausted return.
          The loop emits WHAT HAPPENED and nothing else; user-facing
          meaning is the Activity Projection's job, never the kernel's.
          The iteration boundary has no separate event: its two causes
          (retry-after-rejection / continuation-after-read) already ride
          ``on_repair`` / ``ReadAccepted`` — an event without a consumer is
          a lie waiting to drift.
        - ``should_stop_rejection``: an optional synchronous, caller-owned
          policy receiving the current ``ToolRejected`` and prior rejection
          facts. It may stop a non-recovering retry before ``max_iterations``;
          the result then carries ``no_progress_tool`` (not ``exhausted`` and
          not ``ended_by``), emits no fake ``LoopExhausted``, and makes no
          further model call. The chat caller owns the user-facing close.
        - ``tools``: an optional per-call projection of the declared tool set.
          It changes this turn's wire and dispatch table without mutating the
          shared agent; the default remains the full declaration.
        - ``round_assembler``: an optional caller-owned projection rerun after
          context/draft restore and repair selection. It returns the final tools,
          System, dynamic facts and media policy; execution still validates the call.
        """
        capabilities = getattr(self.client, "capabilities", None)
        if capabilities is None or not capabilities.supports_native_tools:
            raise LLMError(
                f"{type(self.client).__name__} does not declare native tool "
                "support — the chat tool loop speaks Tier 1 (ADR-077 判词④); "
                "the Tier-0 action-JSON floor lands with the second provider."
            )
        template_kwargs, _media = self.assemble(**ctx)
        # The chat agents never carry media; their historical user-message
        # shape is the plain string (StreamingAgent 形态律 — the payload
        # shape is a behavioral surface, byte-preserved here).
        if self.packs:
            from app.agents.contexts import (
                pack_instructions,  # deferred: contexts pulls the chat/pipeline assembly layer
            )

            template_kwargs["packs"] = pack_instructions(self.packs)
        user_prompt = jinja_env.get_template(self.prompt).render(**template_kwargs)
        system_supplements = []
        if self.service_per_call:
            system_supplements.append(jinja_env.get_template("chat/_tool_service.j2").render())
        active_tools = self.tools if tools is None else tools
        if not active_tools:
            raise ValueError("a tool-loop call declares its tool set")
        specs = [tool_spec(t) for t in active_tools]
        declared_by_name = {t.name: t for t in active_tools}
        declared_parameter_schemas = {
            t.name: t.params_model.model_json_schema()
            for t in active_tools
            if t.params_model is not None
        }
        effective_system = self.system if system_prompt is None else system_prompt
        base_messages: list[dict] = [
            {"role": "system", "content": effective_system},
            {"role": "user", "content": user_prompt},
        ]
        calls: list[str] = []
        # 言语账本 (T2b): an ACCEPTED read iteration's speech is kept speech —
        # it composes into the envelope's prefix (the terminal execution and
        # the LoopResult both carry the composed whole). A rejected call's
        # speech is replaced speech and never enters the parts.
        speech_parts: list[str] = []
        # Count published process notes for the per-turn trace.
        interim_proses_sent = 0
        last_emitted_note: str | None = None
        activity_since_last_note = True
        roadmap_established = False
        # Turn-summary observability (ADR-085 评审 2026-09-17 — 「不需要
        # dashboard，日志里能查就够」): ONE line per turn answers the
        # hit-rate questions — reads × interim_proses conversion (ADR-109:
        # the eligible axis retired with the whitelist).
        accepted_reads: list[str] = []
        observation_results: list[tuple[str, bool]] = []
        version_saved = False

        context_usage = None

        def _finish(result: LoopResult) -> LoopResult:
            result.context_usage = context_usage
            result.observations = list(observation_results)
            result.version_saved = version_saved
            result.rejections = list(rejections)
            outcome = result.tool_name or "bare_reply"
            if result.exhausted:
                outcome = "exhausted"
            elif result.no_progress_tool is not None:
                outcome = f"no_progress:{result.no_progress_tool}"
            turn_trace.finalize_turn_trace(
                outcome=f"refused:{result.ended_by}" if result.ended_by else outcome,
                total_iterations=result.iterations,
            )
            logger.info(
                "tool_loop_turn",
                agent=self.name,
                outcome=outcome,
                iterations=result.iterations,
                reads=accepted_reads,
                interim_proses=interim_proses_sent,
            )
            return result
        # The wire continuation after an accepted read: the assistant tool_call
        # echo + the role:tool observation (the standard OpenAI form). The
        # tail survives later rejections, including the rejected call/result
        # pairs, so corrections have the full candidate and prior evidence.
        observation_tail: list[dict] = []
        batch_keys: dict[int, tuple[str, str]] = {}
        media_summaries: dict[int, tuple[str, int, str | None]] = {}
        # Track real tool-execution steps separately from raw loop iterations so
        # zero-tool JSON-parse / schema validation retries never evict images
        # that the model was actively inspecting.
        exec_step = 0
        # Repair-label truthfulness (交互完整性批 ②): set by the rejection
        # paths below, cleared at each iteration's top — on_repair marks a
        # rejection's retry, never an accepted read's continuation.
        prev_rejected = False
        pending_rejection_feedback: str | None = None
        rejected_draft: str | None = None
        invitation: str | None = None
        rejections: list[ToolRejected] = []
        # Active (unresolved) rejections fed to `should_stop_rejection`.
        # Once a tool succeeds (`outcome.ok`), its earlier pre-success retries
        # are cleared here (while `rejections` retains the full forensic log)
        # so ancient resolved retries never insta-kill a later stage.
        active_rejections: list[ToolRejected] = []
        rejected_candidates: list[dict] = []
        tripped_tools: dict[str, str] = {}
        tripped_reattempts = 0
        wrap_up_forced = False
        execution_by_name = dict(declared_by_name)
        parameter_schemas = dict(declared_parameter_schemas)

        def append_tool_notice(text: str) -> None:
            """Keep batch and breaker notices on the affected tool result."""
            message = observation_tail[-1]
            content = message["content"]
            message["content"] = (
                f"{content}\n{text}" if isinstance(content, str)
                else [*content, {"type": "text", "text": text}]
            )

        async def _reject(
            event: ToolRejected, *, unpaired_feedback: str | None = None
        ) -> LoopResult | None:
            """Only responses without a usable tool call need a separate repair notice."""
            nonlocal prev_rejected, pending_rejection_feedback, wrap_up_forced
            iteration = event.iteration
            await _emit(on_loop_event, event)
            previous = tuple(active_rejections)
            rejections.append(event)
            active_rejections.append(event)
            if (
                (event.tool_name is not None or event.kind in {"schema_truncation", "execute_guardrail"})
                and should_stop_rejection is not None
                and should_stop_rejection(event, previous)
            ):
                declared = execution_by_name.get(event.tool_name or "")
                is_non_terminal = declared is not None and not declared.terminal
                if (
                    self.per_tool_breaker
                    and is_non_terminal
                    and event.tool_name is not None
                    and iteration < self.max_iterations - 1
                ):
                    tripped_tools[event.tool_name] = (event.detail or event.kind)[:180]
                    active_rejections[:] = [r for r in active_rejections if r.tool_name != event.tool_name]
                    logger.info(
                        "tool_loop_tool_breaker_tripped",
                        agent=self.name,
                        tool=event.tool_name,
                        iteration=iteration,
                        tripped_count=len(tripped_tools),
                    )
                    if len(tripped_tools) >= 3 or len(active_rejections) >= 6:
                        wrap_up_forced = True
                        notice = (
                            f"Multiple tools ({', '.join(tripped_tools)}) hit retry limits. "
                            "Wrapping up this turn cleanly now."
                        )
                    else:
                        notice = (
                            f"Tool '{event.tool_name}' is paused for the rest of this turn after repeated "
                            "failures. Choose another tool, call ask_user, or reply directly."
                        )
                    if unpaired_feedback is None:
                        append_tool_notice(notice)
                    else:
                        pending_rejection_feedback = _loop_echo(notice)
                    prev_rejected = True
                    return None
                logger.info(
                    "tool_loop_no_progress",
                    agent=self.name,
                    tool=event.tool_name,
                    iteration=iteration,
                    kind=event.kind,
                )
                return _finish(
                    LoopResult(
                        prose="",
                        tool_name=None,
                        params=None,
                        iterations=iteration + 1,
                        calls=calls,
                        no_progress_tool=event.tool_name or event.kind,
                    )
                )
            if unpaired_feedback is not None:
                pending_rejection_feedback = _loop_echo(unpaired_feedback)
            prev_rejected = True
            return None

        assembled_result_count = 0
        prev_iteration_had_rejection = False
        trace = turn_trace.collector()
        deadline = (asyncio.get_running_loop().time() + self.turn_timeout_seconds
                    if self.turn_timeout_seconds is not None else None)
        # A handoff on the last tool iteration still needs one tool-free reply.
        for iteration in range(self.max_iterations + 1):
            closing_reply = iteration == self.max_iterations and observation_results[-1:] == [("submit_proposal", True)]
            if iteration == self.max_iterations and not closing_reply:
                break
            if trace is not None:
                trace.iterations = iteration + 1
            if iteration and prev_rejected and on_repair is not None:
                await _emit(on_repair)
            recovery_retry = prev_rejected or prev_iteration_had_rejection
            prev_rejected = False
            prev_iteration_had_rejection = False
            # rejection 取证批: the rejected attempt's own wall time rides
            # its ToolRejected fact (iteration start → the rejection).
            iteration_started = time.monotonic()
            speech = None
            streaming = on_delta is not None
            snapshot = await refresh_context() if refresh_context is not None else None
            if snapshot is not None and not isinstance(snapshot, ContextSnapshot):
                raise TypeError("refresh_context must return ContextSnapshot")
            summarized = []
            for index, (key, summary) in batch_keys.items():
                if snapshot is not None and key not in snapshot.keys:
                    receipt = json.dumps({"observed_on": key, "superseded": True, "result": summary}, ensure_ascii=False)
                    observation_tail[index] = {**observation_tail[index], "content": receipt}
                    media_summaries.pop(index, None)
                    summarized.append(observation_tail[index]["tool_call_id"])
            batch_keys.clear()

            # Fresh batches arrive intact. Keep one labelled frame per recent immutable
            # source for comparison. Previews and other mutable media never opt in.
            sources = set()
            remaining_chars = 2 * 1024 * 1024
            for index in reversed(list(media_summaries)):
                summary_text, added_step, source = media_summaries[index]
                message = observation_tail[index]
                if added_step >= exec_step:
                    if source:
                        sources.add(source)
                    continue
                if source and source not in sources and len(sources) < 4:
                    parts = message["content"]
                    sample = parts[1:3]
                    size = len(sample[0]["image_url"]["url"])
                    if size <= remaining_chars:
                        sources.add(source)
                        remaining_chars -= size
                        observation_tail[index] = {**message, "content": [parts[0], *sample]}
                        continue
                media_summaries.pop(index, None)
                observation_tail[index] = {**message, "content": summary_text}
                summarized.append(message["tool_call_id"])

            # Compact bulky superseded failed observations and rewritten ProgramObject sources
            # on long turns so context stays lean without thrashing early prefix caches.
            if iteration >= 4 and len(observation_tail) > 12:
                cutoff = len(observation_tail) - 6
                seen_program_clips: set[str] = set()
                for idx in range(len(observation_tail) - 1, -1, -1):
                    msg = observation_tail[idx]
                    if msg.get("role") == "assistant" and msg.get("tool_calls"):
                        updated_calls = None
                        for c_idx, tc in enumerate(msg["tool_calls"]):
                            fn = tc.get("function") or {}
                            if fn.get("name") == "insert_program" and isinstance(fn.get("arguments"), str) and len(fn["arguments"]) > 1200:
                                try:
                                    parsed_arg = json.loads(fn["arguments"])
                                except Exception:
                                    continue
                                items_list = parsed_arg.get("items") if isinstance(parsed_arg, dict) and isinstance(parsed_arg.get("items"), list) else [parsed_arg]
                                clip_ids = [it.get("clip_id") for it in items_list if isinstance(it, dict)]
                                if not clip_ids or len(clip_ids) != len(items_list) or not all(isinstance(k, str) and k for k in clip_ids):
                                    continue
                                if idx < cutoff and all(k in seen_program_clips for k in clip_ids):
                                    if updated_calls is None:
                                        updated_calls = list(msg["tool_calls"])
                                    updated_calls[c_idx] = {
                                        **tc,
                                        "function": {
                                            **fn,
                                            "arguments": json.dumps({"compacted": True, "clip_ids": clip_ids}, ensure_ascii=False),
                                        },
                                    }
                                seen_program_clips.update(clip_ids)
                        if updated_calls is not None:
                            observation_tail[idx] = {**msg, "tool_calls": updated_calls}
                    elif idx < cutoff and msg.get("role") == "tool" and isinstance(msg.get("content"), str) and len(msg["content"]) > 1200:
                        content_str = msg["content"]
                        if '"ok": false' in content_str or '"ok":false' in content_str:
                            try:
                                payload = json.loads(content_str)
                                if isinstance(payload, dict) and payload.get("ok") is False:
                                    compact_err = {
                                        "ok": False,
                                        "compacted": True,
                                        "kind": payload.get("kind"),
                                        "error": (payload.get("errors") or [{}])[0].get("msg") if isinstance(payload.get("errors"), list) and payload.get("errors") else str(payload.get("repair") or content_str[:200]),
                                    }
                                    observation_tail[idx] = {**msg, "content": json.dumps(compact_err, ensure_ascii=False)}
                                    summarized.append(msg.get("tool_call_id", ""))
                            except Exception:
                                pass
            feedback = (
                [{"role": "user", "content": pending_rejection_feedback}]
                if pending_rejection_feedback is not None else []
            )
            if rejected_draft:
                # A rejected presentation has no durable message. Preserve its
                # writing for this repair only, in the assistant's own role.
                feedback.insert(0, {"role": "assistant", "content": rejected_draft})
                rejected_draft = None
            # Rejection feedback is a ONE-ROUND control message. Assembling it
            # consumes it; later rounds retain only durable observations and
            # any newly rejected call's own feedback.
            pending_rejection_feedback = None
            shared = [{"role": "user", "content": observation_wire_content(ToolObservation(snapshot.text, images=snapshot.images))}] if snapshot and (snapshot.text or snapshot.images) else []
            history = await restore_context(snapshot, [*base_messages, *(dialogue or []), *observation_tail, *feedback, *shared]) if restore_context is not None else ConversationHistory()
            if round_assembler is not None:
                has_new_result = len(observation_results) > assembled_result_count
                new_result_ok = has_new_result and observation_results[-1][1]
                assembled = round_assembler(
                    tools=active_tools,
                    snapshot=snapshot,
                    iteration=iteration,
                    interim_prose_count=interim_proses_sent,
                    new_result=bool(new_result_ok),
                    new_result_tool=observation_results[-1][0] if new_result_ok else None,
                    version_saved=version_saved,
                )
                assembled_result_count = len(observation_results)
            else:
                assembled = RoundAssembly(tools=active_tools, system=effective_system)
            if isinstance(assembled.context, str) and '"current_roadmap"' in assembled.context:
                roadmap_established = True
            round_tools = assembled.tools
            now_loop = asyncio.get_running_loop().time()
            deadline_red = (
                self.per_tool_breaker
                and deadline is not None
                and (deadline - now_loop) <= 60.0
            )
            # Soft-landing wrap-up on the final iteration, Red-Zone deadline (<=60s left),
            # or multi-tool breaker escalation: retain only terminal handoff tools
            # with a dedicated 60s grace window so the model always writes a real director handoff.
            soft_landing = closing_reply or ((bool(round_tools) or assembled.project_final is not None) and (
                wrap_up_forced
                or deadline_red
                or (self.max_iterations >= 8 and iteration == self.max_iterations - 1)
            ))
            caller = assembled.caller_state or {}
            has_timeline = bool(
                version_saved or caller.get("recent_edit") or (caller.get("video_target") or {}).get("clip_count")
            )
            if soft_landing and (self.per_tool_breaker or has_timeline):
                closing_tools = ("export_video", "ask_user") if has_timeline else ("submit_proposal", "ask_user", "export_video")
                round_tools = [
                    t for t in round_tools
                    if t.name in closing_tools and t.name not in tripped_tools
                ]
            # The editor owns video_target even while creating the first draft.
            thinking = "video_target" in caller
            effective_system = assembled.system
            wire_system = "\n".join([effective_system, *system_supplements])
            base_messages[0] = {"role": "system", "content": wire_system}
            if not assembled.include_project_context:
                shared = []
            if assembled.context:
                shared = [*shared, {"role": "user", "content": observation_wire_content(
                    ToolObservation(assembled.context, images=assembled.media)
                )}]
            if deadline is not None and not soft_landing:
                left = deadline - now_loop
                if 0 < left < min(180.0, self.turn_timeout_seconds / 2):
                    shared.append({"role": "user", "name": "application_context", "content": (
                        f"本轮剩余处理时间约 {int(left)} 秒。集中完成用户点名的交付。"
                        "已有初稿时，把必要局改合并提交，给最新版本留出审片、导出或用户授权的时间。"
                    )})
            if soft_landing:
                wrap_hint = "[System notice] This turn is wrapping up now. Do not attempt further timeline edits. "
                if not round_tools:
                    wrap_hint += "Do not call any tools. "
                elif has_timeline:
                    wrap_hint += (
                        "For a delivery request, use export_video if the current cut is ready and still undelivered. "
                        "Otherwise reply directly. Use ask_user only for a missing user decision. "
                    )
                else:
                    wrap_hint += (
                        "For a script handoff call submit_proposal with the complete document, then reply directly. "
                        "Call ask_user only if missing materials require the user's decision. "
                    )
                wrap_hint += (
                    "Reply concisely in the user's language. Describe what is actually saved or delivered "
                    "on the current version and what remains or is blocked."
                )
                shared = [*shared, {"role": "user", "content": wrap_hint}]
            history_messages = list(history.messages)
            opening = base_messages[1:]
            if assembled.opening_text is not None:
                history_messages = []
                opening = [{"role": "user", "content": assembled.opening_text}]
            for tool in round_tools:
                if execution_by_name.get(tool.name) is not tool:
                    execution_by_name[tool.name] = tool
                    if tool.params_model is not None:
                        parameter_schemas[tool.name] = tool.params_model.model_json_schema()
            by_name = {t.name: t for t in round_tools} if closing_reply or assembled.enforce_offered_tools else execution_by_name
            round_specs = specs if round_tools == active_tools else [tool_spec(t) for t in round_tools]
            # Keep refreshed evidence outside the stable history/observation prefix.
            if dialogue is not None:
                # On this provider, application-supplied evidence (including images)
                # uses user-role content parts. Name the source separately from the human.
                opening = [{**message, "name": "application_context"} for message in opening]
                shared = [{**message, "name": "project_evidence"} for message in shared]
                feedback = [{**message, "name": "tool_feedback"} if message["role"] == "user" else message
                            for message in feedback]
            round_dialogue = dialogue
            dialogue_window_audit: dict[str, int] | None = None
            if assembled.project_reply and dialogue is not None:
                # Keep recent speech in its original roles. Always include the
                # current user row in full, even when it alone exceeds the window.
                end = next((i + 1 for i in reversed(range(len(dialogue)))
                            if dialogue[i]["role"] == "user"), 0)
                start = max(0, end - 1)
                remaining = 8000
                while start and len(dialogue[start - 1]["content"]) <= remaining:
                    start -= 1
                    remaining -= len(dialogue[start]["content"])
                round_dialogue = dialogue[start:end]
                dialogue_window_audit = {
                    "window_limit_chars": 8000,
                    "total_messages": end,
                    "retained_messages": len(round_dialogue),
                    "dropped_messages": start,
                    "total_chars": sum(len(m["content"]) for m in dialogue[:end]),
                    "retained_chars": sum(len(m["content"]) for m in round_dialogue),
                }
            opening_index = 1 + len(history_messages)
            if dialogue is None:
                messages = [base_messages[0], *history_messages, *opening, *observation_tail, *feedback, *shared]
                dialogue_start = opening_index + len(opening)
                observation_start = dialogue_start
                feedback_start = observation_start + len(observation_tail)
                project_start = feedback_start + len(feedback)
            else:
                # The transcript includes the current input, even when it was a dock pick.
                # Keep dynamic server evidence after the stable history/dialogue/observation
                # prefix so per-iteration version & receipt refreshes preserve prompt cache.
                if assembled.opening_text is not None:
                    opening = []
                dialogue_start = opening_index + len(opening)
                observation_start = dialogue_start + len(round_dialogue)
                feedback_start = observation_start + len(observation_tail)
                project_start = feedback_start + len(feedback)
                messages = [base_messages[0], *history_messages, *opening,
                            *round_dialogue, *observation_tail, *feedback, *shared]
            # In-turn stale preview media eviction: when a long self-polish turn runs preview()
            # multiple times, keep only the latest preview's heavy video/image bytes so payload size
            # never snowballs into provider HTTP 400 limits.
            preview_call_ids = {
                tc.get("id")
                for m in messages
                if m.get("role") == "assistant"
                for tc in (m.get("tool_calls") or [])
                if (tc.get("function") or {}).get("name") in {"preview", "preview_range"}
            }
            preview_media_indices = [
                idx
                for idx, m in enumerate(messages)
                if m.get("role") == "tool"
                and m.get("tool_call_id") in preview_call_ids
                and isinstance(m.get("content"), list)
                and any(p.get("type") in {"video_url", "image_url"} for p in m["content"])
            ]
            evict_preview_indices = set(preview_media_indices[:-1]) if len(preview_media_indices) > 1 else set()
            evicted_preview_call_ids = [
                messages[idx].get("tool_call_id")
                for idx in sorted(evict_preview_indices)
                if messages[idx].get("tool_call_id")
            ]
            evicted_preview_parts = 0

            # Old tool media may already have been folded into text. Only claim an
            # image is present if the current request actually includes its pixels.
            sent_images: dict[str, int] = {}
            for index, message in enumerate(messages):
                parts = message.get("content")
                if not isinstance(parts, list):
                    continue
                projected = []
                for part in parts:
                    ptype = part.get("type")
                    if index in evict_preview_indices and ptype in {"video_url", "image_url"}:
                        evicted_preview_parts += 1
                        projected.append({"type": "text", "text": "[Superseded earlier preview media evicted; inspect the latest preview.]"})
                        continue
                    if ptype == "image_url":
                        digest = hashlib.sha256(part["image_url"]["url"].encode()).hexdigest()
                        if digest in sent_images:
                            projected.append({"type": "text", "text": f"Same pixels as image {sent_images[digest]} in this request."})
                            continue
                        sent_images[digest] = len(sent_images) + 1
                    projected.append(part)
                if projected != parts:
                    messages[index] = {**message, "content": projected}
            assembly = {
                "agent": self.name, "iteration": iteration, "max_iterations": self.max_iterations,
                "system_sources": [
                    source for prompt in (effective_system, *system_supplements)
                    for source in getattr(prompt, "sources", [])
                ],
                "user_sources": getattr(user_prompt, "sources", []),
                "template_variables": sorted(template_kwargs),
                "declared_packs": self.packs,
                "pack_text": template_kwargs.get("packs"),
                "conversation_context": history.audit,
                "dialogue_window": dialogue_window_audit,
                "rejections": [{"iteration": r.iteration, "tool_name": r.tool_name,
                                "kind": r.kind, "detail": r.detail} for r in rejections],
                "accepted_reads": list(accepted_reads),
                "summarized_observation_ids": summarized,
                "retained_observation_ids": [m["tool_call_id"] for m in observation_tail if m.get("tool_call_id")],
                "rejected_candidates": list(rejected_candidates),
                "candidate_retained": (
                    all(any(c.get("id") == candidate["call_id"]
                            for m in messages for c in m.get("tool_calls", []))
                        for candidate in rejected_candidates)
                    if rejected_candidates else None
                ),
                "in_turn_preview_eviction": {
                    "active_preview_media_messages": len(preview_media_indices) - len(evict_preview_indices),
                    "evicted_preview_messages": len(evict_preview_indices),
                    "evicted_media_parts": evicted_preview_parts,
                    "evicted_call_ids": evicted_preview_call_ids,
                } if preview_media_indices else None,
                "message_sections": {"system": [0], "conversation_history": list(range(1, 1 + len(history_messages))),
                                     "opening_and_feedback": list(range(opening_index, opening_index + len(opening))),
                                     "observations": list(range(observation_start, feedback_start)),
                                     "loop_feedback": list(range(feedback_start, feedback_start + len(feedback))),
                                     "project_context": list(range(project_start, project_start + len(shared))),
                                     "dialogue": list(range(dialogue_start, dialogue_start + len(round_dialogue or [])))},
            }
            if trace is not None:
                sources = [*assembly["system_sources"], *(assembly["user_sources"] if opening and assembled.opening_text is None else [])]
                prompt_diag: dict[str, Any] = {}
                if isinstance(assembled.trace.get("diagnostics"), dict):
                    prompt_diag.update(assembled.trace["diagnostics"])
                if assembly["in_turn_preview_eviction"]:
                    prompt_diag["in_turn_preview_eviction"] = assembly["in_turn_preview_eviction"]
                turn_trace.record_prompt_assembly(
                    iteration=iteration, agent=self.name,
                    template_files=[s["template"] for s in sources] + assembled.trace.get("template_files", []),
                    context_sources=assembled.trace.get("context_sources", {}),
                    project_resources=assembled.trace.get("project_resources", {}),
                    offered_tools=[tool.name for tool in round_tools],
                    diagnostics=prompt_diag or None,
                )
            report_context = self.name == "intent_router"
            context_capacity = _context_capacity(getattr(self.client, "model", None)) if report_context else 1_000_000
            if report_context:
                from app.chat.conversation_context import text_cost

                context_usage = ContextUsage(
                    text_cost(messages) + text_cost(round_specs),
                    estimated=True,
                    capacity=context_capacity,
                )
                await _emit(on_loop_event, context_usage)
            try:
                grace = min(60.0, self.turn_timeout_seconds) if self.turn_timeout_seconds is not None else 60.0
                effective_deadline = (
                    max(deadline, asyncio.get_running_loop().time() + grace)
                    if (soft_landing and self.per_tool_breaker and deadline is not None)
                    else deadline
                )
                inference_timeout = asyncio.timeout_at(effective_deadline)
                async with inference_timeout:
                    with bind_model_prompt(assembly):
                        if streaming:
                            note_emitted = False
                            for stream_attempt in range(3):
                                speech = RoundSpeech(
                                    working=getattr(on_delta, "work_started", lambda: bool(accepted_reads))(),
                                    project=assembled.project_reply,
                                    project_final=assembled.project_final,
                                    note=None if (note_emitted or recovery_retry) else on_interim_prose,
                                    tools=round_tools,
                                    guarded=bool(
                                        assembled.defer_prose or assembled.validate_bare_reply
                                        or assembled.missing_tool_feedback
                                    ),
                                    sensitive=assembled.sensitive_tokens,
                                    emit=on_delta,
                                    on_tool=None if self.service_per_call else on_tool_call,
                                    on_tool_stream=on_tool_stream,
                                    require_step_update=roadmap_established,
                                )
                                try:
                                    result = await self.client.generate_stream_with_tools(
                                        messages=messages,
                                        tools=round_specs,
                                        temperature=self.temperature,
                                        thinking=thinking,
                                        on_delta=speech.delta,
                                        on_reasoning=on_reasoning,
                                        on_tool_call=speech.tool,
                                    )
                                    if not assembled.defer_prose or not assembled.defer_prose(result.content, result.tool_calls):
                                        await speech.finish(result.tool_calls)
                                    break
                                except LLMError as exc:
                                    note_emitted = note_emitted or speech.seated
                                    can_retry = (
                                        stream_attempt < 2
                                        and not isinstance(exc, LLMSchemaError)
                                        and exc.user_key
                                        in {
                                            "provider_unreachable",
                                            "provider_unavailable",
                                            "provider_rate_limited",
                                        }
                                        and not speech.emitted
                                        and (self.service_per_call or not speech.has_tool)
                                    )
                                    if not can_retry:
                                        raise
                                    backoff_s = min(2 ** (stream_attempt + 1), 6)
                                    logger.warning(
                                        "tool_loop_stream_retry",
                                        agent=self.name,
                                        iteration=iteration,
                                        attempt=stream_attempt + 1,
                                        user_key=exc.user_key,
                                        backoff_s=backoff_s,
                                    )
                                    await asyncio.sleep(backoff_s)
                        else:
                            result = await self.client.generate_with_tools(
                                messages=messages,
                                tools=round_specs,
                                temperature=self.temperature,
                                thinking=thinking,
                            )
                            for tool_call in (() if self.service_per_call else result.tool_calls):
                                await _emit(on_tool_call, tool_call.name)
                if report_context and result.prompt_tokens is not None:
                    context_usage = ContextUsage(
                        result.prompt_tokens,
                        estimated=False,
                        capacity=context_capacity,
                    )
                    await _emit(on_loop_event, context_usage)
            except TimeoutError:
                if not inference_timeout.expired():
                    raise
                # No tool is executing at this boundary. Settle from the actual saved state.
                await _emit(on_loop_event, LoopExhausted(iterations=iteration + 1))
                return _finish(LoopResult(prose="", tool_name=None, params=None, calls=calls,
                                          iterations=iteration + 1, exhausted=True))
            except LLMSchemaError as e:
                # The truncation signature (finish_reason=tool_calls but
                # arguments hit EOF) — schema class: absorbed into the loop
                # with the reason as feedback, never a blind re-roll.
                logger.info(
                    "tool_loop_rejection",
                    agent=self.name,
                    iteration=iteration,
                    kind="schema_truncation",
                    tool=e.tool_name,
                    detail=str(e)[:200],
                )
                if e.tool_name == "ask_user":
                    truncation_feedback = (
                        f"{e}\n"
                        "Your `ask_user` arguments were truncated mid-JSON. "
                        "Switch to the flat single-question form using only top-level `question`, `options`, "
                        "`recommended_id`, and `default_path` (omit nested `items`), keeping each option's "
                        "`description` concise — or skip asking and proceed directly with your recommended default."
                    )
                else:
                    truncation_feedback = (
                        f"{e}\n"
                        "Your tool arguments were truncated mid-JSON. "
                        "Return valid, compact JSON arrays and objects with concise string values and properly escaped quotes."
                    )
                stopped = await _reject(
                    ToolRejected(
                        kind="schema_truncation",
                        tool_name=e.tool_name,
                        iteration=iteration,
                        detail=str(e)[:200],
                        duration_ms=int((time.monotonic() - iteration_started) * 1000),
                    ),
                    unpaired_feedback=truncation_feedback,
                )
                if stopped is not None:
                    return stopped
                continue
            # Misplaced speech (an args-level "prose" habit key) reads as
            # speech when the content channel stayed empty (读容忍, below).
            prose = result.content
            if assembled.project_reply:
                prose = assembled.project_reply(prose)
            if (
                len(result.tool_calls) == 1
                and result.tool_calls[0].name == assembled.invitation_tool
            ):
                if invitation is None and prose.strip():
                    invitation = prose.strip()
            else:
                invitation = None
            if not result.tool_calls:
                if not prose.strip():
                    # An empty, tool-less response is a
                    # malformed turn, never a bare reply — fed back and
                    # retried within the iteration budget, so a provider
                    # flake gets a repair round instead of lying down as
                    # the cannot-do floor. Exhaustion on repeats still
                    # degrades honestly.
                    logger.info(
                        "tool_loop_rejection",
                        agent=self.name,
                        iteration=iteration,
                        kind="empty_bare_reply",
                    )
                    stopped = await _reject(
                        ToolRejected(
                            kind="empty_bare_reply",
                            tool_name=None,
                            iteration=iteration,
                            detail=None,
                            duration_ms=int((time.monotonic() - iteration_started) * 1000),
                        ),
                        unpaired_feedback=(
                            "上次回复为空，既没有正文也没有调用工具。请在正文中作答，或只调用一个工具。"
                        ),
                    )
                    if stopped is not None:
                        return stopped
                    continue
                required_feedback = assembled.validate_bare_reply(prose) if assembled.validate_bare_reply else None
                if required_feedback:
                    rejected_draft = prose[:8000]
                if not required_feedback and not soft_landing:
                    required_feedback = assembled.missing_tool_feedback
                has_terminal_tool = any(t.terminal and t.name != "ask_user" for t in round_tools)
                editor_can_finish = (
                    assembled.allow_bare_reply
                    or soft_landing
                    or not has_terminal_tool
                    or (assembled.project_reply is not None and bool(observation_tail))
                )
                if self.service_per_call and not required_feedback and not editor_can_finish:
                    required_feedback = "在助手消息正文中回答，并调用合适的终结工具。"
                if required_feedback:
                    stopped = await _reject(
                        ToolRejected(
                            kind="execute_guardrail",
                            tool_name=None,
                            iteration=iteration,
                            detail=required_feedback[:200],
                            duration_ms=int((time.monotonic() - iteration_started) * 1000),
                        ),
                        unpaired_feedback=required_feedback,
                    )
                    if stopped is not None:
                        return stopped
                    continue
                # Only unseated speech can precede the final reply.
                return _finish(
                    LoopResult(
                        prose=_compose_speech([*speech_parts, prose]),
                        tool_name=None,
                        params=None,
                        iterations=iteration + 1,
                        calls=calls,
                    )
                )
            batched = len(result.tool_calls) > 1
            defer_export = False
            if batched and any(c.name == "export_video" for c in result.tool_calls):
                from app.chat.editor import WRITE_TOOLS

                for call in result.tool_calls:
                    if call.name in WRITE_TOOLS or call.name == "apply_composition_edits":
                        defer_export = True
                        break
                    if call.name == "insert_sfx":
                        args = _unwrap_item_dialect(call.arguments, parameter_schemas.get(call.name))
                        items = args.get("items", [args])
                        if isinstance(items, list) and any(
                            isinstance(item, dict) and item.get("at_seconds") is not None
                            for item in items
                        ):
                            defer_export = True
                            break
            if defer_export:
                prose = ""
            status_tools = {"update_steps", "update_focus"}
            round_has_step_update = any(c.name == "update_steps" for c in result.tool_calls)
            step_prose_allowed = (not recovery_retry) and ((not roadmap_established) or round_has_step_update)
            terminals = {"ask_user"}
            collaboration_batch = (batched and sum(c.name in terminals for c in result.tool_calls) == 1
                                   and all(c.name in terminals | status_tools for c in result.tool_calls))
            non_status_calls = [c for c in result.tool_calls if c.name not in status_tools]
            status_paired_batch = (
                batched and not collaboration_batch and not defer_export
                and any(c.name in status_tools for c in result.tool_calls)
                and len(non_status_calls) == 1
                and non_status_calls[0].name in by_name
                and not by_name[non_status_calls[0].name].terminal
                and not by_name[non_status_calls[0].name].batchable
            )
            response_prose = "" if any(c.name == "submit_proposal" for c in result.tool_calls) else prose
            prose_handled = False
            wire_calls = [
                {"id": call.id or f"call_{iteration}_{index}", "type": "function",
                 "function": {"name": call.name, "arguments": json.dumps(call.arguments, ensure_ascii=False)}}
                for index, call in enumerate(result.tool_calls)
            ]
            assistant_message = result.assistant_message or {"role": "assistant", "content": prose or ""}
            # Keep the provider's arguments and optional reasoning for the next
            # model request. Use the same fallback id as the tool result if needed.
            original_calls = assistant_message.get("tool_calls") or wire_calls
            assistant_message = {"role": "assistant", **assistant_message, "tool_calls": [
                {**original, "id": wire["id"]} for original, wire in zip(original_calls, wire_calls, strict=True)
            ]}
            if batched:
                observation_tail.append(assistant_message)

            group_id = (
                (assembly.get("model_call_id") or wire_calls[0]["id"])
                if batched and self.service_per_call and not collaboration_batch and not status_paired_batch
                else None
            )
            if len({wire["id"] for wire in wire_calls}) != len(wire_calls):
                raise ValueError("The provider returned ambiguous duplicate native call IDs.")
            members = {}
            started = set()
            has_non_terminal = any(
                (by_name.get(c.name) is not None and not by_name[c.name].terminal)
                for c in result.tool_calls
            )
            has_terminal = any(
                (by_name.get(c.name) is not None and by_name[c.name].terminal)
                for c in result.tool_calls
            )
            if group_id:
                for index, (request, wire) in enumerate(zip(result.tool_calls, wire_calls, strict=True)):
                    if defer_export and request.name == "export_video":
                        continue
                    declared = by_name.get(request.name)
                    presentation = declared.presentation if declared else None
                    if presentation is not None and presentation.kind in ("focus", "steps"):
                        continue
                    if has_non_terminal and declared is not None and declared.terminal:
                        continue
                    if reuse_observation and declared and declared.batchable and declared.params_model:
                        try:
                            model_params = declared.params_model.model_validate(request.arguments)
                        except ValidationError:
                            pass  # The dispatch path projects the validation failure.
                        else:
                            if reuse_observation(request.name, model_params) is not None:
                                continue
                    member = BatchMember(group_id, wire["id"], request.name, index, len(wire_calls),
                                         presentation.active_key if presentation else None)
                    members[wire["id"]] = member
                # Emit the model's interim progress note BEFORE BatchDeclared so the
                # transcript order is always [interim_prose] -> [batch activities],
                # preventing the frontend from prematurely closing the previous work
                # fold and exposing an orphan interim row with action buttons.
                batch_will_reject = (
                    batched
                    and not self.service_per_call
                    and any(
                        c.name in by_name
                        and (by_name[c.name].terminal or not by_name[c.name].batchable)
                        for c in result.tool_calls
                    )
                )
                if (
                    members
                    and has_non_terminal
                    and not has_terminal
                    and not batch_will_reject
                    and step_prose_allowed
                    and response_prose.strip()
                    and on_interim_prose is not None
                ):
                    prose_handled = True
                    note_text = response_prose.strip()
                    if not (speech and speech.seated) and (activity_since_last_note or note_text != last_emitted_note):
                        await _emit(on_interim_prose, note_text)
                        last_emitted_note = note_text
                        activity_since_last_note = False
                    interim_proses_sent += 1
                if members:
                    await _emit(on_loop_event, BatchDeclared(tuple(members.values())))

            async def remember(call, call_id, observation, executed_arguments=None, *, deferred=False):
                nonlocal prev_iteration_had_rejection
                if not observation.ok and not deferred:
                    prev_iteration_had_rejection = True
                if group_id and call_id in members and call_id not in started:
                    await _emit(on_loop_event, replace(members[call_id], state="not_executed"))
                if not batched:
                    observation_tail.append(assistant_message)
                index = len(observation_tail)
                summary = observation.project_text or observation.text
                if batched and observation.valid_for_key:
                    batch_keys[index] = (observation.valid_for_key, summary)
                if observation.images:
                    media_summaries[index] = (summary, exec_step, observation.retain_image_for)
                observation_tail.append({"role": "tool", "tool_call_id": call_id, "name": call.name,
                                         "content": observation_wire_content(observation)})
                await _emit(on_context_event, ToolExchange(
                    call_id=call_id, tool_name=call.name, arguments=call.arguments,
                    observation=observation, base_keys=snapshot.keys if snapshot else frozenset(),
                    executed_arguments=executed_arguments, iteration=iteration, call_index=call_index, group_id=group_id,
                ))

            def validation_span(call_id, name, raw, detail):
                turn_trace.record_tool_span(
                    iteration=iteration, tool_call_id=call_id, tool_name=name,
                    args_summary=sorted(raw) if isinstance(raw, dict) else [], duration_ms=0,
                    ok=False, error={"type": "params_validation", "message": detail},
                )

            unsafe = [call for call in result.tool_calls if call.name in by_name
                      and (by_name[call.name].terminal or not by_name[call.name].batchable)]
            exec_step += 1
            group = by_name.get(result.tool_calls[0].name)
            finish_batch = group.finish_batch if group and all(call.name == group.name for call in result.tool_calls) else None
            batch_observations = []
            if batched and unsafe and not self.service_per_call and not collaboration_batch and not status_paired_batch:
                # Reject BEFORE any work: no first write, silent drops or forked starts.
                feedback = "本批未执行。内容写入和终结操作必须单独提交，只有声明为可批量执行的读取或资源准备可以合并。"
                calls.extend(call.name for call in result.tool_calls)
                for call_index, call in enumerate(result.tool_calls):
                    await remember(call, wire_calls[call_index]["id"], ToolObservation(feedback, ok=False))
                stopped = await _reject(ToolRejected(kind="execute_guardrail", tool_name=result.tool_calls[0].name,
                    iteration=iteration, detail=feedback, duration_ms=0))
                if stopped is not None:
                    return stopped
                continue

            # Only immutable-version readers with isolated DB sessions opt in.
            # Validate the whole read-only set before launching any sibling.
            # A malformed member goes through the ordinary per-item diagnostics below.
            parallel_params = []
            read_results = {}
            media_group = group_id and all(
                c.name in by_name and by_name[c.name].independent_media for c in result.tool_calls
            )
            paused_member = None
            if group_id and len(members) == len(wire_calls) and (media_group or all(c.name in by_name and by_name[c.name].snapshot_read for c in result.tool_calls)):
                try:
                    parallel_params = [by_name[c.name].params_model.model_validate(c.arguments)
                                       for c in result.tool_calls]
                except ValidationError:
                    pass

            async def inspect_member(member, validated):
                start = time.monotonic()
                observed = await _execute_call(execute, iteration=iteration, call_id=member.call_id,
                    name=member.tool_name, params=validated, speech="", group_id=group_id, on_loop_event=on_loop_event)
                duration = int((time.monotonic() - start) * 1000)
                return member, observed, duration

            execution_order = list(enumerate(result.tool_calls))

            def _batch_priority(pair):
                tool_name = pair[1].name
                if tool_name in status_tools:
                    return 0
                if tool_name == "record_creative_decision":
                    return 1
                if tool_name in terminals or (defer_export and tool_name == "export_video"):
                    return 5
                if tool_name == "preview":
                    return 3
                if tool_name == "review_video":
                    return 4
                return 2

            has_ordered_tool = any(
                c.name in status_tools or c.name in {"record_creative_decision", "preview", "review_video"}
                for _, c in execution_order
            )
            if collaboration_batch or status_paired_batch or defer_export or (batched and has_ordered_tool):
                execution_order.sort(key=_batch_priority)
            batch_saved = False
            for position, (call_index, call) in enumerate(execution_order):
                call_id = call.id or f"call_{iteration}_{call_index}"
                prose = response_prose if not prose_handled else ""
                if collaboration_batch:
                    prose = response_prose if call.name in terminals else ""
                elif status_paired_batch:
                    prose = response_prose if (not prose_handled and call.name not in status_tools) else ""
                calls.append(call.name)
                if self.per_tool_breaker and call.name in tripped_tools:
                    tripped_reattempts += 1
                    await remember(call, call_id, ToolObservation(
                        f"Tool '{call.name}' is paused for the rest of this turn ({tripped_tools[call.name]}). "
                        "Do not call it again; choose another tool, call ask_user, or reply directly.",
                        ok=False,
                    ))
                    if tripped_reattempts >= 2:
                        wrap_up_forced = True
                    continue
                tool = by_name.get(call.name)
                if defer_export and call.name == "export_video":
                    saved = "The new version is saved." if batch_saved else "Check the edit results."
                    await remember(call, call_id, ToolObservation(
                        f"Export deferred. {saved} Review or confirm the current version, "
                        "then call export_video in the next iteration.", ok=False), deferred=True)
                    continue
                if group_id and tool and (tool.terminal or not tool.batchable):
                    await remember(call, call_id, ToolObservation(
                        "Not executed. Review the sibling results, then submit this action separately.", ok=False))
                    continue
                if tool is None:
                    offered_names = [
                        t.name for t in (round_tools if assembled.enforce_offered_tools else active_tools)
                    ]
                    unknown_feedback = f"未知工具 {call.name!r}。请从以下工具中选一个：" + ", ".join(offered_names)
                    if not batched:
                        await remember(call, call_id, ToolObservation(unknown_feedback, ok=False))
                    logger.info(
                        "tool_loop_rejection",
                        agent=self.name,
                        iteration=iteration,
                        kind="unknown_tool",
                        tool=call.name,
                    )
                    if batched:
                        await remember(call, call_id, ToolObservation(unknown_feedback, ok=False))
                        continue
                    stopped = await _reject(
                        ToolRejected(
                            kind="unknown_tool",
                            tool_name=call.name,
                            iteration=iteration,
                            detail=None,
                            duration_ms=int((time.monotonic() - iteration_started) * 1000),
                        ),
                    )
                    if stopped is not None:
                        return stopped
                    continue
                # The tool owns its arguments, including discriminators like
                # program kind. Speech is projected through the content channel.
                raw = dict(call.arguments)
                habit_prose = raw.pop("prose", None) or ""
                if not defer_export and not prose_handled and not prose.strip() and isinstance(habit_prose, str):
                    prose = habit_prose
                raw = _unwrap_item_dialect(raw, parameter_schemas.get(call.name))
                dispatch_name = call.name
                dispatch_tool = tool
                if tool.params_model is not None:
                    raw, changes = normalize_numeric_arguments(raw, parameter_schemas[call.name])
                    trace_argument_normalization(model_call_id=assembly.get("model_call_id"), tool_call_id=call_id, agent=self.name, iteration=iteration, changes=changes)
                params: BaseModel | None = None
                if tool.params_model is not None:
                    try:
                        params = tool.params_model.model_validate(raw)
                        trace_argument_normalization(model_call_id=assembly.get("model_call_id"), tool_call_id=call_id, agent=self.name, iteration=iteration, changes=numeric_string_changes(raw, params.model_dump(mode="json")))
                    except ValidationError as e:
                        errors = json.loads(e.json(include_input=False, include_url=False))
                        validation_span(call_id, call.name, raw, str(e))
                        rejected_candidates.append({
                            "iteration": iteration, "call_id": call_id,
                            "tool_name": call.name, "arguments": raw, "errors": errors,
                        })
                        logger.info("tool_loop_rejection", agent=self.name, iteration=iteration,
                            kind="params_validation", tool=call.name, detail=str(e)[:200])
                        await remember(call, call_id, ToolObservation(json.dumps({
                            "ok": False, "execution": "not executed", "saved": False,
                            "kind": "params_validation", "errors": errors, "candidate": raw,
                            "repair": "Return valid arguments for this tool.",
                        }, ensure_ascii=False), ok=False))
                        stopped = await _reject(ToolRejected("params_validation", call.name, iteration,
                            str(e)[:200], int((time.monotonic() - iteration_started) * 1000)))
                        if stopped is not None:
                            if batched:
                                for rem_idx, rem_call in execution_order[position + 1:]:
                                    await remember(rem_call, wire_calls[rem_idx]["id"], ToolObservation(
                                        "Not executed. Repeated failures stopped this batch.", ok=False))
                            return stopped
                        continue
                tool = dispatch_tool
                if reuse_observation and not tool.terminal:
                    previous = reuse_observation(dispatch_name, params)
                    if previous is not None:
                        await remember(call, call_id, previous)
                        continue
                # A proposal's accompanying prose is never a stage note or a final reply.
                if dispatch_name == "submit_proposal":
                    prose = ""
                # Routine status changes stay quiet. A standalone roadmap
                # change can carry its own opening or stage announcement.
                is_status_only = getattr(getattr(tool, "presentation", None), "kind", None) in ("focus", "steps")
                if not is_status_only:
                    prose_handled = True
                interim_prose_route = (
                    not tool.terminal
                    and dispatch_name != "submit_proposal"
                    and step_prose_allowed
                    and (not is_status_only or (dispatch_name == "update_steps" and not non_status_calls))
                    and bool(prose.strip())
                    and on_interim_prose is not None
                )
                if interim_prose_route:
                    note_text = prose.strip()
                    if speech and speech.seated:
                        last_emitted_note = note_text
                        activity_since_last_note = False
                    elif activity_since_last_note or note_text != last_emitted_note:
                        await _emit(on_interim_prose, note_text)
                        last_emitted_note = note_text
                        activity_since_last_note = False
                    interim_proses_sent += 1
                elif not tool.terminal and not is_status_only and step_prose_allowed:
                    speech_parts.append(prose)
                if not is_status_only and not tool.terminal:
                    activity_since_last_note = True
                if self.service_per_call and not parallel_params:
                    await _emit(on_tool_call, dispatch_name)
                if not parallel_params:
                    await _emit(on_tool_ready, dispatch_name, params)
                # The composed speech: a TERMINAL call gets the ledger + this
                # iteration's prose (it never entered the ledger — the guard
                # above); a read gets the LEDGER AS IS — its prose either just
                # entered it (non-routed) or left the ledger for the interim_prose
                # channel. Re-adding ``prose``
                # here would double the non-routed read's speech and leak
                # interim_prose words back into the ledger (regression caught by
                # test_read_observation_continues_the_loop_and_keeps_speech).
                composed_speech = _compose_speech(
                    speech_parts if not tool.terminal else [*speech_parts, invitation or prose]
                )
                if parallel_params and not read_results:
                    # Serialise transcript writes on the turn lock. Only the
                    # reads themselves run concurrently, on a single observed version.
                    for member, validated in zip(members.values(), parallel_params, strict=True):
                        await _emit(on_tool_ready, member.tool_name, validated)
                        await _emit(on_loop_event, replace(member, state="running", params=validated))
                        started.add(member.call_id)
                    pending = [asyncio.create_task(inspect_member(member, validated))
                               for member, validated in zip(members.values(), parallel_params, strict=True)]
                    try:
                        for completed in asyncio.as_completed(pending):
                            member, observed, duration = await completed
                            read_results[member.call_id] = observed
                            state = ("awaiting_authorization" if observed.awaiting_authorization else
                                     "provider_unknown" if observed.provider_outcome_unknown else
                                     "completed" if observed.ok else "failed")
                            presentation = by_name[member.tool_name].presentation
                            await _emit(on_loop_event, replace(member, state=state, duration_ms=duration,
                                        key=presentation.done_key if state == "completed" else member.key,
                                        user_error=observed.user_error))
                    finally:
                        for task in pending:
                            if not task.done():
                                task.cancel()
                        await asyncio.gather(*pending, return_exceptions=True)
                if not tool.terminal and not parallel_params:
                    # The read's work-START stamp (ADR-108 数组位置律): the
                    # projector re-anchors the span's honest duration at
                    # execute entry — after the interim_prose seat above, so the
                    # waiter row is appended (and persisted) BEFORE the
                    # activity row's birth: 服务员话 → 读活动 → 读后回复 is
                    # array order, never a clock race.
                    started.add(call_id)
                    await _emit(on_loop_event, ReadExecuting(tool_name=dispatch_name, params=params, call_id=call_id, group_id=group_id))
                if parallel_params:
                    outcome = read_results[call_id]
                else:
                    outcome = await _execute_call(execute, iteration=iteration, call_id=call_id,
                        name=dispatch_name, params=params, speech=composed_speech, group_id=group_id, on_loop_event=on_loop_event)
                if isinstance(outcome, ToolObservation):
                    if tool.terminal:
                        raise RuntimeError(
                            f"terminal tool {dispatch_name!r} returned a ToolObservation "
                            "— the declaration and the execute table skewed "
                            "(a terminal call ends the turn, never observes)"
                        )
                    if outcome.ok:
                        active_rejections[:] = [
                            r for r in active_rejections if r.tool_name != dispatch_name
                        ]
                        if dispatch_name == "update_steps":
                            roadmap_established = True
                    if outcome.ok and outcome.version_saved:
                        version_saved = batch_saved = True
                    accepted_reads.append(dispatch_name)
                    observation_results.append((dispatch_name, outcome.ok))
                    await remember(
                        call, call_id, outcome,
                        executed_arguments=params.model_dump(mode="json") if params is not None else {},
                    )
                    if group_id and call_id in members and not parallel_params and not outcome.ok and outcome.user_error:
                        await _emit(on_loop_event, replace(members[call_id],
                                    state="provider_unknown" if outcome.provider_outcome_unknown else "failed",
                                    user_error=outcome.user_error))
                    elif group_id and call_id in members and outcome.provider_outcome_unknown:
                        await _emit(on_loop_event, replace(members[call_id], state="provider_unknown"))
                    if group_id and call_id in members and outcome.awaiting_authorization:
                        await _emit(on_loop_event, replace(members[call_id], state="awaiting_authorization"))
                    if not parallel_params:
                        await _emit(on_loop_event, ReadAccepted(
                            tool_name=dispatch_name, ok=outcome.ok, receipt=outcome.receipt,
                            awaiting_authorization=outcome.awaiting_authorization,
                        ))
                    if group_id and call_id in members and not parallel_params and not outcome.awaiting_authorization:
                        # Presentations with their own receipt already closed the row.
                        # Native-only tools still settle the declared member.
                        await _emit(on_loop_event, replace(members[call_id], state="completed" if outcome.ok else "failed"))
                    if (
                        not self.service_per_call
                        and outcome.ok
                        and outcome.accepted_interim_prose
                        and on_interim_prose is not None
                    ):
                        await _emit(on_interim_prose, outcome.accepted_interim_prose)
                        interim_proses_sent += 1
                    if finish_batch and outcome.ok:
                        batch_observations.append((params, outcome))
                    if outcome.stop_after_observation:
                        if media_group and parallel_params:
                            paused_member = LoopResult(prose=composed_speech, tool_name=dispatch_name, params=params,
                                                       iterations=iteration + 1, calls=calls)
                            continue
                        if group_id:
                            for call_index, remaining in execution_order[position + 1:]:
                                calls.append(remaining.name)
                                await remember(remaining, wire_calls[call_index]["id"], ToolObservation(
                                    "Not executed. The turn paused for user input.", ok=False))
                        return _finish(LoopResult(
                            prose=composed_speech, tool_name=dispatch_name, params=params,
                            iterations=iteration + 1, calls=calls,
                        ))
                    if not outcome.ok and not parallel_params:
                        from app.chat.editor import EDITOR_NAMES

                        logger.info(
                            "tool_loop_rejection", agent=self.name, iteration=iteration,
                            kind="execute_guardrail", tool=dispatch_name, detail=outcome.text[:200],
                        )
                        stopped = await _reject(
                            ToolRejected(
                                kind="execute_guardrail", tool_name=dispatch_name, iteration=iteration,
                                detail=outcome.text[:200],
                                duration_ms=int((time.monotonic() - iteration_started) * 1000),
                                candidate_digest=(
                                    rejection_arguments_digest(dispatch_name, call.arguments, params)
                                    if dispatch_name in EDITOR_NAMES else None
                                ),
                            ),
                        )
                        if stopped is not None:
                            return stopped
                    continue
                if isinstance(outcome, TerminalRefusal):
                    await remember(call, call_id, ToolObservation(outcome.reason, ok=False),
                                   params.model_dump(mode="json") if params is not None else {})
                    # The deterministic turn-ending refusal: the REJECTION facts
                    # all ride the existing seat (ToolRejected — the speech
                    # retracts, the half-started activity cancels), then the
                    # loop ends instead of offering the echo's next iteration.
                    logger.info(
                        "tool_loop_rejection",
                        agent=self.name,
                        iteration=iteration,
                        kind="execute_terminal_refusal",
                        tool=dispatch_name,
                        detail=outcome.reason[:200],
                    )
                    await _emit(
                        on_loop_event,
                        ToolRejected(
                            kind="execute_guardrail",
                            tool_name=dispatch_name,
                            iteration=iteration,
                            detail=outcome.reason[:200],
                            duration_ms=int(
                                (time.monotonic() - iteration_started) * 1000
                            ),
                        ),
                    )
                    return _finish(
                        LoopResult(
                            prose="",
                            tool_name=None,
                            params=None,
                            iterations=iteration + 1,
                            calls=calls,
                            ended_by=dispatch_name,
                            refusal_facts=outcome.facts,
                        )
                    )
                if outcome is None:
                    if not tool.terminal:
                        raise RuntimeError(
                            f"read tool {dispatch_name!r} returned a terminal accept "
                            "— the declaration and the execute table skewed "
                            "(a read never ends the turn)"
                        )
                    await _emit(on_loop_event, TerminalAccepted(tool_name=dispatch_name))
                    return _finish(
                        LoopResult(
                            prose=composed_speech,
                            tool_name=dispatch_name,
                            params=params,
                            iterations=iteration + 1,
                            calls=calls,
                        )
                    )
                logger.info(
                    "tool_loop_rejection",
                    agent=self.name,
                    iteration=iteration,
                    kind="execute_guardrail",
                    tool=dispatch_name,
                    detail=outcome[:200],
                )
                if batched:
                    await remember(call, call_id, ToolObservation(outcome, ok=False))
                    await _emit(on_loop_event, ReadAccepted(tool_name=dispatch_name, ok=False))
                    stopped = await _reject(
                        ToolRejected(
                            kind="execute_guardrail",
                            tool_name=dispatch_name,
                            iteration=iteration,
                            detail=outcome[:200],
                            duration_ms=int((time.monotonic() - iteration_started) * 1000),
                        ),
                    )
                    if stopped is not None:
                        for rem_idx, rem_call in execution_order[position + 1:]:
                            await remember(rem_call, wire_calls[rem_idx]["id"], ToolObservation(
                                "Not executed. Repeated failures stopped this batch.", ok=False))
                        return stopped
                    continue
                await remember(call, call_id, ToolObservation(outcome, ok=False),
                    params.model_dump(mode="json") if params is not None else {})
                from app.chat.editor import EDITOR_NAMES

                rejection_digest = (
                    rejection_arguments_digest(dispatch_name, call.arguments, params)
                    if dispatch_name in EDITOR_NAMES
                    else None
                )
                stopped = await _reject(
                    ToolRejected(
                        kind="execute_guardrail",
                        tool_name=dispatch_name,
                        iteration=iteration,
                        detail=outcome[:200],
                        duration_ms=int((time.monotonic() - iteration_started) * 1000),
                        candidate_digest=rejection_digest,
                    ),
                )
                if stopped is not None:
                    return stopped
            if paused_member is not None:
                return _finish(paused_member)
            if finish_batch and len(batch_observations) == len(result.tool_calls):
                settlement = await finish_batch(batch_observations)
                if settlement is not None:
                    if settlement.stop_after_observation:
                        return _finish(LoopResult(prose="", tool_name=group.name, params=params,
                                                  iterations=iteration + 1, calls=calls))
                    if not settlement.ok:
                        append_tool_notice(settlement.text)
                        stopped = await _reject(
                            ToolRejected(kind="execute_guardrail", tool_name=group.name, iteration=iteration,
                                         detail=settlement.text[:200], duration_ms=0),
                        )
                        if stopped is not None:
                            return stopped
        iterations = self.max_iterations + int(closing_reply)
        await _emit(on_loop_event, LoopExhausted(iterations=iterations))
        return _finish(
            LoopResult(
                prose="",
                tool_name=None,
                params=None,
                iterations=iterations,
                calls=calls,
                exhausted=True,
            )
        )
