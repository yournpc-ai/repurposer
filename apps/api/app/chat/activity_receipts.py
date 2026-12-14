"""Typed, user-safe evidence carried by settled Activity frames.

Full tool observations remain model-facing. This module selects only the
world facts Worked may display; source code, raw provider payloads, storage
internals and unverified judgments never enter the receipt sideband.
"""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal

from pydantic import BaseModel, Field


class SourceFramesReceipt(BaseModel):
    kind: Literal["source_frames"] = "source_frames"
    name: str | None = None
    times: list[float]


class PreviewReceipt(BaseModel):
    """What was actually returned, independent of the requested inspection scope."""

    kind: Literal["preview"] = "preview"
    version: int
    video: bool
    times: list[float]


def source_frames_receipt(name: object, times: list[float]) -> SourceFramesReceipt:
    from app.chat.activity import sanitize_snippet

    # Only a display title from the decoded source, never its URL or storage path.
    title = None
    if isinstance(name, str) and not any(ch in name for ch in "/\\?#=:"):
        title = sanitize_snippet(name, max_len=48)
    return SourceFramesReceipt(name=title, times=times)


class SkillReadReceipt(BaseModel):
    """Successful package evidence reusable after a failed or settled turn."""

    kind: Literal["skill_read"] = "skill_read"
    package_identity: str = Field(min_length=1)
    skill_reference: dict[str, Any]
    owner_id: str | None = None
    reads: list[dict[str, Any]] = []
    preview_checks: list[dict[str, Any]] = []
    media_files: int = Field(ge=0)


class VideoRevisionMovedSceneReceipt(BaseModel):
    scene_id: str = Field(min_length=1)
    from_seconds: float = Field(ge=0, allow_inf_nan=False)
    to_seconds: float = Field(ge=0, allow_inf_nan=False)


class VideoRevisionSceneReceipt(BaseModel):
    added: list[str] = []
    removed: list[str] = []
    moved: list[VideoRevisionMovedSceneReceipt] = []


class VideoRevisionAddedClipReceipt(BaseModel):
    clip_id: str = Field(min_length=1)
    kind: str = Field(min_length=1)


class VideoRevisionUpdatedClipReceipt(BaseModel):
    clip_id: str = Field(min_length=1)
    changes: list[
        Literal["range", "object", "animations", "scene_id", "source", "linked_group_id"]
    ] = Field(min_length=1)


class VideoRevisionClipReceipt(BaseModel):
    added: list[VideoRevisionAddedClipReceipt] = []
    removed: list[str] = []
    updated: list[VideoRevisionUpdatedClipReceipt] = []


class VideoRevisionReceipt(BaseModel):
    kind: Literal["video_revision"] = "video_revision"
    version: int = Field(ge=1)
    settings: list[str] = []
    scenes: VideoRevisionSceneReceipt
    clips: VideoRevisionClipReceipt
    transitions_changed: bool


class AudioCandidateReceipt(BaseModel):
    member_index: int = Field(ge=0)
    ordinal: int = Field(ge=1)
    title: str = Field(min_length=1)
    duration_seconds: float = Field(gt=0, allow_inf_nan=False)


class MusicSearchReceipt(BaseModel):
    kind: Literal["music_search"] = "music_search"
    candidate_set_id: str = Field(min_length=1)
    topic: str = Field(min_length=1)
    members: list[AudioCandidateReceipt] = Field(min_length=1)


class MusicSelectionReceipt(BaseModel):
    kind: Literal["music_selection"] = "music_selection"
    candidate_set_id: str = Field(min_length=1)
    member_index: int = Field(ge=0)
    music_id: str = Field(min_length=1)
    title: str = Field(min_length=1)
    duration_seconds: float = Field(gt=0, allow_inf_nan=False)


class VoiceSearchReceipt(BaseModel):
    kind: Literal["voice_search"] = "voice_search"
    candidate_set_id: str = Field(min_length=1)
    topic: str = Field(min_length=1)
    members: list[AudioCandidateReceipt] = Field(min_length=1)


class VoiceSelectionReceipt(BaseModel):
    kind: Literal["voice_selection"] = "voice_selection"
    candidate_set_id: str = Field(min_length=1)
    member_index: int = Field(ge=0)
    voice_id: str = Field(min_length=1)
    provider_voice_id: str = Field(min_length=1)
    title: str = Field(min_length=1)
    duration_seconds: float = Field(gt=0, allow_inf_nan=False)


ActivityReceipt = (
    VideoRevisionReceipt
    | MusicSearchReceipt
    | MusicSelectionReceipt
    | VoiceSearchReceipt
    | VoiceSelectionReceipt
    | SkillReadReceipt
    | SourceFramesReceipt
    | PreviewReceipt
)


def video_revision_receipt(
    read: Mapping[str, Any]
) -> VideoRevisionReceipt | None:
    """Project the system delta, dropping raw before/after values and code."""
    change_set = read.get("change_set")
    if not isinstance(change_set, Mapping):
        return None
    try:
        return VideoRevisionReceipt(
            version=read["version"],
            settings=sorted((change_set.get("settings") or {}).keys()),
            scenes=VideoRevisionSceneReceipt.model_validate(change_set.get("scenes") or {}),
            clips=VideoRevisionClipReceipt.model_validate(change_set.get("clips") or {}),
            transitions_changed="transitions" in change_set,
        )
    except (KeyError, TypeError, ValueError, AttributeError):
        return None


def music_search_receipt(facts: Mapping[str, Any]) -> MusicSearchReceipt | None:
    try:
        return MusicSearchReceipt.model_validate(facts)
    except (TypeError, ValueError):
        return None


def music_selection_receipt(
    facts: Mapping[str, Any], *, candidate_set_id: Any, member_index: int
) -> MusicSelectionReceipt | None:
    try:
        return MusicSelectionReceipt.model_validate({
            **facts,
            "candidate_set_id": str(candidate_set_id),
            "member_index": member_index,
        })
    except (TypeError, ValueError):
        return None


def voice_search_receipt(facts: Mapping[str, Any]) -> VoiceSearchReceipt | None:
    try:
        return VoiceSearchReceipt.model_validate(facts)
    except (TypeError, ValueError):
        return None


def voice_selection_receipt(
    facts: Mapping[str, Any], *, candidate_set_id: Any, member_index: int
) -> VoiceSelectionReceipt | None:
    try:
        return VoiceSelectionReceipt.model_validate({
            **facts,
            "candidate_set_id": str(candidate_set_id),
            "member_index": member_index,
        })
    except (TypeError, ValueError):
        return None


__all__ = [
    "ActivityReceipt",
    "MusicSearchReceipt",
    "MusicSelectionReceipt",
    "VideoRevisionReceipt",
    "VoiceSearchReceipt",
    "VoiceSelectionReceipt",
    "music_search_receipt",
    "music_selection_receipt",
    "video_revision_receipt",
    "voice_search_receipt",
    "voice_selection_receipt",
]
