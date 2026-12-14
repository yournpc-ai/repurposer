"""Layer 1A Chat-Origin: Phase B1 advanced editing tools via POST /api/v1/chat,
inspect_clip/inspect_timeline fusion, Top 10 color-grade catalog HTTP API,
and 5-face mixed document + media preparation."""

from __future__ import annotations

import hashlib
import io
import json
from uuid import uuid4

import pytest
from PIL import Image
from sqlalchemy import select

from app.catalog.sync import ensure_builtin_catalog
from app.editing.edits import Op
from app.editing.store import apply_composition_edits, content_of, get_video_version
from app.editing.timing import SOURCE_TIMEBASE
from app.models.schemas import AssetStatus, AssetType
from app.models.tables import Asset, Project, SourceSnapshot, User, VisualPreset
from pydantic import TypeAdapter
from test.support.chat_http import scripted_chat, tool, tool_result
from test.support.db_helpers import full_api_client

pytestmark = pytest.mark.chat_origin
_OP_ADAPTER = TypeAdapter(Op)


async def _seed_user_and_project(database):
    user_id = uuid4()
    project_id = uuid4()
    async with database() as db:
        db.add(User(id=user_id, email=f"b1-{user_id.hex[:8]}@test.local"))
        await db.flush()
        db.add(Project(id=project_id, user_id=user_id, title="Vlog B1 Test"))
        await db.commit()
    return user_id, project_id


@pytest.mark.asyncio
async def test_incomplete_turn_without_saved_work_persists_loop_outcome(database, monkeypatch):
    from uuid import UUID
    from app.agents.tool_loop import LoopResult
    from app.chat.intent import intent_router
    from app.models.tables import Message

    async def exhausted(*args, **kwargs):
        return LoopResult(prose="", tool_name=None, params=None, iterations=2, exhausted=True)

    # Restore the descriptor, not a bound method on the singleton. Otherwise
    # copy(intent_router) in later tests can bypass their scripted client.
    monkeypatch.setattr(type(intent_router), "call_loop", exhausted)
    owner, project = await _seed_user_and_project(database)
    _, frames = await scripted_chat(database, monkeypatch, owner, project, "请剪这段片子", [])
    reply = frames[-1][1]["turn"]["final_reply"]
    assert "eval_meta" not in (reply.get("intent") or {})
    async with database() as db:
        saved = await db.get(Message, UUID(reply["message_id"]))
        assert saved.intent["eval_meta"]["loop_exhausted"] is True
        assert saved.intent["eval_meta"]["model_iterations"] == 2


