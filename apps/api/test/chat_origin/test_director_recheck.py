"""Independent reviewer wire, actual media indexing and triage through Chat HTTP."""

import base64
import hashlib
import io
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import UUID

import pytest
from PIL import Image
from sqlalchemy import select

from app.editing.store import content_of
from app.editing.video_spec import compile_video_spec
from app.models.schemas import MediaInputType
from app.models.tables import Composition, CompositionVersion, Output
from app.providers import storage
from app.tools.video.agents import video_reviewer
from app.tools.video.review import ContentReviewAnswer
from test.support.chat_http import bare_reply, submit_and_reply, calls_of, scripted_chat, tool
from test.support.db_helpers import ScriptedToolClient, _project, _user
from test.support.media_helpers import encode_mp4

pytestmark = [pytest.mark.chat_origin, pytest.mark.asyncio]


def proposal(content, **fields):
    return submit_and_reply(
        {
            "awaiting_approval": True,
            "document": {
                "title": "Checkout",
                "content": content + "（画面 · 价格和按钮在本段保持清楚。）",
            },
            **fields,
        },
        "导演私下推测 [Checkout](#workbench:document/current)。",
    )


async def test_review_wire_and_recheck_of_new_edit(database, monkeypatch, tmp_path):
    uid = await _user(database)
    pid = await _project(database, uid)

    async def send(words, *actions, **kw):
        return await scripted_chat(database, monkeypatch, uid, pid, words, list(actions), **kw)

    monkeypatch.setattr("app.config.settings.s3_endpoint_url", f"local://{tmp_path}/objects")
    original = ScriptedToolClient.__init__

    def init(self, *args, **kw):
        original(self, *args, **kw)
        self.capabilities.supports_tool_result_images = True

    monkeypatch.setattr(ScriptedToolClient, "__init__", init)
    rendered = []

    async def render(route, spec, frames, **kw):
        assert route == "preview-frames"
        rendered.append((spec["provenance"]["composition_version_id"], frames))
        rows = []
        for n in frames:
            buf = io.BytesIO()
            Image.new("RGB", (160, 90), (n, len(rendered), 200)).save(buf, "PNG")
            rows.append({"frame": n, "png": base64.b64encode(buf.getvalue()).decode()})
        return SimpleNamespace(
            json=lambda: {
                "frames": rows,
                "audio": {
                    "buses": {"voice": {"peak_dbfs": -14}},
                    "masking": [
                        {"window_end_seconds": 0.7, "bus": "music", "relative_to_voice_lu": 3}
                    ],
                },
            }
        )

    monkeypatch.setattr("app.tools.video.preview._preview_request", render)
    first = ContentReviewAnswer(
        verdict="ready",
        findings=[
            {
                "kind": "observed_issue",
                "category": "correctness",
                "channel": "pixels",
                "frame_id": "F02",
                "observed": "Missing payment confirmation",
                "suggestion": "Show confirmation",
                "requirement": "Hold confirmation",
                "preserve": "Original voice",
                "recheck_seconds": [0.6, 1.3],
            }
        ],
    )
    second = ContentReviewAnswer(
        verdict="ready",
        findings=[
            {
                "kind": "observed_issue",
                "category": "correctness",
                "channel": "pixels",
                "frame_id": "F01",
                "observed": "Wrong price $42",
                "suggestion": "Restore $24",
            }
        ],
    )
    model = AsyncMock(side_effect=[first, second, second, second, ContentReviewAnswer()])
    monkeypatch.setattr(video_reviewer, "client", SimpleNamespace(generate_stream=model))
    await send("做一支能让人安心的宣传片，只看预览。", *proposal("废弃的提案：悬疑开场。"))
    feedback = "片头别紧张，价格保留 $24。"
    await send(
        feedback,
        *proposal(
            "先给收据，付款确认停留。",
            feedback={
                "kind": "revise",
                "quote": feedback,
                "keep": ["价格保留"],
                "change": ["片头别紧张"],
            },
        ),
    )
    done = bare_reply("做好了。")
    llm, events = await send(
        "可以",
        tool(
            "freeze_director_ledger",
            {
                "rhythm_axis": "PRIVATE_LEDGER",
                "style_anchor": "Crisp",
                "scene_material_plan": [{"scene": "First", "materials": "Title"}],
            },
        ),
        tool("insert_text", {"text": "Receipt", "start_seconds": 0, "end_seconds": 2}),
        tool("preview", {}),
        tool("review_video", {}),
        tool("insert_text", {"text": "$42", "start_seconds": 0, "end_seconds": 1}),
        tool("preview", {}),
        tool("review_video", {}),
        tool("review_video", {}),
        tool("review_video", {}),
        tool("review_video", {"refresh": True}),
        done,
    )
    assert model.await_count == 4, [str(c["messages"][-1])[:600] for c in llm.calls]
    assert len(rendered) == 5 and rendered[0][0] != rendered[1][0] == rendered[2][0]

    def wire(n):
        return model.await_args_list[n].kwargs["messages"][1]["content"]

    for i in range(2):
        prompt = str(wire(i))
        assert rendered[i][0] in prompt and "先给收据，付款确认停留。" in prompt
        assert feedback in prompt and "能让人安心" in prompt
        assert (
            "PRIVATE_LEDGER" not in prompt
            and "废弃的提案" not in prompt
            and "导演私下推测" not in prompt
        )
        assert "relative_to_voice_lu" in prompt and "peak_dbfs" in prompt
    assert "Missing payment confirmation" in str(wire(1)) and "Original voice" in str(wire(1))
    assert "$42" in str(wire(1)) and "$42" not in str(wire(0))
    assert len([m for m in wire(1) if m["type"] == "image_url"]) == 1 + len(rendered[2][1])
    assert "Wrong price $42" in str(llm.calls[-1]["messages"])
    reviews = [c for c in calls_of(events[-1][1]["turn"]) if c.get("tool_name") == "review_video"]
    assert len(reviews) == 5 and all(not c.get("receipt") for c in reviews)
    assert reviews[-1]["status"] == "failed"
    assert "Whole review limit reached" in str(llm.calls[-1]["messages"])
    async with database() as db:
        work = (await db.scalars(select(Composition))).one()
        version = await db.get(CompositionVersion, work.current_version_id)
        final = events[-1][1]["turn"]["final_reply"]["text"]
        assert "做好了" not in final and "仍待修正" in final
        assert f"#workbench:version/{version.id}" in final
        spec = compile_video_spec(
            content_of(version),
            {},
            composition_id=work.id,
            version_id=version.id,
            content_digest=version.content_digest,
        )
        data = encode_mp4(
            tmp_path / "receipt.mp4",
            width=spec["width"],
            height=spec["height"],
            frames=spec["duration_frames"],
            fps=spec["fps"]["num"],
            fill_rgb=(60, 30, 80),
        ).read_bytes()
        await storage.save("receipt.mp4", data, content_type="video/mp4")
        output = Output(
            project_id=pid,
            type="video",
            composition_id=work.id,
            composition_version_id=version.id,
            render_spec=spec,
            render_status="completed",
            payload={"composition_digest": version.content_digest, "execution_digest": "a" * 64},
            files={"video": "receipt.mp4"},
        )
        db.add(output)
        await db.commit()
    await send(
        "只在片尾加一句，别动声音。",
        tool("insert_text", {"text": "Later copy", "start_seconds": 2, "end_seconds": 3}),
        done,
    )
    async with database() as db:
        assert (await db.get(Composition, work.id)).current_version_id != version.id
    await send(
        "只审这版。",
        tool("review_video", {"output_id": str(output.id)}),
        done,
        mentions=[{"type": "output", "id": str(output.id), "label": "Delivered video"}],
    )
    assert model.await_count == 5
    assert str(version.id) in str(wire(4)) and "先给收据，付款确认停留。" in str(wire(4))
    assert "别动声音" not in str(wire(4)) and "Later copy" not in str(wire(4))


