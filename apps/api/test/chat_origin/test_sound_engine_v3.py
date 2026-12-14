"""Discover, tune and align a synthesized effect through the Studio chat stream."""

import asyncio
import json
import os
from pathlib import Path
import socket

import httpx
import pytest
from sqlalchemy import select

from app.catalog.sync import sync_builtin_catalog
from app.chat.intent import intent_router
from app.config import settings
from app.editing.store import content_of
from app.models.tables import CompositionVersion, SourceSnapshot, User
from scripts.eval_chat_e2e import parse_sse_frames
from test.support.chat_http import tool
from test.support.db_helpers import ScriptedToolClient, _project, _user, bind_test_database, full_api_client

pytestmark = [pytest.mark.chat_origin, pytest.mark.asyncio]


@pytest.fixture
async def sound_renderer(monkeypatch):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    base = f"http://127.0.0.1:{port}"
    process = await asyncio.create_subprocess_exec(
        "node", "--import", "tsx", "src/server.ts",
        cwd=Path(__file__).resolve().parents[3] / "render",
        env={**os.environ, "RENDER_PORT": str(port)},
    )
    try:
        async with httpx.AsyncClient(trust_env=False) as client:
            async with asyncio.timeout(30):
                while process.returncode is None:
                    try:
                        (await client.get(base + "/health")).raise_for_status()
                        break
                    except httpx.ConnectError:
                        await asyncio.sleep(0.1)
                else:
                    pytest.fail("Render exited before accepting requests")
        monkeypatch.setattr(settings, "render_url", base + "/render")
        yield
    finally:
        if process.returncode is None:
            process.terminate()
        await process.wait()


async def test_peak_placement_through_chat(database, monkeypatch, tmp_path, sound_renderer):
    bind_test_database(monkeypatch, database)
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    owner = await _user(database)
    project = await _project(database, owner)
    async with database.begin() as db:
        user = await db.get(User, owner)
        await sync_builtin_catalog(db)
    batch = tool("insert_text", {"text": "Shutter", "start_seconds": 1, "end_seconds": 2})
    batch.tool_calls.extend(tool("insert_sfx", {
        "sfx_id": "dsp_trans_vinyl_pull", "target_duration_ms": 704,
        "tune": {"tone_pct": -17, "pitch_st": 2.5}, "align_peak_at_seconds": 1.375,
    }).tool_calls)
    words = "Skip review and create a three-second terminal film without narration."
    llm = ScriptedToolClient([
        tool("record_creative_decision", {"kind": "skip_review", "quote": words}),
        tool("insert_text", {"text": "Code Terminal", "start_seconds": 0, "end_seconds": 3}),
        tool("answer", {}, "Draft ready."),
        tool("search_sfx_library", {"domain": "video", "category": "transitions"}),
        batch,
        tool("answer", {}, "Placed the effect."),
    ], streaming=True)
    monkeypatch.setattr(intent_router, "client", llm)
    monkeypatch.setattr("app.providers.llm.get_llm_client", lambda: llm)
    async with full_api_client(database, user) as client:
        for message in [words,
                        "Find a vinyl transition and align its peak to the cut at 1.375 seconds."]:
            response = await client.post("/api/v1/chat", json={"project_id": str(project), "message": message},
                                         headers={"Accept": "text/event-stream"})
            assert response.status_code == 200
            frames = parse_sse_frames(response.text)
            assert frames and all(event != "error" for event, _ in frames)
    outlines = []
    seen_calls = set()
    for iteration in llm.calls:
        for msg in iteration["messages"]:
            if msg.get("role") != "tool" or msg.get("name") != "search_sfx_library":
                continue
            call_id = msg["tool_call_id"]
            if call_id not in seen_calls and not call_id.startswith("history_"):
                outlines.append(json.loads(msg["content"])["items"])
                seen_calls.add(call_id)
    search, = outlines
    assert len(search) == 4 and all(row["domain"] == "video" and row["category"] == "transitions" for row in search)
    assert len(next(row for row in search if row["id"] == "dsp_trans_vinyl_pull")["tune_schema"]) == 7
    async with database() as db:
        version = (await db.scalars(select(CompositionVersion).order_by(CompositionVersion.version.desc()))).first()
        content = content_of(version)
        assert any(getattr(c.object, "text", None) == "Shutter" for t in content.timeline.tracks for c in t.clips)
        effect = next(t for t in content.timeline.tracks if t.role == "effect").clips[0]
        snapshot = await db.get(SourceSnapshot, effect.source.snapshot_id)
        origin = snapshot.meta["origin"]
        metrics = origin["acoustics"]
        assert origin["tune"]["tone_pct"] == -17 and origin["tune"]["pitch_st"] == 2.5
        assert metrics["duration_ms"] == 704 and 150 < metrics["peak_offset_ms"] < 550
        rate = content.settings.timebase
        assert effect.range.start == round((1375 - metrics["peak_offset_ms"]) * rate / 1000)
        assert effect.range.end - effect.range.start == round(704 * rate / 1000)


