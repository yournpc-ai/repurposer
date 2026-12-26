"""Vendor-neutral LLM seam vocabulary (Model 层, ADR-077 判词④ 配套结构收口).

The error types every client speaks — de-branded from their MiniMax birth
names so a second provider's client raises the SAME types and every upstream
catch (intent agents, chat loop, pipeline nodes, route boundaries) keeps
working unchanged. The ``user_key`` tax is unchanged: raise sites key the
failure mode, wrapper layers propagate the key.

The wire-format law (层只换线格式，永不动调用契约): the three tiers swap ONLY
the wire format — the validated call contract is identical across them, so
falling to a lower tier is always safe and repair/error-feedback semantics
are isomorphic. Each client declares its ``ProviderCapabilities`` once; the
harness picks the highest tier both sides speak (``pick_wire_tier``) and
degradation is automatic.

- Tier 0 ``ACTION_JSON`` (the floor): action-JSON in the prompt — the
  research node's bounded loop already carries every call semantic this
  way, so every provider can always be spoken to.
- Tier 1 ``NATIVE_TOOLS``: the provider's native tool_calls channel — prose
  rides the content channel, calls ride tool_call argument accumulation
  (M3's only schema-following channel, spike 2026-09-11/12).
- Tier 2 ``PROVIDER_NATIVE``: provider-specific extras (strict schema /
  parallel calls / reasoning control), declared per provider.
"""

import contextvars
import re
from collections.abc import Awaitable, Callable
from contextlib import contextmanager
from dataclasses import dataclass, field
from enum import IntEnum
from typing import Annotated, Literal, Protocol, TypeVar
from uuid import UUID

from pydantic import AfterValidator, BaseModel

ReasoningEffort = Literal["low", "medium", "high", "xhigh", "max"]

_reasoning_effort_var: contextvars.ContextVar[ReasoningEffort | None] = contextvars.ContextVar(
    "llm_reasoning_effort",
    default=None,
)


CLOUD_CHAT_MODELS = frozenset({
    "MiniMax-M4",
    "DeepSeek-Flash",
    "MiniMax-M3.1-Flash",
    "deepseek-v4.1-flash",
    "claude-sonnet-5.5",
    "claude-opus-5.5",
    "gpt-5.2",
    "gemini-4-neon",
})
LOCAL_LLM_PROVIDERS = frozenset({"minimax", "deepseek", "gemini", "openai", "anthropic"})
CLI_LLM_PROVIDERS = frozenset({"agy", "claude-code"})
_LOCAL_MODEL_RE = re.compile(r"^local:(minimax|deepseek|gemini|openai|anthropic):([A-Za-z0-9][A-Za-z0-9._:/-]{0,127})$")
_CLI_MODEL_RE = re.compile(r"^cli:(agy|claude-code):([A-Za-z0-9._:@/-]{1,160})$")

MediaModelSelection = dict[str, str]
_media_models_var: contextvars.ContextVar[MediaModelSelection | None] = contextvars.ContextVar(
    "media_models", default=None
)


@dataclass(frozen=True)
class LocalLlmBinding:
    user_id: UUID
    kind: Literal["api_key", "cli"]
    provider: Literal["minimax", "deepseek", "gemini", "openai", "anthropic", "agy", "claude-code"]
    model: str

    @property
    def full_id(self) -> str:
        prefix = "cli" if self.kind == "cli" else "local"
        return f"{prefix}:{self.provider}:{self.model}"


def parse_local_chat_model(
    model: str | None,
) -> tuple[
    Literal["api_key", "cli"],
    Literal["minimax", "deepseek", "gemini", "openai", "anthropic", "agy", "claude-code"],
    str,
] | None:
    if not isinstance(model, str):
        return None
    m = _LOCAL_MODEL_RE.match(model)
    if m:
        return "api_key", m.group(1), m.group(2)  # type: ignore[return-value]
    c = _CLI_MODEL_RE.match(model)
    if c:
        return "cli", c.group(1), c.group(2)  # type: ignore[return-value]
    return None


def validate_chat_model(value: str) -> str:
    if value in CLOUD_CHAT_MODELS or _LOCAL_MODEL_RE.match(value) or _CLI_MODEL_RE.match(value):
        return value
    raise ValueError(f"Unsupported chat_model: {value!r}")


ChatModel = Annotated[str, AfterValidator(validate_chat_model)]
_chat_model_var: contextvars.ContextVar[str | None] = contextvars.ContextVar("chat_model", default=None)
_local_llm_var: contextvars.ContextVar[LocalLlmBinding | None] = contextvars.ContextVar("local_llm", default=None)