async def test_timed_words_reach_review_and_focus_cannot_replace_full_sample(database, monkeypatch, tmp_path):
    from app.editing.store import apply_composition_edits
    from app.models.tables import SourceSnapshot
    from test.support import db_helpers
    from test.support.composition_fixtures import AUDIO_SNAPSHOT, valid_content

    owner = await _user(database)
    project = await _project(database, owner)
    await db_helpers._snapshots(database, owner)
    content = valid_content()
    track = next(t for t in content.timeline.tracks if t.kind == "audio")
    track.role = "dialogue"
    async with database() as db:
        audio = await db.get(SourceSnapshot, AUDIO_SNAPSHOT)
        audio.origin_project_id = project
        audio.meta = {
            "transcript": "forty-two wallet",
            "words": [
                {"word": "forty-two", "start": 0.7, "end": 1.1},
                {"word": " wallet", "start": 2.2, "end": 2.5},
            ],
        }
        await db.flush()
        await apply_composition_edits(
            db, owner_id=owner, origin_project_id=project, content=content
        )

    class MediaClient(ScriptedToolClient):
        def __init__(self, *args, **kw):
            super().__init__(*args, **kw)
            self.capabilities.supports_tool_result_images = True

    monkeypatch.setattr(db_helpers, "ScriptedToolClient", MediaClient)
    calls = []

    async def render(route, spec, frames, **kw):
        calls.append((frames, kw))
        buf = io.BytesIO()
        Image.new("RGB", (160, 90), "white").save(buf, "PNG")
        data = base64.b64encode(buf.getvalue()).decode()
        return SimpleNamespace(
            json=lambda: {
                "frames": [{"frame": n, "png": data} for n in frames],
                "audio": {"buses": {}, "masking": []},
            }
        )

    monkeypatch.setattr("app.tools.video.preview._preview_request", render)
    video = encode_mp4(tmp_path / "preview.mp4", width=160, height=90, fps=30, frames=120).read_bytes()
    render_video = AsyncMock(return_value=video)
    monkeypatch.setattr("app.tools.video.preview.render_preview", render_video)
    model = AsyncMock(return_value=ContentReviewAnswer(verdict="ready"))
    caps = SimpleNamespace(supports_video_input=True, understands_video_audio=False)
    monkeypatch.setattr(video_reviewer, "client", SimpleNamespace(generate_stream=model, capabilities=caps))
    review_call = AsyncMock(wraps=video_reviewer.call)
    monkeypatch.setattr(video_reviewer, "call", review_call)
    llm, _ = await scripted_chat(
        database,
        monkeypatch,
        owner,
        project,
        "Review the wallet action.",
        [
            tool("load_skill", {"skill_id": "minimalist-product-ad"}),
            tool("review_video", {"at_seconds": [0.5]}),
            tool("preview", {}),
            tool("review_video", {}),
            bare_reply("Review complete."),
        ],
    )
    assert model.await_count == 2, [str(c["messages"][-1])[:500] for c in llm.calls]
    assert len(calls) == 3 and len(calls[0][0]) == 1 and len(calls[1][0]) > 1
    assert calls[2][1]["max_dimension"] == 1280
    render_video.assert_awaited_once()
    focused = model.await_args_list[0].kwargs["messages"][1]["content"]
    assert not any(p["type"] == "video_url" for p in focused)
    assert '"video_attached": false' in str(focused)
    parts = model.await_args.kwargs["messages"][1]["content"]
    native, = [p["video_url"]["url"] for p in parts if p["type"] == "video_url"]
    assert native.startswith("data:video/mp4;base64,") and base64.b64decode(native.split(",")[1]) == video
    assert '"video_attached": true' in str(parts) and '"audio_available_to_model": false' in str(parts)
    assert "native_video_stream+microscope_frames" in str(parts) and '"audio_windows"' in str(parts)
    assert "[minimalist-product-ad]" in str(parts) and "[viral-storytelling-craft]" in str(parts)
    request = review_call.await_args.kwargs
    mp4, *stills = request["frames"]
    assert mp4.type == MediaInputType.VIDEO
    assert len(stills) == sum(p["type"] == "image_url" for p in parts) == len(calls[2][0]) > 0
    facts = json.loads(request["frame_facts"])
    access = json.loads(request["motion_review"])["access"]
    assert access["audio_signal_checked"]
    assert access["sample_seconds"] == access["focus_returned"] == [f["time_seconds"] for f in facts]
    assert [f["frame"] for f in facts] == calls[2][0]
    for i, (image, fact) in enumerate(zip(stills, facts, strict=True), 1):
        assert image.type == MediaInputType.IMAGE and image.mime == "image/png"
        assert image.caption.startswith(f"F{i:02d} ") and fact["frame_id"] == f"F{i:02d}"
        assert f"frame {fact['frame']}" in image.caption
    assert "forty-two" in str(parts) and "2.2" in str(parts) and str(AUDIO_SNAPSHOT) in str(parts)
    assert '"commitments": null' in str(parts)


