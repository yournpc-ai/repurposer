"""A director's reference read, creative choice and licensed cutaway through Chat."""

import hashlib
import io
import json
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from PIL import Image
from sqlalchemy import select

from app.chat.intent import intent_router
from app.config import settings
from app.models.schemas import (
    CreativeState,
    ProjectBrief,
    QuestionPayload,
    canonical_json_hash,
    creative_state_digest,
)
from app.models.tables import (
    CompositionVersion,
    Conversation,
    Message,
    Project,
    SourceSnapshot,
    User,
)
from app.providers import stock_media, storage
from test.support.chat_http import bare_reply, submit_and_reply, post_chat, tool
from test.support.db_helpers import (
    ScriptedToolClient,
    _project,
    _user,
    bind_test_database,
    full_api_client,
)
from test.support.media_helpers import encode_mp4, group_request

pytestmark = pytest.mark.chat_origin


def test_old_creative_state_keeps_its_digest_when_ledger_is_absent_or_null():
    legacy = {
        "schema_version": 1,
        "brief": CreativeState().brief.model_dump(mode="json"),
        "brand_profile": None,
        "source_refs": [],
    }
    for raw in (legacy, {**legacy, "director_ledger": None}):
        restored = CreativeState.model_validate(raw)
        assert restored.director_ledger is None
        assert restored.model_dump(mode="json", exclude={"content_digest"}) == legacy
        assert creative_state_digest(restored) == canonical_json_hash(legacy)


def observation(messages, name):
    message = next(
        m for m in reversed(messages) if m.get("role") == "tool" and m.get("name") == name
    )
    value = message["content"]
    text = value[0]["text"] if isinstance(value, list) else value
    if message["tool_call_id"].startswith("history_"):
        _, text = text.split("\n", 1)
    return json.loads(text)


class DirectorClient(ScriptedToolClient):
    """Use only the actual candidate and fixed source returned by the preceding call."""

    def __init__(self, generations, *, streaming):
        super().__init__(generations, streaming=streaming)
        self.capabilities.supports_video_input = False
        self.capabilities.supports_tool_result_images = True
        self.requested = []

    async def generate_with_tools(self, **request):
        generation = await super().generate_with_tools(**request)
        if not generation.tool_calls:
            return generation
        name = generation.tool_calls[0].name
        self.requested.append(name)
        if name == "import_stock_media":
            found = observation(request["messages"], "search_stock_media")
            return tool(name, {"candidate_set_id": found["candidate_set_id"], "member_index": 0})
        if name == "insert_visual":
            fixed = observation(request["messages"], "import_stock_media")
            return tool(
                name,
                {
                    "source_id": fixed["snapshot_id"], "start_seconds": 0, "end_seconds": 2, "layout_preset": "fullscreen",
                },
            )
        return generation