@pytest.mark.asyncio
async def test_phase_b1_chat_origin_editing_inspect_fusion_and_color_grade_api(database, monkeypatch):
    user_id, project_id = await _seed_user_and_project(database)
    vid_sid = uuid4()
    vid_digest = hashlib.sha256(b"b1-video-bytes").hexdigest()
    tb = 60000

    async with database() as db:
        # 1. Top 10 color grades sync cleanly into visual_presets (check constraint passes)
        await ensure_builtin_catalog(db)
        grades = (
            await db.scalars(
                select(VisualPreset).where(VisualPreset.asset_kind == "color_grade")
            )
        ).all()
        assert len(grades) == 10
        assert {g.preset_id for g in grades} >= {"fuji_classic", "kodak_warm", "editorial_mono"}

        db.add(
            SourceSnapshot(
                id=vid_sid,
                owner_id=user_id,
                origin_project_id=project_id,
                kind="video",
                storage_key="uploads/vlog_main.mp4",
                digest=vid_digest,
                duration_ticks=12 * SOURCE_TIMEBASE,
                meta={"width": 1920, "height": 1080},
            )
        )
        await db.commit()

        init_ops = [
            _OP_ADAPTER.validate_python(op)
            for op in [
                {"op": "set_settings", "settings": {"width": 1920, "height": 1080, "timebase": tb}},
                {"op": "bind_source", "snapshot_id": str(vid_sid)},
                {"op": "add_track", "track": {"track_id": "main", "kind": "visual", "role": "main", "order": 0}},
                {
                    "op": "add_clip",
                    "track_id": "main",
                    "clip": {
                        "clip_id": "main_v1",
                        "range": {"start": 0, "end": 6 * tb},
                        "source": {
                            "snapshot_id": str(vid_sid),
                            "snapshot_digest": vid_digest,
                            "source_range": {"start": 0, "end": 6 * SOURCE_TIMEBASE},
                        },
                        "object": {
                            "kind": "video",
                            "object_id": "main_v1_obj",
                            "layout": {"x": 0, "y": 0, "width": 1920, "height": 1080},
                            "fit": "cover",
                        },
                    },
                },
                {"op": "add_track", "track": {"track_id": "captions", "kind": "visual", "role": "caption", "order": 1}},
                {
                    "op": "add_clip",
                    "track_id": "captions",
                    "clip": {
                        "clip_id": "cap_1",
                        "range": {"start": 0, "end": 3 * tb},
                        "object": {
                            "kind": "text",
                            "object_id": "cap_1_obj",
                            "text": "Sojourn in Nagoya",
                            "layout": {"x": 120, "y": 900, "width": 1680, "height": 120},
                            "style": {"font_size": 48, "color": "#FFFFFF"},
                        },
                    },
                },
            ]
        ]
        comp, _, _ = await apply_composition_edits(
            db,
            owner_id=user_id,
            origin_project_id=project_id,
            ops=init_ops,
        )
        user = await db.get(User, user_id)

    # 2. HTTP Catalog API exposes Top 10 color grades
    async with full_api_client(database, user) as http:
        resp = await http.get("/api/v1/catalog/color-grades")
        assert resp.status_code == 200, resp.text
        catalog_items = resp.json()["items"]
        assert len(catalog_items) == 10
        assert {item["id"] for item in catalog_items} >= {"fuji_classic", "kodak_warm", "editorial_mono"}

    # 3. Turn 1 via real POST /api/v1/chat: insert rounded PiP video overlay
    _, turn1_frames = await scripted_chat(
        database,
        monkeypatch,
        user_id,
        project_id,
        "加一个右上角圆角视频画中画并镜像翻转。",
        [
            tool(
                "insert_visual",
                {
                    "source_id": str(vid_sid),
                    "start_seconds": 0.5,
                    "end_seconds": 2.5,
                    "layout_preset": "pip_top_right",
                    "corner_radius": 16.0,
                    "shadow": "soft",
                    "blend_mode": "screen",
                    "flip_x": True,
                    "source_start_seconds": 2.0,
                    "source_end_seconds": 4.0,
                    "muted": True,
                },
            ),
            tool("answer", {}, "已添加右上角圆角视频画中画。"),
        ],
    )
    conversation_id = turn1_frames[-1][1]["conversation_id"]

    async with database() as db:
        _, v2 = await get_video_version(db, owner_id=user_id, composition_id=comp.id)
        v2_content = content_of(v2)
        pip_clip = next(
            c
            for t in v2_content.timeline.tracks
            if t.role == "overlay"
            for c in t.clips
        )
        pip_clip_id = pip_clip.clip_id

    # 4. Turn 2 via real POST /api/v1/chat: follow-up precision edits + inspect fusion
    # ("把圆角改大、慢放调回 0.75x、滤镜淡一点，加圆形入场蒙版、主画面微光关键帧，并把画中画放字幕下方")
    llm_t2, _ = await scripted_chat(
        database,
        monkeypatch,
        user_id,
        project_id,
        "把画中画圆角改大到 36、慢放调回 0.75x、套富士胶片滤镜并把强度淡到 0.5，加圆形入场蒙版并放字幕下方。",
        [
            tool("update_visual", {"clip_id": pip_clip_id, "corner_radius": 36.0, "blend_mode": "normal"}),
            tool("set_clip_speed", {"clip_id": pip_clip_id, "playback_rate": 0.75, "preserve_pitch": True}),
            tool("set_color_grade", {"scope": "composition", "preset_id": "fuji_classic"}),
            tool("set_color_grade", {"scope": "composition", "intensity": 0.5}),
            tool(
                "set_mask",
                {
                    "clip_id": pip_clip_id,
                    "shape": "circle",
                    "center": [0.5, 0.5],
                    "size": [0.9, 0.9],
                    "wipe_in_seconds": 0.4,
                },
            ),
            tool(
                "animate_object",
                {
                    "clip_id": "main_v1",
                    "property": "filter.bloom",
                    "mode": "replace",
                    "keyframes": [
                        {"at_seconds": 0.0, "value": 0.6, "easing": "ease_out"},
                        {"at_seconds": 1.5, "value": 0.0, "easing": "linear"},
                    ],
                },
            ),
            tool("set_layer_order", {"clip_id": pip_clip_id, "position": "below_captions"}),
            tool("inspect_clip", {"clip_id": pip_clip_id}),
            tool("inspect_timeline", {}),
            tool("answer", {}, "已将画中画圆角调至 36、速度设为 0.75x、富士胶片滤镜强度淡至 0.5，并添加了圆形入场蒙版。"),
        ],
        conversation_id=conversation_id,
    )

    # Verify the model actually received full Phase B1 fields from inspect_clip & inspect_timeline
    tool_messages = [
        m for m in llm_t2.calls[-1]["messages"] if m.get("role") == "tool"
    ]
    inspect_clip_payload = next(
        json.loads(m["content"])
        for m in tool_messages
        if isinstance(m.get("content"), str) and '"object_animations"' in m["content"]
    )
    clip_view = next(c for c in inspect_clip_payload["clips"] if c["clip_id"] == pip_clip_id)
    assert clip_view["playback_rate"] == 0.75
    assert clip_view["frame"]["corner_radius"] == 36.0
    assert clip_view["frame"]["shadow"] == "soft"
    assert clip_view["transform"]["flip_x"] is True
    assert clip_view["mask"]["shape"] == "circle"
    assert "mask.progress" in clip_view["animated_properties"]
    assert any(a["property"] == "mask.progress" for a in inspect_clip_payload["object_animations"])

    inspect_tl_payload = next(
        json.loads(m["content"])
        for m in tool_messages
        if isinstance(m.get("content"), str) and '"composition_color_grade"' in m["content"]
    )
    assert inspect_tl_payload["composition_color_grade"]["preset_id"] == "fuji_classic"
    assert inspect_tl_payload["composition_color_grade"]["intensity"] == 0.5

    # Verify final immutable CompositionVersion in DB matches
    async with database() as db:
        _, final_ver = await get_video_version(db, owner_id=user_id, composition_id=comp.id)
        final_content = content_of(final_ver)
        assert final_content.settings.color_grade is not None
        assert final_content.settings.color_grade.preset_id == "fuji_classic"
        assert final_content.settings.color_grade.intensity == 0.5
        assert final_content.settings.color_grade.grain > 0