@pytest.fixture
def draft_reviewer(monkeypatch):
    from app.models.schemas import MediaInput

    image = MediaInput(type="image", mime="image/png", data_url="data:image/png;base64,AA==")

    async def sample(previews, vid):
        return (image,), {
            "version_id": str(vid),
            "sample_seconds": [1.5],
            "audio_available_to_model": False,
            "sheet_sha256": "a" * 64,
            "visual_evidence_mode": "contact_sheet",
            "windows": [
                {"window_seconds": previews[0]["scope"]["source_range_seconds"], "audio": {}}
            ],
        }

    monkeypatch.setattr("app.tools.video.preview.saved_preview_media", sample)
    model = AsyncMock(return_value=ContentReviewAnswer(verdict="ready"))
    monkeypatch.setattr(video_reviewer, "client", SimpleNamespace(generate_stream=model))
    return model


@pytest.mark.parametrize(
    "video, frame_id, result, expected, incomplete",
    [
        (True, "VIDEO", "retained", "retained", False),
        (True, "VIDEO", "drifted", "drifted", False),
        (True, "VIDEO", "departure", "departure", False),
        (True, "F01", "retained", "unknown", True),
        (False, "VIDEO", "retained", "unknown", True),
        (False, "F99", "retained", "unknown", True),
        (False, "F01", "retained", "retained", True),  # Requested focus still missing.
    ],
)
async def test_style_comparison_uses_attached_film_evidence(
    database, monkeypatch, draft_reviewer, video, frame_id, result, expected, incomplete,
):
    from app.models.schemas import MediaInput
    from test.support.db_helpers import _create, _snapshots

    uid = await _user(database)
    pid = await _project(database, uid)
    await _snapshots(database, uid)
    await _create(database, uid, pid)

    async def references(db, owner_id, dossier, **kwargs):
        dossier["commitments"] = {"approved": {"frames": [{"intent": "Opening", "sources": []}]}}
        dossier["style_references"] = [{
            "style_id": "R01", "scope": "approved", "document_frame_index": 0,
            "planned_seconds": 0.5, "status": "attached",
            "sent_sha256": hashlib.sha256(b"ref").hexdigest(),
        }]
        return [MediaInput(type="image", mime="image/png", caption="R01 approved",
                           data_url="data:image/png;base64,cmVm")]

    monkeypatch.setattr("app.tools.video.review.load_references", references)
    monkeypatch.setattr("app.tools.video.preview.render_preview", AsyncMock(return_value=b"mp4"))
    video_reviewer.client.capabilities = SimpleNamespace(supports_video_input=video)
    draft_reviewer.return_value = ContentReviewAnswer(
        summary="Opening checked.",
        style_comparisons=[{
            "style_id": "R01", "frame_id": frame_id, "result": result,
            "match_reason": "Opening title at 0.5s", "observation": "Title occupies the left third.",
        }],
    )
    llm, _ = await scripted_chat(database, monkeypatch, uid, pid, "Review the draft.", [
        tool("review_video", {}), bare_reply("Review complete."),
    ])
    report, = [json.loads(m["content"]) for m in llm.calls[-1]["messages"] if m.get("name") == "review_video"]
    access = report["evidence_scope"]
    assert access["video_attached"] is video and access["focus_returned"] == []
    assert access["focus_requested"] and access["sample_seconds"] == ([] if video else [1.5])
    assert report["style_comparisons"][0]["result"] == expected
    assert report["verification_incomplete"] is incomplete
    if not incomplete:
        assert report["summary"] == "Opening checked."
        assert report["style_comparisons"][0]["frame_id"] == "VIDEO"


