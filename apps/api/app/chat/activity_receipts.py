"""Typed, user-safe evidence carried by settled Activity frames.

Full tool observations remain model-facing. This module selects only the
world facts Worked may display; source code, raw provider payloads, storage
internals and unverified judgments never enter the receipt sideband.
"""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal, cast

from pydantic import BaseModel, Field


VideoReviewIssueCode = Literal[
    "AUDIO_MISSING",
    "AUDIO_DECODE_FAILED",
    "AUDIO_SILENT",
    "AUDIO_QUIET",
    "AUDIO_CLIPPED",
]
_OUTPUT_ISSUE_CODES = frozenset({
    "AUDIO_MISSING",
    "AUDIO_DECODE_FAILED",
    "AUDIO_SILENT",
    "AUDIO_QUIET",
    "AUDIO_CLIPPED",
})


class SkillReadReceipt(BaseModel):
    """Successful package evidence reusable after a failed or settled turn."""

    kind: Literal["skill_read"] = "skill_read"
    package_identity: str = Field(min_length=1)
    skill_reference: dict[str, Any]
    owner_id: str | None = None
    reads: list[dict[str, Any]] = []
    preview_checks: list[dict[str, Any]] = []
    media_files: int = Field(ge=0)


class VideoReviewFrameReceipt(BaseModel):
    frame_id: str = Field(min_length=1)
    time_seconds: float = Field(ge=0, allow_inf_nan=False)


class VideoReviewFindingReceipt(BaseModel):
    kind: Literal["observed_issue", "aesthetic_suggestion"]
    frame_id: str = Field(min_length=1)
    observed: str = Field(min_length=1)


class VideoReviewScopeReceipt(BaseModel):
    actual_output_decoded: bool
    static_frames_checked: bool
    deterministic_output_checks: bool
    sampled_frame_signals_checked: bool
    audio_signal_checked: bool
    motion_and_transitions_checked: bool
    audio_and_av_sync_checked: bool


class VideoReviewReceipt(BaseModel):
    kind: Literal["video_review"] = "video_review"
    frames: list[VideoReviewFrameReceipt]
    findings: list[VideoReviewFindingReceipt]
    output_issue_codes: list[VideoReviewIssueCode]
    scope: VideoReviewScopeReceipt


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


class SfxSearchReceipt(BaseModel):
    kind: Literal["sfx_search"] = "sfx_search"
    candidate_set_id: str = Field(min_length=1)
    topic: str = Field(min_length=1)
    members: list[AudioCandidateReceipt] = Field(min_length=1)


class SfxImportReceipt(BaseModel):
    kind: Literal["sfx_import"] = "sfx_import"
    candidate_set_id: str = Field(min_length=1)
    member_index: int = Field(ge=0)
    asset_id: str = Field(min_length=1)
    snapshot_id: str = Field(min_length=1)
    snapshot_digest: str = Field(pattern=r"^[0-9a-f]{64}$")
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
    VideoReviewReceipt
    | VideoRevisionReceipt
    | SfxSearchReceipt
    | SfxImportReceipt
    | MusicSearchReceipt
    | MusicSelectionReceipt
    | VoiceSearchReceipt
    | VoiceSelectionReceipt
    | SkillReadReceipt
)


def video_review_receipt(report: Mapping[str, Any]) -> VideoReviewReceipt | None:
    """Select the current report's displayable facts; never invent a category.

    Empty findings mean no content findings in the sampled frames, not a
    review pass. Unknown output issue codes are ignored while the original
    report remains untouched. A malformed report simply has no Activity
    receipt; it must not change tool or Activity lifecycle semantics.
    """
    if not isinstance(report, Mapping):
        return None
    try:
        frames = [VideoReviewFrameReceipt.model_validate(frame) for frame in report["frames"]]
        findings = [
            VideoReviewFindingReceipt.model_validate(finding)
            for finding in report["findings"]
        ]
        scope = VideoReviewScopeReceipt.model_validate(report["scope"])
    except (KeyError, TypeError, ValueError):
        return None

    inspection = report.get("media_inspection") or {}
    raw_issues = inspection.get("issues", []) if isinstance(inspection, Mapping) else []
    output_issue_codes: list[VideoReviewIssueCode] = []
    if isinstance(raw_issues, list):
        for issue in raw_issues:
            if not isinstance(issue, Mapping):
                continue
            code = issue.get("code")
            if isinstance(code, str) and code in _OUTPUT_ISSUE_CODES:
                output_issue_codes.append(cast(VideoReviewIssueCode, code))

    return VideoReviewReceipt(
        frames=frames,
        findings=findings,
        output_issue_codes=output_issue_codes,
        scope=scope,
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


def sfx_search_receipt(facts: Mapping[str, Any]) -> SfxSearchReceipt | None:
    try:
        return SfxSearchReceipt.model_validate(facts)
    except (TypeError, ValueError):
        return None


def sfx_import_receipt(
    facts: Mapping[str, Any], *, candidate_set_id: Any, member_index: int
) -> SfxImportReceipt | None:
    try:
        return SfxImportReceipt.model_validate({
            **facts,
            "candidate_set_id": str(candidate_set_id),
            "member_index": member_index,
        })
    except (TypeError, ValueError):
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
    "SfxImportReceipt",
    "SfxSearchReceipt",
    "VideoReviewReceipt",
    "VideoRevisionReceipt",
    "VoiceSearchReceipt",
    "VoiceSelectionReceipt",
    "music_search_receipt",
    "music_selection_receipt",
    "sfx_import_receipt",
    "sfx_search_receipt",
    "video_review_receipt",
    "video_revision_receipt",
    "voice_search_receipt",
    "voice_selection_receipt",
]
