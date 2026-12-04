"""Compare exact frames and verify first-delivery evidence through Chat and persisted history."""
import base64
import hashlib
import io
import json
from unittest.mock import AsyncMock
from uuid import UUID

import httpx
import pytest
from PIL import Image
from sqlalchemy import func, select

from app.chat import editor_media
from app.config import settings
from app.editing.store import apply_composition_edits, content_of
from app.editing.video_spec import compile_video_spec
from app.models.tables import CreditTransaction, ExportJob, Message, Output, User, Wallet
from app.pipeline import export_jobs
from app.platform.billing import settled_job_amounts
from app.providers import storage
from app.tools.video import review
from test.support.chat_http import scripted_chat, tool
from test.support.db_helpers import ScriptedToolClient, _project, _user, full_api_client
from test.support.media_helpers import encode_mp4

pytestmark = pytest.mark.chat_origin


async def _comparison_output(db, project_id, owner_id, tmp_path, name, color):
    interval = {"start": 0, "end": 90000}
    content = {"settings": {"width": 320, "height": 180, "timebase": 90000},
               "scenes": [{"scene_id": "one", "range": interval}],
               "timeline": {"tracks": [{
                   "track_id": "main", "kind": "visual", "role": "main", "order": 0,
                   "clips": [{"clip_id": "c", "scene_id": "one", "range": interval,
                              "object": {"object_id": "s", "kind": "shape", "shape": "rect",
                                         "layout": {"x": 0, "y": 0, "width": 320, "height": 180}}}],
               }]}}
    work, version, _ = await apply_composition_edits(
        db, owner_id=owner_id, origin_project_id=project_id, name=name, content=content)
    spec = compile_video_spec(content_of(version), {}, composition_id=work.id,
                              version_id=version.id, content_digest=version.content_digest)
    key = f"{name}.mp4"
    media = encode_mp4(tmp_path / key, width=320, height=180, frames=spec["duration_frames"],
                       fps=spec["fps"]["num"], fill_rgb=color).read_bytes()
    await storage.save(key, media, content_type="video/mp4")
    output = Output(project_id=project_id, type="video", composition_id=work.id,
                    composition_version_id=version.id, render_spec=spec, render_status="completed",
                    payload={"composition_digest": version.content_digest},
                    files={"video": key}, quality={"existing": True})
    db.add(output)
    await db.commit()
    return output.id


async def _cmp_chat(database, monkeypatch, owner, project, args):
    ids = list(dict.fromkeys(args[key] for key in ("left_output_id", "right_output_id") if key in args))
    llm, events = await scripted_chat(
        database, monkeypatch, owner, project, "Compare these exact frames.",
        [tool("compare_video_frames", args, "I am comparing these frames now.", call_id="cmp_call"),
         tool("answer", {}, "Here are the differences.")],
        mentions=[{"type": "output", "id": oid, "label": "Film"} for oid in ids],
    )
    assert all("I am comparing these frames now." not in json.dumps(payload) for _, payload in events)
    assert len(llm.calls) == 2
    assert len({json.dumps(c["tools"]).encode() for c in llm.calls}) == 1
    assert llm.calls[0]["messages"][0] == llm.calls[1]["messages"][0]
    assert any(t["function"]["name"] == "compare_video_frames" for t in llm.calls[0]["tools"])
    content, = [m["content"] for m in llm.calls[1]["messages"] if m.get("tool_call_id") == "cmp_call"]
    return content


