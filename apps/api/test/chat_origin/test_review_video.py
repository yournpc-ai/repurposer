"""Review an explicitly pinned delivered Output through the production Chat route."""
import base64
import hashlib
import io
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
import pytest_asyncio
from PIL import Image
from sqlalchemy import func, select

from app.config import settings
from app.editing.store import apply_composition_edits, content_of
from app.editing.video_spec import compile_video_spec
from app.models.schemas import MediaInput, MediaInputType
from app.models.tables import CompositionVersion, ExportJob, Message, Output, User
from app.providers import storage
from app.providers.llm.base import LLMSchemaError, current_reasoning_effort
from app.tools.video import review
from app.tools.video.agents import video_reviewer
from test.support.chat_http import bare_reply, calls_of, scripted_chat, tool
from test.support.db_helpers import _project, _user, full_api_client
from test.support.media_helpers import encode_mp4

pytestmark = pytest.mark.chat_origin


@pytest_asyncio.fixture
async def film(database, monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}/objects")
    owner = await _user(database)
    project = await _project(database, owner)
    scenes, clips = [], []
    for i in range(16):
        window = {"start": i * 90000, "end": (i + 1) * 90000}
        scene = f"scn_{i}"
        scenes.append({"scene_id": scene, "range": window, "intent": "Present the image"})
        clips.append({"clip_id": f"clip_{i}", "scene_id": scene, "range": window,
                      "object": {"kind": "shape", "shape": "rect", "object_id": f"obj_{i}",
                                 "layout": {"x": 0, "y": 0, "width": 320, "height": 180}}})
    content = {"settings": {"width": 320, "height": 180, "timebase": 90000},
               "scenes": scenes, "timeline": {"tracks": [
                   {"track_id": "track", "kind": "visual", "role": "main", "order": 0, "clips": clips}]}}
    async with database() as db:
        work, version, _ = await apply_composition_edits(
            db, owner_id=owner, origin_project_id=project, content=content, name="Pinned work")
        spec = compile_video_spec(content_of(version), {}, composition_id=work.id,
                                  version_id=version.id, content_digest=version.content_digest)
        fps = spec["fps"]["num"]
        video = encode_mp4(tmp_path / "output.mp4", width=320, height=180, frames=16*fps,
                           fps=fps, fill_rgb=(40, 60, 80)).read_bytes()
        await storage.save("delivered.mp4", video, content_type="video/mp4")
        output = Output(project_id=project, type="video", composition_id=work.id,
                        composition_version_id=version.id, render_spec=spec, render_status="completed",
                        payload={"composition_digest": version.content_digest, "execution_digest": "a"*64},
                        files={"video": "delivered.mp4"}, quality={"probe": "preserved"})
        db.add(output)
        await db.commit()
        content["scenes"][0]["intent"] = "NEW HEAD ONLY"
        await apply_composition_edits(db, owner_id=owner, composition_id=work.id,
                                      base_version_id=version.id, base_digest=version.content_digest,
                                      content=content)
    finding = {"kind": "aesthetic_suggestion", "frame_id": "F01", "observed": "Wide empty margin",
               "suggestion": "Narrow the opening margin", "clip_id": "clip_0", "object_id": "obj_0"}
    model = AsyncMock(return_value=review.ContentReviewAnswer(findings=[finding]))
    monkeypatch.setattr(video_reviewer, "client", SimpleNamespace(generate_stream=model))
    return SimpleNamespace(id=output.id, owner=owner, project=project, version=version.id, model=model)


async def chat(database, monkeypatch, film, *, words="Review this output.", selected=None, **sampling):
    return await scripted_chat(database, monkeypatch, film.owner, film.project, words, [
        tool("review_video", {"output_id": str(film.id), **sampling}),
        bare_reply("Review complete."),
    ], reasoning_effort="xhigh", mentions=[{"type": "output", "id": str(selected or film.id), "label": "Delivered video"}])


async def report(database, film):
    async with database() as db:
        quality = (await db.get(Output, film.id)).quality
        assert quality["probe"] == "preserved"
        return quality.get("content_review")


