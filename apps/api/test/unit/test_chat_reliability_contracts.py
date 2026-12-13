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

    obs = await execute_editor(turn, "preview", args)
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


@pytest.mark.asyncio
async def test_insert_scene_program_upserts_in_place_and_isolates_layers(monkeypatch):
    from app.editing.schemas import (
        CompositionContent,
        ProgramObject,
        Timeline,
        Transition,
        VersionSettings,
    )
    from app.tools.video.programs import SceneProgramArgs

    async def fake_audit(args):
        return {
            "scene_id": args.scene_id,
            "module": f"authored-{args.kind}",
            "params": {"source": args.source},
            "sha256": "a" * 64,
        }

    monkeypatch.setattr(editor, "audited_program", fake_audit)
    content = CompositionContent(settings=VersionSettings(width=1920, height=1080), timeline=Timeline(tracks=[]))

    # 1. Create two adjacent main ProgramObject clips + transition
    first = await editor._stage_scene_program(
        content,
        SceneProgramArgs(start_seconds=0.0, end_seconds=4.0, kind="canvas2d", as_clip=True, source="export function render(){ /* v1 */ }"),
        "insert_scene_program",
        uuid4(),
        replay=False,
    )
    second = await editor._stage_scene_program(
        content,
        SceneProgramArgs(start_seconds=4.0, end_seconds=8.0, kind="canvas2d", as_clip=True, source="export function render(){ /* s2 */ }"),
        "insert_scene_program",
        uuid4(),
        replay=False,
    )
    content.timeline.transitions.append(
        Transition(transition_id="tr_1", from_clip_id=first["clip_id"], to_clip_id=second["clip_id"], kind="luma_fade", duration=18000)
    )

    # 2. Same layer + ±2f window without clip_id and without kind updates IN PLACE, preserving clip_id & transition
    updated = await editor._stage_scene_program(
        content,
        SceneProgramArgs(start_seconds=0.0, end_seconds=4.02, as_clip=True, source="export function render(){ /* v2 */ }"),
        "insert_scene_program",
        uuid4(),
        replay=False,
    )
    assert updated["updated_in_place"] is True
    assert updated["clip_id"] == first["clip_id"]
    assert updated["program_kind"] == "canvas2d"
    main_tracks = [t for t in content.timeline.tracks if t.kind == "visual" and t.role == "main"]
    assert len(main_tracks) == 1
    assert len(main_tracks[0].clips) == 2
    assert main_tracks[0].clips[0].object.source == "export function render(){ /* v2 */ }"
    assert content.timeline.transitions[0].from_clip_id == first["clip_id"]

    # 3. Foreground layer="above_main" on the exact same [0, 4.0] window MUST NOT overwrite main background
    fg = await editor._stage_scene_program(
        content,
        SceneProgramArgs(start_seconds=0.0, end_seconds=4.0, kind="svg", layer="above_main", source="export function render(){ /* fg */ }"),
        "insert_scene_program",
        uuid4(),
        replay=False,
    )
    assert fg.get("updated_in_place") is None
    assert fg["clip_id"] != first["clip_id"]
    assert main_tracks[0].clips[0].object.source == "export function render(){ /* v2 */ }"

    # 4. Explicit clip_id updates the foreground overlay in place
    fg_v2 = await editor._stage_scene_program(
        content,
        SceneProgramArgs(clip_id=fg["clip_id"], source="export function render(){ /* fg_v2 */ }"),
        "insert_scene_program",
        uuid4(),
        replay=False,
    )
    assert fg_v2["updated_in_place"] is True
    assert fg_v2["clip_id"] == fg["clip_id"]
    assert fg_v2["program_kind"] == "svg"
    overlay_clips = [c for t in content.timeline.tracks if t.role == "overlay" for c in t.clips if isinstance(c.object, ProgramObject)]
    assert len(overlay_clips) == 1 and overlay_clips[0].object.source == "export function render(){ /* fg_v2 */ }"


