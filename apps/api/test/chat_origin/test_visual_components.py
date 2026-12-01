"""Ordinary chat authors, patches, and repairs individual fixed motion scenes."""
import hashlib
import json
from uuid import uuid4
from unittest.mock import AsyncMock

import httpx
import pytest
from sqlalchemy import select

from app.config import settings
from app.editing.store import content_of
from app.models.tables import CompositionVersion, SourceSnapshot
from app.providers import storage
from app.skills import SKILL_REGISTRY
from app.tools.video import components
from test.support.chat_http import scripted_chat, tool, tool_result
from test.support.db_helpers import _project, _user

pytestmark = pytest.mark.chat_origin

CODE = 'import React from "react";\nimport {useCurrentFrame} from "remotion";\nexport default ({color}) => <svg><circle cx={useCurrentFrame()} cy={20} r={10} fill={color}/></svg>;'


@pytest.fixture(autouse=True)
def offline_narration(monkeypatch):
    monkeypatch.setattr(settings, "minimax_api_key", "")


def validation_endpoint(monkeypatch):
    post = httpx.AsyncClient.post
    calls = []
    async def respond(client, url, **kwargs):
        if not url.endswith("/component-validate"):
            return await post(client, url, **kwargs)
        bundle = kwargs["json"]
        calls.append(bundle)
        if bundle["project"]["props"].get("color") == "blue":
            return httpx.Response(422, json={"error":"Scene.tsx failed", "source_repairable": True})
        return httpx.Response(200, json={"ok": True, "dependencies":bundle["dependencies"],
                                        "program_digest":bundle["program_digest"]})
    monkeypatch.setattr(httpx.AsyncClient, "post", respond)
    return calls


async def test_create_video_preserves_mixed_shot_order(database, monkeypatch):
    owner = await _user(database)
    project = await _project(database, owner)
    validations = validation_endpoint(monkeypatch)
    await scripted_chat(database, monkeypatch, owner, project, "做一支短片，静音。", [
        tool("create_video", {"name": "Mixed", "shots": [
            {"block_id": "statement_hook", "props": {"headline": "Start"}, "duration_seconds": 2},
            {"visual_component": {"code": CODE, "props": {"color": "red"}}, "duration_seconds": 3},
            {"block_id": "closing_cta", "props": {"brand_name": "Rookie", "tagline": "Make the cut"}, "duration_seconds": 2},
            {"headline": "Credits", "duration_seconds": 1},
        ]}),
        tool("answer", {}, "初稿已保存。"),
    ])
    async with database() as db:
        saved = content_of((await db.scalars(select(CompositionVersion))).one())
    rate = saved.settings.timebase
    assert [(s.range.start / rate, s.range.end / rate) for s in saved.scenes] == [(0, 2), (2, 5), (5, 7), (7, 8)]
    clips = sorted((c for t in saved.timeline.tracks for c in t.clips), key=lambda c: c.range.start)
    assert [(c.scene_id, c.object.kind, c.range) for c in clips] == [
        (s.scene_id, kind, s.range)
        for s, kind in zip(saved.scenes, ["motion_block", "generator", "motion_block", "text"], strict=True)
    ]
    assert len(validations) == 1