def reviewer_wire(film):
    parts = film.model.await_args.kwargs["messages"][1]["content"]
    images = [base64.b64decode(p["image_url"]["url"].split(",", 1)[1]) for p in parts if p["type"] == "image_url"]
    return images, "\n".join(p["text"] for p in parts if p["type"] == "text")


async def test_pages_reach_reviewer_and_receipts_replay(database, film, monkeypatch):
    saves = AsyncMock(wraps=storage.save)
    monkeypatch.setattr(storage, "save", saves)
    llm, events = await chat(database, monkeypatch, film)
    assert film.model.await_count == 1
    images, prompt = reviewer_wire(film)
    saved = await report(database, film)
    assert (saved["schema_version"], saved["presentation_mode"]) == (6, "contact_sheet_3x3")
    assert len(images) == saves.await_count == len(saved["contact_sheets"]) == 2
    assert len(saved["frames"]) == saved["media_inspection"]["visual"]["sampled_frames"] == 16
    assert saved["extract_and_sheet_ms"] > 0
    assert saved["composition_version_id"] == str(film.version)
    assert "NEW HEAD ONLY" not in prompt and "one_to_one_ratio" in prompt and "F16" in prompt
    for page, image in zip(saved["contact_sheets"], images, strict=True):
        assert page["digest"] == hashlib.sha256(image).hexdigest()
        assert await storage.read(page["storage_key"]) == image
    assert [len(page["frame_ids"]) for page in saved["contact_sheets"]] == [9, 7]
    assert all(f["storage_key"] is None for f in saved["frames"])
    assert saved["findings"][0]["object_id"] == "obj_0" and saved["findings"][0]["scene_id"] == "scn_0"
    assert "aesthetic_suggestion" in str(llm.calls[-1]["messages"])
    review_calls = [p for p in calls_of(events[-1][1]["turn"]) if p.get("tool_name") == "review_video"]
    assert len(review_calls) == 1
    assert review_calls[0]["status"] == "completed"
    assert review_calls[0].get("receipt") is None
    async with database() as db:
        user = await db.get(User, film.owner)
        async with full_api_client(database, user) as client:
            history = await client.get("/api/v1/chat/conversations/" + events[-1][1]["conversation_id"])
            history.raise_for_status()
            hist_calls = [c for c in calls_of(history.json()["turns"][-1]) if c.get("tool_name") == "review_video"]
            assert hist_calls and hist_calls[0]["status"] == "completed" and hist_calls[0].get("receipt") is None
        assert await db.scalar(select(func.count()).select_from(CompositionVersion)) == 2
        assert await db.scalar(select(func.count()).select_from(ExportJob)) == 0
        assert await db.scalar(select(func.count()).select_from(Message).where(Message.intent.has_key("output_refs"))) == 0
    with monkeypatch.context() as patch:
        def forbidden(*args):
            pytest.fail("cache hit decoded the output")
        patch.setattr(review, "_observe", forbidden)
        await chat(database, patch, film)
    assert await report(database, film) == saved and film.model.await_count == 1
    await storage.delete(saved["contact_sheets"][1]["storage_key"])
    await chat(database, monkeypatch, film)
    assert film.model.await_count == 2 and saves.await_count == 3
    assert await storage.exists(saved["contact_sheets"][1]["storage_key"])


