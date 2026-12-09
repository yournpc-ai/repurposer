"""Unit tests for unified structured logging, correlation context, and production turn-trace archiving."""

from __future__ import annotations

import asyncio
import io
import json
import logging
from uuid import uuid4

import pytest
import structlog

from app.metering import bind_conversation_turn
from app.observability import (
    bind_log_context,
    clear_log_context,
    configure_logging,
    get_log_context,
    new_request_id,
    scoped_log_context,
    trace_headers,
)
from app.providers.llm import turn_trace


def test_structured_json_logging_and_scoped_context(monkeypatch):
    clear_log_context()
    buf = io.StringIO()
    monkeypatch.setattr("sys.stdout", buf)
    configure_logging("api", log_format="json", log_level="INFO", force=True)

    req_id = new_request_id("req-abc_123")
    assert req_id == "req-abc_123"
    assert len(new_request_id(None)) == 12

    bind_log_context(request_id=req_id, user_id="u-1")
    with scoped_log_context(project_id="p-42", turn_id="t-99"):
        assert trace_headers() == {
            "X-Request-Id": "req-abc_123",
            "X-Project-Id": "p-42",
            "X-Turn-Id": "t-99",
        }
        assert trace_headers(job_id="j-7")["X-Job-Id"] == "j-7"
        structlog.get_logger("test.obs").info("video_step_ok", clips=5)
        logging.getLogger("test.stdlib").warning("stdlib_warning_seen")

    # Nested keys unbound, outer keys preserved
    ctx_after = get_log_context()
    assert ctx_after == {"request_id": "req-abc_123", "user_id": "u-1"}
    clear_log_context()

    lines = [json.loads(line) for line in buf.getvalue().splitlines() if line.strip()]
    assert len(lines) == 2
    first, second = lines
    assert first["service"] == "api"
    assert first["event"] == "video_step_ok"
    assert first["request_id"] == "req-abc_123"
    assert first["user_id"] == "u-1"
    assert first["project_id"] == "p-42"
    assert first["turn_id"] == "t-99"
    assert first["clips"] == 5
    assert second["service"] == "api"
    assert second["event"] == "stdlib_warning_seen"
    assert second["project_id"] == "p-42"


def test_bind_conversation_turn_propagates_log_context():
    clear_log_context()
    bind_log_context(request_id="req-outer")
    conv_id, turn_id, proj_id = uuid4(), uuid4(), uuid4()
    with bind_conversation_turn(conversation_id=conv_id, turn_id=turn_id, project_id=proj_id):
        ctx = get_log_context()
        assert ctx["request_id"] == "req-outer"
        assert ctx["conversation_id"] == str(conv_id)
        assert ctx["turn_id"] == str(turn_id)
        assert ctx["project_id"] == str(proj_id)
    assert get_log_context() == {"request_id": "req-outer"}
    clear_log_context()


@pytest.mark.asyncio
async def test_turn_trace_archives_redacted_jsonl_to_storage_without_local_file(monkeypatch):
    uploaded: list[tuple[str, bytes]] = []

    async def fake_upload(key: str, payload: bytes) -> None:
        uploaded.append((key, payload))

    monkeypatch.setattr(turn_trace, "_trace_path", lambda: None)
    monkeypatch.setattr(turn_trace, "_storage_archive_enabled", lambda: True)
    monkeypatch.setattr(turn_trace, "_upload_trace_bytes", fake_upload)

    conv_id, turn_id, proj_id = uuid4(), uuid4(), uuid4()
    with bind_conversation_turn(conversation_id=conv_id, turn_id=turn_id, project_id=proj_id):
        turn_trace.record_prompt_assembly(
            iteration=1,
            agent="video_editor",
            template_files=["video_editor.j2"],
            context_sources={"system": 1200},
            project_resources={"assets": 3},
            offered_tools=["preview", "export_video"],
        )
        turn_trace.record_tool_span(
            iteration=1,
            tool_call_id="tc_1",
            tool_name="preview",
            args_summary={
                "api_key": "sk-secret-must-redact",
                "signed_url": "https://bucket.example.com/a.mp4?X-Tos-Signature=deadbeef",
                "inline": "data:image/png;base64,AAAA",
            },
            duration_ms=420,
            ok=False,
            error={"message": "renderer timeout"},
        )
        turn_trace.finalize_turn_trace(outcome="completed", total_iterations=1, credits_delta=-12)

    # Flush scheduled fire-and-forget upload task
    if turn_trace._pending_uploads:
        await asyncio.gather(*list(turn_trace._pending_uploads))

    assert len(uploaded) == 1
    key, payload = uploaded[0]
    assert key.startswith("_traces/turns/")
    assert f"/{proj_id}/{turn_id}.jsonl" in key

    events = [json.loads(line) for line in payload.decode("utf-8").splitlines() if line.strip()]
    assert [e["event"] for e in events] == ["prompt_assembly", "tool_span", "turn_summary"]
    raw_text = payload.decode("utf-8")
    assert "sk-secret-must-redact" not in raw_text
    assert "deadbeef" not in raw_text
    assert events[-1]["tool_count"] == 1
    assert events[-1]["tool_errors"] == 1
    assert events[-1]["credits_delta"] == -12