@pytest.mark.parametrize("case", ["failure", "oversize", "empty", "cached"])
async def test_draft_video_fallback_and_reuse(database, monkeypatch, draft_reviewer, case):
    from app.tools.video import review
    from app.tools.video.preview import ScrubTargetError
    from test.support.db_helpers import _create, _snapshots

    uid = await _user(database)
    pid = await _project(database, uid)
    await _snapshots(database, uid)
    await _create(database, uid, pid)
    video_reviewer.client.capabilities = SimpleNamespace(supports_video_input=True)
    render = AsyncMock(return_value=b"mp4")
    if case == "failure":
        render.side_effect = ScrubTargetError("Renderer unavailable")
    elif case == "oversize":
        render.return_value = bytes(review.REVIEW_VIDEO_MAX_BYTES + 1)
    elif case == "empty":
        render.return_value = b""
    monkeypatch.setattr("app.tools.video.preview.render_preview", render)
    actions = [tool("review_video", {})]
    if case == "cached":
        actions.append(tool("review_video", {}))
    llm, _ = await scripted_chat(database, monkeypatch, uid, pid, "Review the draft.", [
        *actions, bare_reply("Review complete."),
    ])
    render.assert_awaited_once()
    reports = [json.loads(m["content"]) for m in llm.calls[-1]["messages"] if m.get("name") == "review_video"]
    assert len(reports) == draft_reviewer.await_count == len(actions)
    for call, report in zip(draft_reviewer.await_args_list, reports, strict=True):
        parts = call.kwargs["messages"][1]["content"]
        assert sum(p["type"] == "video_url" for p in parts) == int(case == "cached")
        assert sum(p["type"] == "image_url" for p in parts) == int(case != "cached")
        assert report["evidence_scope"]["video_attached"] is (case == "cached")
        assert report["evidence_scope"]["sample_seconds"] == ([] if case == "cached" else [1.5])


