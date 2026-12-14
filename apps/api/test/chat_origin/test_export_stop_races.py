"""Stop an export while the Chat SSE request is waiting for its durable job."""
import hashlib
import asyncio
from unittest.mock import AsyncMock
from uuid import UUID

import pytest
from sqlalchemy import select

from app.chat import editor_media
from app.chat.intent import intent_router
from app.models.schemas import MediaInput
from app.models.tables import CompositionVersion, CreditTransaction, ExportJob, Message, Output, User, Wallet
from scripts.eval_chat_e2e import parse_sse_frames
from test.support.chat_http import tool
from test.support.db_helpers import (
    ScriptedToolClient, _create, _project, _snapshots, _user, bind_test_database, full_api_client,
)

pytestmark = [pytest.mark.chat_origin, pytest.mark.asyncio]


async def test_stop_queued_export_releases_hold_and_fences_delivery(database, monkeypatch):
    bind_test_database(monkeypatch, database)
    owner = await _user(database, settings={"confirm_execution": "auto", "confirm_credits": "auto"})
    project = await _project(database, owner)
    await _snapshots(database, owner)
    _, version, _ = await _create(database, owner, project)
    async with database() as db:
        user = await db.get(User, owner)
        db.add(Wallet(user_id=owner, balance=1000))
        await db.commit()

    # The renderer is the external boundary. The preview scope, export quote,
    # admission, hold and stop all go through the real application.
    media = MediaInput(type="image", mime="image/png", data_url="data:image/png;base64,AA==")
    preview = AsyncMock(return_value=(
        (media,), {"sheet_sha256": hashlib.sha256(bytes(1)).hexdigest(), "sample_seconds": [0], "audio_available_to_model": False},
    ))
    monkeypatch.setattr("app.tools.video.preview.saved_preview_media", preview)
    client = ScriptedToolClient([
        tool("edit_audio_clip", {"clip_id": "clp_bed", "gain_db": -24}),
        tool("preview", {"ranges": [{"start_seconds": 0, "end_seconds": 1}]}),
        tool("export_video", {}),
        tool("answer", {}, "The export was stopped."),
    ], streaming=True)
    monkeypatch.setattr(intent_router, "client", client)
    monkeypatch.setattr("app.providers.llm.get_llm_client", lambda: client)
    admitted = asyncio.get_running_loop().create_future()
    release = asyncio.Event()
    original = editor_media.wait_for_media_result

    async def wait(receipt, **kwargs):
        admitted.set_result(receipt)
        await release.wait()
        return await original(receipt, **kwargs)

    monkeypatch.setattr(editor_media, "wait_for_media_result", wait)
    async with full_api_client(database, user) as http:
        async with asyncio.timeout(15):
            request = asyncio.create_task(http.post(
                "/api/v1/chat", json={"project_id": str(project), "message": "Lower the music, then export the edit as MP4."},
                headers={"Accept": "text/event-stream"},
            ))
            try:
                await asyncio.wait([request, admitted], return_when=asyncio.FIRST_COMPLETED)
                assert admitted.done(), (await request).text
                receipt = admitted.result()
                job_id = UUID(receipt.intent["export_job"])
                async with database() as db:
                    job = await db.get(ExportJob, job_id)
                    revised = await db.get(CompositionVersion, job.version_id)
                    assert revised.base_version_id == version.id and job.status == "queued"
                    hold = (await db.scalars(select(CreditTransaction.amount).where(
                        CreditTransaction.kind == "hold"))).one()
                    assert hold < 0
                for _ in range(2):
                    stopped = await http.post(f"/api/v1/chat/turns/{receipt.turn_id}/stop", json={})
                    assert stopped.status_code == 200 and stopped.json()["turn"]["status"] == "stopped"
            finally:
                release.set()
                response = await request
    assert response.status_code == 200
    preview.assert_awaited_once()
    frames = parse_sse_frames(response.text)
    assert any(
        event == "turn.started" and payload.get("turn_id") == str(receipt.turn_id)
        for event, payload in frames
    )
    assert frames[-1][0] == "turn.settled" and frames[-1][1]["turn"] == stopped.json()["turn"]
    calls = [c for item in stopped.json()["turn"]["work"]["items"] for c in item.get("calls", [])]
    export, = [c for c in calls if c.get("tool_name") == "export_video"]
    assert export["status"] == "cancelled" and export["receipt"]["charged_credits"] == 0
    async with database() as db:
        assert (await db.get(ExportJob, job_id)).status == "cancelled"
        assert (await db.get(Message, receipt.turn_id)).turn_state == "cancelled"
        assert (await db.get(Message, receipt.id)).intent["media_result"]["charged_credits"] == 0
        assert await db.get(Output, job_id) is None
        assert (await db.get(Wallet, owner)).balance == 1000
        assert sorted(await db.execute(select(CreditTransaction.kind, CreditTransaction.amount))) == [
            ("hold", hold), ("release", -hold),
        ]