async def test_create_insert_patch_and_repair(database, monkeypatch, tmp_path):
    owner = await _user(database)
    project = await _project(database, owner)
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}/storage")
    monkeypatch.setattr(settings, "llm_trace_path", str(tmp_path / "trace.jsonl"))
    validations = validation_endpoint(monkeypatch)
    source = {"code": CODE, "props": {"color": "#335577"}}
    llm, frames = await scripted_chat(database, monkeypatch, owner, project, "用动态图形做一个短片，第二幕保留标题和旁白。", [
        tool("load_skill", {"skill_id": "generative-motion"}),
        tool("create_video", {"name": "Waves", "shots": [
            {"duration_seconds": 2, "visual_component": source},
            {"duration_seconds": 2, "headline": "Tide", "narration": "Tide comes in.", "narration_language": "en"},
        ]}),
        tool("answer", {}, "初稿已保存。"),
    ])
    assert "generative-motion" in str(llm.calls[0]["messages"])
    loaded = json.loads(next(m["content"] for m in llm.calls[1]["messages"] if m["role"] == "tool"))
    pack = SKILL_REGISTRY["generative-motion"]
    assert loaded["skill_id"] == pack.name and loaded["version"] == pack.metadata["version"]
    assert loaded["source"] == "builtin" and loaded["instructions"] == pack.body
    create_wire = next(t for t in llm.calls[0]["tools"] if t["function"]["name"] == "create_video")
    props = create_wire["function"]["parameters"]["$defs"]["FirstShot"]["properties"]
    assert {"visual_component", "skill_resource"} <= props.keys()
    assert all(c["tools"] == llm.calls[0]["tools"] for c in llm.calls)
    thread = {"conversation_id": frames[-1][1]["conversation_id"]}

    async def versions():
        async with database() as db:
            return [content_of(v) for v in await db.scalars(select(CompositionVersion).order_by(CompositionVersion.version))]

    initial, = await versions()
    assert len(validations) == 1
    result, _ = await tool_result(database, monkeypatch, owner, project, "把第一幕的动态图形也加在第二幕标题下面。",
        "insert_visual_component", {**source, "start_seconds": 2, "end_seconds": 4, "scene_id": "scene_2"},
        operation="app.chat.editor.edit_clip", **thread)
    assert result["validated"] and result["version"] == 2 and len(validations) == 2
    cid = result["clip_id"]
    changed, _ = await tool_result(database, monkeypatch, owner, project, "只改第二幕图形的配色。",
        "update_visual_component", {"clip_id": cid, "props_patch": {"color": "#aa1122"}},
        operation="app.chat.editor.edit_clip", **thread)
    assert changed["version"] == 3 and changed["validated"]
    assert changed["program_digest"] != result["program_digest"]
    _, inserted, patched = await versions()
    before, after = [next(c for t in v.timeline.tracks for c in t.clips if c.clip_id == cid) for v in [inserted, patched]]
    assert before.object.project.files == after.object.project.files
    assert [f.path for f in after.object.project.files] == ["src/Root.tsx", "src/Scene.tsx"]
    assert after.object.project.props_schema == {"type": "object", "additionalProperties": False,
        "properties": {"color": {"type": "string"}}, "required": ["color"]}
    assert after.object.project.props == {"color": "#aa1122"}
    native = [t for t in initial.timeline.tracks if t.role != "main"]
    assert {"text", "speech"} <= {c.object.kind for t in native for c in t.clips}
    assert [t for t in patched.timeline.tracks if t.role != "main"] == native
    main = next(t for t in patched.timeline.tracks if t.role == "main")
    assert all(t.order > main.order for t in native if t.kind == "visual")
    failed, _ = await scripted_chat(database, monkeypatch, owner, project, "继续修第二幕。", [
        tool("update_visual_component", {"clip_id": cid, "props_patch": {"color": 12}}),
        tool("update_visual_component", {"clip_id": cid, "props_patch": {"color": "blue"}}),
        tool("update_visual_component", {"clip_id": cid, "props_patch": {"color": "red"}}),
        tool("answer", {}, "修复已保存。"),
    ], **thread)
    offered = {t["function"]["name"] for t in failed.calls[0]["tools"]}
    assert {"insert_visual_component", "update_visual_component"} <= offered
    assert "does not match props_schema" in str(failed.calls[1]["messages"])
    observation = next(m["content"] for m in reversed(failed.calls[2]["messages"]) if m["role"] == "tool")
    error = json.loads(observation)
    assert error["clip_id"] == cid and error["source_repairable"] and len(error["program_digest"]) == 64
    assert len(validations) == 5 and len(await versions()) == 4
    events = [json.loads(line) for path in (tmp_path / "turns").rglob("*.jsonl") for line in path.read_text().splitlines()]
    checks = [e for e in events if e["event"] == "component_validation"]
    assert len(checks) == 5 and all(e["duration_ms"] >= 0 for e in checks)
    assert [e["source_repairable"] for e in checks if not e["ok"]] == [True]
    await scripted_chat(database, monkeypatch, owner, project, "同时升级两幕。", [
        tool("insert_visual_component", {"items": [{**source, "replace_clip_id":cid},
            {**source, "props":{"color":"blue"}, "start_seconds":4, "end_seconds":5}]}),
        tool("answer", {}, "第二幕校验失败。")], **thread)
    assert len(await versions()) == 4
    replacement, _ = await tool_result(database, monkeypatch, owner, project, "一次升级这两个镜头。",
        "insert_visual_component", {"items":[{**source, "replace_clip_id":cid},
                                             {**source, "replace_clip_id":initial.timeline.tracks[0].clips[0].clip_id}]},
        operation="app.chat.editor.edit_clip", **thread)
    assert replacement["version"] == 5 and len(replacement["items"]) == 2
    assert replacement["items"][0]["clip_id"] == cid