def current_chat_model() -> str | None:
    return _chat_model_var.get()


def current_local_llm() -> LocalLlmBinding | None:
    return _local_llm_var.get()


@contextmanager
def suspend_local_llm():
    """Temporarily clear local BYOK/CLI binding while invoking a cloud fallback client."""
    if _local_llm_var.get() is None:
        yield
        return
    token = _local_llm_var.set(None)
    try:
        yield
    finally:
        _local_llm_var.reset(token)


@contextmanager
def bind_chat_model(model: str | None, *, user_id: UUID | None = None):
    parsed = parse_local_chat_model(model)
    if parsed is not None and user_id is not None:
        kind, provider, inner_model = parsed
        model_token = _chat_model_var.set(inner_model)
        local_token = _local_llm_var.set(
            LocalLlmBinding(user_id=user_id, kind=kind, provider=provider, model=inner_model)
        )
        try:
            yield
        finally:
            _local_llm_var.reset(local_token)
            _chat_model_var.reset(model_token)
        return
    token = _chat_model_var.set(model or current_chat_model())
    try:
        yield
    finally:
        _chat_model_var.reset(token)


def current_media_models() -> MediaModelSelection | None:
    return _media_models_var.get()


@contextmanager
def bind_media_models(models: MediaModelSelection | None):
    if not models:
        yield
        return
    merged = {**(current_media_models() or {}), **{k: str(v) for k, v in models.items() if v}}
    token = _media_models_var.set(merged)
    try:
        yield
    finally:
        _media_models_var.reset(token)


def current_reasoning_effort() -> ReasoningEffort | None:
    return _reasoning_effort_var.get()


@contextmanager
def bind_reasoning_effort(effort: ReasoningEffort | None):
    if effort is None:
        yield
        return
    token = _reasoning_effort_var.set(effort)
    try:
        yield
    finally:
        _reasoning_effort_var.reset(token)


class LLMError(Exception):
    """LLM provider API error.

    ``user_key`` names the localized user-facing line (pipeline/errors.py's
    USER_ERROR_LINES) when Chat or a background task reports a failure."""

    def __init__(self, message: str, *, user_key: str | None = None) -> None:
        super().__init__(message)
        self.user_key = user_key


class LLMSchemaError(LLMError):
    """Structured-output validation failed at the Model boundary (the raw
    completion did not parse into the caller's contract — a response_model,
    or a tool call's arguments; the truncation signature — finish_reason
    says tool_calls but the arguments hit EOF — is the same class).

    Distinct from transport/HTTP failures so the harness can answer with its
    one bounded repair round (structured echo, ADR-039 P3) — the only retry
    with feedback. Tenacity at the client layer must NOT retry it (a blind
    re-roll); the repair round replaces it. Transport failures stay
    tenacity-retried — a transport concern, never repaired by the harness.
    """

    def __init__(
        self,
        message: str,
        *,
        user_key: str = "ai_unreadable",
        tool_name: str | None = None,
    ) -> None:
        super().__init__(message, user_key=user_key)
        self.tool_name = tool_name


@dataclass(frozen=True)
class ProviderCapabilities:
    """What a client's provider can speak, declared once on the client class
    (ADR-077 判词④). The harness reads these flags to pick a wire tier; it
    never probes or guesses capabilities itself.

    ``reasoning_dialect`` names the provider's reasoning-channel dialect the
    client normalizes INTERNALLY (ADR-066 位置律 — e.g. MiniMax with
    ``reasoning_split=True``: thinking arrives as separate
    ``reasoning_content`` / ``reasoning_details`` fields, consumed or dropped
    by its own client before any fragment reaches an upstream consumer).
    ``None`` = no reasoning channel.

    ``supports_constrained_decoding``: the provider ENFORCES a declared
    output schema at decode time (Tier-2 structured outputs). Merely
    ACCEPTING a json_schema field does not count — M3 ignores it outright
    (spike 2026-09-11/12), so M3 declares False and the harness keeps the
    Tier-1 tool-call channel as its only schema-following line.

    ``prompt_cache``: the provider-side cache dialect, e.g. MiniMax's
    ``"passive_prefix"`` — an automatic prefix cache matched in
    tools→system→history order (≥512 input tokens, load-dependent TTL,
    per-backend-pod scope: a cold pod's first call always misses, forensics
    2026-09-27). ``None`` = no known cache. Declarative only — the harness
    never changes behavior off it; it exists so policy layers (warmup,
    observability) can ask.

    ``understands_video_audio`` (ADR-102): the provider natively analyzes a
    video's AUDIO TRACK when the video rides the context (Gemini-class).
    False = the model is deaf to speech in videos (M3: frames only — spike
    2026-10-05, the model itself answered 「无法处理音频」), so speech-driven
    material must reach the context as ASR transcript text. Assembly reads
    this declaration deterministically — never a model decision, never an
    after-the-fact patch.
    """

    supports_native_tools: bool = False
    supports_json_schema: bool = False
    reasoning_dialect: str | None = None
    supports_constrained_decoding: bool = False
    prompt_cache: str | None = None
    supports_image_input: bool = False
    supports_video_input: bool = False
    supports_tool_result_images: bool = False
    understands_video_audio: bool = False


