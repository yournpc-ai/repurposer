"""Replay authored proposals through Chat. The model's creative decisions are scripted."""

import json

import pytest
import yaml
from sqlalchemy import select

from app.chat.intent import intent_router
from app.chat.prompts import assemble_video_round
from app.config import settings
from app.models.schemas import AssetStatus, AssetType
from app.models.tables import Asset, CompositionVersion, ExportJob, MediaJob, Message, User
from app.skills import SKILL_REGISTRY
from app.skills.resolution import get_builtin_skill_option
from scripts.eval_directing import CASES, FIXTURES, SUITE, inspect_turn
from test.support.chat_http import bare_reply, submit_and_reply, post_chat, scripted_chat, tool
from test.support.db_helpers import (
    ScriptedToolClient,
    _project,
    _user,
    bind_test_database,
    full_api_client,
)

pytestmark = [pytest.mark.chat_origin, pytest.mark.asyncio]


def check_handoff(tmp_path, envelope, story):
    turn = envelope["turn"]
    trace = tmp_path / "turns" / envelope["conversation_id"] / f"{turn['turn_id']}.jsonl"
    events = [json.loads(line) for line in trace.read_text().splitlines()]
    report = inspect_turn(story, turn, events)
    assert not report["failed"], report
    assert all(e["ok"] for e in events if e["event"] == "tool_span"), events


@pytest.mark.parametrize(
    ("case", "examples"),
    [
        ("name", ["first", "revision"]),
        ("method", ["first"]),
        ("english", ["english"]),
        ("script", ["script_only"]),
    ],
)
async def test_director_document_roundtrip(database, monkeypatch, tmp_path, case, examples):
    monkeypatch.setattr(settings, "llm_trace_path", str(tmp_path / "requests.jsonl"))
    bind_test_database(monkeypatch, database)
    uid = await _user(database)
    pid = await _project(database, uid)
    story = CASES[case]
    material = SUITE["materials"][story["material"]]
    samples = yaml.safe_load((FIXTURES / "examples.yaml").read_text())
    async with database() as db:
        owner = await db.get(User, uid)
        db.add(
            Asset(
                user_id=uid,
                project_id=pid,
                type=AssetType.TRANSCRIPT,
                title="Brief",
                extracted_text=material,
                processing_status=AssetStatus.COMPLETED,
            )
        )
        await db.commit()

    fields = {}
    generations = []
    if skill := story.get("skill"):
        fields["skill"] = get_builtin_skill_option(skill).reference.model_dump(mode="json")
        generations.append(tool("load_skill", {"skill_id": skill}))
    for key in examples:
        sample = samples[key]
        generations.extend(
            submit_and_reply({k: v for k, v in sample.items() if k != "prose"}, sample["prose"])
        )
    llm = ScriptedToolClient(generations, streaming=True)
    monkeypatch.setattr(intent_router, "client", llm)
    monkeypatch.setattr("app.providers.llm.get_llm_client", lambda: llm)
    documents = []
    async with full_api_client(database, owner) as client:
        for i, key in enumerate(examples):
            request = story if i == 0 else CASES["revise"]
            frames = await post_chat(client, pid, request["input"], **fields)
            envelope = frames[-1][1]
            fields = {"conversation_id": envelope["conversation_id"]}
            turn = envelope["turn"]
            assert turn["status"] == "completed" and not turn["active_dock"]
            (block,) = [entry["block"] for entry in turn["delivery"]["blocks"]]
            assert block["kind"] == "director_script"
            assert block["awaiting_approval"] is (request["end"] == "review")
            assert all(block[k] == v for k, v in samples[key]["document"].items())
            text = turn["final_reply"]["text"]
            assert text == samples[key]["prose"].replace(
                "document/current", "document/" + block["id"]
            )
            check_handoff(tmp_path, envelope, request)
            documents.append(block)
            async with database() as db:
                row = await db.scalar(
                    select(Message).where(Message.content == text, Message.role == "assistant")
                )
                assert bool((row.intent or {}).get("review_pause")) == block["awaiting_approval"]
                assert row.blocks == [block]
                for table in (MediaJob, ExportJob, CompositionVersion):
                    assert await db.scalar(select(table.id)) is None

        history = await client.get(f"/api/v1/chat/conversations/{envelope['conversation_id']}")
        assert [t["delivery"]["blocks"][0]["block"] for t in history.json()["turns"]] == documents
        assert len({doc["id"] for doc in documents}) == len(documents)
        files = await client.get(f"/api/v1/projects/{pid}/workbench")
        assert files.status_code == 200
        assert files.json()["documents"] == documents[::-1]

    assert len(llm.calls) == len(generations)
    system = assemble_video_round({"tools": [], "user_text": story["input"]}).system
    first = llm.calls[0]["messages"]
    assert all(call["messages"][0]["content"].startswith(system) for call in llm.calls)
    assert story["input"] in str(first)
    evidence = json.loads(next(m["content"] for m in first if m.get("name") == "project_evidence"))
    assert material in evidence["assets"][0]["evidence"]["text"]
    pack = SKILL_REGISTRY["minimalist-product-ad"]
    assert all(pack.body not in str(m["content"]) for m in first)
    if skill:
        loaded = next(m for m in llm.calls[1]["messages"] if m.get("name") == "load_skill")
        assert json.loads(loaded["content"])["instructions"] == pack.body
    if len(documents) > 1:
        assert any(
            m["role"] == "assistant" and documents[0]["content"] in m["content"]
            for m in llm.calls[-1]["messages"]
        )