async def test_delivered_video_replaces_frame_only_cache_and_grounds_motion(database, film, monkeypatch):
    review_call = AsyncMock(wraps=video_reviewer.call)
    monkeypatch.setattr(video_reviewer, "call", review_call)
    await chat(database, monkeypatch, film)
    initial = await report(database, film)
    assert not initial["evidence_scope"]["video_attached"]
    video_reviewer.client.capabilities = SimpleNamespace(supports_video_input=True)
    film.model.return_value = review.ContentReviewAnswer(verdict="needs_polish", findings=[{
        "kind": "aesthetic_suggestion", "category": "upgrade", "frame_id": "VIDEO", "channel": "video",
        "observed": "The promised push-in cuts straight to a crop.", "recheck_seconds": [2, 4],
        "suggestion": "Push toward the button continuously.",
    }])
    await chat(database, monkeypatch, film)
    assert film.model.await_count == 2
    video = await storage.read("delivered.mp4")
    parts = film.model.await_args.kwargs["messages"][1]["content"]
    url, = [p["video_url"]["url"] for p in parts if p["type"] == "video_url"]
    assert url.startswith("data:video/mp4;base64,") and base64.b64decode(url.split(",")[1]) == video
    images, prompt = reviewer_wire(film)
    assert not images and '"video_attached": true' in prompt
    request = review_call.await_args.kwargs
    assert [m.type for m in request["frames"]] == [MediaInputType.VIDEO]
    assert request["presentation_mode"] == "native_video_stream"
    assert json.loads(request["frame_facts"]) == []
    saved = await report(database, film)
    assert saved["scope"]["motion_and_transitions_checked"] and saved["evidence_scope"]["video_attached"]
    assert saved["evidence_scope"]["sample_seconds"] == []
    assert saved["contact_sheets"] == initial["contact_sheets"] and saved["frames"] == initial["frames"]
    assert saved["verdict"] == "needs_polish" and not saved["evidence_gaps"]
    upgrade, = saved["director_upgrades"]
    assert upgrade["frame_id"] == "VIDEO" and upgrade["recheck_seconds"] == [2, 4]

    await chat(database, monkeypatch, film, motion_scene_id="scn_0")
    assert not (await report(database, film))["evidence_scope"]["video_attached"]
    assert not any(p["type"] == "video_url" for p in film.model.await_args.kwargs["messages"][1]["content"])

    monkeypatch.setattr(review, "REVIEW_VIDEO_MAX_BYTES", len(video) - 1)
    await chat(database, monkeypatch, film)
    fallback = await report(database, film)
    assert not fallback["evidence_scope"]["video_attached"]
    assert len(reviewer_wire(film)[0]) == len(initial["contact_sheets"]) == 2
    facts = [json.loads(line) for line in review_call.await_args.kwargs["frame_facts"].splitlines()]
    assert [f["frame_id"] for f in facts] == [f["frame_id"] for f in fallback["frames"]]
    assert [f["actual_time_seconds"] for f in facts] == fallback["evidence_scope"]["sample_seconds"]
    assert not fallback["director_upgrades"] and fallback["evidence_gaps"]
    assert not any(p["type"] == "video_url" for p in film.model.await_args.kwargs["messages"][1]["content"])


async def test_delivered_style_comparison_requires_the_attached_mp4(database, film, monkeypatch):
    buf = io.BytesIO()
    Image.new("RGB", (320, 180), (40, 60, 80)).save(buf, "PNG")
    png = buf.getvalue()

    async def references(db, owner_id, dossier, **kwargs):
        dossier["commitments"] = {"approved": {"frames": [{"intent": "Opening", "sources": []}]}}
        dossier["style_references"] = [{
            "style_id": "R01", "scope": "approved", "document_frame_index": 0,
            "planned_seconds": 0.5, "status": "attached", "sent_sha256": hashlib.sha256(png).hexdigest(),
        }]
        return [MediaInput(type="image", mime="image/png", caption="R01 approved",
                           data_url="data:image/png;base64," + base64.b64encode(png).decode())]

    monkeypatch.setattr(review, "load_references", references)
    video_reviewer.client.capabilities = SimpleNamespace(supports_video_input=True)
    film.model.return_value = review.ContentReviewAnswer(style_comparisons=[{
        "style_id": "R01", "result": "retained", "frame_id": "VIDEO",
        "match_reason": "Opening at 0.5s", "observation": "Same blue background.",
    }])
    await chat(database, monkeypatch, film)
    saved = await report(database, film)
    assert reviewer_wire(film)[0] == [png]
    assert saved["evidence_scope"]["visual_evidence_mode"] == "native_video_stream"
    assert saved["evidence_scope"]["sample_seconds"] == []
    assert saved["style_comparisons"][0]["result"] == "retained"
    assert saved["verification_incomplete"] is False

    # An older video report cannot establish how its style comparison was checked.
    async with database() as db:
        row = await db.get(Output, film.id)
        saved["evidence_scope"].pop("visual_evidence_mode")
        saved["style_comparisons"] = [{"style_id": "R01", "result": "unknown"}]
        saved["verification_incomplete"] = True
        row.quality = {**row.quality, "content_review": saved}
        await db.commit()
    await chat(database, monkeypatch, film)
    assert film.model.await_count == 2
    assert (await report(database, film))["verification_incomplete"] is False

    video_reviewer.client.capabilities.supports_video_input = False
    await chat(database, monkeypatch, film)
    fallback = await report(database, film)
    assert not fallback["evidence_scope"]["video_attached"]
    assert fallback["style_comparisons"] == [{"style_id": "R01", "result": "unknown"}]
    assert fallback["verification_incomplete"] is True