async def test_pinned_project_images_and_capability_gating(database, monkeypatch, tmp_path):
    owner = await _user(database)
    project = await _project(database, owner)
    other_project = await _project(database, owner)
    image, foreign = uuid4(), uuid4()
    pixels = b"fixed-image-bytes"
    digest = hashlib.sha256(pixels).hexdigest()
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    async with database() as db:
        for sid, pid in [(image, project), (foreign, other_project)]:
            db.add(SourceSnapshot(id=sid, origin_project_id=pid, owner_id=owner, kind="image",
                                  storage_key="image.png", digest=digest, meta={"content_type": "image/png"}))
        await db.commit()
    await storage.save("image.png", pixels, content_type="image/png")

    validations = validation_endpoint(monkeypatch)
    code = {"code": CODE, "props": {"color": "red"}}
    def shot(sid):
        return {"visual_component": {**code, "resources": [{"path": "media/picture.png", "source_id": str(sid)}]}}
    llm, frames = await scripted_chat(database, monkeypatch, owner, project, "做一幕动态图形。", [
        tool("create_video", {"name": "Art", "shots": [shot(foreign)]}),
        tool("create_video", {"name": "Art", "shots": [shot(image)]}),
        tool("answer", {}, "完成。"),
    ])
    assert "fixed image snapshots available in this project" in str(llm.calls[1]["messages"])
    async with database() as db:
        saved = content_of((await db.scalars(select(CompositionVersion))).one())
    resource, = validations[0]["resources"]
    assert resource["path"] == "media/picture.png" and resource["digest"] == digest and "data_base64" not in resource
    assert saved.sources[0].snapshot_id == image and saved.sources[0].snapshot_digest == digest
    monkeypatch.setattr(components, "component_bake_supported", lambda: False)
    llm, _ = await scripted_chat(database, monkeypatch, owner, project, "查看作品。", [
        tool("answer", {}, "收到。"),
    ], conversation_id=frames[-1][1]["conversation_id"])
    assert not ({"insert_visual_component", "update_visual_component"} &
                {t["function"]["name"] for t in llm.calls[0]["tools"]})