@pytest.mark.asyncio
async def test_cmp_chat_observes_exact_pairs_and_rejects_foreign_outputs(database, monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}/objects")
    owner = await _user(database)
    project = await _project(database, owner)
    other_project = await _project(database, owner)
    other_owner = await _user(database)
    foreign_project = await _project(database, other_owner)
    async with database() as db:
        a = str(await _comparison_output(db, project, owner, tmp_path, "before", (230, 20, 10)))
        b = str(await _comparison_output(db, project, owner, tmp_path, "after", (10, 120, 230)))
        neighbor = str(await _comparison_output(db, other_project, owner, tmp_path, "other", (10, 90, 20)))
        foreign = str(await _comparison_output(db, foreign_project, other_owner, tmp_path, "foreign", (90, 20, 10)))
    common = {"left_output_id": a, "pairs": [{"left_seconds": .6}, {"left_seconds": .2}]}
    parts = await _cmp_chat(database, monkeypatch, owner, project, {**common, "right_output_id": b,
                                                                   "labels": "option_ab"})
    info = json.loads(parts[0]["text"])
    assert info["labels"] == ["Option A", "Option B"] and info["right_output_id"] == b
    for label, key in (("left_source", "before.mp4"), ("right_source", "after.mp4")):
        assert info[label]["video_sha256"] == hashlib.sha256((tmp_path / key).read_bytes()).hexdigest()
        assert info[label]["composition_version_id"] and info[label]["content_digest"]
    assert [p["right_seconds"] for p in info["pairs"]] == pytest.approx([.6, .2])
    assert info["pages"][0]["frame_ids"] == ["L01", "R01", "L02", "R02"]
    image = base64.b64decode(parts[1]["image_url"]["url"].split(",", 1)[1])
    assert hashlib.sha256(image).hexdigest() == info["pages"][0]["sha256"]
    with Image.open(io.BytesIO(image)) as sheet:
        assert sheet.format == "JPEG" and sheet.size == (1536, 864)
        assert sheet.getpixel((384, 220))[0] > 200 and sheet.getpixel((1152, 220))[2] > 200

    reads = AsyncMock(wraps=review.read_output_video)
    monkeypatch.setattr(review, "read_output_video", reads)
    one = await _cmp_chat(database, monkeypatch, owner, project, {
        "left_output_id": a, "pairs": [{"left_seconds": .8, "right_seconds": .2}]})
    pair, = json.loads(one[0]["text"])["pairs"]
    assert (pair["left_seconds"], pair["right_seconds"]) == pytest.approx((.8, .2))
    assert reads.await_count == 1
    many = await _cmp_chat(database, monkeypatch, owner, project, {
        "left_output_id": a, "pairs": [{"left_seconds": i / 20, "right_seconds": (8 + i) / 20}
                                      for i in range(8)]})
    assert [len(page["frame_ids"]) for page in json.loads(many[0]["text"])["pages"]] == [6, 6, 4]
    assert reads.await_count == 2
    for denied in (neighbor, foreign):
        error = await _cmp_chat(database, monkeypatch, owner, project, {**common, "right_output_id": denied})
        assert "no accessible delivered video Output" in error
    assert reads.await_count == 2
    # A legitimate Output row cannot point its file at another owner's native export.
    async with database() as db:
        output = await db.get(Output, UUID(b))
        output.files = {"video": f"{storage.export_root()}{other_owner}/{foreign_project}/{foreign}.mp4"}
        await db.commit()
    args = {**common, "right_output_id": b}
    assert "does not belong" in await _cmp_chat(database, monkeypatch, owner, project, args)
    assert reads.await_count == 2
    async with database() as db:
        output = await db.get(Output, UUID(b))
        output.files = {"video": "after.mp4", "video_sha256": "0" * 64}
        await db.commit()
    assert "do not match" in await _cmp_chat(database, monkeypatch, owner, project, args)
    async with database() as db:
        assert await db.scalar(select(func.count()).select_from(ExportJob)) == 0
        assert list(await db.scalars(select(Output.quality))) == [{"existing": True}] * 4


