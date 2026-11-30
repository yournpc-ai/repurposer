"""Layer 0 pure contracts for the four trace-driven reliability root fixes:

1. ``create_video`` synthesizes ``FirstShot`` narration via the same real TTS
   pipeline & unified ``voice_id`` as ``MotionBlockShot`` (with clean offline
   fallback when synthesis returns ``pending``).
2. Same-batch ``turn._batch_commit`` read-head forwarding covers
   ``inspect_timeline`` and ``inspect_clip`` (never rewinding
   ``turn._inspected_version``), and ``preview_range`` ``pending_media`` errors
   name the exact unready ``clip_id[kind]`` entries.
3. Domain-layer ``quiet_interim`` whitelist on ``PLAN_READ_TOOLS`` and
   ``read_conversation_context`` leaves only ``export_video`` able to emit
   mid-turn milestone prose while keeping ``ChatTool.quiet_interim`` kernel
   default ``False``.
4. Schema-directed object normalization in ``app.agents.arguments`` converts
   stringified JSON objects and empty strings at strictly-object schema nodes
   (preserving string-accepting unions and nullable semantics).
"""

from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from pydantic import BaseModel

from app.agents.arguments import normalize_numeric_arguments
from app.agents.tool_loop import ChatTool
from app.chat import editor, editor_create
from app.chat.conversation_context import conversation_context_tool
from app.chat.editor import (
    ClipArgs,
    InspectTimelineArgs,
    InsertVisualComponentArgs,
    PreviewRangeArgs,
    execute_editor,
)
from app.chat.editor_create import CreateVideoArgs, FirstShot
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


# ── Fix 1: FirstShot narration unified synthesis ───────────────────────────


class _FakeCreateDb:
    def __init__(self, opening):
        self._opening = opening

    async def get(self, model, pk):
        if model.__name__ == "Message" and pk == self._opening.id:
            return self._opening
        return None

    async def execute(self, *_args, **_kwargs):
        return None

    async def scalar(self, *_args, **_kwargs):
        return None

    async def scalars(self, *_args, **_kwargs):
        return SimpleNamespace(all=lambda: [])

    async def flush(self):
        return None


def _make_create_turn(owner_id, project_id, opening_id, conv_id):
    return SimpleNamespace(
        owner_id=owner_id,
        project_id=project_id,
        turn_id=opening_id,
        conversation_id=conv_id,
        project=SimpleNamespace(
            id=project_id,
            user_id=owner_id,
            owner_id=owner_id,
            pending_brief=None,
            meta={},
        ),
        user_message=SimpleNamespace(id=opening_id),
        conversation=SimpleNamespace(id=conv_id, context={}),
        text="做一个带英文旁白的产品片",
        explicit_skill=None,
        skill=None,
    )