async def test_component_preview_and_export_dispatch_pinned_sources(database, monkeypatch, tmp_path):
    from app.chat import editor_media
    from app.models.tables import ExportJob, Message, Output
    from app.pipeline import export_jobs
    from test.support.db_helpers import ScriptedToolClient
    from test.support.media_helpers import encode_mp4

    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    owner = await _user(database, settings={"confirm_execution": "auto", "confirm_credits": "auto"})
    project = await _project(database, owner)
    validations = validation_endpoint(monkeypatch)
    _, frames = await scripted_chat(database, monkeypatch, owner, project, "做两秒动态图形。", [
        tool("create_video", {"name":"Orbit", "shots":[{"duration_seconds":2,
            "visual_component":{"code":CODE,"props":{"color":"red"}}}]}), tool("answer", {}, "已保存。")])
    digest = validations[0]["program_digest"]
    conversation = frames[-1][1]["conversation_id"]

    preview_bytes = encode_mp4(
        tmp_path / "preview.mp4", width=64, height=64, frames=30, fill_rgb=(25, 65, 100)
    ).read_bytes()
    original_init = ScriptedToolClient.__init__
    def init(client, *args, **kwargs):
        original_init(client, *args, **kwargs)
        client.capabilities.supports_video_input = False
        client.capabilities.supports_tool_result_images = True
        client.capabilities.understands_video_audio = False
    monkeypatch.setattr(ScriptedToolClient, "__init__", init)
    calls = []
    post = httpx.AsyncClient.post
    async def dispatch(client, url, **kwargs):
        route = str(url).rsplit("/", 1)[-1]
        if route not in ("preview","prepare-export","upload"):
            return await post(client, url, **kwargs)
        payload = kwargs["json"]
        calls.append(route)
        assert "export default" not in json.dumps(payload["spec"])
        request = httpx.Request("POST",url)
        if route == "upload":
            assert "component_sources" not in payload
            key = payload["outputs"]["video"]["key"]
            spec = payload["spec"]
            export_bytes = encode_mp4(
                tmp_path / "export.mp4", width=spec["width"], height=spec["height"],
                frames=spec["duration_frames"], fps=spec["fps"]["num"] // spec["fps"]["den"],
                fill_rgb=(25, 65, 100),
            ).read_bytes()
            await storage.save(key, export_bytes, content_type="video/mp4", create_only=True)
            return httpx.Response(200, request=request, json={"video": key})
        bundle, = payload["component_sources"].values()
        assert bundle["program_digest"] == digest and CODE in [f["content"] for f in bundle["project"]["files"]]
        clip = next(c for t in payload["spec"]["tracks"] for c in t["clips"] if c["object"]["kind"] == "custom_component")
        assert clip["object"]["program_digest"] == digest
        if route == "preview":
            assert clip["start_frame"] == -15 and clip["end_frame"] == 45
            return httpx.Response(200, request=request, content=preview_bytes)
        return httpx.Response(200, request=request, json={"ready":True,"upload_identity":True})
    monkeypatch.setattr(httpx.AsyncClient,"post",dispatch)
    monkeypatch.setattr(export_jobs,"presign_upload",AsyncMock(return_value="https://example.test/upload"))
    async def wait(receipt, **kwargs):
        async with database() as db:
            identity = await export_jobs.claim_export(db)
        await export_jobs.execute_export(*identity)
        async with database() as db:
            return await db.get(Message, receipt.id)
    monkeypatch.setattr(editor_media,"wait_for_media_result",wait)
    _, preview = await scripted_chat(database, monkeypatch, owner, project, "先看中间一秒。", [
        tool("preview_range", {"start_seconds":0.5,"end_seconds":1.5}),
        tool("answer", {}, "看看这一秒。")], conversation_id=conversation)
    block, = preview[-1][1]["assistant_message"]["blocks"]
    playback_digest = hashlib.sha256(preview_bytes).hexdigest()
    key = f"{storage.get_project_upload_dir(project, owner)}/previews/{block['composition_version_id']}/{playback_digest}.mp4"
    assert block["playback_url"] == storage.public_url(key)
    assert await storage.read(key) == preview_bytes
    llm, _ = await scripted_chat(database, monkeypatch, owner, project, "导出这版。", [
        tool("export_video", {}), tool("answer", {}, "已导出。")], conversation_id=conversation)
    assert calls == ["preview","prepare-export","upload"], llm.calls[-1]["messages"][-1]
    async with database() as db:
        job = (await db.scalars(select(ExportJob))).one()
        output = await db.get(Output, job.id)
        assert job.status == "succeeded" and output.render_spec == job.render_spec
        assert "component_sources" not in job.render_spec and "export default" not in json.dumps(job.render_spec)