async def test_reference_choice_ledger_stock_and_draft_survive_refresh(
    database, monkeypatch, tmp_path
):
    bind_test_database(monkeypatch, database)
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path / 'objects'}")
    owner_id = await _user(database)
    project_id = await _project(database, owner_id)
    reference_id = uuid4()
    reference = encode_mp4(
        tmp_path / "reference.mp4", width=160, height=90, frames=20, fps=10, fill_rgb=(50, 100, 150)
    ).read_bytes()
    reference_digest = hashlib.sha256(reference).hexdigest()
    reference_key = await storage.save("reference/example.mp4", reference)
    async with database() as db:
        owner = await db.get(User, owner_id)
        db.add(
            SourceSnapshot(
                id=reference_id,
                owner_id=owner_id,
                origin_project_id=project_id,
                kind="video",
                digest=reference_digest,
                storage_key=reference_key,
            )
        )
        await db.commit()

    candidate = stock_media.StockCandidate(
        provider="wikimedia",
        provider_id="123",
        kind="image",
        title="Mountain pass",
        author="Lin",
        source_url="https://commons.wikimedia.org/wiki/File:Pass.jpg",
        media_url="https://upload.wikimedia.org/wikipedia/commons/a/ab/Pass.jpg",
        license="CC-BY 4.0",
        license_url="https://creativecommons.org/licenses/by/4.0/",
    )
    jpg = io.BytesIO()
    Image.new("RGB", (80, 45), "#81957a").save(jpg, "JPEG")
    data = jpg.getvalue()
    # Only the external catalog and transport are fixtures. The import reopens the
    # committed candidate, decodes the bytes and writes to real local object storage.
    lookup = AsyncMock(return_value=([candidate], {"pexels": "API key unavailable"}))
    refresh = AsyncMock(return_value=candidate)
    download = AsyncMock(return_value=data)
    monkeypatch.setattr(stock_media, "search_media", lookup)
    monkeypatch.setattr(stock_media, "refresh_candidate", refresh)
    monkeypatch.setattr(stock_media, "download_candidate", download)

    ledger = {
        "rhythm_axis": "山口全景停留两秒，留足呼吸",
        "style_anchor": "低饱和的山脊剪影",
        "scene_material_plan": [
            {"scene": "山口开场", "materials": "授权远景静照建立地点", "transition": "直接切入"}
        ],
        "reference_probe_summary": "横屏参考片历时两秒，没有音轨；山口实景需要另找素材。",
    }
    question = {
        "question": "想让山口带出怎样的气氛？",
        "items": [
            {
                "slot": "tone",
                "question": "开场选怎样的节奏？",
                "options": [
                    {"id": "quiet", "label": "舒展", "value": "舒展"},
                    {"id": "busy", "label": "急促", "value": "急促"},
                ],
                "recommended_id": "quiet",
                "default_path": "按舒展节奏试剪。",
            }
        ],
        "default_path": "按舒展节奏试剪。",
    }
    opening_prose = "参考片是两秒横屏，画面很安静。我建议留足山口全景的呼吸。"
    kickoff = "就让山口静一会儿，我先把开场的远景定下来。"
    closing = "山口远景已经剪进两秒草稿，这个停顿可以继续调。"
    llm = DirectorClient(
        [
            tool("probe_reference_video", {"snapshot_id": str(reference_id)}),
            tool("ask_user", question, opening_prose),
            *submit_and_reply({"awaiting_approval": True, "document": {
                "title": "山口", "content": "0–2 秒山口远景。山脊剪影在画面上方，静音留白，慢切。"
            }}, "请确认这份山口开场稿。"),
            tool("freeze_director_ledger", ledger, kickoff),
            tool(
                "update_steps",
                {
                    "steps": [
                        {"title": "挑选山口空镜", "status": "in_progress"},
                        {"title": "试剪远景", "status": "pending"},
                    ]
                },
            ),
            tool(
                "search_stock_media",
                {"query": "mountain pass", "media_type": "image"},
                "素材工具流水账",
            ),
            tool("import_stock_media", {}),
            tool("insert_visual", {}),
            bare_reply(closing),
            bare_reply("山口全景用两秒。"),
        ],
        streaming=True,
    )
    monkeypatch.setattr(intent_router, "client", llm)
    monkeypatch.setattr("app.providers.llm.get_llm_client", lambda: llm)
    async with full_api_client(database, owner) as http:
        frames = await post_chat(http, project_id, "这样的视频你能做吗？我也想试剪一个山口草稿，先别导出。")
        initial = frames[-1][1]
        opening_id = UUID(initial["turn_id"])
        ask = initial["turn"]["active_dock"]
        card = QuestionPayload.model_validate(ask["question"])
        assert (
            len(card.items) == 1
            and card.items[0].recommended_id == "quiet"
            and card.items[0].default_path
        )
        probe = observation(llm.calls[1]["messages"], "probe_reference_video")
        assert probe["duration_seconds"] == 2 and probe["snapshot_digest"] == reference_digest
        assert probe["audio_tracks"] == [] and probe["audio_profile"] is None and probe["contact_sheets"]
        assert any(
            m.get("name") == "probe_reference_video" and m["content"][1]["type"] == "image_url"
            for m in llm.calls[1]["messages"]
        )
        response = await http.post(
            f"/api/v1/chat/messages/{ask['id']}/answer",
            json=group_request(card).model_dump(mode="json"),
        )
        assert response.status_code == 200, response.text
        assert response.json()["turn"]["delivery"]["blocks"][0]["block"]["awaiting_approval"]
        confirmed = await post_chat(http, project_id, "可以", conversation_id=initial["conversation_id"])
        final = confirmed[-1][1]["turn"]["final_reply"]["text"]

    async with database() as db:
        project = await db.get(Project, project_id)
        pending = ProjectBrief.model_validate(project.pending_brief)
        assert pending.creative_state.director_ledger.model_dump(exclude_none=True) == ledger
        assert pending.creative_state.content_digest == creative_state_digest(
            pending.creative_state
        )
        version = await db.scalar(select(CompositionVersion).order_by(CompositionVersion.version.desc()))
        title = version.settings.get("name") or project.title
        assert final == f"{closing}\n\n[观看 {title}](#workbench:version/{version.id}) 这版尚未完成独立审片。"
        from app.models.schemas import seal_creative_state
        bound = pending.creative_state.model_copy(deep=True)
        bound.commitments.composition_id = version.composition_id
        assert bound.commitments.approved_by == UUID(confirmed[-1][1]["turn_id"])
        assert version.creative_state == seal_creative_state(bound).model_dump(mode="json")
        opening = await db.get(Message, opening_id)
        assert opening.turn_state == "settled"
        conv_id = opening.conversation_id
        convo = await db.get(Conversation, conv_id)
        items = convo.context["items"]
        ordered_tools = [item["tool"] for item in items if item["ok"]]
        assert [
            n
            for n in ordered_tools
            if n
            in {
                "probe_reference_video",
                "freeze_director_ledger",
                "search_stock_media",
                "import_stock_media",
                "insert_visual",
            }
        ] == [
            "probe_reference_video",
            "freeze_director_ledger",
            "search_stock_media",
            "import_stock_media",
            "insert_visual",
        ]
        search = next(
            json.loads(item["text"]) for item in items if item["tool"] == "search_stock_media"
        )
        imported = next(
            json.loads(item["text"]) for item in items if item["tool"] == "import_stock_media"
        )
        saved = await db.get(SourceSnapshot, UUID(imported["snapshot_id"]))
        digest = hashlib.sha256(data).hexdigest()
        assert saved.digest == imported["sha256"] == digest
        assert await storage.read(saved.storage_key) == data
        assert saved.meta["origin"]["attribution"] == candidate.attribution
        assert saved.meta["origin"]["candidate_set_id"] == search["candidate_set_id"]
        assert any(src["snapshot_id"] == str(saved.id) for src in version.sources)

    async with full_api_client(database, owner) as fresh:
        history = await fresh.get(f"/api/v1/chat/conversations/{conv_id}")
        assert history.status_code == 200
        rows = history.json()["turns"]
        assert rows[-2]["user"]["qa"] and rows[0]["active_dock"] is None
        transcript = [r["final_reply"]["text"] for r in rows if r.get("final_reply")]
        transcript.extend(i["text"] for r in rows for i in (r.get("work") or {}).get("items", []) if i["kind"] == "note")
        assert opening_prose in transcript and kickoff in transcript and final in transcript
        refreshed = await fresh.get(f"/api/v1/chat/conversations/{conv_id}")
        assert refreshed.status_code == 200 and refreshed.json()["turns"] == rows
        await post_chat(fresh, project_id, "刚才远景留了多久？", conversation_id=str(conv_id))
    wire = llm.calls[-1]["messages"]
    assert json.loads(wire[-1]["content"])["director_ledger"] == ledger
    assert observation(wire, "import_stock_media")["snapshot_id"] == imported["snapshot_id"]
    prefixes = []
    for rounds in (llm.calls[:3], llm.calls[4:-1]):
        assert all(
            call["tools"] == rounds[0]["tools"] and call["messages"][0] == rounds[0]["messages"][0]
            for call in rounds
        )
        prefixes.append(
            {
                "rounds": len(rounds),
                "system_sha256": hashlib.sha256(
                    rounds[0]["messages"][0]["content"].encode()
                ).hexdigest(),
                "tools_sha256": canonical_json_hash({"tools": rounds[0]["tools"]}),
            }
        )
    assert llm.requested == [
        "probe_reference_video",
        "ask_user",
        "submit_proposal",
        "freeze_director_ledger",
        "update_steps",
        "search_stock_media",
        "import_stock_media",
        "insert_visual",
    ]
    lookup.assert_awaited_once_with("mountain pass", "image")
    refresh.assert_awaited_once_with(candidate)
    download.assert_awaited_once_with(candidate)
    print(
        "Director Chat evidence "
        + json.dumps(
            {
                "native_calls": llm.requested,
                "static_prefixes": prefixes,
                "probe": {
                    key: probe[key]
                    for key in ("snapshot_digest", "duration_seconds", "fps", "aspect_ratio")
                },
                "dynamic_ledger": json.loads(wire[-1]["content"])["director_ledger"],
                "transcript": [text for text in transcript if text],
                "question_count": sum(bool(r.get("question")) for r in rows),
                "project_id": str(project_id),
                "candidate_set_id": search["candidate_set_id"],
                "snapshot_id": str(saved.id),
                "sha256": saved.digest,
                "license": saved.meta["origin"]["license"],
                "version_id": str(version.id),
                "version_ledger_digest": version.creative_state["content_digest"],
                "refreshes": [
                    canonical_json_hash({"rows": result.json()["turns"]})
                    for result in (history, refreshed)
                ],
                "restored_snapshot_id": observation(wire, "import_stock_media")["snapshot_id"],
            },
            ensure_ascii=False,
        )
    )