async def test_second_whole_review_of_same_cut_stops_polish(database, monkeypatch, draft_reviewer):
    from test.support.db_helpers import _create, _snapshots

    uid = await _user(database)
    pid = await _project(database, uid)
    await _snapshots(database, uid)
    await _create(database, uid, pid)
    draft_reviewer.return_value = ContentReviewAnswer(verdict="blocked", findings=[{
        "kind": "observed_issue", "category": "commitment", "frame_id": "F01",
        "observed": "Cards light up together.", "requirement": "Light up each card in turn.",
        "suggestion": "Stagger the highlights.",
    }])
    llm, _ = await scripted_chat(database, monkeypatch, uid, pid, "Review the cut.", [
        tool("review_video", {}), tool("review_video", {"refresh": True}),
        bare_reply("The cards are easy to follow."),
    ])
    first, second = [json.loads(m["content"]) for m in llm.calls[-1]["messages"] if m.get("name") == "review_video"]
    assert first["composition_version_id"] == second["composition_version_id"]
    assert (first["review_round"], first["verdict"]) == (1, "needs_polish")
    assert (second["review_round"], second["verdict"]) == (2, "ready")
    assert not second["hard_defects"] and second["summary"] == "Cards light up together."
    assert draft_reviewer.await_count == 2


async def test_export_allowed_after_audio_edit_and_recheck_reports_audio_change(
    database, monkeypatch, draft_reviewer
):
    from app.models.tables import ExportJob, Message, Project, Wallet
    from app.pipeline.export_jobs import _finish
    from test.support.db_helpers import _create, _snapshots

    uid = await _user(database, settings={"confirm_execution": "auto", "confirm_credits": "auto"})
    pid = await _project(database, uid)
    await _snapshots(database, uid)
    _, original, _ = await _create(database, uid, pid)
    async with database.begin() as db:
        db.add(Wallet(user_id=uid, balance=1000))

    async def finish_render(receipt, **kwargs):
        async with database.begin() as db:
            job = await db.get(ExportJob, UUID(receipt.intent["export_job"]))
            await _finish(db, job, await db.get(Project, pid), "succeeded",
                          files={"video": "local://audio-fixed.mp4", "video_sha256": "b" * 64},
                          gate={"status": "passed", "video_sha256": "b" * 64})
            return await db.get(Message, receipt.id, populate_existing=True)

    monkeypatch.setattr("app.chat.editor_media.wait_for_media_result", finish_render)
    model = draft_reviewer
    llm, events = await scripted_chat(
        database,
        monkeypatch,
        uid,
        pid,
        "Review, lower the music then export the MP4.",
        [
            tool("preview", {}),
            tool("review_video", {}),
            tool("edit_audio_clip", {"clip_id": "clp_bed", "gain_db": -24}),
            tool("preview", {}),
            tool("review_video", {}),
            tool("export_video", {}),
            bare_reply("Checked and delivered."),
        ],
    )
    assert model.await_count == 2, [str(c["messages"][-1])[:240] for c in llm.calls]
    assert not any(
        "Recheck the edited draft" in str(m["content"])
        for c in llm.calls
        for m in c["messages"]
        if m.get("name") == "export_video"
    )
    async with database() as db:
        current = (await db.scalars(select(Composition))).one().current_version_id
        assert current != original.id
        job = (await db.scalars(select(ExportJob))).one()
        assert job.status == "succeeded" and job.version_id == current
    wire = str(model.await_args.kwargs["messages"])
    assert (
        str(current) in wire and str(original.id) in wire and '"audio_edit_changed": true' in wire
    )


