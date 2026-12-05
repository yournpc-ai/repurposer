"""Contracts for same-batch inspection, preview readiness and structured tool arguments."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from pydantic import BaseModel

from app.agents.arguments import normalize_numeric_arguments
from app.agents.tool_loop import ChatTool
from app.chat import editor
from app.chat.conversation_context import conversation_context_tool
from app.chat.editor import (
    ClipArgs,
    InspectTimelineArgs,
    PreviewRangeArgs,
    execute_editor,
)
from app.chat.turn_tools import PLAN_READ_TOOLS
from app.editing.schemas import (
    CompositionContent,
    LayoutBox,
    Scene,
    TextObject,
    TextStyle,
    TimeRange,
    Track,
    VersionSettings,
)


# ── Fix 2: Same-batch read-head forwarding & preview pending_media details ─


def _sample_content() -> CompositionContent:
    return CompositionContent(
        settings=VersionSettings(width=1920, height=1080),
        scenes=[Scene(scene_id="scene_1", range=TimeRange(start=0, end=240000))],
        timeline={
            "tracks": [
                Track(
                    track_id="trk_main",
                    kind="visual",
                    role="main",
                    order=0,
                    clips=[
                        {
                            "clip_id": "clp_1",
                            "range": {"start": 0, "end": 240000},
                            "scene_id": "scene_1",
                            "object": TextObject(
                                kind="text",
                                object_id="obj_1",
                                text="Hello",
                                layout=LayoutBox(x=0, y=0, width=1920, height=1080),
                                style=TextStyle(font_size=48, color="#ffffff"),
                            ),
                        }
                    ],
                )
            ]
        },
    )


class _DummySessionCtx:
    async def __aenter__(self):
        return self

    async def __aexit__(self, *_exc):
        return False

    async def close(self):
        return None


@pytest.mark.asyncio
async def test_same_batch_inspect_clip_and_timeline_advance_to_batch_commit_head(monkeypatch):
    owner_id = uuid4()
    project_id = uuid4()
    v19_id = uuid4()
    v20_id = uuid4()
    comp_id = uuid4()
    digest_v19 = "e" * 64
    digest_v20 = "f" * 64
    content = _sample_content()
    raw_content = content.model_dump(mode="json")

    seen_bases: list = []

    async def fake_get_video_version(_db, *, owner_id, version_id=None, **_kwargs):
        seen_bases.append(version_id)
        vid = version_id or v19_id
        comp = SimpleNamespace(id=comp_id, name="Demo", origin_project_id=project_id)
        ver = SimpleNamespace(
            id=vid,
            composition_id=comp_id,
            version=20 if vid == v20_id else 19,
            schema_version=raw_content["schema_version"],
            settings=raw_content["settings"],
            scenes=raw_content["scenes"],
            timeline=raw_content["timeline"],
            sources=raw_content["sources"],
            creative_state=raw_content.get("creative_state"),
            content=raw_content,
            content_digest=digest_v20 if vid == v20_id else digest_v19,
        )
        return comp, ver

    monkeypatch.setattr(editor, "AsyncSessionLocal", lambda: _DummySessionCtx())
    monkeypatch.setattr(editor, "get_video_version", fake_get_video_version)
    monkeypatch.setattr(editor, "current_group_id", lambda: "grp_35")

    base_v19 = {
        "composition_id": str(comp_id),
        "composition_version_id": str(v19_id),
        "content_digest": digest_v19,
    }
    base_v20 = {
        "composition_id": str(comp_id),
        "composition_version_id": str(v20_id),
        "content_digest": digest_v20,
    }
    turn = SimpleNamespace(
        owner_id=owner_id,
        project_id=project_id,
        project=SimpleNamespace(id=project_id, user_id=owner_id),
        conversation=SimpleNamespace(id=uuid4(), context={}),
        text="检查一下",
        _video_base_ref=base_v19,
        _batch_commit=("grp_35", base_v20, set()),
        _inspected_version=str(v20_id),
    )

    obs_clip = await execute_editor(turn, "inspect_clip", ClipArgs(clip_id="clp_1"))
    assert obs_clip.ok, obs_clip.text
    assert seen_bases[-1] == v20_id
    assert turn._inspected_version == str(v20_id)

    obs_tl = await execute_editor(turn, "inspect_timeline", InspectTimelineArgs())
    assert obs_tl.ok, obs_tl.text
    assert seen_bases[-1] == v20_id
    assert turn._inspected_version == str(v20_id)

    # A different native call group MUST NOT reuse a stale _batch_commit from grp_35
    monkeypatch.setattr(editor, "current_group_id", lambda: "grp_36")
    obs_other = await execute_editor(turn, "inspect_clip", ClipArgs(clip_id="clp_1"))
    assert obs_other.ok, obs_other.text
    assert seen_bases[-1] == v19_id
    assert turn._inspected_version == str(v19_id)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "args",
    [
        PreviewRangeArgs(),
        PreviewRangeArgs(
            ranges=[
                {"start_seconds": 0.0, "end_seconds": 2.0},
                {"start_seconds": 2.0, "end_seconds": 4.0},
            ]
        ),
    ],
)
async def test_preview_range_pending_media_error_names_unready_clips(monkeypatch, args):
    owner_id = uuid4()
    project_id = uuid4()
    v1_id = uuid4()
    comp_id = uuid4()
    digest_v1 = "e" * 64
    content = _sample_content()
    raw_content = content.model_dump(mode="json")

    async def fake_get_video_version(_db, **_kwargs):
        comp = SimpleNamespace(id=comp_id, name="Demo", origin_project_id=project_id)
        ver = SimpleNamespace(
            id=v1_id,
            composition_id=comp_id,
            version=1,
            schema_version=raw_content["schema_version"],
            settings=raw_content["settings"],
            scenes=raw_content["scenes"],
            timeline=raw_content["timeline"],
            sources=raw_content["sources"],
            creative_state=raw_content.get("creative_state"),
            content=raw_content,
            content_digest=digest_v1,
        )
        return comp, ver

    async def fake_prepare_scrub(_db, read_base, **_kwargs):
        return {
            **read_base,
            "video_preview": {
                "status": "pending_media",
                "pending": [
                    {"clip_id": "clp_speech_scene_1", "kind": "speech"},
                    {"clip_id": "clp_speech_scene_2", "kind": "speech"},
                ],
            },
        }

    monkeypatch.setattr(editor, "AsyncSessionLocal", lambda: _DummySessionCtx())
    monkeypatch.setattr(editor, "get_video_version", fake_get_video_version)
    monkeypatch.setattr(
        "app.editing.service.video_version_read",
        AsyncMock(return_value={"version": 1, "composition_id": str(comp_id)}),
    )
    monkeypatch.setattr("app.tools.video.preview.enrich_video_scrub", fake_prepare_scrub)
    monkeypatch.setattr(editor, "current_group_id", lambda: "grp_preview")

    turn = SimpleNamespace(
        owner_id=owner_id,
        project_id=project_id,
        project=SimpleNamespace(id=project_id, user_id=owner_id),
        conversation=SimpleNamespace(id=uuid4(), context={}),
        text="看下预览",
        _video_base_ref={
            "composition_id": str(comp_id),
            "composition_version_id": str(v1_id),
            "content_digest": digest_v1,
        },
    )

    obs = await execute_editor(turn, "preview_range", args)
    assert not obs.ok
    assert obs.text.startswith("pending_media")
    assert "clp_speech_scene_1[speech]" in obs.text
    assert "clp_speech_scene_2[speech]" in obs.text


# ── Schema-directed object normalization ────────────────────────────


def test_normalize_arguments_coerces_stringified_objects_and_respects_unions():
    class _Nested(BaseModel):
        width: int
        height: int

    class _RequiredObj(BaseModel):
        token: str

    class _SampleToolArgs(BaseModel):
        props: dict[str, object] = {}
        props_schema: dict[str, object] | None = None
        viewport: _Nested | None = None
        req_obj: _RequiredObj | None = None
        req_non_null: _RequiredObj
        flexible: str | dict[str, object] = ""

    schema = _SampleToolArgs.model_json_schema()

    # 1. Nullable dict "" -> None (preserves inference fallback), open dict "" -> {},
    #    JSON-encoded object strings -> parsed dict (with recursive numeric normalization),
    #    string-accepting union stays untouched!
    raw = {
        "props": "",
        "props_schema": "",
        "viewport": '{"width": "1440", "height": "900"}',
        "req_obj": "",
        "req_non_null": '{"token": "ok"}',
        "flexible": '{"kept_as_string": true}',
    }
    normalized, changes = normalize_numeric_arguments(raw, schema)
    validated = _SampleToolArgs.model_validate(normalized)
    assert validated.props == {}
    assert validated.props_schema is None
    assert validated.viewport is not None
    assert (validated.viewport.width, validated.viewport.height) == (1440, 900)
    assert validated.req_obj is None
    assert validated.req_non_null.token == "ok"
    assert validated.flexible == '{"kept_as_string": true}'
    changed_paths = [tuple(c["path"]) for c in changes]
    assert ("props",) in changed_paths
    assert ("props_schema",) in changed_paths
    assert ("viewport",) in changed_paths
    assert ("viewport", "width") in changed_paths
    assert ("flexible",) not in changed_paths

    # 3. Required non-nullable object with "", malformed JSON, and non-finite NaN stay untouched
    untouched_raw = {
        "props": "{bad json",
        "props_schema": '{"x": NaN}',
        "req_non_null": "",
    }
    untouched_norm, untouched_changes = normalize_numeric_arguments(untouched_raw, schema)
    assert untouched_norm["props"] == "{bad json"
    assert untouched_norm["props_schema"] == '{"x": NaN}'
    assert untouched_norm["req_non_null"] == ""
    assert untouched_changes == []