@pytest.mark.asyncio
async def test_prepare_video_materials_handles_mixed_docs_and_images_via_chat_http(database, monkeypatch, tmp_path):
    user_id, project_id = await _seed_user_and_project(database)

    img_buf = io.BytesIO()
    Image.new("RGB", (320, 180), color=(30, 90, 140)).save(img_buf, format="PNG")
    img_bytes = img_buf.getvalue()
    img_file = tmp_path / "product.png"
    img_file.write_bytes(img_bytes)

    doc_id = uuid4()
    img_id = uuid4()
    async with database() as db:
        db.add(
            Asset(
                id=doc_id,
                user_id=user_id,
                project_id=project_id,
                type=AssetType.TRANSCRIPT,
                title="Product Pitch Deck Notes",
                extracted_text="Rookie Cut turns raw footage and pitch docs into cinema-grade videos.",
                processing_status=AssetStatus.COMPLETED,
                meta={"filename": "pitch.pdf"},
            )
        )
        db.add(
            Asset(
                id=img_id,
                user_id=user_id,
                project_id=project_id,
                type=AssetType.IMAGE,
                title="Hero Still",
                file_url="uploads/product.png",
                processing_status=AssetStatus.COMPLETED,
                meta={"width": 320, "height": 180},
            )
        )
        await db.commit()

    from app.models.schemas import MediaInput, MediaInputType
    from app.pipeline import step_context as step_context_module
    from app.providers import storage as storage_module
    from app.tools.video import preparation as prep_module

    async def fake_read(key: str) -> bytes:
        return img_bytes

    async def fake_store(data: bytes, suffix: str, content_type: str, *, directory: str):
        digest = hashlib.sha256(data).hexdigest()
        return f"{directory}/{digest}{suffix}", digest

    async def fake_media_input_for_image(key: str, *args, **kwargs):
        return MediaInput(type=MediaInputType.IMAGE, mime="image/png", data_url="data:image/png;base64,AA==")

    monkeypatch.setattr(storage_module, "read", fake_read)
    monkeypatch.setattr(prep_module, "store_source_bytes", fake_store)
    monkeypatch.setattr(step_context_module, "media_input_for_image", fake_media_input_for_image)

    (payload, _images), _frames = await tool_result(
        database,
        monkeypatch,
        user_id,
        project_id,
        "结合这份介绍文档和产品图，先帮我盘点素材。",
        "prepare_video_materials",
        {"material_asset_ids": [str(doc_id), str(img_id)]},
        operation="app.tools.video.design.prepare_video_materials",
    )
    assert len(payload["resources"]) == 1
    assert payload["resources"][0]["kind"] == "image"
    assert len(payload["reference_documents"]) == 1
    assert payload["reference_documents"][0]["asset_id"] == str(doc_id)
    assert "cinema-grade videos" in payload["reference_documents"][0]["text"]
    assert payload["reference_documents"][0]["role"] == "read_only_reference_document"