async def test_complete_material_can_still_need_a_creative_choice(database, monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "llm_trace_path", str(tmp_path / "requests.jsonl"))
    uid = await _user(database)
    pid = await _project(database, uid)
    async with database() as db:
        db.add(Asset(
            user_id=uid, project_id=pid, type=AssetType.TRANSCRIPT, title="产品演示",
            extracted_text="点击试用，打开报告。点击估值数字，展开依据和原始数据出处。",
            processing_status=AssetStatus.COMPLETED,
        ))
        await db.commit()
    story = CASES["creative_choice"]
    question = "看完这支片，你最希望客户迈出哪一步？"
    llm, frames = await scripted_chat(
        database, monkeypatch, uid, pid, story["input"],
        [tool("ask_user", {
            "question": question,
            "options": [
                {"id": "trust", "label": "相信估值", "description": "从数字追到原始数据。"},
                {"id": "try", "label": "立即试用", "description": "从点击到看到第一份报告。"},
            ],
            "recommended_id": "trust", "default_path": "先拍数字背后的依据。",
        }, "报告里的数字可以点开。我建议从这里往回追，先让客户看清它为什么可信。")],
    )
    first = frames[-1][1]
    check_handoff(tmp_path, first, story)
    assert first["turn"]["active_dock"]["question"]["recommended_id"] == "trust"
    assert "即使资料齐全" in str(llm.calls[0]["messages"])
    reply = CASES["creative_decided"]
    llm, frames = await scripted_chat(
        database, monkeypatch, uid, pid, reply["input"],
        [*submit_and_reply({
            "document": {"title": "一个数字的来处", "content":
                "0–3 秒　“这个数字从哪来？”（画面停在估值上。）\n\n"
                "3–6 秒　“依据在这里。”（点击数字，展开出处，音乐停一拍。）"},
            "awaiting_approval": True,
        }, "我把追溯过程写进了[完整编导稿](#workbench:document/current)。看看停顿是否够读清出处？")],
        conversation_id=first["conversation_id"],
    )
    check_handoff(tmp_path, frames[-1][1], reply)
    assert question in str(llm.calls[0]["messages"])
    async with database() as db:
        assert await db.scalar(select(CompositionVersion.id)) is None