@pytest.mark.parametrize("blocked", [True, False])
async def test_first_delivery_replays_verified_gate_and_settles_once(database, monkeypatch, tmp_path, blocked):
    owner = await _user(database, settings={"confirm_execution": "auto", "confirm_credits": "auto"})
    pid = await _project(database, owner)
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}/objects")
    async with database() as db:
        db.add(Wallet(user_id=owner, balance=500))
        await db.commit()

    _, created = await scripted_chat(database, monkeypatch, owner, pid, "做一秒静音标题片。", [
        tool("create_video", {"name": "Opening", "shots": [{"headline": "Opening", "duration_seconds": 1}]}),
        tool("answer", {}, "草稿已保存。"),
    ])
    thread = created[-1][1]["conversation_id"]
    init = ScriptedToolClient.__init__
    def ready_for_images(client, *args, **kwargs):
        init(client, *args, **kwargs)
        client.capabilities.supports_video_input = False
        client.capabilities.supports_tool_result_images = True
        client.capabilities.understands_video_audio = False
    monkeypatch.setattr(ScriptedToolClient, "__init__", ready_for_images)

    post = httpx.AsyncClient.post
    sends = []
    async def render(client, url, **kwargs):
        route = str(url).rsplit("/", 1)[-1]
        if route not in {"preview-frames", "prepare-export", "upload"}:
            return await post(client, url, **kwargs)
        sends.append(route)
        request = httpx.Request("POST", url)
        payload = kwargs["json"]
        spec = payload["spec"]
        if route == "prepare-export":
            return httpx.Response(200, json={"ready": True, "upload_identity": True}, request=request)
        if route == "preview-frames":
            from PIL import Image
            import io
            buf = io.BytesIO()
            Image.new("RGB", (96, 64), (40, 60, 90)).save(buf, "PNG")
            png = base64.b64encode(buf.getvalue()).decode()
            return httpx.Response(200, json={"frames": [{"frame": n, "png": png} for n in payload["frames"]],
                                             "audio": {"buses": {}, "masking": []}}, request=request)
        film = encode_mp4(tmp_path / "render.mp4", width=spec["width"], height=spec["height"],
                          frames=spec["duration_frames"], fps=spec["fps"]["num"],
                          fill_rgb=(0, 0, 0) if blocked else (40, 60, 90), motion_stripe=not blocked).read_bytes()
        key = payload["outputs"]["video"]["key"]
        await storage.save(key, film, content_type="video/mp4")
        return httpx.Response(200, json={"video": key}, request=request)
    monkeypatch.setattr(httpx.AsyncClient, "post", render)

    async def drive_worker(receipt, **kwargs):
        if "media_result" not in receipt.intent:
            async with database() as db:
                identity = await export_jobs.claim_export(db)
            assert identity
            await export_jobs.execute_export(*identity)
        async with database() as db:
            return await db.get(Message, receipt.id)
    monkeypatch.setattr(editor_media, "wait_for_media_result", drive_worker)

    await scripted_chat(database, monkeypatch, owner, pid, "先看这一秒。", [
        tool("preview_range", {"ranges": [{"start_seconds": 0, "end_seconds": 1}]}), tool("answer", {}, "看这一秒。")
    ], conversation_id=thread)
    actions = [tool("export_video", {}), tool("answer", {}, "我检查了这一秒画面。")]
    if blocked:
        actions.insert(1, tool("export_video", {}))  # Same pinned call must replay the first result.
    llm, events = await scripted_chat(database, monkeypatch, owner, pid, "导出这版。", actions, conversation_id=thread)
    assert sends == ["preview-frames", "prepare-export", "upload"]
    async with database() as db:
        user = await db.get(User, owner)
        job = (await db.scalars(select(ExportJob))).one()
        receipt = await db.get(Message, job.receipt_id)
        facts = receipt.intent["media_result"]
        assert job.authorized_credits > 0
        charge = 0 if blocked else job.authorized_credits
        assert job.status == ("failed" if blocked else "succeeded")
        assert facts["charged_credits"] == charge and facts["reserved_credits"] == 0
        assert (await db.get(Wallet, owner)).balance == 500 - charge
        assert settled_job_amounts(job, facts, export=True) == {
            "hold": -job.authorized_credits, "release": job.authorized_credits, "capture": -charge,
        }
        movements = list(await db.scalars(select(CreditTransaction.kind).where(
            CreditTransaction.ref["export_id"].astext == str(job.id))))
        assert sorted(movements) == sorted(["hold", "release"] + ([] if blocked else ["capture"]))
        assert await db.scalar(select(func.count()).select_from(Output)) == (0 if blocked else 1)
        count_refs = await db.scalar(select(func.count()).select_from(Message).where(Message.intent.has_key("output_refs")))
        assert count_refs == (0 if blocked else 1)
        if blocked:
            assert facts["status"] == "quality_blocked" and not facts["delivered_to_chat"]
            gate = facts["pre_delivery"]
            assert [issue["code"] for issue in gate["issues"]] == ["VIDEO_BLACK"]
            page, = gate["contact_sheets"]
            assert hashlib.sha256(await storage.read(page["storage_key"])).hexdigest() == page["digest"]
            assert any("data:image/jpeg;base64," in str(call["messages"]) and "VIDEO_BLACK" in str(call["messages"])
                       for call in llm.calls[1:])
        else:
            assert facts["status"] == "available" and facts["delivered_to_chat"]
        live = [value["row"] for _, value in events if (value.get("row") or {}).get("id") == str(receipt.id)]
        assert live[-1]["intent"]["media_result"] == facts
        async with full_api_client(database, user) as browser:
            history = await browser.get(f"/api/v1/chat/conversations/{thread}/messages")
            history.raise_for_status()
        restored, = [row for row in history.json()["items"] if row["id"] == str(receipt.id)]
        assert restored["intent"]["media_result"] == facts
        assert restored["content"] == receipt.content
        if blocked:
            block, = restored["blocks"]
            assert live[-1]["blocks"] == [block] and block["kind"] == "image_preview"
            assert block["digest"] == page["digest"]
            def preview_url(project):
                return f"/api/v1/projects/{project}/image/{block['snapshot_id']}/preview"
            async with full_api_client(database, user) as browser:
                preview = await browser.get(preview_url(pid))
                preview.raise_for_status()
                data = preview.json()
                assert (data["snapshot_id"], data["digest"]) == (block["snapshot_id"], block["digest"])
                prefix, encoded = data["url"].split(",", 1)
                assert prefix == "data:image/jpeg;base64"
                assert hashlib.sha256(base64.b64decode(encoded)).hexdigest() == page["digest"]
                other_project = await _project(database, owner)
                assert (await browser.get(preview_url(other_project))).status_code == 404
            outsider = await db.get(User, await _user(database))
            async with full_api_client(database, outsider) as browser:
                assert (await browser.get(preview_url(pid))).status_code == 404

    if blocked:
        # A new version has a new call identity. The earlier approval must not be
        # inherited even when the account normally auto-approves formal exports.
        _, corrected = await scripted_chat(database, monkeypatch, owner, pid, "把亮色标题补到这版，然后导出。", [
            tool("inspect_timeline", {}),
            tool("insert_text", {"text": "Ready", "start_seconds": 0, "end_seconds": 1}),
            tool("preview_range", {"ranges": [{"start_seconds": 0, "end_seconds": 1}]}),
            tool("export_video", {}),
        ], conversation_id=thread)
        quote = corrected[-1][1]["assistant_message"]
        assert quote["question"]["options"][0]["id"] == "approve"
        async with database() as db:
            pending = await db.get(Message, UUID(quote["id"]))
            assert pending.intent["version_id"] != str(job.version_id)
            assert pending.intent["media_permission"]["quote"]["total"][1] > 0
            assert await db.scalar(select(func.count()).select_from(ExportJob)) == 1
            assert (await db.get(Wallet, owner)).balance == 500
        assert sends.count("upload") == 1