@pytest.mark.parametrize("freeze_first", [True, False])
async def test_draft_observes_its_ledger_in_a_native_batch(database, monkeypatch, freeze_first):
    from test.support.chat_http import scripted_chat
    from test.support.db_helpers import AUDIO_SNAPSHOT, _snapshots

    owner = await _user(database)
    project_id = await _project(database, owner)
    await _snapshots(database, owner, project_id)
    ledger = {
        "rhythm_axis": "慢切",
        "style_anchor": "黑白留白",
        "scene_material_plan": [{"scene": "开场", "materials": "原生标题"}],
    }
    batch = tool("configure_timeline", {"fps": 24})
    batch.tool_calls.extend(tool("insert_audio", {
        "source_id": str(AUDIO_SNAPSHOT), "role": "music", "start_seconds": 0, "duration_seconds": 2,
    }).tool_calls)
    batch.tool_calls.extend(tool("insert_text", {"text": "山口", "start_seconds": 0, "end_seconds": 2}).tool_calls)
    batch.tool_calls.extend(tool("freeze_director_ledger", ledger).tool_calls)
    if freeze_first:
        batch.tool_calls.insert(0, batch.tool_calls.pop())
    llm, _ = await scripted_chat(
        database,
        monkeypatch,
        owner,
        project_id,
        "跳过审稿直接做两秒黑白草稿。",
        [tool("record_creative_decision", {"kind": "skip_review", "quote": "跳过审稿直接做两秒黑白草稿。"}), batch, bare_reply("先把慢切的节奏定下来了。")],
    )
    async with database() as db:
        pending = ProjectBrief.model_validate((await db.get(Project, project_id)).pending_brief)
        assert pending.creative_state.director_ledger.model_dump(exclude_none=True) == ledger
        version = await db.scalar(select(CompositionVersion).order_by(CompositionVersion.version.desc()))
        assert version.settings["fps"]["num"] == 24
        assert {"music", "title"} <= {t["role"] for t in version.timeline["tracks"] if t["clips"]}
        if freeze_first:
            assert version.creative_state["director_ledger"]["rhythm_axis"] == "慢切"
        assert len(llm.calls) == 3