@pytest.mark.asyncio
async def test_create_video_first_shot_narration_synthesizes_real_audio_and_captions(monkeypatch):
    owner_id = uuid4()
    project_id = uuid4()
    opening_id = uuid4()
    conv_id = uuid4()
    audio_snap_id = uuid4()
    audio_digest = "a" * 64
    opening = SimpleNamespace(
        id=opening_id,
        role="user",
        conversation_id=conv_id,
        turn_state="in_flight",
        content="做一个带英文旁白的产品片",
        intent={},
    )
    db = _FakeCreateDb(opening)
    turn = _make_create_turn(owner_id, project_id, opening_id, conv_id)

    voice_calls: list[str] = []

    async def fake_resolve_voice_id(_db, *, voice_ref, owner_id, increment_use=False):
        voice_calls.append(voice_ref)
        return f"provider::{voice_ref}", None

    prep_calls: list[dict] = []

    async def fake_prepare_narration(_db, *, project, text, provider_voice_id, language, execution_id, scene_id):
        prep_calls.append({
            "text": text,
            "voice_id": provider_voice_id,
            "language": language,
            "scene_id": scene_id,
        })
        snap = SimpleNamespace(
            id=audio_snap_id,
            digest=audio_digest,
            duration_ticks=5_100_000,  # 5.1s at 1e6 source timebase
        )
        return {
            "mode": "prepared",
            "snapshot": snap,
            "duration_s": 5.1,
            "cues": [
                {"text": "Private IP deserves auditable pricing,", "time_begin": 0.0, "time_end": 2600.0},
                {"text": "not guesswork in a spreadsheet.", "time_begin": 2600.0, "time_end": 5100.0},
            ],
            "alignment_payload": None,
            "word_count": 10,
            "text_digest": "d" * 64,
        }

    saved_contents: list[dict] = []

    async def fake_apply_edits(_db, *, owner_id, origin_project_id, name, content, request_id, skill_provenance=None):
        saved_contents.append(content)
        comp = SimpleNamespace(id=uuid4(), name=name)
        ver = SimpleNamespace(
            id=uuid4(),
            composition_id=comp.id,
            version=1,
            settings=content["settings"],
            scenes=content["scenes"],
            timeline=content["timeline"],
            content=content,
            content_digest="f" * 64,
        )
        return comp, ver, True

    monkeypatch.setattr("app.pipeline.voices.resolve_voice_id", fake_resolve_voice_id)
    monkeypatch.setattr("app.tools.video.components.component_bake_supported", lambda: True)
    monkeypatch.setattr("app.tools.video.components.validate_component_project", AsyncMock())
    monkeypatch.setattr(editor_create, "_prepare_motion_block_narration", fake_prepare_narration)
    monkeypatch.setattr(editor_create, "apply_composition_edits", fake_apply_edits)
    monkeypatch.setattr("app.chat.service._lock_turn_for_transcript_write", AsyncMock(return_value=opening))
    monkeypatch.setattr(editor_create, "check_creation_sources", AsyncMock())
    monkeypatch.setattr(editor_create, "current_call_id", lambda: "call_create_1")
    monkeypatch.setattr(
        "app.editing.service.video_version_read",
        AsyncMock(return_value={"version": 1, "composition_id": str(uuid4())}),
    )

    args = CreateVideoArgs(
        name="OxValue Brand Film",
        voice_id="founder_en",
        narration_language="en",
        shots=[
            FirstShot(
                visual_component={"code": "export default () => <svg/>"},
                duration_seconds=3.5,
                narration="Private IP deserves auditable pricing, not guesswork in a spreadsheet.",
                narration_language="en",
            )
        ],
    )
    receipt = await editor_create.create_video(db, turn, args)

    # 1. Unified voice_id resolved once and passed to TTS synthesis
    assert voice_calls == ["founder_en"]
    assert len(prep_calls) == 1
    assert prep_calls[0]["voice_id"] == "provider::founder_en"
    assert prep_calls[0]["language"] == "en"
    assert prep_calls[0]["scene_id"] == "scene_1"

    # 2. Saved timeline has real AudioObject clip (NO dead SpeechObject placeholder!)
    assert len(saved_contents) == 1
    saved = CompositionContent.model_validate(saved_contents[0])
    all_clips = [c for t in saved.timeline.tracks for c in t.clips]
    assert not any(c.object.kind == "speech" for c in all_clips)
    vo_clips = [c for c in all_clips if c.clip_id == "clp_vo_scene_1"]
    assert len(vo_clips) == 1
    assert vo_clips[0].object.kind == "audio"
    assert vo_clips[0].source is not None and vo_clips[0].source.snapshot_id == audio_snap_id
    assert any(b.snapshot_id == audio_snap_id for b in saved.sources)

    # 3. Un-sourced scene duration auto-expanded to fit measured 5.1s speech + 0.45s tail
    scene_1 = saved.scenes[0]
    assert scene_1.range.end / saved.settings.timebase == pytest.approx(5.55, abs=0.05)

    # 4. Aligned captions flushed onto trk_caption and spoken_phrases exposed in receipt
    cap_track = next((t for t in saved.timeline.tracks if t.role == "caption"), None)
    assert cap_track is not None and len(cap_track.clips) == 2
    assert all(
        c.object.kind == "text"
        and c.object.caption is not None
        and c.object.caption.snapshot_id == audio_snap_id
        for c in cap_track.clips
    )
    vo_receipt = next(c for c in receipt["narration_clips"] if c["clip_id"] == "clp_vo_scene_1")
    assert len(vo_receipt["spoken_phrases"]) == 2