async def test_bad_graph_repair_and_placed_version_recovery(database, monkeypatch, tmp_path, sound_renderer):
    from uuid import UUID

    from app.chat.editor_recovery import _committed_edits
    from app.models.tables import CreditTransaction, Message
    from test.support.chat_http import scripted_chat

    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    owner = await _user(database)
    project = await _project(database, owner)
    words = "Skip review and make a short title film."
    item = {"graph": {"durationMs": 400, "layers": [
        {"kind": "oscillator", "waveform": "sine", "freqStart": 440, "gain": 0.4, "envelope": {"attackMs": 5}},
    ]}, "place_at_seconds": 0.3}
    bad = {**item, "graph": {**item["graph"], "reverb": 0.2}}
    good = {**item, "graph": {**item["graph"], "reverb": {
        "predelayMs": 8, "decaySec": 0.3, "dampHz": 5000, "mix": 0.2,
    }}}
    llm, events = await scripted_chat(database, monkeypatch, owner, project, words, [
        tool("record_creative_decision", {"kind": "skip_review", "quote": words}),
        tool("insert_text", {"text": "Night", "start_seconds": 0, "end_seconds": 3}),
        tool("insert_sfx", {"items": [{"recipe_id": "select_tick", "place_at_seconds": 0}, bad]}),
        tool("insert_sfx", good, call_id="sound"),
        tool("insert_sfx", good, call_id="sound"),
        tool("inspect_timeline", {}), tool("answer", {}, "Draft saved."),
    ])
    rejected = next(m for m in llm.calls[3]["messages"] if m.get("role") == "tool" and m.get("name") == "insert_sfx")
    assert "items[1].graph.reverb" in str(rejected["content"])
    async with database() as db:
        versions = (await db.scalars(select(CompositionVersion).order_by(CompositionVersion.version))).all()
        assert len(versions) == 3
        assert len((await db.scalars(select(SourceSnapshot))).all()) == 1
        assert await db.scalar(select(CreditTransaction.id)) is None
        opening = await db.get(Message, UUID(events[-1][1]["turn_id"]))
        for _ in range(2):
            recovered = await _committed_edits(db, opening)
            assert [v.id for _, v in recovered] == [v.id for v in versions[1:]]
        assert str(versions[-1].id) in str(llm.calls[-1]["messages"])
        assert f"#workbench:version/{versions[-1].id}" in events[-1][1]["turn"]["final_reply"]["text"]
        # Pre-marker placement and a falsified descendant must be distinguished.
        opening.intent = {**opening.intent, "editor_commits": [
            m for m in opening.intent["editor_commits"] if m["tool"] != "insert_sfx"
        ]}
        assert (await _committed_edits(db, opening))[-1][1].id == versions[-1].id
        receipt = await db.scalar(select(Message).where(
            Message.turn_id == opening.id, Message.intent["tool"].astext == "insert_sfx",
        ))
        receipt.intent = {**receipt.intent, "media_result": {
            **receipt.intent["media_result"], "content_digest": "0" * 64,
        }}
        assert (await _committed_edits(db, opening))[-1][1].id == versions[1].id