def test_turn_trace_local_file_mode_unchanged(tmp_path, monkeypatch):
    trace_file = tmp_path / "wire.jsonl"
    monkeypatch.setattr(turn_trace, "_trace_path", lambda: trace_file)
    monkeypatch.setattr(turn_trace, "_storage_archive_enabled", lambda: False)

    conv_id, turn_id, proj_id = uuid4(), uuid4(), uuid4()
    with bind_conversation_turn(conversation_id=conv_id, turn_id=turn_id, project_id=proj_id):
        turn_trace.record_prompt_assembly(
            iteration=1,
            agent="video_editor",
            template_files=["video_editor.j2"],
            context_sources={"system": 500},
            project_resources={},
            offered_tools=["preview"],
        )
        turn_trace.finalize_turn_trace(outcome="completed", total_iterations=1)

    turn_jsonl = tmp_path / "turns" / str(conv_id) / f"{turn_id}.jsonl"
    summary_md = turn_jsonl.with_suffix(".summary.md")
    assert turn_jsonl.exists()
    assert summary_md.exists()
    assert f"# Turn {turn_id}" in summary_md.read_text(encoding="utf-8")


def test_wikimedia_fallback_queries_strip_filler_words():
    from app.providers.stock_media import _wikimedia_fallback_queries

    assert _wikimedia_fallback_queries("denim") == []
    assert _wikimedia_fallback_queries("denim jeans") == []
    fallbacks = _wikimedia_fallback_queries("denim fabric jeans close up texture detail")
    assert fallbacks[0] == "denim fabric"
    assert "denim" in fallbacks
    assert "close" not in " ".join(fallbacks)


def test_review_video_preview_contract_has_version_id():
    from pathlib import Path

    seats_src = Path("/Users/sylas/repurposer/apps/api/app/chat/video_turn_seats.py").read_text(encoding="utf-8")
    editor_src = Path("/Users/sylas/repurposer/apps/api/app/chat/editor.py").read_text(encoding="utf-8")
    assert '"version_id": str(version_id),' in seats_src
    assert 'before.get("version_id") or before.get("composition_version_id")' in editor_src


@pytest.mark.asyncio
async def test_track_insert_source_accepts_burst_source_item():
    from types import SimpleNamespace
    from app.chat.editor import BurstSourceItem, _track_insert_source

    sid = uuid4()
    owner_id = uuid4()
    proj_id = uuid4()
    snap = SimpleNamespace(
        id=sid, owner_id=owner_id, origin_project_id=proj_id, kind="video", storage_key="k", duration_ticks=3600
    )

    class _FakeDB:
        async def get(self, _model, _id):
            return snap

    item = BurstSourceItem(source_id=sid, source_start_seconds=0.5)
    got = await _track_insert_source(_FakeDB(), SimpleNamespace(id=proj_id, user_id=owner_id), item, {})
    assert got is snap


def test_brand_profile_agent_uses_streaming_transport():
    from app.tools.video.brand_agent import brand_profile_agent

    assert brand_profile_agent.stream is True
    assert brand_profile_agent.timeout_s == 180


def test_import_stock_media_args_supports_single_and_batch():
    from pydantic import ValidationError
    from app.models.schemas import ImportStockMediaArgs

    cid = uuid4()
    single = ImportStockMediaArgs(candidate_set_id=cid, member_index=2)
    assert single.member_index == 2 and single.member_indices is None

    batch = ImportStockMediaArgs(candidate_set_id=cid, member_indices=[0, 2, 5])
    assert batch.member_index is None and batch.member_indices == [0, 2, 5]

    with pytest.raises(ValidationError):
        ImportStockMediaArgs(candidate_set_id=cid)
    with pytest.raises(ValidationError):
        ImportStockMediaArgs(candidate_set_id=cid, member_index=0, member_indices=[1])
    with pytest.raises(ValidationError):
        ImportStockMediaArgs(candidate_set_id=cid, member_indices=[-1])


@pytest.mark.asyncio
async def test_insert_visual_video_defaults_source_window_when_omitted():
    from types import SimpleNamespace
    from app.chat.editor import InsertVisualArgs, _track_item_ops
    from app.editing.schemas import CompositionContent, VersionSettings
    from app.editing.timing import SOURCE_TIMEBASE

    sid = uuid4()
    owner_id = uuid4()
    proj_id = uuid4()
    snap = SimpleNamespace(
        id=sid,
        owner_id=owner_id,
        origin_project_id=proj_id,
        kind="video",
        digest="a" * 64,
        storage_key="k.mp4",
        duration_ticks=int(5.0 * SOURCE_TIMEBASE),
        meta={"width": 1920, "height": 1080},
    )

    class _FakeDB:
        async def get(self, _model, _id):
            return snap

    content = CompositionContent(settings=VersionSettings(width=1920, height=1080))
    args = InsertVisualArgs(
        source_id=sid,
        start_seconds=1.0,
        end_seconds=3.5,
        playback_rate=1.2,
    )
    ops, _extra, _target = await _track_item_ops(
        _FakeDB(),
        SimpleNamespace(id=proj_id, user_id=owner_id),
        content,
        args,
        uuid4(),
        {},
    )
    dumped = [op.model_dump(mode="json") for op in ops]
    insert_op = next(op for op in dumped if op.get("op") == "add_clip")
    src = insert_op["clip"]["source"]
    assert src["source_range"]["start"] == 0
    assert src["source_range"]["end"] == int(3.0 * SOURCE_TIMEBASE)