async def test_delivered_video_keeps_individually_requested_frames(database, film, monkeypatch):
    video_reviewer.client.capabilities = SimpleNamespace(supports_video_input=True)
    review_call = AsyncMock(wraps=video_reviewer.call)
    monkeypatch.setattr(video_reviewer, "call", review_call)
    await chat(database, monkeypatch, film, at_seconds=[.25, 1.5])
    saved = await report(database, film)
    request = review_call.await_args.kwargs
    video, *images = request["frames"]
    assert video.type == MediaInputType.VIDEO and saved["evidence_scope"]["video_attached"]
    facts = [json.loads(line) for line in request["frame_facts"].splitlines()]
    assert [row["actual_time_seconds"] for row in facts] == saved["evidence_scope"]["sample_seconds"]
    assert len(images) == len(facts) == 2
    for image, row, frame in zip(images, facts, saved["frames"], strict=True):
        assert image.type == MediaInputType.IMAGE and image.caption.startswith(row["frame_id"] + " ")
        assert (row["frame_id"], row["actual_time_seconds"]) == (frame["frame_id"], frame["time_seconds"])
        assert base64.b64decode(image.data_url.split(",")[1]) == await storage.read(frame["storage_key"])


async def test_sampling_and_cache_invalidation(database, film, monkeypatch):
    await chat(database, monkeypatch, film)
    initial = await report(database, film)
    for field, value in [("schema_version", 4), ("contact_sheets", []), ("execution_digest", "stale")]:
        async with database() as db:
            row = await db.get(Output, film.id)
            row.quality = {**row.quality, "content_review": {**initial, field: value}}
            await db.commit()
        before = film.model.await_count
        await chat(database, monkeypatch, film)
        assert film.model.await_count == before + 1
        assert (await report(database, film))["reviewed_at"] != initial["reviewed_at"]
    for sampling, count in [({"at_seconds": [.25, 1.5]}, 2), ({"motion_scene_id": "scn_0"}, 3),
                            ({"at_seconds": []}, 16)]:
        await chat(database, monkeypatch, film, **sampling)
        saved = await report(database, film)
        images, _ = reviewer_wire(film)
        assert saved["presentation_mode"] == "individual_frames" and saved["contact_sheets"] == []
        assert len(images) == len(saved["frames"]) == count
        assert all(Image.open(io.BytesIO(image)).size == (320, 180) for image in images)
        assert all(f["storage_key"] for f in saved["frames"])
        if "motion_scene_id" in sampling:
            assert saved["scope"]["motion_reviewed_scene_ids"] == ["scn_0"]
            assert saved["motion_sampling"]["sampled_frame_count"] == 3
    before = film.model.await_count
    await chat(database, monkeypatch, film, at_seconds=[], refresh=True)
    await chat(database, monkeypatch, film, at_seconds=[], words="Inspect the font sizes.")
    # A different valid MP4 file with the same streams changes the byte identity.
    original = await storage.read("delivered.mp4")
    await storage.save("delivered.mp4", original + b"\x00\x00\x00\x08free", content_type="video/mp4")
    await chat(database, monkeypatch, film, at_seconds=[], words="Inspect the font sizes.")
    assert film.model.await_count == before + 3


