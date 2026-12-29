"""Pydantic models for Repurposer API."""

from __future__ import annotations

import hashlib
import json
import math
import re
from datetime import datetime
from enum import StrEnum
from typing import Annotated, Any, Generic, Literal, TypeVar, get_args
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    ValidationInfo,
    computed_field,
    field_validator,
    model_validator,
)
from pydantic.json_schema import SkipJsonSchema
import structlog

from app.providers.llm.base import ChatModel
from app.editing.edits import ClipEntityWrite
from app.editing.schemas import CompositionContent, Scene, Track, Transition

logger = structlog.get_logger(__name__)


def canonical_json_hash(value: dict) -> str:
    """sha256 of the canonical JSON (sorted keys, tight separators).

    The chain-integrity hash for the Operation Model (ADR-032) — server-side
    single source; clients use the server-provided ``spec_hash`` as their
    ``base_hash`` rather than reimplementing this (float formatting differs
    across JS/Python).
    """
    blob = json.dumps(value, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(blob.encode()).hexdigest()


class MediaInputType(StrEnum):
    """Media types that can be fed directly to a multimodal LLM."""

    IMAGE = "image"
    VIDEO = "video"
    AUDIO = "audio"


class MediaInput(BaseModel):
    """A single media snippet passed to the analyzer alongside source text assets.

    Uses OpenAI-compatible content parts (image_url / video_url / audio_url).
    The URL may be a base64 data URL or an HTTP URL depending on model/provider
    capabilities and deployment constraints.
    """

    model_config = ConfigDict(extra="forbid")

    type: MediaInputType
    mime: str
    data_url: str
    caption: str | None = None


class AssetType(StrEnum):
    """Asset types."""

    VIDEO = "video"
    AUDIO = "audio"
    TRANSCRIPT = "transcript"
    SLIDES = "slides"
    IMAGE = "image"
    VOICE_SAMPLE = "voice_sample"
    PAST_MATERIAL = "past_material"
    # A user-named URL captured server-side (copy manifest + screenshot) —
    # born through ``assets.create_web_page_asset_from_url``, never through
    # the file-upload route (no bytes exist at birth).
    WEB_PAGE = "web_page"


class AssetStatus(StrEnum):
    """Asset processing statuses.

    Drives the async processing pipeline: an asset is created ``PENDING`` on
    upload, a worker flips it to ``PROCESSING`` while it runs, then to
    ``COMPLETED`` or ``FAILED``. Replaces the previous ``processed_at IS NULL``
    overload that could not distinguish "not yet processed" from "failed".
    """

    PENDING = "pending"
    PROCESSING = "processing"
    COMPLETED = "completed"
    FAILED = "failed"


class WebPageResearch(BaseModel):
    """The grounding manifest a WEB_PAGE capture produces (``meta.research``).

    Every on-screen string a downstream skill quotes must trace to one of
    these lists. Bounds are capture-side (``tools/research/capture.py``):
    items are 2–90 chars, deduped, capped per field.
    """

    model_config = ConfigDict(extra="forbid")

    url: str  # the final URL after redirects
    title: str = ""
    description: str = ""
    h1: list[str] = Field(default_factory=list)
    h2: list[str] = Field(default_factory=list)
    h3: list[str] = Field(default_factory=list)
    buttons: list[str] = Field(default_factory=list)
    links: list[str] = Field(default_factory=list)
    # Paragraph copy (<p>) — the hero claims / feature blurbs a film quotes.
    # Longer per-item bound than CTA copy (capture.py _PARAGRAPH_MAX_LEN);
    # absent on pre-paragraphs captures (read tolerance).
    paragraphs: list[str] = Field(default_factory=list)
    # Visible rendered-body lines that the structured HTML inventory missed.
    # Dynamic clients can therefore ground copy in the DOM the user actually saw.
    body: list[str] = Field(default_factory=list)
    body_truncated: bool = False


class CaptureBox(BaseModel):
    """A rectangle in either CSS-page or image-pixel coordinates."""

    model_config = ConfigDict(extra="forbid")

    x: float
    y: float
    width: float
    height: float


class PageElement(BaseModel):
    """One visible element in a section shot — the ui scene's camera-target
    inventory (ADR-121 B2: the model names element ids, never coordinates).
    Box is viewport-normalized within its shot; ``covered`` = visually
    occluded at capture time (the model should pick another target)."""

    model_config = ConfigDict(extra="forbid")

    id: str  # s<shot>e<j> — assigned capture-side
    # CaptureRequest lineage lives on the element as well as its containing
    # ShotRef: collection members need stable identities for paired geometry
    # and derived-resource provenance.
    target_id: str | None = None
    member_id: str | None = None
    member_digest: str | None = None
    kind: str  # heading / text / button / image / video / pinned
    text: str = ""
    selector: str | None = None  # bounded CSS identity used by a later CapturePlan
    x: float
    y: float
    w: float
    h: float
    covered: bool = False
    # Absolute CSS-page box of the visible element region. ``pixel_box`` is
    # the same region in the full-page image; the element crop starts at its
    # own (0, 0). Old captures carry neither enhancement.
    css_box: CaptureBox | None = None
    full_css_box: CaptureBox | None = None
    pixel_box: CaptureBox | None = None
    device_scale_factor: float = 1.0
    region_text: str | None = None
    region_text_truncated: bool | None = None
    region_visually_truncated: bool | None = None
    image_key: str | None = None
    image_width: int | None = None
    image_height: int | None = None


class ShotRef(BaseModel):
    """One captured view of the page (ADR-121 B1): ``shots[0]`` = the fold,
    the rest are section stops picked from heading anchors. ``key`` = the
    screenshot's relative object key; ``elements`` = the camera-target
    inventory at this stop."""

    model_config = ConfigDict(extra="forbid")

    key: str
    y: int = 0  # page-absolute scroll offset the shot was taken at
    heading: str = ""  # the anchor's text ("(top)"/"(step)" = code seats)
    elements: list[PageElement] = Field(default_factory=list)
    css_width: int | None = None
    css_height: int | None = None
    device_scale_factor: float = 1.0
    view_id: str | None = None
    state_id: str | None = None
    output_id: str | None = None
    artifact_role: Literal["view", "full", "cutout", "blank_plate", "hero"] | None = None
    paired_view_id: str | None = None
    target_id: str | None = None
    target_ids: list[str] | None = None
    target_element_id: str | None = None
    member_id: str | None = None
    transparent: bool | None = None
    route: str | None = None
    actions: list[dict] | None = None
    page_height: int | None = None
    region_text: str | None = None
    region_text_truncated: bool | None = None
    region_visually_truncated: bool | None = None


class PageImageRef(BaseModel):
    """The settled full-page image and its CSS-to-pixel mapping."""

    model_config = ConfigDict(extra="forbid")

    key: str
    width: int
    height: int
    css_width: int
    css_height: int
    device_scale_factor: float


class WebPageMeta(BaseModel):
    """``meta`` shape of a WEB_PAGE asset: the source URL, the research
    manifest, and the screenshot's storage key (absent when the screenshot
    half degraded honestly).

    ``extra="allow"``: the row's meta dict also carries the generic chain
    keys (``content_sha256`` / ``processing_stage`` / dims), which are not
    this type's contract. Pre-ADR-121 rows carry no ``shots`` — readers
    tolerate the empty list (fold-only capture)."""

    model_config = ConfigDict(extra="allow")

    capture_url: str
    research: WebPageResearch | None = None
    screenshot_key: str | None = None
    shots: list[ShotRef] = Field(default_factory=list)
    page: PageImageRef | None = None


class ProjectStatus(StrEnum):
    """Project statuses."""

    DRAFT = "draft"
    UPLOADING = "uploading"
    PROCESSING = "processing"
    REVIEW = "review"
    COMPLETED = "completed"


class ChatAttachment(BaseModel):
    """File attached to a chat message."""

    model_config = ConfigDict(extra="forbid")

    id: str
    name: str
    type: Literal["file", "image", "video", "audio"]
    url: str | None = None
    size: int | None = None
    status: Literal["uploading", "uploaded", "failed"] = "uploaded"




class ConversationResponse(BaseModel):
    """Project conversation metadata."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    project_id: UUID | None = None
    asset_id: UUID | None = None
    asset_type: Literal["clip", "derivative"] | None = None
    title: str | None = None
    created_at: datetime
    updated_at: datetime | None = None
    context: dict[str, Any] | None = None
    compact_summary: dict[str, Any] | None = None


class ProjectConversationSummary(BaseModel):
    """Summary item for a project's multi-conversation list."""

    id: UUID
    project_id: UUID
    title: str | None = None
    created_at: datetime
    updated_at: datetime | None = None
    message_count: int = 0
    has_active_job: bool = False
    has_pending_question: bool = False
    session_state: Literal["working", "awaiting_approval", "awaiting_input", "failed", "idle"] = "idle"
    compacted: bool = False
    compacted_at: str | None = None


class CreateConversationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    title: str | None = Field(default=None, max_length=120)


class RenameConversationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    title: str = Field(min_length=1, max_length=120)


class CompactConversationResponse(BaseModel):
    conversation_id: UUID
    summary: str
    key_decisions: list[str] = Field(default_factory=list)
    compacted_through_seq: int
    compacted_at: str
    message_count: int


class MessageFeedbackSummary(BaseModel):
    rating: Literal["good", "bad"]
    reason: str | None = None
    tags: list[str] = Field(default_factory=list)
    updated_at: datetime | None = None


class MessageFeedbackRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    rating: Literal["good", "bad"] | None = None
    reason: str | None = Field(default=None, max_length=1000)
    tags: list[str] = Field(default_factory=list, max_length=10)


class MessageFeedbackResponse(BaseModel):
    message_id: UUID
    feedback: MessageFeedbackSummary | None = None


class MessageRole(StrEnum):
    """Chat message roles."""

    USER = "user"
    ASSISTANT = "assistant"
    SYSTEM = "system"


class ChatMentionGeometry(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class ChatMentionPixelSize(ChatMentionGeometry):
    width: int = Field(gt=0)
    height: int = Field(gt=0)


class ChatMentionPixelRect(ChatMentionGeometry):
    x: int = Field(ge=0)
    y: int = Field(ge=0)
    width: int = Field(gt=0)
    height: int = Field(gt=0)


class ChatMentionFloatRect(ChatMentionGeometry):
    x: float = Field(ge=0)
    y: float = Field(ge=0)
    width: float = Field(gt=0)
    height: float = Field(gt=0)


class ChatMentionNormalizedRect(ChatMentionGeometry):
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    width: float = Field(gt=0, le=1)
    height: float = Field(gt=0, le=1)


class ChatMentionRegion(ChatMentionGeometry):
    """A user-drawn region on one exact frame of an output video."""

    coordinateSpace: Literal["source_pixels"]
    mediaTimeMs: int = Field(ge=0)
    sourceSize: ChatMentionPixelSize
    sourceRect: ChatMentionPixelRect
    normalizedRect: ChatMentionNormalizedRect
    viewportRect: ChatMentionFloatRect

    @model_validator(mode="after")
    def region_stays_inside_the_source(self):
        if (self.sourceRect.x + self.sourceRect.width > self.sourceSize.width
                or self.sourceRect.y + self.sourceRect.height > self.sourceSize.height):
            raise ValueError("Selected region exceeds the source video dimensions")
        if (self.normalizedRect.x + self.normalizedRect.width > 1 + 1e-6
                or self.normalizedRect.y + self.normalizedRect.height > 1 + 1e-6):
            raise ValueError("Normalized region exceeds the video frame")
        return self


class ChatMention(BaseModel):
    """A reference to a specific entity selected in the conversation."""

    model_config = ConfigDict(extra="forbid")

    type: Literal["asset", "output", "transcript_segment", "proposal_frame"]
    id: str
    label: str
    # 段落级指认 (2026-09-11 — 选区引用): an output mention may pin the exact
    # PASSAGE the user selected on the card face ("把这段改狠一点" — the agent
    # never guesses which sentence). Absent = the whole output is the referent
    # (the pre-quote behavior; old rows read tolerantly).
    quote: str | None = None
    # Spatial + temporal scope on one exact output frame. Old rows omit it.
    region: ChatMentionRegion | None = None

    @model_validator(mode="after")
    def region_belongs_to_an_output(self):
        if self.region is not None and self.type != "output":
            raise ValueError("A selected region can only ride an output mention")
        return self


class BuiltInSkillReference(BaseModel):
    """A deployed, versioned video Skill; never a hidden recipe id."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["builtin"]
    skill_id: str = Field(min_length=1, max_length=128)
    version: str = Field(min_length=1, max_length=32)


class ExternalSkillReference(BaseModel):
    """An immutable owner-scoped SkillVersion, pinned before design begins."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["external"]
    skill_version_id: UUID


SkillReference = Annotated[
    BuiltInSkillReference | ExternalSkillReference,
    Field(discriminator="kind"),
]


class SkillPromptPlaceholder(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, str_min_length=1, str_max_length=240)

    en: str
    zh: str


class SkillOption(BaseModel):
    """Picker metadata around the exact reference sent by composer/Home."""

    model_config = ConfigDict(extra="forbid")

    reference: SkillReference
    skill_id: str
    name: str
    description: str = ""
    prompt_placeholder: SkillPromptPlaceholder | None = None
    capabilities: list[str] = Field(default_factory=list)
    version_number: int | None = None


class OptionAudioRef(BaseModel):
    """Reference to an owned/platform Music or Voice item for inline audio audition inside ask_user."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["music", "voice"]
    id: UUID
    language: str | None = Field(
        default=None,
        max_length=16,
        description="可选（仅 kind='voice'）：影片目标配音语种代码（如 'zh' / 'en'），服务端据此自动匹配该声线对应语种的 WYSIWYG 试听样本。",
    )


class OptionAudioPreview(BaseModel):
    """Server-hydrated audio audition payload emitted to the frontend QuestionDock."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["music", "voice"]
    id: str
    url: str
    title: str | None = None
    duration_seconds: int | None = None
    start_seconds: float | None = None
    peaks: list[float] | None = None


class OptionLookRef(BaseModel):
    """Model-authored reference to a curated visual look ID returned by search_visual_looks."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    id: str = Field(
        min_length=1,
        max_length=64,
        description="search_visual_looks 返回的 look_id。",
    )


class OptionLookPreview(BaseModel):
    """Server-hydrated visual look preview payload emitted to the frontend QuestionDock."""

    model_config = ConfigDict(extra="forbid")

    id: str
    title: str
    title_zh: str | None = None
    preview_url: str
    preview_aspect: Literal["16:9", "3:2", "4:3"] = "3:2"
    medium: str | None = None
    polarity: str | None = None
    palette_hexes: list[str] | None = None


class Option(BaseModel):
    """结构化问题中的一个选项。"""

    model_config = ConfigDict(extra="forbid")

    @model_validator(mode="before")
    @classmethod
    def _drop_null_description(cls, data: Any) -> Any:
        # 打字机律牙①: the model writes null when an option carries no reason
        # line — pop the key so the "" default applies instead of rejecting
        # the call (a rejection burns a loop iteration that never streams).
        # Also coerce numeric option ids (e.g. 30 / 45 / 60 for target_seconds)
        # to strings so MiniMax never hits no_progress on ask_user.
        if isinstance(data, dict):
            changed = False
            out = data
            if out.get("description") is None and "description" in out:
                out = dict(out)
                out.pop("description", None)
                changed = True
            if out.get("audio_ref") is None and "audio_ref" in out:
                out = dict(out) if not changed else out
                out.pop("audio_ref", None)
                changed = True
            if out.get("look_ref") is None and "look_ref" in out:
                out = dict(out) if not changed else out
                out.pop("look_ref", None)
                changed = True
            raw_id = out.get("id")
            if isinstance(raw_id, (int, float)) and not isinstance(raw_id, bool):
                out = dict(out) if not changed else out
                out["id"] = str(int(raw_id) if isinstance(raw_id, float) and raw_id.is_integer() else raw_id)
            return out
        return data

    value: str | None = None
    id: str = Field(
        description="本题内的选项 ID。固定选项按当前工具规范使用数字，服务端管理的实体目标保留稳定 ID。"
    )
    label: str
    description: str = Field(
        default="",
        description="用一行说明选择该项的理由，给出用户可以判断的结论，不展示推理过程。",
    )
    audio_ref: OptionAudioRef | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description=(
            "可选：仅允许在独立 input_kind='music'（配合 audio_ref.kind='music'）或 input_kind='voice'（配合 audio_ref.kind='voice'）问题/选项中使用，"
            "严禁混入普通 'choice' 视觉/叙事题。同一 'music'/'voice' 题内允许同时保留无 audio_ref 的动作选项（如「定制原创配乐」「无配乐」「设计新音色」）。"
        ),
    )
    audio: SkipJsonSchema[OptionAudioPreview | None] = Field(
        default=None,
        exclude_if=lambda v: v is None,
    )
    look_ref: OptionLookRef | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description=(
            "可选：仅允许在独立 input_kind='look' 的视觉世界题中使用，传入 search_visual_looks 返回的 look_id。"
            "严禁混入普通 'choice'/'upload'/'music'/'voice' 题。同一 'look' 题内必须平等保留无 look_ref 的「由导演为你原创全新视觉世界」动作项。"
        ),
    )
    look: SkipJsonSchema[OptionLookPreview | None] = Field(
        default=None,
        exclude_if=lambda v: v is None,
    )


def resolve_recommended_id(
    recommended_id: str | None, options: list[Option]
) -> str | None:
    """The 推荐标记's ONE validation (一问拍一体化 2026-09-27), shared by the
    ask executions on both paths: at most one, and it must name an option
    that actually shipped — a stale or imagined id drops silently (cosmetic,
    never worth a rejection round; the asset_role code-built options
    invalidate any LLM-written id the same way)."""
    if recommended_id in {o.id for o in options}:
        return recommended_id
    return None


BriefQuestionSlot = Literal[
    "topic", "audience", "tone", "production_direction", "purpose", "target_seconds", "narrative_mode",
    "narration_language", "subtitle_languages", "aspect", "voice_requirements",
    "must_include", "avoid", "success_criteria",
]


BRIEF_QUESTION_SLOTS = frozenset(get_args(BriefQuestionSlot))
TopicKey = Annotated[str, Field(min_length=1, max_length=128, pattern=r"^\S+$")]


def _index_topics(items):
    if not isinstance(items, list):
        return items
    return [
        {**item, "slot": item.get("slot") or f"item_{index}"} if isinstance(item, dict) else item
        for index, item in enumerate(items, 1)
    ]


class BriefQuestionOption(Option):
    label: str = Field(min_length=1)
    value: str | int | list[str]


def _infer_missing_brief_option_value(slot: Any, option: dict[str, Any]) -> str | int | list[str]:
    """顺形律 tolerance: models sometimes omit `value` on grouped BriefQuestionOption
    entries (passing only `id`, `label`, `description`). Infer a safe typed value from
    `id`/`label` for the declared slot so the whole ask_user batch is not rejected."""
    raw_id = str(option.get("id") or "").strip()
    label = str(option.get("label") or "").strip()
    combined = f"{raw_id} {label}".lower()
    if slot == "target_seconds":
        # Parse from label first so ordinal option IDs ("1", "2", "3") never shadow "45 秒".
        label_lower = label.lower()
        match = (
            re.search(r"(\d{1,3})\s*(?:秒|seconds?|sec\b|s\b)", label_lower)
            or re.search(r"\b(\d{1,3})\b", label_lower)
            or re.search(r"(\d{1,3})\s*(?:秒|seconds?|sec\b|s\b)", raw_id.lower())
        )
        if match:
            return int(match.group(1))
        if raw_id.isdigit() and int(raw_id) >= 5:
            return int(raw_id)
    if slot == "subtitle_languages":
        langs: list[str] = []
        if any(tok in combined for tok in ("双语", "bilingual", "zh_en", "zh-en", "zh+en", "中英")):
            langs = ["zh", "en"]
        else:
            if any(tok in combined for tok in ("中文", "汉语", "zh")):
                langs.append("zh")
            if any(tok in combined for tok in ("英文", "英语", "english", "en")):
                langs.append("en")
        if langs:
            return langs
        return [raw_id or label]
    if slot in {"must_include", "avoid", "success_criteria"}:
        return [label or raw_id]
    return label or raw_id


class UploadQuestionSpec(BaseModel):
    """Structured file upload specification for an ask_user upload question."""

    model_config = ConfigDict(extra="forbid")

    accept: Literal["image", "video", "audio", "media"] = Field(
        default="image",
        description="Allowed file category: 'image' (photos/logos/screenshots), 'video', 'audio', or 'media' (images + videos).",
    )
    min_files: int = Field(default=0, ge=0, le=20, description="Soft minimum file count hint (0 allows skipping or fallback option).")
    max_files: int = Field(default=12, ge=1, le=20, description="Maximum files accepted in this dropzone.")
    recommended_count: int | None = Field(default=None, ge=1, le=20, description="Recommended file count for best creative quality.")
    hint: str = Field(default="", max_length=240, description="Concise user-facing hint shown inside the dropzone explaining what to drop and why it helps.")


class BriefQuestionItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    slot: TopicKey
    question: str = Field(min_length=1)
    input_kind: Literal["choice", "upload", "music", "voice", "look"] = Field(
        default="choice",
        description=(
            "Question widget variant: 'choice' (default narrative/direction option cards + freeform; MUST NOT contain audio_ref or look_ref), "
            "'upload' (inline multi-file Dropzone + optional fallback options), "
            "'look' (dedicated visual-world picker: pick 2-3 contrasting curated looks from search_visual_looks with look_ref={id} alongside an equal non-look option for a director-crafted original visual world — total 3-4 options), "
            "'music' (dedicated music audition list: pick 2-3 contrasting audio_ref.kind='music' tracks alongside non-audio action options such as bespoke custom score / no music — total 3-5 options, never crowding out bespoke score or no music), "
            "or 'voice' (single unified narration & voice audition list: pick 2-3 contrasting voice samples with audio_ref.kind='voice' alongside an explicit no-narration option — total 3-4 options; the UI automatically appends a native 'use my own voice' recorder option row)."
        ),
    )
    upload: UploadQuestionSpec | None = Field(
        default=None,
        description="Upload widget config when input_kind='upload' (accept category, max_files, recommended_count, hint).",
    )
    options: list[BriefQuestionOption] = Field(default_factory=list)
    recommended_id: str | None = None
    allow_freeform: bool = True
    required: bool = True
    default_path: str = ""

    @model_validator(mode="before")
    @classmethod
    def _normalize_authored_options(cls, data: Any) -> Any:
        if not isinstance(data, dict):
            return data
        out = dict(data)
        if out.get("default_path") is None:
            out["default_path"] = ""
        if out.get("input_kind") is None:
            out["input_kind"] = "upload" if out.get("upload") is not None else "choice"
        elif out.get("input_kind") == "upload" and out.get("upload") is None:
            out["upload"] = {}
        rec = out.get("recommended_id")
        if isinstance(rec, (int, float)) and not isinstance(rec, bool):
            out["recommended_id"] = str(int(rec) if isinstance(rec, float) and rec.is_integer() else rec)
        options = out.get("options")
        if not isinstance(options, list):
            return out
        slot = out.get("slot")
        normalized = []
        for index, option in enumerate(options, start=1):
            if isinstance(option, str) and option.strip():
                label_text = option.strip()
                entry = {"id": str(index), "label": label_text}
                entry["value"] = _infer_missing_brief_option_value(slot, entry)
                normalized.append(entry)
            elif isinstance(option, dict):
                entry = {"id": str(index), **option}
                raw_id = entry.get("id")
                if isinstance(raw_id, (int, float)) and not isinstance(raw_id, bool):
                    entry["id"] = str(int(raw_id) if isinstance(raw_id, float) and raw_id.is_integer() else raw_id)
                if entry.get("value") is None:
                    entry["value"] = _infer_missing_brief_option_value(slot, entry)
                normalized.append(entry)
            else:
                normalized.append(option)
        out["options"] = normalized
        return out


class BriefAnswerItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    slot: TopicKey
    kind: Literal["option", "freeform", "upload"]
    option_id: str | None = None
    text: str | None = None
    asset_ids: list[UUID] = Field(default_factory=list, max_length=20)

    @model_validator(mode="after")
    def _value_matches_kind(self) -> "BriefAnswerItem":
        if self.kind == "option" and not self.option_id:
            raise ValueError("an option answer needs option_id")
        if self.kind == "freeform" and not (self.text or "").strip():
            raise ValueError("a freeform answer needs non-empty text")
        if self.kind == "upload" and not self.asset_ids:
            raise ValueError("an upload answer needs at least one asset_id")
        return self


class AnswerPayload(BaseModel):
    """A user decision on one persistent question."""
    model_config = ConfigDict(extra="forbid")

    kind: Literal["option", "freeform", "upload", "bail", "group"]
    option_id: str | None = None
    text: str | None = None
    asset_ids: list[UUID] = Field(default_factory=list)
    group_digest: str | None = None
    _index_answers = field_validator("answers", mode="before")(_index_topics)

    answers: list[BriefAnswerItem] = Field(default_factory=list)
    answered_at: datetime


ReasoningEffortLevel = Literal["low", "medium", "high", "xhigh", "max"]


class OptionAnswerRequest(BaseModel):
    """Pick one of the question's options (choice questions)."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["option"]
    option_id: str
    reasoning_effort: ReasoningEffortLevel | None = None
    chat_model: ChatModel | None = None
    media_models: dict[str, str] | None = None


class FreeformAnswerRequest(BaseModel):
    """Free-text answer (choice questions with ``allow_freeform``)."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["freeform"]
    text: str
    reasoning_effort: ReasoningEffortLevel | None = None
    chat_model: ChatModel | None = None
    media_models: dict[str, str] | None = None


class UploadAnswerRequest(BaseModel):
    """Inline file upload answer (upload widget questions)."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["upload"]
    asset_ids: list[UUID] = Field(min_length=1, max_length=20)
    text: str | None = Field(default=None, max_length=4000)
    reasoning_effort: ReasoningEffortLevel | None = None
    chat_model: ChatModel | None = None
    media_models: dict[str, str] | None = None


class GroupAnswerRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["group"]
    group_digest: str = Field(min_length=64, max_length=64)
    _index_answers = field_validator("answers", mode="before")(_index_topics)

    answers: list[BriefAnswerItem] = Field(min_length=1, max_length=13)
    reasoning_effort: ReasoningEffortLevel | None = None
    chat_model: ChatModel | None = None
    media_models: dict[str, str] | None = None


class BailAnswerRequest(BaseModel):
    """Bail — a graceful exit (back to draft / stop the parked run), never an error.

    A clarification group may include its already-selected answers; remaining
    fields remain open. Legacy bails omit both.
    """

    model_config = ConfigDict(extra="forbid")

    kind: Literal["bail"]
    group_digest: str | None = Field(default=None, min_length=64, max_length=64)
    _index_answers = field_validator("answers", mode="before")(_index_topics)

    answers: list[BriefAnswerItem] = Field(default_factory=list, max_length=13)
    reasoning_effort: ReasoningEffortLevel | None = None
    chat_model: ChatModel | None = None
    media_models: dict[str, str] | None = None


# Request body for ``POST /chat/messages/{id}/answer`` — discriminated on
# ``kind`` so kind-specific fields can't ride along where they're ignored.
AnswerRequest = Annotated[
    OptionAnswerRequest
    | FreeformAnswerRequest
    | UploadAnswerRequest
    | GroupAnswerRequest
    | BailAnswerRequest,
    Field(discriminator="kind"),
]




class ConversationContextUsage(BaseModel):
    conversation_id: UUID
    input_tokens: int
    capacity: int
    estimated: bool
    observed_at: float




class QuestionProposal(BaseModel):
    """Question and answer options proposed through the native ask_user tool."""

    model_config = ConfigDict(extra="forbid")

    @model_validator(mode="before")
    @classmethod
    def _normalize_optional_fields(cls, data: Any) -> Any:
        """Normalize optional fields omitted by the question generator."""
        if isinstance(data, dict):
            data = dict(data)
            for nullable in ("prose", "default_path"):
                if data.get(nullable) is None:
                    data[nullable] = ""
            if data.get("options") is None:
                data["options"] = []
        return data

    type: Literal["ask"] = "ask"
    # 框架散文 (2026-09-08, ask 三分解剖 ①): the agent's speech around the
    # question — 认领 the request + why this clarification decides quality.
    # The default path is NEVER woven in (ADR-103: what happens without an
    # answer rides the parameter alone — machine-readable, never spoken).
    # Streams as the turn's echo; the question field stays the bare
    # question (the dock title). Empty only on code-composed questions
    # (caption mode, interrupts) — an LLM ask with empty prose is
    # guardrail-REJECTED into the repair iteration (the bare-call family
    # has no silent dock).
    prose: str = ""
    question: str
    input_kind: Literal["choice", "upload", "music", "voice", "look"] = "choice"
    upload: UploadQuestionSpec | None = None
    # Options (提问策略 ② mirror): 3 concrete one-word values sourced from the
    # user's persona / project context, TRANSLATED into the interface language
    # (drop to 2 only for a genuinely binary choice); empty only when no
    # sensible options exist (a freeform ask). Freeform input always stays
    # available alongside.
    options: list[Option] = Field(default_factory=list)
    allow_freeform: bool = True
    # 推荐标记 (2026-09-27 一问拍一体化): at most ONE option id the agent
    # recommends — the card marks it, and the prose's lean names the same
    # pick (one judgment, one voice). None = no recommendation.
    recommended_id: str | None = None
    # ADR-052 B2 (ask 一等动作, the shared question shape): ``slot`` names the
    # brief slot this question fills (the pre-run router sets it; the
    # chat loop's shape C leaves it null — post-run questions never backfill
    # a brief). ADR-078 判词④ adds ``asset_role``: the 角色消歧 ask — which
    # uploaded video is the source and which the reference case. Its options
    # are CODE-BUILT (id = asset id, _build_role_question) so the answer
    # settles the ProjectBrief pins deterministically; the LLM only frames
    # the speech. ``default_path`` is 提问策略 ③'s schema tooth: the skip
    # path, consumed by the dock's × and the interjection reminder tail —
    # machine-readable only, the prose never carries it.
    slot: TopicKey | None = None
    default_path: str = ""


def tolerate_null_keys(data: Any, *keys: str) -> Any:
    """Null-means-skip tolerance (打字机律牙①'s tool form): the model writes
    null when it means to skip a field — dropping the key lets the default
    apply instead of rejecting the call (a rejection burns a loop
    iteration)."""
    if isinstance(data, dict):
        data = dict(data)
        for key in keys:
            if data.get(key) is None:
                data.pop(key, None)
    return data


def is_null_token(value: Any) -> bool:
    """Recognize the literal null token when normalizing an optional value."""
    return isinstance(value, str) and value.strip().lower() == "null"


def wrap_single_object_list(data: Any, key: str) -> Any:
    """顺形律 dialect absorption (probe E 实测 2026-09-24): the provider
    emits a one-item list as the BARE OBJECT and never recovers across
    repair rounds — the schema wraps it (the bare-int plan_ref / kind-less
    edit_output precedents). One law one home: every list-of-models tool
    field absorbs here."""
    if isinstance(data, dict) and isinstance(data.get(key), dict):
        return {**data, key: [data[key]]}
    return data


def _drop_bad_brief(data: Any) -> Any:
    """校验分层律 (ADR-064) at the tool boundary: the brief is
    ADVISORY bookkeeping — if it still fails shape after its own
    normalization, drop the field and let the call live (never spend a loop
    iteration on bookkeeping). Logged, never silent."""
    if isinstance(data, dict) and data.get("brief") is not None:
        try:
            Brief.model_validate(data["brief"])
        except Exception:
            logger.warning(
                "brief_dropped",
                brief=json.dumps(data["brief"], default=str)[:500],
            )
            data = dict(data)
            data["brief"] = None
    return data


class PlanAskArgs(BaseModel):
    """方案阶段的 ask_user 参数，沿用 QuestionProposal 的澄清结构，面向用户的正文通过消息发送。slot 指明所填的 Brief 字段，仅方案阶段使用，运行后的问题不回填 Brief。本轮的 Brief 更新和素材提升与该调用一并且只提交一次。"""

    inline: bool = Field(
        default=False,
        description=(
            "中途小确认用 true，回答后原轮继续。"
            "完整交还用户决定、回答后另开新轮用 false（默认）。slot 只标记主题。"
        ),
    )

    model_config = ConfigDict(extra="forbid")

    @model_validator(mode="before")
    @classmethod
    def _read_tolerance(cls, data: Any) -> Any:
        cleaned = _drop_bad_brief(
            tolerate_null_keys(data, "options", "items", "default_path", "slot", "material_text", "material_urls", "recommended_id", "pending_disposition", "input_kind", "upload", "framing")
        )
        if isinstance(cleaned, dict):
            rec = cleaned.get("recommended_id")
            if isinstance(rec, (int, float)) and not isinstance(rec, bool):
                cleaned = {**cleaned, "recommended_id": str(int(rec) if isinstance(rec, float) and rec.is_integer() else rec)}
            if cleaned.get("upload") is not None and cleaned.get("input_kind") is None:
                cleaned = {**cleaned, "input_kind": "upload"}
            elif cleaned.get("input_kind") == "upload" and cleaned.get("upload") is None:
                cleaned = {**cleaned, "upload": {}}
            items = cleaned.get("items")
            if not str(cleaned.get("question") or "").strip() and isinstance(items, list) and items:
                first_q = next(
                    (
                        str(it.get("question") or "").strip()
                        for it in items
                        if isinstance(it, dict) and str(it.get("question") or "").strip()
                    ),
                    "",
                )
                if first_q:
                    cleaned = {**cleaned, "question": first_q}
        return cleaned

    question: str = Field(
        default="",
        description="仅用界面语言写问题或问题组标题，不附引言或默认路径说明（传 items 多题时可省略，自动取首题标题）。",
    )
    framing: str | None = Field(
        default=None,
        max_length=1200,
        description="可选：展示在问题卡上方的 1–2 句简短发现与推荐开场白（使用用户语言）。若工具调用同轮正文留空，将展示此字段。",
    )
    input_kind: Literal["choice", "upload", "music", "voice", "look"] = Field(
        default="choice",
        description="单题组件形态：choice（叙事/方向选项，不混 audio_ref/look_ref）、upload（文件上传）、look（视觉世界带图选卡，含 2–3 张 look_ref 策展样卡 + 平等的「导演原创全新视觉世界」动作项）、music（配乐试听，仅 audio_ref.kind='music' 或纯动作选项）、voice（音色试听，仅 kind='voice' 或纯动作选项）。",
    )
    upload: UploadQuestionSpec | None = Field(
        default=None,
        description="input_kind='upload' 时的上传配置。",
    )
    options: list[Option] = Field(
        default_factory=list,
        description="界面语言的具体选项（每项附一行理由）；look_ref 仅用于独立 look 题（并列「由导演为你原创全新视觉世界」项），audio_ref 仅用于独立 music/voice 题（并列「定制原创配乐」「无配乐」「设计新音色」等动作项）。可留空供自由输入。",
    )
    _index_items = field_validator("items", mode="before")(_index_topics)

    items: list[BriefQuestionItem] = Field(
        default_factory=list,
        max_length=13,
        description="一次对齐 1–3 个高价值创意决定时合入 items（每项独立主题键），不堆参数问卷。",
    )
    allow_freeform: bool = True
    recommended_id: str | None = Field(
        default=None,
        description="唯一推荐的选项 ID，最多一个，须与正文倾向一致。没有推荐时填 null。",
    )
    default_path: str = Field(
        default="",
        description="用一个短句说明用户跳过时将如何继续。跳过必须是安全的。",
    )
    slot: TopicKey | None = Field(
        default=None,
        description="本题的创作主题键；已知 Brief 字段会同步回填。asset_role 不属于 Brief：至少附有两个视频且无法从消息区分用户原素材与参考样片时，才询问素材角色。"
                    "选项由服务端根据视频生成，不自行写选项 ID。系统根据回答绑定原素材与样片。",
    )
    brief: SkipJsonSchema[Brief | None] = Field(
        default=None,
        description="本轮 Brief 更新。只填你有依据的字段，并标明各自来源。仅当用户原话明确陈述了该值时可用 user-stated。省略的字段保留已存值。",
    )
    material_text: SkipJsonSchema[str | None] = Field(
        default=None,
        description="用户本轮明确声明为自有素材的逐字原文（如“这是我的逐字稿……”）。其他情况为 null，单纯请求不属于素材。",
    )
    material_urls: SkipJsonSchema[list[str] | None] = Field(
        default=None,
        description="用户此轮明确作为制作素材提供的网页 URL。逐字复制各 URL，系统会采集为项目素材。仅供讨论的链接不计入。其他情况填 null。",
    )
    pending_disposition: Literal["answer", "skip", "none"] = Field(
        default="none",
        description="有待回答问题时，'answer' 表示用户回答、讨论选项或将选择交给你，用用户原话结清问题；'skip' 表示明确拒答；'none' 表示明显无关的插话，问题继续待答。",
    )

    @model_validator(mode="after")
    def _require_question_or_items(self) -> PlanAskArgs:
        if not self.question.strip():
            raise ValueError("question is required when items is empty")
        return self


class VideoVersionRef(BaseModel):
    """明确的修订基准（§2.2），包括作品、版本及设计时读到的内容标识。从该版本自身的展示记录或 get_video_version 结果中原样复制。"""

    model_config = ConfigDict(extra="forbid")

    composition_id: UUID
    composition_version_id: UUID
    content_digest: str = Field(min_length=64, max_length=64)


class VideoSegmentScrubTarget(BaseModel):
    """一个明确的 Scene/Clip 时间窗，不可指定整条时间线。"""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["segment"] = "segment"
    scene_id: str | None = Field(default=None, min_length=1, max_length=64)
    clip_id: str | None = Field(default=None, min_length=1, max_length=64)
    start_seconds: float = Field(ge=0, allow_inf_nan=False)
    end_seconds: float = Field(gt=0, allow_inf_nan=False)

    @model_validator(mode="after")
    def _segment_shape(self) -> "VideoSegmentScrubTarget":
        if (self.scene_id is None) == (self.clip_id is None):
            raise ValueError("a segment names exactly one scene_id or clip_id")
        if self.end_seconds <= self.start_seconds:
            raise ValueError("scrub end_seconds must be after start_seconds")
        return self


class PreviewWindow(BaseModel):
    """A bounded playback window in composition time."""

    model_config = ConfigDict(extra="forbid")
    start_seconds: float = Field(ge=0, allow_inf_nan=False)
    end_seconds: float = Field(gt=0, allow_inf_nan=False)

    @model_validator(mode="after")
    def _bounded(self):
        if self.end_seconds <= self.start_seconds:
            raise ValueError("Preview end_seconds must follow start_seconds.")
        return self


class VideoRangeScrubTarget(PreviewWindow):
    kind: Literal["range"] = "range"


class VideoObjectScrubTarget(BaseModel):
    """单独查看一个已编排对象，与场景的其他轨道隔离。"""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["object"] = "object"
    object_id: str = Field(min_length=1, max_length=64)


VideoScrubTarget = Annotated[
    VideoSegmentScrubTarget | VideoObjectScrubTarget,
    Field(discriminator="kind"),
]


class VideoPresetChoice(BaseModel):
    """A previously shown Preset member; media and Preset identity are server-resolved."""

    model_config = ConfigDict(extra="forbid")

    candidate_set_id: UUID
    member_index: int = Field(ge=0)




class AnalyzeBrandArgs(BaseModel):
    """准备有来源佐证的 BrandProfile。证据和 PNG 由服务端读取。"""

    model_config = ConfigDict(extra="forbid")

    @model_validator(mode="before")
    @classmethod
    def _read_tolerance(cls, data: Any) -> Any:
        if not isinstance(data, dict):
            return data
        cleaned = dict(tolerate_null_keys(data, "brief"))
        brief_field_names = set(Brief.model_fields.keys())
        raw_brief = cleaned.get("brief")
        merged_brief: dict[str, Any] = dict(raw_brief) if isinstance(raw_brief, dict) else {}
        for key in list(cleaned.keys()):
            if key == "brief":
                continue
            val = cleaned.pop(key)
            if key in brief_field_names and key not in merged_brief and val is not None:
                merged_brief[key] = val
        if merged_brief:
            normalized_brief: dict[str, Any] = {}
            for k, v in merged_brief.items():
                if k not in brief_field_names or v is None:
                    continue
                if k in ("constraints", "material_state", "asked"):
                    normalized_brief[k] = v
                elif isinstance(v, dict) and ("value" in v or "source" in v):
                    normalized_brief[k] = v
                else:
                    # Wrap bare scalar/list brief values (e.g. target_seconds=45) cleanly
                    # as BriefSlot dicts so the model never burns retries on wrapper nesting.
                    normalized_brief[k] = {"value": v, "source": BriefSlotSource.USER_STATED.value}
            cleaned["brief"] = normalized_brief or None
        return _drop_bad_brief(cleaned)

    @field_validator("brief")
    @classmethod
    def _keep_stated_promo_choices(cls, brief: Brief | None) -> Brief | None:
        if brief is None:
            return None
        # The user's decision and the brand agent's creative recommendation
        # have separate homes. Never use a recommendation to satisfy the form.
        unstated = {
            name: BriefSlot() for name in (
                "purpose", "narrative_mode", "production_direction", "target_seconds",
                "narration_language", "subtitle_languages", "aspect",
            )
            if (slot := getattr(brief, name)).value and slot.source != BriefSlotSource.USER_STATED
        }
        return brief.model_copy(update=unstated) if unstated else brief

    brief: Brief | None = Field(
        default=None,
        description=(
            "记录用户明确提出的制作约束。网站和受众是品牌证据。用户点名发布场合后才设 purpose；同时说明叙事方式时才设 production_direction。"
        ),
    )


class PrepareVideoMaterialTarget(BaseModel):
    """需要获取确切事实或媒体的一个已列出来源。"""

    model_config = ConfigDict(extra="forbid")

    snapshot_id: UUID
    view_id: str | None = Field(default=None, min_length=1, max_length=64)
    element_id: str | None = Field(default=None, min_length=1, max_length=64)


class MaterialRead(BaseModel):
    model_config = ConfigDict(extra="forbid")

    asset_id: UUID | None = None
    snapshot_id: UUID | None = None
    layer: Literal["original", "extracted_text", "edited", "words", "page"] = "original"
    offset: int = Field(default=0, ge=0, description="从 0 开始的字符、词或页索引。续读用 next_offset。")
    text_sha256: str | None = Field(default=None, pattern="^[0-9a-f]{64}$",
                                    description="续读可传回原文摘要，内容改变时拒绝拼接。")

    @model_validator(mode="after")
    def _source(self) -> "MaterialRead":
        if self.layer == "extracted_text":
            self.layer = "original"
        if bool(self.asset_id) == bool(self.snapshot_id):
            raise ValueError("choose one asset_id or snapshot_id")
        if self.layer in {"edited", "page"} and not self.asset_id:
            raise ValueError("edited text and document pages require asset_id")
        if self.layer == "words" and not self.snapshot_id:
            raise ValueError("word timing requires a fixed snapshot_id")
        if self.text_sha256 and self.layer not in {"original", "edited"}:
            raise ValueError("text_sha256 applies only to text reads")
        return self


class WebCaptureViewport(BaseModel):
    model_config = ConfigDict(extra="forbid")

    width: int = Field(default=1440, ge=360, le=1920)
    height: int = Field(default=810, ge=480, le=1920)


class PrepareVideoMaterialsArgs(BaseModel):
    """在分步编排 Composition 前，固定明确选定的素材。"""

    model_config = ConfigDict(extra="forbid")

    material_reads: list[MaterialRead] | None = Field(
        default=None, max_length=4,
        description="单独使用。按 asset_id 读已处理原文、修订稿或 PDF 页图，按 snapshot_id 读冻结原文或词轴。不重复采样。",
    )
    asset_offset: int | None = Field(default=None, ge=0, le=2147483647,
                                     description="单独使用。项目素材清单起始索引，从 0 开始，每页 24 份。")
    material_urls: list[str] | None = Field(
        default=None,
        max_length=4,
        description="要抓取并冻结为可剪辑素材的网页 URL 列表：用户提供的入口页（返回视图、原生媒体、CSS 品牌色与同域 site_routes 路由表），或你从 site_routes 中精选的同域核心子页（如核心功能页、Brand assets 页、定价页；服务端按配置限制下钻层级与单站子页预算，已冻结同 URL 无需重抓）。",
    )
    viewport: WebCaptureViewport | None = Field(
        default=None,
        description="可选网页采集视口尺寸（默认 1440×810）。需要匹配竖屏（如 640×1138）、方屏（如 1080×1080）、4:3 或任意画幅时与 material_urls 同传，一次按章节自动抓齐整页分屏与元素。",
    )
    material_asset_ids: list[UUID] | None = Field(
        default=None,
        max_length=24,
        description="用户明确选中的项目素材或永久资产库素材的 asset_id。",
    )
    material_output_ids: list[UUID] | None = Field(
        default=None,
        max_length=12,
        description="明确用作新素材、归当前用户所有的已交付视频 Output。",
    )

    material_music_ids: list[UUID] | None = Field(
        default=None,
        max_length=12,
        description="search_music 返回的曲库音乐 ID，不填 Asset ID。导入公开或用户自有曲库的已有音频，以供剪辑；返回确切的 SourceSnapshot 标识，不合成或渲染。",
    )
    material_targets: list[PrepareVideoMaterialTarget] | None = Field(
        default=None,
        max_length=8,
        description="附上并返回选定的现有快照、视图或元素的确切事实。普通图片或视频快照省略 view_id 和 element_id。",
    )
    video_observation: Literal["representative_frames", "continuous"] = Field(
        default="representative_frames",
        description="默认返回短片全片的采样联系表或长片有限代表帧。仅当用户明确要求连续检查符合条件的短源视频播放或运动时，才用 continuous。已交付的 Output 用 review_video。",
    )

    @model_validator(mode="before")
    @classmethod
    def _read_tolerance(cls, data: Any) -> Any:
        return tolerate_null_keys(data, "material_urls", "viewport", "material_asset_ids", "material_output_ids",
                                  "material_music_ids", "material_targets", "material_reads", "asset_offset", "video_observation")

    @model_validator(mode="after")
    def _some_material(self) -> "PrepareVideoMaterialsArgs":
        prepare = self.material_urls or self.material_asset_ids or self.material_output_ids or self.material_music_ids or self.material_targets
        if self.material_reads or self.asset_offset is not None:
            if prepare or (self.material_reads and self.asset_offset is not None) or self.video_observation == "continuous":
                raise ValueError("use material_reads or asset_offset separately from media preparation")
            return self
        if not prepare:
            raise ValueError("select at least one URL, asset, Output, music-library piece or existing source target; existing project resources are already in context")
        if len(self.material_asset_ids or []) + len(self.material_output_ids or []) + len(self.material_music_ids or []) > 24:
            raise ValueError("one preparation call accepts at most 24 assets, Outputs and music-library pieces")
        return self


class ComparisonFramePair(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    left_seconds: float = Field(ge=0)
    right_seconds: float | None = Field(default=None, ge=0, description="省略时使用左侧同一时点。")


class CompareVideoFramesArgs(BaseModel):
    """从两个已交付成片按秒配对取帧，或并排比较同一成片的两个时点。"""

    model_config = ConfigDict(extra="forbid")

    left_output_id: UUID
    right_output_id: UUID | None = Field(default=None, description="省略时使用左侧成片。")
    pairs: list[ComparisonFramePair] = Field(min_length=1, max_length=8)
    labels: Literal["before_after", "option_ab"] = "before_after"

    @model_validator(mode="after")
    def _distinct_times_for_same_output(self) -> CompareVideoFramesArgs:
        if self.right_output_id in (None, self.left_output_id) and any(
            pair.right_seconds is None or pair.right_seconds == pair.left_seconds for pair in self.pairs
        ):
            raise ValueError("comparing one Output requires two different times for each pair")
        return self


class ReviewVideoArgs(BaseModel):
    """独立冷眼执行导演审片：不传 output_id 时审阅当前草稿版本（导出前终审），传入 output_id 时审阅指定已交付历史成片。"""

    model_config = ConfigDict(extra="forbid")

    output_id: UUID | None = Field(
        default=None,
        description="可选。省略时对当前保存的草稿版本执行独立导演审片；提供确切已交付视频 Output ID 时审阅该历史成片。",
    )
    at_seconds: list[float] | None = Field(
        default=None,
        max_length=6,
        description="可选：需要重点复核的具体成片时点（1–6 个时间点）。",
    )
    motion_scene_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=100,
        description="仅用于历史 Output：此 Output 已执行 render_spec 中的确切 Scene ID，用于有序运动帧审阅。与 at_seconds 互斥。",
    )
    refresh: bool = Field(
        default=False,
        description="true 表示重新解码并审阅；false 在已有报告时复用此确切 Output 的报告。新 Output 须独立审阅。"
    )
    pending_disposition: SkipJsonSchema[Literal["answer", "skip", "none"]] = Field(
        default="none",
        description="有待回答问题时，'answer' 表示回应原问题，'skip' 表示明确拒答，'none' 表示明显无关的插话。",
    )

    @model_validator(mode="before")
    @classmethod
    def _read_tolerance(cls, data: Any) -> Any:
        return tolerate_null_keys(
            data, "at_seconds", "motion_scene_id", "refresh", "pending_disposition"
        )

    @model_validator(mode="after")
    def _one_sampling_mode(self) -> ReviewVideoArgs:
        if self.at_seconds is not None and self.motion_scene_id is not None:
            raise ValueError("at_seconds and motion_scene_id are mutually exclusive")
        return self


class ReviseVideoArgs(BaseModel):
    """对一个确切的保存版本提交完整实体。每项写入都是实体的完整最终值，服务端原子应用整批改动，验证整个 Composition 后保存。"""

    model_config = ConfigDict(extra="forbid")

    @model_validator(mode="before")
    @classmethod
    def _read_tolerance(cls, data: Any) -> Any:
        data = tolerate_null_keys(
            data, "base_ref", "pending_disposition", "scrub",
            "scenes", "tracks", "clips", "transitions",
            "remove_scene_ids", "remove_track_ids", "remove_clip_ids",
            "remove_transition_ids",
        )
        if isinstance(data, dict):
            for key in ("scenes", "tracks", "clips", "transitions"):
                if data.get(key) == "" or data.get(key) == {}:
                    data = {**data, key: []}
        for key in ("scenes", "tracks", "clips", "transitions"):
            data = wrap_single_object_list(data, key)
        return data

    base_ref: VideoVersionRef = Field(
        description="已保存版本的确切当前引用，从版本读取结果中原样复制。",
    )
    scrub: VideoScrubTarget | None = Field(
        default=None,
        description="保存后可检查一个受影响的 Scene/Clip 时间窗或一个独立对象。仅有静态修改时省略，不指定整片。",
    )

    scenes: list[Scene] = Field(default_factory=list, max_length=64)
    tracks: list[Track] = Field(default_factory=list, max_length=64)
    clips: list[ClipEntityWrite] = Field(default_factory=list, max_length=256)
    transitions: list[Transition] = Field(default_factory=list, max_length=64)
    remove_scene_ids: list[str] = Field(default_factory=list, max_length=64)
    remove_track_ids: list[str] = Field(default_factory=list, max_length=64)
    remove_clip_ids: list[str] = Field(default_factory=list, max_length=256)
    remove_transition_ids: list[str] = Field(default_factory=list, max_length=64)
    pending_disposition: SkipJsonSchema[Literal["answer", "skip", "none"]] = Field(
        default="none",
        description="有待回答问题时，'answer' 表示回应原问题，'skip' 表示明确拒答，'none' 表示明显无关的插话。",
    )

    @model_validator(mode="after")
    def _shape(self) -> "ReviseVideoArgs":
        if not self.entity_writes().has_changes():
            raise ValueError("supply at least one complete entity write or stable-id removal")
        return self

    def entity_writes(self):
        from app.editing.edits import EntityWrites

        return EntityWrites.model_validate({
            key: getattr(self, key) for key in EntityWrites.model_fields
        })


class LoadSkillArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    skill_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=120,
        description=(
            "Single skill ID from available_skills (built-in slug such as 'beat-vlog' or an owned external skill UUID/slug)."
        ),
    )
    skill_ids: list[str] | None = Field(
        default=None,
        min_length=1,
        max_length=6,
        description=(
            "Optional batch of up to 6 skill IDs from available_skills to load in one call. "
            "Duplicates are removed while preserving order."
        ),
    )

    @model_validator(mode="after")
    def _validate_skill_ids(self) -> "LoadSkillArgs":
        merged: list[str] = []
        seen: set[str] = set()
        raw_items: list[str] = []
        if self.skill_id is not None:
            raw_items.append(self.skill_id)
        if self.skill_ids is not None:
            raw_items.extend(self.skill_ids)
        for item in raw_items:
            cleaned = item.strip()
            if not cleaned or len(cleaned) > 120:
                raise ValueError("Each skill ID must be a non-empty string of at most 120 characters.")
            if cleaned not in seen:
                seen.add(cleaned)
                merged.append(cleaned)
        if not merged:
            raise ValueError("Provide skill_id or skill_ids.")
        if len(merged) > 6:
            raise ValueError("At most 6 unique skill IDs can be loaded in one call.")
        self.skill_id = merged[0] if len(merged) == 1 and self.skill_ids is None else self.skill_id
        self.skill_ids = merged if self.skill_ids is not None else None
        return self

    def resolved_skill_ids(self) -> list[str]:
        """Return deduplicated requested skill IDs preserving order."""
        merged: list[str] = []
        seen: set[str] = set()
        if self.skill_id is not None:
            cleaned = self.skill_id.strip()
            if cleaned and cleaned not in seen:
                seen.add(cleaned)
                merged.append(cleaned)
        if self.skill_ids is not None:
            for item in self.skill_ids:
                cleaned = item.strip()
                if cleaned and cleaned not in seen:
                    seen.add(cleaned)
                    merged.append(cleaned)
        return merged


class LoadAudioProfilesArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")

    snapshot_ids: list[UUID] = Field(
        default_factory=list,
        max_length=8,
        description=(
            "Batch of up to 8 audio/video SourceSnapshot IDs (from fixed_media) to load measured audio_profile "
            "(sections, onsets, valleys, silences, bpm, lufs) on demand."
        ),
    )
    asset_ids: list[UUID] = Field(
        default_factory=list,
        max_length=8,
        description="Optional batch of up to 8 audio/video Asset IDs (from project_evidence.assets) to load measured audio_profile.",
    )
    music_ids: list[UUID] = Field(
        default_factory=list,
        max_length=8,
        description="Optional batch of up to 8 library music IDs (from search_music) to load measured audio_profile.",
    )
    start_seconds: float | None = Field(
        default=None,
        ge=0.0,
        allow_inf_nan=False,
        description="Optional window start in source seconds (defaults to 0.0).",
    )
    end_seconds: float | None = Field(
        default=None,
        ge=0.0,
        allow_inf_nan=False,
        description="Optional window end in source seconds (defaults to first 45s or full duration).",
    )
    min_strength: float = Field(
        default=0.0,
        ge=0.0,
        le=1.0,
        allow_inf_nan=False,
        description="Optional minimum onset strength filter [0..1].",
    )

    @model_validator(mode="after")
    def _validate_targets(self) -> "LoadAudioProfilesArgs":
        self.snapshot_ids = list(dict.fromkeys(self.snapshot_ids))
        self.asset_ids = list(dict.fromkeys(self.asset_ids))
        self.music_ids = list(dict.fromkeys(self.music_ids))
        total = len(self.snapshot_ids) + len(self.asset_ids) + len(self.music_ids)
        if total == 0:
            raise ValueError("Provide at least one ID in snapshot_ids, asset_ids, or music_ids.")
        if total > 8:
            raise ValueError("At most 8 unique audio items can be loaded in one call.")
        if (
            self.start_seconds is not None
            and self.end_seconds is not None
            and self.end_seconds <= self.start_seconds
        ):
            raise ValueError("end_seconds must be greater than start_seconds.")
        return self


class ShowVideoPresetsArgs(BaseModel):
    """展示 2–4 个已注册的原生 Preset，各候选的事实由服务端提供。"""

    model_config = ConfigDict(extra="forbid")

    preset_ids: list[str] = Field(min_length=2, max_length=4, description=(
        "Registered presets or kinetic_beat:{impact_cut,typewriter_swap,slot_flip,inline_badge_split,marquee_wall} "
        "and ui_montage:{rapid_cut,fan_slide,cascade_3d}."
    ))
    pending_disposition: Literal["answer", "skip", "none"] = "none"

    @model_validator(mode="before")
    @classmethod
    def _read_tolerance(cls, data: Any) -> Any:
        return tolerate_null_keys(data, "pending_disposition")


class SelectVideoPresetArgs(BaseModel):
    """将一个已展示的 Preset 标记为选中，不改版本或启动 Run。"""

    model_config = ConfigDict(extra="forbid")

    candidate_set_id: UUID
    member_index: int = Field(ge=0)
    pending_disposition: Literal["answer", "skip", "none"] = "none"

    @model_validator(mode="before")
    @classmethod
    def _read_tolerance(cls, data: Any) -> Any:
        return tolerate_null_keys(data, "pending_disposition")


class ProbeReferenceVideoArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")

    snapshot_id: UUID = Field(description="A fixed video source available to this project.")
    start_seconds: float = Field(default=0, ge=0, allow_inf_nan=False, description="Source seconds. Narrow the window for denser samples and ASR.")
    end_seconds: float | None = Field(default=None, gt=0, allow_inf_nan=False, description="Exclusive source time. Omit for the rest of the video.")
    sample_fps: float | None = Field(default=None, ge=1.0, le=24.0, allow_inf_nan=False, description="Optional higher sampling FPS (up to 24) when zooming into a short rapid-cut burst window.")


class SearchStockMediaArgs(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    query: str = Field(min_length=1, max_length=200)
    media_type: Literal["any", "video", "image"] = "any"
    orientation: Literal["any", "landscape", "portrait", "square"] = Field(
        default="any",
        description="Match target aspect ratio: 'landscape' for 16:9, 'portrait' for 9:16, 'square' for 1:1.",
    )


class ImportStockMediaArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")

    candidate_set_id: UUID
    member_index: int | None = Field(
        default=None, ge=0, strict=True, description="Zero-based index in the saved set (single import)."
    )
    member_indices: list[int] | None = Field(
        default=None,
        min_length=1,
        max_length=12,
        description="Batch-import multiple zero-based indices from the same saved set concurrently in one call.",
    )

    @model_validator(mode="after")
    def _validate_member_selection(self) -> "ImportStockMediaArgs":
        if self.member_index is None and not self.member_indices:
            raise ValueError("Provide member_index or member_indices.")
        if self.member_index is not None and self.member_indices is not None:
            raise ValueError("Specify either member_index or member_indices, not both.")
        if self.member_indices is not None:
            for idx in self.member_indices:
                if type(idx) is not int or idx < 0:
                    raise ValueError("Each entry in member_indices must be a non-negative integer.")
        return self


class ShowMusicCandidatesArgs(BaseModel):
    """展示本地曲库的可播放候选，不创建 Asset 或版本。"""

    model_config = ConfigDict(extra="forbid")

    query: str | None = Field(default=None, max_length=200)
    mood: str | None = Field(default=None, max_length=64)
    tags: list[str] | None = Field(default=None, max_length=12)
    pending_disposition: Literal["answer", "skip", "none"] = "none"

    @model_validator(mode="before")
    @classmethod
    def _read_tolerance(cls, data: Any) -> Any:
        return tolerate_null_keys(data, "query", "mood", "tags", "pending_disposition")


class SelectMusicArgs(BaseModel):
    """用服务端标识选择之前已保存的一个 Music 候选。"""

    model_config = ConfigDict(extra="forbid")

    candidate_set_id: UUID
    member_index: int = Field(ge=0)
    pending_disposition: Literal["answer", "skip", "none"] = "none"

    @model_validator(mode="before")
    @classmethod
    def _read_tolerance(cls, data: Any) -> Any:
        return tolerate_null_keys(data, "pending_disposition")


class ShowVoiceCandidatesArgs(BaseModel):
    """展示永久音色库的可试听候选，不创建 Asset 或版本。"""

    model_config = ConfigDict(extra="forbid")

    language: str | None = Field(default=None, max_length=16)
    tone: str | None = Field(default=None, max_length=64)
    query: str | None = Field(default=None, max_length=200)
    pending_disposition: Literal["answer", "skip", "none"] = "none"

    @model_validator(mode="before")
    @classmethod
    def _read_tolerance(cls, data: Any) -> Any:
        return tolerate_null_keys(data, "language", "tone", "query", "pending_disposition")


class SelectVoiceArgs(BaseModel):
    """用服务端标识选择之前已保存的一个永久音色候选。"""

    model_config = ConfigDict(extra="forbid")

    candidate_set_id: UUID
    member_index: int = Field(ge=0)
    pending_disposition: Literal["answer", "skip", "none"] = "none"

    @model_validator(mode="before")
    @classmethod
    def _read_tolerance(cls, data: Any) -> Any:
        return tolerate_null_keys(data, "pending_disposition")


class AlignRecordingArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str = Field(min_length=1, max_length=9000)
    audio_asset_id: UUID


class GetVideoVersionParams(BaseModel):
    """get_video_version 的参数，用来读取明确指定的版本（§2.2）。"""

    model_config = ConfigDict(extra="forbid")

    @model_validator(mode="before")
    @classmethod
    def _read_tolerance(cls, data: Any) -> Any:
        return tolerate_null_keys(
            data, "version_id", "composition_id", "output_id", "present", "scrub",
            "purpose", "scene_id", "clip_id",
        )

    version_id: UUID | None = Field(
        default=None, description="读取分镜卡或先前读取结果指向的确切版本。"
    )
    composition_id: UUID | None = Field(
        default=None, description="读取此作品的当前版本。"
    )
    output_id: UUID | None = Field(
        default=None, description="将用户拥有的 @output 解析为它实际交付的确切版本，支持跨 Chat。"
    )
    purpose: Literal["read", "edit"] = Field(
        default="read", description="edit 只读取当前最新版本的 base_ref 及相关 Scene/Clip 的值。"
    )
    scene_id: str | None = Field(default=None, description="purpose=edit 时，将现值限定到此 Scene。")
    clip_id: str | None = Field(default=None, description="purpose=edit 时，将现值限定到此 Clip。")
    present: bool = Field(default=False, description="再次展示该保存版本的标准分镜卡，供审阅或恢复。")
    scrub: VideoScrubTarget | None = Field(
        default=None,
        description="present=true 时可选一个限定的 Scene/Clip 时间窗或一个独立对象，不得请求整片。",
    )

    @model_validator(mode="after")
    def _one_address(self) -> "GetVideoVersionParams":
        if sum(v is not None for v in (self.version_id, self.composition_id, self.output_id)) != 1:
            raise ValueError("name exactly one of version_id / composition_id / output_id")
        if self.scrub is not None and not self.present:
            raise ValueError("scrub requires present=true")
        if self.purpose == "edit" and (
            self.composition_id is None or self.present or self.scrub is not None
        ):
            raise ValueError("purpose=edit reads only a work's current head without presentation")
        if self.purpose != "edit" and (self.scene_id is not None or self.clip_id is not None):
            raise ValueError("scene_id/clip_id narrowing requires purpose=edit")
        return self


def _clamp_arousal_int(value: Any) -> Any:
    if isinstance(value, bool) or value is None:
        return value
    if isinstance(value, (int, float)):
        if not math.isfinite(float(value)):
            return 5
        return max(1, min(10, int(round(float(value)))))
    if isinstance(value, str):
        stripped = value.strip()
        try:
            num = float(stripped)
            if math.isfinite(num):
                return max(1, min(10, int(round(num))))
        except ValueError:
            pass
    return value


def _clamp_valence_float(value: Any) -> Any:
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        fval = float(value)
        if not math.isfinite(fval):
            return 0.0
        return round(max(-1.0, min(1.0, fval)), 4)
    if isinstance(value, str):
        stripped = value.strip()
        if not stripped:
            return None
        try:
            fval = float(stripped)
            if math.isfinite(fval):
                return round(max(-1.0, min(1.0, fval)), 4)
        except ValueError:
            pass
    return value


class DirectorBeatOutline(BaseModel):
    """Structured Story × Emotion beat outline inside DirectorDocument.arc_beats."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    title: str = Field(min_length=1, max_length=96)
    time_window: str = Field(max_length=32)
    story_role: Literal["hook", "setup", "tension", "turn", "breath", "climax", "payoff", "outro"]
    causal_shift: str | None = Field(
        default=None,
        max_length=180,
        exclude_if=lambda v: v is None,
        description="Optional one-line causal state transition (StoryEngine: what state/belief shifts because of what concrete trigger or visual proof—'but / therefore', never 'and then').",
    )
    arousal: int = Field(ge=1, le=10)
    valence: float = Field(ge=-1.0, le=1.0, allow_inf_nan=False)
    sound_role: Literal["pure_voice", "vocal_pocket", "build", "climax", "vacuum", "ambient"] | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
    )
    breath_s: float | None = Field(
        default=None,
        ge=0.0,
        le=5.0,
        allow_inf_nan=False,
        exclude_if=lambda v: v is None,
    )

    @field_validator("arousal", mode="before")
    @classmethod
    def _coerce_arousal(cls, value: Any) -> Any:
        return _clamp_arousal_int(value)

    @field_validator("valence", mode="before")
    @classmethod
    def _coerce_valence(cls, value: Any) -> Any:
        val = _clamp_valence_float(value)
        return 0.0 if val is None else val


class DirectorDocument(BaseModel):
    """可在工作台展开的编导稿或风格帧构想。"""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    title: str = Field(
        ...,
        min_length=1,
        max_length=160,
        description="编导稿标题，例如「品牌宣传片 · 编导脚本与分镜方案」或 'Launch Film · Director Script'。",
    )
    subtitle: str | None = Field(
        default=None,
        max_length=200,
        description="可选的一行创作概览，例如「约 30 秒横屏 · 英文原声」。",
    )
    content: str = Field(
        ...,
        min_length=20,
        max_length=32000,
        description=(
            "独立风格帧的短说明或完整 Markdown 编导蓝图。用观众易懂的导演自然语言（零工具/代码术语）以「故事推进 × 情绪弧线」为总轴按时间写清："
            "每一拍的认知推进与情绪张力，以及统一视觉世界观下最贴合的视觉态与具体意象演出（可反复精用一两种最拿手的视觉载体，不强凑不需要的花样）、"
            "画面内真实发生的动态演进与情绪同频的物理动效性格（蓄势/错峰余振/弧线弹性，或沉稳缓停静止；拒绝连续死静图幻灯片）、"
            "幕间声画交接与过渡（硬切、声音抢拍/拖尾半拍、弹性进出、拉帘或亮度溶图，跨人脸避免半透明重影叠化）、"
            "以及原句与声音呼吸（纯人声留白、拟音或配乐进退）。意译与导演说明不入片。"
        ),
    )
    arc_beats: list[DirectorBeatOutline] | None = Field(
        default=None,
        max_length=16,
        exclude_if=lambda v: v is None,
        description="可选：结构化 Story × Emotion 节拍蓝图（供 0ms 情绪弧线预检与 LiveBench Planned 基准曲线使用）。",
    )


def director_script_view(block: dict) -> dict:
    """Expose current document fields without modifying signed historical blocks."""
    keys = (
        "kind", "id", *DirectorDocument.model_fields,
        "awaiting_approval", "review_scope", "frames", "unresolved",
    )
    return {key: block[key] for key in keys if key in block}


class CreativeDecision(BaseModel):
    """A reading of this opening only. Identity and authority are server-owned."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    kind: Literal["approve", "skip_review", "final_script", "operation", "partial", "revise", "clarify"]
    quote: str = Field(
        default="",
        description="Exact user words supporting this decision (optional; defaults to this opening).",
    )
    document_id: str | None = None
    limit: Literal["script", "preview", "delivery"] | None = Field(default=None, description="Only when the user explicitly changes the requested stage.")
    operation: str | None = Field(default=None, description="One explicitly requested tool, not a film commission.")
    picture: str | None = Field(default=None, description="Verbatim shot design from a user-supplied executable final.")
    sound: str | None = Field(default=None, description="Verbatim sound design or explicit silence from that final.")
    keep: list[str] = Field(default_factory=list, max_length=12, description="Exact user words to preserve.")
    change: list[str] = Field(default_factory=list, max_length=12, description="Exact requested changes or prohibitions.")


class ProposalFrame(BaseModel):
    """Trusted receipt from a proposal-only image producer, never model-authored."""

    model_config = ConfigDict(extra="forbid")
    snapshot_id: UUID
    digest: str = Field(pattern=r"^[0-9a-f]{64}$")
    at_seconds: float = Field(ge=0, allow_inf_nan=False)
    intent: str = Field(min_length=1, max_length=500)
    # Preserve the exact JSON of approvals saved before dimensions were included.
    width: int | None = Field(default=None, gt=0, exclude_if=lambda value: value is None)
    height: int | None = Field(default=None, gt=0, exclude_if=lambda value: value is None)
    kind: Literal["mockup", "illustration"]
    sources: list[UUID] = Field(default_factory=list)
    input_digest: str = Field(pattern=r"^[0-9a-f]{64}$")


class SubmitProposalArgs(BaseModel):
    """提交工作台文稿与可核验的素材回执。"""

    model_config = ConfigDict(extra="forbid")

    @model_validator(mode="before")
    @classmethod
    def _read_tolerance(cls, data: Any) -> Any:
        return tolerate_null_keys(
            data, "review_scope", "frame_ids", "evidence_ids", "unresolved",
            "feedback", "awaiting_approval", "pending_disposition",
        )

    document: DirectorDocument = Field(
        description="独立风格帧只附简短镜头构想。完整编导稿在审阅栏展开，不重复贴进对话正文。",
    )
    review_scope: Literal["script", "style"] = "script"
    frame_ids: list[UUID] = Field(
        default_factory=list,
        max_length=8,
        description="Current render_style_frames receipts, in chronological display order (typically 5 key moments across the film, or fewer for targeted revisions).",
    )
    evidence_ids: list[UUID] = Field(default_factory=list, max_length=64, description="Fixed source snapshot IDs supporting the proposal.")
    unresolved: list[str] = Field(
        default_factory=list, max_length=12,
        description=(
            "Only facts that prevent approval. Each is a short question shown to the user. "
            "When nonempty, ask for the missing decision in your invitation. A simple yes cannot start production. "
            "Omit optional alternatives if accepting your stated recommendation settles them."
        ),
    )
    feedback: CreativeDecision | None = Field(default=None, description="Partial acceptance or changes in this reply, with exact quotes.")
    awaiting_approval: bool = Field(default=True, description="呈交独立风格帧或整稿等待用户确认时填 true。只要脚本时填 false。")
    pending_disposition: Literal["answer", "skip", "none"] = Field(
        default="none",
        description="有待回答问题时，'answer' 表示用户回答、讨论选项或将选择交给你，用用户原话结清问题；'skip' 表示明确拒答；'none' 表示明显无关的插话，问题继续待答。",
    )


class ResolvePendingQuestionArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")

    disposition: Literal["answer", "skip"] = Field(
        description="仅当有待答问题或授权卡且本轮无需其他工具时使用。answer 结清用户已回答的问题，skip 跳过明确拒绝的事项。无关插话不调用，付费授权只能通过卡片确认。",
    )


class ChatAskArgs(BaseModel):
    """对话阶段的 ask_user 参数。与方案阶段使用同一澄清结构，省略 Brief 字段，运行后的提问不回填 Brief。"""

    model_config = ConfigDict(extra="forbid")

    @model_validator(mode="before")
    @classmethod
    def _read_tolerance(cls, data: Any) -> Any:
        return tolerate_null_keys(data, "options", "items", "default_path", "recommended_id", "pending_disposition")

    question: str = Field(
        description="仅用界面语言写问题或问题组标题，不加引言或默认路径说明。"
    )
    options: list[Option] = Field(
        default_factory=list,
        description="根据上下文给出可行的具体选择，使用界面语言。每项在 description 中附一行理由。仅自由作答时才留空。",
    )
    _index_items = field_validator("items", mode="before")(_index_topics)

    items: list[BriefQuestionItem] = Field(
        default_factory=list,
        max_length=13,
        description="可选，提供一组澄清问题，只含缺失的 Brief 字段。",
    )
    allow_freeform: bool = True
    recommended_id: str | None = Field(
        default=None,
        description="唯一推荐的选项 ID，最多一个，与正文倾向一致。没有推荐时填 null。",
    )
    default_path: str = Field(
        default="",
        description="用一个短句说明用户跳过时将如何继续。跳过必须是安全的。",
    )
    pending_disposition: Literal["answer", "skip", "none"] = Field(
        default="none",
        description="有待回答问题时，'answer' 表示用户回答、讨论选项或将选择交给你，用用户原话结清问题；'skip' 表示明确拒答；'none' 表示明显无关的插话，问题继续待答。",
    )


class ChatTurnStopRequest(BaseModel):
    """Freeze the final reply at the number of Unicode characters painted by the client."""

    model_config = ConfigDict(extra="forbid")
    reply_id: UUID | None = None
    visible_chars: int = Field(default=0, ge=0)


class RewindRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revert_timeline: bool = True


class RewindComposition(BaseModel):
    composition_id: UUID
    name: str
    current_version: int
    current_version_id: UUID
    current_clip_count: int
    target_version: int
    target_version_id: UUID
    target_clip_count: int
    edit_count: int


class RewindDocument(BaseModel):
    id: str
    title: str
    frame_count: int


class RewindPreviewResponse(BaseModel):
    can_rewind: bool
    blocked_reason: str | None
    retracted_turns: int
    compositions: list[RewindComposition]
    documents: list[RewindDocument]
    has_billed_artifacts: bool


class RewindResultResponse(BaseModel):
    restored_user_text: str
    retracted_turn_count: int
    retracted_document_ids: list[str]
    reverted_compositions: list[RewindComposition]


class ChatRequest(BaseModel):
    """Send a message to the project's chat.

    The backend locates or creates the project conversation. An @mention
    on the message identifies the product the user is referring to.
    """

    model_config = ConfigDict(extra="forbid")

    project_id: UUID
    conversation_id: UUID | None = None
    first_message: bool = False
    client_request_id: UUID | None = None
    template_id: UUID | None = None
    template_version_id: UUID | None = None
    message: str
    attachments: list[ChatAttachment] = Field(default_factory=list)
    mentions: list[ChatMention] = Field(default_factory=list)
    # One explicit first-design Skill binding. It rides the same intent
    # surface as the prompt; revision and production tools never accept it.
    skill: SkillReference | None = None
    # The composer's persona choice rides the first message; written into the
    # project brief. Later turns may omit it to keep the stored choice.
    persona_id: UUID | None = None
    # Optional per-turn thinking depth override chosen in the composer pill.
    reasoning_effort: ReasoningEffortLevel | None = None
    chat_model: ChatModel | None = None
    media_models: dict[str, str] | None = None


    @property
    def mentioned_asset_ids(self) -> set[UUID]:
        ids = set()
        for mention in self.mentions:
            if mention.type == "asset":
                try:
                    ids.add(UUID(mention.id))
                except ValueError:
                    continue  # Locally staged attachments are named until uploaded.
        return ids




# Runtime validation set for the tone enum below (LLM extraction writes are
# normalized against this — keep in sync with the Literal).
EMOTIONAL_TONES = ("rational", "passionate", "gentle", "sharp", "humorous")


class PersonaContext(BaseModel):
    """Persona business object returned by the API and passed to agents.

    The identity module (ADR-037/038): one flat object carrying the style six,
    content strategy, identity card, voice (audio) block and brand (skin)
    block. Rendered into prompts at the agent layer via the j2 templates'
    ``context.persona``; the brand block bakes into the video-spec.
    """

    model_config = ConfigDict(from_attributes=True)

    id: UUID | None = None
    name: str
    title: str | None = None
    language: str = "zh"
    avatar_url: str | None = None
    core_values: list[str] = Field(default_factory=list)
    favorite_metaphors: list[str] = Field(default_factory=list)
    sentence_style: str | None = ""
    emotional_tone: Literal["rational", "passionate", "gentle", "sharp", "humorous"] | None = "rational"
    typical_hooks: list[str] = Field(default_factory=list)
    avoid_words: list[str] = Field(default_factory=list)
    # Voice = audio only: {"kind":"cloned", voice_id, sample_asset_id} |
    # {"kind":"stock", stock_id} | None = Auto.
    voice: dict | None = None
    # Skin block (caption/title/intro-outro/logo/keyword highlighter);
    # None = the system default skin.
    brand: dict | None = None
    learned_from: dict | None = None
    calibrated_at: datetime | None = None
    auto_created_at: datetime | None = None
    audience: str | None = None
    guidelines: str | None = None
    cta: str | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None


class PersonaCreate(BaseModel):
    """Create persona request (bare identity card; blocks fill in later)."""

    name: str
    title: str | None = None
    language: str = "zh"
    avatar_url: str | None = None
    core_values: list[str] | None = None
    favorite_metaphors: list[str] | None = None
    sentence_style: str | None = None
    emotional_tone: Literal["rational", "passionate", "gentle", "sharp", "humorous"] | None = None
    typical_hooks: list[str] | None = None
    avoid_words: list[str] | None = None
    audience: str | None = None
    guidelines: str | None = None
    cta: str | None = None


class PersonaUpdate(BaseModel):
    """Update persona request."""

    name: str | None = None
    title: str | None = None
    language: str | None = None
    avatar_url: str | None = None
    core_values: list[str] | None = None
    favorite_metaphors: list[str] | None = None
    sentence_style: str | None = None
    emotional_tone: Literal["rational", "passionate", "gentle", "sharp", "humorous"] | None = None
    typical_hooks: list[str] | None = None
    avoid_words: list[str] | None = None
    voice: dict | None = None
    brand: dict | None = None
    audience: str | None = None
    guidelines: str | None = None
    cta: str | None = None


class ToneSettings(BaseModel):
    """Tone settings for generation."""

    model_config = ConfigDict(extra="forbid")

    academic_vs_casual: float = Field(default=0.5, ge=0.0, le=1.0)
    rational_vs_passionate: float = Field(default=0.5, ge=0.0, le=1.0)
    concise_vs_detailed: float = Field(default=0.5, ge=0.0, le=1.0)
    audience: Literal["academic", "industry", "general", "investor"] = "industry"


# ---------------------------------------------------------------------------
# Project brief: the dialog engine's structured
# state. Five slots, each with provenance; the intent router proposes a full
# update every plan turn and code merges by source precedence (merge_brief —
# LLM proposes, code decides; user-stated is never reverse-overwritten).
# ---------------------------------------------------------------------------


class BriefSlotSource(StrEnum):
    """单个 Brief 字段值的来源。合并优先级依次为用户陈述、推断和默认值。"""

    USER_STATED = "user-stated"
    INFERRED = "inferred"
    DEFAULT = "default"


SlotT = TypeVar("SlotT")


class BriefSlot(BaseModel, Generic[SlotT]):
    """One brief slot: a value plus its provenance.

    ``value=None`` is the empty slot (stored) and the no-opinion update
    (the router emits only slots it has a view on) — a None update never
    lands in the merge.
    """

    model_config = ConfigDict(extra="forbid")

    value: SlotT | None = None
    source: BriefSlotSource = BriefSlotSource.DEFAULT


MaterialState = Literal["none", "pasted", "attached"]


class Brief(BaseModel):
    """结构化的对话需求，合并与来源由代码管理。每个字段都有值及来源，优先级为 user-stated > inferred > default。constraints 是带来源的约束数组。material_state 和 asked 由代码根据实际状态及提问记录维护。"""

    model_config = ConfigDict(extra="forbid")

    @model_validator(mode="before")
    @classmethod
    def _normalize_constraints(cls, data: Any) -> Any:
        """归一化 constraints 的来路形状（顺形律的边界兜底）:

        1. 旧槽形状 ``{"value": [...], "source": ...}``（对象包数组，含
           存量 pending_brief 行）→ 逐项展开、来源继承；
        2. 裸字符串条目 ``["keep 1:1"]`` → 逐项包 ``{"value": s}``；
        3. 条目 source 不在枚举内（模型自造词如 "explicit"）→ 降
           ``inferred``（永不把来路不明的值升格成 user-stated）；
        4. 完全无法辨认 → 删键按无意见处理（簿记字段不杀回合）。
        """
        if not isinstance(data, dict):
            return data
        optional_slots = (
            "production_direction", "purpose", "target_seconds", "narrative_mode", "narration_language",
            "subtitle_languages", "aspect", "voice_requirements", "must_include",
            "avoid", "success_criteria",
        )
        if any(data.get(key) is None for key in optional_slots):
            data = {
                key: value for key, value in data.items()
                if key not in optional_slots or value is not None
            }
        raw = data.get("constraints")
        if raw is None:
            if "constraints" in data:
                # 打字机律牙①同律：显式 null = 无意见，删键让默认值生效，
                # 不为一个簿记槽烧修复轮。
                data = dict(data)
                data.pop("constraints")
            return data
        data = dict(data)
        items: list[Any] = []
        if isinstance(raw, dict):  # 旧槽形状：对象包数组 / 对象包字符串
            source = raw.get("source")
            value = raw.get("value")
            values = value if isinstance(value, list) else ([value] if value else [])
            items = [{"value": v, "source": source} for v in values]
        elif isinstance(raw, list):
            for item in raw:
                if isinstance(item, BriefSlot):
                    # 已是类型化实例（代码侧构造路径）——原样放行。
                    items.append(item)
                elif isinstance(item, str):
                    items.append({"value": item})
                elif isinstance(item, dict):
                    items.append(item)
        else:
            data.pop("constraints")
            return data
        known_sources = {s.value for s in BriefSlotSource}
        normalized: list[Any] = []
        for item in items:
            if isinstance(item, BriefSlot):
                normalized.append(item)
                continue
            if not isinstance(item, dict):
                continue
            source = item.get("source")
            if source is not None and source not in known_sources:
                item = {**item, "source": BriefSlotSource.INFERRED.value}
            normalized.append(item)
        data["constraints"] = normalized
        return data

    topic: BriefSlot[str] = Field(default_factory=BriefSlot)
    audience: BriefSlot[str] = Field(default_factory=BriefSlot)
    tone: BriefSlot[str] = Field(default_factory=BriefSlot)
    production_direction: BriefSlot[str] = Field(
        default_factory=BriefSlot,
        description=(
            "将视频用途与叙事方式结合为一个创作方向。两者已知时才设此字段。如果只确定一项，先用 purpose 或 narrative_mode 保留该信息。时长、旁白语言、字幕语言和画幅各用独立字段。"
        ),
    )
    purpose: BriefSlot[str] = Field(default_factory=BriefSlot)
    target_seconds: BriefSlot[int] = Field(default_factory=BriefSlot)
    narrative_mode: BriefSlot[str] = Field(default_factory=BriefSlot)
    narration_language: BriefSlot[str] = Field(default_factory=BriefSlot)
    subtitle_languages: BriefSlot[list[str]] = Field(default_factory=BriefSlot)
    aspect: BriefSlot[str] = Field(default_factory=BriefSlot)
    voice_requirements: BriefSlot[str] = Field(default_factory=BriefSlot)
    must_include: BriefSlot[list[str]] = Field(default_factory=BriefSlot)
    avoid: BriefSlot[list[str]] = Field(default_factory=BriefSlot)
    success_criteria: BriefSlot[list[str]] = Field(default_factory=BriefSlot)
    constraints: list[BriefSlot[str]] = Field(default_factory=list)
    material_state: BriefSlot[MaterialState] = Field(default_factory=BriefSlot)
    # Code-owned roll of the slots already asked once this plan phase (一轮
    # 一问决定槽， bounded: each slot asks at most once — the second rootless
    # call docks the draft-from-persona plan instead). merge_brief never
    # reads it from the LLM's proposal (禁 LLM 簿记); code stamps it when the
    # question docks.
    asked: list[str] = Field(default_factory=list)


class BrandSourceRef(BaseModel):
    model_config = ConfigDict(extra="forbid")

    snapshot_id: str
    digest: str
    view_ids: list[str] = Field(default_factory=list)
    line_ids: list[str] = Field(default_factory=list)


class BrandClaim(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str
    line_ids: list[str] = Field(default_factory=list)
    kind: Literal["fact", "inferred"] = "fact"


class BrandTagline(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str
    line_ids: list[str] = Field(default_factory=list)


class BrandColor(BaseModel):
    model_config = ConfigDict(extra="forbid")

    value: str
    role: str = ""
    source: Literal["css", "dom", "visual", "user"] = "visual"
    confidence: Literal["confirmed", "inferred"] = "inferred"
    source_refs: list[str] = Field(default_factory=list)


class BrandTypography(BaseModel):
    model_config = ConfigDict(extra="forbid")

    candidate: str
    weight: str = ""
    source: Literal["css", "dom", "visual", "user"] = "visual"
    confidence: Literal["confirmed", "inferred"] = "inferred"
    source_refs: list[str] = Field(default_factory=list)


class BrandAsset(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["logo", "wordmark", "icon", "other"]
    ref: str = ""
    source_refs: list[str] = Field(default_factory=list)


class BrandCreativeDirection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    summary: str = ""
    media_preferences: list[str] = Field(default_factory=list)
    avoid: list[str] = Field(default_factory=list)
    provenance: Literal["inferred"] = "inferred"


class BrandProfile(BaseModel):
    """Derived brand understanding for one project's immutable web evidence."""

    model_config = ConfigDict(extra="forbid")

    schema_version: int = 1
    source_refs: list[BrandSourceRef] = Field(default_factory=list)
    extractor_version: str
    positioning: str = ""
    claims: list[BrandClaim] = Field(default_factory=list)
    taglines: list[BrandTagline] = Field(default_factory=list)
    colors: list[BrandColor] = Field(default_factory=list)
    typography: list[BrandTypography] = Field(default_factory=list)
    brand_assets: list[BrandAsset] = Field(default_factory=list)
    creative_direction: BrandCreativeDirection = Field(
        default_factory=BrandCreativeDirection
    )
    unknowns: list[str] = Field(default_factory=list)
    conflicts: list[str] = Field(default_factory=list)
    content_digest: str


class SceneMaterialPlan(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    scene: str = Field(min_length=1, max_length=160, description="Beat/scene name and the story progression + emotional shift it serves.")
    time_window: str | None = Field(
        default=None,
        max_length=64,
        description="Planned timeline window for this beat (e.g. '0:00–0:08').",
    )
    staging_mode: Literal["high_impact", "active_presence", "living_stage", "quiet_breath"] | None = Field(
        default=None,
        description=(
            "Optional beat energy label (use ONLY what this beat's Story x Emotion genuinely needs — "
            "great films often repeat 1–2 cohesive visual carriers throughout and never need to force all four): "
            "'high_impact' (high-contrast cutout swap / architectural type / climax), "
            "'active_presence' (primary footage / A-roll with punch-ins & bold acting props), "
            "'living_stage' (full-screen animated 2D/3D/D3/screen/living video stage + optional steady PiP), or "
            "'quiet_breath' (earned unadorned stillness / sincere close)."
        ),
    )
    story_role: Literal["hook", "setup", "tension", "turn", "breath", "climax", "payoff", "outro"] | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description="Optional narrative role of this beat in the Story x Emotion arc.",
    )
    causal_shift: str | None = Field(
        default=None,
        max_length=200,
        exclude_if=lambda v: v is None,
        description="Optional causal state transition this beat delivers ('old state/question -> concrete cause/proof -> new state').",
    )
    emotion_energy: int | None = Field(
        default=None,
        ge=1,
        le=10,
        exclude_if=lambda v: v is None,
        description="Optional target emotional intensity (1=deep stillness, 10=peak climax) for LiveBench & audio-visual pacing alignment.",
    )
    emotion_valence: float | None = Field(
        default=None,
        ge=-1.0,
        le=1.0,
        allow_inf_nan=False,
        exclude_if=lambda v: v is None,
        description="Optional target emotional valence (-1.0=dark/tense/melancholy, 0.0=neutral, +1.0=warm/uplifting/triumphant) for LiveBench affective arc.",
    )
    breath_or_vacuum_s: float | None = Field(
        default=None,
        ge=0.0,
        le=5.0,
        allow_inf_nan=False,
        exclude_if=lambda v: v is None,
        description="Optional intentional spoken breath pause or 0ms audio vacuum pocket duration in seconds.",
    )
    sound_role: Literal["pure_voice", "vocal_pocket", "build", "climax", "vacuum", "ambient"] | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description="Optional engine-agnostic soundscape role for this beat.",
    )
    motion_beats: list[str] = Field(
        default_factory=list,
        max_length=8,
        exclude_if=lambda v: not v,
        description="Optional 2-4 concrete intra-beat visual/motion cues (plain language).",
    )
    materials: str = Field(min_length=1, max_length=960, description="Concrete on-screen visual enactment/evolution (never a frozen still-photo slideshow), visual carrier, and sound/silence role.")
    transition: str | None = Field(default=None, max_length=240, description="Inter-scene audiovisual handoff (hard cut, J/L-cut overlap, scale_pop, mask wipe, kinetic cut, or luma_fade; avoid alpha crossfades across faces).")

    @field_validator("emotion_valence", mode="before")
    @classmethod
    def _coerce_emotion_valence(cls, value: Any) -> Any:
        return _clamp_valence_float(value)


class DirectorLedger(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    rhythm_axis: str = Field(min_length=1, max_length=640, description="System-level Story x Emotion dual arc: how cognitive progression and emotional tension drive beat-by-beat visual enactment, motion physics, and sound/silence breathing across the film.")
    style_anchor: str = Field(min_length=1, max_length=640, description="Visual world decisions (palette, typography, lighting/texture, motion damping) that hold across scenes. When anchored to a Curated Look, preserve its hex palette, font pair, optics, and invariants here.")
    look_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=64,
        exclude_if=lambda v: v is None,
        description="Optional curated look_id (from search_visual_looks) when this film is anchored to a Curated Look; omit for bespoke original visual worlds.",
    )
    scene_material_plan: list[SceneMaterialPlan] = Field(min_length=1, max_length=64)
    reference_probe_summary: str | None = Field(default=None, max_length=800,
        description="Observed reference findings, including what needs additional footage. Omit without a probe.")

    @field_validator("look_id")
    @classmethod
    def _validate_curated_look_id(cls, value: str | None) -> str | None:
        if value is None:
            return None
        from app.catalog.visual_looks import get_visual_look

        look = get_visual_look(value)
        if look is None:
            raise ValueError(f"Unknown curated look_id '{value}'. Call search_visual_looks first.")
        return look.look_id


class ProposalRef(BaseModel):
    model_config = ConfigDict(extra="forbid")
    conversation_id: UUID
    message_id: UUID
    document_id: str
    digest: str
    scope: Literal["script", "style"]
    base_version_id: UUID | None


class CreativeCommitments(BaseModel):
    """Immutable version provenance. No production tools accept this as input."""

    model_config = ConfigDict(extra="forbid")
    project_id: UUID
    conversation_id: UUID
    work_id: UUID
    composition_id: UUID | None = None
    approved: ProposalRef | None = None
    approved_by: UUID | None = None
    style: ProposalRef | None = None
    style_by: UUID | None = None
    exception: Literal["skip_review", "final_script"] | None = None
    exception_by: UUID | None = None
    user_messages: list[UUID] = Field(default_factory=list)
    inline_questions: list[UUID] = Field(default_factory=list, exclude_if=lambda ids: not ids)
    limit: Literal["script", "preview", "delivery"] = "delivery"


class CreativeState(BaseModel):
    """The single authoring-state payload shared by plans and saved versions."""

    model_config = ConfigDict(extra="forbid")

    schema_version: int = 1
    brief: Brief = Field(default_factory=Brief)
    brand_profile: BrandProfile | None = None
    commitments: CreativeCommitments | None = Field(default=None, exclude_if=lambda value: value is None)
    director_ledger: DirectorLedger | None = Field(default=None, exclude_if=lambda value: value is None)
    source_refs: list[BrandSourceRef] = Field(default_factory=list)
    content_digest: str | None = None


def creative_state_digest(state: CreativeState) -> str:
    payload = state.model_dump(mode="json", exclude={"content_digest"})
    return canonical_json_hash(payload)


def seal_creative_state(state: CreativeState) -> CreativeState:
    return state.model_copy(update={"content_digest": creative_state_digest(state)})


CompositionContent.model_rebuild(_types_namespace={"CreativeState": CreativeState})


class PlanEstimate(BaseModel):
    """Dock 载荷的估价面 (BILLING §7, ADR-055): the plan's credits
    quotation, code-supplied (the estimate fold × PRICING × the consumption
    ratio — never the LLM, never a persisted column).

    ``total`` = the whole plan's [low, high] credits. ``per_task`` aligns
    with the task list by index: each entry is the task's MARGINAL range
    (prefix-compile difference — Σ per_task ≡ total exactly, 三面同源), or
    None for a task that adds no quoted cost (an unquotable fan-out — it
    settles at capture, BILLING §3)."""

    model_config = ConfigDict(extra="forbid")

    total: list[int]
    per_task: list[list[int] | None]


class QuoteReferenceImage(BaseModel):
    kind: Literal["image_preview"] = "image_preview"
    project_id: UUID
    snapshot_id: UUID
    digest: str
    description: str


class QuestionPayload(BaseModel):
    """One native question or bounded group of questions in the transcript."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["question"]
    question: str = ""
    input_kind: Literal["choice", "upload", "music", "voice", "look"] = "choice"
    upload: UploadQuestionSpec | None = None
    reference_images: list[QuoteReferenceImage] = Field(default_factory=list, max_length=8)
    options: list[Option] = Field(default_factory=list)
    allow_freeform: bool = True
    recommended_id: str | None = None
    slot: TopicKey | None = None
    default_path: str = ""
    _index_items = field_validator("items", mode="before")(_index_topics)

    items: list[BriefQuestionItem] = Field(default_factory=list)
    group_digest: str | None = None


def question_group_digest(items: list[BriefQuestionItem], brief: Brief) -> str:
    # Code-owned bookkeeping is not part of the question's answer identity.
    return canonical_json_hash({
        "schema_version": 1,
        "items": [item.model_dump(mode="json", exclude_none=True) for item in items],
        "brief_baseline": brief.model_dump(
            mode="json", exclude={"asked", "material_state"}
        ),
    })


def missing_brief_question_items(
    items: list[BriefQuestionItem], brief: Brief
) -> list[BriefQuestionItem]:
    slots = [item.slot for item in items]
    if len(slots) != len(set(slots)):
        raise ValueError("a clarification group cannot contain duplicate slots")
    missing: list[BriefQuestionItem] = []
    for item in items:
        if item.slot in BRIEF_QUESTION_SLOTS and getattr(brief, item.slot).value:
            continue
        if len({option.id for option in item.options}) != len(item.options):
            raise ValueError(f"{item.slot} needs unique option ids")
        if item.required and item.input_kind != "upload" and not item.options and not item.allow_freeform:
            raise ValueError(f"required slot {item.slot} needs options or freeform")
        # Use the destination Brief field's type before issuing any selectable value.
        slot_type = Brief.model_fields[item.slot].annotation if item.slot in BRIEF_QUESTION_SLOTS else None
        options = []
        for option in item.options:
            value = option.value
            if item.slot in {"subtitle_languages", "must_include", "avoid", "success_criteria"} and isinstance(value, str):
                value = [value]
            try:
                value = slot_type(value=value).value if slot_type else value
            except ValueError as exc:
                raise ValueError(f"{item.slot} has an invalid option value: {value!r}") from exc
            options.append(option.model_copy(update={"value": value}))
        missing.append(item.model_copy(update={
            "options": options,
            "recommended_id": resolve_recommended_id(item.recommended_id, item.options),
        }))
    return missing


class ProjectBrief(BaseModel):
    """User constraints, material roles and the exact storyboard presentation."""

    model_config = ConfigDict(extra="forbid")
    prompt: str = ""
    brief: Brief = Field(default_factory=Brief)
    creative_state: CreativeState | None = None
    persona_id: UUID | None = None
    source_asset_id: str | None = None
    exemplar_asset_id: str | None = None
    video_presentation: dict | None = None


class ProjectBase(BaseModel):
    """Base project model."""

    title: str
    event_name: str | None = None
    language: str = "zh"


class ProjectCreate(ProjectBase):
    """Create project request."""

    persona_id: UUID | None = None


class ProjectUpdate(BaseModel):
    """Update project request."""

    title: str | None = None
    event_name: str | None = None
    language: str | None = None
    status: ProjectStatus | None = None
    tone_snapshot: ToneSettings | None = None


class BulkDeleteRequest(BaseModel):
    """Batch project deletion (the projects grid's multi-select bar). One
    request, one transaction — the client never loops the single door."""

    ids: list[UUID] = Field(min_length=1, max_length=100)


class ProjectResponse(ProjectBase):
    """Project response."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    persona_id: UUID | None
    status: ProjectStatus
    tone_snapshot: ToneSettings | None = None
    created_at: datetime
    updated_at: datetime | None = None
    # Representative clip for the project-list card (list endpoint only; the
    # earliest rendered clip). None while no clip has finished rendering yet.
    thumbnail_url: str | None = None
    thumbnail_duration: int | None = None
    thumbnail_aspect: str | None = None


class ExistingAssetRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source_kind: Literal["asset", "output"]
    source_id: UUID


class LibraryMentionItem(BaseModel):
    id: UUID
    title: str
    type: AssetType
    source_kind: Literal["asset", "output"] = "asset"
    thumbnail_url: str | None = None
    preview_url: str | None = None
    project_id: UUID | None = None
    project_title: str | None = None
    duration_seconds: float | None = None


class AssetResponse(BaseModel):
    """Asset response."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    user_id: UUID
    project_id: UUID | None = None
    persona_id: UUID | None = None
    type: AssetType
    file_url: str | None = None
    title: str | None = None
    transcript: str | None = None
    extracted_text: str | None = None
    processing_status: AssetStatus
    processing_error: str | None = None
    duration_seconds: int | None = None
    # The media's real pixels (meta.width/height — probed at upload /
    # processing; the canvas's aspect truth). Populated post-validation at
    # the serialization seats (a declared field would read the ORM's `meta`
    # column name-by-name, so the seats stamp it).
    width: int | None = None
    height: int | None = None
    # The chain's live stage (meta.processing_stage, ADR-095 §2 — asr /
    # speaker_map / prosody / …): present only while processing, cleared at
    # the terminal state. Same seat-stamped pattern as width/height; the
    # client maps the token to the user-language label (内部工序名永不上屏).
    processing_stage: str | None = None
    processed_at: datetime | None = None
    created_at: datetime

    @computed_field  # type: ignore[prop-decorator]
    @property
    def stream_url(self) -> str | None:
        """Browser-playable URL for this asset, resolved through the storage seam."""
        from app.providers.storage import public_url

        return public_url(self.file_url)


class AssetUploadUrlRequest(BaseModel):
    """Request a presigned PUT URL for direct upload to object storage."""

    filename: str
    content_type: str = "application/octet-stream"


class StagingUploadUrlRequest(AssetUploadUrlRequest):
    """Request a presigned PUT URL for a pre-project staging session (Batch A).

    ``session_id`` is client-generated (uuid); the route validates its shape
    before it ever reaches a key builder — it becomes one path segment.
    """

    session_id: str = Field(min_length=8, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")


class AssetUploadUrlResponse(BaseModel):
    """Presigned PUT URL response."""

    key: str
    upload_url: str


class AssetCreateRequest(BaseModel):
    """Create an asset record after the client uploaded the file to storage."""

    key: str
    type: AssetType
    # Original upload filename, used as the display title in the UI.
    title: str | None = None
    # The canvas's aspect truth (2026-09-13 用户拍板 — 产物卡跟源比例):
    # client-probed at staging (element metadata, same probe that feeds the
    # chip), so the asset node is BORN with its real display class — the
    # chain-head probe (asset_processing) backfills API-path uploads.
    # Display-only (shapes a card, never a price), so client-reported is
    # fine; the storage object itself is still verified above.
    width: int | None = Field(default=None, gt=0, le=20000)
    height: int | None = Field(default=None, gt=0, le=20000)


class PersonaAssetCreateRequest(BaseModel):
    """Create a persona asset record after direct upload to storage."""

    key: str
    # Original upload filename, used as the display title in the UI.
    title: str | None = None
    # Persona assets come in two kinds: past materials (text extracted for
    # style learning) and voice samples (audio the persona's voice block
    # binds). Everything else is rejected.
    type: Literal["past_material", "voice_sample"] = "past_material"


class PersonaMediaCreateRequest(BaseModel):
    """Confirm a directly-uploaded persona skin media file (intro/outro card)."""

    key: str


class PersonaAssetUpdateRequest(BaseModel):
    """Rename a persona asset."""

    title: str


class ClipRevision(BaseModel):
    """Revised clip metadata returned by the reviser agent.

    Replaces the old ``ClipScript`` / ``Shot`` model: the renderer now drives
    from ``render_spec`` and ASR captions, so revision only needs the hook,
    duration, titles, and music mood.
    """

    model_config = ConfigDict(extra="forbid")

    hook: str
    duration_seconds: int = Field(default=30, ge=5, le=120)
    title_options: list[str] = Field(default_factory=list)
    music_mood: str = "calm"
    recommendation_score: int | None = Field(default=None, ge=1, le=100)
    score_reason: str | None = None


class RenderStatus(StrEnum):
    PENDING = "pending"
    RENDERING = "rendering"
    COMPLETED = "completed"
    FAILED = "failed"
    CANCELLED = "cancelled"


class KeyArgument(BaseModel):
    """演讲的一个关键论点及其在逐字稿中的位置。"""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(description="素材分析内稳定的 ID（a1、a2 等）")
    text: str
    # Display alternates (interrupt options render in the UI language,
    # never the material's): faithful English / Simplified-Chinese
    # renderings of the same argument. Empty on legacy cached payloads —
    # the display layer falls back to ``text``.
    text_en: str = ""
    text_zh: str = ""
    # Free-text location marker — the planner never sees word-level
    # timestamps, so an honest text marker instead of fake seconds.
    position: str = ""

class QuotableLine(BaseModel):
    """逐字引用的原句，其能否独立成句由代码检查并标记。"""

    model_config = ConfigDict(extra="forbid")

    text: str  # verbatim from the material
    approx_start: float | None = None
    asset_id: str = ""
    start: float | None = None
    end: float | None = None
    # Code-set, never the LLM's: False when the line opens with a dangling
    # pronoun / connective (it, this, but, 这/但/而且…) or trails off mid-thought.
    self_contained: bool = True

class TopicBoundary(BaseModel):
    """根据语义划分的一个演讲主题段。"""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(description="素材分析内稳定的 ID（t1、t2 等）")
    label: str = ""
    # The LLM's evidence: the verbatim first words of the segment — the
    # snapping anchor. ``approx_start`` is an optional coarse cue-second hint.
    marker: str = ""
    approx_start: float | None = None
    # Code-resolved onto the ASR word axis; None when unresolved / untimed.
    asset_id: str = ""
    start: float | None = None
    end: float | None = None

class ClimaxSpan(BaseModel):
    """一段在语义上达到高潮的内容，为高潮判断提供语义依据。"""

    model_config = ConfigDict(extra="forbid")

    text: str = ""  # the verbatim climax sentence(s)
    why: str = ""
    approx_start: float | None = None
    asset_id: str = ""
    start: float | None = None
    end: float | None = None

class EmphasisWord(BaseModel):
    """模型根据语义判断应重读的词，weight 为模型给出的权重。实测的基频 F0 和能量 z 分数保存在 asset.meta["prosody"]["words"]，不与语义权重合并。"""

    model_config = ConfigDict(extra="forbid")

    word: str
    weight: float = 0.5
    approx_start: float | None = None
    asset_id: str = ""
    start: float | None = None

class NarrativeRoleHint(BaseModel):
    """片段在整体叙事中的作用，可为 setup、payoff、example 或 transition。"""

    model_config = ConfigDict(extra="forbid")

    role: Literal["setup", "payoff", "example", "transition"]
    note: str = ""
    marker: str = ""  # verbatim first words of the span (snapping anchor)
    approx_start: float | None = None
    asset_id: str = ""
    start: float | None = None
    end: float | None = None

class VisualAnchor(BaseModel):
    """模型为一张图片提取的视觉锚点语义信息。人脸、主体框和安全区等测量结果保存在素材 meta["visual_anchors"]，通过 asset_id 关联。"""

    model_config = ConfigDict(extra="forbid")

    # The image's ordinal in the media list the LLM saw ("image 2" → 2);
    # code-resolved to the asset id at persist time ("" = unresolved).
    ref: str = ""
    asset_id: str = ""
    label: str = ""  # what / whom the image shows
    # Ids of key_arguments this image visually backs.
    argument_ids: list[str] = Field(default_factory=list)

class Point(BaseModel):
    """Normalized center point in [0,1] (CSS translate / libass \\pos)."""

    model_config = ConfigDict(extra="forbid")

    x: float = Field(ge=0.0, le=1.0)
    y: float = Field(ge=0.0, le=1.0)

class MaterialUnderstanding(BaseModel):
    """素材理解: understand step — what the material says (material-scoped).

    Pure: built from source texts/media only — never persona, tone,
    instruction, or target language — so it stays reusable across runs,
    languages, and plans (asset-hash invalidation). The beat-map fields
    (期 1) extend it into the material-level beat map: semantic halves only.
    """

    model_config = ConfigDict(extra="forbid")

    overall_summary: str = ""
    core_thesis: str
    key_arguments: list[KeyArgument] = Field(default_factory=list)
    themes: list[str] = Field(default_factory=list)
    target_audience: str = ""
    # Verbatim lines from the material, in the source language, with the
    # code-checked self-containment flag. The planning prompt's Quote Pool
    # is the derived ``[q.text for q in quotable_lines]`` view (one write).
    quotable_lines: list[QuotableLine] = Field(default_factory=list)
    topic_boundaries: list[TopicBoundary] = Field(default_factory=list)
    climax_spans: list[ClimaxSpan] = Field(default_factory=list)
    emphasis_words: list[EmphasisWord] = Field(default_factory=list)
    narrative_role_hints: list[NarrativeRoleHint] = Field(default_factory=list)
    visual_anchors: list[VisualAnchor] = Field(default_factory=list)


class VideoSpecEnvelope(BaseModel):
    """Thin read envelope for the sole online video-spec render contract.

    The schema remains owned by ``packages/video-spec``; this boundary does
    not revalidate or reinterpret the content.
    """

    model_config = ConfigDict(extra="allow")

    family: Literal["video"]


class VideoPayload(BaseModel):
    """Payload for ``outputs[type=video]`` (ADR-145) — a Composition render.

    Timeline semantics ride the pinned CompositionVersion (the output's
    ``composition_id`` / ``composition_version_id`` columns);
    ``composition_digest`` completes the §2.2 three-fact pin. The render
    pipeline uses the shared ``render_spec``/``render_status`` execution facts.
    """

    model_config = ConfigDict(extra="forbid")

    name: str = ""  # the Composition's name at queue time
    duration_seconds: float = 0
    duration: float = 0
    aspect: str | None = None
    content_language: str | None = None
    execution_digest: str | None = None
    composition_digest: str = ""
    # Actual execution media, never back-written into the immutable version.
    speech_media: dict[str, dict[str, Any]] = {}
    narration_policy: dict[str, Any] | None = None
    affective_telemetry: dict[str, Any] | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
    )


# Internal types are node artifacts, not user-facing products. Every read path
# must exclude them via ``services.outputs.visible_outputs`` — never hand-roll a
# type filter (results/library/export, and future MCP/gallery surfaces).
# ``content_plan`` stays listed so pre-Phase-2 rows remain hidden.
INTERNAL_OUTPUT_TYPES: frozenset[str] = frozenset(
    {"content_plan", "material_understanding", "storyboard", "craft_skeleton"}
)


def validate_output_payload(output_type: str, payload: dict) -> dict:
    """Validate payload against the registry schema for ``output_type``.

    Returns a normalized plain dict for the JSONB column; raises ``ValueError``
    for unknown types or malformed payloads.
    """
    model = OUTPUT_PAYLOAD_SCHEMAS.get(output_type)
    if model is None:
        raise ValueError(f"Unknown output type: {output_type}")
    return model.model_validate(payload).model_dump(mode="json")


OUTPUT_PAYLOAD_SCHEMAS: dict[str, type[BaseModel]] = {
    "video": VideoPayload,
    "material_understanding": MaterialUnderstanding,
}


class OutputResponse(BaseModel):
    """An owned video media, execution and Composition-lineage record."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    project_id: UUID
    type: str
    # None = unpinned (legacy rows, or the null-as-string plan token that
    # leaked into early rows' language column — normalized at the boundary
    # below, same posture as _derive_aspect's "original" → None).
    language: str | None = None
    status: str
    # work/version 两身份 (ADR-091, N-59): work_id = the user-semantic anchor
    # shared by every version of one work; archived_at NULL = the work's
    # active version (可空时间戳律 — the read face filters on it).
    work_id: UUID | None = None
    archived_at: datetime | None = None
    provenance: str
    payload: dict
    files: dict = Field(default_factory=dict)
    source_ref: dict | None = None
    render_spec: VideoSpecEnvelope | None = None
    render_status: RenderStatus | None = None
    # Composition lineage (ADR-145): set on video-family outputs only.
    composition_id: UUID | None = None
    composition_version_id: UUID | None = None
    # The immutable content version's real sequence number, not an Output
    # count. Multiple deliveries may honestly show the same number.
    composition_version_number: int | None = None
    # 质检裁决 (期 3): verify 节点的 {status, checks, attempt, checked_at};
    # None = 未质检（旧行 / 无 verify 的图）。
    quality: dict | None = None
    publishing: dict = Field(default_factory=dict)
    # Display aspect from the video-spec, then its explicit payload declaration.
    aspect: str | None = None
    # Integrity hash of the immutable render input.
    spec_hash: str | None = None
    created_at: datetime
    updated_at: datetime | None = None

    @field_validator("language", mode="before")
    @classmethod
    def _normalize_language(cls, value: Any) -> Any:
        # The null-as-string plan token reads as absent — one predicate
        # (is_null_token) shared with the proposal boundary's scrub.
        return None if is_null_token(value) else value

    @field_validator("payload", mode="before")
    @classmethod
    def _validate_payload(cls, value: Any, info: ValidationInfo) -> Any:
        output_type = info.data.get("type")
        if output_type is None or not isinstance(value, dict):
            return value
        model = OUTPUT_PAYLOAD_SCHEMAS.get(output_type)
        if model is None:
            return value
        return model.model_validate(value).model_dump(mode="json")

    @model_validator(mode="after")
    def _resolve_file_urls(self) -> OutputResponse:
        """Resolve stored object keys in files/publishing to public URLs."""
        from app.providers.storage import resolve_stored_url

        from app.providers.storage import is_export_location

        for key in ("video", "image", "poster"):
            if key == "video" and is_export_location(self.files.get(key)):
                self.files[key] = f"/api/v1/outputs/{self.id}/playback"
            elif self.files.get(key):
                self.files[key] = resolve_stored_url(self.files[key])
        if self.publishing.get("cover_image_url"):
            self.publishing["cover_image_url"] = resolve_stored_url(
                self.publishing["cover_image_url"]
            )
        return self

    @model_validator(mode="after")
    def _derive_aspect(self) -> OutputResponse:
        """Single server-side aspect derivation (产物展示统一 P1): the
        video-spec declares ``render_spec.aspect``; an explicit
        ``payload["aspect"]`` is the fallback; ``"original"``
        and empty values normalize to None (unknown frame — surfaces
        fall back to their default tier or the shared probe)."""
        declared = self.payload.get("aspect") if isinstance(self.payload, dict) else None
        candidates = (
                    getattr(self.render_spec, "aspect", None)
            if self.render_spec is not None
            else None,
            declared,
        )
        self.aspect = next(
            (
                a
                for a in candidates
                if isinstance(a, str) and a and a != "original"
            ),
            None,
        )
        return self


class ChatOutputEntry(BaseModel):
    """One persisted delivery reference in a Chat's shared Output browser."""

    output_id: UUID
    # Null = the exact historical reference no longer resolves. Keeping its
    # seat makes the viewer honest instead of silently substituting a newer Output.
    output: OutputResponse | None = None


class OutputPosterResponse(BaseModel):
    output_id: UUID
    poster_url: str


class ExtractedPersonaMemory(BaseModel):
    """模型提取的人设信息，直接对应 Persona 数据库字段。name 是提炼出的人设标签，如“务实的 AI 推广者”。自动创建时用作 Persona.name，不以文件名命名。手动重新生成时保留用户自己选的名称。"""

    name: str = ""
    core_values: list[str] = Field(default_factory=list)
    favorite_metaphors: list[str] = Field(default_factory=list)
    sentence_style: str = ""
    emotional_tone: str = "rational"
    typical_hooks: list[str] = Field(default_factory=list)
    avoid_words: list[str] = Field(default_factory=list)
    audience: str | None = None
    guidelines: str | None = None
    cta: str | None = None






class AssetTranscriptCue(BaseModel):
    """One display-face cue row of an asset's transcript (ADR-113 §1 — cues
    are a read-time derivation of ``meta.words`` via the ONE grouping law,
    never persisted): timeline anchor + raw-joined text + the preformatted
    ``m:ss–m:ss`` label (the client never formats time)."""

    model_config = ConfigDict(extra="forbid")

    start: float
    end: float
    text: str
    label: str


class AssetTranscriptResponse(BaseModel):
    """``GET /projects/{id}/assets/{asset_id}/transcript`` — the asset's
    content layer (ADR-113 §1, the ONE seat):

    - ``text`` = the SOURCE layer (ASR/extraction/paste yield), always.
    - ``edited_text`` = the user's edit overlay (``assets.edited_transcript``;
      C4 — the overlay never reverse-computes a timecode). NULL = source
      shown as-is. The card displays ``edited_text ?? text``.
    - ``cues`` = the timeline face, derived at read time; NULL when the
      asset has no word timestamps (paste/extraction yields carry no time
      axis — the honest plain-text face).
    - ``truncated`` = words beyond the grouping cap exist (the card renders
      the honest marker, never a silent window).
    """

    model_config = ConfigDict(extra="forbid")

    text: str
    edited_text: str | None
    cues: list[AssetTranscriptCue] | None
    truncated: bool


class AssetTranscriptPutRequest(BaseModel):
    """``PUT /projects/{id}/assets/{asset_id}/transcript`` — the card's
    in-place direct edit writing the OVERLAY only (``edited_transcript``);
    ``text`` null = clear the overlay (the source layer shows again). No
    run, no credits — the edit is not executable work."""

    model_config = ConfigDict(extra="forbid")

    text: str | None = None


class FeedbackScope(StrEnum):
    """Feedback scope."""

    HOOK = "hook"
    FULL_SCRIPT = "full_script"
    TONE = "tone"
    TRANSLATION = "translation"


class FeedbackReason(StrEnum):
    """Feedback reason."""

    HOOK_NOT_CATCHY = "hook_not_catchy"
    NOT_LIKE_PERSONA = "not_like_persona"
    TOO_COMPLEX = "too_complex"
    TOO_SIMPLE = "too_simple"
    FACTUALLY_INACCURATE = "factually_inaccurate"
    DIFFERENT_EXPRESSION = "different_expression"
    OTHER = "other"




class ProjectAssetStatus(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    type: AssetType
    processing_status: AssetStatus
    processing_error: str | None = None
    processing_requested_at: datetime | None = None


class ProjectResultsResponse(BaseModel):
    """Aggregated results for the project detail/results page."""

    model_config = ConfigDict(from_attributes=True)

    project: ProjectResponse
    prompt: str | None = None
    assets: list[ProjectAssetStatus] = Field(default_factory=list)
    pending_brief: ProjectBrief | None = None


# ---------------------------------------------------------------------------
# Music library (DB-backed AI-generated pieces; see docs/MUSIC_ARCHITECTURE.md).
# Audio bytes stay on disk under assets/music/{id}.<ext>; these schemas cover
# the metadata API surface only.
# ---------------------------------------------------------------------------


class MusicSection(BaseModel):
    """Named structural segment inside a BGM track (e.g. intro/groove/drop/outro)."""

    model_config = ConfigDict(extra="allow")

    name: str
    label: str | None = None
    label_zh: str | None = None
    start_seconds: float
    end_seconds: float
    energy: str = "medium"
    voice_friendly: bool = False
    recommended: bool = False
    note: str | None = None
    note_zh: str | None = None


class MusicResponse(BaseModel):
    """A music library piece (metadata + stream URL; no audio bytes)."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    mood: str
    title: str
    title_zh: str | None = None
    category: str | None = None
    genre: str | None = None
    energy: str = "medium"
    bpm: int | None = None
    format_kind: str | None = None
    summary: str | None = None
    use_for: list[str] = Field(default_factory=list)
    avoid: list[str] = Field(default_factory=list)
    sections: list[MusicSection] = Field(default_factory=list)
    waveform_peaks: list[float] = Field(default_factory=list)
    ext: str
    url: str
    size_bytes: int
    duration_seconds: int | None = None
    prompt: str | None = None
    model: str | None = None
    license: str | None = None
    source_url: str | None = None
    attribution: str | None = None
    is_public: bool
    scope: str = "platform"
    status: str = "curated"
    tags: list[str] = Field(default_factory=list)
    compatible_styles: list[str] = Field(default_factory=list)
    instrumental: bool = True
    lufs: float | None = None
    use_count: int = 0
    is_favorite: bool = False
    created_at: datetime


class MusicGenerateRequest(BaseModel):
    """Request body for on-demand music generation from a prompt."""

    model_config = ConfigDict(extra="forbid")

    prompt: str
    mood: str | None = None
    title: str | None = None
    is_instrumental: bool = True
    tags: list[str] = Field(default_factory=list)
    compatible_styles: list[str] = Field(default_factory=list)


class MusicMetadataUpdate(BaseModel):
    """Editable metadata fields for a music piece (PUT)."""

    model_config = ConfigDict(extra="forbid")

    title: str | None = None
    license: str | None = None
    source_url: str | None = None
    attribution: str | None = None
    is_public: bool | None = None


class VoiceResponse(BaseModel):
    """A permanent voiceprint library entry (metadata + preview audio URL)."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    owner_id: UUID | None = None
    scope: str
    status: str
    source_kind: str
    name: str
    description: str | None = None
    design_prompt: str | None = None
    languages: list[str] = Field(default_factory=list)
    gender: str | None = None
    age_band: str | None = None
    tone_tags: list[str] = Field(default_factory=list)
    compatible_styles: list[str] = Field(default_factory=list)
    provider: str
    provider_voice_id: str
    preview_url: str | None = None
    use_count: int = 0
    is_favorite: bool = False
    created_at: datetime
    updated_at: datetime


class VoiceDesignRequest(BaseModel):
    """Request body for designing and persisting a new custom voiceprint."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: str = Field(min_length=1, max_length=160)
    prompt: str = Field(min_length=4, max_length=2000)
    preview_text: str = Field(min_length=4, max_length=500)
    languages: list[str] = Field(default_factory=lambda: ["en"], min_length=1, max_length=8)
    tone_tags: list[str] = Field(default_factory=list, max_length=12)
    compatible_styles: list[str] = Field(default_factory=list, max_length=8)
    gender: str | None = Field(default=None, max_length=24)
    age_band: str | None = Field(default=None, max_length=32)
    description: str | None = Field(default=None, max_length=500)


# ─────────────────────────────────────────────────────────────────────────────
# Distribution — channels & publications (docs/DISTRIBUTION.md, ADR-030/031)
# ─────────────────────────────────────────────────────────────────────────────


class ChannelPlatform(StrEnum):
    """P1 platform scope (2026-07-23 定界): LinkedIn + TikTok only."""

    LINKEDIN = "linkedin"
    TIKTOK = "tiktok"


class ChannelAccountStatus(StrEnum):
    """OAuth token lifecycle states (DISTRIBUTION.md §3.1)."""

    ACTIVE = "active"
    EXPIRED = "expired"
    REVOKED = "revoked"


class PublicationState(StrEnum):
    """Publish-order state machine (DISTRIBUTION.md §3.3).

    ``draft`` / ``pending_review`` / ``approved`` are the P2 institutional path
    (ADR-027); the P1 personal flow is born ``scheduled`` (create = publish
    now) and never touches them.
    """

    DRAFT = "draft"
    PENDING_REVIEW = "pending_review"
    APPROVED = "approved"
    SCHEDULED = "scheduled"
    PUBLISHING = "publishing"
    UNKNOWN = "unknown"
    PUBLISHED = "published"
    FAILED = "failed"
    CANCELLED = "cancelled"


class ChannelAccountResponse(BaseModel):
    """Public view of a connected channel — credentials never leave the server."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    platform: ChannelPlatform
    platform_user_id: str
    display_name: str
    avatar_url: str | None = None
    scopes: list[str] = Field(default_factory=list)
    status: ChannelAccountStatus
    token_expires_at: datetime | None = None
    created_at: datetime | None = None


class PublicationResponse(BaseModel):
    """Publish-order view; ``payload`` is the frozen snapshot from creation."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    project_id: UUID
    output_id: UUID
    channel_account_id: UUID | None = None
    payload: dict[str, Any] = Field(default_factory=dict)
    ai_disclosure: bool = False
    state: PublicationState
    scheduled_at: datetime | None = None
    published_at: datetime | None = None
    platform_post_url: str | None = None
    attempt_count: int = 0
    last_error: str | None = None
    created_at: datetime | None = None


class NotificationResponse(BaseModel):
    """One bell-panel row; ``payload`` shape depends on ``type``."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    type: str
    payload: dict[str, Any] = Field(default_factory=dict)
    read_at: datetime | None = None
    created_at: datetime | None = None


class NotificationListResponse(BaseModel):
    items: list[NotificationResponse]
    unread_count: int