@pytest.mark.asyncio
async def test_capture_fake_ip_allowed_only_under_explicit_proxy_for_public_hosts(monkeypatch):
    import socket
    from app.tools.research import capture

    def _fake_getaddrinfo(ip_str):
        def _resolve(host, _port, type=0):
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip_str, 0))]
        return _resolve

    for var in ("HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setattr(capture, "getproxies", lambda: {})

    # 1. Direct connect (no proxy): 198.18.1.212 MUST be blocked
    monkeypatch.setattr(socket, "getaddrinfo", _fake_getaddrinfo("198.18.1.212"))
    with pytest.raises(capture.CaptureBlocked, match="internal address"):
        await capture._resolve_verified_ips("linear.app")

    # 2. Explicit proxy configured (env or OS system proxy): public hostname -> 198.18.1.212 allowed
    monkeypatch.setattr(capture, "getproxies", lambda: {"https": "http://127.0.0.1:7890"})
    assert await capture._resolve_verified_ips("linear.app") == ["198.18.1.212"]

    # 3. Literal IP 198.18.1.212 STILL blocked even under proxy
    with pytest.raises(capture.CaptureBlocked, match="internal address"):
        await capture._resolve_verified_ips("198.18.1.212")

    # 4. Internal hostnames and private/loopback DNS answers STILL blocked under proxy
    with pytest.raises(capture.CaptureBlocked, match="internal host"):
        await capture._resolve_verified_ips("localhost")
    monkeypatch.setattr(socket, "getaddrinfo", _fake_getaddrinfo("127.0.0.1"))
    with pytest.raises(capture.CaptureBlocked, match="internal address"):
        await capture._resolve_verified_ips("evil.example")
    monkeypatch.setattr(socket, "getaddrinfo", _fake_getaddrinfo("10.0.0.5"))
    with pytest.raises(capture.CaptureBlocked, match="internal address"):
        await capture._resolve_verified_ips("evil.example")


@pytest.mark.asyncio
async def test_policy_proxy_chains_upstream_http_proxy_after_ssrf_check(monkeypatch):
    import asyncio
    import socket
    from app.tools.research import capture

    seen_connect: list[bytes] = []

    async def _fake_upstream(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            head = await reader.readuntil(b"\r\n\r\n")
            seen_connect.append(head)
            writer.write(b"HTTP/1.1 200 Connection Established\r\n\r\n")
            await writer.drain()
            payload = await reader.read(64)
            writer.write(b"echo:" + payload)
            await writer.drain()
        finally:
            writer.close()

    upstream_server = await asyncio.start_server(_fake_upstream, "127.0.0.1", 0)
    upstream_port = upstream_server.sockets[0].getsockname()[1]
    try:
        monkeypatch.setattr(
            capture,
            "getproxies",
            lambda: {"https": f"http://127.0.0.1:{upstream_port}"},
        )
        monkeypatch.setattr(capture, "proxy_bypass", lambda _host: False)
        monkeypatch.setattr(
            socket,
            "getaddrinfo",
            lambda host, _port, type=0: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 0))],
        )

        proxy = capture._PolicyProxy(max_requests=10, max_bytes=1024 * 1024)

        # SSRF still blocks internal hosts BEFORE touching upstream proxy
        with pytest.raises(capture.CaptureBlocked, match="internal host"):
            await proxy._dial("localhost", 443)
        assert seen_connect == []

        # Public host chains via HTTP CONNECT through upstream proxy
        r, w = await proxy._dial("polymarket.com", 443)
        try:
            w.write(b"hello")
            await w.drain()
            assert await r.read(32) == b"echo:hello"
        finally:
            w.close()
        assert len(seen_connect) == 1
        assert seen_connect[0].startswith(b"CONNECT polymarket.com:443 HTTP/1.1\r\n")
    finally:
        upstream_server.close()
        await upstream_server.wait_closed()


@pytest.mark.asyncio
async def test_batched_params_validation_trips_per_tool_breaker():
    from copy import copy
    from app.agents.tool_loop import ChatTool, ToolObservation
    from app.chat.intent import intent_router
    from app.chat.turn_tools import video_rejection_stop
    from app.providers.llm.base import ToolCall, ToolGeneration

    class _StrictArgs(BaseModel):
        required_field: str

    class _OtherArgs(BaseModel):
        pass

    class _Client:
        capabilities = SimpleNamespace(supports_native_tools=True)

        def __init__(self):
            self.step = 0

        async def generate_with_tools(self, **_kwargs):
            self.step += 1
            if self.step <= 2:
                return ToolGeneration(content="", tool_calls=[
                    ToolCall(id=f"b_{self.step}", name="strict_tool", arguments={}),
                    ToolCall(id=f"o_{self.step}", name="other_tool", arguments={}),
                ])
            return ToolGeneration(content="Wrapped up cleanly.", tool_calls=[])

    agent = copy(intent_router)
    agent.client = _Client()
    agent.tools = [
        ChatTool(name="strict_tool", description="Strict", params_model=_StrictArgs, terminal=False, batchable=True),
        ChatTool(name="other_tool", description="Other", params_model=_OtherArgs, terminal=False, batchable=True),
    ]
    agent.max_iterations = 6

    async def execute(_name, _params, _speech):
        return ToolObservation("ok", ok=True)

    result = await agent.call_loop(execute, should_stop_rejection=video_rejection_stop, message="Run batch")
    assert result.exhausted is False
    assert "Wrapped up cleanly" in result.prose
    assert [r.tool_name for r in result.rejections] == ["strict_tool", "strict_tool"]