async def test_preview_across_openings_and_export_auto_delivery(database, monkeypatch):
    from app.models.tables import Conversation, Project
    from app.pipeline.export_jobs import _finish
    from test.support.chat_http import scripted_chat

    owner = await _user(database, settings={"confirm_execution": "auto", "confirm_credits": "auto"})
    project = await _project(database, owner)
    await _snapshots(database, owner)
    _, version, _ = await _create(database, owner, project)
    media = MediaInput(type="image", mime="image/png", data_url="data:image/png;base64,AA==")
    monkeypatch.setattr("app.tools.video.preview.saved_preview_media", AsyncMock(return_value=(
        (media,), {"sheet_sha256": hashlib.sha256(bytes(1)).hexdigest(), "sample_seconds": [0], "audio_available_to_model": False},
    )))
    _, preview = await scripted_chat(database, monkeypatch, owner, project, "Preview this edit.", [
        tool("preview", {"ranges": [{"start_seconds": 0, "end_seconds": 1}]}), tool("answer", {}, "Preview ready."),
    ])
    cid = UUID(preview[-1][1]["conversation_id"])
    async with database() as db:
        state = (await db.get(Conversation, cid)).context["working_context"]
        assert state["latest_preview"] == {"content_digest": version.content_digest,
            "composition_version_id": str(version.id), "sheet_sha256": hashlib.sha256(bytes(1)).hexdigest()}

    async def finish_render(receipt, **kwargs):
        async with database() as db:
            job = await db.get(ExportJob, UUID(receipt.intent["export_job"]))
            await _finish(db, job, await db.get(Project, project), "succeeded",
                          files={"video": "local://export.mp4", "video_sha256": "b" * 64},
                          gate={"status": "passed", "video_sha256": "b" * 64})
            await db.commit()
            return await db.get(Message, receipt.id, populate_existing=True)

    monkeypatch.setattr(editor_media, "wait_for_media_result", finish_render)
    llm, frames = await scripted_chat(database, monkeypatch, owner, project, "Export this video.", [
        tool("update_steps", {"steps": [{"title": "Preview", "status": "done"}, {"title": "Export and deliver", "status": "in_progress"}]}),
        tool("export_video", {}),
        tool("preview", {"ranges": [{"start_seconds": 0, "end_seconds": 1}]}),
        tool("answer", {}, "Your export is ready."),
    ], conversation_id=str(cid))
    import json
    assert len({json.dumps(c["tools"], ensure_ascii=False).encode() for c in llm.calls}) == 1
    assert any(m["role"] == "tool" and "The MP4 is attached. Close this turn." in m["content"]
               for m in llm.calls[-1]["messages"])
    async with database() as db:
        goal = (await db.get(Conversation, cid)).context["working_context"]["active_goal"]
        assert goal == {"request": "Export this video.", "wants_delivery": True, "delivered": True}
        receipt = (await db.scalars(select(Message).where(Message.conversation_id == cid,
            Message.intent.has_key("output_refs")))).one()
        assert receipt.turn_id == UUID(frames[-1][1]["turn_id"])
        opening = await db.get(Message, receipt.turn_id)
        assert opening.intent["steps"][-1] == {"title": "Export and deliver", "status": "done"}
        user = await db.get(User, owner)
    delivered = frames[-1][1]["turn"]
    assert delivered["work"]["collapsed"] and delivered["status"] == "completed"
    assert [out["id"] for out in delivered["delivery"]["outputs"]] == receipt.intent["output_refs"]
    async with full_api_client(database, user) as http:
        assert (await http.get(f"/api/v1/chat/conversations/{cid}")).json()["turns"][-1] == delivered
        replay = await http.get(f"/api/v1/chat/conversations/{cid}/events?after_seq={delivered['seq'] - 1}")
        assert parse_sse_frames(replay.text)[-1][1]["turn"] == delivered


