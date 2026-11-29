"""Ordinary chat authors, patches, and repairs individual fixed motion scenes."""
import hashlib
import json
from uuid import uuid4
from unittest.mock import AsyncMock

import pytest
from sqlalchemy import select

from app.config import settings
from app.editing.store import content_of
from app.models.tables import CompositionVersion, SourceSnapshot
from app.providers import storage
from app.tools.video import components
from test.support.chat_http import scripted_chat, tool, tool_result
from test.support.db_helpers import _project, _user

pytestmark = pytest.mark.chat_origin

CODE = 'import React from "react";\nimport {useCurrentFrame} from "remotion";\nexport default ({color}) => <svg><circle cx={useCurrentFrame()} cy={20} r={10} fill={color}/></svg>;'


async def test_create_insert_patch_cache_and_repair(database, monkeypatch, tmp_path):
    owner = await _user(database)
    project = await _project(database, owner)
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}/storage")
    monkeypatch.setattr(settings, "llm_trace_path", str(tmp_path / "trace.jsonl"))
    monkeypatch.setattr(components, "assert_component_bake_available", AsyncMock())
    bake = AsyncMock(return_value=(b"video", b"png", {"frames": 60}))
    monkeypatch.setattr(components, "_bake", bake)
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
    assert "先定一条能被观众看懂的运动线索" in str(llm.calls[1]["messages"])
    create_wire = next(t for t in llm.calls[0]["tools"] if t["function"]["name"] == "create_video")
    props = create_wire["function"]["parameters"]["$defs"]["FirstShot"]["properties"]
    assert {"visual_component", "skill_resource"} <= props.keys()
    assert all(c["tools"] == llm.calls[0]["tools"] for c in llm.calls)
    thread = {"conversation_id": frames[-1][1]["conversation_id"]}

    async def versions():
        async with database() as db:
            return [content_of(v) for v in await db.scalars(select(CompositionVersion).order_by(CompositionVersion.version))]

    initial, = await versions()
    assert bake.await_count == 1
    result, _ = await tool_result(database, monkeypatch, owner, project, "把第一幕的动态图形也加在第二幕标题下面。",
        "insert_visual_component", {**source, "start_seconds": 2, "end_seconds": 4, "scene_id": "scene_2"},
        operation="app.chat.editor.edit_clip", **thread)
    assert result["cache_hit"] and result["version"] == 2 and bake.await_count == 1
    cid = result["clip_id"]
    changed, _ = await tool_result(database, monkeypatch, owner, project, "只改第二幕图形的配色。",
        "update_visual_component", {"clip_id": cid, "props_patch": {"color": "#aa1122"}},
        operation="app.chat.editor.edit_clip", **thread)
    assert changed["version"] == 3 and not changed["cache_hit"]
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
    bake.side_effect = components.ComponentError("Scene.tsx failed", source_repairable=True)
    failed, _ = await scripted_chat(database, monkeypatch, owner, project, "继续修第二幕。", [
        tool("update_visual_component", {"clip_id": cid, "props_patch": {"color": 12}}),
        tool("update_visual_component", {"clip_id": cid, "props_patch": {"color": "blue"}}),
        tool("answer", {}, "这一版没有保存。"),
    ], **thread)
    offered = {t["function"]["name"] for t in failed.calls[0]["tools"]}
    assert {"insert_visual_component", "update_visual_component"} <= offered
    assert "does not match props_schema" in str(failed.calls[1]["messages"])
    observation = next(m["content"] for m in reversed(failed.calls[2]["messages"]) if m["role"] == "tool")
    error = json.loads(observation)
    assert error["clip_id"] == cid and error["source_repairable"] and len(error["program_digest"]) == 64
    assert bake.await_count == 3 and len(await versions()) == 3
    events = [json.loads(line) for path in (tmp_path / "turns").rglob("*.jsonl") for line in path.read_text().splitlines()]
    bakes = [e for e in events if e["event"] == "component_bake"]
    assert len(bakes) == 4 and all(e["duration_ms"] >= 0 for e in bakes)
    assert sum(e["cache_hit"] for e in bakes) == 1
    assert [e["source_repairable"] for e in bakes if not e["ok"]] == [True]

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
    monkeypatch.setattr(components, "assert_component_bake_available", AsyncMock())

    async def bake(obj, *, snapshots):
        fixed, = await components._fixed_resources(obj, snapshots)
        assert fixed["path"] == "media/picture.png" and fixed["digest"] == digest
        return b"video", b"png", {"frames": obj.output.duration_frames}

    monkeypatch.setattr(components, "_bake", bake)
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
    assert saved.sources[0].snapshot_id == image and saved.sources[0].snapshot_digest == digest
    monkeypatch.setattr(components, "component_bake_supported", lambda: False)
    llm, _ = await scripted_chat(database, monkeypatch, owner, project, "查看作品。", [
        tool("answer", {}, "收到。"),
    ], conversation_id=frames[-1][1]["conversation_id"])
    assert not ({"insert_visual_component", "update_visual_component"} &
                {t["function"]["name"] for t in llm.calls[0]["tools"]})