async def test_clarifying_identity_still_requires_review(database, monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "llm_trace_path", str(tmp_path / "requests.jsonl"))
    uid = await _user(database)
    pid = await _project(database, uid)
    async with database() as db:
        db.add(
            Asset(
                user_id=uid,
                project_id=pid,
                type=AssetType.TRANSCRIPT,
                title="微光",
                extracted_text="微光咖啡店。微光台灯。",
                processing_status=AssetStatus.COMPLETED,
            )
        )
        await db.commit()
    story = CASES["ambiguous"]
    question = "你说的微光是咖啡店还是台灯？"
    _, frames = await scripted_chat(
        database,
        monkeypatch,
        uid,
        pid,
        story["input"],
        [tool("ask_user", {"question": question}, "先确认一下主角。")],
    )
    envelope = frames[-1][1]
    check_handoff(tmp_path, envelope, story)
    sample = yaml.safe_load((FIXTURES / "examples.yaml").read_text())["clarified"]
    prose = sample.pop("prose")
    reply = CASES["clarified"]
    llm, frames = await scripted_chat(
        database,
        monkeypatch,
        uid,
        pid,
        reply["input"],
        [*submit_and_reply(sample, prose)],
        conversation_id=envelope["conversation_id"],
    )
    check_handoff(tmp_path, frames[-1][1], reply)
    assert question in str(llm.calls[0]["messages"])
    async with database() as db:
        assert await db.scalar(select(CompositionVersion.id)) is None


async def test_executable_final_script_can_go_straight_to_draft(database, monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "llm_trace_path", str(tmp_path / "requests.jsonl"))
    uid = await _user(database)
    pid = await _project(database, uid)
    actions = [
        tool(
            "record_creative_decision",
            {
                "kind": "final_script",
                "picture": "0–3 秒白底，中央黑字“早安”静止，3–6 秒切黑底白字“弧光”",
                "sound": "全程静音",
            },
        ),
        tool("configure_timeline", {"background": "#FFFFFF"}),
        tool(
            "insert_shape",
            {
                "geometry": {"shape": "rect", "fill": "#000000"},
                "layout": {"x": 0, "y": 0, "width": 1920, "height": 1080},
                "start_seconds": 3,
                "end_seconds": 6,
                "layer_order": 0,
            },
        ),
        tool(
            "insert_text",
            {
                "items": [
                    {"text": "早安", "start_seconds": 0, "end_seconds": 3, "color": "#000000"},
                    {"text": "弧光", "start_seconds": 3, "end_seconds": 6, "color": "#FFFFFF"},
                ]
            },
        ),
        bare_reply("六秒草稿已保存。"),
    ]
    story = CASES["final"]
    _, frames = await scripted_chat(database, monkeypatch, uid, pid, story["input"], actions)
    check_handoff(tmp_path, frames[-1][1], story)


async def test_mixed_evidence_and_review_share_one_chat(database, monkeypatch, tmp_path):
    from test.chat_origin.test_material_evidence import check_takes, mixed_assets, observation

    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path / 'objects'}")
    monkeypatch.setattr(settings, "llm_trace_path", str(tmp_path / "requests.jsonl"))
    uid = await _user(database)
    pid = await _project(database, uid)
    ids = await mixed_assets(
        database, uid, pid, ["new", "B", "old", "receipt", "C", "music", "plan", "person", "A"]
    )
    story = CASES["mixed"]
    sample = yaml.safe_load((FIXTURES / "examples.yaml").read_text())["mixed"]
    prose = sample.pop("prose")
    llm, frames = await scripted_chat(
        database,
        monkeypatch,
        uid,
        pid,
        story["input"],
        [
            tool(
                "prepare_video_materials",
                {"material_asset_ids": list(ids.values())},
                call_id="nine",
            ),
            *submit_and_reply(sample, prose),
        ],
    )
    assert len(llm.calls) == 3
    parts = observation(llm.calls[1], "nine")
    check_takes(json.loads(parts[0]["text"])["resources"], ids)
    assert sum(part["type"] == "image_url" for part in parts) == 5
    envelope = frames[-1][1]
    check_handoff(tmp_path, envelope, story)
    block = envelope["turn"]["delivery"]["blocks"][0]["block"]
    assert block["content"] == sample["document"]["content"]
    async with database() as db:
        assert await db.scalar(select(CompositionVersion.id)) is None