async def test_editor_wire_and_guards_from_uncaptured_site_to_delivered_video(database, monkeypatch):
    import json
    from uuid import uuid4
    from app.models.tables import CompositionVersion, Project, SourceSnapshot
    from app.pipeline.export_jobs import _finish
    from test.support.chat_http import scripted_chat

    owner = await _user(database, settings={"confirm_execution": "auto", "confirm_credits": "auto"})
    project = await _project(database, owner)
    url = "https://site.example/"
    work = {"text": "Opening", "start_seconds": 0, "end_seconds": 2}

    async def capture(**kwargs):
        async with database.begin() as db:
            db.add(SourceSnapshot(id=uuid4(), owner_id=owner, origin_project_id=project, kind="web",
                digest="a"*64, storage_key="page.json", meta={"canonical_url": url,
                "lines": [{"line_id": "first", "text": "Opening"}], "views": [{"view_id": "hero",
                "digest": "b"*64, "storage_key": "hero.png", "width": 320, "height": 180}]}))
        return {"resources": [], "context_keys": []}, ()

    async def render(receipt, **kwargs):
        async with database() as db:
            job = await db.get(ExportJob, UUID(receipt.intent["export_job"]))
            await _finish(db, job, await db.get(Project, project), "succeeded",
                          files={"video": "local://export.mp4", "video_sha256": "b" * 64},
                          gate={"status": "passed", "video_sha256": "b" * 64})
            await db.commit()
            return await db.get(Message, receipt.id, populate_existing=True)

    monkeypatch.setattr("app.tools.video.design.prepare_video_materials", capture)
    media = MediaInput(type="image", mime="image/png", data_url="data:image/png;base64,AA==")
    monkeypatch.setattr("app.tools.video.preview.saved_preview_media", AsyncMock(return_value=(
        (media,), {"sheet_sha256": hashlib.sha256(bytes(1)).hexdigest(), "sample_seconds": [0], "audio_available_to_model": False},
    )))
    monkeypatch.setattr(editor_media, "wait_for_media_result", render)
    monkeypatch.setattr(intent_router, "max_iterations", 9)
    words = f"Skip creative review. Create a promo video for {url}"
    llm, _ = await scripted_chat(database, monkeypatch, owner, project, words, [
        tool("record_creative_decision", {"kind": "skip_review", "quote": words}),
        tool("inspect_timeline", {}), tool("prepare_video_materials", {"material_urls": [url]}),
        tool("insert_text", work), tool("inspect_timeline", {}),
        tool("preview", {"ranges": [{"start_seconds": 0, "end_seconds": 1}]}), tool("export_video", {}),
        tool("answer", {}, "Delivered."),
    ])
    assert len(llm.calls) == 8
    production_tools = [t for t in llm.calls[0]["tools"] if t["function"]["name"] != "render_style_frame"]
    assert len(production_tools) == len(llm.calls[0]["tools"]) - 1
    assert all(c["tools"] == production_tools for c in llm.calls[1:])
    assert {"insert_visual", "update_visual"} <= {t["function"]["name"] for t in llm.calls[0]["tools"]}
    facts = []
    previous = []
    for request in llm.calls:
        messages = request["messages"]
        end = next(i for i, m in enumerate(messages) if m.get("name") in {"tool_feedback", "project_evidence"})
        prefix = messages[:end]
        for old, new in zip(previous, prefix):
            if old.get("name") == "preview" and isinstance(old.get("content"), list):
                assert new["tool_call_id"] == old["tool_call_id"] and json.loads(new["content"])["frames_omitted"]
            else:
                assert new == old
        previous = prefix
        facts.append(json.loads(next(m["content"] for m in messages if m.get("name") == "project_evidence")))
    before_decision = facts.pop(0)
    assert not before_decision["source_readiness"]["required_views_ready"]
    assert not facts[0]["source_readiness"]["required_views_ready"]
    assert facts[2]["source_readiness"]["required_views_ready"] and not facts[2]["has_composition"]
    assert facts[3]["has_composition"] and facts[6]["delivery_completed"]
    assert "exact exported version is attached" in facts[6]["delivery_scope"]
    async with database() as db:
        versions = select(CompositionVersion.version).order_by(CompositionVersion.version)
        assert (await db.scalars(versions)).all() == [1, 2]