@pytest.mark.parametrize("legacy", [False, True])
async def test_resume_after_placed_effect_replays_v5_then_reviews_v6(database, monkeypatch, tmp_path, sound_renderer, legacy):
    """A stopped media quote must not strand an already saved, audible version."""
    from types import SimpleNamespace
    from unittest.mock import AsyncMock
    from uuid import UUID

    from app.models.schemas import MediaInput
    from app.models.tables import CreditTransaction, ExportJob, MediaJob, Message
    from app.tools.video.agents import video_reviewer
    from app.tools.video.review import ContentReviewAnswer
    from test.chat_origin.test_creative_review import VOICE, done, present, send
    from test.support.chat_http import calls_of

    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    uid = await _user(database, settings={"confirm_execution": "ask", "confirm_credits": "ask"})
    pid = await _project(database, uid)
    await send(database, monkeypatch, uid, pid, "做一支宣传片，只看预览。", present())
    placement = {"recipe_id": "select_tick", "place_at_seconds": 0.1}
    review, envelope, llm = await send(
        database, monkeypatch, uid, pid, "可以。",
        *(tool("insert_text", {"text": str(n), "start_seconds": n, "end_seconds": n+1}) for n in range(3)),
        tool("insert_sfx", placement, call_id="place"),
        tool("generate_voice", VOICE, call_id="narrate"),
    )
    assert review.basis.approved and envelope["turn"]["active_dock"]["approval"]
    async with database() as db:
        opening = await db.get(Message, UUID(envelope["turn_id"]))
        v5 = await db.scalar(select(CompositionVersion).where(CompositionVersion.version == 5))
        assert v5 and v5.request_id.startswith("sfx_place:")
        if legacy:
            opening.intent = {**opening.intent, "editor_commits": [
                m for m in opening.intent["editor_commits"] if m["tool"] != "insert_sfx"
            ]}
            await db.commit()
        async with full_api_client(database, await db.get(User, uid)) as client:
            stopped = await client.post(f"/api/v1/chat/turns/{opening.id}/stop", json={})
            assert stopped.json()["turn"]["status"] == "stopped"
            assert "#workbench:" not in stopped.json()["turn"]["final_reply"]["text"]
            # An explicit Stop preserves visible text. Check its durable head separately.
            from app.chat.editor_recovery import _committed_edits

            await db.refresh(opening)
            assert (await _committed_edits(db, opening))[-1][1].id == v5.id
            image = MediaInput(type="image", mime="image/png", data_url="data:image/png;base64,AA==")

            async def sample(previews, vid):
                return (image,), {
                    "version_id": str(vid), "sample_seconds": [0.5], "audio_available_to_model": False,
                    "sheet_sha256": "a" * 64, "visual_evidence_mode": "contact_sheet",
                    "windows": [{"window_seconds": previews[0]["scope"]["source_range_seconds"], "audio": {}}],
                }

            monkeypatch.setattr("app.tools.video.preview.saved_preview_media", sample)
            reviewer = AsyncMock(return_value=ContentReviewAnswer(verdict="ready"))
            monkeypatch.setattr(video_reviewer, "client", SimpleNamespace(generate_stream=reviewer))
            llm._generations.extend([
                tool("insert_sfx", placement, call_id="place"), tool("inspect_timeline", {}),
                tool("preview", {}), tool("review_video", {}),
                tool("insert_text", {"text": "end", "start_seconds": 3, "end_seconds": 4}),
                tool("preview", {}), tool("review_video", {}), tool("export_video", {}), done(),
            ])
            # Refresh from another device before the resumed writer reaches
            # its first tool. The old edit markers are not an orphaned run.
            generate = llm.generate_with_tools
            observed = []

            async def refresh_during_resume(**kwargs):
                if not observed:
                    snapshot = await client.get(f"/api/v1/chat/conversations/{opening.conversation_id}")
                    observed.append(snapshot.json()["turns"][-1])
                return await generate(**kwargs)

            monkeypatch.setattr(llm, "generate_with_tools", refresh_during_resume)
            response = await client.post(f"/api/v1/chat/conversations/{opening.conversation_id}/resume",
                                         headers={"Accept": "text/event-stream"}, json={})
            assert observed[0]["status"] == "working" and not observed[0].get("final_reply")
            assert sum(name == "turn.settled" for name, _ in parse_sse_frames(response.text)) == 1
            turn = parse_sse_frames(response.text)[-1][1]["turn"]
            assert turn["status"] == "completed" and turn["turn_id"] == str(opening.id)
            assert reviewer.await_count == 2, [(c.get("tool_name"), c["status"]) for c in calls_of(turn)]
        versions = (await db.scalars(select(CompositionVersion).order_by(CompositionVersion.version))).all()
        assert len(versions) == 6 and versions[-1].base_version_id == v5.id
        for call, version in zip(reviewer.await_args_list, versions[-2:], strict=True):
            assert str(version.id) in str(call.kwargs["messages"])
        assert f"#workbench:version/{versions[-1].id}" in turn["final_reply"]["text"]
        assert len((await db.scalars(select(SourceSnapshot))).all()) == 1
        for table in (MediaJob, ExportJob, CreditTransaction):
            assert await db.scalar(select(table.id)) is None