def test_prompts_omit_conversation_language_override():
    import json
    from app.agents.tool_loop import ContextSnapshot
    from app.chat.intent import intent_router
    from app.chat.prompts import assemble_video_round

    assembly = assemble_video_round({
        "tools": intent_router.tools,
        "snapshot": ContextSnapshot("empty", resources=()),
        "user_text": "Crée une vidéo produit de 20 secondes",
    })
    ctx = json.loads(assembly.context)
    assert "reply_language_rule" not in ctx


def test_sfx_placement_preflight_allows_auditions_and_checks_entire_batch(monkeypatch):
    from app.chat.editor_media import _check_sfx_placements
    from app.editing import store
    from test.support.composition_fixtures import valid_content

    monkeypatch.setattr(store, "content_of", lambda version: version)
    audition = editor.GenerateSfxArgs(recipe_id="impact")
    peak = editor.GenerateSfxArgs(recipe_id="impact", align_peak_at_seconds=0)
    _check_sfx_placements([audition], None)
    with pytest.raises(ValueError, match="timeline is empty"):
        _check_sfx_placements([audition, peak], CompositionContent(settings={"width":1920,"height":1080}))
    _check_sfx_placements([audition, peak], valid_content())
    with pytest.raises(ValueError, match="composition end"):
        _check_sfx_placements([peak, editor.GenerateSfxArgs(recipe_id="impact", place_at_seconds=4)], valid_content())


@pytest.mark.asyncio
async def test_repeated_sfx_share_waveforms_without_losing_placements_or_variants(monkeypatch):
    from app.chat.editor_media import _prepare_sfx_batch, _sfx_spec
    from app.tools.video import sfx_synthesis

    preset = dict(recipe_id="type_soft_key")
    items = [
        editor.GenerateSfxArgs(**preset, place_at_seconds=0.1, gain_db=-14),
        editor.GenerateSfxArgs(**preset, seed=7, place_at_seconds=0.2),
        editor.GenerateSfxArgs(sfx_id="dsp_type_soft_key", align_peak_at_seconds=0.3, gain_db=-18),
        editor.GenerateSfxArgs(**preset, target_duration_ms=250, place_at_seconds=0.4),
        editor.GenerateSfxArgs(**preset),
    ]
    specs = [await _sfx_spec(item, None) for item in items]
    synth = AsyncMock(side_effect=lambda **kwargs: kwargs)
    monkeypatch.setattr(sfx_synthesis, "synthesize_project_sfx", synth)
    results = await _prepare_sfx_batch(uuid4(), uuid4(), items, specs)
    assert synth.await_count == 3
    assert len(results) == len(items)
    assert results[0] is results[2] is results[4]
    assert results[1]["seed"] == 7
    assert results[3]["tune"] == specs[3]["tune"]


@pytest.mark.asyncio
async def test_failed_sfx_batch_does_not_launch_more_synthesis(monkeypatch):
    from app.chat.editor_media import _prepare_sfx_batch, _sfx_spec
    from app.tools.video import sfx_synthesis

    items = [editor.GenerateSfxArgs(recipe_id="type_soft_key", seed=i) for i in range(10)]
    specs = [await _sfx_spec(item, None) for item in items]
    synth = AsyncMock(side_effect=sfx_synthesis.SfxSynthesisError("failed waveform"))
    monkeypatch.setattr(sfx_synthesis, "synthesize_project_sfx", synth)
    with pytest.raises(sfx_synthesis.SfxSynthesisError, match="failed waveform"):
        await _prepare_sfx_batch(uuid4(), uuid4(), items, specs)
    assert synth.await_count <= 4