@pytest.mark.asyncio
async def test_inspect_source_frames_pre_composition_via_chat_http(database, monkeypatch, tmp_path):
    """L1 flowchart check: inspect_source_frames works on an uploaded VIDEO Asset BEFORE any composition exists,
    downloads via download_to_temp, extracts real coordinate-grid JPEG frames, delivers MediaInput data_urls to the LLM,
    and cleans up the downloaded temp file."""
    import av
    import shutil

    user_id, project_id = await _seed_user_and_project(database)
    mp4_path = tmp_path / "raw_vlog.mp4"
    with av.open(str(mp4_path), mode="w") as container:
        stream = container.add_stream("mpeg4", rate=24)
        stream.width = 320
        stream.height = 180
        stream.pix_fmt = "yuv420p"
        for i in range(48):
            img = Image.new("RGB", (320, 180), color=(30, 60 + i * 3, 180))
            frame = av.VideoFrame.from_image(img)
            for packet in stream.encode(frame):
                container.mux(packet)
        for packet in stream.encode():
            container.mux(packet)

    video_asset_id = uuid4()
    async with database() as db:
        db.add(SourceSnapshot(id=video_asset_id, owner_id=user_id, origin_project_id=project_id,
                              kind="video", storage_key="uploads/raw_vlog.mp4",
                              digest=hashlib.sha256(mp4_path.read_bytes()).hexdigest(),
                              duration_ticks=2 * SOURCE_TIMEBASE, meta={"media": {"width": 320, "height": 180}}))
        await db.commit()

    from app.providers import storage as storage_module

    created_temps: list = []

    async def fake_download_to_temp(key: str):
        copy_path = tmp_path / f"dl_{uuid4().hex[:8]}.mp4"
        shutil.copyfile(mp4_path, copy_path)
        created_temps.append(copy_path)
        return copy_path

    monkeypatch.setattr(storage_module, "download_to_temp", fake_download_to_temp)

    llm, _ = await scripted_chat(
        database,
        monkeypatch,
        user_id,
        project_id,
        "先帮我看看这段实拍视频的构图中心在哪里。",
        [
            tool("inspect_source_frames", {"source_id": str(video_asset_id), "timestamps_seconds": [0.2, 1.2]}),
            tool("answer", {}, "已抽帧检查了构图与主体中心。"),
        ],
    )

    # Temp file downloaded by download_to_temp must be cleaned up in finally
    assert len(created_temps) == 1
    assert not created_temps[0].exists()

    # LLM must receive the JSON metadata + real data:image/jpeg;base64,... frames on the tool message
    tool_msgs = [m for m in llm.calls[-1]["messages"] if m.get("role") == "tool"]
    assert tool_msgs, llm.calls[-1]["messages"]
    content = tool_msgs[-1]["content"]
    if isinstance(content, list):
        text_parts = [p["text"] for p in content if isinstance(p, dict) and p.get("type") == "text"]
        image_parts = [p for p in content if isinstance(p, dict) and p.get("type") == "image_url"]
        meta_json = json.loads(text_parts[0])
        assert meta_json["resolved_as"] == "snapshot"
        assert meta_json["sampled_timestamps_seconds"] == pytest.approx([0.2, 1.2], abs=0.05)
        assert len(image_parts) == 2
        assert all(p["image_url"]["url"].startswith("data:image/jpeg;base64,") for p in image_parts)
    else:
        meta_json = json.loads(content)
        assert meta_json["resolved_as"] == "snapshot"
        assert meta_json["sampled_timestamps_seconds"] == pytest.approx([0.2, 1.2], abs=0.05)