class WireTier(IntEnum):
    """The three wire-format layers (ADR-077 判词④), ordered — a higher tier
    is a richer channel for the SAME call contract, never a different
    call."""

    ACTION_JSON = 0  # the floor: action-JSON in the prompt
    NATIVE_TOOLS = 1  # native tool_calls channel
    PROVIDER_NATIVE = 2  # provider-specific extras, declared per provider


@dataclass(frozen=True)
class ToolCall:
    """One tool invocation from the provider's tool_calls channel — the
    Tier-1 wire's call unit. ``arguments`` is the PARSED JSON object: a
    fragment stream that fails to parse never reaches here — it raises
    ``LLMSchemaError`` at the seam (truncation signature: finish_reason says
    tool_calls but the arguments hit EOF) so the harness answers it with the
    one feedback repair round, same class as any schema rejection."""

    id: str | None
    name: str
    arguments: dict


@dataclass(frozen=True)
class ToolGeneration:
    """Provider-neutral result of a tool-formatted generation: ``content`` is
    the prose channel (dialect-clean — the client's reasoning dialect is
    already stripped at the seam), ``tool_calls`` the accumulated calls.
    Empty ``tool_calls`` with prose is a LEGAL shape (tool_choice="auto",
    the model chose to speak) — what that means is the caller's contract,
    never the wire's."""

    content: str
    tool_calls: list[ToolCall]
    assistant_message: dict | None = field(default=None, repr=False, compare=False)
    prompt_tokens: int | None = field(default=None, compare=False)


T = TypeVar("T", bound=BaseModel)
DeltaCallback = Callable[[str], Awaitable[None] | None]


class LLMClient(Protocol):
    """The four text/code generation methods every selectable client speaks."""

    provider: str
    capabilities: ProviderCapabilities

    @property
    def model(self) -> str: ...

    async def generate(
        self,
        messages: list[dict],
        response_model: type[T],
        temperature: float = 0.3,
        thinking: bool = False,
        timeout_s: float | None = None,
    ) -> T: ...

    async def generate_stream(
        self,
        messages: list[dict],
        response_model: type[T],
        temperature: float = 0.3,
        thinking: bool = False,
        on_delta: DeltaCallback | None = None,
        on_reasoning: DeltaCallback | None = None,
        timeout_s: float | None = None,
    ) -> T: ...

    async def generate_with_tools(
        self,
        messages: list[dict],
        tools: list[dict],
        temperature: float = 0.3,
        thinking: bool | None = None,
        tool_choice: str | dict = "auto",
    ) -> ToolGeneration: ...

    async def generate_stream_with_tools(
        self,
        messages: list[dict],
        tools: list[dict],
        temperature: float = 0.3,
        thinking: bool | None = None,
        tool_choice: str | dict = "auto",
        on_delta: DeltaCallback | None = None,
        on_reasoning: DeltaCallback | None = None,
        on_tool_call: DeltaCallback | None = None,
    ) -> ToolGeneration: ...


def pick_wire_tier(harness_max: WireTier, capabilities: ProviderCapabilities) -> WireTier:
    """The highest tier BOTH sides speak (harness 选双方共持最高层).

    The floor is always speakable (Tier 0 is prompt-side, every provider
    answers it), so selection never fails: a client without native tools
    lands the harness on Tier 0 — 降级自动, no special case at the call
    site. Tier 2 has no auto-pick signal yet: provider-specific extras are
    opted into per provider by the harness, never inferred from flags.
    """
    client_max = (
        WireTier.NATIVE_TOOLS if capabilities.supports_native_tools else WireTier.ACTION_JSON
    )
    return min(harness_max, client_max)