async def test_stop_precedes_director_ledger_commit(database, monkeypatch):
    from types import SimpleNamespace

    from app.chat.service import TurnStopped
    from app.chat.video_turn_seats import freeze_director_ledger_seat
    from app.models.schemas import DirectorLedger
    from test.support.chat_http import scripted_chat

    owner = await _user(database)
    project_id = await _project(database, owner)
    _, frames = await scripted_chat(
        database,
        monkeypatch,
        owner,
        project_id,
        "请先让我选画面。",
        [
            tool(
                "ask_user",
                {"inline": True, "question": "喜欢哪种影调？", "options": [{"id": "warm", "label": "暖色"}]},
                "我建议暖色。",
            )
        ],
    )
    opening_id = UUID(frames[-1][1]["turn_id"])
    async with database() as db:
        project = await db.get(Project, project_id)
        turn = SimpleNamespace(
            project=project,
            user_id=owner,
            turn_id=opening_id,
            conversation_id=(await db.get(Message, opening_id)).conversation_id,
        )
        async with full_api_client(database, await db.get(User, owner)) as http:
            stopped = await http.post(f"/api/v1/chat/turns/{opening_id}/stop", json={})
            assert stopped.json()["turn"]["status"] == "stopped"
        with pytest.raises(TurnStopped):
            await freeze_director_ledger_seat(
                turn,
                DirectorLedger(
                    rhythm_axis="慢切",
                    style_anchor="暖色",
                    scene_material_plan=[{"scene": "开场", "materials": "标题"}],
                ),
            )
        await db.refresh(project)
        pending = ProjectBrief.model_validate(project.pending_brief or {})
        assert pending.creative_state is None or pending.creative_state.director_ledger is None