@pytest.mark.asyncio
async def test_create_video_first_shot_narration_pending_fallback_propagates_unified_voice_id(monkeypatch):
    owner_id = uuid4()
    project_id = uuid4()
    opening_id = uuid4()
    conv_id = uuid4()
    opening = SimpleNamespace(
        id=opening_id,
        role="user",
        conversation_id=conv_id,
        turn_state="in_flight",
        content="做一个带英文旁白的产品片",
        intent={},
    )
    db = _FakeCreateDb(opening)
    turn = _make_create_turn(owner_id, project_id, opening_id, conv_id)

    async def fake_resolve_voice_id(_db, *, voice_ref, owner_id, increment_use=False):
        return f"provider::{voice_ref}", None

    async def fake_prepare_pending(_db, **_kwargs):
        return {"mode": "pending"}

    saved_contents: list[dict] = []

    async def fake_apply_edits(_db, *, owner_id, origin_project_id, name, content, request_id, skill_provenance=None):
        saved_contents.append(content)
        comp = SimpleNamespace(id=uuid4(), name=name)
        ver = SimpleNamespace(
            id=uuid4(),
            composition_id=comp.id,
            version=1,
            settings=content["settings"],
            scenes=content["scenes"],
            timeline=content["timeline"],
            content=content,
            content_digest="f" * 64,
        )
        return comp, ver, True

    monkeypatch.setattr("app.pipeline.voices.resolve_voice_id", fake_resolve_voice_id)
    monkeypatch.setattr("app.tools.video.components.component_bake_supported", lambda: True)
    monkeypatch.setattr("app.tools.video.components.validate_component_project", AsyncMock())
    monkeypatch.setattr(editor_create, "_prepare_motion_block_narration", fake_prepare_pending)
    monkeypatch.setattr(editor_create, "apply_composition_edits", fake_apply_edits)
    monkeypatch.setattr("app.chat.service._lock_turn_for_transcript_write", AsyncMock(return_value=opening))
    monkeypatch.setattr(editor_create, "check_creation_sources", AsyncMock())
    monkeypatch.setattr(editor_create, "current_call_id", lambda: "call_create_2")
    monkeypatch.setattr(
        "app.editing.service.video_version_read",
        AsyncMock(return_value={"version": 1, "composition_id": str(uuid4())}),
    )

    args = CreateVideoArgs(
        name="Offline Fallback Film",
        voice_id="founder_en",
        narration_language="en",
        shots=[
            FirstShot(
                visual_component={"code": "export default () => <svg/>"},
                duration_seconds=4.0,
                narration="Offline test narration.",
                narration_language="en",
            )
        ],
    )
    await editor_create.create_video(db, turn, args)

    saved = CompositionContent.model_validate(saved_contents[0])
    speech_clips = [c for t in saved.timeline.tracks for c in t.clips if c.object.kind == "speech"]
    assert len(speech_clips) == 1
    assert speech_clips[0].object.voice_id == "provider::founder_en"
    assert speech_clips[0].object.language == "en"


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
        PreviewRangeArgs(start_seconds=0.0, end_seconds=4.0),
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
                    {"clip_id": "clp_img_2", "kind": "image-generation"},
                ],
            },
        }

    monkeypatch.setattr(editor, "AsyncSessionLocal", lambda: _DummySessionCtx())
    monkeypatch.setattr(editor, "get_video_version", fake_get_video_version)
    monkeypatch.setattr(
        "app.editing.service.video_version_read",
        AsyncMock(return_value={"version": 1, "composition_id": str(comp_id)}),
    )
    monkeypatch.setattr("app.tools.video.preview.prepare_saved_video_scrub", fake_prepare_scrub)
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
    assert "clp_img_2[image-generation]" in obs.text


# ── Fix 3: Domain quiet_interim whitelist ──────────────────────────────────


def test_plan_read_tools_and_conversation_context_enforce_quiet_interim_whitelist():
    non_terminal = [t for t in PLAN_READ_TOOLS if not t.terminal]
    unmuted = {t.name for t in non_terminal if not t.quiet_interim}
    assert unmuted == {"export_video"}

    by_name = {t.name: t for t in PLAN_READ_TOOLS}
    for must_be_quiet in (
        "align_recording",
        "review_video",
        "search_sfx",
        "import_sfx",
        "show_music_candidates",
        "select_music",
        "show_voice_candidates",
        "select_voice",
        "show_video_presets",
        "select_video_preset",
        "get_understanding",
        "get_asset",
        "list_project_media",
        "get_video_version",
        "inspect_timeline",
        "inspect_clip",
        "preview_range",
        "create_video",
        "update_visual_component",
    ):
        assert by_name[must_be_quiet].quiet_interim is True

    assert conversation_context_tool().quiet_interim is True

    # ToolLoopAgent kernel default remains quiet_interim=False for non-chat callers
    generic = ChatTool(name="generic_probe", description="probe", params_model=None)
    assert generic.quiet_interim is False


# ── Fix 4: Schema-directed object normalization ────────────────────────────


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

    # 2. JSON-encoded props_schema string & real InsertVisualComponentArgs wire shape
    vis_schema = InsertVisualComponentArgs.model_json_schema()
    vis_raw = {
        "items": [
            {
                "code": "export default () => <svg/>",
                "start_seconds": "0",
                "end_seconds": "4",
                "props": '{"headline": "Built to be questioned"}',
                "props_schema": "",
            }
        ]
    }
    vis_norm, vis_changes = normalize_numeric_arguments(vis_raw, vis_schema)
    vis_valid = InsertVisualComponentArgs.model_validate(vis_norm)
    assert vis_valid.items is not None
    assert vis_valid.items[0].props == {"headline": "Built to be questioned"}
    assert vis_valid.items[0].props_schema is None
    assert any(c["path"] == ["items", 0, "props"] for c in vis_changes)
    assert any(c["path"] == ["items", 0, "props_schema"] for c in vis_changes)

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