@pytest.mark.asyncio
async def test_interrupted_turn_without_committed_edits_freezes_steps_and_writes_closing_reply(database, monkeypatch):
    """Regression for mid-turn process reload/crash before configure_timeline commits v1:
    recover_interrupted_edits must freeze in_progress steps -> stopped, invoke the
    closing LLM path (compose_graceful_partial_reply), and persist an editor_recovery
    closing message so the thread never dead-ends on a bare 'Worked for ...' fold."""
    from types import SimpleNamespace
    from app.chat.editor_recovery import recover_interrupted_edits
    from app.models.tables import Conversation, Message, MessageSeqCounter
    from test.support.db_helpers import bind_test_database

    bind_test_database(monkeypatch, database)
    user_id, project_id = await _seed_user_and_project(database)
    conv_id = uuid4()
    opening_id = uuid4()
    group_id = str(uuid4())

    async with database() as db:
        db.add(
            Conversation(
                id=conv_id,
                project_id=project_id,
                user_id=user_id,
                title="Kaggle Interrupted",
                context={
                    "working_context": {
                        "user_decisions": [],
                        "active_goal": {
                            "request": "帮 https://www.kaggle.com/ 做一条宣传片",
                            "wants_delivery": True,
                            "delivered": False,
                        },
                        "latest_preview": None,
                    }
                },
            )
        )
        await db.flush()
        db.add(MessageSeqCounter(conversation_id=conv_id, last_seq=2))
        db.add(
            Message(
                id=opening_id,
                conversation_id=conv_id,
                role="user",
                content="帮 https://www.kaggle.com/ 做一条宣传片",
                seq=1,
                turn_id=opening_id,
                turn_state="in_flight",
                intent={
                    "steps": [
                        {"title": "按节奏拆出八个镜头的骨架", "status": "in_progress"},
                        {"title": "备好官网实拍画面与局部特写", "status": "pending"},
                    ]
                },
            )
        )
        db.add(
            Message(
                id=uuid4(),
                conversation_id=conv_id,
                role="assistant",
                content="",
                seq=2,
                turn_id=opening_id,
                intent={
                    "type": "activity",
                    "frame": {
                        "activity_id": "act_blocks",
                        "call_id": "call_blocks",
                        "group_id": group_id,
                        "call_state": "completed",
                        "tool_name": "search_text_presets",
                        "kind": "read",
                        "status": "completed",
                        "key": "chat.activity.searchBlocksDone",
                    },
                },
            )
        )
        await db.commit()

    called = {"count": 0}

    class FakeClosingClient:
        async def generate(self, messages, **kwargs):
            called["count"] += 1
            assert kwargs.get("thinking") is False
            return SimpleNamespace(reply="前面的官网洞察和动效方案都已经就绪，刚才在准备成片时遇到意外中断，尚未落轨新草稿。直接点重试或回复「继续」，我立刻接着开剪。")

    monkeypatch.setattr("app.providers.llm.get_llm_client", lambda: FakeClosingClient())

    async with database() as db:
        assert await recover_interrupted_edits(db, conv_id) is True
        await db.commit()

    # Idempotent on repeat reload
    async with database() as db:
        assert await recover_interrupted_edits(db, conv_id) is False
        opening = await db.get(Message, opening_id)
        assert opening.turn_state == "failed"
        assert opening.intent["steps"][0]["status"] == "stopped"
        assert opening.intent["steps"][1]["status"] == "pending"

        closing_msgs = (
            await db.scalars(
                select(Message)
                .where(
                    Message.conversation_id == conv_id,
                    Message.turn_id == opening_id,
                    Message.intent["type"].astext == "editor_recovery",
                )
                .order_by(Message.seq)
            )
        ).all()
        assert len(closing_msgs) == 1
        assert "继续" in closing_msgs[0].content
        assert closing_msgs[0].intent.get("checkpoint", {}).get("retryable") is True
        assert called["count"] == 1

    # Now user sends "继续" on the same conversation:
    # the new turn must seamlessly inherit the previous unfinished roadmap into current_roadmap
    # (resumed_from_interrupted=True) instead of reinventing Step 1 from scratch!
    llm_resume, _ = await scripted_chat(
        database,
        monkeypatch,
        user_id,
        project_id,
        "继续",
        [tool("answer", {}, "已接着刚才的进度继续推进。")],
        conversation_id=str(conv_id),
    )
    resume_wire = llm_resume.calls[0]["messages"]
    assert any(
        "resumed_from_interrupted" in str(m.get("content", ""))
        and "按节奏拆出八个镜头的骨架" in str(m.get("content", ""))
        for m in resume_wire
    )
    # A legacy goal without an explicit file request preserves the brief, not export permission.
    async with database() as db:
        conv_after = await db.get(Conversation, conv_id)
        proj_after = await db.get(Project, project_id)
        goal_after = (conv_after.context or {}).get("working_context", {}).get("active_goal", {})
        assert goal_after.get("wants_delivery") is False
        assert "kaggle.com" in (goal_after.get("request") or "")
        assert proj_after.title != "继续"
        assert conv_after.title != "继续"

    # Guardrail: stamp_video_presentation must NEVER dump internal preview range_blocks onto a media_permission prompt
    from app.chat.video_turn_seats import stamp_video_presentation

    perm_msg = Message(
        id=uuid4(),
        conversation_id=conv_id,
        role="assistant",
        content="允许导出这个版本的 MP4 吗？最多使用 80 积分。",
        seq=99,
        intent={"media_permission": {"quote": {"total": [80, 80]}}},
        blocks=[],
    )
    async with database() as db:
        proj = await db.get(Project, project_id)
        res = stamp_video_presentation(
            proj,
            perm_msg,
            {
                "version": 16,
                "range_blocks": [
                    {"kind": "video_storyboard", "version": 16, "scrub": {"kind": "range", "start_seconds": 0, "end_seconds": 2}},
                ],
            },
        )
        assert res is None
        assert perm_msg.blocks == []


@pytest.mark.asyncio
async def test_new_edit_does_not_advertise_an_inactive_checklist(database, monkeypatch):
    from app.models.tables import Conversation, Message, MessageSeqCounter
    from test.support.db_helpers import bind_test_database

    bind_test_database(monkeypatch, database)
    user, project = await _seed_user_and_project(database)
    conversation, opening = uuid4(), uuid4()
    async with database.begin() as db:
        db.add(Conversation(id=conversation, project_id=project, user_id=user))
        await db.flush()
        db.add(MessageSeqCounter(conversation_id=conversation, last_seq=1))
        db.add(Message(id=opening, turn_id=opening, seq=1, conversation_id=conversation, role="user",
                       content="编排镜头", turn_state="failed",
                       intent={"steps": [{"title": "编排镜头", "status": "stopped"}]}))
    llm, _ = await scripted_chat(database, monkeypatch, user, project, "只讨论怎样配色",
                                 [tool("answer", {}, "可以用暖黄色突出重点。")], conversation_id=str(conversation))
    evidence = [m["content"] for m in llm.calls[0]["messages"] if m.get("name") == "project_evidence"]
    assert evidence and all('"current_roadmap"' not in str(content) for content in evidence)