async def test_export_after_second_review_uses_latest_spot_preview(database, monkeypatch, draft_reviewer):
    from app.models.tables import ExportJob, Message, Project, Wallet
    from app.pipeline.export_jobs import _finish
    from test.support.db_helpers import _create, _snapshots

    uid = await _user(database, settings={"confirm_execution": "auto", "confirm_credits": "auto"})
    pid = await _project(database, uid)
    await _snapshots(database, uid)
    work, original, _ = await _create(database, uid, pid)
    async with database.begin() as db:
        db.add(Wallet(user_id=uid, balance=1000))

    async def finish_render(receipt, **kwargs):
        async with database.begin() as db:
            job = await db.get(ExportJob, UUID(receipt.intent["export_job"]))
            await _finish(db, job, await db.get(Project, pid), "succeeded",
                          files={"video": "local://fixed.mp4", "video_sha256": "b" * 64},
                          gate={"status": "passed", "video_sha256": "b" * 64})
            return await db.get(Message, receipt.id, populate_existing=True)

    monkeypatch.setattr("app.chat.editor_media.wait_for_media_result", finish_render)
    draft_reviewer.side_effect = [
        ContentReviewAnswer(verdict="blocked", findings=[{
            "kind": "observed_issue", "category": "correctness", "frame_id": "F01",
            "observed": problem, "suggestion": "Show the requested price of $24.",
        }]) for problem in ("Missing required price", "Wrong price $42")
    ]
    title = {"scope": "clip", "clip_id": "clp_title"}
    llm, events = await scripted_chat(
        database, monkeypatch, uid, pid, "Review and fix the price to $24, then export the MP4.",
        [
            tool("preview", {}), tool("review_video", {}),
            tool("edit_text", {**title, "text": "$42"}),
            tool("preview", {}), tool("review_video", {}),
            tool("edit_text", {**title, "text": "$24"}),
            tool("preview", {"ranges": [{"start_seconds": 1, "end_seconds": 3}]}),
            tool("export_video", {}), bare_reply("Corrected and delivered."),
        ],
    )
    assert draft_reviewer.await_count == 2
    messages = llm.calls[-1]["messages"]
    first, second = [json.loads(m["content"]) for m in messages if m.get("name") == "review_video"]
    assert [first["review_round"], second["review_round"]] == [1, 2]
    assert second["verdict"] == "blocked" and "export_video" in second["next"]
    assert "Inspect actual preview evidence" not in str(messages)
    async with database() as db:
        latest = (await db.get(Composition, work.id)).current_version_id
        assert str(latest) not in {str(original.id), second["composition_version_id"]}
        job = (await db.scalars(select(ExportJob))).one()
        assert job.status == "succeeded" and job.version_id == latest
        receipt = await db.get(Message, job.receipt_id)
        assert receipt.intent["export_preview"]["composition_version_id"] == str(latest)
        output = (await db.scalars(select(Output))).one()
        assert output.composition_version_id == latest
    turn = events[-1][1]["turn"]
    assert turn["status"] == "completed" and turn["delivery"]["outputs"][0]["id"] == str(output.id)


async def test_failed_review_followed_by_inspection_keeps_failure_and_real_draft(database, monkeypatch):
    from test.support.db_helpers import _create, _snapshots

    uid = await _user(database)
    pid = await _project(database, uid)
    await _snapshots(database, uid)
    _, version, _ = await _create(database, uid, pid)
    failed = AsyncMock(side_effect=ValueError("Independent reviewer unavailable"))
    monkeypatch.setattr("app.chat.video_turn_seats._review_saved_draft", failed)
    _, events = await scripted_chat(database, monkeypatch, uid, pid, "请审片，检查当前草稿。", [
        tool("review_video", {}),
        tool("inspect_timeline", {}),
        bare_reply("独立审片已通过。[查看](#workbench:version/fake)"),
    ])
    failed.assert_awaited_once()
    turn = events[-1][1]["turn"]
    calls = calls_of(turn)
    assert any(c.get("tool_name") == "review_video" and c["status"] == "failed" for c in calls)
    assert any(c.get("tool_name") == "inspect_timeline" and c["status"] == "completed" for c in calls)
    final = turn["final_reply"]["text"]
    assert "独立审片未完成" in final and f"#workbench:version/{version.id}" in final
    assert "审片已通过" not in str(events) and "version/fake" not in str(events)