async def test_failed_evidence_and_failed_recheck_preserve_report(database, film, monkeypatch):
    await chat(database, monkeypatch, film, at_seconds=[.5])
    previous = await report(database, film)
    original_save = storage.save
    attempts = []

    async def fail_second_page(key, data, **kw):
        attempts.append(key)
        if len(attempts) == 2:
            raise OSError("second page unavailable")
        return await original_save(key, data, **kw)

    with monkeypatch.context() as patch:
        patch.setattr(storage, "save", fail_second_page)
        _, events = await chat(database, patch, film)
        assert len(attempts) == 2 and film.model.await_count == 1
        assert not any(p.get("receipt") for p in calls_of(events[-1][1]["turn"]))
    assert await report(database, film) == previous
    # F01 exists on the stored sheet but cannot be cited when only the MP4 was sent.
    with monkeypatch.context() as patch:
        patch.setattr(video_reviewer.client, "capabilities", SimpleNamespace(supports_video_input=True), raising=False)
        await chat(database, patch, film)
        assert film.model.await_count == 2 and not reviewer_wire(film)[0]
        assert await report(database, film) == previous
    film.model.return_value = review.ContentReviewAnswer(findings=[{
        "kind": "observed_issue", "frame_id": "F99", "observed": "Unknown", "suggestion": "Inspect"}])
    await chat(database, monkeypatch, film)
    assert await report(database, film) == previous
    film.model.side_effect = LLMSchemaError("invalid report")
    before = film.model.await_count
    _, failure = await chat(database, monkeypatch, film, at_seconds=[.5], refresh=True)
    assert film.model.await_count == before + 2
    assert "did not" in failure[-1][1]["turn"]["final_reply"]["text"].lower()
    assert await report(database, film) == previous


async def test_flat_repeated_source_pixels_survive_labelled_pages(database, film, monkeypatch, tmp_path):
    async with database() as db:
        spec = (await db.get(Output, film.id)).render_spec
    flat = encode_mp4(tmp_path / "black.mp4", width=320, height=180, frames=spec["duration_frames"],
                      fps=spec["fps"]["num"], fill_rgb=(0, 0, 0), motion_stripe=False)
    await storage.save("delivered.mp4", flat.read_bytes(), content_type="video/mp4")
    await chat(database, monkeypatch, film)
    saved = await report(database, film)
    visual = saved["media_inspection"]["visual"]
    assert len(visual["flat_frame_candidates"]) == visual["sampled_frames"] == 16
    assert visual["repeated_frame_groups"][0]["frames"] == [f["frame"] for f in saved["frames"]]
    images, _ = reviewer_wire(film)
    assert len(images) == 2
    assert all(Image.open(io.BytesIO(image)).convert("L").getextrema()[1] > 220 for image in images)


async def test_visible_hard_issue_merges_quality_and_grounds_object_ids(database, film, monkeypatch):
    async with database() as db:
        row = await db.get(Output, film.id)
        row.quality = None
        await db.commit()

    async def review_white_background(**kwargs):
        assert current_reasoning_effort() == "xhigh"
        # A sibling quality result arrives while the read-only reviewer is running.
        async with database() as db:
            row = await db.get(Output, film.id)
            row.quality = {"probe": "preserved", "independent_check": "ready"}
            await db.commit()
        return review.ContentReviewAnswer(findings=[{
            "kind": "observed_issue", "category": "correctness", "frame_id": "F01", "observed": "Blue-grey field",
            "requirement": "Plain white background", "evidence": "Blue-grey across the frame.",
            "suggestion": "Set the background to white.", "object_id": "wrong_object", "clip_id": "clip_0"}])

    film.model.side_effect = review_white_background
    _, events = await chat(database, monkeypatch, film, words="Check the required plain white background.")
    saved = await report(database, film)
    finding, = saved["findings"]
    assert saved["verdict"] == "blocked" and saved["hard_defects"] == [finding]
    assert finding["scene_id"] == "scn_0" and finding["clip_id"] == "clip_0"
    assert finding["object_id"] is None and finding["kind"] == "observed_issue"
    review_calls = [p for p in calls_of(events[-1][1]["turn"]) if p.get("tool_name") == "review_video"]
    assert len(review_calls) == 1 and review_calls[0]["status"] == "completed" and review_calls[0].get("receipt") is None
    async with database() as db:
        assert (await db.get(Output, film.id)).quality["independent_check"] == "ready"
        assert await db.scalar(select(func.count()).select_from(ExportJob)) == 0


async def test_pin_and_owner_are_required(database, film, monkeypatch):
    await chat(database, monkeypatch, film, selected=uuid4())
    film.owner = await _user(database)
    film.project = await _project(database, film.owner)
    await chat(database, monkeypatch, film)
    assert film.model.await_count == 0 and await report(database, film) is None
